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
import { extractAvplayErrorCode, SamsungAVPlayer, type AVPlayTrack } from '../tizen/avplay'
import { streamCandidates } from '../tizen/streamCandidates'
import { playerDiagnostic } from '../tizen/diagnostics'
import { loadSubtitleCues, subtitleAt, type SubtitleCue } from '../tizen/subtitleCues'
import { getAvailableQualities, getStreamUrl, withHlsAudioIndex } from '../platform/media'
import {
  findSubtitleIndex,
  getAudioTrackName,
  getLocalSettings,
  getSavedDisplayModePreference,
  getSavedSubtitlePreference,
  isDisplayMode,
  saveAudioPreference,
  saveDisplayModePreference,
  saveLocalSettings,
  saveSubtitlePreference,
  type DisplayMode,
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

const SEEK_DEBOUNCE_MS = 450
const MAX_RECOVERY_ATTEMPTS = 2
const STABLE_PLAYBACK_TICKS_FOR_RESET = 5
const BUFFER_THROTTLE_MS = 200
const BUFFER_THROTTLE_STEP = 5
const SUBTITLE_SHIFT_STEP = 0.5
const SUBTITLE_SHIFT_MIN = -30
const SUBTITLE_SHIFT_MAX = 30
const TRANSIENT_NOTICE_MS = 3000

const SUBTITLE_SIZES: SubtitleSize[] = ['small', 'medium', 'large', 'xlarge']
const SUBTITLE_BACKGROUNDS: SubtitleBackground[] = ['translucent', 'solid', 'none']
const SUBTITLE_POSITIONS: SubtitlePosition[] = ['bottom', 'lower', 'raised']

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

const RECOVERABLE_ERROR_CODES = new Set([
  'PLAYER_ERROR_CONNECTION_FAILED',
  'PLAYER_ERROR_INVALID_URI',
  'PrepareTimeout'
])

function isRecoverableError(message: string): boolean {
  return RECOVERABLE_ERROR_CODES.has(extractAvplayErrorCode(message))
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

function buildProgressTarget(itemId?: number, episode?: number, season?: number): PlaybackProgressTarget | undefined {
  if (!itemId) return undefined
  return { itemId, video: episode ?? 1, season }
}

export function SamsungPlayerScreen(props: PlayerProps) {
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const latest = useRef(props)
  latest.current = props
  const session = useRef<SamsungAVPlayer | null>(null)
  const activeTarget = useRef<PlaybackProgressTarget | undefined>(buildProgressTarget(props.itemId, props.episode, props.season))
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
  const refreshAbort = useRef<AbortController | null>(null)
  const recoveryTimer = useRef(0)
  const recoveryAttempts = useRef(0)
  const stableSeconds = useRef(0)
  const selectedQuality = useRef(props.initialQuality || '')
  const cues = useRef<SubtitleCue[]>([])
  const baseCueShift = useRef(0)
  const userCueShiftRef = useRef(0)
  const subtitleAbort = useRef<AbortController | null>(null)
  const nativeSubtitle = useRef<number | null>(null)
  const subtitleRestoredForEpisode = useRef(false)
  const applySubtitleRef = useRef<(index: number, persist: boolean, extList?: Subtitle[], nativeList?: AVPlayTrack[]) => Promise<void>>(async () => {})
  const lastDisplayedSecond = useRef(-1)
  const pendingSeek = useRef<number | null>(null)
  const seekOriginRef = useRef<number | null>(null)
  const seekTimer = useRef(0)
  const seekInFlight = useRef(false)
  const lastBufferBusy = useRef(true)
  const lastBufferPercent = useRef(0)
  const lastBufferUpdateAt = useRef(0)
  const recoverRef = useRef<(message: string, pausedOverride?: boolean) => void>(() => {})
  const noticeTimerRef = useRef(0)
  const deviceInfoSeq = useRef(0)
  const deviceSavingRef = useRef(false)
  const introSegmentsRef = useRef<IntroDbSegments | null>(null)
  const handledSkipKeysRef = useRef<Set<string>>(new Set())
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
  const [live, setLive] = useState(false)
  const [tracks, setTracks] = useState<AVPlayTrack[]>([])
  const [availableFiles, setAvailableFiles] = useState<VideoFile[]>(() => props.files || [])
  const [subtitle, setSubtitle] = useState('')
  const [userCueShift, setUserCueShift] = useState(0)
  const [subtitleSize, setSubtitleSize] = useState<SubtitleSize>(resolveSubtitleSize)
  const [subtitleBackground, setSubtitleBackground] = useState<SubtitleBackground>(resolveSubtitleBackground)
  const [subtitlePosition, setSubtitlePosition] = useState<SubtitlePosition>(resolveSubtitlePosition)
  const [displayMode, setDisplayModeState] = useState<DisplayMode>(() => resolveInitialDisplayMode(props.itemId))
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null)
  const [deviceInfoLoading, setDeviceInfoLoading] = useState(false)
  const [deviceInfoError, setDeviceInfoError] = useState(false)
  const [deviceSaving, setDeviceSaving] = useState(false)
  const [settingsReloadTick, setSettingsReloadTick] = useState(0)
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
  const [notice, setNotice] = useState<string | null>(null)

  const clearNoticeTimer = useCallback(() => {
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = 0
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

  const performSkipSeek = useCallback((targetSec: number, noticeMessage?: string) => {
    const player = session.current
    if (!player || liveRef.current) return
    clearPendingSeek()
    const maxTime = durationRef.current > 0 ? Math.max(0, durationRef.current - 1) : targetSec
    const clamped = Math.max(0, Math.min(targetSec, maxTime))
    time.current = clamped
    lastDisplayedSecond.current = Math.floor(clamped)
    setCurrentTime(clamped)
    if (noticeMessage) showTransientNotice(noticeMessage)
    void player.seek(clamped).then(
      performed => {
        if (performed) flush()
      },
      reportError
    )
  }, [clearPendingSeek, flush, reportError, showTransientNotice])

  const executeSkipSegment = useCallback((seg: ActiveSkipSegment) => {
    const segKey = `${seg.kind}:${Math.round(seg.startSec)}-${Math.round(seg.endSec)}`
    handledSkipKeysRef.current.add(segKey)
    clearActiveSkip()
    if (seg.kind === 'outro' && latest.current.onPlayNextEpisode) {
      flush()
      skipCleanupFlush.current = true
      latest.current.onPlayNextEpisode()
      return
    }
    performSkipSeek(seg.endSec)
  }, [clearActiveSkip, flush, performSkipSeek])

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
      handledSkipKeysRef.current.add(segKey)
      clearActiveSkip()
      performSkipSeek(seg.endSec, tRef.current.introSkipped)
      return
    }
    const prev = activeSkipRef.current
    if (!prev || prev.kind !== seg.kind || prev.startSec !== seg.startSec || prev.endSec !== seg.endSec) {
      activeSkipRef.current = seg
      setActiveSkip(seg)
    }
  }, [clearActiveSkip, performSkipSeek])

  evaluateSkipRef.current = evaluateSkipAt

  const leave = useCallback(() => {
    loadSequence.current++
    clearPendingSeek()
    window.clearTimeout(recoveryTimer.current)
    refreshAbort.current?.abort()
    flush()
    skipCleanupFlush.current = true
    session.current?.close()
    latest.current.onBack()
  }, [clearPendingSeek, flush])

  const reload = useCallback(async (
    url: string,
    position: number,
    paused = !playing.current,
    refresh = false,
    initialNotice: string | null = null
  ) => {
    const player = session.current
    if (!player) return
    const sequence = ++loadSequence.current
    clearPendingSeek()
    clearNoticeTimer()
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
    setBuffering(true)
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
          url = getStreamUrl(links.files, selectedQuality.current, latest.current.streamingType) || url
        }
      } catch { /* A temporary API failure can still be retried with the existing link. */ }
      finally { window.clearTimeout(timer) }
    }
    if (sequence !== loadSequence.current) return
    const preferAc3 = Boolean(getLocalSettings().preferAc3)
    const options = streamCandidates(url, resolvedFiles.current, selectedQuality.current, audioSelection.current, preferAc3)
    if (!options.length) {
      loading.current = false
      lastBufferBusy.current = false
      setBuffering(false)
      setError(tRef.current.playerNoStreamUrl)
      return
    }
    for (let index = 0; index < options.length; index++) {
      if (sequence !== loadSequence.current) return
      try {
        stream.current = options[index]
        if (index) setNotice(tRef.current.playerTryingAltFormat)
        const media = await player.load(options[index], position, paused, 45000)
        if (sequence !== loadSequence.current) return
        durationRef.current = media.duration
        liveRef.current = media.live
        setDuration(media.duration)
        setTracks(media.tracks)
        setLive(media.live)
        loading.current = false
        setNotice(media.warning ?? null)
        if (media.warning) setVisible(true)
        // A track unavailable in a different container must not discard a
        // working video or trigger another lengthy stream preparation.
        try {
          if (!/master-v1a\d+/i.test(options[index]) && audioSelection.current > 0) {
            const audio = media.tracks.filter(track => track.type === 'AUDIO')[audioSelection.current]
            if (audio) player.selectAudio(audio.index)
          }
          if (nativeSubtitle.current !== null) player.selectSubtitle(nativeSubtitle.current)
        } catch (trackError) { reportError(trackError) }
        if (!subtitleRestoredForEpisode.current) {
          subtitleRestoredForEpisode.current = true
          if (latest.current.itemId) {
            const savedSub = getSavedSubtitlePreference(latest.current.itemId)
            if (savedSub && savedSub !== 'off') {
              const sortedExt = sortSubtitleTracks((latest.current.subtitles || []).filter(sub => !!sub.url))
              const textTracks = media.tracks.filter(track => track.type === 'TEXT')
              const matchedIdx = findSubtitleIndex(sortedExt, textTracks, savedSub)
              if (matchedIdx >= 0) {
                void applySubtitleRef.current(matchedIdx, false, sortedExt, textTracks)
              }
            }
          }
        }
        return
      } catch (loadError) {
        if (sequence !== loadSequence.current) return
        if (index < options.length - 1) continue
        const message = loadError instanceof Error ? loadError.message : tRef.current.playerAvplayError
        loading.current = false
        playing.current = false
        setIsPlaying(false)
        lastBufferBusy.current = false
        setBuffering(false)
        if (isRecoverableError(message) && !document.hidden && recoveryAttempts.current < MAX_RECOVERY_ATTEMPTS) {
          recoverRef.current(message, paused)
          return
        }
        setError(message)
        setVisible(true)
      }
    }
  }, [clearPendingSeek, clearNoticeTimer, reportError])

  const recoverConnection = useCallback((message: string, pausedOverride?: boolean) => {
    if (loading.current) return // Preparation failures are handled by format fallback.
    const paused = pausedOverride ?? !playing.current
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

  useEffect(() => {
    const sessionTarget = buildProgressTarget(props.itemId, props.episode, props.season)
    activeTarget.current = sessionTarget
    skipCleanupFlush.current = false
    const flushSession = () => flushWithTarget(sessionTarget)

    const api = window.webapis?.avplay
    if (!api) {
      setError(tRef.current.playerAvplayUnavailable)
      lastBufferBusy.current = false
      setBuffering(false)
      return
    }
    document.body.classList.add('avplay-active')
    document.documentElement.classList.add('avplay-active')
    time.current = props.startTime || 0
    durationRef.current = 0
    liveRef.current = false
    prefetchedNextRef.current = false
    restoreFailed.current = false
    lastDisplayedSecond.current = -1
    audioSelection.current = props.initialAudioIndex || 0
    resolvedFiles.current = props.files || []
    setAvailableFiles(props.files || [])
    recoveryAttempts.current = 0
    stableSeconds.current = 0
    selectedQuality.current = props.initialQuality || ''
    cues.current = []
    baseCueShift.current = 0
    userCueShiftRef.current = 0
    nativeSubtitle.current = null
    subtitleRestoredForEpisode.current = false
    const initialMode = resolveInitialDisplayMode(props.itemId)
    setDisplayModeState(initialMode)
    clearPendingSeek()
    clearNoticeTimer()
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
    const player = new SamsungAVPlayer(api, {
      onTime: seconds => {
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
        const now = Date.now()
        const busyChanged = busy !== lastBufferBusy.current
        const edgePercent = percent === 0 || percent === 100
        const percentDelta = Math.abs(percent - lastBufferPercent.current) >= BUFFER_THROTTLE_STEP
        const timeElapsed = now - lastBufferUpdateAt.current >= BUFFER_THROTTLE_MS
        if (busyChanged) {
          lastBufferBusy.current = busy
          setBuffering(busy)
        }
        if (busyChanged || edgePercent || (percentDelta && timeElapsed)) {
          if (percent !== lastBufferPercent.current || busyChanged) {
            lastBufferPercent.current = percent
            lastBufferUpdateAt.current = now
            setBufferPercent(percent)
          }
        }
      },
      onPlaying: value => { playing.current = value; setIsPlaying(value) },
      onEnded: () => {
        flushSession()
        if (latest.current.onPlayNextEpisode) {
          skipCleanupFlush.current = true
        }
        ended.current = true
        setVisible(true)
        latest.current.onPlayNextEpisode?.()
      },
      onError: message => recoverConnection(message),
      onWarning: message => { setNotice(message); setVisible(true) }
    })
    session.current = player
    player.setDisplayMode(initialMode)
    void reload(props.url, props.startTime || 0, false)
    const lifecycle = () => {
      if (document.hidden) {
        window.clearTimeout(recoveryTimer.current)
        recoveryTimer.current = 0
        refreshAbort.current?.abort()
        flushSession()
        if (loading.current) {
          loadSequence.current++
          player.close()
          loading.current = false
          lastBufferBusy.current = false
          setBuffering(false)
          restoreFailed.current = true
        } else {
          player.suspend()
        }
      } else {
        if (!restoreFailed.current) {
          const restored = player.restore()
          restoreFailed.current = !restored
        }
        setVisible(true)
      }
    }
    const periodic = window.setInterval(() => { if (playing.current) flushSession() }, 10000)
    document.addEventListener('visibilitychange', lifecycle)
    window.addEventListener('pagehide', flushSession)
    return () => {
      loadSequence.current++
      deviceInfoSeq.current++
      clearPendingSeek()
      clearNoticeTimer()
      window.clearTimeout(recoveryTimer.current)
      refreshAbort.current?.abort()
      if (!skipCleanupFlush.current) {
        flushSession()
      }
      subtitleAbort.current?.abort()
      player.close()
      session.current = null
      window.clearInterval(periodic)
      document.removeEventListener('visibilitychange', lifecycle)
      window.removeEventListener('pagehide', flushSession)
      document.body.classList.remove('avplay-active')
      document.documentElement.classList.remove('avplay-active')
    }
  }, [props.url, props.itemId, props.season, props.episode, props.startTime, props.initialQuality, props.initialAudioIndex, reload, flushWithTarget, recoverConnection, clearPendingSeek, clearNoticeTimer])

  useEffect(() => {
    introSegmentsRef.current = null
    handledSkipKeysRef.current = new Set()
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
    seekInFlight.current = true
    void player.seek(target).then(
      performed => {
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
  const externalSubs = useMemo(() => sortSubtitleTracks((props.subtitles || []).filter(sub => !!sub.url)), [props.subtitles])
  const nativeSubs = tracks.filter(track => track.type === 'TEXT')
  const nativeAudios = tracks.filter(track => track.type === 'AUDIO')
  const audios = props.audios || []
  const activeExternalSubtitle = subtitleIndex >= 0 && subtitleIndex < externalSubs.length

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
    optimistic: (prev: DeviceInfo) => DeviceInfo
  ) => {
    if (!deviceInfo || deviceSavingRef.current) return
    deviceSavingRef.current = true
    setDeviceSaving(true)
    const targetId = deviceInfo.id
    const resumeAt = time.current
    const keepPaused = !playing.current
    void (async () => {
      try {
        await updateDeviceSettings(targetId, patch)
        invalidateCache('device:info')
        invalidateCache('media-links:')
        setDeviceInfo(prev => (prev ? optimistic(prev) : prev))
        setPanel(null)
        flush()
        void reload(stream.current, resumeAt, keepPaused, true, tRef.current.playerSettingsApplying)
      } catch (err) {
        reportError(err)
      } finally {
        deviceSavingRef.current = false
        setDeviceSaving(false)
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
    let url = getStreamUrl(resolvedFiles.current, selected, props.streamingType, { preferClassicHls: props.streamingType !== 'hls4' })
    if (!url) { setNotice(t.playerNoQualityUrl); return }
    url = withHlsAudioIndex(url, audioSelection.current)
    setQuality(selected)
    selectedQuality.current = selected
    flush()
    void reload(url, time.current)
  }
  const chooseAudio = (index: number) => {
    try {
      const changed = withHlsAudioIndex(stream.current, index)
      if (/master-v1a\d+/i.test(stream.current)) {
        audioSelection.current = index
        void reload(changed, time.current)
      } else {
        const track = nativeAudios[index]
        if (!track) throw new Error(t.playerTrackUnavailable)
        session.current?.selectAudio(track.index)
        audioSelection.current = index
      }
      setAudioIndex(index)
      if (props.itemId && audios[index]) saveAudioPreference(props.itemId, audios[index])
    } catch (audioError) { reportError(audioError) }
  }
  const applySubtitleTrack = async (
    index: number,
    persist: boolean,
    extList: Subtitle[] = externalSubs,
    nativeList: AVPlayTrack[] = nativeSubs
  ) => {
    subtitleAbort.current?.abort()
    cues.current = []
    setSubtitle('')
    nativeSubtitle.current = null
    if (persist) subtitleRestoredForEpisode.current = true
    try {
      session.current?.selectSubtitle(null)
      if (index < 0) {
        setSubtitleIndex(-1)
        if (persist && latest.current.itemId) {
          saveSubtitlePreference(latest.current.itemId, 'off')
        }
        return
      }
      const external = extList[index]
      if (external) {
        const abort = new AbortController()
        subtitleAbort.current = abort
        setNotice(tRef.current.playerLoadingSubtitles)
        const timer = window.setTimeout(() => abort.abort(), 15000)
        try {
          const loaded = await loadSubtitleCues(external.url, abort.signal)
          if (abort.signal.aborted) return
          cues.current = loaded
          baseCueShift.current = external.shift || 0
          setSubtitleIndex(index)
          setSubtitle(subtitleAt(loaded, time.current - (baseCueShift.current + userCueShiftRef.current)))
          setNotice(null)
          if (persist && latest.current.itemId) {
            saveSubtitlePreference(latest.current.itemId, {
              lang: external.lang,
              forced: Boolean(external.forced),
              embed: false
            })
          }
        } finally { window.clearTimeout(timer) }
      } else {
        const track = nativeList[index - extList.length]
        if (!track) return
        session.current?.selectSubtitle(track.index)
        nativeSubtitle.current = track.index
        setSubtitleIndex(index)
        if (persist && latest.current.itemId) {
          const lang = nativeTrackLang(track)
          if (lang) {
            saveSubtitlePreference(latest.current.itemId, {
              lang,
              forced: false,
              embed: true
            })
          }
        }
      }
    } catch (subError) {
      if (subtitleAbort.current?.signal.aborted) return
      setSubtitleIndex(-1)
      reportError(subError)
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
        flush()
        skipCleanupFlush.current = true
        props.onPlayEpisode?.(season.number, episode.number)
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
                hint: t.playerHevcHint,
                active: Boolean(deviceInfo.settings.supportHevc),
                keepOpen: true,
                disabled: deviceSaving,
                apply: () => {
                  const next = deviceInfo.settings.supportHevc ? 0 : 1
                  applyDeviceSettingChange(
                    { supportHevc: next },
                    prev => ({ ...prev, settings: { ...prev.settings, supportHevc: next } })
                  )
                }
              },
              {
                id: 'flag-hdr',
                label: `${t.supportHdr}: ${deviceInfo.settings.supportHdr ? t.on : t.off}`,
                active: Boolean(deviceInfo.settings.supportHdr),
                keepOpen: true,
                disabled: deviceSaving,
                apply: () => {
                  const next = deviceInfo.settings.supportHdr ? 0 : 1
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
  const buttons: Choice[] = [
    { id: 'btn-play', label: isPlaying ? `Ⅱ ${t.pause}` : `▶ ${t.play}`, apply: toggle },
    { id: 'btn-quality', label: `1 · ${quality || t.quality}`, apply: () => openPanel('quality') },
    { id: 'btn-audio', label: `2 · ${t.audio}`, apply: () => openPanel('audio') },
    { id: 'btn-subtitles', label: `3 · ${t.subtitles}`, apply: () => openPanel('subtitles') },
    ...(choices.episodes.length ? [{ id: 'btn-episodes', label: `4 · ${t.episodes}`, apply: () => openPanel('episodes') }] : []),
    { id: 'btn-settings', label: `5 · ${t.playerSettings}`, apply: () => openPanel('settings') },
    ...(props.onPlayPreviousEpisode ? [{ id: 'btn-prev', label: `◀ ${t.previousEpisode}`, apply: () => { flush(); skipCleanupFlush.current = true; props.onPlayPreviousEpisode?.() } }] : []),
    ...(props.onPlayNextEpisode ? [{ id: 'btn-next', label: `${t.nextEpisode} ▶`, apply: () => { flush(); skipCleanupFlush.current = true; props.onPlayNextEpisode?.() } }] : [])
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
    if (key === KEY_CODES.BACK || key === KEY_CODES.TIZEN_BACK || key === KEY_CODES.BACKSPACE) {
      if (panel) setPanel(null)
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
        void reload(stream.current, time.current, false, true)
      } else {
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

  return <div class="player-screen samsung-player">
    <object class="samsung-video" type="application/avplayer" aria-label="Samsung AVPlay" />
    {buffering && <div class="samsung-buffer" role="status"><div class="spinner spinner-md" />{t.loading} {bufferPercent}%</div>}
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
