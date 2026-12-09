import { useState, useEffect, useRef, useCallback } from 'preact/hooks'
import { refreshTVChannelUrl, type TVChannel } from '../api/kinopub'
import { setScreensaver } from '../platform/tizen'
import { extractAvplayErrorCode, SamsungAVPlayer } from '../tizen/avplay'
import { liveStreamCandidates } from '../tizen/streamCandidates'
import { playerDiagnostic } from '../tizen/diagnostics'
import {
  canUseLiveMseHls,
  createTizenLiveHls,
  Hls,
  isBrokenLevelHttpStatus,
  recoverLiveEdge,
  seekIntoBuffered,
  selectFallbackHlsLevel,
  type HlsLevelLike
} from '../player/mseHls'
import { KEY_CODES } from '../hooks'
import { useI18n } from '../i18n'
import '../styles/player.css'
import '../styles/samsung-player.css'

export type LiveEngine = 'mse' | 'avplay'

export interface SamsungLivePlayerProps {
  url: string
  title: string
  channelId?: number
  currentTitle?: string
  channels?: TVChannel[]
  channelIndex?: number
  onSelectChannel?: (channel: TVChannel, index: number) => void
  onBack: () => void
}

interface ActiveChannel {
  id?: number
  title: string
  url: string
  currentTitle?: string
}

const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 10000]
const MAX_RECONNECT_ATTEMPTS = RECONNECT_DELAYS_MS.length
const STALL_WATCHDOG_MS = 12000
const WATCHDOG_TICK_MS = 2000
const HEALTHY_RESET_MS = 10000
const PAUSE_STALE_MS = 10000
const ZAP_DEBOUNCE_MS = 300
const OVERLAY_AUTO_HIDE_MS = 4500

const AVPLAY_FORMAT_ERROR_CODES = new Set([
  'PLAYER_ERROR_NOT_SUPPORTED_FORMAT',
  'PLAYER_ERROR_NOT_SUPPORTED_FILE',
  'PLAYER_ERROR_INVALID_OPERATION'
])

function isAvplayFormatError(message: string): boolean {
  return AVPLAY_FORMAT_ERROR_CODES.has(extractAvplayErrorCode(message))
}

function isAvplayInvalidUriError(message: string): boolean {
  return extractAvplayErrorCode(message) === 'PLAYER_ERROR_INVALID_URI'
}

const MSE_FORMAT_DETAILS = new Set([
  'manifestIncompatibleCodecsError',
  'bufferAddCodecError',
  'fragParsingError'
])

const HTTP_REFRESH_CODES = new Set([401, 403, 410])

const channelEngineCache = new Map<number, LiveEngine>()

export function clearLiveEngineCache(): void {
  channelEngineCache.clear()
}

export function getCachedLiveEngine(channelId: number): LiveEngine | undefined {
  return channelEngineCache.get(channelId)
}

function formatClockTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function pickDefaultEngine(url: string, channelId?: number): LiveEngine {
  if (channelId !== undefined) {
    const cached = channelEngineCache.get(channelId)
    if (cached) {
      if (cached === 'mse' && !canUseLiveMseHls(url, true)) return 'avplay'
      if (cached === 'avplay' && !window.webapis?.avplay && canUseLiveMseHls(url, true)) return 'mse'
      return cached
    }
  }
  return canUseLiveMseHls(url, true) ? 'mse' : 'avplay'
}

export function SamsungLivePlayerScreen(props: SamsungLivePlayerProps) {
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t

  const latestProps = useRef(props)
  latestProps.current = props

  const channels = props.channels || []
  const initialIndex = props.channelIndex !== undefined
    ? props.channelIndex
    : (props.channelId !== undefined ? Math.max(0, channels.findIndex(ch => ch.id === props.channelId)) : 0)

  const [activeChannel, setActiveChannel] = useState<ActiveChannel>(() => ({
    id: props.channelId,
    title: props.title,
    url: props.url,
    currentTitle: props.currentTitle
  }))
  const activeChannelRef = useRef<ActiveChannel>(activeChannel)
  activeChannelRef.current = activeChannel

  const [activeIndex, setActiveIndex] = useState(initialIndex)
  const activeIndexRef = useRef(activeIndex)
  activeIndexRef.current = activeIndex

  const [engine, setEngine] = useState<LiveEngine>(() => pickDefaultEngine(props.url, props.channelId))
  const engineRef = useRef<LiveEngine>(engine)
  engineRef.current = engine

  const [isPlaying, setIsPlaying] = useState(false)
  const [buffering, setBuffering] = useState(true)
  const [bufferPercent, setBufferPercent] = useState(0)
  const [visible, setVisible] = useState(true)
  const [toolbar, setToolbar] = useState(false)
  const [buttonIndex, setButtonIndex] = useState(0)
  const [channelsOpen, setChannelsOpen] = useState(false)
  const [channelPanelIndex, setChannelPanelIndex] = useState(initialIndex)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [clockNow, setClockNow] = useState(() => Date.now())

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  const hlsCleanupRef = useRef<(() => void) | null>(null)
  const avplayRef = useRef<SamsungAVPlayer | null>(null)

  const sessionSeqRef = useRef(0)
  const reconnectTimerRef = useRef(0)
  const zapTimerRef = useRef(0)
  const healthyTimerRef = useRef(0)
  const noticeTimerRef = useRef(0)
  const refreshAbortRef = useRef<AbortController | null>(null)

  const reconnectAttemptsRef = useRef(0)
  const fallbackTriedRef = useRef(false)
  const reconnectingRef = useRef(false)
  const bannedLevelsRef = useRef<Set<number>>(new Set())
  const forbiddenLevelsRef = useRef<Set<number>>(new Set())
  const pausedRef = useRef(false)
  const pausedAtRef = useRef<number | null>(null)
  const playingRef = useRef(false)
  const bufferingRef = useRef(true)
  const bufferingSinceRef = useRef(Date.now())
  const lastProgressAtRef = useRef(Date.now())
  const lastMediaTimeRef = useRef(-1)
  const errorRef = useRef<string | null>(null)
  errorRef.current = error
  const wasHiddenRef = useRef(false)
  const mountedRef = useRef(true)

  const clearTimers = useCallback(() => {
    window.clearTimeout(reconnectTimerRef.current)
    reconnectTimerRef.current = 0
    window.clearTimeout(healthyTimerRef.current)
    healthyTimerRef.current = 0
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = 0
  }, [])

  const teardownMse = useCallback(() => {
    if (hlsCleanupRef.current) {
      hlsCleanupRef.current()
      hlsCleanupRef.current = null
    }
    if (hlsRef.current) {
      try { hlsRef.current.destroy() } catch { /* ignore */ }
      hlsRef.current = null
    }
    const video = videoRef.current
    if (video) {
      try { video.pause() } catch { /* ignore */ }
      video.removeAttribute('src')
      try { video.load() } catch { /* ignore */ }
    }
  }, [])

  const teardownAvplay = useCallback(() => {
    if (avplayRef.current) {
      try { avplayRef.current.close() } catch { /* ignore */ }
      avplayRef.current = null
    }
    document.body.classList.remove('avplay-active')
    document.documentElement.classList.remove('avplay-active')
  }, [])

  const teardownAll = useCallback(() => {
    clearTimers()
    refreshAbortRef.current?.abort()
    refreshAbortRef.current = null
    teardownMse()
    teardownAvplay()
    playingRef.current = false
    setIsPlaying(false)
    setScreensaver(true)
  }, [clearTimers, teardownMse, teardownAvplay])

  const markHealthyPlayback = useCallback((seq: number, activeEng: LiveEngine, channelId?: number) => {
    if (seq !== sessionSeqRef.current || !mountedRef.current) return
    if (healthyTimerRef.current) return
    healthyTimerRef.current = window.setTimeout(() => {
      healthyTimerRef.current = 0
      if (seq !== sessionSeqRef.current || !mountedRef.current || pausedRef.current || bufferingRef.current) return
      reconnectAttemptsRef.current = 0
      fallbackTriedRef.current = false
      if (channelId !== undefined) {
        channelEngineCache.set(channelId, activeEng)
      }
    }, HEALTHY_RESET_MS)
  }, [])

  const startStreamRef = useRef<(channel: ActiveChannel, targetEngine: LiveEngine, options?: { forceRefresh?: boolean; resetAttempts?: boolean }) => Promise<void>>(async () => {})

  const handleEngineFailure = useCallback((
    seq: number,
    message: string,
    opts?: { forceRefresh?: boolean; formatError?: boolean; reasonNotice?: string }
  ) => {
    if (seq !== sessionSeqRef.current || !mountedRef.current || document.hidden) return
    if (reconnectingRef.current) return

    clearTimers()
    teardownMse()
    teardownAvplay()
    playingRef.current = false
    bufferingRef.current = false
    setIsPlaying(false)
    setBuffering(false)
    setScreensaver(true)

    const currentChan = activeChannelRef.current
    const currentEng = engineRef.current
    const altEngine: LiveEngine = currentEng === 'mse' ? 'avplay' : 'mse'
    const canFallbackToAlt = !fallbackTriedRef.current && (
      altEngine === 'mse'
        ? canUseLiveMseHls(currentChan.url, true)
        : Boolean(window.webapis?.avplay)
    )

    if (canFallbackToAlt && (opts?.formatError || reconnectAttemptsRef.current >= 2)) {
      fallbackTriedRef.current = true
      reconnectAttemptsRef.current = 0
      const label = altEngine === 'mse' ? 'MSE' : 'AVPlay'
      setError(null)
      setNotice(tRef.current.liveSwitchingEngine.replace('{engine}', label))
      setVisible(true)
      playerDiagnostic('live-engine-fallback', { from: currentEng, to: altEngine })
      void startStreamRef.current(currentChan, altEngine, {
        forceRefresh: Boolean(opts?.forceRefresh),
        resetAttempts: false
      })
      return
    }

    if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
      const attemptIndex = reconnectAttemptsRef.current
      reconnectAttemptsRef.current += 1
      reconnectingRef.current = true
      const delayMs = RECONNECT_DELAYS_MS[attemptIndex]
      const shouldRefreshUrl = Boolean(opts?.forceRefresh)
        || isAvplayInvalidUriError(message)
        || reconnectAttemptsRef.current >= 2

      setError(null)
      setNotice(
        opts?.reasonNotice || tRef.current.playerReconnecting
          .replace('{attempt}', String(reconnectAttemptsRef.current))
          .replace('{total}', String(MAX_RECONNECT_ATTEMPTS))
      )
      setVisible(true)
      playerDiagnostic('live-reconnect', { attempt: reconnectAttemptsRef.current, engine: currentEng, refresh: shouldRefreshUrl })

      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = 0
        reconnectingRef.current = false
        if (seq !== sessionSeqRef.current || !mountedRef.current || document.hidden) return
        void startStreamRef.current(activeChannelRef.current, engineRef.current, {
          forceRefresh: shouldRefreshUrl,
          resetAttempts: false
        })
      }, delayMs)
      return
    }

    setNotice(null)
    setError(message)
    setVisible(true)
  }, [clearTimers, teardownMse, teardownAvplay])

  const startStream = useCallback(async (
    channel: ActiveChannel,
    targetEngine: LiveEngine,
    options?: { forceRefresh?: boolean; resetAttempts?: boolean }
  ) => {
    const seq = ++sessionSeqRef.current
    reconnectingRef.current = false
    if (options?.resetAttempts) {
      reconnectAttemptsRef.current = 0
      fallbackTriedRef.current = false
      bannedLevelsRef.current.clear()
      forbiddenLevelsRef.current.clear()
    } else if (options?.forceRefresh) {
      bannedLevelsRef.current.clear()
      forbiddenLevelsRef.current.clear()
    }

    // Strict HW-decoder serialization: always fully tear down any active engine first.
    teardownAll()

    pausedRef.current = false
    pausedAtRef.current = null
    bufferingRef.current = true
    bufferingSinceRef.current = Date.now()
    lastProgressAtRef.current = Date.now()
    lastMediaTimeRef.current = -1
    setError(null)
    setBuffering(true)
    setBufferPercent(0)
    engineRef.current = targetEngine
    setEngine(targetEngine)

    let streamUrl = channel.url
    if (options?.forceRefresh && channel.id !== undefined) {
      const abort = new AbortController()
      refreshAbortRef.current = abort
      const refreshTimer = window.setTimeout(() => abort.abort(), 12000)
      try {
        const freshUrl = await refreshTVChannelUrl(channel.id, abort.signal)
        if (seq !== sessionSeqRef.current || !mountedRef.current) return
        if (freshUrl) {
          streamUrl = freshUrl
          const updated = { ...channel, url: freshUrl }
          activeChannelRef.current = updated
          setActiveChannel(updated)
        }
      } catch {
        // Keep current stream URL if refresh fails transiently.
      } finally {
        window.clearTimeout(refreshTimer)
        if (refreshAbortRef.current === abort) {
          refreshAbortRef.current = null
        }
      }
    }

    if (seq !== sessionSeqRef.current || !mountedRef.current) return

    const candidates = liveStreamCandidates(streamUrl)
    const resolvedUrl = candidates[0]
    if (!resolvedUrl) {
      bufferingRef.current = false
      setBuffering(false)
      setError(tRef.current.liveChannelUnavailable)
      setVisible(true)
      return
    }

    if (targetEngine === 'mse') {
      const video = videoRef.current
      if (!video || !canUseLiveMseHls(resolvedUrl, true)) {
        if (window.webapis?.avplay) {
          fallbackTriedRef.current = true
          void startStreamRef.current(activeChannelRef.current, 'avplay', { resetAttempts: false })
        } else {
          bufferingRef.current = false
          setBuffering(false)
          setError(tRef.current.liveChannelUnavailable)
          setVisible(true)
        }
        return
      }

      const hls = createTizenLiveHls()
      hlsRef.current = hls
      let startupSeekDone = false

      const onParsed = () => {
        if (seq !== sessionSeqRef.current) return
        if (!startupSeekDone) {
          startupSeekDone = seekIntoBuffered(video) || startupSeekDone
        }
        video.play().catch(() => {})
      }

      const onFragBuffered = () => {
        if (seq !== sessionSeqRef.current) return
        if (!startupSeekDone) {
          startupSeekDone = seekIntoBuffered(video) || startupSeekDone
        }
        if (video.paused && !pausedRef.current) {
          video.play().catch(() => {})
        }
        lastProgressAtRef.current = Date.now()
      }

      const onPlaying = () => {
        if (seq !== sessionSeqRef.current) return
        playingRef.current = true
        bufferingRef.current = false
        lastProgressAtRef.current = Date.now()
        setIsPlaying(true)
        setBuffering(false)
        setNotice(null)
        setError(null)
        setScreensaver(false)
        markHealthyPlayback(seq, 'mse', channel.id)
      }

      const onWaiting = () => {
        if (seq !== sessionSeqRef.current || pausedRef.current) return
        bufferingRef.current = true
        bufferingSinceRef.current = Date.now()
        setBuffering(true)
        if (recoverLiveEdge(video)) {
          hls.startLoad()
        }
        video.play().catch(() => {})
      }

      const onTimeUpdate = () => {
        if (seq !== sessionSeqRef.current) return
        const ct = video.currentTime
        if (Number.isFinite(ct) && ct > lastMediaTimeRef.current + 0.05) {
          lastMediaTimeRef.current = ct
          lastProgressAtRef.current = Date.now()
          if (bufferingRef.current) {
            bufferingRef.current = false
            setBuffering(false)
          }
          if (!playingRef.current && !pausedRef.current) {
            playingRef.current = true
            setIsPlaying(true)
            setScreensaver(false)
            setNotice(null)
            markHealthyPlayback(seq, 'mse', channel.id)
          }
        }
      }

      const onEnded = () => {
        if (seq !== sessionSeqRef.current) return
        handleEngineFailure(seq, 'LiveStreamEnded', {
          forceRefresh: true,
          reasonNotice: tRef.current.liveStreamEnded
        })
      }

      const onVideoError = () => {
        if (seq !== sessionSeqRef.current || hlsRef.current) return
        const code = video.error?.code || 0
        handleEngineFailure(seq, `MEDIA_ERR (${code})`, { formatError: code === 3 || code === 4 })
      }

      const onHlsError = (
        _event: string,
        data: {
          fatal?: boolean
          type?: string
          details?: string
          level?: number
          frag?: { level?: number }
          context?: { level?: number | null }
          response?: { code?: number }
        }
      ) => {
        if (seq !== sessionSeqRef.current) return
        const httpCode = data.response?.code
        const isLevelOrFragError = data.details === 'levelLoadError' || data.details === 'fragLoadError'
        if (isLevelOrFragError && isBrokenLevelHttpStatus(httpCode)) {
          const levels = (hls.levels || []) as HlsLevelLike[]
          if (levels.length > 1) {
            const rawLevel = typeof data.level === 'number' && data.level >= 0
              ? data.level
              : typeof data.frag?.level === 'number' && data.frag.level >= 0
                ? data.frag.level
                : typeof data.context?.level === 'number' && data.context.level >= 0
                  ? data.context.level
                  : (typeof hls.loadLevel === 'number' && hls.loadLevel >= 0 ? hls.loadLevel : hls.currentLevel)
            const failingLevel = rawLevel >= 0 && rawLevel < levels.length ? rawLevel : 0
            if (httpCode === 403) {
              forbiddenLevelsRef.current.add(failingLevel)
              if (forbiddenLevelsRef.current.size >= 2) {
                handleEngineFailure(seq, 'HLS: 403 TokenExpired', { forceRefresh: true })
                return
              }
            }
            bannedLevelsRef.current.add(failingLevel)
            const fallbackLevel = selectFallbackHlsLevel(levels, failingLevel, bannedLevelsRef.current)
            if (fallbackLevel >= 0) {
              hls.nextLevel = fallbackLevel
              hls.loadLevel = fallbackLevel
              hls.currentLevel = fallbackLevel
              hls.startLoad()
              lastProgressAtRef.current = Date.now()
              bufferingSinceRef.current = Date.now()
              playerDiagnostic('live-level-fallback', {
                from: failingLevel,
                to: fallbackLevel,
                status: httpCode || 0
              })
              window.clearTimeout(noticeTimerRef.current)
              setNotice(tRef.current.liveBrokenLevelFallback)
              setVisible(true)
              noticeTimerRef.current = window.setTimeout(() => {
                noticeTimerRef.current = 0
                if (seq === sessionSeqRef.current && mountedRef.current) {
                  setNotice(prev => (prev === tRef.current.liveBrokenLevelFallback ? null : prev))
                }
              }, OVERLAY_AUTO_HIDE_MS)
              return
            }
          }
        }
        if (!data.fatal) {
          if (data.details === 'bufferStalledError' || data.details === 'bufferNudgeOnStall') {
            recoverLiveEdge(video)
            if (!pausedRef.current) video.play().catch(() => {})
          }
          return
        }
        const forceRefresh = httpCode !== undefined && HTTP_REFRESH_CODES.has(httpCode)
        const isFormatError = Boolean(data.details && MSE_FORMAT_DETAILS.has(data.details))
          || (data.type !== Hls.ErrorTypes.NETWORK_ERROR && data.type !== Hls.ErrorTypes.MEDIA_ERROR)
        handleEngineFailure(seq, `HLS: ${data.details || data.type || 'FatalError'}`, {
          forceRefresh,
          formatError: isFormatError
        })
      }

      hls.on(Hls.Events.MANIFEST_PARSED, onParsed)
      hls.on(Hls.Events.FRAG_BUFFERED, onFragBuffered)
      hls.on(Hls.Events.ERROR, onHlsError)
      video.addEventListener('playing', onPlaying)
      video.addEventListener('waiting', onWaiting)
      video.addEventListener('timeupdate', onTimeUpdate)
      video.addEventListener('ended', onEnded)
      video.addEventListener('error', onVideoError)

      hlsCleanupRef.current = () => {
        hls.off(Hls.Events.MANIFEST_PARSED, onParsed)
        hls.off(Hls.Events.FRAG_BUFFERED, onFragBuffered)
        hls.off(Hls.Events.ERROR, onHlsError)
        video.removeEventListener('playing', onPlaying)
        video.removeEventListener('waiting', onWaiting)
        video.removeEventListener('timeupdate', onTimeUpdate)
        video.removeEventListener('ended', onEnded)
        video.removeEventListener('error', onVideoError)
      }

      hls.attachMedia(video)
      hls.loadSource(resolvedUrl)
      return
    }

    // AVPlay Live Mode
    const api = window.webapis?.avplay
    if (!api) {
      if (canUseLiveMseHls(resolvedUrl, true)) {
        fallbackTriedRef.current = true
        void startStreamRef.current(activeChannelRef.current, 'mse', { resetAttempts: false })
        return
      }
      bufferingRef.current = false
      setBuffering(false)
      setError(tRef.current.playerAvplayUnavailable)
      setVisible(true)
      return
    }

    document.body.classList.add('avplay-active')
    document.documentElement.classList.add('avplay-active')

    let lastHttpErrorCode = 0
    const avplay = new SamsungAVPlayer(api, {
      onTime: seconds => {
        if (seq !== sessionSeqRef.current) return
        if (seconds > lastMediaTimeRef.current + 0.05) {
          lastMediaTimeRef.current = seconds
          lastProgressAtRef.current = Date.now()
        }
      },
      onBuffering: (busy, percent) => {
        if (seq !== sessionSeqRef.current) return
        if (busy && !bufferingRef.current) {
          bufferingSinceRef.current = Date.now()
        }
        bufferingRef.current = busy
        setBuffering(busy)
        setBufferPercent(percent)
      },
      onPlaying: value => {
        if (seq !== sessionSeqRef.current) return
        playingRef.current = value
        setIsPlaying(value)
        if (value) {
          lastProgressAtRef.current = Date.now()
          setNotice(null)
          setError(null)
          setScreensaver(false)
          markHealthyPlayback(seq, 'avplay', channel.id)
        }
      },
      onEnded: () => {
        if (seq !== sessionSeqRef.current) return
        handleEngineFailure(seq, 'LiveStreamEnded', {
          forceRefresh: true,
          reasonNotice: tRef.current.liveStreamEnded
        })
      },
      onHttpError: status => {
        if (seq !== sessionSeqRef.current) return
        lastHttpErrorCode = status
      },
      onError: message => {
        if (seq !== sessionSeqRef.current) return
        handleEngineFailure(seq, message, {
          forceRefresh: HTTP_REFRESH_CODES.has(lastHttpErrorCode) || isAvplayInvalidUriError(message),
          formatError: isAvplayFormatError(message)
        })
      }
    })
    avplayRef.current = avplay

    try {
      await avplay.load(resolvedUrl, 0, false, 20000, {
        isLive: true,
        hardTimeoutMs: 35000,
        bufferForPlaySec: 3,
        bufferForResumeSec: 4,
        bufferingTimeoutSec: 10,
        adaptiveInfo: 'STARTBITRATE=AVERAGE'
      })
    } catch (loadErr) {
      if (seq !== sessionSeqRef.current) return
      const msg = loadErr instanceof Error ? loadErr.message : tRef.current.playerAvplayError
      handleEngineFailure(seq, msg, {
        forceRefresh: HTTP_REFRESH_CODES.has(lastHttpErrorCode) || isAvplayInvalidUriError(msg),
        formatError: isAvplayFormatError(msg)
      })
    }
  }, [teardownAll, handleEngineFailure, markHealthyPlayback])

  startStreamRef.current = startStream

  // Initial mount & external stream URL / channel ID sync (EPG title changes do not restart stream)
  useEffect(() => {
    mountedRef.current = true
    const currentProps = latestProps.current
    const nextChannel: ActiveChannel = {
      id: props.channelId,
      title: currentProps.title,
      url: props.url,
      currentTitle: currentProps.currentTitle
    }
    activeChannelRef.current = nextChannel
    setActiveChannel(nextChannel)
    if (currentProps.channelIndex !== undefined) {
      activeIndexRef.current = currentProps.channelIndex
      setActiveIndex(currentProps.channelIndex)
    }
    const defaultEng = pickDefaultEngine(props.url, props.channelId)
    void startStreamRef.current(nextChannel, defaultEng, { resetAttempts: true })
    return () => {
      mountedRef.current = false
      sessionSeqRef.current += 1
      window.clearTimeout(zapTimerRef.current)
      zapTimerRef.current = 0
      teardownAll()
    }
  }, [props.url, props.channelId, teardownAll])

  // Lightweight metadata sync for OSD/EPG updates without tearing down decoder
  useEffect(() => {
    setActiveChannel(prev => {
      if (prev.title === props.title && prev.currentTitle === props.currentTitle) return prev
      const updated = { ...prev, title: props.title, currentTitle: props.currentTitle }
      activeChannelRef.current = updated
      return updated
    })
    if (props.channelIndex !== undefined && props.channelIndex !== activeIndexRef.current) {
      activeIndexRef.current = props.channelIndex
      setActiveIndex(props.channelIndex)
    }
  }, [props.title, props.currentTitle, props.channelIndex])

  // 12s stall watchdog
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden || pausedRef.current || reconnectingRef.current || errorRef.current) return
      const now = Date.now()
      const stalledBuffering = bufferingRef.current && (now - bufferingSinceRef.current >= STALL_WATCHDOG_MS)
      const stalledClock = playingRef.current && !bufferingRef.current && (now - lastProgressAtRef.current >= STALL_WATCHDOG_MS)
      if (stalledBuffering || stalledClock) {
        handleEngineFailure(sessionSeqRef.current, 'LiveStallTimeout', {
          forceRefresh: reconnectAttemptsRef.current >= 1,
          reasonNotice: tRef.current.liveStalled
        })
      }
    }, WATCHDOG_TICK_MS)
    return () => window.clearInterval(id)
  }, [handleEngineFailure])

  // visibilitychange lifecycle: close active engine on hidden, reconnect to live edge with fresh URL on return
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        wasHiddenRef.current = true
        sessionSeqRef.current += 1
        window.clearTimeout(zapTimerRef.current)
        zapTimerRef.current = 0
        teardownAll()
      } else if (wasHiddenRef.current) {
        wasHiddenRef.current = false
        setVisible(true)
        void startStreamRef.current(activeChannelRef.current, engineRef.current, {
          forceRefresh: true,
          resetAttempts: true
        })
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [teardownAll])

  // Auto-hide overlay after inactivity when live stream is playing cleanly
  useEffect(() => {
    if (!visible || channelsOpen || toolbar || !isPlaying || error || buffering) return
    const timer = window.setTimeout(() => setVisible(false), OVERLAY_AUTO_HIDE_MS)
    return () => window.clearTimeout(timer)
  }, [visible, channelsOpen, toolbar, isPlaying, error, buffering])

  // Clock update while overlay is visible
  useEffect(() => {
    if (!visible && !error && !notice) return
    setClockNow(Date.now())
    const timer = window.setInterval(() => setClockNow(Date.now()), 15000)
    return () => window.clearInterval(timer)
  }, [visible, error, notice])

  // Scroll focused channel item into view in channels panel
  useEffect(() => {
    if (!channelsOpen) return
    document.querySelector('.samsung-live-player .player-panel-item.focused, .samsung-live-player .player-panel-item.selected')?.scrollIntoView({ block: 'nearest' })
  }, [channelsOpen, channelPanelIndex])

  const leave = useCallback(() => {
    sessionSeqRef.current += 1
    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0
    teardownAll()
    latestProps.current.onBack()
  }, [teardownAll])

  const switchToChannel = useCallback((channel: TVChannel, index: number, debounceMs: number) => {
    bannedLevelsRef.current.clear()
    forbiddenLevelsRef.current.clear()
    const next: ActiveChannel = {
      id: channel.id,
      title: channel.title,
      url: channel.url || '',
      currentTitle: channel.currentTitle
    }
    activeChannelRef.current = next
    activeIndexRef.current = index
    setActiveChannel(next)
    setActiveIndex(index)
    setError(null)
    setNotice(null)
    setVisible(true)
    setToolbar(false)
    setChannelsOpen(false)

    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0

    const commit = () => {
      if (!mountedRef.current) return
      if (!channel.url) {
        teardownAll()
        setBuffering(false)
        setError(tRef.current.liveChannelUnavailable)
        return
      }
      if (latestProps.current.onSelectChannel) {
        latestProps.current.onSelectChannel(channel, index)
      } else {
        const nextEng = pickDefaultEngine(channel.url, channel.id)
        void startStreamRef.current(next, nextEng, { resetAttempts: true })
      }
    }

    if (debounceMs > 0) {
      zapTimerRef.current = window.setTimeout(() => {
        zapTimerRef.current = 0
        commit()
      }, debounceMs)
    } else {
      commit()
    }
  }, [teardownAll])

  const zapChannel = useCallback((delta: 1 | -1) => {
    const list = latestProps.current.channels || []
    if (list.length <= 1) return
    const nextIndex = (activeIndexRef.current + delta + list.length) % list.length
    const target = list[nextIndex]
    if (target) {
      switchToChannel(target, nextIndex, ZAP_DEBOUNCE_MS)
    }
  }, [switchToChannel])

  const handleManualRefresh = useCallback(() => {
    setToolbar(false)
    setVisible(true)
    void startStreamRef.current(activeChannelRef.current, engineRef.current, {
      forceRefresh: true,
      resetAttempts: true
    })
  }, [])

  const handleToggleEngine = useCallback(() => {
    const nextEngine: LiveEngine = engineRef.current === 'mse' ? 'avplay' : 'mse'
    const currentChan = activeChannelRef.current
    if (nextEngine === 'mse' && !canUseLiveMseHls(currentChan.url, true)) {
      setNotice(tRef.current.playerNoOptions)
      return
    }
    if (nextEngine === 'avplay' && !window.webapis?.avplay) {
      setNotice(tRef.current.playerAvplayUnavailable)
      return
    }
    if (currentChan.id !== undefined) {
      channelEngineCache.set(currentChan.id, nextEngine)
    }
    setToolbar(false)
    setVisible(true)
    setNotice(tRef.current.liveSwitchingEngine.replace('{engine}', nextEngine === 'mse' ? 'MSE' : 'AVPlay'))
    void startStreamRef.current(currentChan, nextEngine, { resetAttempts: true })
  }, [])

  const handlePause = useCallback(() => {
    pausedRef.current = true
    pausedAtRef.current = Date.now()
    playingRef.current = false
    setIsPlaying(false)
    setVisible(true)
    setScreensaver(true)
    if (engineRef.current === 'mse') {
      try { videoRef.current?.pause() } catch { /* ignore */ }
    } else {
      try { avplayRef.current?.pause() } catch { /* ignore */ }
    }
  }, [])

  const handleResume = useCallback(() => {
    setVisible(true)
    if (errorRef.current) {
      void startStreamRef.current(activeChannelRef.current, engineRef.current, {
        forceRefresh: true,
        resetAttempts: true
      })
      return
    }
    const pausedSince = pausedAtRef.current
    pausedRef.current = false
    pausedAtRef.current = null
    if (pausedSince !== null && Date.now() - pausedSince > PAUSE_STALE_MS) {
      void startStreamRef.current(activeChannelRef.current, engineRef.current, {
        forceRefresh: true,
        resetAttempts: true
      })
      return
    }
    lastProgressAtRef.current = Date.now()
    setScreensaver(false)
    if (engineRef.current === 'mse') {
      videoRef.current?.play().catch(() => {})
    } else {
      try { avplayRef.current?.play() } catch { /* ignore */ }
    }
  }, [])

  const openChannelsList = useCallback(() => {
    const list = latestProps.current.channels || []
    if (!list.length) return
    setToolbar(false)
    setChannelPanelIndex(Math.max(0, Math.min(activeIndexRef.current, list.length - 1)))
    setChannelsOpen(true)
    setVisible(true)
  }, [])

  const toolbarButtons = [
    { id: 'refresh', label: `↻ ${t.liveRefresh}`, apply: handleManualRefresh },
    ...(channels.length > 0 ? [{ id: 'channels', label: t.liveChannels, apply: openChannelsList }] : []),
    { id: 'engine', label: `${t.liveEngine}: ${engine === 'mse' ? 'MSE' : 'AVPlay'}`, apply: handleToggleEngine }
  ]
  const safeButtonIndex = Math.min(buttonIndex, Math.max(0, toolbarButtons.length - 1))

  const keydownRef = useRef<(event: KeyboardEvent) => void>(() => {})
  keydownRef.current = (event: KeyboardEvent) => {
    const key = event.keyCode

    if (key === KEY_CODES.CHANNEL_UP) {
      zapChannel(1)
    } else if (key === KEY_CODES.CHANNEL_DOWN) {
      zapChannel(-1)
    } else if (key === KEY_CODES.STOP) {
      leave()
    } else if (key === KEY_CODES.BACK || key === KEY_CODES.TIZEN_BACK || key === KEY_CODES.BACKSPACE) {
      if (channelsOpen) setChannelsOpen(false)
      else if (toolbar) setToolbar(false)
      else leave()
    } else if (key === KEY_CODES.PLAY_PAUSE || key === KEY_CODES.TIZEN_PLAY_PAUSE || key === 32) {
      if (playingRef.current) handlePause()
      else handleResume()
    } else if (key === KEY_CODES.PLAY) {
      handleResume()
    } else if (key === KEY_CODES.PAUSE) {
      handlePause()
    } else if (channelsOpen) {
      if (key === KEY_CODES.UP) {
        setChannelPanelIndex(prev => Math.max(0, prev - 1))
      } else if (key === KEY_CODES.DOWN) {
        setChannelPanelIndex(prev => Math.min(Math.max(0, channels.length - 1), prev + 1))
      } else if (key === KEY_CODES.ENTER) {
        const chosen = channels[channelPanelIndex]
        if (chosen) switchToChannel(chosen, channelPanelIndex, 0)
      } else {
        return
      }
    } else if (key === KEY_CODES.UP) {
      setVisible(true)
      setToolbar(true)
      setButtonIndex(0)
    } else if (key === KEY_CODES.DOWN) {
      setToolbar(false)
      setVisible(false)
    } else if (key === KEY_CODES.LEFT || key === KEY_CODES.RIGHT) {
      if (toolbar) {
        const delta = key === KEY_CODES.LEFT ? -1 : 1
        setButtonIndex(Math.max(0, Math.min(toolbarButtons.length - 1, safeButtonIndex + delta)))
      } else {
        setVisible(true)
      }
    } else if (key === KEY_CODES.ENTER) {
      if (toolbar) {
        toolbarButtons[safeButtonIndex]?.apply()
      } else if (error) {
        handleManualRefresh()
      } else if (channels.length > 0) {
        openChannelsList()
      } else {
        setVisible(true)
      }
    } else if (key === 457) {
      setVisible(true)
      setToolbar(true)
    } else {
      return
    }

    event.preventDefault()
    event.stopPropagation()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keydownRef.current(event)
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const clockText = formatClockTime(new Date(clockNow))

  return (
    <div class={`player-screen samsung-player samsung-live-player${engine === 'mse' ? ' live-engine-mse' : ''}`}>
      {engine === 'avplay' && (
        <object class="samsung-video" type="application/avplayer" aria-label="Samsung AVPlay Live" />
      )}
      <video
        ref={videoRef}
        class={`live-video${engine === 'avplay' ? ' is-hidden' : ''}`}
        playsInline
      />

      {buffering && !error && (
        <div class="samsung-buffer" role="status">
          <div class="spinner spinner-md" />
          {engine === 'avplay' && bufferPercent > 0 ? `${t.loading} ${bufferPercent}%` : t.loading}
        </div>
      )}

      {(visible || error || notice) && (
        <div class="player-overlay">
          <div class="player-top live-player-top">
            <div class="live-title-group">
              <div class="live-title-row">
                <span class="live-badge">
                  <span class="live-badge-dot" aria-hidden="true" />
                  LIVE
                </span>
                <h1 class="player-title">{activeChannel.title}</h1>
              </div>
              {activeChannel.currentTitle && (
                <div class="live-current-program">{activeChannel.currentTitle}</div>
              )}
            </div>
            <div class="samsung-clock">
              <span class="samsung-clock-now">{clockText}</span>
              <span class="live-engine-badge">{engine === 'mse' ? 'MSE' : 'AVPlay'}</span>
            </div>
          </div>

          {error && (
            <div class="samsung-message" role="alert">
              {error}
              <br />
              {t.playerRetryOrBack}
            </div>
          )}
          {notice && !error && (
            <div class="samsung-message" role="status">
              {notice}
            </div>
          )}

          <div class="player-bottom live-player-bottom">
            <div class="samsung-controls">
              {toolbarButtons.map((button, index) => (
                <button
                  type="button"
                  key={button.id}
                  class={toolbar && index === safeButtonIndex ? 'focused' : ''}
                  onClick={button.apply}
                >
                  {button.label}
                </button>
              ))}
            </div>
            <p class="samsung-help">{t.liveRemoteHelp}</p>
          </div>
        </div>
      )}

      {channelsOpen && channels.length > 0 && (
        <div class="player-panel live-channels-panel">
          <h2 class="player-panel-title">{t.liveChannels}</h2>
          <div class="player-panel-list">
            {channels.map((channel, index) => (
              <button
                type="button"
                key={channel.id}
                class={`player-panel-item${index === channelPanelIndex ? ' selected focused' : ''}${index === activeIndex ? ' live-channel-active' : ''}`}
                onClick={() => switchToChannel(channel, index, 0)}
              >
                <span class="live-channel-num">{index + 1}.</span>
                <span class="live-channel-label">{channel.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
