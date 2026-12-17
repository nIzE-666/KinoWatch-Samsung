import { useState, useEffect, useRef, useCallback, useMemo } from 'preact/hooks'
import type { PlaybackProgressTarget, PlayerProps } from './PlayerScreen'
import {
  getDeviceInfo,
  getMediaLinks,
  updateDeviceSettings,
  type DeviceInfo,
  type Subtitle,
  type UpdateSettingsParams,
  type VideoFile
} from '../api/kinopub'
import { invalidateCache } from '../api/cache'
import {
  fetchIntroDbSegments,
  findActiveSkipSegment,
  type ActiveSkipSegment,
  type IntroDbSegments
} from '../api/introdb'
import {
  extractAvplayErrorCode,
  SamsungAVPlayer,
  type AVPlayTrack,
  type PlaybackStartupStage,
  type PlayerEvents
} from '../tizen/avplay'
import { probeStreamCdn } from '../tizen/cdnProbe'
import { findHttpMp4FallbackUrl, isHttpMp4Url, streamCandidates } from '../tizen/streamCandidates'
import { SamsungVodMsePlayer, type SamsungPlayerSession } from '../tizen/vodMse'
import { playerDiagnostic } from '../tizen/diagnostics'
import { loadSubtitleCues, subtitleAt, type SubtitleCue } from '../tizen/subtitleCues'
import { canUseVodMseHls } from '../player/mseHls'
import {
  filterSafeVideoFiles,
  getAvailableQualities,
  getStreamUrl,
  hasHlsAudioSegment,
  isUnsafeHevcMain10File,
  withHlsAudioIndex
} from '../platform/media'
import { isHevcMain10UnsafeModel, setHevcUserOverride } from '../preferredDefaults'
import {
  findSubtitleIndex,
  getAudioTrackName,
  getAuthSessionGeneration,
  getLocalSettings,
  getSavedDisplayModePreference,
  getSavedSubtitlePreference,
  isDisplayMode,
  saveAudioPreference,
  saveDisplayModePreference,
  saveLocalSettings,
  saveSubtitlePreference,
  type DisplayMode,
  type PlayerType,
  type SubtitleBackground,
  type SubtitlePosition,
  type SubtitleSize
} from '../storage'
import { sortSubtitleTracks, subtitleLanguageLabel } from '../utils/subtitles'
import { KEY_CODES } from '../hooks'
import { useI18n } from '../i18n'
import '../styles/player.css'
import '../styles/samsung-player.css'

type Panel = 'quality' | 'audio' | 'subtitles' | 'episodes' | 'settings'
export type VodEngine = 'avplay' | 'mse'

export interface HtmlMp4FallbackRequest {
  url: string
  startTime: number
  quality: string
  paused: boolean
  files?: VideoFile[]
}

export interface SamsungPlayerProps extends PlayerProps {
  onFallbackToHtmlMp4?: (request: HtmlMp4FallbackRequest) => void
}

interface Choice {
  id?: string
  label: string
  hint?: string
  active?: boolean
  keepOpen?: boolean
  disabled?: boolean
  apply: () => void
}
interface EpisodeChoice extends Choice { seasonNumber: number; episodeNumber: number }
interface DeadCdnPrompt {
  currentLabel: string
  suggestedId: number | null
  suggestedLabel: string | null
  cdnHost: string
}

const SEEK_DEBOUNCE_MS = 450
const MAX_RECOVERY_ATTEMPTS = 2
const STABLE_PLAYBACK_TICKS_FOR_RESET = 5
const BUFFER_THROTTLE_MS = 200
const BUFFER_THROTTLE_STEP = 5
const SUBTITLE_SHIFT_STEP = 0.5
const SUBTITLE_SHIFT_MIN = -30
const SUBTITLE_SHIFT_MAX = 30
const TRANSIENT_NOTICE_MS = 3000
const CDN_PROBE_DEFER_MS = 250
const MSE_TO_AVPLAY_SETTLE_MS = 50
const SKIP_RETRY_SUPPRESS_MS = 5000

const SUBTITLE_SIZES: SubtitleSize[] = ['small', 'medium', 'large', 'xlarge']
const SUBTITLE_BACKGROUNDS: SubtitleBackground[] = ['translucent', 'solid', 'none']
const SUBTITLE_POSITIONS: SubtitlePosition[] = ['bottom', 'lower', 'raised']

const RECOVERABLE_ERROR_CODES = new Set([
  'PLAYER_ERROR_CONNECTION_FAILED',
  'PLAYER_ERROR_INVALID_URI',
  'PrepareTimeout',
  'MSE_TIMEOUT'
])

const MSE_FALLBACK_CODES = new Set([
  'MSE_UNSUPPORTED_STREAM',
  'MSE_CODEC_UNSUPPORTED'
])

function isRecoverableError(message: string): boolean {
  if (message.startsWith('MSE_NETWORK:')) return true
  return RECOVERABLE_ERROR_CODES.has(extractAvplayErrorCode(message))
}

function isMseFallbackError(message: string): boolean {
  return MSE_FALLBACK_CODES.has(message)
}

function resolveInitialDisplayMode(itemId?: number): DisplayMode {
  const saved = itemId ? getSavedDisplayModePreference(itemId) : null
  if (saved) return saved
  const local = getLocalSettings().displayMode
  return isDisplayMode(local) ? local : 'letterbox'
}

function resolveSubtitleSize(): SubtitleSize {
  const value = getLocalSettings().subtitleSize
  return value && SUBTITLE_SIZES.includes(value) ? value : 'medium'
}

function resolveSubtitleBackground(): SubtitleBackground {
  const value = getLocalSettings().subtitleBackground
  return value && SUBTITLE_BACKGROUNDS.includes(value) ? value : 'translucent'
}

function resolveSubtitlePosition(): SubtitlePosition {
  const value = getLocalSettings().subtitlePosition
  return value && SUBTITLE_POSITIONS.includes(value) ? value : 'bottom'
}

function formatSubtitleShift(shift: number, secondShort: string): string {
  if (shift === 0) return `0.0 ${secondShort}`
  const sign = shift > 0 ? '+' : '\u2212'
  return `${sign}${Math.abs(shift).toFixed(1)} ${secondShort}`
}

function formatTime(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(value / 3600)
  const minutes = Math.floor(value % 3600 / 60)
  const rest = String(value % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}

function formatClockTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function formatSeekDelta(delta: number, secondShort: string): string {
  const sign = delta > 0 ? '+' : '\u2212'
  return `${sign}${Math.abs(delta)} ${secondShort}`
}

function nativeTrackLang(track: AVPlayTrack): string {
  try {
    const info = JSON.parse(track.extra_info) as { track_lang?: string; language?: string }
    return String(info.track_lang || info.language || '').trim()
  } catch {
    return ''
  }
}

function trackLabel(track: AVPlayTrack): string {
  try {
    const info = JSON.parse(track.extra_info)
    return `${info.track_lang || info.language || 'Track'} ${track.index + 1}`
  } catch { return `Track ${track.index + 1}` }
}

function buildProgressTarget(
  itemId?: number,
  episode?: number,
  season?: number
): PlaybackProgressTarget | undefined {
  if (!itemId) return undefined
  return { itemId, video: episode ?? 1, season }
}

interface SafeAvplaySelection {
  files: VideoFile[]
  quality: string
  url: string
  blocked: boolean
  fallbackQualityNotice: string | null
}

function resolveSafeAvplaySelection(
  files: VideoFile[],
  targetQuality: string,
  rawUrl: string,
  streamingType: string | undefined,
  audioIndex: number
): SafeAvplaySelection {
  const unsafeModel = typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel()
  if (!unsafeModel) {
    return { files, quality: targetQuality, url: rawUrl, blocked: false, fallbackQualityNotice: null }
  }

  const normalizedType = streamingType?.trim().toLowerCase()
  const safeFiles = filterSafeVideoFiles(files, true)
  const matchingFiles = files.filter(f => f.quality === targetQuality)
  const safeAtQuality = safeFiles.filter(f => f.quality === targetQuality)

  if (safeAtQuality.length > 0) {
    const rawMatchesUnsafe = matchingFiles.some(f =>
      isUnsafeHevcMain10File(f) && (
        f.url.hls === rawUrl || f.url.hls4 === rawUrl || f.url.hls2 === rawUrl || f.url.http === rawUrl
      )
    )
    const resolvedUrl = rawMatchesUnsafe
      ? (getStreamUrl(safeAtQuality, targetQuality, normalizedType, {
          preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http'
        }) || rawUrl)
      : rawUrl
    return {
      files: safeFiles,
      quality: targetQuality,
      url: withHlsAudioIndex(resolvedUrl, audioIndex),
      blocked: false,
      fallbackQualityNotice: rawMatchesUnsafe ? targetQuality : null
    }
  }

  const rawUrlUnsafe = isUnsafeHevcMain10File({ quality: targetQuality, url: { hls: rawUrl } })
  const needsFilter = matchingFiles.length > 0 || (files.length > 0 && safeFiles.length < files.length) || rawUrlUnsafe
  if (!needsFilter) {
    return { files, quality: targetQuality, url: rawUrl, blocked: false, fallbackQualityNotice: null }
  }

  if (safeFiles.length === 0) {
    return { files: [], quality: targetQuality, url: '', blocked: true, fallbackQualityNotice: null }
  }

  const safeQualities = getAvailableQualities(safeFiles)
  const nextQuality = safeQualities[0] || safeFiles[0].quality
  const nextUrl = getStreamUrl(safeFiles, nextQuality, normalizedType, {
    preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http'
  }) || ''
  return {
    files: safeFiles,
    quality: nextQuality,
    url: nextUrl ? withHlsAudioIndex(nextUrl, audioIndex) : '',
    blocked: !nextUrl,
    fallbackQualityNotice: nextQuality
  }
}

/**
 * Resolve a muxed classic HLS URL safe for `hls.light.mjs` MSE playback.
 * Never returns demuxed `urls.hls4` because `hls.light.mjs` omits AudioTrackController.
 */
function findMuxedClassicHlsUrl(
  files: VideoFile[],
  quality: string,
  fallbackUrl: string,
  audioIndex: number,
  streamingType?: string
): string | null {
  const file = files.find(f => f.quality === quality)
  if (file) {
    return file.url.hls ? withHlsAudioIndex(file.url.hls, audioIndex) : null
  }
  const normalizedType = streamingType?.trim().toLowerCase()
  if (fallbackUrl && /\.m3u8(?:\?|$)/i.test(fallbackUrl) && normalizedType !== 'hls4') {
    return withHlsAudioIndex(fallbackUrl, audioIndex)
  }
  return null
}

function resolveInitialEngine(
  props: PlayerProps,
  files: VideoFile[],
  quality: string,
  audioIndex: number
): VodEngine {
  const desiredType: PlayerType = props.vodEngine ?? getLocalSettings().playerType
  const classicUrl = findMuxedClassicHlsUrl(files, quality, props.url, audioIndex, props.streamingType)
  const mseEligible = Boolean(classicUrl && canUseVodMseHls(classicUrl))
  if (desiredType === 'builtin' && mseEligible) return 'mse'
  if (window.webapis?.avplay) return 'avplay'
  if (mseEligible) return 'mse'
  return 'avplay'
}

function pickSuggestedServer(info: DeviceInfo): {
  currentLabel: string
  suggestedId: number | null
  suggestedLabel: string | null
} {
  const servers = info.settings.serverLocation || []
  const current = servers.find(opt => opt.selected === 1)
  const others = servers.filter(opt => opt.id !== current?.id)
  const nl = others.find(opt => /\bnetherlands\b|нидерланд|нідерланд|niederland|\bnl\b/i.test(opt.label))
  const de = others.find(opt => /\bgermany\b|герман|німеччин|deutschland|\bde\b/i.test(opt.label))
  const suggested = nl || de || others[0] || null
  return {
    currentLabel: current?.label || '',
    suggestedId: suggested ? suggested.id : null,
    suggestedLabel: suggested ? suggested.label : null
  }
}

function syncAvplayDocumentClass(engine: VodEngine): void {
  if (engine === 'avplay') {
    document.body.classList.add('avplay-active')
    document.documentElement.classList.add('avplay-active')
  } else {
    document.body.classList.remove('avplay-active')
    document.documentElement.classList.remove('avplay-active')
  }
}

export function SamsungPlayerScreen(props: SamsungPlayerProps) {
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const latest = useRef(props)
  latest.current = props

  const mountedRef = useRef(true)
  const mseVideoRef = useRef<HTMLVideoElement | null>(null)
  const session = useRef<SamsungPlayerSession | null>(null)
  const sessionEventsRef = useRef<PlayerEvents | null>(null)
  const engineSwitchTimerRef = useRef(0)
  const engineSwitchRafRef = useRef(0)
  const mseFallbackTriedRef = useRef(false)
  const transitioningEpisodeRef = useRef(false)

  const initialEngine = resolveInitialEngine(
    props,
    props.files || [],
    props.initialQuality || '',
    props.initialAudioIndex || 0
  )
  const [activeEngine, setActiveEngine] = useState<VodEngine>(initialEngine)
  const activeEngineRef = useRef<VodEngine>(activeEngine)
  activeEngineRef.current = activeEngine

  const sessionAuthGenRef = useRef(typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0)
  const activeTarget = useRef<PlaybackProgressTarget | undefined>(
    buildProgressTarget(props.itemId, props.episode, props.season)
  )
  const skipCleanupFlush = useRef(false)
  const time = useRef(props.startTime || 0)
  const durationRef = useRef(0)
  const liveRef = useRef(false)
  const prefetchedNextRef = useRef(false)
  const restoreFailed = useRef(false)
  const playing = useRef(false)
  const ended = useRef(false)
  const stream = useRef(props.url)
  const loadSequence = useRef(0)
  const loading = useRef(false)
  const resolvedFiles = useRef<VideoFile[]>(props.files || [])
  const resolvedSubtitles = useRef<Subtitle[]>(props.subtitles || [])
  const refreshAbort = useRef<AbortController | null>(null)
  const probeDeferTimerRef = useRef(0)
  const probeAbortRef = useRef<AbortController | null>(null)
  const recoveryTimer = useRef(0)
  const recoveryAttempts = useRef(0)
  const stableSeconds = useRef(0)
  const selectedQuality = useRef(props.initialQuality || '')
  const cues = useRef<SubtitleCue[]>([])
  const baseCueShift = useRef(0)
  const userCueShiftRef = useRef(0)
  const subtitleAbort = useRef<AbortController | null>(null)
  const nativeSubtitle = useRef<number | null>(null)
  const nativeSubtitleLang = useRef<string | null>(null)
  const subtitleRestoredForEpisode = useRef(false)
  const applySubtitleRef = useRef<(index: number, persist: boolean, extList?: Subtitle[], nativeList?: AVPlayTrack[]) => Promise<boolean>>(async () => false)
  const lastDisplayedSecond = useRef(-1)
  const pendingSeek = useRef<number | null>(null)
  const seekOriginRef = useRef<number | null>(null)
  const seekTimer = useRef(0)
  const seekInFlight = useRef(false)
  const lastBufferBusy = useRef(true)
  const lastBufferPercent = useRef(0)
  const lastBufferUpdateAt = useRef(0)
  const recoverRef = useRef<(message: string, pausedOverride?: boolean) => void>(() => {})
  const switchEngineRef = useRef<(nextEngine: VodEngine, persist: boolean, customNotice?: string, overrideUrl?: string) => void>(() => {})
  const noticeTimerRef = useRef(0)
  const deviceInfoSeq = useRef(0)
  const deviceSavingRef = useRef(false)
  const deviceInfoRef = useRef<DeviceInfo | null>(null)
  const introSegmentsRef = useRef<IntroDbSegments | null>(null)
  const handledSkipKeysRef = useRef<Set<string>>(new Set())
  const skipRetrySuppressUntilRef = useRef<Map<string, number>>(new Map())
  const activeSkipRef = useRef<ActiveSkipSegment | null>(null)
  const evaluateSkipRef = useRef<(seconds: number) => void>(() => {})

  const [currentTime, setCurrentTime] = useState(props.startTime || 0)
  const [activeSkip, setActiveSkip] = useState<ActiveSkipSegment | null>(null)
  const [duration, setDuration] = useState(0)
  const [seekDelta, setSeekDelta] = useState<number | null>(null)
  const [clockNow, setClockNow] = useState(() => Date.now())
  const [isPlaying, setIsPlaying] = useState(false)
  const [buffering, setBuffering] = useState(true)
  const [bufferPercent, setBufferPercent] = useState(0)
  const [startupStage, setStartupStage] = useState<PlaybackStartupStage | null>('connecting')
  const [resumeTargetSec, setResumeTargetSec] = useState(props.startTime || 0)
  const [deadCdnPrompt, setDeadCdnPrompt] = useState<DeadCdnPrompt | null>(null)
  const deadCdnPromptRef = useRef<DeadCdnPrompt | null>(null)
  deadCdnPromptRef.current = deadCdnPrompt
  const [live, setLive] = useState(false)
  const [tracks, setTracks] = useState<AVPlayTrack[]>([])
  const [availableFiles, setAvailableFiles] = useState<VideoFile[]>(() => props.files || [])
  const [availableSubtitles, setAvailableSubtitles] = useState<Subtitle[]>(() => props.subtitles || [])
  const [subtitle, setSubtitle] = useState('')
  const [userCueShift, setUserCueShift] = useState(0)
  const [subtitleSize, setSubtitleSize] = useState<SubtitleSize>(resolveSubtitleSize)
  const [subtitleBackground, setSubtitleBackground] = useState<SubtitleBackground>(resolveSubtitleBackground)
  const [subtitlePosition, setSubtitlePosition] = useState<SubtitlePosition>(resolveSubtitlePosition)
  const [displayMode, setDisplayModeState] = useState<DisplayMode>(() => resolveInitialDisplayMode(props.itemId))
  const displayModeRef = useRef<DisplayMode>(displayMode)
  displayModeRef.current = displayMode
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null)
  deviceInfoRef.current = deviceInfo
  const [deviceInfoLoading, setDeviceInfoLoading] = useState(false)
  const [deviceInfoError, setDeviceInfoError] = useState(false)
  const [deviceSaving, setDeviceSaving] = useState(false)
  const [settingsReloadTick, setSettingsReloadTick] = useState(0)
  const [hevcConfirmPending, setHevcConfirmPending] = useState<'supportHevc' | 'supportHdr' | null>(null)
  const [visible, setVisible] = useState(true)
  const [toolbar, setToolbar] = useState(false)
  const [buttonIndex, setButtonIndex] = useState(0)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [choiceIndex, setChoiceIndex] = useState(0)
  const [quality, setQuality] = useState(props.initialQuality || '')
  const [audioIndex, setAudioIndex] = useState(props.initialAudioIndex || 0)
  const audioSelection = useRef(props.initialAudioIndex || 0)
  const [subtitleIndex, setSubtitleIndex] = useState(-1)
  const [error, setError] = useState<string | null>(null)
  const errorRef = useRef<string | null>(null)
  errorRef.current = error
  const [notice, setNotice] = useState<string | null>(null)

  const clearNoticeTimer = useCallback(() => {
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = 0
  }, [])

  const cancelEngineSwitchTimers = useCallback(() => {
    window.clearTimeout(engineSwitchTimerRef.current)
    engineSwitchTimerRef.current = 0
    if (engineSwitchRafRef.current) {
      window.cancelAnimationFrame(engineSwitchRafRef.current)
      engineSwitchRafRef.current = 0
    }
  }, [])

  const stopCdnProbe = useCallback(() => {
    window.clearTimeout(probeDeferTimerRef.current)
    probeDeferTimerRef.current = 0
    probeAbortRef.current?.abort()
    probeAbortRef.current = null
    if (deadCdnPromptRef.current !== null) {
      deadCdnPromptRef.current = null
      setDeadCdnPrompt(null)
    }
  }, [])

  const showTransientNotice = useCallback((message: string, durationMs = TRANSIENT_NOTICE_MS) => {
    clearNoticeTimer()
    setNotice(message)
    setVisible(true)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = 0
      setNotice(null)
    }, durationMs)
  }, [clearNoticeTimer])

  const reportError = useCallback((err: unknown) => {
    clearNoticeTimer()
    setNotice(err instanceof Error ? err.message : tRef.current.playerSettingError)
    setVisible(true)
  }, [clearNoticeTimer])

  const clearPendingSeek = useCallback(() => {
    window.clearTimeout(seekTimer.current)
    seekTimer.current = 0
    pendingSeek.current = null
    seekOriginRef.current = null
    seekInFlight.current = false
    setSeekDelta(null)
  }, [])

  const flushWithTarget = useCallback((target?: PlaybackProgressTarget) => {
    const callback = latest.current.onTimeUpdate
    if (!callback) return
    if (typeof getAuthSessionGeneration === 'function' && sessionAuthGenRef.current !== getAuthSessionGeneration()) {
      return
    }
    if (!Number.isFinite(time.current) || Math.floor(time.current) <= 0) return
    if (target) callback(time.current, target)
    else callback(time.current)
  }, [])

  const flush = useCallback(() => flushWithTarget(activeTarget.current), [flushWithTarget])

  const clearActiveSkip = useCallback(() => {
    if (activeSkipRef.current !== null) {
      activeSkipRef.current = null
      setActiveSkip(null)
    }
  }, [])

  const navigateEpisode = useCallback((callback?: () => void) => {
    if (!callback || transitioningEpisodeRef.current) return
    transitioningEpisodeRef.current = true
    flush()
    skipCleanupFlush.current = true
    stopCdnProbe()
    clearPendingSeek()
    try { session.current?.pause() } catch { /* ignore */ }
    callback()
  }, [clearPendingSeek, flush, stopCdnProbe])

  const performSkipSeek = useCallback((
    targetSec: number,
    options?: { segKey?: string; noticeMessage?: string }
  ) => {
    const player = session.current
    if (!player || liveRef.current || loading.current || seekInFlight.current) return
    window.clearTimeout(seekTimer.current)
    seekTimer.current = 0
    pendingSeek.current = null
    seekOriginRef.current = null
    setSeekDelta(null)

    const maxTime = durationRef.current > 0 ? Math.max(0, durationRef.current - 1) : targetSec
    const clamped = Math.max(0, Math.min(targetSec, maxTime))
    const startSeq = loadSequence.current
    seekInFlight.current = true

    void player.seek(clamped).then(
      performed => {
        seekInFlight.current = false
        if (startSeq !== loadSequence.current) return
        if (performed) {
          time.current = clamped
          lastDisplayedSecond.current = Math.floor(clamped)
          setCurrentTime(clamped)
          if (options?.segKey) {
            handledSkipKeysRef.current.add(options.segKey)
          }
          clearActiveSkip()
          if (options?.noticeMessage) showTransientNotice(options.noticeMessage)
          flush()
        } else if (options?.segKey) {
          skipRetrySuppressUntilRef.current.set(options.segKey, Date.now() + SKIP_RETRY_SUPPRESS_MS)
        }
      },
      err => {
        seekInFlight.current = false
        if (startSeq !== loadSequence.current) return
        if (options?.segKey) {
          skipRetrySuppressUntilRef.current.set(options.segKey, Date.now() + SKIP_RETRY_SUPPRESS_MS)
        }
        reportError(err)
      }
    )
  }, [clearActiveSkip, flush, reportError, showTransientNotice])

  const executeSkipSegment = useCallback((seg: ActiveSkipSegment) => {
    const segKey = `${seg.kind}:${Math.round(seg.startSec)}-${Math.round(seg.endSec)}`
    if (seg.kind === 'outro' && latest.current.onPlayNextEpisode) {
      handledSkipKeysRef.current.add(segKey)
      clearActiveSkip()
      navigateEpisode(latest.current.onPlayNextEpisode)
      return
    }
    performSkipSeek(seg.endSec, { segKey })
  }, [clearActiveSkip, navigateEpisode, performSkipSeek])

  const dismissSkipSegment = useCallback(() => {
    const current = activeSkipRef.current
    if (current) {
      const segKey = `${current.kind}:${Math.round(current.startSec)}-${Math.round(current.endSec)}`
      handledSkipKeysRef.current.add(segKey)
    }
    clearActiveSkip()
  }, [clearActiveSkip])

  const evaluateSkipAt = useCallback((seconds: number) => {
    const segments = introSegmentsRef.current
    if (!segments || liveRef.current || loading.current) {
      clearActiveSkip()
      return
    }
    const seg = findActiveSkipSegment(segments, seconds)
    if (!seg) {
      clearActiveSkip()
      return
    }
    if (seg.kind === 'outro' && !latest.current.onPlayNextEpisode && !segments.postCredits) {
      clearActiveSkip()
      return
    }
    const segKey = `${seg.kind}:${Math.round(seg.startSec)}-${Math.round(seg.endSec)}`
    if (handledSkipKeysRef.current.has(segKey)) {
      clearActiveSkip()
      return
    }
    if (seg.kind === 'intro' && Boolean(getLocalSettings().autoSkipIntro)) {
      const suppressedUntil = skipRetrySuppressUntilRef.current.get(segKey) || 0
      if (Date.now() < suppressedUntil || seekInFlight.current) {
        return
      }
      clearActiveSkip()
      performSkipSeek(seg.endSec, { segKey, noticeMessage: tRef.current.introSkipped })
      return
    }
    const prev = activeSkipRef.current
    if (!prev || prev.kind !== seg.kind || prev.startSec !== seg.startSec || prev.endSec !== seg.endSec) {
      activeSkipRef.current = seg
      setActiveSkip(seg)
    }
  }, [clearActiveSkip, performSkipSeek])

  evaluateSkipRef.current = evaluateSkipAt

  const startCdnProbe = useCallback((candidateUrl: string, sequence: number) => {
    stopCdnProbe()
    if (typeof fetch !== 'function' || typeof AbortController === 'undefined') return
    probeDeferTimerRef.current = window.setTimeout(() => {
      probeDeferTimerRef.current = 0
      if (
        !mountedRef.current ||
        sequence !== loadSequence.current ||
        !loading.current ||
        lastBufferPercent.current > 0 ||
        playing.current
      ) {
        return
      }
      const abort = new AbortController()
      probeAbortRef.current = abort
      void probeStreamCdn(candidateUrl, abort.signal).then(async result => {
        if (
          !mountedRef.current ||
          abort.signal.aborted ||
          probeAbortRef.current !== abort ||
          sequence !== loadSequence.current ||
          !loading.current ||
          lastBufferPercent.current > 0 ||
          playing.current
        ) {
          return
        }
        if (result.status === 'ok') {
          setStartupStage(prev => (prev === 'connecting' ? 'preparing' : prev))
          return
        }
        if (result.status === 'dead') {
          let info = deviceInfoRef.current
          if (!info) {
            info = await getDeviceInfo().catch(() => null)
            if (
              !mountedRef.current ||
              abort.signal.aborted ||
              probeAbortRef.current !== abort ||
              sequence !== loadSequence.current ||
              !loading.current ||
              lastBufferPercent.current > 0 ||
              playing.current
            ) {
              return
            }
            if (info) {
              deviceInfoRef.current = info
              setDeviceInfo(info)
            }
          }
          const picked = info ? pickSuggestedServer(info) : null
          const nextPrompt: DeadCdnPrompt = {
            currentLabel: picked?.currentLabel || result.host || 'CDN',
            suggestedId: picked?.suggestedId ?? null,
            suggestedLabel: picked?.suggestedLabel ?? null,
            cdnHost: result.host
          }
          deadCdnPromptRef.current = nextPrompt
          setDeadCdnPrompt(nextPrompt)
        }
      }).catch(() => {})
    }, CDN_PROBE_DEFER_MS)
  }, [stopCdnProbe])

  const handoffToHtmlMp4 = useCallback((
    mp4Url: string,
    targetQuality: string,
    resumeAt: number,
    keepPaused: boolean
  ): boolean => {
    const callback = latest.current.onFallbackToHtmlMp4
    if (!callback || !mp4Url) return false
    loadSequence.current++
    cancelEngineSwitchTimers()
    stopCdnProbe()
    clearPendingSeek()
    clearNoticeTimer()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()
    loading.current = false
    playing.current = false
    skipCleanupFlush.current = true
    session.current?.close()
    session.current = null
    document.body.classList.remove('avplay-active')
    document.documentElement.classList.remove('avplay-active')
    callback({
      url: mp4Url,
      startTime: resumeAt,
      quality: targetQuality,
      paused: keepPaused,
      files: resolvedFiles.current
    })
    return true
  }, [cancelEngineSwitchTimers, clearNoticeTimer, clearPendingSeek, stopCdnProbe])

  const leave = useCallback(() => {
    loadSequence.current++
    cancelEngineSwitchTimers()
    stopCdnProbe()
    clearPendingSeek()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()
    flush()
    skipCleanupFlush.current = true
    session.current?.close()
    latest.current.onBack()
  }, [cancelEngineSwitchTimers, clearPendingSeek, flush, stopCdnProbe])

  const reload = useCallback(async (
    url: string,
    position: number,
    paused = !playing.current && !loading.current && !errorRef.current,
    refresh = false,
    initialNotice: string | null = null
  ) => {
    const player = session.current
    if (!player) return
    const sequence = ++loadSequence.current
    clearPendingSeek()
    clearNoticeTimer()
    stopCdnProbe()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()
    stream.current = url
    ended.current = false
    restoreFailed.current = false
    stableSeconds.current = 0
    setError(null)
    setNotice(initialNotice)
    if (initialNotice) setVisible(true)
    lastBufferBusy.current = true
    lastBufferPercent.current = 0
    setBuffering(true)
    setBufferPercent(0)
    setStartupStage('connecting')
    setResumeTargetSec(position > 0 ? position : 0)
    loading.current = true

    if (refresh && latest.current.mediaId) {
      const abort = new AbortController()
      refreshAbort.current = abort
      const timer = window.setTimeout(() => abort.abort(), 12000)
      try {
        const links = await getMediaLinks(latest.current.mediaId, { refresh: true, signal: abort.signal })
        if (sequence !== loadSequence.current) return
        if (links.files.length) {
          resolvedFiles.current = links.files
          setAvailableFiles(links.files)
          const refreshedQualities = getAvailableQualities(links.files)
          if (selectedQuality.current && !refreshedQualities.includes(selectedQuality.current) && refreshedQualities[0]) {
            selectedQuality.current = refreshedQualities[0]
            setQuality(refreshedQualities[0])
          }
          const normalizedType = latest.current.streamingType?.trim().toLowerCase()
          url = getStreamUrl(
            links.files,
            selectedQuality.current,
            normalizedType,
            { preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' }
          ) || url
        }
        if (links.subtitles && links.subtitles.length > 0) {
          resolvedSubtitles.current = links.subtitles
          setAvailableSubtitles(links.subtitles)
          subtitleRestoredForEpisode.current = false
        }
      } catch { /* A temporary API failure can still be retried with the existing link. */ }
      finally { window.clearTimeout(timer) }
    }
    if (sequence !== loadSequence.current) return

    const engine = activeEngineRef.current
    let options: string[]
    let effectiveQuality = selectedQuality.current
    let safeFilesForMp4 = resolvedFiles.current
    let hevcFallbackNotice: string | null = null
    if (engine === 'mse') {
      const muxedUrl = findMuxedClassicHlsUrl(
        resolvedFiles.current,
        selectedQuality.current,
        url,
        audioSelection.current,
        latest.current.streamingType
      )
      if (!muxedUrl || !canUseVodMseHls(muxedUrl)) {
        if (!mseFallbackTriedRef.current && window.webapis?.avplay) {
          mseFallbackTriedRef.current = true
          switchEngineRef.current('avplay', false, tRef.current.liveSwitchingEngine.replace('{engine}', 'AVPlay'))
          return
        }
        loading.current = false
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        setError(tRef.current.playerNoStreamUrl)
        return
      }
      options = [muxedUrl]
    } else {
      const safeSelection = resolveSafeAvplaySelection(
        resolvedFiles.current,
        selectedQuality.current,
        url,
        latest.current.streamingType,
        audioSelection.current
      )
      if (safeSelection.blocked) {
        loading.current = false
        playing.current = false
        setIsPlaying(false)
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        setError(tRef.current.playerHevcBlockedError)
        setVisible(true)
        return
      }
      safeFilesForMp4 = safeSelection.files
      if (safeSelection.quality && safeSelection.quality !== selectedQuality.current) {
        effectiveQuality = safeSelection.quality
        selectedQuality.current = safeSelection.quality
        setQuality(safeSelection.quality)
      }
      if (safeSelection.fallbackQualityNotice) {
        hevcFallbackNotice = tRef.current.playerHevcFallbackNotice.replace('{quality}', safeSelection.fallbackQualityNotice)
      }
      const preferAc3 = Boolean(getLocalSettings().preferAc3)
      options = streamCandidates(
        safeSelection.url,
        safeSelection.files,
        effectiveQuality,
        audioSelection.current,
        preferAc3,
        latest.current.streamingType
      )
    }

    if (!options.length) {
      const mp4Fallback = findHttpMp4FallbackUrl(safeFilesForMp4, effectiveQuality, url)
      if (mp4Fallback && handoffToHtmlMp4(mp4Fallback, effectiveQuality, position, paused)) {
        return
      }
      loading.current = false
      lastBufferBusy.current = false
      setBuffering(false)
      setStartupStage(null)
      setError(tRef.current.playerNoStreamUrl)
      return
    }

    for (let index = 0; index < options.length; index++) {
      if (sequence !== loadSequence.current) return
      try {
        stream.current = options[index]
        if (index) setNotice(tRef.current.playerTryingAltFormat)
        startCdnProbe(options[index], sequence)
        const media = await player.load(options[index], position, paused, 45000)
        if (sequence !== loadSequence.current) return
        stopCdnProbe()
        durationRef.current = media.duration
        liveRef.current = media.live
        setDuration(media.duration)
        setTracks(media.tracks)
        setLive(media.live)
        loading.current = false
        setStartupStage(null)
        const resolvedNotice = media.warning ?? hevcFallbackNotice ?? null
        setNotice(resolvedNotice)
        if (resolvedNotice) setVisible(true)
        // A track unavailable in a different container must not discard a
        // working video or trigger another lengthy stream preparation.
        try {
          if (engine === 'avplay' && !hasHlsAudioSegment(options[index]) && audioSelection.current > 0) {
            const audio = media.tracks.filter(track => track.type === 'AUDIO')[audioSelection.current]
            if (audio) player.selectAudio(audio.index)
          }
          if (engine === 'avplay' && (nativeSubtitleLang.current || nativeSubtitle.current !== null)) {
            const textTracks = media.tracks.filter(track => track.type === 'TEXT')
            let matchedTrack: AVPlayTrack | undefined
            if (nativeSubtitleLang.current) {
              matchedTrack = textTracks.find(tr => nativeTrackLang(tr).toLowerCase() === nativeSubtitleLang.current)
            }
            if (!matchedTrack && nativeSubtitle.current !== null) {
              matchedTrack = textTracks.find(tr => tr.index === nativeSubtitle.current)
            }
            if (matchedTrack) {
              nativeSubtitle.current = matchedTrack.index
              player.selectSubtitle(matchedTrack.index)
            }
          }
        } catch (trackError) { reportError(trackError) }
        if (!subtitleRestoredForEpisode.current) {
          if (latest.current.itemId) {
            const savedSub = getSavedSubtitlePreference(latest.current.itemId)
            if (savedSub && savedSub !== 'off') {
              const sortedExt = sortSubtitleTracks(resolvedSubtitles.current.filter(sub => !!sub.url))
              const textTracks = media.tracks.filter(track => track.type === 'TEXT')
              const matchedIdx = findSubtitleIndex(sortedExt, textTracks, savedSub)
              if (matchedIdx >= 0) {
                void applySubtitleRef.current(matchedIdx, false, sortedExt, textTracks).then(ok => {
                  if (ok && sequence === loadSequence.current) {
                    subtitleRestoredForEpisode.current = true
                  }
                })
              } else {
                subtitleRestoredForEpisode.current = true
              }
            } else {
              subtitleRestoredForEpisode.current = true
            }
          } else {
            subtitleRestoredForEpisode.current = true
          }
        }
        return
      } catch (loadError) {
        if (sequence !== loadSequence.current) return
        stopCdnProbe()
        const message = loadError instanceof Error ? loadError.message : tRef.current.playerAvplayError
        if (engine === 'mse' && isMseFallbackError(message) && !mseFallbackTriedRef.current && window.webapis?.avplay) {
          mseFallbackTriedRef.current = true
          switchEngineRef.current('avplay', false, tRef.current.liveSwitchingEngine.replace('{engine}', 'AVPlay'))
          return
        }
        if (index < options.length - 1) continue
        loading.current = false
        playing.current = false
        setIsPlaying(false)
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        if (isRecoverableError(message) && !document.hidden && recoveryAttempts.current < MAX_RECOVERY_ATTEMPTS) {
          recoverRef.current(message, paused)
          return
        }
        const mp4Fallback = findHttpMp4FallbackUrl(safeFilesForMp4, effectiveQuality, url)
        if (mp4Fallback && handoffToHtmlMp4(mp4Fallback, effectiveQuality, position, paused)) {
          return
        }
        setError(message)
        setVisible(true)
      }
    }
  }, [clearPendingSeek, clearNoticeTimer, handoffToHtmlMp4, reportError, startCdnProbe, stopCdnProbe])

  const recoverConnection = useCallback((message: string, pausedOverride?: boolean) => {
    if (loading.current) return // Preparation failures are handled by format fallback.
    if (activeEngineRef.current === 'mse' && isMseFallbackError(message) && !mseFallbackTriedRef.current && window.webapis?.avplay) {
      mseFallbackTriedRef.current = true
      switchEngineRef.current('avplay', false, tRef.current.liveSwitchingEngine.replace('{engine}', 'AVPlay'))
      return
    }
    const paused = pausedOverride ?? (!playing.current && !errorRef.current)
    playing.current = false
    stableSeconds.current = 0
    setIsPlaying(false)
    flush()
    if (isRecoverableError(message) && !document.hidden && recoveryAttempts.current < MAX_RECOVERY_ATTEMPTS) {
      recoveryAttempts.current++
      loading.current = true
      setError(null)
      setNotice(
        tRef.current.playerReconnecting
          .replace('{attempt}', String(recoveryAttempts.current))
          .replace('{total}', String(MAX_RECOVERY_ATTEMPTS))
      )
      setVisible(true)
      playerDiagnostic('reconnect', { attempt: recoveryAttempts.current, resume: time.current })
      recoveryTimer.current = window.setTimeout(() => {
        void reload(stream.current, time.current, paused, true)
      }, recoveryAttempts.current * 1500)
    } else {
      setError(message)
      setVisible(true)
    }
  }, [flush, reload])

  recoverRef.current = recoverConnection

  const createSessionForEngine = useCallback((engine: VodEngine, events: PlayerEvents): SamsungPlayerSession | null => {
    if (engine === 'mse') {
      const video = mseVideoRef.current
      return video ? new SamsungVodMsePlayer(video, events) : null
    }
    const api = window.webapis?.avplay
    return api ? new SamsungAVPlayer(api, events) : null
  }, [])

  const switchVodEngine = useCallback((
    nextEngine: VodEngine,
    persist: boolean,
    customNotice?: string,
    overrideUrl?: string
  ) => {
    const events = sessionEventsRef.current
    if (!events) return
    const prevEngine = activeEngineRef.current
    const switchSeq = ++loadSequence.current
    cancelEngineSwitchTimers()
    stopCdnProbe()
    clearPendingSeek()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()

    const resumeAt = time.current
    const keepPaused = !playing.current && !loading.current && !errorRef.current
    flush()

    // Strict Tizen 5.5 single-HW-decoder invariant: completely tear down active engine first.
    session.current?.close()
    session.current = null
    playing.current = false
    setIsPlaying(false)
    setTracks([])

    activeEngineRef.current = nextEngine
    setActiveEngine(nextEngine)
    syncAvplayDocumentClass(nextEngine)

    if (persist) {
      const nextPlayerType: PlayerType = nextEngine === 'mse' ? 'builtin' : 'native'
      saveLocalSettings({ playerType: nextPlayerType })
      latest.current.onVodEngineChange?.(nextPlayerType)
    }

    const launch = () => {
      if (!mountedRef.current || switchSeq !== loadSequence.current) return
      const nextPlayer = createSessionForEngine(nextEngine, events)
      if (!nextPlayer) {
        setError(nextEngine === 'avplay' ? tRef.current.playerAvplayUnavailable : tRef.current.playerNoStreamUrl)
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        return
      }
      session.current = nextPlayer
      nextPlayer.setDisplayMode(displayModeRef.current)
      let targetUrl = overrideUrl || stream.current
      if (!overrideUrl) {
        if (nextEngine === 'mse') {
          targetUrl = findMuxedClassicHlsUrl(
            resolvedFiles.current,
            selectedQuality.current,
            stream.current,
            audioSelection.current,
            latest.current.streamingType
          ) || stream.current
        } else {
          const normalizedType = latest.current.streamingType?.trim().toLowerCase()
          const preferred = getStreamUrl(
            resolvedFiles.current,
            selectedQuality.current,
            normalizedType,
            { preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' }
          )
          targetUrl = preferred ? withHlsAudioIndex(preferred, audioSelection.current) : stream.current
        }
      }
      void reload(targetUrl, resumeAt, keepPaused, false, customNotice || null)
    }

    if (prevEngine === 'mse' && nextEngine === 'avplay') {
      // Wait 1 animation frame + ~50ms after MSE teardown so Chromium releases HW decoder before avplay.open().
      const scheduleAfterFrame = () => {
        engineSwitchRafRef.current = 0
        if (!mountedRef.current || switchSeq !== loadSequence.current) return
        engineSwitchTimerRef.current = window.setTimeout(() => {
          engineSwitchTimerRef.current = 0
          launch()
        }, MSE_TO_AVPLAY_SETTLE_MS)
      }
      if (typeof window.requestAnimationFrame === 'function') {
        engineSwitchRafRef.current = window.requestAnimationFrame(scheduleAfterFrame)
      } else {
        scheduleAfterFrame()
      }
    } else {
      launch()
    }
  }, [cancelEngineSwitchTimers, clearPendingSeek, createSessionForEngine, flush, reload, stopCdnProbe])

  switchEngineRef.current = switchVodEngine

  useEffect(() => {
    mountedRef.current = true
    const sessionAuthGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    sessionAuthGenRef.current = sessionAuthGen
    const sessionTarget = buildProgressTarget(props.itemId, props.episode, props.season)
    activeTarget.current = sessionTarget
    skipCleanupFlush.current = false
    transitioningEpisodeRef.current = false
    mseFallbackTriedRef.current = false
    const flushSession = () => flushWithTarget(sessionTarget)

    const resolvedStartEngine = resolveInitialEngine(
      latest.current,
      latest.current.files || [],
      props.initialQuality || '',
      props.initialAudioIndex || 0
    )
    activeEngineRef.current = resolvedStartEngine
    setActiveEngine(resolvedStartEngine)
    syncAvplayDocumentClass(resolvedStartEngine)

    time.current = props.startTime || 0
    durationRef.current = 0
    liveRef.current = false
    prefetchedNextRef.current = false
    restoreFailed.current = false
    lastDisplayedSecond.current = -1
    audioSelection.current = props.initialAudioIndex || 0
    resolvedFiles.current = latest.current.files || []
    setAvailableFiles(latest.current.files || [])
    resolvedSubtitles.current = latest.current.subtitles || []
    setAvailableSubtitles(latest.current.subtitles || [])
    recoveryAttempts.current = 0
    stableSeconds.current = 0
    selectedQuality.current = props.initialQuality || ''
    cues.current = []
    baseCueShift.current = 0
    userCueShiftRef.current = 0
    nativeSubtitle.current = null
    nativeSubtitleLang.current = null
    subtitleRestoredForEpisode.current = false
    const initialMode = resolveInitialDisplayMode(props.itemId)
    setDisplayModeState(initialMode)
    clearPendingSeek()
    clearNoticeTimer()
    stopCdnProbe()
    cancelEngineSwitchTimers()
    lastBufferBusy.current = true
    lastBufferPercent.current = 0
    lastBufferUpdateAt.current = 0
    setCurrentTime(time.current)
    setQuality(props.initialQuality || '')
    setAudioIndex(audioSelection.current)
    setSubtitleIndex(-1)
    setUserCueShift(0)
    setSubtitle('')
    setPanel(null)
    setTracks([])
    setToolbar(false)
    setVisible(true)

    const events: PlayerEvents = {
      onTime: seconds => {
        if (transitioningEpisodeRef.current) return
        skipCleanupFlush.current = false
        time.current = seconds
        const integer = Math.floor(seconds)
        if (lastDisplayedSecond.current !== integer) {
          lastDisplayedSecond.current = integer
          if (pendingSeek.current === null) setCurrentTime(seconds)
          if (playing.current && !loading.current && recoveryAttempts.current > 0) {
            stableSeconds.current += 1
            if (stableSeconds.current >= STABLE_PLAYBACK_TICKS_FOR_RESET) {
              recoveryAttempts.current = 0
              stableSeconds.current = 0
            }
          }
          if (
            !prefetchedNextRef.current &&
            !liveRef.current &&
            durationRef.current > 0 &&
            durationRef.current - seconds <= 90 &&
            latest.current.nextEpisodeMediaId
          ) {
            prefetchedNextRef.current = true
            void getMediaLinks(latest.current.nextEpisodeMediaId).catch(() => {})
          }
          evaluateSkipRef.current(seconds)
        }
        setSubtitle(subtitleAt(cues.current, seconds - (baseCueShift.current + userCueShiftRef.current)))
      },
      onBuffering: (busy, percent) => {
        if (percent > 0 || !busy) {
          stopCdnProbe()
        }
        const now = Date.now()
        const busyChanged = busy !== lastBufferBusy.current
        const edgePercent = percent === 0 || percent === 100
        const percentDelta = Math.abs(percent - lastBufferPercent.current) >= BUFFER_THROTTLE_STEP
        const timeElapsed = now - lastBufferUpdateAt.current >= BUFFER_THROTTLE_MS
        if (busyChanged) {
          lastBufferBusy.current = busy
          setBuffering(busy)
          if (!busy) setStartupStage(null)
        }
        if (busyChanged || edgePercent || (percentDelta && timeElapsed)) {
          if (percent !== lastBufferPercent.current || busyChanged) {
            lastBufferPercent.current = percent
            lastBufferUpdateAt.current = now
            setBufferPercent(percent)
          }
        }
      },
      onStage: stage => {
        setStartupStage(stage)
      },
      onPlaying: value => {
        playing.current = value
        setIsPlaying(value)
        if (value) {
          stopCdnProbe()
          setStartupStage(null)
        }
      },
      onEnded: () => {
        if (transitioningEpisodeRef.current) return
        flushSession()
        if (latest.current.onPlayNextEpisode) {
          transitioningEpisodeRef.current = true
          skipCleanupFlush.current = true
        }
        ended.current = true
        setVisible(true)
        latest.current.onPlayNextEpisode?.()
      },
      onError: message => recoverConnection(message),
      onWarning: message => { setNotice(message); setVisible(true) }
    }
    sessionEventsRef.current = events

    const player = createSessionForEngine(resolvedStartEngine, events)
    if (!player) {
      setError(tRef.current.playerAvplayUnavailable)
      lastBufferBusy.current = false
      setBuffering(false)
      setStartupStage(null)
      return () => {
        mountedRef.current = false
        document.body.classList.remove('avplay-active')
        document.documentElement.classList.remove('avplay-active')
      }
    }

    session.current = player
    player.setDisplayMode(initialMode)
    void reload(props.url, props.startTime || 0, false)

    const lifecycle = () => {
      const currentPlayer = session.current
      if (document.hidden) {
        window.clearTimeout(recoveryTimer.current)
        recoveryTimer.current = 0
        refreshAbort.current?.abort()
        stopCdnProbe()
        cancelEngineSwitchTimers()
        flushSession()
        if (loading.current) {
          loadSequence.current++
          currentPlayer?.close()
          loading.current = false
          lastBufferBusy.current = false
          setBuffering(false)
          setStartupStage(null)
          restoreFailed.current = true
        } else {
          currentPlayer?.suspend()
        }
      } else {
        if (!restoreFailed.current && currentPlayer) {
          const restored = currentPlayer.restore()
          restoreFailed.current = !restored
        }
        if (restoreFailed.current) {
          setNotice(tRef.current.playerResumeRequired)
        }
        setVisible(true)
      }
    }
    const periodic = window.setInterval(() => { if (playing.current) flushSession() }, 10000)
    document.addEventListener('visibilitychange', lifecycle)
    window.addEventListener('pagehide', flushSession)
    return () => {
      mountedRef.current = false
      loadSequence.current++
      deviceInfoSeq.current++
      cancelEngineSwitchTimers()
      stopCdnProbe()
      clearPendingSeek()
      clearNoticeTimer()
      window.clearTimeout(recoveryTimer.current)
      refreshAbort.current?.abort()
      if (!skipCleanupFlush.current) {
        flushSession()
      }
      subtitleAbort.current?.abort()
      session.current?.close()
      session.current = null
      sessionEventsRef.current = null
      window.clearInterval(periodic)
      document.removeEventListener('visibilitychange', lifecycle)
      window.removeEventListener('pagehide', flushSession)
      document.body.classList.remove('avplay-active')
      document.documentElement.classList.remove('avplay-active')
    }
  }, [
    props.url,
    props.itemId,
    props.season,
    props.episode,
    props.startTime,
    props.initialQuality,
    props.initialAudioIndex,
    reload,
    flushWithTarget,
    recoverConnection,
    clearPendingSeek,
    clearNoticeTimer,
    stopCdnProbe,
    cancelEngineSwitchTimers,
    createSessionForEngine
  ])

  useEffect(() => {
    introSegmentsRef.current = null
    handledSkipKeysRef.current = new Set()
    skipRetrySuppressUntilRef.current = new Map()
    clearActiveSkip()

    if (props.isLive || !props.imdbId) return
    if (getLocalSettings().enableIntroSkip === false) return

    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null
    const isMovie = props.season === undefined
    let cancelled = false

    void fetchIntroDbSegments({
      imdbId: props.imdbId,
      isMovie,
      season: props.season,
      episode: props.episode,
      signal: abort ? abort.signal : undefined
    }).then(segments => {
      if (cancelled || liveRef.current || !segments) return
      introSegmentsRef.current = segments
      evaluateSkipRef.current(time.current)
    }).catch(() => {})

    return () => {
      cancelled = true
      abort?.abort()
    }
  }, [props.imdbId, props.season, props.episode, props.url, props.isLive, clearActiveSkip])

  useEffect(() => {
    if (panel !== 'settings') {
      deviceInfoSeq.current += 1
      setDeviceInfoLoading(false)
      return
    }
    const seq = ++deviceInfoSeq.current
    setDeviceInfoLoading(true)
    setDeviceInfoError(false)
    void getDeviceInfo().then(
      info => {
        if (seq !== deviceInfoSeq.current) return
        setDeviceInfo(info)
        setDeviceInfoLoading(false)
      },
      () => {
        if (seq !== deviceInfoSeq.current) return
        setDeviceInfoLoading(false)
        setDeviceInfoError(true)
      }
    )
    return () => {
      deviceInfoSeq.current += 1
    }
  }, [panel, settingsReloadTick])

  useEffect(() => {
    if (!visible || panel || toolbar || !isPlaying || error || buffering) return
    const timer = window.setTimeout(() => setVisible(false), 4000)
    return () => window.clearTimeout(timer)
  }, [visible, panel, toolbar, isPlaying, error, buffering])

  useEffect(() => {
    if (!visible && !error && !notice) return
    setClockNow(Date.now())
    const timer = window.setInterval(() => setClockNow(Date.now()), 15000)
    return () => window.clearInterval(timer)
  }, [visible, error, notice])

  const commitPendingSeek = () => {
    if (seekInFlight.current || loading.current) return
    const target = pendingSeek.current
    if (target === null) return
    const player = session.current
    if (!player) {
      pendingSeek.current = null
      return
    }
    const startSeq = loadSequence.current
    seekInFlight.current = true
    void player.seek(target).then(
      performed => {
        if (startSeq !== loadSequence.current) return
        seekInFlight.current = false
        if (pendingSeek.current !== null && pendingSeek.current !== target) {
          if (!seekTimer.current) commitPendingSeek()
          return
        }
        pendingSeek.current = null
        seekOriginRef.current = null
        setSeekDelta(null)
        setCurrentTime(time.current)
        if (performed) flush()
      },
      seekError => {
        if (startSeq !== loadSequence.current) return
        seekInFlight.current = false
        if (pendingSeek.current === target) {
          pendingSeek.current = null
          seekOriginRef.current = null
          setSeekDelta(null)
          setCurrentTime(time.current)
        }
        reportError(seekError)
      }
    )
  }

  const seek = (offset: number) => {
    setVisible(true)
    if (live) { setNotice(t.playerLiveSeekUnavailable); return }
    if (pendingSeek.current === null) {
      seekOriginRef.current = time.current
    }
    const base = pendingSeek.current ?? time.current
    const maxTime = durationRef.current > 0 ? Math.max(0, durationRef.current - 1) : Number.POSITIVE_INFINITY
    const target = Math.max(0, Math.min(base + offset, maxTime))
    pendingSeek.current = target
    setCurrentTime(target)
    setSeekDelta(Math.round(target - (seekOriginRef.current ?? time.current)))
    window.clearTimeout(seekTimer.current)
    seekTimer.current = window.setTimeout(() => {
      seekTimer.current = 0
      commitPendingSeek()
    }, SEEK_DEBOUNCE_MS)
  }

  const toggle = () => {
    setVisible(true)
    try {
      if (error || ended.current || restoreFailed.current) {
        const shouldRefresh = !!error || restoreFailed.current
        const resumeAt = ended.current ? 0 : time.current
        restoreFailed.current = false
        recoveryAttempts.current = 0
        stableSeconds.current = 0
        void reload(stream.current, resumeAt, false, shouldRefresh)
      }
      else if (playing.current) { session.current?.pause(); flush() }
      else session.current?.play()
    } catch (toggleError) { reportError(toggleError) }
  }

  const qualities = useMemo(() => getAvailableQualities(availableFiles), [availableFiles])
  const externalSubs = useMemo(() => sortSubtitleTracks(availableSubtitles.filter(sub => !!sub.url)), [availableSubtitles])
  const nativeSubs = tracks.filter(track => track.type === 'TEXT')
  const nativeAudios = tracks.filter(track => track.type === 'AUDIO')
  const audios = props.audios || []
  const activeExternalSubtitle = subtitleIndex >= 0 && subtitleIndex < externalSubs.length
  const canSwitchToMse = Boolean(
    findMuxedClassicHlsUrl(availableFiles, quality, stream.current, audioIndex, props.streamingType) &&
    canUseVodMseHls()
  )

  const displayModeLabel = (mode: DisplayMode): string => (
    mode === 'fullscreen'
      ? t.displayModeFullscreen
      : mode === 'auto'
        ? t.displayModeAuto
        : t.displayModeLetterbox
  )

  const subtitleSizeLabel = (size: SubtitleSize): string => (
    size === 'small'
      ? t.subtitleSizeSmall
      : size === 'large'
        ? t.subtitleSizeLarge
        : size === 'xlarge'
          ? t.subtitleSizeXlarge
          : t.subtitleSizeMedium
  )

  const subtitleBgLabel = (bg: SubtitleBackground): string => (
    bg === 'solid'
      ? t.subtitleBgSolid
      : bg === 'none'
        ? t.subtitleBgNone
        : t.subtitleBgTranslucent
  )

  const subtitlePosLabel = (pos: SubtitlePosition): string => (
    pos === 'lower'
      ? t.subtitlePosLower
      : pos === 'raised'
        ? t.subtitlePosRaised
        : t.subtitlePosBottom
  )

  const chooseDisplayMode = (mode: DisplayMode) => {
    setDisplayModeState(mode)
    saveLocalSettings({ displayMode: mode })
    if (latest.current.itemId) {
      saveDisplayModePreference(latest.current.itemId, mode)
    }
    const applied = session.current?.setDisplayMode(mode)
    const label = displayModeLabel(mode)
    showTransientNotice(
      applied === false
        ? `${t.displayMode}: ${label} (${t.playerDisplayModeNextReload})`
        : `${t.displayMode}: ${label}`
    )
  }

  const applyDeviceSettingChange = (
    patch: UpdateSettingsParams,
    optimistic: (prev: DeviceInfo) => DeviceInfo,
    options?: { forceAutoplay?: boolean }
  ) => {
    const info = deviceInfoRef.current
    if (!info || deviceSavingRef.current) return
    deviceSavingRef.current = true
    setDeviceSaving(true)
    const targetId = info.id
    const resumeAt = time.current
    const keepPaused = options?.forceAutoplay
      ? false
      : (!playing.current && !loading.current && !errorRef.current)
    const startSeq = loadSequence.current
    const startTarget = activeTarget.current
    void (async () => {
      try {
        await updateDeviceSettings(targetId, patch)
        invalidateCache('device:info')
        invalidateCache('media-links:')
        if (
          !mountedRef.current ||
          !session.current ||
          loadSequence.current !== startSeq ||
          activeTarget.current !== startTarget
        ) {
          return
        }
        setDeviceInfo(prev => (prev ? optimistic(prev) : prev))
        setPanel(null)
        stopCdnProbe()
        flush()
        void reload(stream.current, resumeAt, keepPaused, true, tRef.current.playerSettingsApplying)
      } catch (err) {
        if (mountedRef.current) reportError(err)
      } finally {
        deviceSavingRef.current = false
        if (mountedRef.current) setDeviceSaving(false)
      }
    })()
  }

  const adjustSubtitleShift = (delta: number) => {
    const next = Math.max(
      SUBTITLE_SHIFT_MIN,
      Math.min(SUBTITLE_SHIFT_MAX, Math.round((userCueShiftRef.current + delta) * 10) / 10)
    )
    userCueShiftRef.current = next
    setUserCueShift(next)
    setSubtitle(subtitleAt(cues.current, time.current - (baseCueShift.current + next)))
  }

  const resetSubtitleShift = () => {
    userCueShiftRef.current = 0
    setUserCueShift(0)
    setSubtitle(subtitleAt(cues.current, time.current - baseCueShift.current))
  }

  const cycleSubtitleSize = () => {
    const next = SUBTITLE_SIZES[(SUBTITLE_SIZES.indexOf(subtitleSize) + 1) % SUBTITLE_SIZES.length]
    setSubtitleSize(next)
    saveLocalSettings({ subtitleSize: next })
  }

  const cycleSubtitleBackground = () => {
    const next = SUBTITLE_BACKGROUNDS[(SUBTITLE_BACKGROUNDS.indexOf(subtitleBackground) + 1) % SUBTITLE_BACKGROUNDS.length]
    setSubtitleBackground(next)
    saveLocalSettings({ subtitleBackground: next })
  }

  const cycleSubtitlePosition = () => {
    const next = SUBTITLE_POSITIONS[(SUBTITLE_POSITIONS.indexOf(subtitlePosition) + 1) % SUBTITLE_POSITIONS.length]
    setSubtitlePosition(next)
    saveLocalSettings({ subtitlePosition: next })
  }

  const chooseQuality = (selected: string) => {
    if (selected === selectedQuality.current) return
    const normalizedType = latest.current.streamingType?.trim().toLowerCase()
    const keepPaused = !playing.current && !loading.current && !errorRef.current
    const safeSelection = resolveSafeAvplaySelection(
      resolvedFiles.current,
      selected,
      '',
      normalizedType,
      audioSelection.current
    )
    if (safeSelection.blocked) {
      setNotice(t.playerHevcBlockedError)
      setVisible(true)
      return
    }
    const targetQuality = safeSelection.quality || selected
    const hlsOptions = streamCandidates(
      safeSelection.url,
      safeSelection.files,
      targetQuality,
      audioSelection.current,
      false,
      normalizedType
    )
    if (hlsOptions.length === 0) {
      const mp4Url = findHttpMp4FallbackUrl(safeSelection.files, targetQuality)
      if (mp4Url) {
        flush()
        latest.current.onQualityChange?.(targetQuality)
        if (handoffToHtmlMp4(mp4Url, targetQuality, time.current, keepPaused)) {
          return
        }
      }
      setNotice(t.playerNoQualityUrl)
      setVisible(true)
      return
    }
    let url = getStreamUrl(
      safeSelection.files,
      targetQuality,
      normalizedType,
      { preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http' }
    )
    if (!url || isHttpMp4Url(url)) {
      url = hlsOptions[0]
    }
    url = withHlsAudioIndex(url, audioSelection.current)
    setQuality(targetQuality)
    selectedQuality.current = targetQuality
    latest.current.onQualityChange?.(targetQuality)
    flush()
    void reload(url, time.current, keepPaused)
  }

  const chooseAudio = (index: number) => {
    if (index === audioSelection.current) return
    try {
      const keepPaused = !playing.current && !loading.current && !errorRef.current
      if (hasHlsAudioSegment(stream.current)) {
        const changed = withHlsAudioIndex(stream.current, index)
        flush()
        audioSelection.current = index
        setAudioIndex(index)
        if (props.itemId && audios[index]) saveAudioPreference(props.itemId, audios[index])
        void reload(changed, time.current, keepPaused)
        return
      }
      if (activeEngineRef.current === 'avplay' && nativeAudios[index]) {
        session.current?.selectAudio(nativeAudios[index].index)
        audioSelection.current = index
        setAudioIndex(index)
        if (props.itemId && audios[index]) saveAudioPreference(props.itemId, audios[index])
        return
      }
      const currentFile = resolvedFiles.current.find(f => f.quality === selectedQuality.current)
      const hls4Url = currentFile?.url.hls4
      if (hls4Url && (stream.current !== hls4Url || activeEngineRef.current === 'mse')) {
        audioSelection.current = index
        setAudioIndex(index)
        if (props.itemId && audios[index]) saveAudioPreference(props.itemId, audios[index])
        if (activeEngineRef.current === 'mse') {
          if (!window.webapis?.avplay) throw new Error(t.playerTrackUnavailable)
          switchVodEngine(
            'avplay',
            false,
            t.liveSwitchingEngine.replace('{engine}', 'AVPlay'),
            hls4Url
          )
        } else {
          flush()
          void reload(hls4Url, time.current, keepPaused)
        }
        return
      }
      throw new Error(t.playerTrackUnavailable)
    } catch (audioError) { reportError(audioError) }
  }

  const applySubtitleTrack = async (
    index: number,
    persist: boolean,
    extList: Subtitle[] = externalSubs,
    nativeList: AVPlayTrack[] = nativeSubs
  ): Promise<boolean> => {
    subtitleAbort.current?.abort()
    subtitleAbort.current = null
    cues.current = []
    setSubtitle('')
    nativeSubtitle.current = null
    nativeSubtitleLang.current = null
    if (persist) subtitleRestoredForEpisode.current = true
    try {
      session.current?.selectSubtitle(null)
      if (index < 0) {
        clearNoticeTimer()
        setNotice(prev => (prev === tRef.current.playerLoadingSubtitles ? null : prev))
        setSubtitleIndex(-1)
        if (persist && latest.current.itemId) {
          saveSubtitlePreference(latest.current.itemId, 'off')
        }
        return true
      }
      const external = extList[index]
      if (external) {
        const abort = new AbortController()
        subtitleAbort.current = abort
        clearNoticeTimer()
        setNotice(tRef.current.playerLoadingSubtitles)
        const timer = window.setTimeout(() => abort.abort(), 15000)
        try {
          const loaded = await loadSubtitleCues(external.url, abort.signal)
          if (abort.signal.aborted || subtitleAbort.current !== abort) return false
          cues.current = loaded
          baseCueShift.current = external.shift || 0
          setSubtitleIndex(index)
          setSubtitle(subtitleAt(loaded, time.current - (baseCueShift.current + userCueShiftRef.current)))
          setNotice(prev => (prev === tRef.current.playerLoadingSubtitles ? null : prev))
          if (persist && latest.current.itemId) {
            saveSubtitlePreference(latest.current.itemId, {
              lang: external.lang,
              forced: Boolean(external.forced),
              embed: false
            })
          }
          return true
        } catch (subError) {
          if (abort.signal.aborted || subtitleAbort.current !== abort) return false
          setSubtitleIndex(-1)
          reportError(subError)
          return false
        } finally {
          window.clearTimeout(timer)
          if (subtitleAbort.current === abort) {
            subtitleAbort.current = null
          }
        }
      } else {
        const track = nativeList[index - extList.length]
        if (!track) return false
        session.current?.selectSubtitle(track.index)
        nativeSubtitle.current = track.index
        const lang = nativeTrackLang(track)
        nativeSubtitleLang.current = lang ? lang.toLowerCase() : null
        setSubtitleIndex(index)
        if (persist && latest.current.itemId && lang) {
          saveSubtitlePreference(latest.current.itemId, {
            lang,
            forced: false,
            embed: true
          })
        }
        return true
      }
    } catch (subError) {
      setSubtitleIndex(-1)
      reportError(subError)
      return false
    }
  }
  applySubtitleRef.current = applySubtitleTrack
  const chooseSubtitle = (index: number) => applySubtitleTrack(index, true)

  const episodeChoices: EpisodeChoice[] = (props.seasonsSummary || []).reduce<EpisodeChoice[]>((list, season) => {
    for (const episode of season.episodes) list.push({
      seasonNumber: season.number,
      episodeNumber: episode.number,
      label: `${season.number === 0 ? '' : `S${season.number} `}E${episode.number} ${episode.title || ''}`,
      apply: () => {
        const isCurrent = (props.season === undefined ? season.number === 0 : season.number === props.season)
          && episode.number === props.episode
        if (isCurrent) return
        navigateEpisode(() => props.onPlayEpisode?.(season.number, episode.number))
      }
    })
    return list
  }, [])

  const settingsChoices: Choice[] = [
    {
      id: 'display-letterbox',
      label: `${t.displayMode}: ${t.displayModeLetterbox}`,
      active: displayMode === 'letterbox',
      keepOpen: true,
      apply: () => chooseDisplayMode('letterbox')
    },
    {
      id: 'display-fullscreen',
      label: `${t.displayMode}: ${t.displayModeFullscreen}`,
      active: displayMode === 'fullscreen',
      keepOpen: true,
      apply: () => chooseDisplayMode('fullscreen')
    },
    {
      id: 'display-auto',
      label: `${t.displayMode}: ${t.displayModeAuto}`,
      active: displayMode === 'auto',
      keepOpen: true,
      apply: () => chooseDisplayMode('auto')
    },
    {
      id: 'vod-engine',
      label: `${t.liveEngine}: ${activeEngine === 'mse' ? 'MSE (hls.js)' : 'AVPlay'}`,
      hint: activeEngine === 'mse' ? t.playerEngineMseHint : t.playerEngineAvplayHint,
      active: true,
      keepOpen: false,
      disabled: activeEngine === 'avplay' ? !canSwitchToMse : !window.webapis?.avplay,
      apply: () => {
        const nextEngine: VodEngine = activeEngine === 'avplay' ? 'mse' : 'avplay'
        switchVodEngine(
          nextEngine,
          true,
          t.liveSwitchingEngine.replace('{engine}', nextEngine === 'mse' ? 'MSE' : 'AVPlay')
        )
      }
    },
    ...(deviceInfoLoading
      ? [{
          id: 'device-loading',
          label: t.playerSettingsLoading,
          disabled: true,
          keepOpen: true,
          apply: () => {}
        }]
      : deviceInfoError
        ? [{
            id: 'device-error',
            label: t.playerSettingsLoadError,
            keepOpen: true,
            apply: () => setSettingsReloadTick(n => n + 1)
          }]
        : deviceInfo
          ? [
              {
                id: 'flag-4k',
                label: `${t.support4k}: ${deviceInfo.settings.support4k ? t.on : t.off}`,
                active: Boolean(deviceInfo.settings.support4k),
                keepOpen: true,
                disabled: deviceSaving,
                apply: () => {
                  const next = deviceInfo.settings.support4k ? 0 : 1
                  applyDeviceSettingChange(
                    { support4k: next },
                    prev => ({ ...prev, settings: { ...prev.settings, support4k: next } })
                  )
                }
              },
              {
                id: 'flag-hevc',
                label: `${t.supportHevc}: ${deviceInfo.settings.supportHevc ? t.on : t.off}`,
                hint: hevcConfirmPending === 'supportHevc' ? t.playerHevcConfirmAgain : t.playerHevcHint,
                active: Boolean(deviceInfo.settings.supportHevc),
                keepOpen: true,
                disabled: deviceSaving,
                apply: () => {
                  const next = deviceInfo.settings.supportHevc ? 0 : 1
                  if (next === 1 && typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel()) {
                    if (hevcConfirmPending !== 'supportHevc') {
                      setHevcConfirmPending('supportHevc')
                      showTransientNotice(t.playerHevcConfirmAgain, 5000)
                      return
                    }
                    setHevcConfirmPending(null)
                    if (typeof setHevcUserOverride === 'function') setHevcUserOverride(true)
                  } else {
                    setHevcConfirmPending(null)
                    if (next === 0 && !deviceInfo.settings.supportHdr && typeof setHevcUserOverride === 'function') {
                      setHevcUserOverride(false)
                    }
                  }
                  applyDeviceSettingChange(
                    { supportHevc: next },
                    prev => ({ ...prev, settings: { ...prev.settings, supportHevc: next } })
                  )
                }
              },
              {
                id: 'flag-hdr',
                label: `${t.supportHdr}: ${deviceInfo.settings.supportHdr ? t.on : t.off}`,
                hint: hevcConfirmPending === 'supportHdr'
                  ? t.playerHevcConfirmAgain
                  : (typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel() ? t.playerHevcHint : undefined),
                active: Boolean(deviceInfo.settings.supportHdr),
                keepOpen: true,
                disabled: deviceSaving,
                apply: () => {
                  const next = deviceInfo.settings.supportHdr ? 0 : 1
                  if (next === 1 && typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel()) {
                    if (hevcConfirmPending !== 'supportHdr') {
                      setHevcConfirmPending('supportHdr')
                      showTransientNotice(t.playerHevcConfirmAgain, 5000)
                      return
                    }
                    setHevcConfirmPending(null)
                    if (typeof setHevcUserOverride === 'function') setHevcUserOverride(true)
                  } else {
                    setHevcConfirmPending(null)
                    if (next === 0 && !deviceInfo.settings.supportHevc && typeof setHevcUserOverride === 'function') {
                      setHevcUserOverride(false)
                    }
                  }
                  applyDeviceSettingChange(
                    { supportHdr: next },
                    prev => ({ ...prev, settings: { ...prev.settings, supportHdr: next } })
                  )
                }
              },
              ...deviceInfo.settings.serverLocation.map(server => ({
                id: `server-${server.id}`,
                label: `${t.server}: ${server.label}`,
                active: server.selected === 1,
                keepOpen: true,
                disabled: deviceSaving,
                apply: () => {
                  if (server.selected === 1) {
                    setPanel(null)
                    return
                  }
                  applyDeviceSettingChange(
                    { serverLocation: server.id },
                    prev => ({
                      ...prev,
                      settings: {
                        ...prev.settings,
                        serverLocation: prev.settings.serverLocation.map(opt => ({
                          ...opt,
                          selected: opt.id === server.id ? 1 : 0
                        }))
                      }
                    })
                  )
                }
              }))
            ]
          : [])
  ]

  const choices: Record<Panel, Choice[]> = {
    quality: qualities.map(value => ({ id: `q-${value}`, label: value, active: value === quality, apply: () => chooseQuality(value) })),
    audio: (audios.length ? audios.map(getAudioTrackName) : nativeAudios.map(trackLabel))
      .map((label, index) => ({ id: `a-${index}`, label, active: index === audioIndex, apply: () => chooseAudio(index) })),
    subtitles: [
      { id: 'sub-off', label: t.subtitlesOff, active: subtitleIndex === -1, apply: () => void chooseSubtitle(-1) },
      ...externalSubs.map((sub, index) => ({
        id: `sub-ext-${index}`,
        label: subtitleLanguageLabel(sub.lang, sub.forced),
        active: subtitleIndex === index,
        apply: () => void chooseSubtitle(index)
      })),
      ...nativeSubs.map((track, index) => ({
        id: `sub-nat-${track.index}`,
        label: trackLabel(track),
        active: subtitleIndex === externalSubs.length + index,
        apply: () => void chooseSubtitle(externalSubs.length + index)
      })),
      ...(activeExternalSubtitle
        ? [
            {
              id: 'sub-shift-minus',
              label: t.subtitleShiftMinus,
              keepOpen: true,
              apply: () => adjustSubtitleShift(-SUBTITLE_SHIFT_STEP)
            },
            {
              id: 'sub-shift-plus',
              label: t.subtitleShiftPlus,
              keepOpen: true,
              apply: () => adjustSubtitleShift(SUBTITLE_SHIFT_STEP)
            },
            {
              id: 'sub-shift-reset',
              label: t.subtitleShiftReset.replace('{shift}', formatSubtitleShift(userCueShift, t.secondShort)),
              keepOpen: true,
              apply: () => resetSubtitleShift()
            }
          ]
        : []),
      {
        id: 'sub-style-size',
        label: `${t.subtitleSize}: ${subtitleSizeLabel(subtitleSize)}`,
        keepOpen: true,
        apply: cycleSubtitleSize
      },
      {
        id: 'sub-style-bg',
        label: `${t.subtitleBg}: ${subtitleBgLabel(subtitleBackground)}`,
        keepOpen: true,
        apply: cycleSubtitleBackground
      },
      {
        id: 'sub-style-pos',
        label: `${t.subtitlePos}: ${subtitlePosLabel(subtitlePosition)}`,
        keepOpen: true,
        apply: cycleSubtitlePosition
      }
    ],
    episodes: episodeChoices,
    settings: settingsChoices
  }

  const openPanel = (target: Panel) => {
    if (!choices[target].length) { setNotice(t.playerNoOptions); setVisible(true); return }
    let nextIndex = 0
    if (target === 'quality') {
      nextIndex = Math.max(0, qualities.indexOf(quality))
    } else if (target === 'audio') {
      nextIndex = Math.max(0, Math.min(audioIndex, choices.audio.length - 1))
    } else if (target === 'subtitles') {
      nextIndex = Math.max(0, Math.min(subtitleIndex + 1, choices.subtitles.length - 1))
    } else if (target === 'episodes') {
      const currentEpisodeIdx = episodeChoices.findIndex(choice =>
        (props.season === undefined ? choice.seasonNumber === 0 : choice.seasonNumber === props.season)
        && choice.episodeNumber === props.episode
      )
      nextIndex = Math.max(0, currentEpisodeIdx)
    } else if (target === 'settings') {
      nextIndex = displayMode === 'fullscreen' ? 1 : displayMode === 'auto' ? 2 : 0
    }
    setChoiceIndex(nextIndex)
    setPanel(target)
    setVisible(true)
  }

  const handleDeadCdnAction = () => {
    const prompt = deadCdnPromptRef.current
    if (!prompt) return
    if (prompt.suggestedId !== null && deviceInfoRef.current) {
      const suggestedId = prompt.suggestedId
      applyDeviceSettingChange(
        { serverLocation: suggestedId },
        prev => ({
          ...prev,
          settings: {
            ...prev.settings,
            serverLocation: prev.settings.serverLocation.map(opt => ({
              ...opt,
              selected: opt.id === suggestedId ? 1 : 0
            }))
          }
        }),
        { forceAutoplay: true }
      )
    } else {
      openPanel('settings')
    }
  }

  const buttons: Choice[] = [
    { id: 'btn-play', label: isPlaying ? `Ⅱ ${t.pause}` : `▶ ${t.play}`, apply: toggle },
    { id: 'btn-quality', label: `1 · ${quality || t.quality}`, apply: () => openPanel('quality') },
    { id: 'btn-audio', label: `2 · ${t.audio}`, apply: () => openPanel('audio') },
    { id: 'btn-subtitles', label: `3 · ${t.subtitles}`, apply: () => openPanel('subtitles') },
    ...(choices.episodes.length ? [{ id: 'btn-episodes', label: `4 · ${t.episodes}`, apply: () => openPanel('episodes') }] : []),
    { id: 'btn-settings', label: `5 · ${t.playerSettings}`, apply: () => openPanel('settings') },
    ...(props.onPlayPreviousEpisode ? [{ id: 'btn-prev', label: `◀ ${t.previousEpisode}`, apply: () => navigateEpisode(props.onPlayPreviousEpisode) }] : []),
    ...(props.onPlayNextEpisode ? [{ id: 'btn-next', label: `${t.nextEpisode} ▶`, apply: () => navigateEpisode(props.onPlayNextEpisode) }] : [])
  ]
  const safeButtonIndex = Math.min(buttonIndex, Math.max(0, buttons.length - 1))
  const activePanelLength = panel ? choices[panel].length : 0

  useEffect(() => {
    setButtonIndex(prev => Math.min(prev, Math.max(0, buttons.length - 1)))
  }, [buttons.length])

  useEffect(() => {
    if (!panel || activePanelLength <= 0) return
    setChoiceIndex(prev => Math.min(prev, activePanelLength - 1))
  }, [panel, activePanelLength])

  const activatePanelChoice = (choice?: Choice) => {
    if (!choice || choice.disabled) return
    choice.apply()
    if (!choice.keepOpen) setPanel(null)
  }

  const keydownRef = useRef<(event: KeyboardEvent) => void>(() => {})
  keydownRef.current = (event: KeyboardEvent) => {
    const key = event.keyCode
    const skipPromptVisible = Boolean(activeSkipRef.current && !toolbar && !panel && !error)
    const deadBannerVisible = Boolean(deadCdnPromptRef.current && buffering && !toolbar && !panel && !error)
    if (key === KEY_CODES.BACK || key === KEY_CODES.TIZEN_BACK || key === KEY_CODES.BACKSPACE) {
      if (panel) { setPanel(null); setHevcConfirmPending(null) }
      else if (skipPromptVisible) dismissSkipSegment()
      else leave()
    } else if (key === KEY_CODES.RED || key === 49) openPanel('quality')
    else if (key === KEY_CODES.GREEN || key === 50) openPanel('audio')
    else if (key === KEY_CODES.YELLOW || key === 51) openPanel('subtitles')
    else if (key === KEY_CODES.BLUE || key === 52) openPanel('episodes')
    else if (key === 53) openPanel('settings')
    else if (key === KEY_CODES.PLAY_PAUSE || key === KEY_CODES.TIZEN_PLAY_PAUSE || key === 32) toggle()
    else if (key === KEY_CODES.PLAY) {
      if (restoreFailed.current) {
        restoreFailed.current = false
        recoveryAttempts.current = 0
        stableSeconds.current = 0
        void reload(stream.current, time.current, false, true)
      } else {
        recoveryAttempts.current = 0
        stableSeconds.current = 0
        try { session.current?.play() } catch (playError) { reportError(playError) }
      }
    }
    else if (key === KEY_CODES.PAUSE) { try { session.current?.pause(); flush() } catch (pauseError) { reportError(pauseError) } }
    else if (key === KEY_CODES.STOP) leave()
    else if (key === KEY_CODES.REWIND) seek(-30)
    else if (key === KEY_CODES.FAST_FORWARD) seek(30)
    else if (panel) {
      if (key === KEY_CODES.UP) setChoiceIndex(Math.max(0, choiceIndex - 1))
      else if (key === KEY_CODES.DOWN) setChoiceIndex(Math.min(Math.max(0, choices[panel].length - 1), choiceIndex + 1))
      else if (key === KEY_CODES.ENTER) activatePanelChoice(choices[panel][choiceIndex])
      else return
    } else if (key === KEY_CODES.UP) { setVisible(true); setToolbar(true); setButtonIndex(0) }
    else if (key === KEY_CODES.DOWN) { setToolbar(false); setVisible(false) }
    else if (key === KEY_CODES.LEFT || key === KEY_CODES.RIGHT) {
      const delta = key === KEY_CODES.LEFT ? -1 : 1
      if (toolbar) setButtonIndex(Math.max(0, Math.min(buttons.length - 1, safeButtonIndex + delta)))
      else seek(delta * 10)
    } else if (key === KEY_CODES.ENTER) {
      if (toolbar) buttons[safeButtonIndex]?.apply()
      else if (deadBannerVisible) handleDeadCdnAction()
      else if (skipPromptVisible && activeSkipRef.current) executeSkipSegment(activeSkipRef.current)
      else toggle()
    } else if (key === 457) { setVisible(true); setToolbar(true) }
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keydownRef.current(event)
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    document.querySelector('.samsung-player .player-panel-item.focused, .samsung-player .player-panel-item.selected')?.scrollIntoView({ block: 'nearest' })
  }, [panel, choiceIndex])

  const nowDate = new Date(clockNow)
  const currentClockText = formatClockTime(nowDate)
  const endsAtText = !live && duration > 0
    ? t.playerEndsAt.replace('{time}', formatClockTime(new Date(clockNow + Math.max(0, duration - currentTime) * 1000)))
    : null
  const panelTitleKey = panel === 'quality'
    ? 'quality'
    : panel === 'audio'
      ? 'audio'
      : panel === 'subtitles'
        ? 'subtitles'
        : panel === 'episodes'
          ? 'episodes'
          : 'playerSettings'
  const subtitleClass = `samsung-subtitle samsung-subtitle-size-${subtitleSize} samsung-subtitle-bg-${subtitleBackground} samsung-subtitle-pos-${subtitlePosition}`
  const skipPromptLabel = activeSkip
    ? activeSkip.kind === 'intro'
      ? t.skipIntro
      : activeSkip.kind === 'recap'
        ? t.skipRecap
        : props.onPlayNextEpisode
          ? t.skipOutroNext
          : t.skipOutroCredits
    : null

  const loadingStageText = startupStage === 'resuming' && resumeTargetSec > 0
    ? t.playerStageResuming.replace('{time}', formatTime(resumeTargetSec))
    : bufferPercent > 0
      ? t.playerStageBuffering.replace('{percent}', String(bufferPercent))
      : startupStage === 'preparing'
        ? t.playerStagePreparing
        : startupStage === 'connecting'
          ? t.playerStageConnecting
          : t.loading

  const deadCdnBannerText = deadCdnPrompt
    ? deadCdnPrompt.suggestedId !== null && deadCdnPrompt.suggestedLabel
      ? t.playerDeadCdnSwitch
          .replace('{current}', deadCdnPrompt.currentLabel)
          .replace('{suggested}', deadCdnPrompt.suggestedLabel)
      : t.playerDeadCdnOpenSettings.replace('{current}', deadCdnPrompt.currentLabel)
    : null

  return <div class={`player-screen samsung-player${activeEngine === 'mse' ? ' vod-engine-mse' : ''}`}>
    {activeEngine === 'avplay' && (
      <object class="samsung-video" type="application/avplayer" aria-label="Samsung AVPlay" />
    )}
    <video
      ref={mseVideoRef}
      class={`samsung-vod-mse-video${activeEngine === 'avplay' ? ' is-hidden' : ''}`}
      playsInline
    />
    {buffering && <div class="samsung-buffer" role="status"><div class="spinner spinner-md" />{loadingStageText}</div>}
    {deadCdnPrompt && deadCdnBannerText && buffering && !error && !panel && (
      <div class="samsung-dead-cdn-banner" role="alert" onClick={handleDeadCdnAction}>
        <div class="samsung-dead-cdn-title">{deadCdnBannerText}</div>
        <div class="samsung-dead-cdn-hint">{t.playerDeadCdnHint}</div>
      </div>
    )}
    {subtitle && <div class={subtitleClass}><span class="samsung-subtitle-text">{subtitle}</span></div>}
    {activeSkip && skipPromptLabel && !panel && !toolbar && !error && (
      <button
        type="button"
        class="samsung-skip-prompt"
        onClick={() => executeSkipSegment(activeSkip)}
      >
        {skipPromptLabel}
      </button>
    )}
    {(visible || error || notice) && <div class="player-overlay">
      <div class="player-top">
        <h1 class="player-title">{props.title}</h1>
        <div class="samsung-clock">
          <span class="samsung-clock-now">{currentClockText}</span>
          {endsAtText && <span class="samsung-clock-ends">{endsAtText}</span>}
          <span class="vod-engine-badge">{activeEngine === 'mse' ? 'MSE' : 'AVPlay'}</span>
        </div>
      </div>
      {error && <div class="samsung-message" role="alert">{error}<br />{t.playerRetryOrBack}</div>}
      {notice && !error && <div class="samsung-message" role="status">{notice}</div>}
      <div class="player-bottom">
        {seekDelta !== null && seekDelta !== 0 && (
          <div class="samsung-seek-badge-row">
            <span class="samsung-seek-badge">{formatSeekDelta(seekDelta, t.secondShort)}</span>
          </div>
        )}
        <div class="player-progress-bar"><div class="player-progress-current" style={{ width: `${duration > 0 ? Math.min(100, currentTime / duration * 100) : 0}%` }} /></div>
        <div class="player-time"><span>{formatTime(currentTime)}</span><span>{live ? 'LIVE' : formatTime(duration)}</span></div>
        <div class="samsung-controls">{buttons.map((button, index) => <button type="button" class={toolbar && index === safeButtonIndex ? 'focused' : ''} onClick={button.apply} key={button.id || button.label}>{button.label}</button>)}</div>
        <p class="samsung-help">{t.playerRemoteHelp}</p>
      </div>
    </div>}
    {panel && <div class={`player-panel${panel === 'settings' ? ' samsung-settings-panel' : ''}`}><h2 class="player-panel-title">{t[panelTitleKey]}</h2>
      <div class="player-panel-list">{choices[panel].map((choice, index) => (
        <button
          type="button"
          key={choice.id || `${index}-${choice.label}`}
          class={`player-panel-item${index === choiceIndex ? ' selected focused' : ''}${choice.active ? ' is-active-option' : ''}${choice.disabled ? ' player-panel-item-muted' : ''}`}
          disabled={choice.disabled}
          onClick={() => { setChoiceIndex(index); activatePanelChoice(choice) }}
        >
          <span class="samsung-panel-item-body">
            <span class="samsung-panel-item-row">
              <span class="samsung-panel-item-label">{choice.label}</span>
              {choice.active && <span class="samsung-panel-item-check" aria-hidden="true">✓</span>}
            </span>
            {choice.hint && <span class="samsung-panel-item-hint">{choice.hint}</span>}
          </span>
        </button>
      ))}</div>
    </div>}
  </div>
}
