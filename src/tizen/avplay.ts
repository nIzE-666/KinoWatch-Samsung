import { setScreensaver } from '../platform/tizen'
import { isDisplayMode, type DisplayMode } from '../storage'
import { playerDiagnostic, probeManifest } from './diagnostics'

export type { DisplayMode }
export const DISPLAY_MODE_METHODS: Record<DisplayMode, string> = {
  letterbox: 'PLAYER_DISPLAY_MODE_LETTER_BOX',
  fullscreen: 'PLAYER_DISPLAY_MODE_FULL_SCREEN',
  auto: 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO'
}

export function displayModeToAvplayMethod(mode: DisplayMode): string {
  return isDisplayMode(mode) ? DISPLAY_MODE_METHODS[mode] : DISPLAY_MODE_METHODS.letterbox
}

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
  confirmedHls?: boolean
  hardTimeoutMs?: number
  bufferForPlaySec?: number
  bufferForResumeSec?: number
  bufferingTimeoutSec?: number
  adaptiveInfo?: string
  userAgent?: string
}
export type PlaybackStartupStage = 'connecting' | 'preparing' | 'buffering' | 'resuming'

export interface PlayerEvents {
  onTime: (seconds: number) => void
  onBuffering: (buffering: boolean, percent: number) => void
  onPlaying: (playing: boolean) => void
  onEnded: () => void
  onError: (message: string) => void
  onWarning?: (message: string) => void
  onHttpError?: (status: number) => void
  onStage?: (stage: PlaybackStartupStage) => void
}
export interface PreparedMedia {
  duration: number
  tracks: AVPlayTrack[]
  live: boolean
  warning?: string
  resumeSeekFailed?: boolean
}

const SEEK_TIMEOUT_MS = 15000
const MAX_WEBIDL_LONG = 0x7fffffff

/** Extract hostname safely without throwing on malformed or empty URLs. */
export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** Extract the raw error code from either `AVPlay: CODE` or `AVPlay(method): CODE`. */
export function extractAvplayErrorCode(message: string): string {
  const match = message.match(/^AVPlay(?:\([^)]+\))?:\s*([\w_]+)$/)
  return match ? match[1] : message
}

function errorCode(error: unknown): string {
  if (typeof error === 'string' && /^[\w_]{1,80}$/.test(error)) return error
  if (error instanceof Error) return error.name || 'Error'
  if (error && typeof error === 'object' && 'name' in error) {
    const rawName = (error as { name: unknown }).name
    if (typeof rawName === 'string' && /^[\w_]{1,80}$/.test(rawName.trim())) {
      return rawName.trim()
    }
  }
  return 'UnknownError'
}

/** Do not propagate signed media URLs or firmware error payloads into the UI. */
function playerError(error: unknown, method?: string): Error {
  const code = errorCode(error)
  return new Error(method ? `AVPlay(${method}): ${code}` : `AVPlay: ${code}`)
}

function toSeekMilliseconds(seconds: number, durationSeconds: number): number | null {
  if (!Number.isFinite(seconds) || !Number.isFinite(durationSeconds) || durationSeconds <= 1) return null
  const clampedSeconds = Math.max(0, Math.min(seconds, Math.max(0, durationSeconds - 1)))
  const ms = Math.max(0, Math.round(clampedSeconds * 1000))
  if (!Number.isFinite(ms) || ms > MAX_WEBIDL_LONG) return null
  return Math.trunc(ms)
}

function toTrackIndex(index: number): number {
  const numeric = typeof index === 'number' ? index : Number(index)
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > MAX_WEBIDL_LONG) {
    throw new Error('AVPlay(setSelectTrack): InvalidTrackIndex')
  }
  return Math.trunc(numeric)
}

function toPositiveInt(value: number): number | null {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > MAX_WEBIDL_LONG) return null
  return Math.max(1, Math.round(numeric))
}

/** All AVPlay positions are milliseconds; the app uses seconds. */
export class SamsungAVPlayer {
  private generation = 0
  private pendingCancel: (() => void) | null = null
  private pendingSeekCancel: (() => void) | null = null
  private seeking = false
  private loaded = false
  private loading = false
  private desiredPausedDuringLoad = false
  private suspended = false
  private isLive = false
  private displayMode: DisplayMode = 'letterbox'

  constructor(private api: AVPlayApi, private events: PlayerEvents) {}

  getDisplayMode(): DisplayMode {
    return this.displayMode
  }

  setDisplayMode(mode: DisplayMode): boolean {
    const resolved: DisplayMode = isDisplayMode(mode) ? mode : 'letterbox'
    this.displayMode = resolved
    const method = displayModeToAvplayMethod(resolved)
    const state = this.safeState()
    if (!this.loaded || state === 'NONE') {
      playerDiagnostic('display-mode', { mode: resolved, method, state, applied: false })
      return true
    }
    try {
      this.api.setDisplayMethod(method)
      playerDiagnostic('display-mode', { mode: resolved, method, state, applied: true })
      return true
    } catch (error) {
      playerDiagnostic('display-mode', { mode: resolved, method, state, applied: false, code: errorCode(error) })
      return false
    }
  }

  private safeState(): AVPlayState {
    try {
      return this.api.getState()
    } catch {
      return 'NONE'
    }
  }

  openAndPlay(
    url: string,
    startSeconds = 0,
    paused = false,
    timeoutMs = 30000,
    options?: AVPlayLoadOptions
  ): Promise<PreparedMedia> {
    return this.load(url, startSeconds, paused, timeoutMs, options)
  }

  load(url: string, startSeconds = 0, paused = false, timeoutMs = 30000, options?: AVPlayLoadOptions): Promise<PreparedMedia> {
    playerDiagnostic('load', { host: safeHostname(url), kind: /\.m3u8/i.test(url) ? 'hls' : /\.mp4/i.test(url) ? 'mp4' : 'other', resume: startSeconds, paused, live: Boolean(options?.isLive) })
    this.close()
    this.isLive = Boolean(options?.isLive)
    this.loading = true
    this.desiredPausedDuringLoad = Boolean(paused)
    const generation = this.generation
    const current = () => generation === this.generation
    const hardTimeoutMs = options?.hardTimeoutMs ?? 120000
    return new Promise((resolve, reject) => {
      let settled = false
      let receivedTime = false
      let seekOnFirstTime: (() => void) | null = null
      let timer = 0
      let resumeTimer = 0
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
        this.loading = false
        window.clearTimeout(timer)
        window.clearTimeout(resumeTimer)
        resumeTimer = 0
        this.pendingCancel = null
        if (error) reject(error)
        else resolve(media!)
      }
      this.pendingCancel = () => finish(new Error('Playback cancelled'))
      const fail = (error: unknown, method?: string) => {
        if (!current()) return
        const safe = playerError(error, method)
        playerDiagnostic('error', { code: safe.message, state: this.safeState() })
        const wasSettled = settled
        if (!wasSettled) finish(safe)
        this.close()
        this.events.onBuffering(false, 0)
        if (wasSettled) this.events.onError(safe.message)
      }
      armTimeout()
      let setupMethod: string | undefined
      try {
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('InvalidURL')
        const looksLikeMp4 = /\.mp4(?:\?|$|#)/i.test(url) || /[?&]format=mp4(?:&|$|#)/i.test(url)
        const isHlsPlaylist = /\.m3u8(?:\?|$|#)/i.test(url)
        if (looksLikeMp4 || (!options?.isLive && !options?.confirmedHls && !isHlsPlaylist)) {
          setupMethod = 'open'
          const mp4Err = new Error('HTTP MP4 or unconfirmed non-HLS URL is unsupported in AVPlay')
          mp4Err.name = 'UnsupportedMp4Url'
          throw mp4Err
        }
        void probeManifest(url)
        this.events.onStage?.('connecting')
        setupMethod = 'open'
        this.api.open(url)
        playerDiagnostic('opened', { state: this.safeState() })
        this.loaded = true
        if (options && this.safeState() === 'IDLE') {
          // Apply optional buffering/adaptive properties strictly in IDLE.
          // Never call setStreamingProperty('IS_LIVE', ...) or append |COMPONENT=HLS.
          if (options.bufferForPlaySec !== undefined && typeof this.api.setBufferingParam === 'function') {
            const amount = toPositiveInt(options.bufferForPlaySec)
            if (amount !== null) {
              try { this.api.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', amount) } catch { /* optional */ }
            }
          }
          if (options.bufferForResumeSec !== undefined && typeof this.api.setBufferingParam === 'function') {
            const amount = toPositiveInt(options.bufferForResumeSec)
            if (amount !== null) {
              try { this.api.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', amount) } catch { /* optional */ }
            }
          }
          if (options.bufferingTimeoutSec !== undefined && typeof this.api.setTimeoutForBuffering === 'function') {
            const seconds = toPositiveInt(options.bufferingTimeoutSec)
            if (seconds !== null) {
              try { this.api.setTimeoutForBuffering(seconds) } catch { /* optional */ }
            }
          }
          if (options.adaptiveInfo && typeof this.api.setStreamingProperty === 'function') {
            try { this.api.setStreamingProperty('ADAPTIVE_INFO', String(options.adaptiveInfo)) } catch { /* optional */ }
          }
          if (options.userAgent && typeof this.api.setStreamingProperty === 'function') {
            try { this.api.setStreamingProperty('USER_AGENT', String(options.userAgent)) } catch { /* optional */ }
          }
        }
        setupMethod = 'setDisplayRect'
        this.api.setDisplayRect(0, 0, 1920, 1080)
        setupMethod = 'setDisplayMethod'
        this.api.setDisplayMethod(displayModeToAvplayMethod(this.displayMode))
        setupMethod = 'setListener'
        this.api.setListener({
          onbufferingstart: () => { if (current()) {
            if (!settled) armTimeout()
            playerDiagnostic('buffer-start')
            this.events.onStage?.('buffering')
            this.events.onBuffering(true, 0)
          } },
          onbufferingprogress: percent => { if (current()) {
            if (!settled && percent > 0) {
              armTimeout()
              this.events.onStage?.('buffering')
            }
            if (percent % 25 === 0 || percent === 99) playerDiagnostic('buffer', { percent })
            this.events.onBuffering(true, percent)
          } },
          onbufferingcomplete: () => { if (current()) {
            if (!settled) armTimeout()
            playerDiagnostic('buffer-done')
            this.events.onBuffering(false, 100)
          } },
          oncurrentplaytime: time => { if (current()) {
            const ms = Number(time)
            if (!Number.isFinite(ms)) return
            if (!receivedTime && ms > 0) {
              receivedTime = true
              playerDiagnostic('first-time', { resume: ms / 1000 })
            }
            if (seekOnFirstTime && ms > 0) {
              const seek = seekOnFirstTime
              seekOnFirstTime = null
              seek()
              return
            }
            // Do not replace the saved resume position with startup frames.
            if (!settled && (seekOnFirstTime || this.seeking)) return
            this.events.onTime(ms / 1000)
          } },
          onstreamcompleted: () => {
            if (!current()) return
            this.events.onPlaying(false)
            setScreensaver(true)
            this.events.onEnded()
          },
          onerror: error => fail(error),
          onevent: (event, data) => {
            if (!current()) return
            if (event === 'PLAYER_MSG_HTTP_ERROR_CODE') {
              const status = String(data).match(/\b[45]\d{2}\b/)
              if (status) {
                const code = Number(status[0])
                playerDiagnostic('http-error', { status: code })
                this.events.onHttpError?.(code)
              }
            } else if (!settled) {
              // Active firmware events (e.g. PLAYER_MSG_BITRATE_CHANGE) indicate preparation progress.
              armTimeout()
            }
          }
        })
        this.events.onBuffering(true, 0)
        this.events.onStage?.('preparing')
        playerDiagnostic('preparing')
        setupMethod = 'prepareAsync'
        this.api.prepareAsync(() => {
          if (!current()) return
          let readyMethod: string | undefined
          try {
            if (!settled) armTimeout()
            let rawDuration = 0
            try { rawDuration = Number(this.api.getDuration()) } catch { rawDuration = 0 }
            const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration / 1000 : 0
            playerDiagnostic('prepared', { duration })
            let isLiveProp = false
            try {
              const val = String(this.api.getStreamingProperty('IS_LIVE') || '').trim().toLowerCase()
              isLiveProp = val === 'true' || val === '1'
            } catch { /* optional */ }
            let hasLiveDuration = false
            if (options?.isLive || duration <= 0 || isLiveProp) {
              try {
                const liveDur = String(this.api.getStreamingProperty('GET_LIVE_DURATION') || '').trim()
                const match = liveDur.match(/^(\d+)\|(\d+)$/)
                if (match) {
                  const winStart = Number(match[1])
                  const winEnd = Number(match[2])
                  hasLiveDuration = Number.isFinite(winStart) && Number.isFinite(winEnd) && winEnd > winStart
                }
              } catch { /* optional */ }
            }
            const live = Boolean(options?.isLive) || !Number.isFinite(rawDuration) || duration <= 0 || isLiveProp || hasLiveDuration
            this.isLive = live
            let tracks: AVPlayTrack[] = []
            try {
              const rawTracks = this.api.getTotalTrackInfo()
              if (Array.isArray(rawTracks)) {
                tracks = rawTracks.reduce<AVPlayTrack[]>((acc, track) => {
                  const idx = Number(track?.index)
                  if (track && Number.isFinite(idx) && idx >= 0) {
                    acc.push({
                      type: track.type,
                      index: Math.trunc(idx),
                      extra_info: typeof track.extra_info === 'string' ? track.extra_info : ''
                    })
                  }
                  return acc
                }, [])
              }
            } catch { /* optional */ }
            const complete = (warning?: string, resumeSeekFailed = false) => {
              if (!current() || settled) return
              window.clearTimeout(resumeTimer)
              resumeTimer = 0
              let completeMethod: string | undefined
              try {
                const shouldPause = Boolean(this.desiredPausedDuringLoad)
                if (shouldPause) {
                  completeMethod = 'pause'
                  this.api.pause()
                }
                this.events.onPlaying(!shouldPause)
                setScreensaver(shouldPause)
                this.events.onBuffering(false, 100)
                const result: PreparedMedia = {
                  duration,
                  tracks,
                  live,
                  ...(warning ? { warning } : {}),
                  ...(resumeSeekFailed ? { resumeSeekFailed: true } : {})
                }
                finish(undefined, result)
              } catch (error) { fail(error, completeMethod) }
            }
            const targetMs = !live ? toSeekMilliseconds(startSeconds, duration) : null
            if (targetMs !== null && targetMs > 0) {
              const target = targetMs / 1000
              // READY seek stalled on the physical 2020 TV. Wait for an
              // actual playback clock before seeking in PLAYING instead.
              seekOnFirstTime = () => {
                if (!current()) return
                this.seeking = true
                if (!settled) armTimeout()
                this.events.onStage?.('resuming')
                playerDiagnostic('resume-seek', { resume: target })
                let resumeSettled = false
                const finishResumeOk = () => {
                  if (resumeSettled || !current()) return
                  resumeSettled = true
                  window.clearTimeout(resumeTimer)
                  resumeTimer = 0
                  this.seeking = false
                  this.events.onTime(target)
                  playerDiagnostic('resume-done', { resume: target })
                  complete()
                }
                const finishResumeErr = (error: unknown) => {
                  if (resumeSettled || !current()) return
                  resumeSettled = true
                  window.clearTimeout(resumeTimer)
                  resumeTimer = 0
                  this.seeking = false
                  const safe = playerError(error, 'seekTo')
                  const postState = this.safeState()
                  playerDiagnostic('resume-error', { code: safe.message, state: postState })
                  if (postState === 'PLAYING' || postState === 'PAUSED') {
                    // Keep working playback alive when firmware rejects resume seek
                    // (e.g. TypeMismatchError on progressive MP4 or unseekable HLS).
                    this.events.onWarning?.(safe.message)
                    complete(safe.message, true)
                    return
                  }
                  fail(error, 'seekTo')
                }
                resumeTimer = window.setTimeout(() => finishResumeErr('SeekTimeout'), SEEK_TIMEOUT_MS)
                try {
                  this.api.seekTo(targetMs, finishResumeOk, finishResumeErr)
                } catch (error) { finishResumeErr(error) }
              }
            }
            try { this.api.setSilentSubtitle(true) } catch { /* optional */ }
            readyMethod = 'play'
            this.api.play()
            playerDiagnostic('playing', { state: this.safeState() })
            if (!seekOnFirstTime && !this.seeking) complete()
          } catch (error) { fail(error, readyMethod) }
        }, error => fail(error, 'prepareAsync'))
      } catch (error) { fail(error, setupMethod) }
    })
  }

  play(): void {
    if (this.loading) {
      this.desiredPausedDuringLoad = false
      return
    }
    if (!this.loaded || this.seeking) return
    const state = this.safeState()
    if (state !== 'READY' && state !== 'PAUSED' && state !== 'PLAYING') return
    this.api.play()
    setScreensaver(false)
    this.events.onPlaying(true)
  }

  pause(): void {
    if (this.loading) {
      this.desiredPausedDuringLoad = true
      setScreensaver(true)
      this.events.onPlaying(false)
      return
    }
    if (!this.loaded || this.seeking || this.safeState() !== 'PLAYING') return
    this.api.pause()
    setScreensaver(true)
    this.events.onPlaying(false)
  }

  suspend(): void {
    if (!this.loaded || this.suspended) return
    this.pendingSeekCancel?.()
    this.pendingSeekCancel = null
    this.seeking = false
    const state = this.safeState()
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
      const state = this.safeState()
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
    if (!this.loaded || this.seeking || !['PLAYING', 'PAUSED'].includes(this.safeState())) return Promise.resolve(false)
    let rawDuration = 0
    try { rawDuration = Number(this.api.getDuration()) } catch { rawDuration = 0 }
    const duration = rawDuration / 1000
    if (this.isLive || !Number.isFinite(duration) || duration <= 0) {
      return Promise.reject(new Error('Перемотка прямого эфира недоступна'))
    }
    const targetMs = toSeekMilliseconds(seconds, duration)
    if (targetMs === null) {
      return Promise.reject(new Error('AVPlay(seekTo): InvalidSeekTime'))
    }
    const generation = this.generation
    const target = targetMs / 1000
    this.seeking = true
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = 0
      const cancelSeek = () => {
        if (settled) return
        settled = true
        this.loading = false
        window.clearTimeout(timer)
        if (this.pendingSeekCancel === cancelSeek) this.pendingSeekCancel = null
        if (generation === this.generation) this.seeking = false
        resolve(false)
      }
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        this.loading = false
        window.clearTimeout(timer)
        if (this.pendingSeekCancel === cancelSeek) this.pendingSeekCancel = null
        if (generation !== this.generation) {
          resolve(false)
          return
        }
        this.seeking = false
        if (error) reject(playerError(error, 'seekTo'))
        else {
          this.events.onTime(target)
          resolve(true)
        }
      }
      this.pendingSeekCancel = cancelSeek
      timer = window.setTimeout(() => finish('SeekTimeout'), SEEK_TIMEOUT_MS)
      try { this.api.seekTo(targetMs, () => finish(), finish) }
      catch (error) { finish(error) }
    })
  }

  selectAudio(index: number): void {
    if (!this.loaded || this.seeking) throw new Error('Дождитесь загрузки видео')
    const state = this.safeState()
    if (state !== 'READY' && state !== 'PLAYING' && state !== 'PAUSED') {
      throw new Error('Дождитесь загрузки видео')
    }
    const trackIndex = toTrackIndex(index)
    const paused = state === 'PAUSED'
    if (paused) this.api.play() // Samsung permits AUDIO selection only while PLAYING.
    try { this.api.setSelectTrack('AUDIO', trackIndex) }
    catch (error) { throw playerError(error, 'setSelectTrack') }
    finally { if (paused) { try { this.api.pause() } catch { /* ignore */ } } }
  }

  selectSubtitle(index: number | null): void {
    if (!this.loaded || this.seeking) throw new Error('Дождитесь загрузки видео')
    if (index === null) {
      try { this.api.setSilentSubtitle(true) } catch { /* optional when no text tracks */ }
      return
    }
    const trackIndex = toTrackIndex(index)
    try { this.api.setSilentSubtitle(true) } catch { /* optional */ }
    try {
      this.api.setSelectTrack('TEXT', trackIndex)
    } catch (error) {
      throw playerError(error, 'setSelectTrack')
    }
    try {
      this.api.setSilentSubtitle(false)
    } catch (error) {
      throw playerError(error, 'setSilentSubtitle')
    }
  }

  close(): void {
    this.generation++
    this.pendingSeekCancel?.()
    this.pendingSeekCancel = null
    this.pendingCancel?.()
    this.pendingCancel = null
    this.seeking = false
    this.loading = false
    this.desiredPausedDuringLoad = false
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
