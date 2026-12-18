import { useState, useEffect, useRef, useCallback, useMemo } from 'preact/hooks'
import type { JSX } from 'preact'
import { Audio, Subtitle, TVChannel, VideoFile } from '../api/kinopub'
import { isTizen, setScreensaver } from '../platform/tizen'
import { withHlsAudioIndex, getStreamUrl, getAvailableQualities } from '../platform/media'
import { saveAudioPreference, getAudioTrackName, getAuthSessionGeneration, type PlayerType } from '../storage'
import { KEY_CODES } from '../hooks'
import { useI18n } from '../i18n'
import { convertSrtUrlToVtt, sortSubtitleTracks, subtitleLanguageLabel } from '../utils/subtitles'
import type { EpisodeNavigationTarget, SeasonSummary } from '../utils/episodes'
import { isVideosSummary } from '../utils/videoVersions'
import {
  collectLiveHlsDiagnostics,
  createLiveHls,
  createTizenVodHls,
  Hls,
  isHlsPlaylistUrl,
  isLivePlaybackStalled,
  recoverLiveEdge,
  seekIntoBuffered
} from '../player/mseHls'
import '../styles/player.css'

function IconAudio() {
  return (
    <svg class="player-hint-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zm-7 8a1 1 0 0 1 2 0 5 5 0 0 0 10 0 1 1 0 1 1 2 0 7 7 0 0 1-6 6.93V21a1 1 0 1 1-2 0v-3.07A7 7 0 0 1 5 11z" />
    </svg>
  )
}

function IconSubtitles() {
  return (
    <svg class="player-hint-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M4 5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H4zm2 11h5a1 1 0 1 1 0 2H6a1 1 0 1 1 0-2zm7 0h5a1 1 0 1 1 0 2h-5a1 1 0 1 1 0-2zM6 12h12a1 1 0 1 1 0 2H6a1 1 0 1 1 0-2z" />
    </svg>
  )
}

function IconQuality() {
  return (
    <span class="player-hint-icon player-hint-icon-hd" aria-hidden="true">HD</span>
  )
}

function IconEpisodes() {
  return (
    <svg class="player-hint-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M4 5h16a1 1 0 0 1 1 1v3H3V6a1 1 0 0 1 1-1zm-1 6h18v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-7zm4 2v3h2v-3H7zm4 0v3h6v-3h-6z" />
    </svg>
  )
}

/** LG Magic Remote colored keys: red=1, green=2, yellow=3, blue=4 dots. */
function RemoteKeyDots({ count }: { count: 1 | 2 | 3 | 4 }) {
  return (
    <span class={`player-hint-key-dots dots-${count}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} class="player-hint-key-dot" />
      ))}
    </span>
  )
}

export const PROGRESS_SAVE_INTERVAL_MS = 10000
const MAX_VTT_CACHE_ENTRIES = 8

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && (Boolean(document.hidden) || document.visibilityState === 'hidden')
}

function playVideo(video: HTMLVideoElement | null | undefined): void {
  if (!video || isDocumentHidden()) return
  video.play().catch(err => {
    if (import.meta.env.DEV) console.error('play failed:', err)
  })
}

export interface PlaybackProgressTarget {
  itemId: number
  video: number
  season?: number
}

export type EpisodePlayOutcome = 'started' | 'cancelled' | 'failed'
export type EpisodePlayCallbackResult = void | boolean | EpisodePlayOutcome | Promise<void | boolean | EpisodePlayOutcome>

export interface PlayerProps {
  url: string
  title: string
  poster?: string
  audios?: Audio[]
  subtitles?: Subtitle[]
  files?: VideoFile[]
  streamingType?: string
  initialQuality?: string
  initialPaused?: boolean
  vodEngine?: PlayerType
  onVodEngineChange?: (engine: PlayerType) => void
  onQualityChange?: (quality: string) => void
  startTime?: number
  initialAudioIndex?: number
  itemId?: number
  imdbId?: string | null
  mediaId?: number | string
  nextEpisodeMediaId?: number | string
  preferHttp?: boolean
  isLive?: boolean
  liveChannelId?: number
  liveCurrentTitle?: string
  liveChannels?: TVChannel[]
  liveChannelIndex?: number
  onSelectLiveChannel?: (channel: TVChannel, index: number) => void
  previousEpisode?: EpisodeNavigationTarget
  nextEpisode?: EpisodeNavigationTarget
  season?: number
  episode?: number
  seasonsSummary?: SeasonSummary[]
  onPlayPreviousEpisode?: () => EpisodePlayCallbackResult
  onPlayNextEpisode?: () => EpisodePlayCallbackResult
  onPlayEpisode?: (season: number, episode: number) => EpisodePlayCallbackResult
  onBack: () => void
  onTimeUpdate?: (time: number, target?: PlaybackProgressTarget) => void
}

interface ControlsState {
  visible: boolean
  activePanel: 'none' | 'audio' | 'subtitles' | 'quality' | 'episodes'
  selectedAudioIndex: number
  selectedSubtitleIndex: number
  selectedQuality: string | null
}

interface EpisodesPanelFocus {
  seasonIndex: number
  episodeIndex: number
}

type PrimaryControl = 'previous' | 'play' | 'next'

function resolveEpisodesFocus(
  seasonsSummary: SeasonSummary[] | undefined,
  season?: number,
  episode?: number
): EpisodesPanelFocus {
  if (!seasonsSummary || seasonsSummary.length === 0) {
    return { seasonIndex: 0, episodeIndex: 0 }
  }

  let seasonIndex = seasonsSummary.findIndex(s => s.number === season)
  if (seasonIndex < 0) seasonIndex = 0

  const episodes = seasonsSummary[seasonIndex]?.episodes || []
  let episodeIndex = episodes.findIndex(ep => ep.number === episode)
  if (episodeIndex < 0) episodeIndex = 0

  return { seasonIndex, episodeIndex }
}

export function PlayerScreen({
  url,
  title,
  poster,
  audios = [],
  subtitles = [],
  files = [],
  streamingType,
  preferHttp = false,
  initialQuality,
  initialPaused = false,
  onQualityChange,
  startTime = 0,
  initialAudioIndex = 0,
  itemId = 0,
  previousEpisode,
  nextEpisode,
  season,
  episode,
  seasonsSummary,
  onPlayPreviousEpisode,
  onPlayNextEpisode,
  onPlayEpisode,
  onBack,
  onTimeUpdate
}: PlayerProps) {
  const { t } = useI18n()
  const videoRef = useRef<HTMLVideoElement>(null)
  const progressBarRef = useRef<HTMLDivElement>(null)
  const controlsTimeoutRef = useRef<number>(0)
  const lastTimeRef = useRef<number>(0)
  const displayedTimeSecondRef = useRef(-1)
  const isSeekingRef = useRef(false)
  const startTimeAppliedRef = useRef(false)
  const resumeAfterReloadRef = useRef<number | null>(null)
  const endedNavigationRef = useRef(false)
  const skipCleanupFlushRef = useRef(false)
  const hlsRef = useRef<Hls | null>(null)
  const mseFallbackTriedRef = useRef(false)
  const liveStreamRef = useRef(false)
  const lastHlsErrorRef = useRef<string | null>(null)
  const userPausedRef = useRef(Boolean(initialPaused))
  const sessionAuthGenRef = useRef(typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0)
  const reloadListenerCleanupRef = useRef<(() => void) | null>(null)

  const availableQualities = useMemo(() => getAvailableQualities(files), [files])
  const canUseMseHls = !__KINOWATCH_TIZEN_BUILD__ && isHlsPlaylistUrl(url) && Hls.isSupported()
  const [useMseHls, setUseMseHls] = useState(false)

  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [subtitleLoading, setSubtitleLoading] = useState(false)
  const vttCacheRef = useRef<Map<string, string>>(new Map())
  const subtitleRequestRef = useRef(0)
  const subtitleAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const audioApplyTimerRef = useRef<number>(0)
  const pendingAudioIndexRef = useRef<number | null>(null)
  const subtitleApplyTimerRef = useRef<number>(0)
  const pendingSubtitleIndexRef = useRef<number | null>(null)
  const flushSubtitleSelectionRef = useRef<() => void>(() => {})
  const panelListRef = useRef<HTMLDivElement>(null)
  /** Debounce HLS reload / SRT fetch while browsing lists with Up/Down. */
  const AUDIO_SELECT_DEBOUNCE_MS = 500
  const SUBTITLE_SELECT_DEBOUNCE_MS = 500
  const [controls, setControls] = useState<ControlsState>({
    visible: true,
    activePanel: 'none',
    selectedAudioIndex: Math.max(0, Math.min(initialAudioIndex, Math.max(0, audios.length - 1))),
    selectedSubtitleIndex: -1,
    selectedQuality: initialQuality || availableQualities[0] || null
  })
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [qualityHighlight, setQualityHighlight] = useState<string | null>(null)
  const [liveDiagLines, setLiveDiagLines] = useState<string[] | null>(null)
  const [isLiveStream, setIsLiveStream] = useState(false)
  const [hoverPreview, setHoverPreview] = useState<{ percent: number; time: number } | null>(null)
  const [primaryControlsActive, setPrimaryControlsActive] = useState(false)
  const [primaryControlFocus, setPrimaryControlFocus] = useState<PrimaryControl>('play')
  const [episodesFocus, setEpisodesFocus] = useState<EpisodesPanelFocus>(() => (
    resolveEpisodesFocus(seasonsSummary, season, episode)
  ))

  const hasEpisodesPanel = Boolean(seasonsSummary && seasonsSummary.length > 0)
  const versionsPanel = isVideosSummary(seasonsSummary)
  const selectableSubs = useMemo(
    () => sortSubtitleTracks(subtitles.filter(sub => Boolean(sub.url))),
    [subtitles]
  )
  const hasSubtitles = selectableSubs.length > 0

  const abortSubtitleRequest = useCallback(() => {
    subtitleAbortRef.current?.abort()
    subtitleAbortRef.current = null
  }, [])

  const clearVttCache = useCallback(() => {
    vttCacheRef.current.forEach(blobUrl => URL.revokeObjectURL(blobUrl))
    vttCacheRef.current.clear()
  }, [])

  const clearVideoTracks = useCallback((video: HTMLVideoElement) => {
    while (video.firstChild) {
      video.removeChild(video.lastChild!)
    }
    const tracks = video.textTracks
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].mode = 'disabled'
    }
  }, [])

  const progressTarget = useMemo<PlaybackProgressTarget | undefined>(
    () => (itemId > 0 ? { itemId, video: episode ?? 1, season } : undefined),
    [itemId, episode, season]
  )

  const reportTime = useCallback((value: number) => {
    if (!onTimeUpdate) return
    if (typeof getAuthSessionGeneration === 'function' && sessionAuthGenRef.current !== getAuthSessionGeneration()) {
      return
    }
    if (progressTarget) onTimeUpdate(value, progressTarget)
    else onTimeUpdate(value)
  }, [onTimeUpdate, progressTarget])

  useEffect(() => {
    sessionAuthGenRef.current = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    endedNavigationRef.current = false
    skipCleanupFlushRef.current = false
    startTimeAppliedRef.current = false
    resumeAfterReloadRef.current = null
    lastTimeRef.current = 0
    displayedTimeSecondRef.current = -1
    mseFallbackTriedRef.current = false
    liveStreamRef.current = false
    lastHlsErrorRef.current = null
    userPausedRef.current = Boolean(initialPaused)
    reloadListenerCleanupRef.current?.()
    reloadListenerCleanupRef.current = null
    // Drop previous episode <track> nodes and Blob URLs — same <video> is reused across auto-next.
    abortSubtitleRequest()
    clearVttCache()
    subtitleRequestRef.current += 1
    pendingSubtitleIndexRef.current = null
    if (subtitleApplyTimerRef.current) {
      window.clearTimeout(subtitleApplyTimerRef.current)
      subtitleApplyTimerRef.current = 0
    }
    if (videoRef.current) {
      clearVideoTracks(videoRef.current)
    }
    setSubtitleLoading(false)
    setUseMseHls(false)
    setIsLiveStream(false)
    setLiveDiagLines(null)
    setCurrentTime(0)
    setDuration(0)
    setBuffered(0)
    setErrorMessage(null)
    setControls(prev => ({
      ...prev,
      visible: true,
      activePanel: 'none',
      selectedAudioIndex: Math.max(0, Math.min(initialAudioIndex, Math.max(0, audios.length - 1))),
      selectedSubtitleIndex: -1,
      selectedQuality: initialQuality || availableQualities[0] || null
    }))
    setPrimaryControlsActive(false)
    setPrimaryControlFocus('play')
    setEpisodesFocus(resolveEpisodesFocus(seasonsSummary, season, episode))
  }, [url, initialAudioIndex, audios.length, initialQuality, initialPaused, availableQualities[0], seasonsSummary, season, episode, clearVideoTracks, abortSubtitleRequest, clearVttCache])

  const flushTime = useCallback((time?: number) => {
    const video = videoRef.current
    const value = Math.floor(time ?? video?.currentTime ?? 0)
    if (value > 0) {
      lastTimeRef.current = value
      reportTime(value)
    }
  }, [reportTime])

  useEffect(() => {
    const id = window.setInterval(() => {
      const video = videoRef.current
      if (!video || video.paused || video.ended) return
      const value = video.currentTime
      if (!Number.isFinite(value) || value <= 0) return
      if (Math.abs(value - lastTimeRef.current) < 1) return
      lastTimeRef.current = value
      reportTime(value)
    }, PROGRESS_SAVE_INTERVAL_MS)
    return () => window.clearInterval(id)
  }, [reportTime])

  useEffect(() => {
    const flushIfHidden = () => {
      if (isDocumentHidden()) {
        userPausedRef.current = true
        const video = videoRef.current
        if (video && !video.paused) {
          try { video.pause() } catch { /* ignore */ }
        }
        flushTime()
      }
    }
    const flushOnPageHide = () => {
      userPausedRef.current = true
      flushTime()
    }
    document.addEventListener('visibilitychange', flushIfHidden)
    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      document.removeEventListener('visibilitychange', flushIfHidden)
      window.removeEventListener('pagehide', flushOnPageHide)
    }
  }, [flushTime])

  const reloadStream = useCallback((nextSrc: string, resumeAt: number, wasPaused: boolean) => {
    const video = videoRef.current
    if (!video) return
    reloadListenerCleanupRef.current?.()
    reloadListenerCleanupRef.current = null
    userPausedRef.current = wasPaused
    resumeAfterReloadRef.current = resumeAt
    const onLoaded = () => {
      video.removeEventListener('loadedmetadata', onLoaded)
      if (reloadListenerCleanupRef.current === cleanup) {
        reloadListenerCleanupRef.current = null
      }
      const target = resumeAfterReloadRef.current
      resumeAfterReloadRef.current = null
      if (target != null && target > 0 && Number.isFinite(target)) {
        video.currentTime = target
        setCurrentTime(target)
      }
      if (!wasPaused && !userPausedRef.current && !isDocumentHidden()) {
        playVideo(video)
      }
    }
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded)
    }
    reloadListenerCleanupRef.current = cleanup
    video.addEventListener('loadedmetadata', onLoaded)
    const hls = hlsRef.current
    if (hls) {
      hls.loadSource(nextSrc)
    } else {
      video.src = nextSrc
    }
    flushTime(resumeAt)
  }, [flushTime])

  useEffect(() => {
    if (__KINOWATCH_TIZEN_BUILD__) return
    const video = videoRef.current
    if (!video || !useMseHls) {
      hlsRef.current?.destroy()
      hlsRef.current = null
      return
    }

    setErrorMessage(null)
    setLiveDiagLines(null)
    lastHlsErrorRef.current = null
    video.removeAttribute('src')
    // Avoid video.load() here — it races MediaSource attach on webOS.

    const isVodMse = files.length > 0
    const resumePosition = startTime > 0 && !startTimeAppliedRef.current ? startTime : -1
    const hls = isVodMse ? createTizenVodHls(resumePosition) : createLiveHls()
    hlsRef.current = hls
    let startupSeekDone = isVodMse
    let fatalNetworkRetries = 0
    let fatalMediaRetries = 0
    let fatalRetryTimer = 0
    const MAX_FATAL_RETRIES = 3
    liveStreamRef.current = !isVodMse
    setIsLiveStream(!isVodMse)
    hls.attachMedia(video)
    hls.loadSource(url)

    const refreshDiag = (forceShow = false) => {
      if (isVodMse) return
      const lines = collectLiveHlsDiagnostics(hlsRef.current, video, {
        lastError: lastHlsErrorRef.current,
        url
      })
      if (forceShow || isLivePlaybackStalled(video)) {
        setLiveDiagLines(lines)
      }
    }

    const onParsed = () => {
      if (!startupSeekDone) {
        startupSeekDone = seekIntoBuffered(video) || startupSeekDone
      }
      if (!userPausedRef.current && !isDocumentHidden()) {
        playVideo(video)
      }
      refreshDiag(false)
    }
    const onLevelLoaded = (_event: string, data: { details?: { live?: boolean } }) => {
      if (data.details && data.details.live === false) {
        liveStreamRef.current = false
        setIsLiveStream(false)
      }
      refreshDiag(false)
    }
    const onFragBuffered = () => {
      fatalNetworkRetries = 0
      fatalMediaRetries = 0
      if (!startupSeekDone) {
        startupSeekDone = seekIntoBuffered(video) || startupSeekDone
      }
      if (video.paused && !userPausedRef.current) playVideo(video)
      if (!isLivePlaybackStalled(video)) {
        setLiveDiagLines(null)
      }
    }
    const onWaiting = () => {
      if (!liveStreamRef.current || userPausedRef.current) return
      if (recoverLiveEdge(video)) {
        hls.startLoad()
      }
      if (!userPausedRef.current && !isDocumentHidden()) {
        playVideo(video)
      }
    }
    const onHlsError = (_event: string, data: { fatal?: boolean; type?: string; details?: string }) => {
      lastHlsErrorRef.current = `${data.fatal ? 'fatal' : 'warn'} ${data.type || '?'}: ${data.details || '?'}`
      if (!data.fatal) {
        if (data.details === 'bufferStalledError' || data.details === 'bufferNudgeOnStall') {
          if (liveStreamRef.current) recoverLiveEdge(video)
          if (!userPausedRef.current) playVideo(video)
        }
        refreshDiag(false)
        return
      }
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && fatalNetworkRetries < MAX_FATAL_RETRIES) {
        fatalNetworkRetries += 1
        const delayMs = fatalNetworkRetries * 1500
        window.clearTimeout(fatalRetryTimer)
        fatalRetryTimer = window.setTimeout(() => {
          if (hlsRef.current === hls) hls.startLoad()
        }, delayMs)
        refreshDiag(true)
        return
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && fatalMediaRetries < MAX_FATAL_RETRIES) {
        fatalMediaRetries += 1
        const delayMs = fatalMediaRetries * 1000
        window.clearTimeout(fatalRetryTimer)
        fatalRetryTimer = window.setTimeout(() => {
          if (hlsRef.current === hls) hls.recoverMediaError()
        }, delayMs)
        refreshDiag(true)
        return
      }
      refreshDiag(true)
      setErrorMessage(`HLS.js ${data.type || 'ERROR'}: ${data.details || 'fatal'}`)
      hls.destroy()
      if (hlsRef.current === hls) hlsRef.current = null
    }

    hls.on(Hls.Events.MANIFEST_PARSED, onParsed)
    hls.on(Hls.Events.LEVEL_LOADED, onLevelLoaded)
    hls.on(Hls.Events.FRAG_BUFFERED, onFragBuffered)
    hls.on(Hls.Events.ERROR, onHlsError)
    video.addEventListener('waiting', onWaiting)

    const stallTimer = window.setTimeout(() => {
      if (hlsRef.current === hls && !isVodMse && isLivePlaybackStalled(video)) {
        refreshDiag(true)
      }
    }, 7000)

    return () => {
      window.clearTimeout(stallTimer)
      window.clearTimeout(fatalRetryTimer)
      video.removeEventListener('waiting', onWaiting)
      hls.off(Hls.Events.MANIFEST_PARSED, onParsed)
      hls.off(Hls.Events.LEVEL_LOADED, onLevelLoaded)
      hls.off(Hls.Events.FRAG_BUFFERED, onFragBuffered)
      hls.off(Hls.Events.ERROR, onHlsError)
      hls.destroy()
      if (hlsRef.current === hls) hlsRef.current = null
    }
  }, [url, useMseHls, files.length, startTime])

  const getRatioFromClientX = useCallback((clientX: number) => {
    const bar = progressBarRef.current
    if (!bar) return null
    const rect = bar.getBoundingClientRect()
    if (rect.width <= 0) return null
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      subtitleRequestRef.current += 1
      abortSubtitleRequest()
      clearVttCache()
    }
  }, [abortSubtitleRequest, clearVttCache])

  const formatTime = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const s = Math.floor(seconds % 60)
    if (h > 0) {
      return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
    }
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  const showControls = useCallback(() => {
    setControls(prev => prev.visible ? prev : { ...prev, visible: true })
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current)
    }
    controlsTimeoutRef.current = window.setTimeout(() => {
      if (!isPlaying || isSeekingRef.current) return
      setControls(prev => {
        if (prev.activePanel !== 'none') return prev
        return { ...prev, visible: false, activePanel: 'none' }
      })
      setPrimaryControlsActive(false)
    }, 5000)
  }, [isPlaying])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      userPausedRef.current = false
      if (!userPausedRef.current && !isDocumentHidden()) {
        playVideo(video)
      }
    } else {
      userPausedRef.current = true
      video.pause()
    }
    showControls()
  }, [showControls])

  const seek = useCallback((delta: number) => {
    const video = videoRef.current
    if (!video || !Number.isFinite(video.duration) || !Number.isFinite(video.currentTime)) return
    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + delta))
    setCurrentTime(video.currentTime)
    showControls()
  }, [showControls])

  const seekToClientX = useCallback((clientX: number) => {
    const video = videoRef.current
    const ratio = getRatioFromClientX(clientX)
    if (!video || ratio === null || !Number.isFinite(video.duration) || video.duration <= 0) return

    const nextTime = ratio * video.duration
    video.currentTime = nextTime
    setCurrentTime(nextTime)
    flushTime(nextTime)
    showControls()
  }, [flushTime, getRatioFromClientX, showControls])

  const updateHoverPreview = useCallback((clientX: number) => {
    const video = videoRef.current
    const ratio = getRatioFromClientX(clientX)
    if (!video || ratio === null || !Number.isFinite(video.duration) || video.duration <= 0) {
      setHoverPreview(null)
      return
    }
    setHoverPreview({
      percent: ratio * 100,
      time: ratio * video.duration
    })
  }, [getRatioFromClientX])

  const handleProgressPointerDown = useCallback((event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    isSeekingRef.current = true
    showControls()
    seekToClientX(event.clientX)
    updateHoverPreview(event.clientX)

    const target = event.currentTarget
    target.setPointerCapture?.(event.pointerId)

    const handleMove = (moveEvent: PointerEvent) => {
      seekToClientX(moveEvent.clientX)
      updateHoverPreview(moveEvent.clientX)
    }
    const handleUp = (upEvent: PointerEvent) => {
      isSeekingRef.current = false
      seekToClientX(upEvent.clientX)
      target.releasePointerCapture?.(upEvent.pointerId)
      target.removeEventListener('pointermove', handleMove)
      target.removeEventListener('pointerup', handleUp)
      target.removeEventListener('pointercancel', handleUp)
      showControls()
    }

    target.addEventListener('pointermove', handleMove)
    target.addEventListener('pointerup', handleUp)
    target.addEventListener('pointercancel', handleUp)
  }, [seekToClientX, showControls, updateHoverPreview])

  const handleProgressClick = useCallback((event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (isSeekingRef.current) return
    seekToClientX(event.clientX)
  }, [seekToClientX])

  const handleProgressMouseMove = useCallback((event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    showControls()
    updateHoverPreview(event.clientX)
  }, [showControls, updateHoverPreview])

  const handleProgressMouseLeave = useCallback(() => {
    if (!isSeekingRef.current) {
      setHoverPreview(null)
    }
  }, [])

  const playAdjacentEpisode = useCallback((callback?: () => EpisodePlayCallbackResult) => {
    if (!callback) return
    const video = videoRef.current
    const wasPlaying = Boolean(video && !video.paused && !video.ended)
    flushTime()
    skipCleanupFlushRef.current = true
    video?.pause()
    const result = callback()
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void (result as Promise<void | boolean | EpisodePlayOutcome>).then(
        outcome => {
          if (outcome === false || outcome === 'cancelled' || outcome === 'failed') {
            skipCleanupFlushRef.current = false
            endedNavigationRef.current = false
            if (wasPlaying) playVideo(videoRef.current)
          }
        },
        () => {
          skipCleanupFlushRef.current = false
          endedNavigationRef.current = false
          if (wasPlaying) playVideo(videoRef.current)
        }
      )
    }
  }, [flushTime])

  const clearAudioApplyTimer = useCallback(() => {
    if (audioApplyTimerRef.current) {
      window.clearTimeout(audioApplyTimerRef.current)
      audioApplyTimerRef.current = 0
    }
  }, [])

  const applyAudioTrack = useCallback((listIndex: number) => {
    const video = videoRef.current
    const selected = audios[listIndex]
    if (itemId > 0 && selected) {
      saveAudioPreference(itemId, selected)
    }
    if (!video || listIndex < 0) return

    const currentSrc = video.currentSrc || video.getAttribute('src') || url
    const nextSrc = withHlsAudioIndex(currentSrc, listIndex)
    if (nextSrc !== currentSrc) {
      reloadStream(nextSrc, video.currentTime, video.paused)
      return
    }

    const audioTracks = (video as unknown as {
      audioTracks?: { length: number; [i: number]: { enabled: boolean } }
    }).audioTracks
    if (!audioTracks || audioTracks.length <= 1) return

    const trackIndex = Math.min(listIndex, audioTracks.length - 1)
    for (let i = 0; i < audioTracks.length; i++) {
      audioTracks[i].enabled = i === trackIndex
    }
  }, [url, reloadStream, audios, itemId])

  // Persist restored preference so the same voice sticks across episodes even if
  // the user never opens the audio panel on this playback.
  useEffect(() => {
    if (itemId <= 0 || initialAudioIndex <= 0) return
    const selected = audios[initialAudioIndex]
    if (selected) saveAudioPreference(itemId, selected)
  }, [itemId, initialAudioIndex, audios])

  const flushAudioSelection = useCallback(() => {
    clearAudioApplyTimer()
    const pending = pendingAudioIndexRef.current
    if (pending == null) return
    pendingAudioIndexRef.current = null
    applyAudioTrack(pending)
  }, [clearAudioApplyTimer, applyAudioTrack])

  const selectAudio = useCallback((listIndex: number, options?: { debounce?: boolean }) => {
    setControls(prev => ({ ...prev, selectedAudioIndex: listIndex }))
    pendingAudioIndexRef.current = listIndex

    if (!options?.debounce) {
      clearAudioApplyTimer()
      pendingAudioIndexRef.current = null
      applyAudioTrack(listIndex)
      return
    }

    clearAudioApplyTimer()
    audioApplyTimerRef.current = window.setTimeout(() => {
      audioApplyTimerRef.current = 0
      const pending = pendingAudioIndexRef.current
      pendingAudioIndexRef.current = null
      if (pending != null) applyAudioTrack(pending)
    }, AUDIO_SELECT_DEBOUNCE_MS)
  }, [clearAudioApplyTimer, applyAudioTrack])

  useEffect(() => () => clearAudioApplyTimer(), [clearAudioApplyTimer])

  useEffect(() => {
    if (controls.activePanel === 'none') return
    const list = panelListRef.current
    if (!list) return
    const selected = list.querySelector('.player-panel-item.quality-focused, .player-panel-item.selected') as HTMLElement | null
    if (!selected) return

    const listRect = list.getBoundingClientRect()
    const itemRect = selected.getBoundingClientRect()
    if (itemRect.top < listRect.top) {
      list.scrollTop += itemRect.top - listRect.top
    } else if (itemRect.bottom > listRect.bottom) {
      list.scrollTop += itemRect.bottom - listRect.bottom
    }
  }, [controls.activePanel, controls.selectedSubtitleIndex, controls.selectedAudioIndex, controls.selectedQuality, qualityHighlight, episodesFocus])

  const handleSurfaceClick = useCallback((event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null
    if (!target) return
    if (target.closest('.player-progress-bar, .player-panel, .player-state-button, .player-episode-button, .player-hints')) {
      return
    }
    if (controls.activePanel !== 'none') {
      if (controls.activePanel === 'audio') flushAudioSelection()
      if (controls.activePanel === 'subtitles') flushSubtitleSelectionRef.current()
      setControls(prev => ({ ...prev, activePanel: 'none' }))
      return
    }
    togglePlay()
  }, [togglePlay, controls.activePanel, flushAudioSelection])

  const selectQuality = useCallback((quality: string) => {
    const video = videoRef.current
    if (!video || !files.length) return
    if (quality === controls.selectedQuality) {
      setControls(prev => ({ ...prev, activePanel: 'none' }))
      return
    }

    let nextSrc = getStreamUrl(files, quality, streamingType, { preferClassicHls: !preferHttp, preferHttp })
    if (!nextSrc) return
    nextSrc = withHlsAudioIndex(nextSrc, controls.selectedAudioIndex)

    setControls(prev => ({ ...prev, selectedQuality: quality, activePanel: 'none' }))
    onQualityChange?.(quality)
    setErrorMessage(null)
    reloadStream(nextSrc, video.currentTime, video.paused)
  }, [files, streamingType, preferHttp, controls.selectedQuality, controls.selectedAudioIndex, reloadStream, onQualityChange])

  const clearSubtitleApplyTimer = useCallback(() => {
    if (subtitleApplyTimerRef.current) {
      window.clearTimeout(subtitleApplyTimerRef.current)
      subtitleApplyTimerRef.current = 0
    }
  }, [])

  const applySubtitleTrack = useCallback(async (index: number) => {
    const video = videoRef.current
    if (!video) return

    abortSubtitleRequest()
    clearVideoTracks(video)

    if (index < 0) {
      setSubtitleLoading(false)
      return
    }

    const sub = selectableSubs[index]
    if (!sub?.url) return

    const requestId = ++subtitleRequestRef.current

    try {
      let src = sub.url
      const isAlreadyLocalBlob = /^blob:|^data:/i.test(sub.url)
      // Route ALL external tracks (both .srt and direct .vtt) through bounded
      // streaming fetch + 10,000-cue WebVTT normalization + LRU Blob cache (#62).
      if (!isAlreadyLocalBlob) {
        const cached = vttCacheRef.current.get(sub.url)
        if (cached) {
          vttCacheRef.current.delete(sub.url)
          vttCacheRef.current.set(sub.url, cached)
          src = cached
        } else {
          setSubtitleLoading(true)
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
          subtitleAbortRef.current = controller
          const converted = await convertSrtUrlToVtt(sub.url, controller?.signal)
          if (subtitleAbortRef.current === controller) {
            subtitleAbortRef.current = null
          }
          if (!mountedRef.current || requestId !== subtitleRequestRef.current || !videoRef.current) {
            if (converted) URL.revokeObjectURL(converted)
            return
          }
          if (!converted) {
            if (import.meta.env.DEV) console.error('Subtitle convert failed:', sub.lang)
            return
          }
          const existing = vttCacheRef.current.get(sub.url)
          if (existing && existing !== converted) {
            URL.revokeObjectURL(existing)
            vttCacheRef.current.delete(sub.url)
          }
          vttCacheRef.current.set(sub.url, converted)
          while (vttCacheRef.current.size > MAX_VTT_CACHE_ENTRIES) {
            const oldestKey = vttCacheRef.current.keys().next().value as string | undefined
            if (oldestKey === undefined) break
            const oldestUrl = vttCacheRef.current.get(oldestKey)
            vttCacheRef.current.delete(oldestKey)
            if (oldestUrl) URL.revokeObjectURL(oldestUrl)
          }
          src = converted
        }
      }

      if (!mountedRef.current || requestId !== subtitleRequestRef.current || !videoRef.current) return

      const track = document.createElement('track')
      track.kind = 'subtitles'
      track.src = src
      track.srclang = sub.lang
      track.label = subtitleLanguageLabel(sub.lang, sub.forced)
      track.default = true
      video.appendChild(track)

      const applyShowing = () => {
        if (track.track) track.track.mode = 'showing'
      }
      track.addEventListener('load', applyShowing)
      applyShowing()
    } finally {
      if (mountedRef.current && requestId === subtitleRequestRef.current) {
        setSubtitleLoading(false)
      }
    }
  }, [selectableSubs, clearVideoTracks, abortSubtitleRequest])

  const flushSubtitleSelection = useCallback(() => {
    clearSubtitleApplyTimer()
    const pending = pendingSubtitleIndexRef.current
    if (pending == null) return
    pendingSubtitleIndexRef.current = null
    void applySubtitleTrack(pending)
  }, [clearSubtitleApplyTimer, applySubtitleTrack])
  flushSubtitleSelectionRef.current = flushSubtitleSelection

  const selectSubtitle = useCallback((index: number, options?: { debounce?: boolean }) => {
    setControls(prev => ({ ...prev, selectedSubtitleIndex: index }))
    showControls()
    pendingSubtitleIndexRef.current = index
    subtitleRequestRef.current += 1
    abortSubtitleRequest()
    setSubtitleLoading(false)

    if (!options?.debounce) {
      clearSubtitleApplyTimer()
      pendingSubtitleIndexRef.current = null
      void applySubtitleTrack(index)
      return
    }

    clearSubtitleApplyTimer()
    subtitleApplyTimerRef.current = window.setTimeout(() => {
      subtitleApplyTimerRef.current = 0
      const pending = pendingSubtitleIndexRef.current
      pendingSubtitleIndexRef.current = null
      if (pending != null) void applySubtitleTrack(pending)
    }, SUBTITLE_SELECT_DEBOUNCE_MS)
  }, [applySubtitleTrack, clearSubtitleApplyTimer, showControls, abortSubtitleRequest])

  useEffect(() => () => clearSubtitleApplyTimer(), [clearSubtitleApplyTimer])

  const openAudioPanel = useCallback(() => {
    if (audios.length === 0) return
    if (controls.activePanel === 'subtitles') flushSubtitleSelection()
    if (controls.activePanel === 'audio') {
      flushAudioSelection()
      setControls(prev => ({ ...prev, activePanel: 'none' }))
    } else {
      setControls(prev => ({ ...prev, visible: true, activePanel: 'audio' }))
    }
    showControls()
  }, [audios.length, showControls, controls.activePanel, flushAudioSelection, flushSubtitleSelection])

  const openSubtitlesPanel = useCallback(() => {
    if (!hasSubtitles) return
    if (controls.activePanel === 'subtitles') {
      flushSubtitleSelection()
      setControls(prev => ({ ...prev, activePanel: 'none' }))
    } else {
      if (controls.activePanel === 'audio') flushAudioSelection()
      setControls(prev => ({ ...prev, visible: true, activePanel: 'subtitles' }))
    }
    showControls()
  }, [hasSubtitles, showControls, controls.activePanel, flushSubtitleSelection, flushAudioSelection])

  const openQualityPanel = useCallback(() => {
    if (availableQualities.length <= 1) return
    if (controls.activePanel === 'audio') flushAudioSelection()
    if (controls.activePanel === 'subtitles') flushSubtitleSelection()
    setQualityHighlight(controls.selectedQuality)
    setControls(prev => ({
      ...prev,
      visible: true,
      activePanel: prev.activePanel === 'quality' ? 'none' : 'quality'
    }))
    showControls()
  }, [availableQualities.length, showControls, controls.activePanel, controls.selectedQuality, flushAudioSelection, flushSubtitleSelection])

  const openEpisodesPanel = useCallback(() => {
    if (!hasEpisodesPanel) return
    if (controls.activePanel === 'audio') flushAudioSelection()
    if (controls.activePanel === 'subtitles') flushSubtitleSelection()
    if (controls.activePanel === 'episodes') {
      setControls(prev => ({ ...prev, activePanel: 'none' }))
    } else {
      setEpisodesFocus(resolveEpisodesFocus(seasonsSummary, season, episode))
      setControls(prev => ({ ...prev, visible: true, activePanel: 'episodes' }))
    }
    showControls()
  }, [
    hasEpisodesPanel,
    showControls,
    controls.activePanel,
    flushAudioSelection,
    flushSubtitleSelection,
    seasonsSummary,
    season,
    episode
  ])

  const playEpisode = useCallback((seasonNumber: number, episodeNumber: number) => {
    if (!onPlayEpisode) return
    const alreadyPlaying = episodeNumber === episode && (season == null || seasonNumber === season)
    if (alreadyPlaying) {
      setControls(prev => ({ ...prev, activePanel: 'none' }))
      return
    }
    const video = videoRef.current
    const wasPlaying = Boolean(video && !video.paused && !video.ended)
    flushTime()
    skipCleanupFlushRef.current = true
    video?.pause()
    const result = onPlayEpisode(seasonNumber, episodeNumber)
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void (result as Promise<void | boolean | EpisodePlayOutcome>).then(
        outcome => {
          if (outcome === false || outcome === 'cancelled' || outcome === 'failed') {
            skipCleanupFlushRef.current = false
            endedNavigationRef.current = false
            if (wasPlaying) playVideo(videoRef.current)
          }
        },
        () => {
          skipCleanupFlushRef.current = false
          endedNavigationRef.current = false
          if (wasPlaying) playVideo(videoRef.current)
        }
      )
    }
  }, [onPlayEpisode, season, episode, flushTime])

  const playSelectedEpisode = useCallback(() => {
    if (!seasonsSummary) return
    const seasonSummary = seasonsSummary[episodesFocus.seasonIndex]
    const episodeSummary = seasonSummary?.episodes[episodesFocus.episodeIndex]
    if (!seasonSummary || !episodeSummary) return
    playEpisode(seasonSummary.number, episodeSummary.number)
  }, [seasonsSummary, episodesFocus, playEpisode])

  const selectEpisodesSeason = useCallback((seasonIndex: number) => {
    if (!seasonsSummary) return
    const nextSeason = seasonsSummary[seasonIndex]
    if (!nextSeason) return
    setEpisodesFocus(prev => ({
      seasonIndex,
      episodeIndex: Math.min(prev.episodeIndex, Math.max(0, nextSeason.episodes.length - 1))
    }))
    showControls()
  }, [seasonsSummary, showControls])

  const selectEpisodesEpisode = useCallback((episodeIndex: number) => {
    setEpisodesFocus(prev => ({ ...prev, episodeIndex }))
    showControls()
  }, [showControls])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const handlePlay = () => {
      skipCleanupFlushRef.current = false
      setIsPlaying(true)
      if (isTizen()) setScreensaver(false)
    }
    const handlePause = () => {
      setIsPlaying(false)
      if (isTizen()) setScreensaver(true)
      if (!skipCleanupFlushRef.current) {
        flushTime(video.currentTime)
      }
    }
    const handleEnded = () => {
      setIsPlaying(false)
      if (isTizen()) setScreensaver(true)
      flushTime(Number.isFinite(video.duration) ? video.duration : video.currentTime)
      if (onPlayNextEpisode && !endedNavigationRef.current) {
        endedNavigationRef.current = true
        skipCleanupFlushRef.current = true
        const result = onPlayNextEpisode()
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          void (result as Promise<void | boolean | EpisodePlayOutcome>).then(
            outcome => {
              if (outcome === false || outcome === 'cancelled' || outcome === 'failed') {
                endedNavigationRef.current = false
                skipCleanupFlushRef.current = false
              }
            },
            () => {
              endedNavigationRef.current = false
              skipCleanupFlushRef.current = false
            }
          )
        }
      }
    }
    const handleTimeUpdate = () => {
      skipCleanupFlushRef.current = false
      const displayedSecond = Math.floor(video.currentTime)
      if (displayedSecond !== displayedTimeSecondRef.current) {
        displayedTimeSecondRef.current = displayedSecond
        setCurrentTime(video.currentTime)
      }
      if (onTimeUpdate && Math.abs(video.currentTime - lastTimeRef.current) >= 10) {
        lastTimeRef.current = video.currentTime
        reportTime(video.currentTime)
      }
    }
    const handleDurationChange = () => setDuration(Number.isFinite(video.duration) ? video.duration : 0)
    const handleProgress = () => {
      if (video.buffered.length > 0) {
        setBuffered(video.buffered.end(video.buffered.length - 1))
      }
    }
    const handleLoadedMetadata = () => {
      if (resumeAfterReloadRef.current != null) return
      if (!startTimeAppliedRef.current && Number.isFinite(startTime) && startTime > 0) {
        startTimeAppliedRef.current = true
        video.currentTime = startTime
        setCurrentTime(startTime)
        lastTimeRef.current = startTime
      }
      if (!userPausedRef.current && !isDocumentHidden()) {
        playVideo(video)
      }
    }

    const handleError = () => {
      // MSE/hls.js owns fatal errors when attached — ignore empty native media errors.
      if (hlsRef.current) return
      const error = video.error
      // Native HLS rejected the live playlist — retry once via MSE (desktop-like path).
      if (
        !__KINOWATCH_TIZEN_BUILD__ &&
        error?.code === 4 &&
        canUseMseHls &&
        !mseFallbackTriedRef.current &&
        !useMseHls
      ) {
        mseFallbackTriedRef.current = true
        setErrorMessage(null)
        setUseMseHls(true)
        return
      }
      const errorCodes: Record<number, string> = {
        1: 'MEDIA_ERR_ABORTED',
        2: 'MEDIA_ERR_NETWORK',
        3: 'MEDIA_ERR_DECODE',
        4: 'MEDIA_ERR_SRC_NOT_SUPPORTED'
      }
      const errorType = errorCodes[error?.code || 0] || 'UNKNOWN'
      const isHls = isHlsPlaylistUrl(url)
      const hint = error?.code === 4 && isHls
        ? ' This live stream format is likely unsupported on this TV (codec/playlist), not a broken app URL.'
        : ''
      const msg = `${errorType} (${error?.code || 0})${hint}`
      setErrorMessage(msg)
    }

    video.addEventListener('play', handlePlay)
    video.addEventListener('error', handleError)
    video.addEventListener('pause', handlePause)
    video.addEventListener('ended', handleEnded)
    video.addEventListener('timeupdate', handleTimeUpdate)
    video.addEventListener('durationchange', handleDurationChange)
    video.addEventListener('progress', handleProgress)
    video.addEventListener('loadedmetadata', handleLoadedMetadata)

    return () => {
      video.removeEventListener('play', handlePlay)
      video.removeEventListener('error', handleError)
      video.removeEventListener('pause', handlePause)
      video.removeEventListener('ended', handleEnded)
      video.removeEventListener('timeupdate', handleTimeUpdate)
      video.removeEventListener('durationchange', handleDurationChange)
      video.removeEventListener('progress', handleProgress)
      video.removeEventListener('loadedmetadata', handleLoadedMetadata)
    }
  }, [startTime, onTimeUpdate, reportTime, onPlayNextEpisode, flushTime, url, canUseMseHls, useMseHls])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.keyCode !== KEY_CODES.DOWN || controls.activePanel !== 'none') {
        showControls()
      }

      const mediaKey = e.key
      if (e.keyCode >= 49 && e.keyCode <= 52) {
        if (e.keyCode === 49) openQualityPanel()
        else if (e.keyCode === 50) openAudioPanel()
        else if (e.keyCode === 51) openSubtitlesPanel()
        else openEpisodesPanel()
        e.preventDefault()
        return
      }
      if (
        mediaKey === 'MediaPlayPause' ||
        mediaKey === 'MediaPlay' ||
        mediaKey === 'MediaPause' ||
        e.keyCode === KEY_CODES.PLAY_PAUSE ||
        e.keyCode === KEY_CODES.TIZEN_PLAY_PAUSE ||
        e.keyCode === KEY_CODES.PLAY ||
        e.keyCode === KEY_CODES.PAUSE
      ) {
        if (mediaKey === 'MediaPlay' || e.keyCode === KEY_CODES.PLAY) {
          userPausedRef.current = false
          playVideo(videoRef.current)
        } else if (mediaKey === 'MediaPause' || e.keyCode === KEY_CODES.PAUSE) {
          userPausedRef.current = true
          videoRef.current?.pause()
        } else {
          togglePlay()
        }
        e.preventDefault()
        return
      }

      if (controls.activePanel !== 'none') {
        if (controls.activePanel === 'quality') {
          const currentIndex = Math.max(0, availableQualities.indexOf((qualityHighlight || controls.selectedQuality) || ''))
          switch (e.keyCode) {
            case KEY_CODES.UP:
              if (currentIndex > 0) {
                setQualityHighlight(availableQualities[currentIndex - 1])
              }
              e.preventDefault()
              break
            case KEY_CODES.DOWN:
              if (currentIndex < availableQualities.length - 1) {
                setQualityHighlight(availableQualities[currentIndex + 1])
              }
              e.preventDefault()
              break
            case KEY_CODES.ENTER:
              if (qualityHighlight) selectQuality(qualityHighlight)
              setControls(prev => ({ ...prev, activePanel: 'none' }))
              e.preventDefault()
              break
            case KEY_CODES.TIZEN_BACK:
            case KEY_CODES.BACK:
            case KEY_CODES.RED:
              setControls(prev => ({ ...prev, activePanel: 'none' }))
              e.preventDefault()
              break
            case KEY_CODES.GREEN:
              openAudioPanel()
              e.preventDefault()
              break
            case KEY_CODES.YELLOW:
              openSubtitlesPanel()
              e.preventDefault()
              break
            case KEY_CODES.BLUE:
              openEpisodesPanel()
              e.preventDefault()
              break
          }
          return
        }

        if (controls.activePanel === 'episodes') {
          const seasonCount = seasonsSummary?.length || 0
          const episodeCount = seasonsSummary?.[episodesFocus.seasonIndex]?.episodes.length || 0
          switch (e.keyCode) {
            case KEY_CODES.UP:
              if (episodesFocus.episodeIndex > 0) {
                selectEpisodesEpisode(episodesFocus.episodeIndex - 1)
              }
              e.preventDefault()
              break
            case KEY_CODES.DOWN:
              if (episodesFocus.episodeIndex < episodeCount - 1) {
                selectEpisodesEpisode(episodesFocus.episodeIndex + 1)
              }
              e.preventDefault()
              break
            case KEY_CODES.LEFT:
              if (episodesFocus.seasonIndex > 0) {
                selectEpisodesSeason(episodesFocus.seasonIndex - 1)
              }
              e.preventDefault()
              break
            case KEY_CODES.RIGHT:
              if (episodesFocus.seasonIndex < seasonCount - 1) {
                selectEpisodesSeason(episodesFocus.seasonIndex + 1)
              }
              e.preventDefault()
              break
            case KEY_CODES.ENTER:
              playSelectedEpisode()
              e.preventDefault()
              break
            case KEY_CODES.TIZEN_BACK:
            case KEY_CODES.BACK:
            case KEY_CODES.BLUE:
              setControls(prev => ({ ...prev, activePanel: 'none' }))
              e.preventDefault()
              break
            case KEY_CODES.RED:
              openQualityPanel()
              e.preventDefault()
              break
            case KEY_CODES.GREEN:
              openAudioPanel()
              e.preventDefault()
              break
            case KEY_CODES.YELLOW:
              openSubtitlesPanel()
              e.preventDefault()
              break
          }
          return
        }

        const items = controls.activePanel === 'audio' ? audios : selectableSubs
        const currentIndex = controls.activePanel === 'audio'
          ? controls.selectedAudioIndex
          : controls.selectedSubtitleIndex

        switch (e.keyCode) {
          case KEY_CODES.UP:
            if (controls.activePanel === 'audio' && currentIndex > 0) {
              selectAudio(currentIndex - 1, { debounce: true })
            } else if (controls.activePanel === 'subtitles' && currentIndex > -1) {
              selectSubtitle(currentIndex - 1, { debounce: true })
            }
            e.preventDefault()
            break
          case KEY_CODES.DOWN:
            if (controls.activePanel === 'audio' && currentIndex < items.length - 1) {
              selectAudio(currentIndex + 1, { debounce: true })
            } else if (controls.activePanel === 'subtitles' && currentIndex < items.length - 1) {
              selectSubtitle(currentIndex + 1, { debounce: true })
            }
            e.preventDefault()
            break
          case KEY_CODES.ENTER:
          case KEY_CODES.TIZEN_BACK:
            case KEY_CODES.BACK:
            if (controls.activePanel === 'audio') flushAudioSelection()
            if (controls.activePanel === 'subtitles') flushSubtitleSelection()
            setControls(prev => ({ ...prev, activePanel: 'none' }))
            e.preventDefault()
            break
          case KEY_CODES.RED:
            if (controls.activePanel === 'audio') flushAudioSelection()
            if (controls.activePanel === 'subtitles') flushSubtitleSelection()
            openQualityPanel()
            e.preventDefault()
            break
          case KEY_CODES.GREEN:
            if (controls.activePanel === 'audio') {
              flushAudioSelection()
              setControls(prev => ({ ...prev, activePanel: 'none' }))
            } else {
              if (controls.activePanel === 'subtitles') flushSubtitleSelection()
              openAudioPanel()
            }
            e.preventDefault()
            break
          case KEY_CODES.YELLOW:
            if (controls.activePanel === 'audio') flushAudioSelection()
            if (controls.activePanel === 'subtitles') {
              flushSubtitleSelection()
              setControls(prev => ({ ...prev, activePanel: 'none' }))
            } else {
              openSubtitlesPanel()
            }
            e.preventDefault()
            break
          case KEY_CODES.BLUE:
            if (controls.activePanel === 'audio') flushAudioSelection()
            if (controls.activePanel === 'subtitles') flushSubtitleSelection()
            openEpisodesPanel()
            e.preventDefault()
            break
        }
        return
      }

      if (primaryControlsActive) {
        const availableControls: PrimaryControl[] = [
          ...(onPlayPreviousEpisode ? ['previous' as const] : []),
          'play',
          ...(onPlayNextEpisode ? ['next' as const] : [])
        ]
        const currentIndex = Math.max(0, availableControls.indexOf(primaryControlFocus))

        if (e.keyCode === KEY_CODES.LEFT) {
          setPrimaryControlFocus(availableControls[Math.max(0, currentIndex - 1)])
          e.preventDefault()
          return
        }
        if (e.keyCode === KEY_CODES.RIGHT) {
          setPrimaryControlFocus(availableControls[Math.min(availableControls.length - 1, currentIndex + 1)])
          e.preventDefault()
          return
        }
        if (e.keyCode === KEY_CODES.ENTER) {
          if (primaryControlFocus === 'previous') playAdjacentEpisode(onPlayPreviousEpisode)
          else if (primaryControlFocus === 'next') playAdjacentEpisode(onPlayNextEpisode)
          else togglePlay()
          e.preventDefault()
          return
        }
        if (e.keyCode === KEY_CODES.UP) {
          setPrimaryControlsActive(false)
          e.preventDefault()
          return
        }
        if (e.keyCode === KEY_CODES.DOWN) {
          if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
          setPrimaryControlsActive(false)
          setControls(prev => ({ ...prev, visible: false, activePanel: 'none' }))
          e.preventDefault()
          return
        }
      }

      switch (e.keyCode) {
        case KEY_CODES.ENTER:
        case 32:
          togglePlay()
          e.preventDefault()
          break
        case KEY_CODES.LEFT:
        case KEY_CODES.REWIND:
          seek(-10)
          e.preventDefault()
          break
        case KEY_CODES.RIGHT:
        case KEY_CODES.FAST_FORWARD:
          seek(10)
          e.preventDefault()
          break
        case KEY_CODES.UP:
          showControls()
          e.preventDefault()
          break
        case KEY_CODES.DOWN:
          if (controls.visible && (onPlayPreviousEpisode || onPlayNextEpisode)) {
            setPrimaryControlsActive(true)
            setPrimaryControlFocus('play')
            showControls()
          } else {
            if (controlsTimeoutRef.current) {
              clearTimeout(controlsTimeoutRef.current)
            }
            setControls(prev => ({ ...prev, visible: false, activePanel: 'none' }))
          }
          e.preventDefault()
          break
        case KEY_CODES.TIZEN_BACK:
        case KEY_CODES.BACK:
          flushTime()
          skipCleanupFlushRef.current = true
          onBack()
          e.preventDefault()
          break
        case KEY_CODES.RED:
          openQualityPanel()
          e.preventDefault()
          break
        case KEY_CODES.GREEN:
          openAudioPanel()
          e.preventDefault()
          break
        case KEY_CODES.YELLOW:
          openSubtitlesPanel()
          e.preventDefault()
          break
        case KEY_CODES.BLUE:
          if (hasEpisodesPanel) {
            openEpisodesPanel()
            e.preventDefault()
          }
          break
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [
    controls,
    audios,
    selectableSubs,
    availableQualities,
    preferHttp,
    qualityHighlight,
    togglePlay,
    seek,
    selectAudio,
    flushAudioSelection,
    flushSubtitleSelection,
    selectSubtitle,
    selectQuality,
    showControls,
    onBack,
    flushTime,
    openAudioPanel,
    openSubtitlesPanel,
    openQualityPanel,
    openEpisodesPanel,
    playSelectedEpisode,
    selectEpisodesSeason,
    selectEpisodesEpisode,
    seasonsSummary,
    episodesFocus,
    hasEpisodesPanel,
    primaryControlsActive,
    primaryControlFocus,
    onPlayPreviousEpisode,
    onPlayNextEpisode,
    playAdjacentEpisode
  ])

  useEffect(() => {
    showControls()
    return () => {
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current)
      }
    }
  }, [showControls])

  useEffect(() => {
    return () => {
      reloadListenerCleanupRef.current?.()
      reloadListenerCleanupRef.current = null
      if (isTizen()) setScreensaver(true)
      if (!skipCleanupFlushRef.current) {
        flushTime()
      }
    }
  }, [flushTime])

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0
  const bufferedProgress = duration > 0 ? (buffered / duration) * 100 : 0

  return (
    <div class="player-screen" onMouseMove={showControls} onClick={handleSurfaceClick}>
      <video
        ref={videoRef}
        class="player-video"
        src={useMseHls ? undefined : url}
        poster={poster}
        preload="metadata"
      />

      {errorMessage && (
        <div class="player-error">
          <div class="player-error-title">Playback Error</div>
          <div class="player-error-message">{errorMessage}</div>
        </div>
      )}

      {!__KINOWATCH_TIZEN_BUILD__ && !errorMessage && liveDiagLines && (
        <div class="player-diag" role="status">
          <div class="player-diag-title">Live stream diagnostics</div>
          <ul class="player-diag-list">
            {liveDiagLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {controls.visible && (
        <div class="player-overlay">
          <div class="player-top">
            <h1 class="player-title">{title}</h1>
          </div>

          <div class="player-bottom">
            <div class="player-progress-container">
              <div
                ref={progressBarRef}
                class="player-progress-bar"
                role="slider"
                aria-valuemin={0}
                aria-valuemax={Math.floor(duration) || 0}
                aria-valuenow={Math.floor(currentTime)}
                onPointerDown={handleProgressPointerDown}
                onClick={handleProgressClick}
                onMouseMove={handleProgressMouseMove}
                onMouseLeave={handleProgressMouseLeave}
              >
                <div class="player-progress-buffered" style={{ width: `${bufferedProgress}%` }} />
                <div class="player-progress-current" style={{ width: `${progress}%` }} />
                <div class="player-progress-thumb" style={{ left: `${progress}%` }} />
                {hoverPreview && (
                  <div
                    class="player-progress-preview"
                    style={{ left: `${hoverPreview.percent}%` }}
                  >
                    {formatTime(hoverPreview.time)}
                  </div>
                )}
              </div>
              <div class="player-time">
                <span>{formatTime(currentTime)}</span>
                <span>{isLiveStream ? 'LIVE' : formatTime(duration)}</span>
              </div>
            </div>

            <div class="player-controls-row">
              <div class="player-episode-controls">
                {previousEpisode && onPlayPreviousEpisode && (
                  <button
                    type="button"
                    class={`player-episode-button ${primaryControlsActive && primaryControlFocus === 'previous' ? 'focused' : ''}`}
                    aria-label={`${t.previousEpisode} S${previousEpisode.season}E${previousEpisode.episode}`}
                    onMouseEnter={() => {
                      setPrimaryControlsActive(true)
                      setPrimaryControlFocus('previous')
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      playAdjacentEpisode(onPlayPreviousEpisode)
                    }}
                  >
                    <span class="player-episode-skip-icon player-episode-skip-icon-previous" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  class={`player-state-button ${primaryControlsActive && primaryControlFocus === 'play' ? 'focused' : ''}`}
                  onMouseEnter={() => {
                    setPrimaryControlsActive(true)
                    setPrimaryControlFocus('play')
                  }}
                  onClick={(event) => {
                    event.stopPropagation()
                    togglePlay()
                  }}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? <span class="icon-pause" /> : <span class="icon-play" />}
                </button>
                {nextEpisode && onPlayNextEpisode && (
                  <button
                    type="button"
                    class={`player-episode-button ${primaryControlsActive && primaryControlFocus === 'next' ? 'focused' : ''}`}
                    aria-label={`${t.nextEpisode} S${nextEpisode.season}E${nextEpisode.episode}`}
                    onMouseEnter={() => {
                      setPrimaryControlsActive(true)
                      setPrimaryControlFocus('next')
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      playAdjacentEpisode(onPlayNextEpisode)
                    }}
                  >
                    <span class="player-episode-skip-icon player-episode-skip-icon-next" aria-hidden="true" />
                  </button>
                )}
              </div>
              <div class="player-hints">
                {availableQualities.length > 1 && (
                  <button
                    type="button"
                    class="player-hint player-hint-quality"
                    onClick={(event) => {
                      event.stopPropagation()
                      openQualityPanel()
                    }}
                  >
                    <RemoteKeyDots count={1} />
                    <IconQuality />
                    <span class="player-hint-label">{controls.selectedQuality || t.quality}</span>
                  </button>
                )}
                {audios.length > 0 && (
                  <button
                    type="button"
                    class="player-hint player-hint-audio"
                    onClick={(event) => {
                      event.stopPropagation()
                      openAudioPanel()
                    }}
                  >
                    <RemoteKeyDots count={2} />
                    <IconAudio />
                    <span class="player-hint-label">{t.audio}</span>
                  </button>
                )}
                {hasSubtitles && (
                  <button
                    type="button"
                    class="player-hint player-hint-subtitles"
                    onClick={(event) => {
                      event.stopPropagation()
                      openSubtitlesPanel()
                    }}
                  >
                    <RemoteKeyDots count={3} />
                    <IconSubtitles />
                    <span class="player-hint-label">{t.subtitles}</span>
                  </button>
                )}
                {hasEpisodesPanel && (
                  <button
                    type="button"
                    class="player-hint player-hint-episodes"
                    onClick={(event) => {
                      event.stopPropagation()
                      openEpisodesPanel()
                    }}
                  >
                    <RemoteKeyDots count={4} />
                    <IconEpisodes />
                    <span class="player-hint-label">{versionsPanel ? t.videoVersions : t.episodes}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {controls.activePanel === 'audio' && (
            <div class="player-panel" onClick={(event) => event.stopPropagation()}>
              <h2 class="player-panel-title">{t.audio}</h2>
              <div class="player-panel-list" ref={panelListRef}>
                {audios.map((audio, idx) => (
                  <button
                    type="button"
                    key={audio.id}
                    class={`player-panel-item ${idx === controls.selectedAudioIndex ? 'selected' : ''}`}
                    onMouseEnter={() => showControls()}
                    onClick={(event) => {
                      event.stopPropagation()
                      selectAudio(idx)
                    }}
                  >
                    {getAudioTrackName(audio)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {controls.activePanel === 'subtitles' && (
            <div class="player-panel" onClick={(event) => event.stopPropagation()}>
              <h2 class="player-panel-title">{t.subtitles}</h2>
              <div class="player-panel-list" ref={panelListRef}>
                <button
                  type="button"
                  class={`player-panel-item ${controls.selectedSubtitleIndex === -1 ? 'selected' : ''}`}
                  onMouseEnter={() => showControls()}
                  onClick={(event) => {
                    event.stopPropagation()
                    selectSubtitle(-1)
                  }}
                >
                  {t.subtitlesOff}
                </button>
                {selectableSubs.map((sub, idx) => (
                  <button
                    type="button"
                    key={`${sub.lang}-${sub.url}-${idx}`}
                    class={`player-panel-item ${idx === controls.selectedSubtitleIndex ? 'selected' : ''}`}
                    onMouseEnter={() => showControls()}
                    onClick={(event) => {
                      event.stopPropagation()
                      selectSubtitle(idx)
                    }}
                  >
                    {subtitleLanguageLabel(sub.lang, sub.forced)}
                    {subtitleLoading && idx === controls.selectedSubtitleIndex ? ` (${t.loading})` : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          {controls.activePanel === 'quality' && (
            <div class="player-panel" onClick={(event) => event.stopPropagation()}>
              <h2 class="player-panel-title">{t.quality}</h2>
              <div class="player-panel-list" ref={panelListRef}>
                {availableQualities.map((q) => (
                  <button
                    type="button"
                    key={q}
                    class={`player-panel-item ${q === controls.selectedQuality ? 'selected' : ''} ${q === qualityHighlight ? 'quality-focused' : ''}`}
                    onMouseEnter={() => {
                      setQualityHighlight(q)
                      showControls()
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      selectQuality(q)
                    }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          {controls.activePanel === 'episodes' && seasonsSummary && (
            <div class="player-panel player-panel-episodes" onClick={(event) => event.stopPropagation()}>
              <h2 class="player-panel-title">{versionsPanel ? t.videoVersions : t.episodes}</h2>
              {seasonsSummary.length > 1 && (
                <div class="player-episodes-seasons">
                  {seasonsSummary.map((seasonSummary, idx) => (
                    <button
                      type="button"
                      key={seasonSummary.number}
                      class={`player-episodes-season-chip ${idx === episodesFocus.seasonIndex ? 'selected' : ''}`}
                      onMouseEnter={() => showControls()}
                      onClick={(event) => {
                        event.stopPropagation()
                        selectEpisodesSeason(idx)
                      }}
                    >
                      {t.season} {seasonSummary.number}
                    </button>
                  ))}
                </div>
              )}
              <div class="player-panel-list" ref={panelListRef}>
                {(seasonsSummary[episodesFocus.seasonIndex]?.episodes || []).map((episodeSummary, idx) => {
                  const isCurrent = (
                    episodeSummary.number === episode
                    && (season == null || seasonsSummary[episodesFocus.seasonIndex]?.number === season)
                  )
                  const isSelected = idx === episodesFocus.episodeIndex
                  const watchedTime = episodeSummary.watching?.time
                  const progressPercent = (
                    episodeSummary.duration
                    && watchedTime
                    && episodeSummary.duration > 0
                  )
                    ? Math.min(100, (watchedTime / episodeSummary.duration) * 100)
                    : 0
                  const showProgress = Boolean(
                    episodeSummary.duration
                    && watchedTime
                    && watchedTime > 0
                    && episodeSummary.watched !== 1
                    && episodeSummary.watching?.status !== 1
                  )

                  return (
                    <button
                      type="button"
                      key={episodeSummary.number}
                      class={`player-panel-item player-episode-item ${isSelected ? 'selected' : ''} ${isCurrent ? 'current' : ''}`}
                      onMouseEnter={() => {
                        selectEpisodesEpisode(idx)
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        setEpisodesFocus(prev => ({ ...prev, episodeIndex: idx }))
                        playEpisode(
                          seasonsSummary[episodesFocus.seasonIndex].number,
                          episodeSummary.number
                        )
                      }}
                    >
                      <span class="player-episode-item-main">
                        <span class="player-episode-item-title">
                          {(episodeSummary.watched === 1 || episodeSummary.watching?.status === 1) ? '✓ ' : ''}
                          {versionsPanel
                            ? (episodeSummary.title || `${t.videoVersion} ${episodeSummary.number}`)
                            : `${episodeSummary.number}. ${episodeSummary.title || `${t.episode} ${episodeSummary.number}`}`}
                        </span>
                        {episodeSummary.duration != null && episodeSummary.duration > 0 && (
                          <span class="player-episode-item-duration">
                            {showProgress && watchedTime != null
                              ? `${formatTime(watchedTime)} / ${formatTime(episodeSummary.duration)}`
                              : formatTime(episodeSummary.duration)}
                          </span>
                        )}
                      </span>
                      {showProgress && (
                        <span class="player-episode-progress" aria-hidden="true">
                          <span
                            class="player-episode-progress-fill"
                            style={{ width: `${progressPercent}%` }}
                          />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
