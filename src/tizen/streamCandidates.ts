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

/** Use only URLs supplied by the service, at the selected quality. */
export function streamCandidates(
  primary: string,
  files: VideoFile[],
  quality: string,
  audioIndex: number,
  preferAc3 = false,
  streamingType?: string
): string[] {
  const file = files.find(file => file.quality === quality)
  const urls = file?.url
  const isHttpMp4 = (url?: string) => !!url && (url === urls?.http || /\.mp4(?:\?|$)/i.test(url))
  const primaryIsHls = !!primary && !isHttpMp4(primary)
  const normalizedType = streamingType?.trim().toLowerCase()
  const orderedFallbacks = normalizedType === 'hls4'
    ? [urls?.hls4, urls?.hls, urls?.hls2]
    : normalizedType === 'hls2'
      ? [urls?.hls2, urls?.hls, urls?.hls4]
      : [urls?.hls, urls?.hls4, urls?.hls2]

  // Always preserve primary HLS first (e.g. audio-switched master-v1a2.m3u8 or
  // explicit hls4 fallback), then order remaining HLS variants according to
  // streamingType (default classic hls -> hls4 -> hls2), keeping HTTP MP4 last.
  const hlsCandidates = [
    primaryIsHls ? primary : undefined,
    ...orderedFallbacks
  ]
    .filter((url): url is string => !!url && /^https?:\/\//i.test(url))
    .map(url => withAc3Default(withHlsAudioIndex(url, audioIndex), preferAc3))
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
