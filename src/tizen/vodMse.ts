import { setScreensaver } from '../platform/tizen'
import { isDisplayMode, type DisplayMode } from '../storage'
import { canUseVodMseHls, createTizenVodHls, Hls } from '../player/mseHls'
import type { AVPlayLoadOptions, AVPlayTrack, PlayerEvents, PreparedMedia } from './avplay'
import { playerDiagnostic } from './diagnostics'

export interface VodMseLoadOptions extends AVPlayLoadOptions {
  /** Reject demuxed HLS4 streams because hls.light.mjs strips AudioTrackController. */
  isDemuxedHls4?: boolean
}

export interface SamsungPlayerSession {
  load: (
    url: string,
    startSeconds?: number,
    paused?: boolean,
    timeoutMs?: number,
    options?: VodMseLoadOptions
  ) => Promise<PreparedMedia>
  play: () => void
  pause: () => void
  seek: (seconds: number) => Promise<boolean>
  selectAudio: (index: number) => void
  selectSubtitle: (index: number | null) => void
  setDisplayMode: (mode: DisplayMode) => boolean
  getDisplayMode: () => DisplayMode
  suspend: () => void
  restore: () => boolean
  close: () => void
}

const SEEK_TIMEOUT_MS = 15000
const RESUME_TOLERANCE_SEC = 0.75
const SEEK_VERIFY_TOLERANCE_SEC = 1.5
const RESUME_CORRECTION_TIMEOUT_MS = 4000
const VIDEO_ERROR_RECOVERY_MS = 2500
const MEDIA_RECOVERY_TIMEOUT_MS = 4000
const POST_START_STALL_MS = 12000
const STALL_POLL_MS = 2000

const MSE_UNSUPPORTED_MEDIA_DETAILS = new Set([
  'manifestIncompatibleCodecsError',
  'bufferAddCodecError'
])

/** Remove only exact `ac3default=1` query parameter while preserving every other signed byte. */
export function stripAc3DefaultParam(url: string): string {
  if (!url) return url
  const hashIdx = url.indexOf('#')
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const queryIdx = base.indexOf('?')
  if (queryIdx < 0) return url
  const pathPart = base.slice(0, queryIdx)
  const queryPart = base.slice(queryIdx + 1)
  const kept = queryPart
    .split('&')
    .filter(segment => segment.toLowerCase() !== 'ac3default=1')
  if (kept.length === 0) return `${pathPart}${hash}`
  return `${pathPart}?${kept.join('&')}${hash}`
}

function rangeCovers(ranges: TimeRanges | null | undefined, seconds: number): boolean {
  if (!ranges || typeof ranges.length !== 'number') return false
  for (let i = 0; i < ranges.length; i++) {
    try {
      const start = ranges.start(i)
      const end = ranges.end(i)
      if (Number.isFinite(start) && Number.isFinite(end) && seconds >= start - 0.5 && seconds <= end + 0.5) {
        return true
      }
    } catch { /* ignore out-of-bounds */ }
  }
  return false
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  return 'name' in err && String((err as { name: unknown }).name) === 'AbortError'
}

export function displayModeToCssObjectFit(mode: DisplayMode | 'stretch' | 'zoom'): string {
  if (mode === 'fullscreen' || mode === 'stretch') return 'fill'
  if (mode === 'zoom') return 'cover'
  return 'contain'
}

/**
 * MSE / hls.js VOD playback adapter implementing the exact same lifecycle surface
 * as `SamsungAVPlayer` so `SamsungPlayerScreen` drives either engine seamlessly.
 *
 * IMPORTANT: Because the bundle uses `hls.light.mjs` (which omits AudioTrackController),
 * this adapter strictly plays muxed classic HLS streams (`urls.hls`, never `urls.hls4`,
 * and never `?ac3default=1`). Unsupported streams/codecs fail fast with
 * `MSE_UNSUPPORTED_STREAM` / `MSE_CODEC_UNSUPPORTED` so `SamsungPlayerScreen` falls
 * back to `SamsungAVPlayer` automatically.
 */
export class SamsungVodMsePlayer implements SamsungPlayerSession {
  private generation = 0
  private hls: Hls | null = null
  private listenerCleanup: (() => void) | null = null
  private pendingCancel: (() => void) | null = null
  private pendingSeekCancel: (() => void) | null = null
  private loaded = false
  private seeking = false
  private suspended = false
  private isLive = false
  private userPaused = false
  private ended = false
  private displayMode: DisplayMode = 'letterbox'
  private durationSec = 0
  private currentTimeSec = 0
  private pendingResumeSec = 0
  private stallTimer = 0
  private mediaRecoveryTimer = 0
  private resumeCorrectionTimer = 0
  private resumeSeekListenerCleanup: (() => void) | null = null
  private resetWatchdogClock: (() => void) | null = null
  private handleUserPlay: (() => void) | null = null
  private handleUserPause: (() => void) | null = null

  constructor(private video: HTMLVideoElement, private events: PlayerEvents) {}

  getDisplayMode(): DisplayMode {
    return this.displayMode
  }

  setDisplayMode(mode: DisplayMode): boolean {
    const resolved: DisplayMode = isDisplayMode(mode) ? mode : 'letterbox'
    this.displayMode = resolved
    try {
      this.video.style.objectFit = displayModeToCssObjectFit(resolved)
      return true
    } catch {
      return false
    }
  }

  getDuration(): number {
    if (Number.isFinite(this.video.duration) && this.video.duration > 0) {
      return this.video.duration
    }
    return this.durationSec
  }

  getCurrentTime(): number {
    if (Number.isFinite(this.video.currentTime) && this.video.currentTime >= 0) {
      return this.video.currentTime
    }
    return this.currentTimeSec
  }

  getAudioTracks(): AVPlayTrack[] {
    return []
  }

  getSubtitleTracks(): AVPlayTrack[] {
    return []
  }

  isSuspended(): boolean {
    return this.suspended
  }

  openAndPlay(
    url: string,
    startSeconds = 0,
    paused = false,
    timeoutMs = 30000,
    options?: VodMseLoadOptions
  ): Promise<PreparedMedia> {
    return this.load(url, startSeconds, paused, timeoutMs, options)
  }

  load(
    url: string,
    startSeconds = 0,
    paused = false,
    timeoutMs = 30000,
    options?: VodMseLoadOptions
  ): Promise<PreparedMedia> {
    this.close()
    const cleanUrl = stripAc3DefaultParam((url || '').trim())
    if (options?.isDemuxedHls4 || !canUseVodMseHls(cleanUrl)) {
      return Promise.reject(new Error('MSE_UNSUPPORTED_STREAM'))
    }

    const generation = this.generation
    const current = () => generation === this.generation
    const hardTimeoutMs = options?.hardTimeoutMs ?? 90000
    this.userPaused = Boolean(paused)
    this.ended = false
    this.isLive = Boolean(options?.isLive)
    this.suspended = false
    this.pendingResumeSec = !this.isLive && startSeconds > 0 ? startSeconds : 0
    this.currentTimeSec = startSeconds > 0 ? startSeconds : 0
    this.setDisplayMode(this.displayMode)

    playerDiagnostic('vod-mse-load', { resume: startSeconds, paused })

    return new Promise<PreparedMedia>((resolve, reject) => {
      let settled = false
      let mediaReady = false
      let prepareStarting = false
      let sawPlayingEvent = false
      let sawClockAdvance = false
      let startupBaselineTime = -1
      let awaitingResumeConfirm = false
      let sawResumePlaying = false
      let sawResumeAdvance = false
      let resumeBaselineTime = -1
      let timer = 0
      let mediaRecoveries = 0
      let networkRecoveries = 0
      let resumeCorrectionAttempted = false
      let resumeCorrectionInFlight = false
      let lastClockAdvanceAt = Date.now()
      let lastObservedTime = -1
      let stallRecoveries = 0
      const began = Date.now()

      const clampTarget = (sec: number): number => {
        const dur = this.getDuration()
        return dur > 1 ? Math.max(0, Math.min(sec, dur - 1)) : Math.max(0, sec)
      }

      const stopStallWatchdog = () => {
        window.clearInterval(this.stallTimer)
        this.stallTimer = 0
      }

      const clearMediaRecovery = () => {
        window.clearTimeout(this.mediaRecoveryTimer)
        this.mediaRecoveryTimer = 0
      }

      const armMediaRecovery = (ms: number) => {
        clearMediaRecovery()
        this.mediaRecoveryTimer = window.setTimeout(() => {
          this.mediaRecoveryTimer = 0
          if (current() && !this.userPaused && !this.suspended && !this.ended && !document.hidden) {
            fail(new Error('MSE_CODEC_UNSUPPORTED'))
          }
        }, ms)
      }

      const clearResumeCorrection = () => {
        window.clearTimeout(this.resumeCorrectionTimer)
        this.resumeCorrectionTimer = 0
        if (this.resumeSeekListenerCleanup) {
          this.resumeSeekListenerCleanup()
          this.resumeSeekListenerCleanup = null
        }
        resumeCorrectionInFlight = false
      }

      const armTimeout = () => {
        window.clearTimeout(timer)
        const remaining = Math.max(1, Math.min(timeoutMs, hardTimeoutMs - (Date.now() - began)))
        timer = window.setTimeout(() => fail(new Error('MSE_TIMEOUT')), remaining)
      }

      const finish = (error?: Error, media?: PreparedMedia) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        this.pendingCancel = null
        if (error) reject(error)
        else resolve(media!)
      }

      const fail = (error: Error) => {
        if (!current()) return
        clearMediaRecovery()
        clearResumeCorrection()
        const wasSettled = settled
        if (!wasSettled) finish(error)
        this.close()
        this.events.onBuffering(false, 0)
        if (wasSettled) this.events.onError(error.message)
      }

      this.resetWatchdogClock = () => {
        lastClockAdvanceAt = Date.now()
        if (Number.isFinite(this.video.currentTime)) {
          lastObservedTime = this.video.currentTime
        }
        if (settled && !this.userPaused && !this.ended) {
          startStallWatchdog()
        }
      }

      const completeResumeConfirm = () => {
        if (!current() || !awaitingResumeConfirm || this.userPaused || this.ended) return
        awaitingResumeConfirm = false
        sawResumePlaying = false
        sawResumeAdvance = false
        resumeBaselineTime = -1
        lastClockAdvanceAt = Date.now()
        if (Number.isFinite(this.video.currentTime)) {
          lastObservedTime = this.video.currentTime
        }
        setScreensaver(false)
        this.events.onBuffering(false, 100)
        this.events.onPlaying(true)
        startStallWatchdog()
      }

      const startStallWatchdog = () => {
        if (this.stallTimer || this.ended) return
        lastClockAdvanceAt = Date.now()
        this.stallTimer = window.setInterval(() => {
          if (!current() || !this.loaded || this.ended) {
            stopStallWatchdog()
            return
          }
          // Only suspend watchdog on explicit user pause, seek, suspend, or backgrounding —
          // never let a technical pause (e.g. inside recoverMediaError) disable stall detection.
          if (!settled || this.userPaused || this.seeking || this.suspended || document.hidden) {
            lastClockAdvanceAt = Date.now()
            return
          }
          const ct = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
          if (lastObservedTime < 0) {
            lastObservedTime = ct
            return
          }
          if (Math.abs(ct - lastObservedTime) > 0.05) {
            lastObservedTime = ct
            lastClockAdvanceAt = Date.now()
            stallRecoveries = 0
            clearMediaRecovery()
            if (
              awaitingResumeConfirm &&
              !this.video.seeking &&
              resumeBaselineTime >= 0 &&
              Math.abs(ct - resumeBaselineTime) > 0.05
            ) {
              sawResumeAdvance = true
              if (sawResumePlaying) {
                completeResumeConfirm()
              }
            }
            return
          }
          if (Date.now() - lastClockAdvanceAt >= POST_START_STALL_MS) {
            if (stallRecoveries < 1 && this.hls) {
              stallRecoveries += 1
              lastClockAdvanceAt = Date.now()
              armMediaRecovery(MEDIA_RECOVERY_TIMEOUT_MS)
              try {
                this.hls.recoverMediaError()
                return
              } catch {
                clearMediaRecovery()
              }
            }
            fail(new Error('MSE_CODEC_UNSUPPORTED'))
          }
        }, STALL_POLL_MS)
      }

      const verifyOrCorrectResume = () => {
        // Never clear pendingResumeSec or trust intermediate currentTime while video.seeking is true!
        if (
          !current() ||
          this.pendingResumeSec <= 0 ||
          this.isLive ||
          resumeCorrectionInFlight ||
          this.seeking ||
          this.video.seeking
        ) {
          return
        }
        const target = clampTarget(this.pendingResumeSec)
        const actual = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
        if (Math.abs(actual - target) <= RESUME_TOLERANCE_SEC) {
          this.pendingResumeSec = 0
          this.currentTimeSec = actual
          if (startupBaselineTime < 0) startupBaselineTime = actual
          this.events.onTime(actual)
          return
        }
        const canSeekTarget = rangeCovers(this.video.buffered, target) || rangeCovers(this.video.seekable, target)
        if (!resumeCorrectionAttempted && canSeekTarget) {
          resumeCorrectionAttempted = true
          resumeCorrectionInFlight = true
          this.events.onStage?.('resuming')
          let done = false
          const settleCorrection = () => {
            if (done) return
            done = true
            clearResumeCorrection()
            if (!current()) return
            const after = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
            this.pendingResumeSec = 0
            this.currentTimeSec = after
            startupBaselineTime = after
            if (Math.abs(after - target) > RESUME_TOLERANCE_SEC) {
              this.events.onWarning?.('MSE(resume): PositionMismatch')
            }
            this.events.onTime(after)
            if (!settled && !this.userPaused && sawPlayingEvent && sawClockAdvance) {
              finalizePlayingStart()
            }
          }
          this.video.addEventListener('seeked', settleCorrection)
          this.resumeSeekListenerCleanup = () => {
            this.video.removeEventListener('seeked', settleCorrection)
          }
          this.resumeCorrectionTimer = window.setTimeout(settleCorrection, RESUME_CORRECTION_TIMEOUT_MS)
          try {
            this.video.currentTime = target
          } catch {
            settleCorrection()
          }
          return
        }
        if (resumeCorrectionAttempted) {
          this.pendingResumeSec = 0
          this.currentTimeSec = actual
          if (startupBaselineTime < 0) startupBaselineTime = actual
          this.events.onWarning?.('MSE(resume): PositionMismatch')
          this.events.onTime(actual)
        }
      }

      this.pendingCancel = () => finish(new Error('Playback cancelled'))
      armTimeout()

      this.events.onStage?.('connecting')
      this.events.onBuffering(true, 0)

      const hls = createTizenVodHls(startSeconds > 0 ? startSeconds : -1)
      this.hls = hls
      this.loaded = true

      const finalizePausedStart = () => {
        if (!current() || settled) return
        const rawDur = this.video.duration
        this.durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : this.durationSec
        prepareStarting = false
        try { this.video.pause() } catch { /* ignore */ }
        setScreensaver(true)
        this.events.onPlaying(false)
        this.events.onBuffering(false, 100)
        finish(undefined, { duration: this.durationSec, tracks: [], live: this.isLive })
      }

      const finalizePlayingStart = () => {
        if (!current() || settled) return
        const rawDur = this.video.duration
        this.durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : this.durationSec
        if (this.userPaused) {
          finalizePausedStart()
          return
        }
        prepareStarting = false
        lastClockAdvanceAt = Date.now()
        lastObservedTime = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
        setScreensaver(false)
        this.events.onPlaying(true)
        this.events.onBuffering(false, 100)
        startStallWatchdog()
        finish(undefined, {
          duration: this.durationSec,
          tracks: [],
          live: this.isLive
        })
      }

      const completePrepare = (alreadyPlayingEvent = false) => {
        if (!current() || settled) return
        const rawDur = this.video.duration
        this.durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : this.durationSec
        verifyOrCorrectResume()
        if (this.userPaused || this.ended) {
          finalizePausedStart()
          return
        }
        if (alreadyPlayingEvent && sawClockAdvance && !resumeCorrectionInFlight) {
          finalizePlayingStart()
          return
        }
        if (prepareStarting) return
        if (startupBaselineTime < 0 && !this.video.seeking && Number.isFinite(this.video.currentTime)) {
          startupBaselineTime = this.video.currentTime
        }
        prepareStarting = true
        let playResult: Promise<void> | undefined
        try {
          playResult = this.video.play()
        } catch (err) {
          prepareStarting = false
          if (!isAbortError(err)) {
            setScreensaver(true)
            this.events.onPlaying(false)
            fail(new Error('MSE_CODEC_UNSUPPORTED'))
          }
          return
        }
        if (playResult && typeof playResult.then === 'function') {
          playResult.then(
            () => {
              prepareStarting = false
              if (!current() || settled) return
              // Do not emit onPlaying(true) on play() resolution alone; wait for
              // genuine 'playing' event + advancing media clock.
              if (sawPlayingEvent && sawClockAdvance && !resumeCorrectionInFlight) {
                finalizePlayingStart()
              }
            },
            (err: unknown) => {
              prepareStarting = false
              if (!current() || this.userPaused) return
              if (isAbortError(err)) return
              setScreensaver(true)
              this.events.onPlaying(false)
              fail(new Error('MSE_CODEC_UNSUPPORTED'))
            }
          )
        } else {
          prepareStarting = false
          if (sawPlayingEvent && sawClockAdvance && !resumeCorrectionInFlight) {
            finalizePlayingStart()
          }
        }
      }

      this.handleUserPlay = () => {
        if (!current() || !this.loaded || this.seeking) return
        if (!settled) {
          // If startup confirmation is already active (user has not paused), do NOT reset
          // sawPlayingEvent, startupBaselineTime, startup timer, or recovery counters.
          if (!this.userPaused) {
            if (sawPlayingEvent && sawClockAdvance && !resumeCorrectionInFlight) {
              finalizePlayingStart()
            } else if (mediaReady && !prepareStarting && !sawPlayingEvent && this.video.paused) {
              completePrepare(sawPlayingEvent)
            }
            return
          }
          this.userPaused = false
          this.ended = false
          const ct = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
          if (startupBaselineTime < 0 && !this.video.seeking) {
            startupBaselineTime = ct
          }
          if (mediaReady) {
            completePrepare(sawPlayingEvent)
          } else {
            let playResult: Promise<void> | undefined
            try {
              playResult = this.video.play()
            } catch (err) {
              if (!isAbortError(err)) {
                setScreensaver(true)
                this.events.onPlaying(false)
                fail(new Error('MSE_CODEC_UNSUPPORTED'))
              }
              return
            }
            if (playResult && typeof playResult.catch === 'function') {
              playResult.catch((err: unknown) => {
                if (!current() || this.userPaused || isAbortError(err)) return
                setScreensaver(true)
                this.events.onPlaying(false)
                fail(new Error('MSE_CODEC_UNSUPPORTED'))
              })
            }
          }
          return
        }
        // Already in active playing state (no user pause or end in between — including
        // during a technical pause inside recoverMediaError): idempotent no-op so
        // repeated play() never resets watchdog deadlines or stall recovery budget.
        if (!this.userPaused && !this.ended && !awaitingResumeConfirm) {
          startStallWatchdog()
          return
        }
        // Resume confirmation already in progress (user has not paused in between):
        // NEVER clear sawResumePlaying, reset resumeBaselineTime, extend lastClockAdvanceAt,
        // or reset stallRecoveries!
        if (awaitingResumeConfirm && !this.userPaused) {
          if (sawResumePlaying && sawResumeAdvance) {
            completeResumeConfirm()
          }
          return
        }
        this.userPaused = false
        this.ended = false
        const ct = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
        // Post-settle resume (e.g. after load(..., paused=true), user pause, or ended):
        // unify with startup verification — require 'playing' + advancing clock and
        // keep stall watchdog armed so a frozen resume recovers/falls back instead of hanging.
        awaitingResumeConfirm = true
        sawResumePlaying = false
        sawResumeAdvance = false
        resumeBaselineTime = ct
        lastObservedTime = ct
        lastClockAdvanceAt = Date.now()
        stallRecoveries = 0
        startStallWatchdog()
        let playResult: Promise<void> | undefined
        try {
          playResult = this.video.play()
        } catch (err) {
          awaitingResumeConfirm = false
          if (!isAbortError(err)) {
            setScreensaver(true)
            this.events.onPlaying(false)
            fail(new Error('MSE_CODEC_UNSUPPORTED'))
          }
          return
        }
        if (playResult && typeof playResult.then === 'function') {
          playResult.then(
            () => {
              if (!current() || this.userPaused) return
              if (awaitingResumeConfirm && sawResumePlaying && sawResumeAdvance) {
                completeResumeConfirm()
              }
            },
            (err: unknown) => {
              awaitingResumeConfirm = false
              if (!current() || this.userPaused || isAbortError(err)) return
              setScreensaver(true)
              this.events.onPlaying(false)
              fail(new Error('MSE_CODEC_UNSUPPORTED'))
            }
          )
        }
      }

      this.handleUserPause = () => {
        if (!current() || !this.loaded) return
        this.userPaused = true
        clearMediaRecovery()
        awaitingResumeConfirm = false
        sawResumePlaying = false
        sawResumeAdvance = false
        resumeBaselineTime = -1
        try { this.video.pause() } catch { /* ignore */ }
        setScreensaver(true)
        this.events.onPlaying(false)
        // Explicit user Pause once media is ready settles initial preparation in paused state
        // and cancels the startup timeout so MSE_TIMEOUT cannot fire 30s later.
        if (!settled && mediaReady) {
          finalizePausedStart()
        }
      }

      const onManifestParsed = () => {
        if (!current()) return
        if (!settled) {
          armTimeout()
          this.events.onStage?.('preparing')
        }
        if (!this.userPaused && !this.ended) {
          const p = this.video.play()
          if (p && typeof p.catch === 'function') {
            p.catch((err: unknown) => {
              if (!current() || this.userPaused || this.ended || isAbortError(err)) return
              if (!settled && !prepareStarting) {
                setScreensaver(true)
                this.events.onPlaying(false)
                fail(new Error('MSE_CODEC_UNSUPPORTED'))
              }
            })
          }
        }
      }

      const onLevelLoaded = (_event: string, data: { details?: { live?: boolean; totalduration?: number } }) => {
        if (!current()) return
        if (data?.details) {
          if (typeof data.details.live === 'boolean') {
            this.isLive = data.details.live
            if (this.isLive) this.pendingResumeSec = 0
          }
          if (typeof data.details.totalduration === 'number' && Number.isFinite(data.details.totalduration) && data.details.totalduration > 0) {
            this.durationSec = data.details.totalduration
          }
        }
      }

      const onFragBuffered = () => {
        if (!current()) return
        mediaReady = true
        if (!settled) {
          armTimeout()
          this.events.onStage?.('buffering')
        }
        verifyOrCorrectResume()
        // Never autoplay on fragment load while user-paused or stopped after movie ended
        // (e.g. REWIND after ended triggers a back-buffer segment reload).
        if (this.video.paused && !this.userPaused && !this.ended && !prepareStarting) {
          const p = this.video.play()
          if (p && typeof p.catch === 'function') p.catch(() => {})
        }
        if (!settled && this.userPaused) {
          completePrepare()
        }
      }

      const onHlsError = (
        _event: string,
        data: { fatal?: boolean; type?: string; details?: string }
      ) => {
        if (!current() || !data?.fatal) return
        const details = data.details || data.type || 'FatalError'
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (MSE_UNSUPPORTED_MEDIA_DETAILS.has(details)) {
            fail(new Error('MSE_CODEC_UNSUPPORTED'))
            return
          }
          if (mediaRecoveries < 1) {
            mediaRecoveries += 1
            armMediaRecovery(MEDIA_RECOVERY_TIMEOUT_MS)
            try {
              hls.recoverMediaError()
              return
            } catch {
              clearMediaRecovery()
            }
          }
          fail(new Error('MSE_CODEC_UNSUPPORTED'))
          return
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (settled && networkRecoveries < 1) {
            networkRecoveries += 1
            try {
              hls.startLoad()
              return
            } catch {
              // Fall through to network failure
            }
          }
          fail(new Error(`MSE_NETWORK: ${details}`))
          return
        }
        fail(new Error('MSE_CODEC_UNSUPPORTED'))
      }

      const onCanPlay = () => {
        if (!current()) return
        mediaReady = true
        verifyOrCorrectResume()
        completePrepare()
      }

      const onLoadedMetadata = () => {
        if (!current()) return
        if (Number.isFinite(this.video.duration) && this.video.duration > 0) {
          this.durationSec = this.video.duration
        }
        verifyOrCorrectResume()
      }

      const onSeeked = () => {
        if (!current() || this.seeking || resumeCorrectionInFlight) return
        if (this.pendingResumeSec > 0 && !this.isLive) {
          verifyOrCorrectResume()
        }
      }

      const onPlaying = () => {
        if (!current()) return
        mediaReady = true
        if (this.userPaused || this.ended) {
          try { this.video.pause() } catch { /* ignore */ }
          return
        }
        sawPlayingEvent = true
        if (!settled && startupBaselineTime < 0 && !this.video.seeking && Number.isFinite(this.video.currentTime)) {
          startupBaselineTime = this.video.currentTime
        }
        verifyOrCorrectResume()
        if (!settled) {
          if (sawClockAdvance && !resumeCorrectionInFlight) {
            prepareStarting = false
            finalizePlayingStart()
          }
        } else if (awaitingResumeConfirm) {
          sawResumePlaying = true
          if (sawResumeAdvance) {
            completeResumeConfirm()
          }
        } else {
          // Do NOT reset lastClockAdvanceAt or clearMediaRecovery here: only real
          // media clock progress confirms recovery so waiting/playing pairs cannot hide a stall.
          this.events.onBuffering(false, 100)
          this.events.onPlaying(true)
          setScreensaver(false)
          startStallWatchdog()
        }
      }

      const onPause = () => {
        if (!current() || !settled) return
        if (!this.userPaused && !this.suspended && !this.ended && !document.hidden) {
          // Technical pause (e.g. during hls.recoverMediaError detach/reattach); keep watchdog armed.
          return
        }
        setScreensaver(true)
        this.events.onPlaying(false)
      }

      const onWaiting = () => {
        if (!current() || this.userPaused || this.ended) return
        this.events.onStage?.('buffering')
        this.events.onBuffering(true, 0)
      }

      const onTimeUpdate = () => {
        if (!current() || this.seeking || resumeCorrectionInFlight) return
        const sec = this.video.currentTime
        if (!Number.isFinite(sec)) return
        // Ignore unstable intermediate positions while a startup resume seek is still in progress.
        if (this.pendingResumeSec > 0 && !this.isLive && this.video.seeking) {
          return
        }
        if (lastObservedTime >= 0 && Math.abs(sec - lastObservedTime) > 0.05) {
          clearMediaRecovery()
          lastClockAdvanceAt = Date.now()
          stallRecoveries = 0
        }
        if (awaitingResumeConfirm && !this.video.seeking && !this.userPaused) {
          if (resumeBaselineTime < 0) {
            resumeBaselineTime = sec
          } else if (Math.abs(sec - resumeBaselineTime) > 0.05) {
            sawResumeAdvance = true
            if (sawResumePlaying) {
              completeResumeConfirm()
            }
          }
        }
        if (!settled && !this.video.seeking) {
          if (startupBaselineTime < 0) {
            if (startSeconds <= 0 && sec > 0.05) {
              startupBaselineTime = 0
              sawClockAdvance = true
            } else {
              startupBaselineTime = sec
            }
          } else if (sec > startupBaselineTime + 0.05) {
            sawClockAdvance = true
          }
        }
        lastObservedTime = sec
        if (this.pendingResumeSec > 0 && !this.isLive) {
          const target = clampTarget(this.pendingResumeSec)
          if (Math.abs(sec - target) <= RESUME_TOLERANCE_SEC) {
            this.pendingResumeSec = 0
            this.currentTimeSec = sec
            this.events.onTime(sec)
            if (!settled && !this.userPaused && sawPlayingEvent && sawClockAdvance) {
              finalizePlayingStart()
            }
            return
          }
          verifyOrCorrectResume()
          if (this.pendingResumeSec > 0) {
            // Suppress early startup 0s ticks until resume position is verified.
            if (sec < 2) return
            // Playback genuinely advanced from start without seeking — accept real clock and warn.
            this.pendingResumeSec = 0
            this.currentTimeSec = sec
            this.events.onWarning?.('MSE(resume): PositionMismatch')
            this.events.onTime(sec)
          }
          if (!settled && !this.userPaused && sawPlayingEvent && sawClockAdvance && !resumeCorrectionInFlight) {
            finalizePlayingStart()
          }
          return
        }
        this.currentTimeSec = sec
        this.events.onTime(sec)
        if (!settled && !this.userPaused && sawPlayingEvent && sawClockAdvance) {
          finalizePlayingStart()
        }
      }

      const onEnded = () => {
        if (!current()) return
        this.ended = true
        stopStallWatchdog()
        clearMediaRecovery()
        awaitingResumeConfirm = false
        sawResumePlaying = false
        sawResumeAdvance = false
        resumeBaselineTime = -1
        this.events.onPlaying(false)
        setScreensaver(true)
        this.events.onEnded()
      }

      const onVideoError = () => {
        if (!current()) return
        const code = this.video.error?.code || 0
        if (code === 1) return // MEDIA_ERR_ABORTED during teardown/pause
        if (code === 3 || code === 4) {
          if (this.hls && mediaRecoveries < 1) {
            mediaRecoveries += 1
            armMediaRecovery(VIDEO_ERROR_RECOVERY_MS)
            try {
              this.hls.recoverMediaError()
              return
            } catch {
              clearMediaRecovery()
            }
          }
          fail(new Error('MSE_CODEC_UNSUPPORTED'))
          return
        }
        fail(new Error(`MSE_NETWORK: MEDIA_ERR_${code}`))
      }

      hls.on(Hls.Events.MANIFEST_PARSED, onManifestParsed)
      hls.on(Hls.Events.LEVEL_LOADED, onLevelLoaded)
      hls.on(Hls.Events.FRAG_BUFFERED, onFragBuffered)
      hls.on(Hls.Events.ERROR, onHlsError)
      this.video.addEventListener('canplay', onCanPlay)
      this.video.addEventListener('loadedmetadata', onLoadedMetadata)
      this.video.addEventListener('seeked', onSeeked)
      this.video.addEventListener('playing', onPlaying)
      this.video.addEventListener('pause', onPause)
      this.video.addEventListener('waiting', onWaiting)
      this.video.addEventListener('timeupdate', onTimeUpdate)
      this.video.addEventListener('ended', onEnded)
      this.video.addEventListener('error', onVideoError)

      this.listenerCleanup = () => {
        hls.off(Hls.Events.MANIFEST_PARSED, onManifestParsed)
        hls.off(Hls.Events.LEVEL_LOADED, onLevelLoaded)
        hls.off(Hls.Events.FRAG_BUFFERED, onFragBuffered)
        hls.off(Hls.Events.ERROR, onHlsError)
        this.video.removeEventListener('canplay', onCanPlay)
        this.video.removeEventListener('loadedmetadata', onLoadedMetadata)
        this.video.removeEventListener('seeked', onSeeked)
        this.video.removeEventListener('playing', onPlaying)
        this.video.removeEventListener('pause', onPause)
        this.video.removeEventListener('waiting', onWaiting)
        this.video.removeEventListener('timeupdate', onTimeUpdate)
        this.video.removeEventListener('ended', onEnded)
        this.video.removeEventListener('error', onVideoError)
      }

      try {
        this.video.removeAttribute('src')
        hls.attachMedia(this.video)
        hls.loadSource(cleanUrl)
      } catch (err) {
        fail(err instanceof Error ? err : new Error('MSE_CODEC_UNSUPPORTED'))
      }
    })
  }

  togglePlay(): void {
    if (this.userPaused || this.video.paused) {
      this.play()
    } else {
      this.pause()
    }
  }

  play(): void {
    if (!this.loaded || this.seeking) return
    if (this.handleUserPlay) {
      this.handleUserPlay()
    }
  }

  pause(): void {
    if (!this.loaded) return
    if (this.handleUserPause) {
      this.handleUserPause()
    } else {
      this.userPaused = true
      try { this.video.pause() } catch { /* ignore */ }
      setScreensaver(true)
      this.events.onPlaying(false)
    }
  }

  suspend(): void {
    if (this.suspended) return
    this.suspended = true
    this.teardownMedia()
    this.events.onPlaying(false)
    setScreensaver(true)
  }

  restore(): boolean {
    if (!this.suspended) return true
    this.suspended = false
    // Returning false signals SamsungPlayerScreen to reload cleanly at the saved position
    // after the HW decoder was released during document.hidden.
    return false
  }

  resumeFromSuspend(): boolean {
    return this.restore()
  }

  seek(seconds: number): Promise<boolean> {
    if (!this.loaded || this.seeking) return Promise.resolve(false)
    const duration = this.getDuration()
    if (this.isLive || !Number.isFinite(duration) || duration <= 0) {
      return Promise.reject(new Error('Перемотка прямого эфира недоступна'))
    }
    if (!Number.isFinite(seconds)) {
      return Promise.reject(new Error('MSE(seek): InvalidSeekTime'))
    }
    const clamped = Math.max(0, Math.min(seconds, Math.max(0, duration - 1)))
    const generation = this.generation
    // Preserve this.ended across seek/rewind so seeking while stopped after end
    // never re-arms the stall watchdog until an explicit play() or fresh load().
    this.pendingResumeSec = 0
    this.seeking = true

    return new Promise<boolean>((resolve, reject) => {
      let settled = false
      let timer = 0

      const cleanup = () => {
        window.clearTimeout(timer)
        this.video.removeEventListener('seeked', onSeeked)
      }

      const cancelSeek = () => {
        if (settled) return
        settled = true
        cleanup()
        if (this.pendingSeekCancel === cancelSeek) this.pendingSeekCancel = null
        if (generation === this.generation) this.seeking = false
        resolve(false)
      }

      const onSeeked = () => {
        if (settled) return
        settled = true
        cleanup()
        if (this.pendingSeekCancel === cancelSeek) this.pendingSeekCancel = null
        if (generation !== this.generation) {
          resolve(false)
          return
        }
        this.seeking = false
        this.resetWatchdogClock?.()
        const actual = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0
        this.currentTimeSec = actual
        this.events.onTime(actual)
        if (Math.abs(actual - clamped) <= SEEK_VERIFY_TOLERANCE_SEC) {
          resolve(true)
        } else {
          this.events.onWarning?.('MSE(seek): PositionMismatch')
          resolve(false)
        }
      }

      this.pendingSeekCancel = cancelSeek
      timer = window.setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        if (this.pendingSeekCancel === cancelSeek) this.pendingSeekCancel = null
        if (generation !== this.generation) {
          resolve(false)
          return
        }
        this.seeking = false
        reject(new Error('MSE(seek): SeekTimeout'))
      }, SEEK_TIMEOUT_MS)

      this.video.addEventListener('seeked', onSeeked)
      try {
        const alreadyAtTarget = Math.abs(this.video.currentTime - clamped) < 0.05
        this.video.currentTime = clamped
        if (alreadyAtTarget) {
          onSeeked()
        }
      } catch (err) {
        if (!settled) {
          settled = true
          cleanup()
          if (this.pendingSeekCancel === cancelSeek) this.pendingSeekCancel = null
          this.seeking = false
          reject(err instanceof Error ? err : new Error('MSE(seek): Failed'))
        }
      }
    })
  }

  selectAudio(_index: number): void {
    throw new Error('MSE_AUDIO_RELOAD_REQUIRED')
  }

  selectSubtitle(_index: number | null): void {
    // External SRT/VTT subtitles are rendered via DOM overlay in SamsungPlayerScreen.
  }

  private teardownMedia(): void {
    this.generation++
    window.clearInterval(this.stallTimer)
    this.stallTimer = 0
    window.clearTimeout(this.mediaRecoveryTimer)
    this.mediaRecoveryTimer = 0
    window.clearTimeout(this.resumeCorrectionTimer)
    this.resumeCorrectionTimer = 0
    this.resetWatchdogClock = null
    this.handleUserPlay = null
    this.handleUserPause = null
    this.ended = false
    if (this.resumeSeekListenerCleanup) {
      this.resumeSeekListenerCleanup()
      this.resumeSeekListenerCleanup = null
    }
    this.pendingResumeSec = 0
    this.pendingSeekCancel?.()
    this.pendingSeekCancel = null
    this.pendingCancel?.()
    this.pendingCancel = null
    this.seeking = false
    if (this.listenerCleanup) {
      this.listenerCleanup()
      this.listenerCleanup = null
    }
    if (this.hls) {
      try { this.hls.destroy() } catch { /* ignore */ }
      this.hls = null
    }
    try { this.video.pause() } catch { /* ignore */ }
    this.video.removeAttribute('src')
    try { this.video.load() } catch { /* ignore */ }
    this.loaded = false
  }

  close(): void {
    this.teardownMedia()
    this.suspended = false
    this.isLive = false
    this.userPaused = false
    setScreensaver(true)
  }
}
