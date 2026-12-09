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

const MSE_UNSUPPORTED_MEDIA_DETAILS = new Set([
  'manifestIncompatibleCodecsError',
  'bufferAddCodecError'
])

function stripAc3DefaultParam(url: string): string {
  if (!url || !/ac3default=1/i.test(url)) return url
  return url
    .replace(/([?&])ac3default=1(&)?/gi, (_match, prefix: string, trailing: string | undefined) => {
      if (prefix === '?' && trailing) return '?'
      if (prefix === '&' && trailing) return '&'
      return ''
    })
    .replace(/[?&]$/, '')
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
  private displayMode: DisplayMode = 'letterbox'
  private durationSec = 0
  private currentTimeSec = 0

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
    this.isLive = Boolean(options?.isLive)
    this.suspended = false
    this.currentTimeSec = startSeconds > 0 ? startSeconds : 0
    this.setDisplayMode(this.displayMode)

    playerDiagnostic('vod-mse-load', { resume: startSeconds, paused })

    return new Promise<PreparedMedia>((resolve, reject) => {
      let settled = false
      let timer = 0
      let mediaRecoveries = 0
      let networkRecoveries = 0
      const began = Date.now()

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
        const wasSettled = settled
        if (!wasSettled) finish(error)
        this.close()
        this.events.onBuffering(false, 0)
        if (wasSettled) this.events.onError(error.message)
      }

      this.pendingCancel = () => finish(new Error('Playback cancelled'))
      armTimeout()

      this.events.onStage?.('connecting')
      this.events.onBuffering(true, 0)

      const hls = createTizenVodHls(startSeconds > 0 ? startSeconds : -1)
      this.hls = hls
      this.loaded = true

      const completePrepare = () => {
        if (!current() || settled) return
        const rawDur = this.video.duration
        this.durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : this.durationSec
        if (this.userPaused) {
          try { this.video.pause() } catch { /* ignore */ }
          setScreensaver(true)
          this.events.onPlaying(false)
        } else {
          this.video.play().catch(() => {})
          setScreensaver(false)
          this.events.onPlaying(true)
        }
        this.events.onBuffering(false, 100)
        finish(undefined, {
          duration: this.durationSec,
          tracks: [],
          live: this.isLive
        })
      }

      const onManifestParsed = () => {
        if (!current()) return
        if (!settled) {
          armTimeout()
          this.events.onStage?.('preparing')
        }
        if (!this.userPaused) {
          this.video.play().catch(() => {})
        }
      }

      const onLevelLoaded = (_event: string, data: { details?: { live?: boolean; totalduration?: number } }) => {
        if (!current()) return
        if (data?.details) {
          if (typeof data.details.live === 'boolean') {
            this.isLive = data.details.live
          }
          if (typeof data.details.totalduration === 'number' && Number.isFinite(data.details.totalduration) && data.details.totalduration > 0) {
            this.durationSec = data.details.totalduration
          }
        }
      }

      const onFragBuffered = () => {
        if (!current()) return
        if (!settled) {
          armTimeout()
          this.events.onStage?.('buffering')
        }
        if (this.video.paused && !this.userPaused) {
          this.video.play().catch(() => {})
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
            try {
              hls.recoverMediaError()
              return
            } catch {
              // Fall through to codec failure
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
        completePrepare()
      }

      const onLoadedMetadata = () => {
        if (!current()) return
        if (Number.isFinite(this.video.duration) && this.video.duration > 0) {
          this.durationSec = this.video.duration
        }
      }

      const onPlaying = () => {
        if (!current()) return
        if (this.userPaused) {
          try { this.video.pause() } catch { /* ignore */ }
          return
        }
        if (!settled) {
          completePrepare()
        } else {
          this.events.onBuffering(false, 100)
          this.events.onPlaying(true)
          setScreensaver(false)
        }
      }

      const onPause = () => {
        if (!current() || !settled) return
        setScreensaver(true)
        this.events.onPlaying(false)
      }

      const onWaiting = () => {
        if (!current() || this.userPaused) return
        this.events.onStage?.('buffering')
        this.events.onBuffering(true, 0)
      }

      const onTimeUpdate = () => {
        if (!current() || this.seeking) return
        const sec = this.video.currentTime
        if (!Number.isFinite(sec)) return
        this.currentTimeSec = sec
        this.events.onTime(sec)
      }

      const onEnded = () => {
        if (!current()) return
        this.events.onPlaying(false)
        setScreensaver(true)
        this.events.onEnded()
      }

      const onVideoError = () => {
        if (!current() || this.hls) return
        const code = this.video.error?.code || 0
        fail(new Error(code === 3 || code === 4 ? 'MSE_CODEC_UNSUPPORTED' : `MSE_MEDIA_ERR_${code}`))
      }

      hls.on(Hls.Events.MANIFEST_PARSED, onManifestParsed)
      hls.on(Hls.Events.LEVEL_LOADED, onLevelLoaded)
      hls.on(Hls.Events.FRAG_BUFFERED, onFragBuffered)
      hls.on(Hls.Events.ERROR, onHlsError)
      this.video.addEventListener('canplay', onCanPlay)
      this.video.addEventListener('loadedmetadata', onLoadedMetadata)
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
    this.userPaused = false
    this.video.play().catch(() => {})
    setScreensaver(false)
    this.events.onPlaying(true)
  }

  pause(): void {
    if (!this.loaded) return
    this.userPaused = true
    try { this.video.pause() } catch { /* ignore */ }
    setScreensaver(true)
    this.events.onPlaying(false)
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
        this.currentTimeSec = clamped
        this.events.onTime(clamped)
        resolve(true)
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
