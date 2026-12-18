import { useState, useEffect, useRef, useCallback } from 'preact/hooks'
import { getCachedTVChannels, refreshTVChannelUrl, type TVChannel } from '../api/kinopub'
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

/**
 * Resolve the single Previous Channel target ID shared across the OSD label,
 * channel drawer button, toolbar button, `PRE_CH` (10190), and `0` (48) (#82).
 * Uses only confirmed-playing channel IDs so failed or URL-less channels never
 * enter history, while returning to the last confirmed channel from a failed/URL-less one.
 */
export function resolvePreviousChannelTarget(
  activeChannelId: number | null,
  confirmedCurrentId: number | null,
  confirmedPreviousId: number | null
): number | null {
  if (confirmedCurrentId !== null && confirmedCurrentId !== activeChannelId) {
    return confirmedCurrentId
  }
  if (confirmedPreviousId !== null && confirmedPreviousId !== activeChannelId) {
    return confirmedPreviousId
  }
  return null
}

export interface SamsungLivePlayerProps {
  url: string
  title: string
  channelId?: number
  currentTitle?: string
  channels?: TVChannel[]
  channelIndex?: number
  onSelectChannel?: (channel: TVChannel, index: number) => void
  onChannelsRefreshed?: (channels: TVChannel[]) => void
  onBack: () => void
}

interface ActiveChannel {
  id?: number
  title: string
  url: string
  currentTitle?: string
}

type LiveStreamPhase = 'idle' | 'refresh' | 'prepare' | 'playback' | 'reconnecting'

const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 10000]
const MAX_RECONNECT_ATTEMPTS = RECONNECT_DELAYS_MS.length
const STALL_WATCHDOG_MS = 12000
const WATCHDOG_TICK_MS = 2000
const HEALTHY_RESET_MS = 10000
const PAUSE_STALE_MS = 10000
const ZAP_DEBOUNCE_MS = 300
const OVERLAY_AUTO_HIDE_MS = 4500
const ENGINE_SETTLE_MS = 50
const CHANNEL_PANEL_WINDOW_RADIUS = 15
const CHANNEL_PANEL_WINDOW_THRESHOLD = 40
const CHANNEL_PANEL_ITEM_HEIGHT = 56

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
  const channelsRef = useRef<TVChannel[]>(channels)
  channelsRef.current = channels
  const initialIndex = props.channelIndex !== undefined
    ? props.channelIndex
    : (props.channelId !== undefined ? Math.max(0, channels.findIndex(ch => ch.id === props.channelId)) : 0)

  const initialChannel: ActiveChannel = {
    id: props.channelId,
    title: props.title,
    url: props.url,
    currentTitle: props.currentTitle
  }
  const [displayChannel, setDisplayChannel] = useState<ActiveChannel>(() => initialChannel)
  const displayChannelRef = useRef<ActiveChannel>(initialChannel)
  displayChannelRef.current = displayChannel
  const committedChannelRef = useRef<ActiveChannel>(initialChannel)

  const [displayIndex, setDisplayIndex] = useState(initialIndex)
  const displayIndexRef = useRef(initialIndex)
  displayIndexRef.current = displayIndex
  const committedIndexRef = useRef(initialIndex)
  const pendingZapRef = useRef<{ channelId?: number; fallbackIndex: number; fallbackChannel: TVChannel } | null>(null)
  const [hasPendingZap, setHasPendingZap] = useState(false)

  const updateDisplayChannel = useCallback((next: ActiveChannel) => {
    displayChannelRef.current = next
    setDisplayChannel(next)
  }, [])

  const setPendingZap = useCallback((
    next: { channelId?: number; fallbackIndex: number; fallbackChannel: TVChannel } | null
  ) => {
    pendingZapRef.current = next
    setHasPendingZap(next !== null)
  }, [])
  // Confirmed-playing channel ID pair strictly in memory (never persisted to storage) for instant Previous Channel (#82).
  // Separated from selected/attempted channels so a failed (e.g. 404) channel never enters history.
  const confirmedHistoryRef = useRef<{ currentId: number | null; previousId: number | null }>({
    currentId: null,
    previousId: null
  })
  const confirmedSeqRef = useRef(-1)
  const [confirmedCurrentId, setConfirmedCurrentId] = useState<number | null>(null)
  const [confirmedPreviousId, setConfirmedPreviousId] = useState<number | null>(null)
  const refreshedChannelsRef = useRef<Map<number, { channel: TVChannel; replacedUrl?: string }>>(new Map())

  const [engine, setEngine] = useState<LiveEngine>(() => pickDefaultEngine(props.url, props.channelId))
  const engineRef = useRef<LiveEngine>(engine)
  engineRef.current = engine
  const initialEngineResolvedRef = useRef(true)

  const [isPlaying, setIsPlaying] = useState(false)
  const [buffering, setBuffering] = useState(true)
  const [bufferPercent, setBufferPercent] = useState(0)
  const [visible, setVisible] = useState(true)
  const [toolbar, setToolbar] = useState(false)
  const [buttonIndex, setButtonIndex] = useState(0)
  const [channelsOpen, setChannelsOpen] = useState(false)
  const [channelPanelIndex, setChannelPanelIndex] = useState(initialIndex)
  const [channelScrollAnchor, setChannelScrollAnchor] = useState<number | null>(null)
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
  const noticeTimerRef = useRef(0)
  const transitionRafRef = useRef(0)
  const transitionRafFallbackRef = useRef(0)
  const transitionTimerRef = useRef(0)
  const transitionCancelRef = useRef<(() => void) | null>(null)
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
  const streamPhaseRef = useRef<LiveStreamPhase>('idle')
  const phaseStartedAtRef = useRef(Date.now())
  const lastClockAdvanceAtRef = useRef(Date.now())
  const lastNetworkActivityAtRef = useRef(Date.now())
  const lastMediaTimeRef = useRef(-1)
  const healthyMediaSecRef = useRef(0)
  const healthyConfirmedRef = useRef(false)
  const playbackClockStartedRef = useRef(false)
  const needsClockBaselineRef = useRef(true)
  const decoderReleasePendingRef = useRef(false)
  const decoderReleaseRafDoneRef = useRef(false)
  const decoderReleaseUntilRef = useRef(0)
  const errorRef = useRef<string | null>(null)
  errorRef.current = error
  const wasHiddenRef = useRef(false)
  const mountedRef = useRef(true)

  const cancelEngineTransition = useCallback(() => {
    if (transitionRafRef.current) {
      window.cancelAnimationFrame(transitionRafRef.current)
      transitionRafRef.current = 0
    }
    if (transitionRafFallbackRef.current) {
      window.clearTimeout(transitionRafFallbackRef.current)
      transitionRafFallbackRef.current = 0
    }
    if (transitionTimerRef.current) {
      window.clearTimeout(transitionTimerRef.current)
      transitionTimerRef.current = 0
    }
    if (transitionCancelRef.current) {
      const cancel = transitionCancelRef.current
      transitionCancelRef.current = null
      cancel()
    }
  }, [])

  const clearTimers = useCallback(() => {
    cancelEngineTransition()
    window.clearTimeout(reconnectTimerRef.current)
    reconnectTimerRef.current = 0
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = 0
  }, [cancelEngineTransition])

  const teardownMse = useCallback(() => {
    const hadActiveMse = Boolean(hlsRef.current || hlsCleanupRef.current)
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
    if (hadActiveMse) {
      decoderReleasePendingRef.current = true
      decoderReleaseRafDoneRef.current = false
      decoderReleaseUntilRef.current = 0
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
    healthyMediaSecRef.current = 0
    healthyConfirmedRef.current = false
    playbackClockStartedRef.current = false
    needsClockBaselineRef.current = true
    streamPhaseRef.current = 'idle'
    phaseStartedAtRef.current = Date.now()
    setIsPlaying(false)
    setScreensaver(true)
  }, [clearTimers, teardownMse, teardownAvplay])

  const waitForDecoderRelease = useCallback((seq: number): Promise<boolean> => {
    cancelEngineTransition()
    return new Promise<boolean>(resolve => {
      let done = false
      const finish = (ok: boolean) => {
        if (done) return
        done = true
        if (transitionCancelRef.current === cancel) {
          transitionCancelRef.current = null
        }
        resolve(ok)
      }
      const cancel = () => finish(false)
      transitionCancelRef.current = cancel

      const awaitPostRafWindow = () => {
        if (seq !== sessionSeqRef.current || !mountedRef.current || document.hidden) {
          finish(false)
          return
        }
        const remainingMs = Math.max(0, decoderReleaseUntilRef.current - Date.now())
        if (remainingMs <= 0) {
          decoderReleasePendingRef.current = false
          decoderReleaseRafDoneRef.current = false
          decoderReleaseUntilRef.current = 0
          finish(true)
          return
        }
        transitionTimerRef.current = window.setTimeout(() => {
          transitionTimerRef.current = 0
          if (seq === sessionSeqRef.current && mountedRef.current && !document.hidden) {
            decoderReleasePendingRef.current = false
            decoderReleaseRafDoneRef.current = false
            decoderReleaseUntilRef.current = 0
            finish(true)
          } else {
            finish(false)
          }
        }, remainingMs)
      }

      if (decoderReleaseRafDoneRef.current && decoderReleaseUntilRef.current > 0) {
        awaitPostRafWindow()
        return
      }

      let frameSettled = false
      const scheduleSettle = () => {
        if (frameSettled) return
        frameSettled = true
        if (transitionRafRef.current) {
          window.cancelAnimationFrame(transitionRafRef.current)
          transitionRafRef.current = 0
        }
        if (transitionRafFallbackRef.current) {
          window.clearTimeout(transitionRafFallbackRef.current)
          transitionRafFallbackRef.current = 0
        }
        // Start the 50ms decoder-release window strictly AFTER the first frame (or fallback)
        // completes, persisting both rafDone and release deadline across cancellations/retries.
        decoderReleaseRafDoneRef.current = true
        if (decoderReleaseUntilRef.current === 0) {
          decoderReleaseUntilRef.current = Date.now() + ENGINE_SETTLE_MS
        }
        awaitPostRafWindow()
      }

      if (typeof window.requestAnimationFrame === 'function') {
        transitionRafRef.current = window.requestAnimationFrame(scheduleSettle)
        // Guard against throttled/paused rAF frames so engine handoff never stalls indefinitely.
        transitionRafFallbackRef.current = window.setTimeout(scheduleSettle, 32)
      } else {
        scheduleSettle()
      }
    })
  }, [cancelEngineTransition])

  const confirmPlayingChannel = useCallback((seq: number, channelId: number | undefined) => {
    if (channelId === undefined) return
    if (confirmedSeqRef.current === seq) return
    confirmedSeqRef.current = seq
    const history = confirmedHistoryRef.current
    if (history.currentId === null) {
      confirmedHistoryRef.current = { currentId: channelId, previousId: null }
      setConfirmedCurrentId(channelId)
      setConfirmedPreviousId(null)
    } else if (history.currentId !== channelId) {
      const prevId = history.currentId
      confirmedHistoryRef.current = { currentId: channelId, previousId: prevId }
      setConfirmedCurrentId(channelId)
      setConfirmedPreviousId(prevId)
    }
  }, [])

  const recordMediaClockTick = useCallback((
    seq: number,
    activeEng: LiveEngine,
    channelId: number | undefined,
    seconds: number
  ) => {
    if (seq !== sessionSeqRef.current || !mountedRef.current) return
    if (!Number.isFinite(seconds) || seconds < 0) return
    if (pausedRef.current) return
    const now = Date.now()

    // First tick after startup, buffering, or pause establishes the fresh baseline
    // without crediting time across the gap (prevents a single PTS jump from marking MSE healthy).
    if (needsClockBaselineRef.current || lastMediaTimeRef.current < 0) {
      const movedFromPrior = lastMediaTimeRef.current >= 0 && Math.abs(seconds - lastMediaTimeRef.current) > 0.05
      lastMediaTimeRef.current = seconds
      if (movedFromPrior || !playbackClockStartedRef.current) {
        lastClockAdvanceAtRef.current = now
        playbackClockStartedRef.current = true
      }
      needsClockBaselineRef.current = false
      healthyMediaSecRef.current = 0
      if (bufferingRef.current && movedFromPrior) {
        bufferingRef.current = false
        setBuffering(false)
      }
      return
    }
    if (seconds < lastMediaTimeRef.current - 0.5) {
      lastMediaTimeRef.current = seconds
      lastClockAdvanceAtRef.current = now
      healthyMediaSecRef.current = 0
      return
    }
    if (seconds <= lastMediaTimeRef.current + 0.05) return

    const mediaDeltaSec = seconds - lastMediaTimeRef.current
    const wallDeltaSec = Math.max(0, (now - lastClockAdvanceAtRef.current) / 1000)
    lastMediaTimeRef.current = seconds
    lastClockAdvanceAtRef.current = now
    playbackClockStartedRef.current = true
    confirmPlayingChannel(seq, channelId)

    if (bufferingRef.current) {
      bufferingRef.current = false
      setBuffering(false)
    }
    if (!playingRef.current) {
      playingRef.current = true
      setIsPlaying(true)
      setScreensaver(false)
      setNotice(null)
      setError(null)
    }
    if (streamPhaseRef.current !== 'playback') {
      streamPhaseRef.current = 'playback'
      phaseStartedAtRef.current = now
    }

    // Require genuine continuous media advancement bounded by elapsed wall clock
    // since the previous continuous playback tick.
    const creditedSec = Math.min(mediaDeltaSec, wallDeltaSec + 0.25)
    healthyMediaSecRef.current += creditedSec
    if (!healthyConfirmedRef.current && healthyMediaSecRef.current >= HEALTHY_RESET_MS / 1000) {
      healthyConfirmedRef.current = true
      reconnectAttemptsRef.current = 0
      fallbackTriedRef.current = false
      if (channelId !== undefined) {
        channelEngineCache.set(channelId, activeEng)
      }
    }
  }, [confirmPlayingChannel])

  const startStreamRef = useRef<(channel: ActiveChannel, targetEngine: LiveEngine, options?: { forceRefresh?: boolean; resetAttempts?: boolean; preservePaused?: boolean }) => Promise<void>>(async () => {})

  const handleEngineFailure = useCallback((
    seq: number,
    message: string,
    opts?: { forceRefresh?: boolean; formatError?: boolean; reasonNotice?: string }
  ) => {
    if (seq !== sessionSeqRef.current || !mountedRef.current || document.hidden) return
    if (reconnectingRef.current) return

    // Invalidate the failed run immediately so no in-flight continuation can fire during backoff.
    const failureSeq = ++sessionSeqRef.current

    clearTimers()
    refreshAbortRef.current?.abort()
    refreshAbortRef.current = null
    teardownMse()
    teardownAvplay()
    playingRef.current = false
    bufferingRef.current = false
    healthyMediaSecRef.current = 0
    healthyConfirmedRef.current = false
    setIsPlaying(false)
    setBuffering(false)
    setScreensaver(true)

    const currentChan = committedChannelRef.current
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
        resetAttempts: false,
        preservePaused: true
      })
      return
    }

    if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
      const attemptIndex = reconnectAttemptsRef.current
      reconnectAttemptsRef.current += 1
      reconnectingRef.current = true
      streamPhaseRef.current = 'reconnecting'
      phaseStartedAtRef.current = Date.now()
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
        if (failureSeq !== sessionSeqRef.current || !mountedRef.current || document.hidden) return
        void startStreamRef.current(committedChannelRef.current, engineRef.current, {
          forceRefresh: shouldRefreshUrl,
          resetAttempts: false,
          preservePaused: true
        })
      }, delayMs)
      return
    }

    streamPhaseRef.current = 'idle'
    phaseStartedAtRef.current = Date.now()
    setNotice(null)
    setError(message)
    setVisible(true)
  }, [clearTimers, teardownMse, teardownAvplay])

  const startStream = useCallback(async (
    channel: ActiveChannel,
    targetEngine: LiveEngine,
    options?: { forceRefresh?: boolean; resetAttempts?: boolean; preservePaused?: boolean }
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
    // teardownAll -> teardownMse arms decoderReleasePendingRef when active MSE is closed.
    teardownAll()

    if (!options?.preservePaused) {
      pausedRef.current = false
      pausedAtRef.current = null
    }
    bufferingRef.current = !pausedRef.current
    bufferingSinceRef.current = Date.now()
    lastClockAdvanceAtRef.current = Date.now()
    lastNetworkActivityAtRef.current = Date.now()
    lastMediaTimeRef.current = -1
    healthyMediaSecRef.current = 0
    healthyConfirmedRef.current = false
    playbackClockStartedRef.current = false
    needsClockBaselineRef.current = true
    setError(null)
    setBuffering(!pausedRef.current)
    setBufferPercent(0)
    engineRef.current = targetEngine
    setEngine(targetEngine)

    let streamUrl = channel.url
    if (options?.forceRefresh && channel.id !== undefined) {
      streamPhaseRef.current = 'refresh'
      phaseStartedAtRef.current = Date.now()
      const abort = new AbortController()
      refreshAbortRef.current = abort
      const refreshTimer = window.setTimeout(() => abort.abort(), 12000)
      try {
        const freshUrl = await refreshTVChannelUrl(channel.id, abort.signal)
        if (seq !== sessionSeqRef.current || !mountedRef.current) return
        if (freshUrl) {
          streamUrl = freshUrl
          const updated = { ...channel, url: freshUrl }
          committedChannelRef.current = updated
          if (!pendingZapRef.current) {
            updateDisplayChannel(updated)
          }
        }
        let cachedSnapshot: TVChannel[] | null = null
        try {
          if (typeof getCachedTVChannels === 'function') {
            cachedSnapshot = getCachedTVChannels()
          }
        } catch {
          cachedSnapshot = null
        }
        if (cachedSnapshot && cachedSnapshot.length > 0) {
          const currentList = latestProps.current.channels || []
          const prevUrlById = new Map<number, string | undefined>()
          for (const entry of currentList) prevUrlById.set(entry.id, entry.url)
          for (const entry of cachedSnapshot) {
            if (entry && typeof entry.id === 'number' && entry.url) {
              refreshedChannelsRef.current.set(entry.id, {
                channel: entry,
                replacedUrl: prevUrlById.get(entry.id)
              })
            }
          }
          latestProps.current.onChannelsRefreshed?.(cachedSnapshot)
        } else if (freshUrl) {
          const patched: TVChannel = {
            id: channel.id,
            title: channel.title,
            url: freshUrl,
            currentTitle: channel.currentTitle
          }
          const currentList = latestProps.current.channels || []
          const existing = currentList.find(entry => entry.id === channel.id)
          const mergedPatch = existing ? { ...existing, url: freshUrl } : patched
          refreshedChannelsRef.current.set(channel.id, {
            channel: mergedPatch,
            replacedUrl: existing?.url
          })
          latestProps.current.onChannelsRefreshed?.([mergedPatch])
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
      streamPhaseRef.current = 'idle'
      phaseStartedAtRef.current = Date.now()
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
          void startStreamRef.current(committedChannelRef.current, 'avplay', {
            resetAttempts: false,
            preservePaused: true
          })
        } else {
          streamPhaseRef.current = 'idle'
          phaseStartedAtRef.current = Date.now()
          bufferingRef.current = false
          setBuffering(false)
          setError(tRef.current.liveChannelUnavailable)
          setVisible(true)
        }
        return
      }

      decoderReleasePendingRef.current = false
      decoderReleaseUntilRef.current = 0
      streamPhaseRef.current = 'prepare'
      phaseStartedAtRef.current = Date.now()
      bufferingRef.current = !pausedRef.current
      bufferingSinceRef.current = Date.now()
      lastClockAdvanceAtRef.current = Date.now()

      const hls = createTizenLiveHls()
      hlsRef.current = hls
      let startupSeekDone = false

      const onParsed = () => {
        if (seq !== sessionSeqRef.current) return
        if (!startupSeekDone) {
          startupSeekDone = seekIntoBuffered(video) || startupSeekDone
        }
        if (pausedRef.current) {
          try { video.pause() } catch { /* ignore */ }
          playingRef.current = false
          bufferingRef.current = false
          setIsPlaying(false)
          setBuffering(false)
          setScreensaver(true)
          return
        }
        video.play().catch(() => {})
      }

      const onFragBuffered = () => {
        if (seq !== sessionSeqRef.current) return
        lastNetworkActivityAtRef.current = Date.now()
        if (!startupSeekDone) {
          startupSeekDone = seekIntoBuffered(video) || startupSeekDone
        }
        if (pausedRef.current) {
          if (!video.paused) {
            try { video.pause() } catch { /* ignore */ }
          }
          return
        }
        if (video.paused) {
          video.play().catch(() => {})
        }
      }

      const onPlaying = () => {
        if (seq !== sessionSeqRef.current) return
        if (pausedRef.current) {
          try { video.pause() } catch { /* ignore */ }
          playingRef.current = false
          bufferingRef.current = false
          setIsPlaying(false)
          setBuffering(false)
          setScreensaver(true)
          return
        }
        const now = Date.now()
        const wasBuffering = bufferingRef.current
        playingRef.current = true
        bufferingRef.current = false
        streamPhaseRef.current = 'playback'
        phaseStartedAtRef.current = now
        // Only initialize stall deadline on the very first playing transition of this stream;
        // repeated waiting/playing pairs with frozen currentTime must NOT reset stall elapsed time.
        if (!playbackClockStartedRef.current) {
          playbackClockStartedRef.current = true
          lastClockAdvanceAtRef.current = now
          if (Number.isFinite(video.currentTime) && video.currentTime >= 0) {
            lastMediaTimeRef.current = video.currentTime
          }
          needsClockBaselineRef.current = false
        } else if (wasBuffering) {
          needsClockBaselineRef.current = true
        }
        setIsPlaying(true)
        setBuffering(false)
        setNotice(null)
        setError(null)
        setScreensaver(false)
      }

      const onWaiting = () => {
        if (seq !== sessionSeqRef.current || pausedRef.current) return
        if (!bufferingRef.current) {
          bufferingRef.current = true
          bufferingSinceRef.current = Date.now()
          setBuffering(true)
        }
        healthyMediaSecRef.current = 0
        needsClockBaselineRef.current = true
        if (recoverLiveEdge(video)) {
          hls.startLoad()
        }
        if (!pausedRef.current) {
          video.play().catch(() => {})
        }
      }

      const onTimeUpdate = () => {
        if (seq !== sessionSeqRef.current) return
        recordMediaClockTick(seq, 'mse', channel.id, video.currentTime)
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
              const now = Date.now()
              lastClockAdvanceAtRef.current = now
              phaseStartedAtRef.current = now
              bufferingSinceRef.current = now
              healthyMediaSecRef.current = 0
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
        void startStreamRef.current(committedChannelRef.current, 'mse', {
          resetAttempts: false,
          preservePaused: true
        })
        return
      }
      streamPhaseRef.current = 'idle'
      phaseStartedAtRef.current = Date.now()
      bufferingRef.current = false
      setBuffering(false)
      setError(tRef.current.playerAvplayUnavailable)
      setVisible(true)
      return
    }

    // Single cancellable HW-decoder settle wait whenever MSE was torn down and has not
    // yet finished its rAF + 50ms release window (survives cancelled intermediate retries).
    if (decoderReleasePendingRef.current) {
      const settled = await waitForDecoderRelease(seq)
      if (!settled || seq !== sessionSeqRef.current || !mountedRef.current) return
    }

    streamPhaseRef.current = 'prepare'
    phaseStartedAtRef.current = Date.now()
    bufferingRef.current = !pausedRef.current
    bufferingSinceRef.current = Date.now()
    lastClockAdvanceAtRef.current = Date.now()

    document.body.classList.add('avplay-active')
    document.documentElement.classList.add('avplay-active')

    let lastHttpErrorCode = 0
    const avplay = new SamsungAVPlayer(api, {
      onTime: seconds => {
        if (seq !== sessionSeqRef.current) return
        recordMediaClockTick(seq, 'avplay', channel.id, seconds)
      },
      onBuffering: (busy, percent) => {
        if (seq !== sessionSeqRef.current) return
        if (busy) {
          if (!bufferingRef.current) {
            bufferingSinceRef.current = Date.now()
          }
          healthyMediaSecRef.current = 0
          needsClockBaselineRef.current = true
        }
        bufferingRef.current = busy
        setBuffering(busy)
        setBufferPercent(percent)
      },
      onPlaying: value => {
        if (seq !== sessionSeqRef.current) return
        if (value && pausedRef.current) {
          try { avplay.pause() } catch { /* ignore */ }
          playingRef.current = false
          bufferingRef.current = false
          setIsPlaying(false)
          setBuffering(false)
          setScreensaver(true)
          return
        }
        const wasBuffering = bufferingRef.current
        playingRef.current = value
        setIsPlaying(value)
        if (value) {
          const now = Date.now()
          streamPhaseRef.current = 'playback'
          phaseStartedAtRef.current = now
          if (!playbackClockStartedRef.current) {
            playbackClockStartedRef.current = true
            lastClockAdvanceAtRef.current = now
          } else if (wasBuffering) {
            needsClockBaselineRef.current = true
          }
          setNotice(null)
          setError(null)
          setScreensaver(false)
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
      await avplay.load(resolvedUrl, 0, pausedRef.current, 20000, {
        isLive: true,
        hardTimeoutMs: 35000,
        bufferForPlaySec: 3,
        bufferForResumeSec: 4,
        bufferingTimeoutSec: 10,
        adaptiveInfo: 'STARTBITRATE=AVERAGE'
      })
      if (seq !== sessionSeqRef.current || !mountedRef.current) return
      if (pausedRef.current) {
        try { avplay.pause() } catch { /* ignore */ }
        playingRef.current = false
        bufferingRef.current = false
        setIsPlaying(false)
        setBuffering(false)
        setScreensaver(true)
      }
    } catch (loadErr) {
      if (seq !== sessionSeqRef.current) return
      const msg = loadErr instanceof Error ? loadErr.message : tRef.current.playerAvplayError
      handleEngineFailure(seq, msg, {
        forceRefresh: HTTP_REFRESH_CODES.has(lastHttpErrorCode) || isAvplayInvalidUriError(msg),
        formatError: isAvplayFormatError(msg)
      })
    }
  }, [teardownAll, handleEngineFailure, recordMediaClockTick, waitForDecoderRelease])

  startStreamRef.current = startStream

  // Initial mount & external stream URL / channel ID sync (EPG title changes do not restart stream)
  useEffect(() => {
    mountedRef.current = true
    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0
    setPendingZap(null)
    const currentProps = latestProps.current
    const nextChannel: ActiveChannel = {
      id: props.channelId,
      title: currentProps.title,
      url: props.url,
      currentTitle: currentProps.currentTitle
    }
    committedChannelRef.current = nextChannel
    updateDisplayChannel(nextChannel)
    if (currentProps.channelIndex !== undefined) {
      committedIndexRef.current = currentProps.channelIndex
      displayIndexRef.current = currentProps.channelIndex
      setDisplayIndex(currentProps.channelIndex)
    }
    const defaultEng = initialEngineResolvedRef.current
      ? engineRef.current
      : pickDefaultEngine(props.url, props.channelId)
    initialEngineResolvedRef.current = false
    void startStreamRef.current(nextChannel, defaultEng, { resetAttempts: true })
    return () => {
      mountedRef.current = false
      sessionSeqRef.current += 1
      window.clearTimeout(zapTimerRef.current)
      zapTimerRef.current = 0
      pendingZapRef.current = null
      teardownAll()
    }
  }, [props.url, props.channelId, teardownAll, setPendingZap, updateDisplayChannel])

  // Lightweight metadata sync for OSD/EPG updates without tearing down decoder
  useEffect(() => {
    const cur = committedChannelRef.current
    if (cur.title !== props.title || cur.currentTitle !== props.currentTitle) {
      const updated = { ...cur, title: props.title, currentTitle: props.currentTitle }
      committedChannelRef.current = updated
      if (!pendingZapRef.current) {
        updateDisplayChannel(updated)
      }
    }
    if (props.channelIndex !== undefined && props.channelIndex !== committedIndexRef.current) {
      committedIndexRef.current = props.channelIndex
      if (!pendingZapRef.current) {
        displayIndexRef.current = props.channelIndex
        setDisplayIndex(props.channelIndex)
      }
    }
  }, [props.title, props.currentTitle, props.channelIndex, updateDisplayChannel])

  // Phase-aware 12s stall watchdog: never aborts in-flight URL refresh or AVPlay's 20s/35s prepare
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden || pausedRef.current || reconnectingRef.current || errorRef.current) return
      const phase = streamPhaseRef.current
      if (phase === 'idle' || phase === 'refresh' || phase === 'reconnecting') return
      const now = Date.now()
      if (phase === 'prepare') {
        if (engineRef.current === 'avplay') return
        if (now - phaseStartedAtRef.current >= STALL_WATCHDOG_MS) {
          handleEngineFailure(sessionSeqRef.current, 'LiveStallTimeout', {
            forceRefresh: reconnectAttemptsRef.current >= 1,
            reasonNotice: tRef.current.liveStalled
          })
        }
        return
      }
      const stalledBuffering = bufferingRef.current && (now - bufferingSinceRef.current >= STALL_WATCHDOG_MS)
      const stalledClock = (playingRef.current || bufferingRef.current)
        && (now - lastClockAdvanceAtRef.current >= STALL_WATCHDOG_MS)
      if (stalledBuffering || stalledClock) {
        handleEngineFailure(sessionSeqRef.current, 'LiveStallTimeout', {
          forceRefresh: reconnectAttemptsRef.current >= 1,
          reasonNotice: tRef.current.liveStalled
        })
      }
    }, WATCHDOG_TICK_MS)
    return () => window.clearInterval(id)
  }, [handleEngineFailure])

  // visibilitychange lifecycle: close active engine on hidden, roll back uncommitted zap preview, reconnect on return
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        wasHiddenRef.current = true
        sessionSeqRef.current += 1
        window.clearTimeout(zapTimerRef.current)
        zapTimerRef.current = 0
        if (pendingZapRef.current || displayIndexRef.current !== committedIndexRef.current) {
          setPendingZap(null)
          displayIndexRef.current = committedIndexRef.current
          setDisplayIndex(committedIndexRef.current)
          updateDisplayChannel(committedChannelRef.current)
        }
        teardownAll()
      } else if (wasHiddenRef.current) {
        wasHiddenRef.current = false
        setVisible(true)
        void startStreamRef.current(committedChannelRef.current, engineRef.current, {
          forceRefresh: true,
          resetAttempts: true
        })
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [teardownAll, setPendingZap, updateDisplayChannel])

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
    const focusedEl = document.querySelector('.samsung-live-player .player-panel-item.focused, .samsung-live-player .player-panel-item.selected') as HTMLElement | null
    if (focusedEl && typeof focusedEl.scrollIntoView === 'function') {
      focusedEl.scrollIntoView({ block: 'nearest' })
    }
  }, [channelsOpen, channelPanelIndex])

  const leave = useCallback(() => {
    sessionSeqRef.current += 1
    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0
    pendingZapRef.current = null
    teardownAll()
    latestProps.current.onBack()
  }, [teardownAll])

  const resolveUpToDateChannel = useCallback((channel: TVChannel): TVChannel => {
    const refreshed = refreshedChannelsRef.current.get(channel.id)
    if (!refreshed || !refreshed.channel.url) return channel
    if (refreshed.replacedUrl === undefined || refreshed.replacedUrl === channel.url) {
      return {
        ...channel,
        url: refreshed.channel.url,
        title: refreshed.channel.title || channel.title,
        currentTitle: refreshed.channel.currentTitle !== undefined ? refreshed.channel.currentTitle : channel.currentTitle
      }
    }
    return channel
  }, [])

  const resolveLatestChannelByTarget = useCallback((
    targetId: number | undefined,
    fallbackIndex: number,
    fallbackChannel: TVChannel
  ): { channel: TVChannel; index: number } => {
    const list = channelsRef.current
    if (targetId !== undefined) {
      const foundIndex = list.findIndex(ch => ch.id === targetId)
      if (foundIndex >= 0 && list[foundIndex]) {
        return { channel: resolveUpToDateChannel(list[foundIndex]), index: foundIndex }
      }
    }
    if (fallbackIndex >= 0 && fallbackIndex < list.length && list[fallbackIndex]) {
      return { channel: resolveUpToDateChannel(list[fallbackIndex]), index: fallbackIndex }
    }
    return { channel: resolveUpToDateChannel(fallbackChannel), index: fallbackIndex }
  }, [resolveUpToDateChannel])

  const switchToChannel = useCallback((rawChannel: TVChannel, index: number, debounceMs: number) => {
    const targetId = rawChannel.id
    const previewResolved = resolveUpToDateChannel(rawChannel)
    const previewActive: ActiveChannel = {
      id: previewResolved.id,
      title: previewResolved.title,
      url: previewResolved.url || '',
      currentTitle: previewResolved.currentTitle
    }
    displayIndexRef.current = index
    updateDisplayChannel(previewActive)
    setDisplayIndex(index)
    setVisible(true)
    setToolbar(false)
    setChannelsOpen(false)

    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0

    const commit = () => {
      if (!mountedRef.current) return
      setPendingZap(null)
      bannedLevelsRef.current.clear()
      forbiddenLevelsRef.current.clear()
      setError(null)
      setNotice(null)

      // Re-resolve the target channel by id against the LATEST channels list & refreshed URLs
      // right at commit time so refreshes finishing during the 300ms zap debounce are always used (#82).
      const { channel: freshChannel, index: freshIndex } = resolveLatestChannelByTarget(targetId, index, rawChannel)
      const freshActive: ActiveChannel = {
        id: freshChannel.id,
        title: freshChannel.title,
        url: freshChannel.url || '',
        currentTitle: freshChannel.currentTitle
      }

      // Bump generation once on commit and tear down the previous channel before switching.
      sessionSeqRef.current += 1
      teardownAll()

      if (!freshChannel.url) {
        // Keep committedChannelRef/committedIndexRef synced with the last valid parent channel
        // so hidden/visible never diverges from parent's channel selection, while displayChannelRef
        // reflects this URL-less channel so Previous Channel targets the last confirmed channel (#82).
        displayIndexRef.current = freshIndex
        updateDisplayChannel(freshActive)
        setDisplayIndex(freshIndex)
        bufferingRef.current = false
        setBuffering(false)
        setError(tRef.current.liveChannelUnavailable)
        setVisible(true)
        return
      }
      committedChannelRef.current = freshActive
      committedIndexRef.current = freshIndex
      displayIndexRef.current = freshIndex
      updateDisplayChannel(freshActive)
      setDisplayIndex(freshIndex)
      if (latestProps.current.onSelectChannel) {
        const sameExternalTarget = latestProps.current.url === freshChannel.url
          && latestProps.current.channelId === freshChannel.id
        latestProps.current.onSelectChannel(freshChannel, freshIndex)
        if (sameExternalTarget) {
          const nextEng = pickDefaultEngine(freshChannel.url, freshChannel.id)
          void startStreamRef.current(freshActive, nextEng, { resetAttempts: true })
        }
      } else {
        const nextEng = pickDefaultEngine(freshChannel.url, freshChannel.id)
        void startStreamRef.current(freshActive, nextEng, { resetAttempts: true })
      }
    }

    if (debounceMs > 0) {
      setPendingZap({ channelId: targetId, fallbackIndex: index, fallbackChannel: rawChannel })
      zapTimerRef.current = window.setTimeout(() => {
        zapTimerRef.current = 0
        commit()
      }, debounceMs)
    } else {
      setPendingZap(null)
      commit()
    }
  }, [teardownAll, resolveUpToDateChannel, resolveLatestChannelByTarget, updateDisplayChannel, setPendingZap])

  const switchToPreviousChannel = useCallback(() => {
    const activeId = pendingZapRef.current
      ? (committedChannelRef.current.id ?? null)
      : (displayChannelRef.current.id ?? null)
    const targetId = resolvePreviousChannelTarget(
      activeId,
      confirmedHistoryRef.current.currentId,
      confirmedHistoryRef.current.previousId
    )
    if (targetId === null) return
    const list = channelsRef.current
    const targetIndex = list.findIndex(ch => ch.id === targetId)
    if (targetIndex < 0) return
    const target = list[targetIndex]
    if (!target) return
    const { channel: resolvedTarget, index: resolvedIndex } = resolveLatestChannelByTarget(targetId, targetIndex, target)
    switchToChannel(resolvedTarget, resolvedIndex, 0)
  }, [resolveLatestChannelByTarget, switchToChannel])

  const zapChannel = useCallback((delta: 1 | -1) => {
    const list = latestProps.current.channels || []
    if (list.length <= 1) return
    const nextIndex = (displayIndexRef.current + delta + list.length) % list.length
    const target = list[nextIndex]
    if (target) {
      switchToChannel(target, nextIndex, ZAP_DEBOUNCE_MS)
    }
  }, [switchToChannel])

  const handleManualRefresh = useCallback(() => {
    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0
    if (pendingZapRef.current) {
      setPendingZap(null)
      displayIndexRef.current = committedIndexRef.current
      setDisplayIndex(committedIndexRef.current)
      updateDisplayChannel(committedChannelRef.current)
    }
    setToolbar(false)
    setVisible(true)
    void startStreamRef.current(committedChannelRef.current, engineRef.current, {
      forceRefresh: true,
      resetAttempts: true
    })
  }, [setPendingZap, updateDisplayChannel])

  const handleToggleEngine = useCallback(() => {
    window.clearTimeout(zapTimerRef.current)
    zapTimerRef.current = 0
    if (pendingZapRef.current) {
      setPendingZap(null)
      displayIndexRef.current = committedIndexRef.current
      setDisplayIndex(committedIndexRef.current)
      updateDisplayChannel(committedChannelRef.current)
    }
    const nextEngine: LiveEngine = engineRef.current === 'mse' ? 'avplay' : 'mse'
    const currentChan = committedChannelRef.current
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
  }, [setPendingZap, updateDisplayChannel])

  const handlePause = useCallback(() => {
    pausedRef.current = true
    pausedAtRef.current = Date.now()
    playingRef.current = false
    bufferingRef.current = false
    healthyMediaSecRef.current = 0
    needsClockBaselineRef.current = true
    setIsPlaying(false)
    setBuffering(false)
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
      void startStreamRef.current(committedChannelRef.current, engineRef.current, {
        forceRefresh: true,
        resetAttempts: true
      })
      return
    }
    const pausedSince = pausedAtRef.current
    pausedRef.current = false
    pausedAtRef.current = null
    if (pausedSince !== null && Date.now() - pausedSince > PAUSE_STALE_MS) {
      void startStreamRef.current(committedChannelRef.current, engineRef.current, {
        forceRefresh: true,
        resetAttempts: true
      })
      return
    }
    const now = Date.now()
    lastClockAdvanceAtRef.current = now
    bufferingSinceRef.current = now
    phaseStartedAtRef.current = now
    needsClockBaselineRef.current = true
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
    setChannelScrollAnchor(null)
    setChannelPanelIndex(Math.max(0, Math.min(committedIndexRef.current, list.length - 1)))
    setChannelsOpen(true)
    setVisible(true)
  }, [])

  const overlayVisible = Boolean(visible || error || notice)
  const activeChannelIdForPrev = hasPendingZap
    ? (committedChannelRef.current.id ?? null)
    : (displayChannel.id ?? null)
  const previousChannelId = resolvePreviousChannelTarget(
    activeChannelIdForPrev,
    confirmedCurrentId,
    confirmedPreviousId
  )
  const previousChannel = previousChannelId !== null
    ? (channels.find(ch => ch.id === previousChannelId) || null)
    : null
  const toolbarButtonCount = 2 + (channels.length > 0 ? 1 : 0) + (previousChannel ? 1 : 0)
  const toolbarButtons = (overlayVisible || toolbar)
    ? [
        { id: 'refresh', label: `↻ ${t.liveRefresh}`, apply: handleManualRefresh },
        ...(channels.length > 0 ? [{ id: 'channels', label: t.liveChannels, apply: openChannelsList }] : []),
        { id: 'engine', label: `${t.liveEngine}: ${engine === 'mse' ? 'MSE' : 'AVPlay'}`, apply: handleToggleEngine },
        ...(previousChannel ? [{ id: 'prev-channel', label: `↩ ${t.livePreviousChannel}: ${previousChannel.title}`, apply: switchToPreviousChannel }] : [])
      ]
    : []
  const safeButtonIndex = Math.min(buttonIndex, Math.max(0, toolbarButtonCount - 1))

  const keydownRef = useRef<(event: KeyboardEvent) => void>(() => {})
  keydownRef.current = (event: KeyboardEvent) => {
    const key = event.keyCode

    if (key === KEY_CODES.CHANNEL_UP) {
      zapChannel(1)
    } else if (key === KEY_CODES.CHANNEL_DOWN) {
      zapChannel(-1)
    } else if (key === KEY_CODES.PRE_CH || key === KEY_CODES.ZERO) {
      switchToPreviousChannel()
    } else if (key === KEY_CODES.STOP) {
      leave()
    } else if (key === KEY_CODES.BACK || key === KEY_CODES.TIZEN_BACK || key === KEY_CODES.BACKSPACE) {
      if (channelsOpen) setChannelsOpen(false)
      else if (toolbar) setToolbar(false)
      else leave()
    } else if (key === KEY_CODES.PLAY_PAUSE || key === KEY_CODES.TIZEN_PLAY_PAUSE || key === 32) {
      if (pausedRef.current || errorRef.current) handleResume()
      else handlePause()
    } else if (key === KEY_CODES.PLAY) {
      handleResume()
    } else if (key === KEY_CODES.PAUSE) {
      handlePause()
    } else if (channelsOpen) {
      const minPanelIndex = previousChannel ? -1 : 0
      if (key === KEY_CODES.UP) {
        setChannelScrollAnchor(null)
        setChannelPanelIndex(prev => Math.max(minPanelIndex, prev - 1))
      } else if (key === KEY_CODES.DOWN) {
        setChannelScrollAnchor(null)
        setChannelPanelIndex(prev => Math.min(Math.max(0, channels.length - 1), prev + 1))
      } else if (key === KEY_CODES.ENTER) {
        if (channelPanelIndex === -1 && previousChannel) {
          switchToPreviousChannel()
        } else {
          const chosen = channels[channelPanelIndex]
          if (chosen) switchToChannel(chosen, channelPanelIndex, 0)
        }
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
        setButtonIndex(Math.max(0, Math.min(toolbarButtonCount - 1, safeButtonIndex + delta)))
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

  const clockText = overlayVisible ? formatClockTime(new Date(clockNow)) : ''
  const shouldWindowChannels = channelsOpen && channels.length > CHANNEL_PANEL_WINDOW_THRESHOLD
  const channelAnchor = channelScrollAnchor !== null ? channelScrollAnchor : channelPanelIndex
  const channelWindowEnd = shouldWindowChannels
    ? Math.min(channels.length, Math.max(0, channelAnchor - CHANNEL_PANEL_WINDOW_RADIUS) + CHANNEL_PANEL_WINDOW_RADIUS * 2 + 1)
    : channels.length
  const channelWindowStart = shouldWindowChannels
    ? Math.max(0, channelWindowEnd - (CHANNEL_PANEL_WINDOW_RADIUS * 2 + 1))
    : 0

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
                <h1 class="player-title">{displayChannel.title}</h1>
              </div>
              {displayChannel.currentTitle && (
                <div class="live-current-program">{displayChannel.currentTitle}</div>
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
          {previousChannel && (
            <button
              type="button"
              class={`player-panel-item live-prev-channel-item${channelPanelIndex === -1 ? ' selected focused' : ''}`}
              onClick={switchToPreviousChannel}
            >
              <span class="live-channel-num">↩</span>
              <span class="live-channel-label">{t.livePreviousChannel}: {previousChannel.title}</span>
            </button>
          )}
          <div
            class="player-panel-list"
            onScroll={shouldWindowChannels ? (e) => {
              const el = e.currentTarget
              if (el.clientHeight <= 0) return
              const approxCenter = Math.max(0, Math.min(channels.length - 1, Math.floor((el.scrollTop + el.clientHeight / 2) / CHANNEL_PANEL_ITEM_HEIGHT)))
              setChannelScrollAnchor(prev => (prev !== null && Math.abs(prev - approxCenter) < 3 ? prev : approxCenter))
            } : undefined}
          >
            {shouldWindowChannels && channelWindowStart > 0 && (
              <div
                key="channel-spacer-top"
                class="player-panel-spacer"
                aria-hidden="true"
                style={{ height: `${channelWindowStart * CHANNEL_PANEL_ITEM_HEIGHT}px`, flexShrink: 0 }}
              />
            )}
            {channels.slice(channelWindowStart, channelWindowEnd).map((channel, sliceIndex) => {
              const index = channelWindowStart + sliceIndex
              return (
                <button
                  type="button"
                  key={channel.id}
                  data-panel-index={index}
                  class={`player-panel-item${index === channelPanelIndex ? ' selected focused' : ''}${index === displayIndex ? ' live-channel-active' : ''}`}
                  onClick={() => switchToChannel(channel, index, 0)}
                >
                  <span class="live-channel-num">{index + 1}.</span>
                  <span class="live-channel-label">{channel.title}</span>
                </button>
              )
            })}
            {shouldWindowChannels && channelWindowEnd < channels.length && (
              <div
                key="channel-spacer-bottom"
                class="player-panel-spacer"
                aria-hidden="true"
                style={{ height: `${(channels.length - channelWindowEnd) * CHANNEL_PANEL_ITEM_HEIGHT}px`, flexShrink: 0 }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
