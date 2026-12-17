import type { VideoFile } from '../api/kinopub'
import { withHlsAudioIndex } from '../platform/media'

/** Append `?ac3default=1` or `&ac3default=1` idempotently when enabled. */
export function withAc3Default(url: string, enabled: boolean): string {
  if (!enabled || !url) return url
  if (/([?&])ac3default=1(?:&|$|#)/i.test(url)) return url
  const hashIdx = url.indexOf('#')
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const separator = base.includes('?')
    ? (base.endsWith('?') || base.endsWith('&') ? '' : '&')
    : '?'
  return `${base}${separator}ac3default=1${hash}`
}

export function isHttpMp4Url(url?: string, httpUrl?: string): boolean {
  if (!url) return false
  if (httpUrl && url === httpUrl) return true
  return /\.mp4(?:\?|$|#)/i.test(url)
}

/** Find an HTTP MP4 fallback URL for HTML <video> playback at the given quality. */
export function findHttpMp4FallbackUrl(
  files: VideoFile[],
  quality: string,
  fallbackUrl?: string
): string | null {
  const file = files.find(f => f.quality === quality)
  const candidate = file?.url.http || (fallbackUrl && isHttpMp4Url(fallbackUrl) ? fallbackUrl : undefined)
  return candidate && /^https?:\/\//i.test(candidate) ? candidate : null
}

/**
 * Use only URLs supplied by the service, at the selected quality.
 * By default (`allowMp4: false`), returns strictly HLS candidates so AVPlay.open
 * never receives an HTTP MP4 URL (which stalls/exits on Tizen 5.5 seek).
 */
export function streamCandidates(
  primary: string,
  files: VideoFile[],
  quality: string,
  audioIndex: number,
  preferAc3 = false,
  streamingType?: string,
  options?: { allowMp4?: boolean }
): string[] {
  const file = files.find(file => file.quality === quality)
  const urls = file?.url
  const primaryIsHls = !!primary && !isHttpMp4Url(primary, urls?.http)
  const normalizedType = streamingType?.trim().toLowerCase()
  const orderedFallbacks = normalizedType === 'hls4'
    ? [urls?.hls4, urls?.hls, urls?.hls2]
    : normalizedType === 'hls2'
      ? [urls?.hls2, urls?.hls, urls?.hls4]
      : [urls?.hls, urls?.hls4, urls?.hls2]

  // Always preserve primary HLS first (e.g. audio-switched master-v1a2.m3u8 or
  // explicit hls4 fallback), then order remaining HLS variants according to
  // streamingType (default classic hls -> hls4 -> hls2).
  const hlsCandidates = [
    primaryIsHls ? primary : undefined,
    ...orderedFallbacks
  ]
    .filter((url): url is string => !!url && /^https?:\/\//i.test(url) && !isHttpMp4Url(url, urls?.http))
    .map(url => withAc3Default(withHlsAudioIndex(url, audioIndex), preferAc3))

  if (!options?.allowMp4) {
    return Array.from(new Set(hlsCandidates))
  }

  const fallbackCandidates = [
    primaryIsHls ? undefined : primary,
    urls?.http
  ].filter((url): url is string => !!url && /^https?:\/\//i.test(url))
  return Array.from(new Set([...hlsCandidates, ...fallbackCandidates]))
}

export const buildStreamCandidates = streamCandidates

/** Validated live stream candidates without firmware-incompatible suffixes. */
export function liveStreamCandidates(url: string): string[] {
  const trimmed = (url || '').trim()
  if (!trimmed) return []
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  if (!/^https?:\/\//i.test(normalized)) return []
  return [normalized]
}
