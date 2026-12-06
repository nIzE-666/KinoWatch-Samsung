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
    backBufferLength: 30,
    maxBufferLength: 40,
    maxMaxBufferLength: 80,
    liveSyncDurationCount: 3,
    liveMaxLatencyDurationCount: 12,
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
    backBufferLength: 15,
    maxBufferLength: 15,
    maxMaxBufferLength: 30,
    maxBufferSize: 20 * 1000 * 1000,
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

export { Hls }
