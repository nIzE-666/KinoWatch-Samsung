import { setScreensaver } from '../platform/tizen'
import { playerDiagnostic, probeManifest } from './diagnostics'

export type AVPlayState = 'NONE' | 'IDLE' | 'READY' | 'PLAYING' | 'PAUSED'
export interface AVPlayTrack { type: 'VIDEO' | 'AUDIO' | 'TEXT'; index: number; extra_info: string }
export interface AVPlayListener {
  onbufferingstart: () => void
  onbufferingprogress: (percent: number) => void
  onbufferingcomplete: () => void
  oncurrentplaytime: (milliseconds: number) => void
  onstreamcompleted: () => void
  onerror: (error: string) => void
  onevent?: (event: string, data: string) => void
}
export interface AVPlayApi {
  open: (url: string) => void
  close: () => void
  getState: () => AVPlayState
  setDisplayRect: (x: number, y: number, width: number, height: number) => void
  setDisplayMethod: (mode: string) => void
  setListener: (listener: AVPlayListener) => void
  prepareAsync: (success: () => void, failure: (error: unknown) => void) => void
  play: () => void
  pause: () => void
  stop: () => void
  suspend?: () => void
  restore?: () => void
  seekTo: (milliseconds: number, success: () => void, failure: (error: unknown) => void) => void
  getDuration: () => number
  getCurrentTime: () => number
  getTotalTrackInfo: () => AVPlayTrack[]
  setSelectTrack: (type: 'AUDIO' | 'TEXT', index: number) => void
  setSilentSubtitle: (silent: boolean) => void
  getStreamingProperty: (property: string) => string
  setStreamingProperty?: (property: string, value: string) => void
  setBufferingParam?: (option: string, unit: string, amount: number) => void
  setTimeoutForBuffering?: (seconds: number) => void
}
export interface AVPlayLoadOptions {
  isLive?: boolean
  hardTimeoutMs?: number
  bufferForPlaySec?: number
  bufferForResumeSec?: number
  bufferingTimeoutSec?: number
  adaptiveInfo?: string
  userAgent?: string
}
export interface PlayerEvents {
  onTime: (seconds: number) => void
  onBuffering: (buffering: boolean, percent: number) => void
  onPlaying: (playing: boolean) => void
  onEnded: () => void
  onError: (message: string) => void
  onHttpError?: (status: number) => void
}
export interface PreparedMedia { duration: number; tracks: AVPlayTrack[]; live: boolean }

/** Extract hostname safely without throwing on malformed or empty URLs. */
export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** Do not propagate signed media URLs or firmware error payloads into the UI. */
function playerError(error: unknown): Error {
  const code = typeof error === 'string' && /^[\w_]{1,80}$/.test(error)
    ? error : error instanceof Error ? error.name : 'UnknownError'
  return new Error(`AVPlay: ${code}`)
}

/** All AVPlay positions are milliseconds; the app uses seconds. */
export class SamsungAVPlayer {
  private generation = 0
  private pendingCancel: (() => void) | null = null
  private seeking = false
  private loaded = false
  private suspended = false
  private isLive = false

  constructor(private api: AVPlayApi, private events: PlayerEvents) {}

  load(url: string, startSeconds = 0, paused = false, timeoutMs = 30000, options?: AVPlayLoadOptions): Promise<PreparedMedia> {
    playerDiagnostic('load', { host: safeHostname(url), kind: /\.m3u8/i.test(url) ? 'hls' : /\.mp4/i.test(url) ? 'mp4' : 'other', resume: startSeconds, paused, live: Boolean(options?.isLive) })
    this.close()
    this.isLive = Boolean(options?.isLive)
    const generation = this.generation
    const current = () => generation === this.generation
    const hardTimeoutMs = options?.hardTimeoutMs ?? 120000
    return new Promise((resolve, reject) => {
      let settled = false
      let receivedTime = false
      let seekOnFirstTime: (() => void) | null = null
      let timer = 0
      const began = Date.now()
      const armTimeout = () => {
        window.clearTimeout(timer)
        // A hard cap still prevents an endless preparation loop.
        const remaining = Math.max(1, Math.min(timeoutMs, hardTimeoutMs - (Date.now() - began)))
        timer = window.setTimeout(() => fail('PrepareTimeout'), remaining)
      }
      const finish = (error?: Error, media?: PreparedMedia) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        this.pendingCancel = null
        if (error) reject(error)
        else resolve(media!)
      }
      this.pendingCancel = () => finish(new Error('Playback cancelled'))
      const fail = (error: unknown) => {
        if (!current()) return
        const safe = playerError(error)
        playerDiagnostic('error', { code: safe.message, state: this.api.getState() })
        if (!settled) finish(safe)
        this.close()
        this.events.onBuffering(false, 0)
        this.events.onError(safe.message)
      }
      armTimeout()
      try {
        if (!/^https?:\/\//i.test(url)) throw new Error('InvalidURL')
        void probeManifest(url)
        this.api.open(url)
        playerDiagnostic('opened', { state: this.api.getState() })
        this.loaded = true
        if (options && this.api.getState() === 'IDLE') {
          // Apply optional buffering/adaptive properties strictly in IDLE.
          // Never call setStreamingProperty('IS_LIVE', ...) or append |COMPONENT=HLS.
          if (options.bufferForPlaySec !== undefined && typeof this.api.setBufferingParam === 'function') {
            try { this.api.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', options.bufferForPlaySec) } catch { /* optional */ }
          }
          if (options.bufferForResumeSec !== undefined && typeof this.api.setBufferingParam === 'function') {
            try { this.api.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', options.bufferForResumeSec) } catch { /* optional */ }
          }
          if (options.bufferingTimeoutSec !== undefined && typeof this.api.setTimeoutForBuffering === 'function') {
            try { this.api.setTimeoutForBuffering(options.bufferingTimeoutSec) } catch { /* optional */ }
          }
          if (options.adaptiveInfo && typeof this.api.setStreamingProperty === 'function') {
            try { this.api.setStreamingProperty('ADAPTIVE_INFO', options.adaptiveInfo) } catch { /* optional */ }
          }
          if (options.userAgent && typeof this.api.setStreamingProperty === 'function') {
            try { this.api.setStreamingProperty('USER_AGENT', options.userAgent) } catch { /* optional */ }
          }
        }
        this.api.setDisplayRect(0, 0, 1920, 1080)
        this.api.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX')
        this.api.setListener({
          onbufferingstart: () => { if (current()) { playerDiagnostic('buffer-start'); this.events.onBuffering(true, 0) } },
          onbufferingprogress: percent => { if (current()) {
            if (!settled && percent > 0) armTimeout()
            if (percent % 25 === 0 || percent === 99) playerDiagnostic('buffer', { percent })
            this.events.onBuffering(true, percent)
          } },
          onbufferingcomplete: () => { if (current()) { playerDiagnostic('buffer-done'); this.events.onBuffering(false, 100) } },
          oncurrentplaytime: time => { if (current()) {
            if (!receivedTime && time > 0) {
              receivedTime = true
              playerDiagnostic('first-time', { resume: time / 1000 })
            }
            if (seekOnFirstTime && time > 0) {
              const seek = seekOnFirstTime
              seekOnFirstTime = null
              seek()
              return
            }
            // Do not replace the saved resume position with startup frames.
            if (!settled && (seekOnFirstTime || this.seeking)) return
            this.events.onTime(time / 1000)
          } },
          onstreamcompleted: () => {
            if (!current()) return
            this.events.onPlaying(false)
            setScreensaver(true)
            this.events.onEnded()
          },
          onerror: fail,
          onevent: (event, data) => {
            if (current() && event === 'PLAYER_MSG_HTTP_ERROR_CODE') {
              const status = String(data).match(/\b[45]\d{2}\b/)
              if (status) {
                const code = Number(status[0])
                playerDiagnostic('http-error', { status: code })
                this.events.onHttpError?.(code)
              }
            }
          }
        })
        this.events.onBuffering(true, 0)
        playerDiagnostic('preparing')
        this.api.prepareAsync(() => {
          if (!current()) return
          try {
            let rawDuration = 0
            try { rawDuration = this.api.getDuration() } catch { rawDuration = 0 }
            const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration / 1000 : 0
            playerDiagnostic('prepared', { duration })
            let isLiveProp = false
            try {
              const val = String(this.api.getStreamingProperty('IS_LIVE') || '').trim().toLowerCase()
              isLiveProp = val === 'true' || val === '1'
            } catch { /* optional */ }
            let hasLiveDuration = false
            try {
              const liveDur = String(this.api.getStreamingProperty('GET_LIVE_DURATION') || '').trim()
              hasLiveDuration = /^\d+\|\d+$/.test(liveDur)
            } catch { /* optional */ }
            const live = Boolean(options?.isLive) || !Number.isFinite(rawDuration) || duration <= 0 || isLiveProp || hasLiveDuration
            this.isLive = live
            let tracks: AVPlayTrack[] = []
            try {
              const rawTracks = this.api.getTotalTrackInfo()
              if (Array.isArray(rawTracks)) tracks = rawTracks
            } catch { /* optional */ }
            const complete = () => {
              if (!current()) return
              try {
                if (paused) this.api.pause()
                this.events.onPlaying(!paused)
                setScreensaver(paused)
                this.events.onBuffering(false, 100)
                finish(undefined, { duration, tracks, live })
              } catch (error) { fail(error) }
            }
            if (startSeconds > 0 && !live) {
              const target = Math.min(startSeconds, Math.max(0, duration - 1))
              // READY seek stalled on the physical 2020 TV. Wait for an
              // actual playback clock before seeking in PLAYING instead.
              seekOnFirstTime = () => {
                this.seeking = true
                playerDiagnostic('resume-seek', { resume: target })
                try {
                  this.api.seekTo(Math.round(target * 1000), () => {
                    if (!current()) return
                    this.seeking = false
                    this.events.onTime(target)
                    playerDiagnostic('resume-done', { resume: target })
                    complete()
                  }, error => { if (current()) { this.seeking = false; fail(error) } })
                } catch (error) { this.seeking = false; fail(error) }
              }
            }
            try { this.api.setSilentSubtitle(true) } catch { /* optional */ }
            this.api.play()
            playerDiagnostic('playing', { state: this.api.getState() })
            if (!seekOnFirstTime && !this.seeking) complete()
          } catch (error) { fail(error) }
        }, fail)
      } catch (error) { fail(error) }
    })
  }

  play(): void {
    if (!this.loaded || this.seeking) return
    const state = this.api.getState()
    if (state !== 'READY' && state !== 'PAUSED' && state !== 'PLAYING') return
    this.api.play()
    setScreensaver(false)
    this.events.onPlaying(true)
  }

  pause(): void {
    if (!this.loaded || this.seeking || this.api.getState() !== 'PLAYING') return
    this.api.pause()
    setScreensaver(true)
    this.events.onPlaying(false)
  }

  suspend(): void {
    if (!this.loaded || this.suspended) return
    const state = this.api.getState()
    if (
      typeof this.api.suspend === 'function' &&
      (state === 'PLAYING' || state === 'PAUSED' || state === 'READY')
    ) {
      try {
        this.api.suspend()
        this.suspended = true
        setScreensaver(true)
        this.events.onPlaying(false)
        return
      } catch {
        // Fall back to pause when firmware rejects suspend() in the current state.
      }
    }
    this.pause()
  }

  restore(): boolean {
    if (!this.loaded || !this.suspended) return true
    this.suspended = false
    if (typeof this.api.restore !== 'function') return false
    try {
      this.api.restore()
      const state = this.api.getState()
      if (state !== 'READY' && state !== 'PAUSED' && state !== 'PLAYING') {
        return false
      }
      if (state === 'PLAYING') {
        try { this.api.pause() } catch { /* ignore */ }
      }
      setScreensaver(true)
      this.events.onPlaying(false)
      return true
    } catch {
      return false
    }
  }

  seek(seconds: number): Promise<boolean> {
    if (!this.loaded || this.seeking || !['PLAYING', 'PAUSED'].includes(this.api.getState())) return Promise.resolve(false)
    let rawDuration = 0
    try { rawDuration = this.api.getDuration() } catch { rawDuration = 0 }
    const duration = rawDuration / 1000
    if (this.isLive || !Number.isFinite(duration) || duration <= 0) {
      return Promise.reject(new Error('Перемотка прямого эфира недоступна'))
    }
    const generation = this.generation
    const target = Math.max(0, Math.min(seconds, Math.max(0, duration - 1)))
    this.seeking = true
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = 0
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (generation === this.generation) this.seeking = false
        if (error) reject(playerError(error))
        else {
          if (generation === this.generation) this.events.onTime(target)
          resolve(true)
        }
      }
      timer = window.setTimeout(() => finish('SeekTimeout'), 15000)
      try { this.api.seekTo(Math.round(target * 1000), () => finish(), finish) }
      catch (error) { finish(error) }
    })
  }

  selectAudio(index: number): void {
    if (!this.loaded || this.seeking) throw new Error('Дождитесь загрузки видео')
    const paused = this.api.getState() === 'PAUSED'
    if (paused) this.api.play() // Samsung permits AUDIO selection only while PLAYING.
    try { this.api.setSelectTrack('AUDIO', index) }
    finally { if (paused) this.api.pause() }
  }

  selectSubtitle(index: number | null): void {
    if (!this.loaded || this.seeking) throw new Error('Дождитесь загрузки видео')
    this.api.setSilentSubtitle(true)
    if (index !== null) {
      this.api.setSelectTrack('TEXT', index)
      this.api.setSilentSubtitle(false)
    }
  }

  close(): void {
    this.generation++
    this.pendingCancel?.()
    this.pendingCancel = null
    this.seeking = false
    this.suspended = false
    this.isLive = false
    if (this.loaded) {
      try { this.api.stop() } catch { /* failed/ended stream */ }
      try { this.api.close() } catch { /* firmware cleanup */ }
    }
    this.loaded = false
    setScreensaver(true)
  }
}
