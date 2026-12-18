/**
 * MSE/hls.js for Live TV (and trailer) HLS playlists.
 * Uses the light build — IIFE packaging cannot code-split dynamic imports.
 */
import Hls from 'hls.js/dist/hls.light.mjs'

export function isHlsPlaylistUrl(url: string): boolean {
  return /\.m3u8(\?|$)/i.test(url)
}

/**
 * Determine whether MSE/hls.js can handle a live stream URL.
 * When `explicitLive` is true, allow any non-MP4 http(s) stream without
 * requiring an explicit `.m3u8` path suffix.
 */
export function canUseLiveMseHls(url: string, explicitLive = false): boolean {
  const trimmed = (url || '').trim()
  if (!trimmed || !Hls.isSupported()) return false
  if (explicitLive) {
    return /^https?:\/\//i.test(trimmed) && !/\.mp4(?:\?|$)/i.test(trimmed)
  }
  return isHlsPlaylistUrl(trimmed)
}

/**
 * Determine whether MSE/hls.js can handle a VOD HLS stream.
 * When `url` is omitted, returns `Hls.isSupported()`.
 */
export function canUseVodMseHls(url?: string): boolean {
  if (!Hls.isSupported()) return false
  if (url === undefined) return true
  const trimmed = url.trim()
  return Boolean(trimmed) && isHlsPlaylistUrl(trimmed)
}

/**
 * Live TV / trailers have no Kinopub multi-quality `files` list.
 * Native HLS works for many channels; MSE is used directly or as fallback.
 */
export function shouldPreferMseHls(url: string, filesLength: number): boolean {
  return filesLength === 0 && isHlsPlaylistUrl(url) && Hls.isSupported()
}

/**
 * Seek forward into the first buffered range only when the playhead is still
 * before it (classic black screen at 0:00). Never pull the playhead backward
 * when it has reached the live edge — that freezes / loops short windows.
 */
export function seekIntoBuffered(video: HTMLMediaElement): boolean {
  const { buffered, currentTime } = video
  if (!buffered.length) return false
  const start = buffered.start(0)
  if (!Number.isFinite(start)) return false
  if (currentTime >= start - 0.05) return false
  try {
    video.currentTime = start + 0.1
    return true
  } catch {
    return false
  }
}

/** If live playback stalls at the buffer end, jump slightly behind the edge. */
export function recoverLiveEdge(video: HTMLMediaElement): boolean {
  const { buffered, currentTime } = video
  if (!buffered.length) return false
  const end = buffered.end(buffered.length - 1)
  const start = buffered.start(0)
  if (!Number.isFinite(end) || !Number.isFinite(start)) return false
  const nearEnd = currentTime >= end - 0.75
  const beforeBuffer = currentTime < start
  if (!nearEnd && !beforeBuffer) return false
  const target = Math.max(start, end - 1.5)
  if (Math.abs(currentTime - target) < 0.2) return false
  try {
    video.currentTime = target
    return true
  } catch {
    return false
  }
}

export function createLiveHls(): Hls {
  return new Hls({
    enableWorker: false,
    lowLatencyMode: false,
    startLevel: 0,
    testBandwidth: false,
    // Keep MediaSource duration infinite so the UI/player don't treat the
    // sliding live window (~20–40s) as a finished VOD that ends at 0:24.
    liveDurationInfinity: true,
    backBufferLength: 4,
    maxBufferLength: 6,
    maxMaxBufferLength: 12,
    maxBufferSize: 8 * 1000 * 1000,
    liveSyncDurationCount: 3,
    liveMaxLatencyDurationCount: 8,
    manifestLoadingMaxRetry: 6,
    levelLoadingMaxRetry: 6,
    fragLoadingMaxRetry: 6
  })
}

/** Live hls.js profile tuned for Samsung Tizen 5.5 (ARMv7 / Chromium 69). */
export function createTizenLiveHls(): Hls {
  return new Hls({
    enableWorker: false,
    lowLatencyMode: false,
    startLevel: 0,
    testBandwidth: false,
    liveDurationInfinity: true,
    backBufferLength: 4,
    maxBufferLength: 6,
    maxMaxBufferLength: 12,
    maxBufferSize: 8 * 1000 * 1000,
    liveSyncDurationCount: 3,
    liveMaxLatencyDurationCount: 8,
    manifestLoadingTimeOut: 12000,
    manifestLoadingMaxRetry: 3,
    manifestLoadingRetryDelay: 1000,
    levelLoadingTimeOut: 12000,
    levelLoadingMaxRetry: 3,
    levelLoadingRetryDelay: 1000,
    fragLoadingTimeOut: 15000,
    fragLoadingMaxRetry: 3,
    fragLoadingRetryDelay: 1000
  })
}

/** VOD hls.js profile tuned for Samsung Tizen 5.5 (~10 MB JS heap / Chromium 69). */
export function createTizenVodHls(startPositionSec?: number): Hls {
  return new Hls({
    enableWorker: true,
    lowLatencyMode: false,
    startPosition: typeof startPositionSec === 'number' && Number.isFinite(startPositionSec) && startPositionSec > 0
      ? startPositionSec
      : -1,
    capLevelToPlayerSize: true,
    maxBufferLength: 10,
    maxMaxBufferLength: 18,
    maxBufferSize: 10 * 1000 * 1000,
    backBufferLength: 6,
    maxBufferHole: 0.5,
    manifestLoadingTimeOut: 12000,
    manifestLoadingMaxRetry: 2,
    levelLoadingTimeOut: 12000,
    levelLoadingMaxRetry: 2,
    fragLoadingTimeOut: 15000,
    fragLoadingMaxRetry: 3
  })
}

function formatBuffered(video: HTMLVideoElement | null): string {
  if (!video?.buffered?.length) return 'none'
  const parts: string[] = []
  for (let i = 0; i < video.buffered.length; i++) {
    parts.push(`${video.buffered.start(i).toFixed(1)}–${video.buffered.end(i).toFixed(1)}s`)
  }
  return parts.join(', ')
}

function summarizeLevels(hls: Hls): string {
  const levels = hls.levels || []
  if (!levels.length) return 'none yet'
  return levels.slice(0, 6).map((level, i) => {
    const codecs = level.attrs?.CODECS || [level.videoCodec, level.audioCodec].filter(Boolean).join(',') || '?'
    const res = level.height ? `${level.height}p` : '?'
    const mark = i === hls.currentLevel ? '*' : ''
    return `${mark}${res}/${codecs}`
  }).join(' · ')
}

function safeHostOnly(url: string): string {
  try {
    return new URL(url).hostname || 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Human-readable lines for the TV overlay when live MSE stalls or fails. */
export function collectLiveHlsDiagnostics(
  hls: Hls | null,
  video: HTMLVideoElement | null,
  options?: { lastError?: string | null; url?: string }
): string[] {
  const lines: string[] = [
    'MSE / hls.js live playback diagnostics',
  ]

  if (video) {
    const mediaError = video.error
    lines.push(
      `Video: ${video.videoWidth}×${video.videoHeight} · t=${video.currentTime.toFixed(1)}s · paused=${video.paused}`,
      `Buffered: ${formatBuffered(video)}`
    )
    if (mediaError) {
      lines.push(`MediaError: code ${mediaError.code}${mediaError.message ? ` · ${mediaError.message}` : ''}`)
    }
  }

  if (hls) {
    lines.push(`Levels: ${summarizeLevels(hls)}`)
    lines.push(`HLS level: ${hls.currentLevel} · auto=${hls.autoLevelEnabled}`)
  } else {
    lines.push('HLS instance: destroyed / not attached')
  }

  if (options?.lastError) {
    lines.push(`Last HLS error: ${options.lastError}`)
  }

  const url = options?.url
  if (url) {
    lines.push(`Host: ${safeHostOnly(url)}`)
  }

  lines.push('If PC plays this stream but TV stays black — likely codec/playlist limits on this TV')
  return lines
}

export function isLivePlaybackStalled(video: HTMLVideoElement | null): boolean {
  if (!video) return true
  if (video.videoWidth > 0 && video.currentTime > 0.4) return false
  return true
}

export interface HlsLevelLike {
  height?: number
  bitrate?: number
}

/** HTTP status codes indicating an individual HLS variant/level is broken on CDN. */
export function isBrokenLevelHttpStatus(code?: number | null): boolean {
  return code === 400 || code === 403 || code === 502
}

/**
 * Pick the next non-banned HLS level when a variant fails to load.
 * Prefers stepping down to a lower height/bitrate first; otherwise chooses the
 * lowest remaining healthy level. Returns -1 when no fallback exists.
 */
export function selectFallbackHlsLevel(
  levels: ReadonlyArray<HlsLevelLike> | null | undefined,
  currentLevel: number,
  bannedLevels: ReadonlySet<number>
): number {
  if (!levels || levels.length <= 1) return -1

  const candidates: number[] = []
  for (let i = 0; i < levels.length; i++) {
    if (i !== currentLevel && !bannedLevels.has(i)) {
      candidates.push(i)
    }
  }
  if (!candidates.length) return -1

  const current = currentLevel >= 0 && currentLevel < levels.length ? levels[currentLevel] : undefined
  const currentHeight = current && typeof current.height === 'number' && current.height > 0 ? current.height : 0
  const currentBitrate = current && typeof current.bitrate === 'number' && current.bitrate > 0 ? current.bitrate : 0

  const lower = candidates.filter(idx => {
    const level = levels[idx]
    const h = level && typeof level.height === 'number' && level.height > 0 ? level.height : 0
    const b = level && typeof level.bitrate === 'number' && level.bitrate > 0 ? level.bitrate : 0
    if (currentHeight > 0 && h > 0) {
      if (h < currentHeight) return true
      if (h > currentHeight) return false
    }
    if (currentBitrate > 0 && b > 0) {
      return b < currentBitrate
    }
    return currentLevel >= 0 && idx < currentLevel
  })

  if (lower.length > 0) {
    lower.sort((a, b) => {
      const la = levels[a]
      const lb = levels[b]
      const ha = la && typeof la.height === 'number' ? la.height : 0
      const hb = lb && typeof lb.height === 'number' ? lb.height : 0
      if (hb !== ha) return hb - ha
      const ba = la && typeof la.bitrate === 'number' ? la.bitrate : 0
      const bb = lb && typeof lb.bitrate === 'number' ? lb.bitrate : 0
      if (bb !== ba) return bb - ba
      return b - a
    })
    return lower[0]
  }

  candidates.sort((a, b) => {
    const la = levels[a]
    const lb = levels[b]
    const ha = la && typeof la.height === 'number' && la.height > 0 ? la.height : Number.POSITIVE_INFINITY
    const hb = lb && typeof lb.height === 'number' && lb.height > 0 ? lb.height : Number.POSITIVE_INFINITY
    if (ha !== hb) return ha - hb
    const ba = la && typeof la.bitrate === 'number' && la.bitrate > 0 ? la.bitrate : Number.POSITIVE_INFINITY
    const bb = lb && typeof lb.bitrate === 'number' && lb.bitrate > 0 ? lb.bitrate : Number.POSITIVE_INFINITY
    if (ba !== bb) return ba - bb
    return a - b
  })
  return candidates[0]
}

export { Hls }
