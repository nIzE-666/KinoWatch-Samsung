import { useState, useEffect, useRef, useCallback, useMemo } from 'preact/hooks'
import type { EpisodePlayCallbackResult, EpisodePlayOutcome, PlaybackProgressTarget, PlayerProps } from './PlayerScreen'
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
  validateSkipSegmentForDuration,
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
import {
  findHttpMp4FallbackUrl,
  isHttpMp4Url,
  typedStreamCandidates,
  type StreamCandidateType,
  type TypedStreamCandidate
} from '../tizen/streamCandidates'
import { SamsungVodMsePlayer, stripAc3DefaultParam, type SamsungPlayerSession, type VodMseLoadOptions } from '../tizen/vodMse'
import { playerDiagnostic } from '../tizen/diagnostics'
import { loadSubtitleCues, subtitleAt, type SubtitleCue } from '../tizen/subtitleCues'
import { canUseVodMseHls } from '../player/mseHls'
import {
  filterSafeVideoFiles,
  getAvailableQualities,
  getStreamUrlWithType,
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
  type SavedSubtitlePreference,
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
interface DeadCdnPrompt {
  currentLabel: string
  suggestedId: number | null
  suggestedLabel: string | null
  cdnHost: string
}

const PANEL_WINDOW_RADIUS = 15
const PANEL_WINDOW_THRESHOLD = 40
const PANEL_ITEM_HEIGHT = 56

interface FlatEpisodeEntry {
  seasonNumber: number
  episodeNumber: number
  title: string
}

const SEEK_DEBOUNCE_MS = 450
const SEEK_REPEAT_WINDOW_MS = 450
const SEEK_STEP_BASE_SEC = 10
const SEEK_STEP_MEDIUM_SEC = 30
const SEEK_STEP_FAST_SEC = 60

/** Progressive seek step for rapid/held arrow repeats: 1..4 -> 10s, 5..9 -> 30s, 10+ -> 60s (#83). */
export function computeAcceleratedSeekStep(streakCount: number): number {
  if (streakCount >= 10) return SEEK_STEP_FAST_SEC
  if (streakCount >= 5) return SEEK_STEP_MEDIUM_SEC
  return SEEK_STEP_BASE_SEC
}
const MAX_RECOVERY_ATTEMPTS = 2
const STABLE_PLAYBACK_TICKS_FOR_RESET = 5
const BUFFER_THROTTLE_MS = 200
const BUFFER_THROTTLE_STEP = 5
const SUBTITLE_SHIFT_STEP = 0.5
const SUBTITLE_SHIFT_MIN = -30
const SUBTITLE_SHIFT_MAX = 30
const TRANSIENT_NOTICE_MS = 3000
const CDN_PROBE_DEFER_MS = 250
const AMBIGUOUS_CDN_BANNER_DELAY_MS = 3500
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
  const abs = Math.abs(delta)
  if (abs >= 60) {
    return `${sign}${formatTime(abs)}`
  }
  return `${sign}${abs} ${secondShort}`
}

const ISO_LANG_CANON: Record<string, string> = {
  en: 'eng', eng: 'eng', english: 'eng',
  ru: 'rus', rus: 'rus', russian: 'rus',
  de: 'deu', deu: 'deu', ger: 'deu', german: 'deu',
  uk: 'ukr', ukr: 'ukr', ukrainian: 'ukr',
  fr: 'fra', fra: 'fra', fre: 'fra', french: 'fra',
  es: 'spa', spa: 'spa', spanish: 'spa',
  it: 'ita', ita: 'ita', italian: 'ita',
  ja: 'jpn', jpn: 'jpn', japanese: 'jpn',
  ko: 'kor', kor: 'kor', korean: 'kor',
  zh: 'zho', zho: 'zho', chi: 'zho', chinese: 'zho',
  pl: 'pol', pol: 'pol', polish: 'pol',
  pt: 'por', por: 'por', portuguese: 'por',
  tr: 'tur', tur: 'tur', turkish: 'tur'
}

function normalizeLangCode(raw?: string | null): string {
  const cleaned = String(raw || '').trim().toLowerCase().split(/[-_\s]/)[0]
  if (!cleaned) return ''
  return ISO_LANG_CANON[cleaned] || cleaned
}

function canonicalStreamUrlForMatch(url?: string): string {
  if (!url) return ''
  return withHlsAudioIndex(stripAc3DefaultParam(url), 0)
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
    // Compare normalized URLs (ignoring rewritten HLS audio segment and ?ac3default=1)
    // and ONLY keep rawUrl if it actually belongs to a verified safe file!
    const rawCanon = canonicalStreamUrlForMatch(rawUrl)
    const rawMatchesSafeClassicHls = Boolean(rawCanon) && safeAtQuality.some(f =>
      canonicalStreamUrlForMatch(f.url.hls) === rawCanon
    )
    const rawBelongsToSafeFile = rawMatchesSafeClassicHls || (Boolean(rawCanon) && safeAtQuality.some(f =>
      canonicalStreamUrlForMatch(f.url.hls4) === rawCanon ||
      canonicalStreamUrlForMatch(f.url.hls2) === rawCanon
    ))
    const rawMatchesUnsafe = matchingFiles.some(f =>
      isUnsafeHevcMain10File(f) && Boolean(rawCanon) && (
        canonicalStreamUrlForMatch(f.url.hls) === rawCanon ||
        canonicalStreamUrlForMatch(f.url.hls4) === rawCanon ||
        canonicalStreamUrlForMatch(f.url.hls2) === rawCanon ||
        canonicalStreamUrlForMatch(f.url.http) === rawCanon
      )
    )
    let resolvedUrl = ''
    let isClassicHlsUrl = false
    if (rawBelongsToSafeFile) {
      resolvedUrl = rawUrl
      isClassicHlsUrl = rawMatchesSafeClassicHls
    } else {
      const picked = getStreamUrlWithType(safeAtQuality, targetQuality, normalizedType, {
        preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http'
      })
      resolvedUrl = picked?.url || ''
      isClassicHlsUrl = picked?.type === 'hls'
    }
    return {
      files: safeFiles,
      quality: targetQuality,
      url: resolvedUrl && isClassicHlsUrl ? withHlsAudioIndex(resolvedUrl, audioIndex) : resolvedUrl,
      blocked: !resolvedUrl,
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
  const nextPicked = getStreamUrlWithType(safeFiles, nextQuality, normalizedType, {
    preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http'
  })
  const nextUrl = nextPicked?.url || ''
  return {
    files: safeFiles,
    quality: nextQuality,
    url: nextUrl && nextPicked?.type === 'hls' ? withHlsAudioIndex(nextUrl, audioIndex) : nextUrl,
    blocked: !nextUrl,
    fallbackQualityNotice: nextQuality
  }
}

/**
 * Resolve a muxed classic HLS URL safe for `hls.light.mjs` MSE playback.
 * Never returns demuxed `urls.hls4`, `urls.hls2`, or unverified anonymous `.m3u8` URLs
 * (even when a path happens to contain `master-v1a1.m3u8`) because `hls.light.mjs`
 * omits AudioTrackController.
 */
function findMuxedClassicHlsUrl(
  files: VideoFile[],
  quality: string,
  fallbackUrl: string,
  audioIndex: number,
  streamingType?: string
): string | null {
  const normalizedType = streamingType?.trim().toLowerCase()
  if (normalizedType === 'hls4' || normalizedType === 'hls2' || normalizedType === 'http') {
    return null
  }
  if (files.length > 0) {
    const unsafeModel = typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel()
    const candidateFiles = unsafeModel ? filterSafeVideoFiles(files, true) : files
    const pool = candidateFiles.length > 0 ? candidateFiles : files
    const file = pool.find(f => f.quality === quality) || (!quality && pool.length === 1 ? pool[0] : undefined)
    if (!file) return null
    return file.url.hls ? withHlsAudioIndex(file.url.hls, audioIndex) : null
  }
  // Without file metadata, only trust an explicit 'hls' streamType; never guess muxed classic HLS
  // from filename patterns like /hls4/master-v1a1.m3u8 when streamType is unknown.
  if (normalizedType === 'hls' && fallbackUrl && /\.m3u8(?:\?|$|#)/i.test(fallbackUrl)) {
    return withHlsAudioIndex(fallbackUrl, audioIndex)
  }
  return null
}

function isSameStreamUrlIgnoringAc3(a: string, b: string): boolean {
  if (!a || !b) return false
  return stripAc3DefaultParam(a) === stripAc3DefaultParam(b)
}

function findMatchingNativeAudioTrack(
  nativeAudios: AVPlayTrack[],
  audios: Array<{ lang?: string }>,
  requestedIndex: number
): AVPlayTrack | undefined {
  if (requestedIndex < 0 || nativeAudios.length === 0) return undefined
  const targetLang = normalizeLangCode(audios[requestedIndex]?.lang)
  if (targetLang) {
    let targetOccurrence = 0
    for (let i = 0; i < requestedIndex && i < audios.length; i++) {
      if (normalizeLangCode(audios[i]?.lang) === targetLang) {
        targetOccurrence += 1
      }
    }
    const langMatches = nativeAudios.filter(track => normalizeLangCode(nativeTrackLang(track)) === targetLang)
    if (langMatches[targetOccurrence]) return langMatches[targetOccurrence]
    // Never substitute another track (either a mismatched language OR a lower-order occurrence
    // of the same language, e.g. Studio A when Studio B was requested) when native tracks
    // expose language metadata and the requested variant is absent.
    const anyNativeHasLang = nativeAudios.some(track => Boolean(normalizeLangCode(nativeTrackLang(track))))
    if (anyNativeHasLang) return undefined
  }
  return nativeAudios[requestedIndex]
}

function findConfirmedDefaultCatalogIndex(
  audioTracks: AVPlayTrack[],
  catalogAudios: Array<{ lang?: string }>
): number {
  if (audioTracks.length === 0 || catalogAudios.length === 0) return -1
  const defaultNativeLang = normalizeLangCode(nativeTrackLang(audioTracks[0]))
  if (!defaultNativeLang) return 0
  const matchIdx = catalogAudios.findIndex(a => normalizeLangCode(a.lang) === defaultNativeLang)
  return matchIdx >= 0 ? matchIdx : -1
}

interface NativeAudioIdentity {
  lang: string
  occurrence: number
  fallbackIndex: number
}

function describeNativeAudioChoice(
  nativeAudios: AVPlayTrack[],
  listIndex: number
): NativeAudioIdentity | null {
  const track = nativeAudios[listIndex]
  if (!track) return null
  const lang = normalizeLangCode(nativeTrackLang(track))
  let occurrence = 0
  if (lang) {
    for (let i = 0; i < listIndex; i++) {
      if (normalizeLangCode(nativeTrackLang(nativeAudios[i])) === lang) {
        occurrence += 1
      }
    }
  }
  return { lang, occurrence, fallbackIndex: listIndex }
}

function matchNativeAudioByIdentity(
  nativeAudios: AVPlayTrack[],
  identity: NativeAudioIdentity
): { track: AVPlayTrack; listIndex: number } | null {
  if (nativeAudios.length === 0) return null
  if (identity.lang) {
    let seen = 0
    for (let i = 0; i < nativeAudios.length; i++) {
      if (normalizeLangCode(nativeTrackLang(nativeAudios[i])) === identity.lang) {
        if (seen === identity.occurrence) {
          return { track: nativeAudios[i], listIndex: i }
        }
        seen += 1
      }
    }
    const anyNativeHasLang = nativeAudios.some(t => Boolean(normalizeLangCode(nativeTrackLang(t))))
    if (anyNativeHasLang) return null
  }
  const direct = nativeAudios[identity.fallbackIndex]
  return direct ? { track: direct, listIndex: identity.fallbackIndex } : null
}

function isCancelledOrFailedOutcome(outcome: void | boolean | EpisodePlayOutcome): boolean {
  return outcome === false || outcome === 'cancelled' || outcome === 'failed'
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
  const engineSwitchRafFallbackRef = useRef(0)
  const pendingEngineSwitchRef = useRef<{
    engine: VodEngine
    resumeTime: number
    paused: boolean
    notice: string | null
    overrideUrl?: string
  } | null>(null)
  const mseFallbackTriedRef = useRef(false)
  const transitioningEpisodeRef = useRef(false)
  const preservedBookmarkSecRef = useRef<number | null>(null)
  const loadStartedAtRef = useRef(0)
  const deadCdnDeferTimerRef = useRef(0)
  const cdnAuthRefreshTriedRef = useRef(false)

  const [activeEngine, setActiveEngine] = useState<VodEngine>(() => resolveInitialEngine(
    props,
    props.files || [],
    props.initialQuality || '',
    props.initialAudioIndex || 0
  ))
  const activeEngineRef = useRef<VodEngine>(activeEngine)
  activeEngineRef.current = activeEngine
  const initialEngineResolvedRef = useRef(true)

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
  const subtitleOpRef = useRef<{
    controller: AbortController
    timedOut: boolean
    superseded: boolean
    loadSeq: number
    trackKey: string
  } | null>(null)
  const nativeSubtitle = useRef<number | null>(null)
  const nativeSubtitleLang = useRef<string | null>(null)
  const activeSubtitlePrefRef = useRef<SavedSubtitlePreference | null>(null)
  const subtitleRestoredForEpisode = useRef(false)
  const applySubtitleRef = useRef<(index: number, persist: boolean, extList?: Subtitle[], nativeList?: AVPlayTrack[]) => Promise<boolean>>(async () => false)
  const lastDisplayedSecond = useRef(-1)
  const pendingSeek = useRef<number | null>(null)
  const seekOriginRef = useRef<number | null>(null)
  const seekStreakRef = useRef<{ direction: -1 | 1 | 0; count: number; lastAt: number }>({ direction: 0, count: 0, lastAt: 0 })
  const seekTimer = useRef(0)
  const seekInFlight = useRef(false)
  const commitPendingSeekRef = useRef<() => void>(() => {})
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
  const [enableIntroSkip, setEnableIntroSkip] = useState<boolean>(() => getLocalSettings().enableIntroSkip !== false)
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
  const [panelScrollAnchor, setPanelScrollAnchor] = useState<number | null>(null)
  const [quality, setQuality] = useState(props.initialQuality || '')
  const [audioIndex, setAudioIndex] = useState(-1)
  const audioSelection = useRef(-1)
  const requestedAudioIndexRef = useRef(props.initialAudioIndex || 0)
  const requestedNativeAudioRef = useRef<NativeAudioIdentity | null>(null)
  const activeCandidateTypeRef = useRef<StreamCandidateType | null>(null)
  const explicitAudioChoiceRef = useRef(false)
  const userPausedIntentRef = useRef(Boolean(props.initialPaused))
  const candidateStartedRef = useRef(false)
  const [subtitleIndex, setSubtitleIndex] = useState(-1)
  const subtitleIndexRef = useRef(-1)
  subtitleIndexRef.current = subtitleIndex
  const [error, setError] = useState<string | null>(null)
  const errorRef = useRef<string | null>(null)
  errorRef.current = error
  const [notice, setNotice] = useState<string | null>(null)
  const overlayVisible = Boolean(visible || error || notice)
  const overlayVisibleRef = useRef(overlayVisible)
  overlayVisibleRef.current = overlayVisible

  const clearNoticeTimer = useCallback(() => {
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = 0
  }, [])

  const cancelEngineSwitchTimers = useCallback(() => {
    window.clearTimeout(engineSwitchTimerRef.current)
    engineSwitchTimerRef.current = 0
    window.clearTimeout(engineSwitchRafFallbackRef.current)
    engineSwitchRafFallbackRef.current = 0
    if (engineSwitchRafRef.current) {
      window.cancelAnimationFrame(engineSwitchRafRef.current)
      engineSwitchRafRef.current = 0
    }
  }, [])

  const stopCdnProbe = useCallback(() => {
    window.clearTimeout(probeDeferTimerRef.current)
    probeDeferTimerRef.current = 0
    window.clearTimeout(deadCdnDeferTimerRef.current)
    deadCdnDeferTimerRef.current = 0
    probeAbortRef.current?.abort()
    probeAbortRef.current = null
    if (deadCdnPromptRef.current !== null) {
      deadCdnPromptRef.current = null
      setDeadCdnPrompt(null)
    }
  }, [])

  const abortSubtitleLoad = useCallback(() => {
    const op = subtitleOpRef.current
    if (op) {
      op.superseded = true
      op.controller.abort()
      subtitleOpRef.current = null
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

  const resetSeekAcceleration = useCallback(() => {
    seekStreakRef.current = { direction: 0, count: 0, lastAt: 0 }
  }, [])

  const clearPendingSeek = useCallback(() => {
    window.clearTimeout(seekTimer.current)
    seekTimer.current = 0
    pendingSeek.current = null
    seekOriginRef.current = null
    seekInFlight.current = false
    resetSeekAcceleration()
    setSeekDelta(null)
  }, [resetSeekAcceleration])

  const flushWithTarget = useCallback((target?: PlaybackProgressTarget) => {
    const callback = latest.current.onTimeUpdate
    if (!callback) return
    if (typeof getAuthSessionGeneration === 'function' && sessionAuthGenRef.current !== getAuthSessionGeneration()) {
      return
    }
    if (!Number.isFinite(time.current) || Math.floor(time.current) <= 0) return
    const preserved = preservedBookmarkSecRef.current
    if (preserved !== null) {
      if (time.current < preserved) return
      preservedBookmarkSecRef.current = null
    }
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

  const navigateEpisode = useCallback((callback?: () => EpisodePlayCallbackResult) => {
    if (!callback || transitioningEpisodeRef.current) return
    const startSeq = loadSequence.current
    const startTarget = activeTarget.current
    const wasPlaying = playing.current
    transitioningEpisodeRef.current = true
    flush()
    skipCleanupFlush.current = true
    stopCdnProbe()
    clearPendingSeek()
    try { session.current?.pause() } catch { /* ignore */ }
    const restoreAfterCancelOrFail = () => {
      if (!mountedRef.current || loadSequence.current !== startSeq || activeTarget.current !== startTarget) {
        return
      }
      transitioningEpisodeRef.current = false
      skipCleanupFlush.current = false
      if (wasPlaying && !ended.current && !document.hidden) {
        try { session.current?.play() } catch { /* ignore */ }
      }
    }
    let result: EpisodePlayCallbackResult
    try {
      result = callback()
    } catch {
      restoreAfterCancelOrFail()
      return
    }
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void (result as Promise<void | boolean | EpisodePlayOutcome>).then(
        outcome => {
          if (isCancelledOrFailedOutcome(outcome)) {
            restoreAfterCancelOrFail()
          }
        },
        () => {
          restoreAfterCancelOrFail()
        }
      )
    } else if (isCancelledOrFailedOutcome(result as void | boolean | EpisodePlayOutcome)) {
      restoreAfterCancelOrFail()
    }
  }, [clearPendingSeek, flush, stopCdnProbe])

  const performSkipSeek = useCallback((
    targetSec: number,
    options?: { segKey?: string; noticeMessage?: string; isAuto?: boolean }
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
          // Only explicit user skip actions clear a protected resume bookmark; auto-skips must never destroy it.
          if (!options?.isAuto) {
            preservedBookmarkSecRef.current = null
          }
          time.current = clamped
          lastDisplayedSecond.current = Math.floor(clamped)
          if (pendingSeek.current === null) {
            setCurrentTime(clamped)
          }
          if (options?.segKey) {
            handledSkipKeysRef.current.add(options.segKey)
          }
          clearActiveSkip()
          if (options?.noticeMessage) showTransientNotice(options.noticeMessage)
          flush()
        } else if (options?.segKey) {
          skipRetrySuppressUntilRef.current.set(options.segKey, Date.now() + SKIP_RETRY_SUPPRESS_MS)
        }
        // Flush any user seek queued while the skip seek was in flight.
        if (pendingSeek.current !== null && !seekTimer.current) {
          commitPendingSeekRef.current()
        }
      },
      err => {
        seekInFlight.current = false
        if (startSeq !== loadSequence.current) return
        if (options?.segKey) {
          skipRetrySuppressUntilRef.current.set(options.segKey, Date.now() + SKIP_RETRY_SUPPRESS_MS)
        }
        reportError(err)
        if (pendingSeek.current !== null && !seekTimer.current) {
          commitPendingSeekRef.current()
        }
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
    const validated = validateSkipSegmentForDuration(seg, durationRef.current)
    if (!validated) {
      clearActiveSkip()
      return
    }
    if (validated.kind === 'outro' && !latest.current.onPlayNextEpisode && !segments.postCredits) {
      clearActiveSkip()
      return
    }
    const segKey = `${validated.kind}:${Math.round(validated.startSec)}-${Math.round(validated.endSec)}`
    if (handledSkipKeysRef.current.has(segKey)) {
      clearActiveSkip()
      return
    }
    if (
      validated.kind === 'intro' &&
      validated.allowAutoSkip &&
      preservedBookmarkSecRef.current === null &&
      durationRef.current > 0 &&
      Boolean(getLocalSettings().autoSkipIntro)
    ) {
      const suppressedUntil = skipRetrySuppressUntilRef.current.get(segKey) || 0
      if (Date.now() < suppressedUntil || seekInFlight.current) {
        return
      }
      clearActiveSkip()
      performSkipSeek(validated.endSec, { segKey, noticeMessage: tRef.current.introSkipped, isAuto: true })
      return
    }
    const prev = activeSkipRef.current
    if (!prev || prev.kind !== validated.kind || prev.startSec !== validated.startSec || prev.endSec !== validated.endSec) {
      const nextSkip: ActiveSkipSegment = {
        kind: validated.kind,
        startSec: validated.startSec,
        endSec: validated.endSec
      }
      activeSkipRef.current = nextSkip
      setActiveSkip(nextSkip)
    }
  }, [clearActiveSkip, performSkipSeek])

  evaluateSkipRef.current = evaluateSkipAt

  const reloadRef = useRef<(
    url: string,
    position: number,
    paused?: boolean,
    refresh?: boolean,
    initialNotice?: string | null,
    options?: { useLivePosition?: boolean; preservePausedIntent?: boolean; forceAutoplay?: boolean }
  ) => Promise<boolean>>(async () => false)

  const startCdnProbe = useCallback((candidateUrl: string, sequence: number) => {
    stopCdnProbe()
    if (typeof fetch !== 'function' || typeof AbortController === 'undefined') return
    probeDeferTimerRef.current = window.setTimeout(() => {
      probeDeferTimerRef.current = 0
      const isStillWaitingAtZero = () => (
        mountedRef.current &&
        sequence === loadSequence.current &&
        loading.current &&
        lastBufferPercent.current === 0 &&
        !candidateStartedRef.current
      )
      if (!isStillWaitingAtZero()) return
      const abort = new AbortController()
      probeAbortRef.current = abort
      void probeStreamCdn(candidateUrl, abort.signal).then(async result => {
        if (abort.signal.aborted || probeAbortRef.current !== abort || !isStillWaitingAtZero()) {
          return
        }
        if (result.status === 'ok') {
          setStartupStage(prev => (prev === 'connecting' ? 'preparing' : prev))
          return
        }
        if (result.status === 'auth-expired') {
          if (!cdnAuthRefreshTriedRef.current && latest.current.mediaId) {
            cdnAuthRefreshTriedRef.current = true
            stopCdnProbe()
            // Read live userPausedIntentRef & keep useLivePosition so Pause pressed during
            // prepareAsync or during link refresh is preserved through retry / HTML MP4 handoff.
            void reloadRef.current(
              stream.current,
              time.current,
              userPausedIntentRef.current,
              true,
              null,
              { useLivePosition: true, preservePausedIntent: true }
            )
          }
          return
        }
        if (result.status === 'dead') {
          const presentDeadBanner = async () => {
            if (abort.signal.aborted || probeAbortRef.current !== abort || !isStillWaitingAtZero()) {
              return
            }
            let info = deviceInfoRef.current
            if (!info) {
              info = await getDeviceInfo().catch(() => null)
              if (abort.signal.aborted || probeAbortRef.current !== abort || !isStillWaitingAtZero()) {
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

          if (result.reason === 'http') {
            await presentDeadBanner()
            return
          }

          // Ambiguous CORS/network failure: only surface dead-CDN switch banner after
          // AVPlay/MSE actually remains stuck at 0% with no progress for >= 3.5s.
          const elapsed = Date.now() - loadStartedAtRef.current
          const waitMs = Math.max(0, AMBIGUOUS_CDN_BANNER_DELAY_MS - elapsed)
          if (waitMs <= 0) {
            await presentDeadBanner()
          } else {
            window.clearTimeout(deadCdnDeferTimerRef.current)
            deadCdnDeferTimerRef.current = window.setTimeout(() => {
              deadCdnDeferTimerRef.current = 0
              void presentDeadBanner()
            }, waitMs)
          }
        }
      }).catch(() => {})
    }, CDN_PROBE_DEFER_MS)
  }, [stopCdnProbe])

  const createSessionForEngine = useCallback((engine: VodEngine, events: PlayerEvents): SamsungPlayerSession | null => {
    if (engine === 'mse') {
      const video = mseVideoRef.current
      return video ? new SamsungVodMsePlayer(video, events) : null
    }
    const api = window.webapis?.avplay
    return api ? new SamsungAVPlayer(api, events) : null
  }, [])

  const ensureSessionForEngine = useCallback((engineOverride?: VodEngine): SamsungPlayerSession | null => {
    if (session.current) return session.current
    const events = sessionEventsRef.current
    if (!events) return null
    const targetEngine = engineOverride ?? pendingEngineSwitchRef.current?.engine ?? activeEngineRef.current
    const created = createSessionForEngine(targetEngine, events)
    if (!created) return null
    activeEngineRef.current = targetEngine
    setActiveEngine(targetEngine)
    syncAvplayDocumentClass(targetEngine)
    created.setDisplayMode(displayModeRef.current)
    session.current = created
    return created
  }, [createSessionForEngine])

  const handoffToHtmlMp4 = useCallback((
    mp4Url: string,
    targetQuality: string,
    resumeAt: number,
    keepPaused: boolean
  ): boolean => {
    const callback = latest.current.onFallbackToHtmlMp4
    if (!callback || !mp4Url) return false
    loadSequence.current++
    pendingEngineSwitchRef.current = null
    cancelEngineSwitchTimers()
    stopCdnProbe()
    clearPendingSeek()
    clearNoticeTimer()
    abortSubtitleLoad()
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
  }, [abortSubtitleLoad, cancelEngineSwitchTimers, clearNoticeTimer, clearPendingSeek, stopCdnProbe])

  const leave = useCallback(() => {
    loadSequence.current++
    pendingEngineSwitchRef.current = null
    cancelEngineSwitchTimers()
    stopCdnProbe()
    clearPendingSeek()
    abortSubtitleLoad()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()
    flush()
    skipCleanupFlush.current = true
    session.current?.close()
    latest.current.onBack()
  }, [abortSubtitleLoad, cancelEngineSwitchTimers, clearPendingSeek, flush, stopCdnProbe])

  const reload = useCallback(async (
    url: string,
    position: number,
    paused = userPausedIntentRef.current,
    refresh = false,
    initialNotice: string | null = null,
    reloadOptions?: { useLivePosition?: boolean; preservePausedIntent?: boolean; forceAutoplay?: boolean }
  ): Promise<boolean> => {
    const player = session.current ?? ensureSessionForEngine()
    if (!player) return false
    const sequence = ++loadSequence.current
    clearPendingSeek()
    clearNoticeTimer()
    stopCdnProbe()
    abortSubtitleLoad()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()
    stream.current = url
    ended.current = false
    restoreFailed.current = false
    stableSeconds.current = 0
    loadStartedAtRef.current = Date.now()
    setError(null)
    setNotice(initialNotice)
    if (initialNotice) setVisible(true)
    lastBufferBusy.current = true
    lastBufferPercent.current = 0
    setBuffering(true)
    setBufferPercent(0)
    setStartupStage('connecting')
    let effectivePosition = position
    let effectivePaused = paused
    if (!reloadOptions?.useLivePosition && !reloadOptions?.preservePausedIntent) {
      userPausedIntentRef.current = Boolean(paused)
    } else if (reloadOptions?.forceAutoplay) {
      userPausedIntentRef.current = false
    }
    if (!refresh) {
      cdnAuthRefreshTriedRef.current = false
    }
    candidateStartedRef.current = false
    setResumeTargetSec(effectivePosition > 0 ? effectivePosition : 0)
    loading.current = true

    if (refresh && latest.current.mediaId) {
      const abort = new AbortController()
      refreshAbort.current = abort
      const timer = window.setTimeout(() => abort.abort(), 12000)
      try {
        const links = await getMediaLinks(latest.current.mediaId, { refresh: true, signal: abort.signal })
        if (sequence !== loadSequence.current) return false
        if (links.files.length) {
          resolvedFiles.current = links.files
          setAvailableFiles(links.files)
          const refreshedQualities = getAvailableQualities(links.files)
          if (selectedQuality.current && !refreshedQualities.includes(selectedQuality.current) && refreshedQualities[0]) {
            selectedQuality.current = refreshedQualities[0]
            setQuality(refreshedQualities[0])
          }
          const normalizedType = latest.current.streamingType?.trim().toLowerCase()
          url = getStreamUrlWithType(
            links.files,
            selectedQuality.current,
            normalizedType,
            {
              preferClassicHls:
                normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http'
            }
          )?.url || url
        }
        if (Array.isArray(links.subtitles)) {
          abortSubtitleLoad()
          cues.current = []
          setSubtitle('')
          setSubtitleIndex(-1)
          resolvedSubtitles.current = links.subtitles
          setAvailableSubtitles(links.subtitles)
          subtitleRestoredForEpisode.current = false
        }
      } catch { /* A temporary API failure can still be retried with the existing link. */ }
      finally { window.clearTimeout(timer) }
    }
    if (sequence !== loadSequence.current) return false
    // Capture live position & user's latest pause intent AFTER the link refresh attempt
    // (whether getMediaLinks succeeded or failed), right before starting the new stream.
    if (reloadOptions?.useLivePosition) {
      effectivePosition = time.current
      setResumeTargetSec(effectivePosition > 0 ? effectivePosition : 0)
    }
    if (reloadOptions?.useLivePosition || reloadOptions?.preservePausedIntent) {
      effectivePaused = reloadOptions.forceAutoplay ? false : userPausedIntentRef.current
      userPausedIntentRef.current = effectivePaused
    }

    const engine = activeEngineRef.current
    const desiredAudio = requestedAudioIndexRef.current
    let options: TypedStreamCandidate[]
    let effectiveQuality = selectedQuality.current
    let safeFilesForMp4 = resolvedFiles.current
    let hevcFallbackNotice: string | null = null
    let mseLoadOptions: VodMseLoadOptions | undefined
    if (engine === 'mse') {
      const currentFile = resolvedFiles.current.find(f => f.quality === selectedQuality.current)
      const isDemuxed = Boolean(
        latest.current.streamingType?.trim().toLowerCase() === 'hls4' ||
        (currentFile?.url.hls4 && isSameStreamUrlIgnoringAc3(url, currentFile.url.hls4) && !currentFile.url.hls)
      )
      const muxedUrl = findMuxedClassicHlsUrl(
        resolvedFiles.current,
        selectedQuality.current,
        url,
        desiredAudio,
        latest.current.streamingType
      )
      if (isDemuxed || !muxedUrl || !canUseVodMseHls(muxedUrl)) {
        if (!mseFallbackTriedRef.current && window.webapis?.avplay) {
          mseFallbackTriedRef.current = true
          switchEngineRef.current('avplay', false, tRef.current.liveSwitchingEngine.replace('{engine}', 'AVPlay'))
          return false
        }
        loading.current = false
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        setError(tRef.current.playerNoStreamUrl)
        return false
      }
      mseLoadOptions = { isDemuxedHls4: isDemuxed }
      options = [{ url: muxedUrl, type: 'hls' }]
    } else {
      const safeSelection = resolveSafeAvplaySelection(
        resolvedFiles.current,
        selectedQuality.current,
        url,
        latest.current.streamingType,
        desiredAudio
      )
      if (safeSelection.blocked) {
        loading.current = false
        playing.current = false
        setIsPlaying(false)
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        clearPendingSeek()
        setError(tRef.current.playerHevcBlockedError)
        setVisible(true)
        return false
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
      options = typedStreamCandidates(
        safeSelection.url,
        safeSelection.files,
        effectiveQuality,
        desiredAudio,
        preferAc3,
        latest.current.streamingType
      )
    }

    if (!options.length) {
      const handoffPaused = userPausedIntentRef.current
      const mp4Fallback = findHttpMp4FallbackUrl(safeFilesForMp4, effectiveQuality, url, latest.current.streamingType)
      if (mp4Fallback && handoffToHtmlMp4(mp4Fallback, effectiveQuality, effectivePosition, handoffPaused)) {
        return false
      }
      loading.current = false
      lastBufferBusy.current = false
      setBuffering(false)
      setStartupStage(null)
      clearPendingSeek()
      setError(tRef.current.playerNoStreamUrl)
      return false
    }

    // Clear confirmed applied audio mark from the previous stream/quality before opening
    // the new stream; requestedAudioIndexRef retains the user's desired track until confirmed.
    audioSelection.current = -1
    setAudioIndex(-1)
    activeCandidateTypeRef.current = null

    // Clear old numeric native TEXT track binding AND its UI checkmark before loading the
    // new stream/quality; discard unidentifiable (nameless) native preference so a stale
    // checkmark can never land on a foreign track after quality switch.
    const currentExtCount = resolvedSubtitles.current.filter(sub => !!sub.url).length
    const hadNativeSubtitle = nativeSubtitle.current !== null || subtitleIndexRef.current >= currentExtCount
    nativeSubtitle.current = null
    if (hadNativeSubtitle) {
      setSubtitleIndex(-1)
      const pref = activeSubtitlePrefRef.current
      const hasIdentifiableNativePref = Boolean(
        nativeSubtitleLang.current ||
        (pref && pref !== 'off' && pref.lang)
      )
      if (!hasIdentifiableNativePref) {
        nativeSubtitleLang.current = null
        activeSubtitlePrefRef.current = null
      }
    }

    for (let index = 0; index < options.length; index++) {
      if (sequence !== loadSequence.current) return false
      const candidate = options[index]
      try {
        stream.current = candidate.url
        activeCandidateTypeRef.current = candidate.type
        candidateStartedRef.current = false
        playing.current = false
        setIsPlaying(false)
        lastBufferPercent.current = 0
        if (index) setNotice(tRef.current.playerTryingAltFormat)
        const desiredPaused = userPausedIntentRef.current
        const loadOpts: VodMseLoadOptions = engine === 'mse'
          ? (mseLoadOptions || {})
          : { confirmedHls: true }
        startCdnProbe(candidate.url, sequence)
        const media = await player.load(candidate.url, effectivePosition, desiredPaused, 45000, loadOpts)
        if (sequence !== loadSequence.current) return false
        stopCdnProbe()
        durationRef.current = media.duration
        liveRef.current = media.live
        setDuration(media.duration)
        setTracks(media.tracks)
        setLive(media.live)
        loading.current = false
        setStartupStage(null)
        if (media.resumeSeekFailed && effectivePosition > 0 && !media.live) {
          preservedBookmarkSecRef.current = effectivePosition
        }
        const bookmarkNotice = media.resumeSeekFailed && effectivePosition > 0 && !media.live
          ? `${media.warning ? `${media.warning} · ` : ''}${tRef.current.playerResumeBookmarkPreserved.replace('{time}', formatTime(effectivePosition))}`
          : null
        const resolvedNotice = bookmarkNotice ?? media.warning ?? hevcFallbackNotice ?? null
        setNotice(resolvedNotice)
        if (resolvedNotice) setVisible(true)

        // Independent AUDIO and TEXT track restoration so a failing subtitle track
        // never aborts audio selection (and audio commits only after confirmation).
        let audioApplied = false
        const wasExplicitAudioChoice = explicitAudioChoiceRef.current
        explicitAudioChoiceRef.current = false
        try {
          const isClassicHlsAudioSwitch = candidate.type === 'hls' && hasHlsAudioSegment(candidate.url)
          const catalogAudios = latest.current.audios || []
          const audioTracks = engine === 'avplay'
            ? media.tracks.filter(track => track.type === 'AUDIO')
            : []

          if (isClassicHlsAudioSwitch) {
            audioApplied = true
          } else if (engine === 'avplay' && audioTracks.length > 0 && catalogAudios.length > 0) {
            // Verify EVERY requested index (including index 0) against native container tracks.
            const matchedAudio = findMatchingNativeAudioTrack(audioTracks, catalogAudios, desiredAudio)
            if (matchedAudio) {
              const defaultTrack = audioTracks[0]
              const needsExplicitSelect = desiredAudio > 0 || (defaultTrack && matchedAudio.index !== defaultTrack.index)
              if (needsExplicitSelect) {
                player.selectAudio(matchedAudio.index)
              }
              audioApplied = true
            } else {
              // Requested audio is temporarily absent on this stream/quality: update ONLY the
              // applied index to whichever catalog track is genuinely playing on track 0 (or -1),
              // preserving requestedAudioIndexRef so switching back to a quality that has the
              // requested language restores it automatically.
              const actualDefaultIdx = findConfirmedDefaultCatalogIndex(audioTracks, catalogAudios)
              audioSelection.current = actualDefaultIdx
              setAudioIndex(actualDefaultIdx)
              if (wasExplicitAudioChoice || desiredAudio > 0) {
                reportError(new Error(tRef.current.playerTrackUnavailable))
              }
            }
          } else if (engine === 'avplay' && audioTracks.length > 0 && catalogAudios.length === 0) {
            // Native-only AUDIO list (API returned audios=[]): match by stored language + variant
            // ordinal (or explicit desiredAudio index) so quality changes preserve native selection.
            const nativePref = requestedNativeAudioRef.current
            if (nativePref) {
              const matched = matchNativeAudioByIdentity(audioTracks, nativePref)
              if (matched) {
                const defaultTrack = audioTracks[0]
                if (matched.listIndex > 0 || (defaultTrack && matched.track.index !== defaultTrack.index)) {
                  player.selectAudio(matched.track.index)
                }
                audioSelection.current = matched.listIndex
                setAudioIndex(matched.listIndex)
              } else {
                // Temporarily missing on this quality: track 0 is playing, keep nativePref for roundtrip.
                audioSelection.current = 0
                setAudioIndex(0)
                reportError(new Error(tRef.current.playerTrackUnavailable))
              }
            } else if (desiredAudio > 0) {
              const directTrack = audioTracks[desiredAudio]
              if (directTrack) {
                player.selectAudio(directTrack.index)
                audioSelection.current = desiredAudio
                setAudioIndex(desiredAudio)
              } else {
                audioSelection.current = 0
                setAudioIndex(0)
                reportError(new Error(tRef.current.playerTrackUnavailable))
              }
            } else {
              audioSelection.current = 0
              setAudioIndex(0)
            }
          } else if (desiredAudio === 0) {
            audioApplied = true
          } else if (engine === 'avplay' && desiredAudio > 0) {
            audioSelection.current = -1
            setAudioIndex(-1)
            reportError(new Error(tRef.current.playerTrackUnavailable))
          }

          if (audioApplied) {
            audioSelection.current = desiredAudio
            setAudioIndex(desiredAudio)
            if (wasExplicitAudioChoice) {
              requestedAudioIndexRef.current = desiredAudio
              const chosenAudio = catalogAudios[desiredAudio]
              if (latest.current.itemId && chosenAudio) {
                saveAudioPreference(latest.current.itemId, chosenAudio)
              }
            }
          }
        } catch (audioTrackError) {
          const audioTracks = media.tracks.filter(track => track.type === 'AUDIO')
          const catalogAudios = latest.current.audios || []
          const actualDefaultIdx = catalogAudios.length > 0
            ? findConfirmedDefaultCatalogIndex(audioTracks, catalogAudios)
            : (audioTracks.length > 0 ? 0 : -1)
          audioSelection.current = actualDefaultIdx
          setAudioIndex(actualDefaultIdx)
          reportError(audioTrackError)
        }

        // Re-resolve native TEXT tracks strictly by language/forced/embed on every reload
        // (never reusing stale numeric track indices across quality switches).
        const sortedExt = sortSubtitleTracks(resolvedSubtitles.current.filter(sub => !!sub.url))
        const textTracks = media.tracks.filter(track => track.type === 'TEXT')
        const activePref = activeSubtitlePrefRef.current
        if (!subtitleRestoredForEpisode.current) {
          const savedSub = activePref
            ?? (latest.current.itemId ? getSavedSubtitlePreference(latest.current.itemId) : null)
          if (savedSub && savedSub !== 'off') {
            const matchedIdx = findSubtitleIndex(sortedExt, textTracks, savedSub)
            if (matchedIdx >= 0) {
              void applySubtitleRef.current(matchedIdx, false, sortedExt, textTracks).then(ok => {
                if (ok && sequence === loadSequence.current) {
                  subtitleRestoredForEpisode.current = true
                }
              })
            } else {
              try { player.selectSubtitle(null) } catch { /* ignore */ }
              nativeSubtitle.current = null
              nativeSubtitleLang.current = null
              setSubtitleIndex(-1)
              subtitleRestoredForEpisode.current = true
            }
          } else {
            subtitleRestoredForEpisode.current = true
          }
        } else if (activePref && activePref !== 'off' && activePref.embed) {
          try {
            const matchedIdx = engine === 'avplay'
              ? findSubtitleIndex(sortedExt, textTracks, activePref)
              : -1
            if (matchedIdx >= sortedExt.length) {
              const matchedTrack = textTracks[matchedIdx - sortedExt.length]
              if (matchedTrack) {
                player.selectSubtitle(matchedTrack.index)
                nativeSubtitle.current = matchedTrack.index
                const lang = nativeTrackLang(matchedTrack)
                nativeSubtitleLang.current = lang ? lang.toLowerCase() : null
                setSubtitleIndex(matchedIdx)
              }
            } else if (matchedIdx >= 0) {
              try { player.selectSubtitle(null) } catch { /* ignore */ }
              nativeSubtitle.current = null
              nativeSubtitleLang.current = null
              void applySubtitleRef.current(matchedIdx, false, sortedExt, textTracks)
            } else {
              try { player.selectSubtitle(null) } catch { /* ignore */ }
              nativeSubtitle.current = null
              nativeSubtitleLang.current = null
              setSubtitleIndex(-1)
            }
          } catch (textTrackError) {
            nativeSubtitle.current = null
            nativeSubtitleLang.current = null
            setSubtitleIndex(-1)
            reportError(textTrackError)
          }
        } else if (nativeSubtitleLang.current) {
          try {
            const wantedLang = normalizeLangCode(nativeSubtitleLang.current)
            const matchedListIdx = engine === 'avplay'
              ? textTracks.findIndex(tr => normalizeLangCode(nativeTrackLang(tr)) === wantedLang)
              : -1
            if (matchedListIdx >= 0) {
              const matchedTrack = textTracks[matchedListIdx]
              player.selectSubtitle(matchedTrack.index)
              nativeSubtitle.current = matchedTrack.index
              setSubtitleIndex(sortedExt.length + matchedListIdx)
            } else {
              try { player.selectSubtitle(null) } catch { /* ignore */ }
              nativeSubtitle.current = null
              nativeSubtitleLang.current = null
              setSubtitleIndex(-1)
            }
          } catch (textTrackError) {
            nativeSubtitle.current = null
            nativeSubtitleLang.current = null
            setSubtitleIndex(-1)
            reportError(textTrackError)
          }
        }

        // Flush any seek that was accumulated while loading, clamped to actual duration.
        if (media.live) {
          clearPendingSeek()
        } else if (pendingSeek.current !== null) {
          if (media.duration > 0) {
            pendingSeek.current = Math.max(0, Math.min(pendingSeek.current, Math.max(0, media.duration - 1)))
            setCurrentTime(pendingSeek.current)
          }
          if (!seekTimer.current) {
            commitPendingSeekRef.current()
          }
        }
        evaluateSkipRef.current(time.current)
        return true
      } catch (loadError) {
        if (sequence !== loadSequence.current) return false
        stopCdnProbe()
        const message = loadError instanceof Error ? loadError.message : tRef.current.playerAvplayError
        if (engine === 'mse' && isMseFallbackError(message) && !mseFallbackTriedRef.current && window.webapis?.avplay) {
          mseFallbackTriedRef.current = true
          switchEngineRef.current('avplay', false, tRef.current.liveSwitchingEngine.replace('{engine}', 'AVPlay'))
          return false
        }
        if (index < options.length - 1) continue
        loading.current = false
        playing.current = false
        setIsPlaying(false)
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        clearPendingSeek()
        const latestPaused = userPausedIntentRef.current
        if (isRecoverableError(message) && !document.hidden && recoveryAttempts.current < MAX_RECOVERY_ATTEMPTS) {
          recoverRef.current(message, latestPaused)
          return false
        }
        const mp4Fallback = findHttpMp4FallbackUrl(safeFilesForMp4, effectiveQuality, url, latest.current.streamingType)
        if (mp4Fallback && handoffToHtmlMp4(mp4Fallback, effectiveQuality, effectivePosition, latestPaused)) {
          return false
        }
        setError(message)
        setVisible(true)
        return false
      }
    }
    return false
  }, [abortSubtitleLoad, clearPendingSeek, clearNoticeTimer, ensureSessionForEngine, handoffToHtmlMp4, reportError, startCdnProbe, stopCdnProbe])

  reloadRef.current = reload

  const recoverConnection = useCallback((message: string, pausedOverride?: boolean) => {
    if (loading.current) return // Preparation failures are handled by format fallback.
    if (activeEngineRef.current === 'mse' && isMseFallbackError(message) && !mseFallbackTriedRef.current && window.webapis?.avplay) {
      mseFallbackTriedRef.current = true
      switchEngineRef.current('avplay', false, tRef.current.liveSwitchingEngine.replace('{engine}', 'AVPlay'))
      return
    }
    if (pausedOverride !== undefined) {
      userPausedIntentRef.current = pausedOverride
    }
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
      playerDiagnostic('reconnect', {
        attempt: recoveryAttempts.current,
        resume: time.current,
        engine: activeEngineRef.current,
        refresh: true
      })
      recoveryTimer.current = window.setTimeout(() => {
        // Read live userPausedIntentRef at retry boundary and preserve Pause pressed during
        // backoff wait or link refresh all the way through HTML MP4 handoff.
        void reload(
          stream.current,
          time.current,
          userPausedIntentRef.current,
          true,
          null,
          { useLivePosition: true, preservePausedIntent: true }
        )
      }, recoveryAttempts.current * 1500)
    } else {
      setError(message)
      setVisible(true)
    }
  }, [flush, reload])

  recoverRef.current = recoverConnection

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
    abortSubtitleLoad()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()

    const resumeAt = time.current
    // Derive fallback/switch paused intent strictly from explicit userPausedIntentRef —
    // never treat unconfirmed !playing.current (e.g. after Pause -> Play on frozen MSE) as Pause.
    const keepPaused = userPausedIntentRef.current
    flush()

    // Persist pending switch metadata so visibilitychange:hidden in the rAF+50ms gap
    // never strands session.current at null permanently.
    pendingEngineSwitchRef.current = {
      engine: nextEngine,
      resumeTime: resumeAt,
      paused: keepPaused,
      notice: customNotice || null,
      overrideUrl
    }

    // Strict Tizen 5.5 single-HW-decoder invariant: completely tear down active engine first.
    session.current?.close()
    session.current = null
    playing.current = false
    setIsPlaying(false)
    setTracks([])
    audioSelection.current = -1
    setAudioIndex(-1)
    activeCandidateTypeRef.current = null
    // Re-resolve subtitle preference cleanly for the target engine (TEXT tracks disappear in MSE).
    nativeSubtitle.current = null
    nativeSubtitleLang.current = null
    cues.current = []
    setSubtitle('')
    setSubtitleIndex(-1)
    subtitleRestoredForEpisode.current = false

    activeEngineRef.current = nextEngine
    setActiveEngine(nextEngine)
    syncAvplayDocumentClass(nextEngine)

    if (persist) {
      const nextPlayerType: PlayerType = nextEngine === 'mse' ? 'builtin' : 'native'
      if (latest.current.onVodEngineChange) {
        latest.current.onVodEngineChange(nextPlayerType)
      } else {
        saveLocalSettings({ playerType: nextPlayerType })
      }
    }

    const launch = () => {
      if (!mountedRef.current || switchSeq !== loadSequence.current) return
      const nextPlayer = createSessionForEngine(nextEngine, events)
      if (!nextPlayer) {
        pendingEngineSwitchRef.current = null
        setError(nextEngine === 'avplay' ? tRef.current.playerAvplayUnavailable : tRef.current.playerNoStreamUrl)
        lastBufferBusy.current = false
        setBuffering(false)
        setStartupStage(null)
        return
      }
      pendingEngineSwitchRef.current = null
      session.current = nextPlayer
      if (prevEngine !== nextEngine) {
        playerDiagnostic('vod-engine-switch', { from: prevEngine, to: nextEngine })
      }
      nextPlayer.setDisplayMode(displayModeRef.current)
      let targetUrl = overrideUrl || stream.current
      if (!overrideUrl) {
        if (nextEngine === 'mse') {
          targetUrl = findMuxedClassicHlsUrl(
            resolvedFiles.current,
            selectedQuality.current,
            stream.current,
            requestedAudioIndexRef.current,
            latest.current.streamingType
          ) || stream.current
        } else {
          const normalizedType = latest.current.streamingType?.trim().toLowerCase()
          const unsafeModel = typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel()
          const safeFiles = unsafeModel ? filterSafeVideoFiles(resolvedFiles.current, true) : resolvedFiles.current
          const pool = safeFiles.length > 0 ? safeFiles : resolvedFiles.current
          const preferred = getStreamUrlWithType(
            pool,
            selectedQuality.current,
            normalizedType,
            {
              preferClassicHls:
                normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http'
            }
          )
          targetUrl = preferred
            ? (preferred.type === 'hls' ? withHlsAudioIndex(preferred.url, requestedAudioIndexRef.current) : preferred.url)
            : stream.current
        }
      }
      // Always read live userPausedIntentRef right before starting the next engine so Pause
      // pressed during MSE prepare or during the rAF + 50ms settle gap is never overwritten.
      void reload(
        targetUrl,
        resumeAt,
        userPausedIntentRef.current,
        false,
        customNotice || null,
        { preservePausedIntent: true }
      )
    }

    if (prevEngine === 'mse' && nextEngine === 'avplay') {
      // Wait 1 animation frame + ~50ms after MSE teardown so Chromium releases HW decoder before avplay.open().
      let frameSettled = false
      const scheduleAfterFrame = () => {
        if (frameSettled) return
        frameSettled = true
        if (engineSwitchRafRef.current) {
          window.cancelAnimationFrame(engineSwitchRafRef.current)
          engineSwitchRafRef.current = 0
        }
        if (engineSwitchRafFallbackRef.current) {
          window.clearTimeout(engineSwitchRafFallbackRef.current)
          engineSwitchRafFallbackRef.current = 0
        }
        if (!mountedRef.current || switchSeq !== loadSequence.current) return
        engineSwitchTimerRef.current = window.setTimeout(() => {
          engineSwitchTimerRef.current = 0
          launch()
        }, MSE_TO_AVPLAY_SETTLE_MS)
      }
      if (typeof window.requestAnimationFrame === 'function') {
        engineSwitchRafRef.current = window.requestAnimationFrame(scheduleAfterFrame)
        engineSwitchRafFallbackRef.current = window.setTimeout(scheduleAfterFrame, 32)
      } else {
        scheduleAfterFrame()
      }
    } else {
      launch()
    }
  }, [abortSubtitleLoad, cancelEngineSwitchTimers, clearPendingSeek, createSessionForEngine, flush, reload, stopCdnProbe])

  switchEngineRef.current = switchVodEngine

  useEffect(() => {
    mountedRef.current = true
    const sessionAuthGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    sessionAuthGenRef.current = sessionAuthGen
    const sessionTarget = buildProgressTarget(props.itemId, props.episode, props.season)
    activeTarget.current = sessionTarget
    skipCleanupFlush.current = false
    transitioningEpisodeRef.current = false
    preservedBookmarkSecRef.current = null
    pendingEngineSwitchRef.current = null
    cdnAuthRefreshTriedRef.current = false
    mseFallbackTriedRef.current = false
    const flushSession = () => flushWithTarget(sessionTarget)

    const resolvedStartEngine = initialEngineResolvedRef.current
      ? activeEngineRef.current
      : resolveInitialEngine(
          latest.current,
          latest.current.files || [],
          props.initialQuality || '',
          props.initialAudioIndex || 0
        )
    initialEngineResolvedRef.current = false
    activeEngineRef.current = resolvedStartEngine
    setActiveEngine(resolvedStartEngine)
    syncAvplayDocumentClass(resolvedStartEngine)

    time.current = props.startTime || 0
    durationRef.current = 0
    liveRef.current = false
    prefetchedNextRef.current = false
    restoreFailed.current = false
    lastDisplayedSecond.current = -1
    audioSelection.current = -1
    requestedAudioIndexRef.current = props.initialAudioIndex || 0
    requestedNativeAudioRef.current = null
    activeCandidateTypeRef.current = null
    explicitAudioChoiceRef.current = false
    userPausedIntentRef.current = Boolean(props.initialPaused)
    candidateStartedRef.current = false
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
    activeSubtitlePrefRef.current = null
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
          if (pendingSeek.current === null && overlayVisibleRef.current) setCurrentTime(seconds)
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
          candidateStartedRef.current = true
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
          ended.current = false
          candidateStartedRef.current = true
          stopCdnProbe()
          setStartupStage(null)
        }
      },
      onEnded: () => {
        if (transitioningEpisodeRef.current) return
        flushSession()
        const onNext = latest.current.onPlayNextEpisode
        const startSeq = loadSequence.current
        const startTarget = activeTarget.current
        if (onNext) {
          transitioningEpisodeRef.current = true
          skipCleanupFlush.current = true
        }
        ended.current = true
        setVisible(true)
        if (!onNext) return
        const restoreOnFail = () => {
          if (!mountedRef.current || loadSequence.current !== startSeq || activeTarget.current !== startTarget) {
            return
          }
          transitioningEpisodeRef.current = false
          skipCleanupFlush.current = false
        }
        let result: EpisodePlayCallbackResult
        try {
          result = onNext()
        } catch {
          restoreOnFail()
          return
        }
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          void (result as Promise<void | boolean | EpisodePlayOutcome>).then(
            outcome => {
              if (isCancelledOrFailedOutcome(outcome)) restoreOnFail()
            },
            () => { restoreOnFail() }
          )
        } else if (isCancelledOrFailedOutcome(result as void | boolean | EpisodePlayOutcome)) {
          restoreOnFail()
        }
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
    void reload(props.url, props.startTime || 0, Boolean(props.initialPaused))

    const lifecycle = () => {
      const currentPlayer = session.current
      if (document.hidden) {
        window.clearTimeout(recoveryTimer.current)
        recoveryTimer.current = 0
        refreshAbort.current?.abort()
        stopCdnProbe()
        cancelEngineSwitchTimers()
        flushSession()
        if (loading.current || pendingEngineSwitchRef.current || !currentPlayer) {
          loadSequence.current++
          currentPlayer?.close()
          loading.current = false
          lastBufferBusy.current = false
          setBuffering(false)
          setStartupStage(null)
          restoreFailed.current = true
        } else {
          currentPlayer.suspend()
        }
      } else {
        if (pendingEngineSwitchRef.current && !session.current) {
          ensureSessionForEngine(pendingEngineSwitchRef.current.engine)
          restoreFailed.current = true
        } else if (!restoreFailed.current && currentPlayer) {
          const restored = currentPlayer.restore()
          restoreFailed.current = !restored
        } else if (!session.current) {
          ensureSessionForEngine()
          restoreFailed.current = true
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
      pendingEngineSwitchRef.current = null
      cancelEngineSwitchTimers()
      stopCdnProbe()
      clearPendingSeek()
      clearNoticeTimer()
      window.clearTimeout(recoveryTimer.current)
      refreshAbort.current?.abort()
      if (!skipCleanupFlush.current) {
        flushSession()
      }
      abortSubtitleLoad()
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
    abortSubtitleLoad,
    cancelEngineSwitchTimers,
    createSessionForEngine,
    ensureSessionForEngine
  ])

  useEffect(() => {
    const syncSettings = () => {
      setEnableIntroSkip(getLocalSettings().enableIntroSkip !== false)
    }
    window.addEventListener('kpuppy-settings-changed', syncSettings)
    return () => window.removeEventListener('kpuppy-settings-changed', syncSettings)
  }, [])

  useEffect(() => {
    introSegmentsRef.current = null
    handledSkipKeysRef.current = new Set()
    skipRetrySuppressUntilRef.current = new Map()
    clearActiveSkip()

    if (props.isLive || !props.imdbId) return
    if (!enableIntroSkip) return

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
  }, [props.imdbId, props.season, props.episode, props.url, props.isLive, enableIntroSkip, clearActiveSkip])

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
    if (!overlayVisible) return
    if (pendingSeek.current === null) {
      setCurrentTime(time.current)
    }
    setClockNow(Date.now())
    const timer = window.setInterval(() => setClockNow(Date.now()), 15000)
    return () => window.clearInterval(timer)
  }, [overlayVisible])

  const commitPendingSeek = () => {
    resetSeekAcceleration()
    if (seekInFlight.current || loading.current) return
    const rawTarget = pendingSeek.current
    if (rawTarget === null) return
    const player = session.current
    if (!player) {
      clearPendingSeek()
      setCurrentTime(time.current)
      return
    }
    const maxTime = durationRef.current > 0 ? Math.max(0, durationRef.current - 1) : rawTarget
    const target = Math.max(0, Math.min(rawTarget, maxTime))
    pendingSeek.current = target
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
        if (performed) {
          ended.current = false
          preservedBookmarkSecRef.current = null
          flush()
        }
      },
      seekError => {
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
        reportError(seekError)
      }
    )
  }
  commitPendingSeekRef.current = commitPendingSeek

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

  const seekAccelerated = (direction: -1 | 1) => {
    const now = Date.now()
    const streak = seekStreakRef.current
    const isContinuous = streak.direction === direction && (now - streak.lastAt) <= SEEK_REPEAT_WINDOW_MS
    const nextCount = isContinuous ? streak.count + 1 : 1
    seekStreakRef.current = { direction, count: nextCount, lastAt: now }
    seek(direction * computeAcceleratedSeekStep(nextCount))
  }

  const resumeFromPendingOrFailed = () => {
    const pendingSwitch = pendingEngineSwitchRef.current
    pendingEngineSwitchRef.current = null
    if (pendingSwitch && !session.current) {
      ensureSessionForEngine(pendingSwitch.engine)
    } else if (!session.current) {
      ensureSessionForEngine()
    }
    const shouldRefresh = !!error || (restoreFailed.current && !pendingSwitch)
    const resumeAt = ended.current ? 0 : (pendingSwitch ? pendingSwitch.resumeTime : time.current)
    const targetUrl = pendingSwitch?.overrideUrl || stream.current
    restoreFailed.current = false
    recoveryAttempts.current = 0
    stableSeconds.current = 0
    void reload(targetUrl, resumeAt, false, shouldRefresh, pendingSwitch?.notice ?? null)
  }

  const toggle = () => {
    resetSeekAcceleration()
    setVisible(true)
    try {
      const switchTimerActive = Boolean(engineSwitchTimerRef.current || engineSwitchRafRef.current)
      if (error || ended.current || restoreFailed.current || (pendingEngineSwitchRef.current && !switchTimerActive)) {
        userPausedIntentRef.current = false
        resumeFromPendingOrFailed()
      } else if (playing.current || ((loading.current || switchTimerActive) && !userPausedIntentRef.current)) {
        userPausedIntentRef.current = true
        session.current?.pause()
        flush()
      } else {
        userPausedIntentRef.current = false
        session.current?.play()
      }
    } catch (toggleError) { reportError(toggleError) }
  }

  const qualities = useMemo(() => getAvailableQualities(availableFiles), [availableFiles])
  const externalSubs = useMemo(() => sortSubtitleTracks(availableSubtitles.filter(sub => !!sub.url)), [availableSubtitles])
  const nativeSubs = useMemo(() => tracks.filter(track => track.type === 'TEXT'), [tracks])
  const nativeAudios = useMemo(() => tracks.filter(track => track.type === 'AUDIO'), [tracks])
  const audios = props.audios || []
  const activeExternalSubtitle = subtitleIndex >= 0 && subtitleIndex < externalSubs.length
  const hasEpisodes = useMemo(
    () => Boolean(props.seasonsSummary?.some(season => season.episodes.length > 0)),
    [props.seasonsSummary]
  )
  const flatEpisodes = useMemo<FlatEpisodeEntry[]>(() => {
    if (panel !== 'episodes' || !props.seasonsSummary) return []
    const list: FlatEpisodeEntry[] = []
    for (const season of props.seasonsSummary) {
      for (const episode of season.episodes) {
        list.push({
          seasonNumber: season.number,
          episodeNumber: episode.number,
          title: episode.title || ''
        })
      }
    }
    return list
  }, [panel, props.seasonsSummary])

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
        // Capture live position & user's current pause intent AFTER the settings POST finishes.
        const freshResumeAt = time.current
        const freshKeepPaused = options?.forceAutoplay
          ? false
          : (userPausedIntentRef.current || (!playing.current && !loading.current && !errorRef.current))
        userPausedIntentRef.current = freshKeepPaused
        setDeviceInfo(prev => (prev ? optimistic(prev) : prev))
        setPanel(null)
        stopCdnProbe()
        flush()
        void reload(
          stream.current,
          freshResumeAt,
          freshKeepPaused,
          true,
          tRef.current.playerSettingsApplying,
          { useLivePosition: !errorRef.current, forceAutoplay: Boolean(options?.forceAutoplay) }
        )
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
    const keepPaused = userPausedIntentRef.current
    const desiredAudio = requestedAudioIndexRef.current >= 0
      ? requestedAudioIndexRef.current
      : Math.max(0, audioSelection.current)
    const safeSelection = resolveSafeAvplaySelection(
      resolvedFiles.current,
      selected,
      '',
      normalizedType,
      desiredAudio
    )
    if (safeSelection.blocked) {
      setNotice(t.playerHevcBlockedError)
      setVisible(true)
      return
    }
    const targetQuality = safeSelection.quality || selected
    const hlsOptions = typedStreamCandidates(
      safeSelection.url,
      safeSelection.files,
      targetQuality,
      desiredAudio,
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
    const picked = getStreamUrlWithType(
      safeSelection.files,
      targetQuality,
      normalizedType,
      { preferClassicHls: normalizedType !== 'hls4' && normalizedType !== 'hls2' && normalizedType !== 'http' }
    )
    let url = picked?.url || null
    let isClassicHls = picked?.type === 'hls'
    if (!url || isHttpMp4Url(url)) {
      url = hlsOptions[0].url
      isClassicHls = hlsOptions[0].type === 'hls'
    }
    if (isClassicHls) {
      url = withHlsAudioIndex(url, desiredAudio)
    }
    setQuality(targetQuality)
    selectedQuality.current = targetQuality
    latest.current.onQualityChange?.(targetQuality)
    flush()
    void reload(url, time.current, keepPaused)
  }

  const chooseAudio = (index: number) => {
    if (index === audioSelection.current) {
      // Explicit OK on an already-playing temporary fallback track confirms it as the new
      // user preference (updating requestedAudioIndexRef / persisted profile) without
      // redundantly calling AVPlay.selectAudio or reloading the stream.
      const nativePref = requestedNativeAudioRef.current
      const currentNativeDesc = audios.length === 0 ? describeNativeAudioChoice(nativeAudios, index) : null
      const nativeFallbackDiffers = Boolean(
        audios.length === 0 &&
        nativePref &&
        currentNativeDesc &&
        (currentNativeDesc.lang !== nativePref.lang || currentNativeDesc.occurrence !== nativePref.occurrence)
      )
      if (requestedAudioIndexRef.current !== index || nativeFallbackDiffers) {
        requestedAudioIndexRef.current = index
        if (audios.length === 0) {
          requestedNativeAudioRef.current = currentNativeDesc
        } else if (props.itemId && audios[index]) {
          saveAudioPreference(props.itemId, audios[index])
        }
      }
      return
    }
    const prevRequestedAudio = requestedAudioIndexRef.current
    const prevRequestedNative = requestedNativeAudioRef.current
    try {
      const keepPaused = userPausedIntentRef.current
      // ONLY rewrite master-v1aN and treat URL reload as audio confirmation when the active
      // stream candidate is confirmed classic 'hls' — never for 'hls4' or 'hls2'!
      if (activeCandidateTypeRef.current === 'hls' && hasHlsAudioSegment(stream.current)) {
        const changed = withHlsAudioIndex(stream.current, index)
        flush()
        requestedAudioIndexRef.current = index
        explicitAudioChoiceRef.current = true
        void reload(changed, time.current, keepPaused).then(ok => {
          if (!ok && requestedAudioIndexRef.current === index) {
            requestedAudioIndexRef.current = prevRequestedAudio
            requestedNativeAudioRef.current = prevRequestedNative
            explicitAudioChoiceRef.current = false
          }
        })
        return
      }
      if (activeEngineRef.current === 'avplay') {
        const matchedTrack = findMatchingNativeAudioTrack(nativeAudios, audios, index)
        if (matchedTrack) {
          session.current?.selectAudio(matchedTrack.index)
          audioSelection.current = index
          requestedAudioIndexRef.current = index
          if (audios.length === 0) {
            requestedNativeAudioRef.current = describeNativeAudioChoice(nativeAudios, index)
          }
          setAudioIndex(index)
          if (props.itemId && audios[index]) saveAudioPreference(props.itemId, audios[index])
          return
        }
      }
      const currentFile = resolvedFiles.current.find(f => f.quality === selectedQuality.current)
      const hls4Url = currentFile?.url.hls4
      const alreadyOnHls4 = activeCandidateTypeRef.current === 'hls4' ||
        Boolean(hls4Url && isSameStreamUrlIgnoringAc3(stream.current, hls4Url))
      if (hls4Url && (!alreadyOnHls4 || activeEngineRef.current === 'mse')) {
        if (activeEngineRef.current === 'mse') {
          if (!window.webapis?.avplay) throw new Error(t.playerTrackUnavailable)
          requestedAudioIndexRef.current = index
          explicitAudioChoiceRef.current = true
          switchVodEngine(
            'avplay',
            false,
            t.liveSwitchingEngine.replace('{engine}', 'AVPlay'),
            hls4Url
          )
        } else {
          flush()
          requestedAudioIndexRef.current = index
          explicitAudioChoiceRef.current = true
          void reload(hls4Url, time.current, keepPaused).then(ok => {
            if (!ok && requestedAudioIndexRef.current === index) {
              requestedAudioIndexRef.current = prevRequestedAudio
              requestedNativeAudioRef.current = prevRequestedNative
              explicitAudioChoiceRef.current = false
            }
          })
        }
        return
      }
      throw new Error(t.playerTrackUnavailable)
    } catch (audioError) {
      requestedAudioIndexRef.current = prevRequestedAudio
      requestedNativeAudioRef.current = prevRequestedNative
      reportError(audioError)
    }
  }

  const applySubtitleTrack = async (
    index: number,
    persist: boolean,
    extList: Subtitle[] = externalSubs,
    nativeList: AVPlayTrack[] = nativeSubs
  ): Promise<boolean> => {
    const prevCues = cues.current
    const prevBaseShift = baseCueShift.current
    const prevSubIndex = subtitleIndexRef.current
    const prevNativeSub = nativeSubtitle.current
    const prevNativeLang = nativeSubtitleLang.current
    const startLoadSeq = loadSequence.current

    abortSubtitleLoad()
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
        activeSubtitlePrefRef.current = 'off'
        if (persist && latest.current.itemId) {
          saveSubtitlePreference(latest.current.itemId, 'off')
        }
        return true
      }
      const external = extList[index]
      if (external) {
        const trackKey = `${external.lang}:${external.url}:${external.forced ? 1 : 0}`
        const op = {
          controller: new AbortController(),
          timedOut: false,
          superseded: false,
          loadSeq: startLoadSeq,
          trackKey
        }
        subtitleOpRef.current = op
        clearNoticeTimer()
        setNotice(tRef.current.playerLoadingSubtitles)
        const timer = window.setTimeout(() => {
          op.timedOut = true
          op.controller.abort()
        }, 15000)
        try {
          const loaded = await loadSubtitleCues(external.url, op.controller.signal)
          if (
            op.superseded ||
            op.timedOut ||
            op.controller.signal.aborted ||
            subtitleOpRef.current !== op ||
            startLoadSeq !== loadSequence.current
          ) {
            return false
          }
          cues.current = loaded
          baseCueShift.current = external.shift || 0
          setSubtitleIndex(index)
          setSubtitle(subtitleAt(loaded, time.current - (baseCueShift.current + userCueShiftRef.current)))
          setNotice(prev => (prev === tRef.current.playerLoadingSubtitles ? null : prev))
          const pref: SavedSubtitlePreference = {
            lang: external.lang,
            forced: Boolean(external.forced),
            embed: false
          }
          activeSubtitlePrefRef.current = pref
          if (persist && latest.current.itemId) {
            saveSubtitlePreference(latest.current.itemId, pref)
          }
          return true
        } catch (subError) {
          if (op.superseded || subtitleOpRef.current !== op || startLoadSeq !== loadSequence.current) {
            return false
          }
          if (op.timedOut) {
            if (prevCues.length > 0 && prevSubIndex >= 0 && prevSubIndex < extList.length) {
              cues.current = prevCues
              baseCueShift.current = prevBaseShift
              setSubtitleIndex(prevSubIndex)
              setSubtitle(subtitleAt(prevCues, time.current - (prevBaseShift + userCueShiftRef.current)))
            } else if (prevNativeSub !== null) {
              try {
                session.current?.selectSubtitle(prevNativeSub)
                nativeSubtitle.current = prevNativeSub
                nativeSubtitleLang.current = prevNativeLang
                setSubtitleIndex(prevSubIndex)
              } catch {
                setSubtitleIndex(-1)
              }
            } else {
              setSubtitleIndex(-1)
            }
            reportError(new Error(tRef.current.playerSubtitleTimeout))
            return false
          }
          setSubtitleIndex(-1)
          reportError(subError)
          return false
        } finally {
          window.clearTimeout(timer)
          if (subtitleOpRef.current === op) {
            subtitleOpRef.current = null
          }
        }
      } else {
        const track = nativeList[index - extList.length]
        if (!track) return false
        session.current?.selectSubtitle(track.index)
        clearNoticeTimer()
        setNotice(prev => (prev === tRef.current.playerLoadingSubtitles ? null : prev))
        nativeSubtitle.current = track.index
        const lang = nativeTrackLang(track)
        nativeSubtitleLang.current = lang ? lang.toLowerCase() : null
        setSubtitleIndex(index)
        if (lang) {
          const pref: SavedSubtitlePreference = { lang, forced: false, embed: true }
          activeSubtitlePrefRef.current = pref
          if (persist && latest.current.itemId) {
            saveSubtitlePreference(latest.current.itemId, pref)
          }
        } else {
          // Nameless/unidentifiable native TEXT track cannot be re-matched safely on reload.
          activeSubtitlePrefRef.current = null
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

  const activateEpisodeEntry = (entry?: FlatEpisodeEntry) => {
    if (!entry) return
    const isCurrent = (props.season === undefined ? entry.seasonNumber === 0 : entry.seasonNumber === props.season)
      && entry.episodeNumber === props.episode
    if (!isCurrent) {
      navigateEpisode(() => props.onPlayEpisode?.(entry.seasonNumber, entry.episodeNumber))
    }
    setPanel(null)
  }

  const buildSettingsChoices = (): Choice[] => {
    const canSwitchToMse = Boolean(
      findMuxedClassicHlsUrl(availableFiles, quality, stream.current, Math.max(0, audioIndex), props.streamingType) &&
      canUseVodMseHls()
    )
    return [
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
  }

  // Only build choices for the currently open panel so closed panels cost 0 allocations on ticks (#53).
  const activePanelChoices: Choice[] | null = panel === null
    ? null
    : panel === 'quality'
      ? qualities.map(value => ({ id: `q-${value}`, label: value, active: value === quality, apply: () => chooseQuality(value) }))
      : panel === 'audio'
        ? (audios.length ? audios.map(getAudioTrackName) : nativeAudios.map(trackLabel))
            .map((label, index) => ({ id: `a-${index}`, label, active: index === audioIndex, apply: () => chooseAudio(index) }))
        : panel === 'subtitles'
          ? [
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
            ]
          : panel === 'settings'
            ? buildSettingsChoices()
            : null

  const activePanelLength = panel === null
    ? 0
    : panel === 'episodes'
      ? flatEpisodes.length
      : (activePanelChoices?.length || 0)

  const openPanel = (target: Panel) => {
    let nextIndex = 0
    if (target === 'quality') {
      if (!qualities.length) { setNotice(t.playerNoOptions); setVisible(true); return }
      nextIndex = Math.max(0, qualities.indexOf(quality))
    } else if (target === 'audio') {
      const audioCount = audios.length || nativeAudios.length
      if (!audioCount) { setNotice(t.playerNoOptions); setVisible(true); return }
      nextIndex = Math.max(0, Math.min(audioIndex, audioCount - 1))
    } else if (target === 'subtitles') {
      const subCount = 1 + externalSubs.length + nativeSubs.length + (activeExternalSubtitle ? 3 : 0) + 3
      nextIndex = Math.max(0, Math.min(subtitleIndex + 1, subCount - 1))
    } else if (target === 'episodes') {
      if (!hasEpisodes) { setNotice(t.playerNoOptions); setVisible(true); return }
      let idx = 0
      let found = -1
      for (const season of props.seasonsSummary || []) {
        const seasonMatch = props.season === undefined ? season.number === 0 : season.number === props.season
        for (const episode of season.episodes) {
          if (seasonMatch && episode.number === props.episode) {
            found = idx
            break
          }
          idx += 1
        }
        if (found >= 0) break
      }
      nextIndex = Math.max(0, found)
    } else if (target === 'settings') {
      nextIndex = displayMode === 'fullscreen' ? 1 : displayMode === 'auto' ? 2 : 0
    }
    setPanelScrollAnchor(null)
    setChoiceIndex(nextIndex)
    setPanel(target)
    setVisible(true)
    resetSeekAcceleration()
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

  const buttonCount = 5 + (hasEpisodes ? 1 : 0) + (props.onPlayPreviousEpisode ? 1 : 0) + (props.onPlayNextEpisode ? 1 : 0)
  const buttons: Choice[] = (overlayVisible || toolbar)
    ? [
        { id: 'btn-play', label: isPlaying ? `Ⅱ ${t.pause}` : `▶ ${t.play}`, apply: toggle },
        { id: 'btn-quality', label: `1 · ${quality || t.quality}`, apply: () => openPanel('quality') },
        { id: 'btn-audio', label: `2 · ${t.audio}`, apply: () => openPanel('audio') },
        { id: 'btn-subtitles', label: `3 · ${t.subtitles}`, apply: () => openPanel('subtitles') },
        ...(hasEpisodes ? [{ id: 'btn-episodes', label: `4 · ${t.episodes}`, apply: () => openPanel('episodes') }] : []),
        { id: 'btn-settings', label: `5 · ${t.playerSettings}`, apply: () => openPanel('settings') },
        ...(props.onPlayPreviousEpisode ? [{ id: 'btn-prev', label: `◀ ${t.previousEpisode}`, apply: () => navigateEpisode(props.onPlayPreviousEpisode) }] : []),
        ...(props.onPlayNextEpisode ? [{ id: 'btn-next', label: `${t.nextEpisode} ▶`, apply: () => navigateEpisode(props.onPlayNextEpisode) }] : [])
      ]
    : []
  const safeButtonIndex = Math.min(buttonIndex, Math.max(0, buttonCount - 1))

  useEffect(() => {
    setButtonIndex(prev => Math.min(prev, Math.max(0, buttonCount - 1)))
  }, [buttonCount])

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
      if (panel) { setPanel(null); setPanelScrollAnchor(null); setHevcConfirmPending(null) }
      else if (skipPromptVisible) dismissSkipSegment()
      else leave()
    } else if (key === KEY_CODES.RED || key === 49) openPanel('quality')
    else if (key === KEY_CODES.GREEN || key === 50) openPanel('audio')
    else if (key === KEY_CODES.YELLOW || key === 51) openPanel('subtitles')
    else if (key === KEY_CODES.BLUE || key === 52) openPanel('episodes')
    else if (key === 53) openPanel('settings')
    else if (key === KEY_CODES.PLAY_PAUSE || key === KEY_CODES.TIZEN_PLAY_PAUSE || key === 32) toggle()
    else if (key === KEY_CODES.PLAY) {
      resetSeekAcceleration()
      userPausedIntentRef.current = false
      if (restoreFailed.current || pendingEngineSwitchRef.current) {
        resumeFromPendingOrFailed()
      } else {
        recoveryAttempts.current = 0
        stableSeconds.current = 0
        try { session.current?.play() } catch (playError) { reportError(playError) }
      }
    }
    else if (key === KEY_CODES.PAUSE) {
      resetSeekAcceleration()
      userPausedIntentRef.current = true
      try { session.current?.pause(); flush() } catch (pauseError) { reportError(pauseError) }
    }
    else if (key === KEY_CODES.STOP) leave()
    else if (key === KEY_CODES.REWIND) { resetSeekAcceleration(); seek(-30) }
    else if (key === KEY_CODES.FAST_FORWARD) { resetSeekAcceleration(); seek(30) }
    else if (panel) {
      if (key === KEY_CODES.UP) {
        setPanelScrollAnchor(null)
        setChoiceIndex(Math.max(0, choiceIndex - 1))
      } else if (key === KEY_CODES.DOWN) {
        setPanelScrollAnchor(null)
        setChoiceIndex(Math.min(Math.max(0, activePanelLength - 1), choiceIndex + 1))
      } else if (key === KEY_CODES.ENTER) {
        if (panel === 'episodes') {
          activateEpisodeEntry(flatEpisodes[choiceIndex])
        } else {
          activatePanelChoice(activePanelChoices?.[choiceIndex])
        }
      } else return
    } else if (key === KEY_CODES.UP) { resetSeekAcceleration(); setVisible(true); setToolbar(true); setButtonIndex(0) }
    else if (key === KEY_CODES.DOWN) { resetSeekAcceleration(); setToolbar(false); setVisible(false) }
    else if (key === KEY_CODES.LEFT || key === KEY_CODES.RIGHT) {
      const delta: -1 | 1 = key === KEY_CODES.LEFT ? -1 : 1
      if (toolbar) {
        resetSeekAcceleration()
        setButtonIndex(Math.max(0, Math.min(buttonCount - 1, safeButtonIndex + delta)))
      } else {
        seekAccelerated(delta)
      }
    } else if (key === KEY_CODES.ENTER) {
      resetSeekAcceleration()
      if (toolbar) buttons[safeButtonIndex]?.apply()
      else if (deadBannerVisible) handleDeadCdnAction()
      else if (skipPromptVisible && activeSkipRef.current) executeSkipSegment(activeSkipRef.current)
      else toggle()
    } else if (key === 457) { resetSeekAcceleration(); setVisible(true); setToolbar(true) }
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keydownRef.current(event)
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.keyCode === KEY_CODES.LEFT || event.keyCode === KEY_CODES.RIGHT) {
        resetSeekAcceleration()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('keyup', onKeyUp)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('keyup', onKeyUp)
    }
  }, [resetSeekAcceleration])

  useEffect(() => {
    if (!panel) return
    const focusedEl = document.querySelector('.samsung-player .player-panel-item.focused, .samsung-player .player-panel-item.selected') as HTMLElement | null
    if (focusedEl && typeof focusedEl.scrollIntoView === 'function') {
      focusedEl.scrollIntoView({ block: 'nearest' })
    }
  }, [panel, choiceIndex])

  const nowDate = overlayVisible ? new Date(clockNow) : null
  const currentClockText = nowDate ? formatClockTime(nowDate) : ''
  const endsAtText = overlayVisible && !live && duration > 0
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

  const shouldWindowPanel = activePanelLength > PANEL_WINDOW_THRESHOLD
  const panelAnchor = panelScrollAnchor !== null ? panelScrollAnchor : choiceIndex
  const panelWindowStart = shouldWindowPanel ? Math.max(0, panelAnchor - PANEL_WINDOW_RADIUS) : 0
  const panelWindowEnd = shouldWindowPanel
    ? Math.min(activePanelLength, panelWindowStart + PANEL_WINDOW_RADIUS * 2 + 1)
    : activePanelLength
  const adjustedPanelStart = shouldWindowPanel
    ? Math.max(0, panelWindowEnd - (PANEL_WINDOW_RADIUS * 2 + 1))
    : 0

  const renderPanelRows = () => {
    if (!panel || activePanelLength === 0) return null
    const items = []
    if (shouldWindowPanel && adjustedPanelStart > 0) {
      items.push(
        <div
          key="panel-spacer-top"
          class="player-panel-spacer"
          aria-hidden="true"
          style={{ height: `${adjustedPanelStart * PANEL_ITEM_HEIGHT}px`, flexShrink: 0 }}
        />
      )
    }
    for (let index = adjustedPanelStart; index < panelWindowEnd; index += 1) {
      if (panel === 'episodes') {
        const entry = flatEpisodes[index]
        if (!entry) continue
        const label = `${entry.seasonNumber === 0 ? '' : `S${entry.seasonNumber} `}E${entry.episodeNumber} ${entry.title}`
        items.push(
          <button
            type="button"
            key={`ep-${entry.seasonNumber}-${entry.episodeNumber}-${index}`}
            data-panel-index={index}
            class={`player-panel-item${index === choiceIndex ? ' selected focused' : ''}`}
            onClick={() => { setChoiceIndex(index); activateEpisodeEntry(entry) }}
          >
            <span class="samsung-panel-item-body">
              <span class="samsung-panel-item-row">
                <span class="samsung-panel-item-label">{label}</span>
              </span>
            </span>
          </button>
        )
      } else {
        const choice = activePanelChoices?.[index]
        if (!choice) continue
        items.push(
          <button
            type="button"
            key={choice.id || `${index}-${choice.label}`}
            data-panel-index={index}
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
        )
      }
    }
    if (shouldWindowPanel && panelWindowEnd < activePanelLength) {
      items.push(
        <div
          key="panel-spacer-bottom"
          class="player-panel-spacer"
          aria-hidden="true"
          style={{ height: `${(activePanelLength - panelWindowEnd) * PANEL_ITEM_HEIGHT}px`, flexShrink: 0 }}
        />
      )
    }
    return items
  }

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
    {deadCdnPrompt && deadCdnBannerText && buffering && !error && !panel && !toolbar && (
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
    {overlayVisible && <div class="player-overlay">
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
            <span class="samsung-seek-target">{formatTime(currentTime)}</span>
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
      <div
        class="player-panel-list"
        onScroll={shouldWindowPanel ? (e) => {
          const el = e.currentTarget
          if (el.clientHeight <= 0) return
          const approxCenter = Math.max(0, Math.min(activePanelLength - 1, Math.floor((el.scrollTop + el.clientHeight / 2) / PANEL_ITEM_HEIGHT)))
          setPanelScrollAnchor(prev => (prev !== null && Math.abs(prev - approxCenter) < 3 ? prev : approxCenter))
        } : undefined}
      >{renderPanelRows()}</div>
    </div>}
  </div>
}
