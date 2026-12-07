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
  preferAc3 = false
): string[] {
  const file = files.find(file => file.quality === quality)
  const urls = file?.url
  const isHttpMp4 = (url?: string) => !!url && (url === urls?.http || /\.mp4(?:\?|$)/i.test(url))
  const primaryIsHls = !!primary && !isHttpMp4(primary)
  const primaryIsHls4 = !!urls?.hls4 && (
    primary === urls.hls4 ||
    withHlsAudioIndex(urls.hls4, audioIndex) === primary ||
    withAc3Default(withHlsAudioIndex(urls.hls4, audioIndex), preferAc3) === primary
  )
  // Always prefer HLS streams (hls4 -> primary HLS -> hls -> hls2) because
  // progressive MP4 hangs/crashes on seek in Samsung AVPlay and hls2 returns
  // PLAYER_ERROR_NOT_SUPPORTED_FORMAT on tested Tizen 5.5 TVs. Keep HTTP MP4
  // only as the final fallback.
  const hlsCandidates = [
    primaryIsHls4 ? primary : urls?.hls4,
    primaryIsHls ? primary : undefined,
    urls?.hls,
    urls?.hls2
  ]
    .filter((url): url is string => !!url && /^https?:\/\//i.test(url))
    .map(url => withAc3Default(withHlsAudioIndex(url, audioIndex), preferAc3))
  const fallbackCandidates = [
    primaryIsHls ? undefined : primary,
    urls?.http
  ].filter((url): url is string => !!url && /^https?:\/\//i.test(url))
  return Array.from(new Set([...hlsCandidates, ...fallbackCandidates]))
}

/** Validated live stream candidates without firmware-incompatible suffixes. */
export function liveStreamCandidates(url: string): string[] {
  const trimmed = (url || '').trim()
  if (!trimmed) return []
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  if (!/^https?:\/\//i.test(normalized)) return []
  return [normalized]
}
