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
  return /\.mp4(?:\?|$|#)/i.test(url) || /[?&]format=mp4(?:&|$|#)/i.test(url)
}

export function isConfirmedHlsUrl(url?: string): boolean {
  return Boolean(url && /\.m3u8(?:\?|$|#)/i.test(url))
}

export type StreamCandidateType = 'hls' | 'hls4' | 'hls2' | 'http'

export interface TypedStreamCandidate {
  url: string
  type: StreamCandidateType
}

function stripAc3ParamForMatch(url: string): string {
  if (!url) return ''
  const hashIdx = url.indexOf('#')
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const queryIdx = base.indexOf('?')
  if (queryIdx < 0) return url
  const pathPart = base.slice(0, queryIdx)
  const kept = base.slice(queryIdx + 1)
    .split('&')
    .filter(seg => seg.toLowerCase() !== 'ac3default=1')
  return kept.length > 0 ? `${pathPart}?${kept.join('&')}${hash}` : `${pathPart}${hash}`
}

/** Find an HTTP MP4 fallback URL for HTML <video> playback at the given quality. */
export function findHttpMp4FallbackUrl(
  files: VideoFile[],
  quality: string,
  fallbackUrl?: string,
  streamingType?: string
): string | null {
  const file = files.find(f => f.quality === quality) || (files.length === 1 ? files[0] : undefined)
  if (file) {
    // When file metadata exists, ONLY trust its explicit url.http field —
    // never misclassify an opaque url.hls4 / url.hls2 / url.hls as MP4!
    const httpUrl = file.url.http
    return httpUrl && /^https?:\/\//i.test(httpUrl) ? httpUrl : null
  }
  const normalizedType = streamingType?.trim().toLowerCase()
  if (normalizedType === 'hls' || normalizedType === 'hls4' || normalizedType === 'hls2') {
    return null
  }
  if (!fallbackUrl || !/^https?:\/\//i.test(fallbackUrl) || isConfirmedHlsUrl(fallbackUrl)) {
    return null
  }
  if (normalizedType === 'http' || isHttpMp4Url(fallbackUrl) || !normalizedType) {
    return fallbackUrl
  }
  return null
}

/**
 * Resolve typed stream candidates at the selected quality.
 * By default (`allowMp4: false`), returns strictly confirmed HLS candidates so AVPlay.open
 * never receives an HTTP MP4 or opaque non-HLS URL (which stalls/exits on Tizen 5.5 seek).
 * Audio segment rewriting (`withHlsAudioIndex`) is applied ONLY to confirmed classic `'hls'`
 * candidates — NEVER to `'hls4'` or `'hls2'` (even if their filename contains `master-v1a1.m3u8`).
 */
export function typedStreamCandidates(
  primary: string,
  files: VideoFile[],
  quality: string,
  audioIndex: number,
  preferAc3 = false,
  streamingType?: string,
  options?: { allowMp4?: boolean }
): TypedStreamCandidate[] {
  const file = files.find(f => f.quality === quality) || (!quality && files.length === 1 ? files[0] : undefined)
  const urls = file?.url
  const normalizedType = streamingType?.trim().toLowerCase()

  const inferPrimaryType = (): StreamCandidateType | null => {
    if (!primary || !/^https?:\/\//i.test(primary)) return null
    if (isHttpMp4Url(primary, urls?.http)) return 'http'
    if (urls) {
      const pClean = stripAc3ParamForMatch(primary)
      if (urls.hls4 && pClean === stripAc3ParamForMatch(urls.hls4)) return 'hls4'
      if (urls.hls2 && pClean === stripAc3ParamForMatch(urls.hls2)) return 'hls2'
      if (
        urls.hls &&
        (
          pClean === stripAc3ParamForMatch(urls.hls) ||
          pClean === stripAc3ParamForMatch(withHlsAudioIndex(urls.hls, audioIndex))
        )
      ) {
        return 'hls'
      }
    }
    if (normalizedType === 'http') return 'http'
    if (normalizedType === 'hls4') return 'hls4'
    if (normalizedType === 'hls2') return 'hls2'
    if (normalizedType === 'hls') return 'hls'
    if (isConfirmedHlsUrl(primary)) return 'hls'
    return null
  }

  const primaryType = inferPrimaryType()
  const primaryIsHls = primaryType === 'hls' || primaryType === 'hls4' || primaryType === 'hls2'

  const orderedFallbacks: Array<{ url?: string; type: 'hls' | 'hls4' | 'hls2' }> =
    normalizedType === 'hls4'
      ? [{ url: urls?.hls4, type: 'hls4' }, { url: urls?.hls, type: 'hls' }, { url: urls?.hls2, type: 'hls2' }]
      : normalizedType === 'hls2'
        ? [{ url: urls?.hls2, type: 'hls2' }, { url: urls?.hls, type: 'hls' }, { url: urls?.hls4, type: 'hls4' }]
        : [{ url: urls?.hls, type: 'hls' }, { url: urls?.hls4, type: 'hls4' }, { url: urls?.hls2, type: 'hls2' }]

  // Always preserve confirmed primary HLS first, then order remaining HLS variants according to
  // streamingType (default classic hls -> hls4 -> hls2).
  const rawHls: Array<{ url?: string; type: 'hls' | 'hls4' | 'hls2' }> = [
    ...(primaryIsHls ? [{ url: primary, type: primaryType }] : []),
    ...orderedFallbacks
  ]

  const seen = new Set<string>()
  const result: TypedStreamCandidate[] = []

  for (const entry of rawHls) {
    if (!entry.url || !/^https?:\/\//i.test(entry.url) || isHttpMp4Url(entry.url, urls?.http)) {
      continue
    }
    const audioAdjusted = entry.type === 'hls' ? withHlsAudioIndex(entry.url, audioIndex) : entry.url
    const finalUrl = withAc3Default(audioAdjusted, preferAc3)
    if (!seen.has(finalUrl)) {
      seen.add(finalUrl)
      result.push({ url: finalUrl, type: entry.type })
    }
  }

  if (!options?.allowMp4) {
    return result
  }

  const rawMp4: Array<string | undefined> = [
    primaryIsHls ? undefined : primary,
    urls?.http
  ]
  for (const mp4Url of rawMp4) {
    if (!mp4Url || !/^https?:\/\//i.test(mp4Url)) continue
    if (!seen.has(mp4Url)) {
      seen.add(mp4Url)
      result.push({ url: mp4Url, type: 'http' })
    }
  }
  return result
}

/**
 * Use only URLs supplied by the service, at the selected quality.
 * By default (`allowMp4: false`), returns strictly confirmed HLS candidates so AVPlay.open
 * never receives an HTTP MP4 or opaque non-HLS URL (which stalls/exits on Tizen 5.5 seek).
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
  return typedStreamCandidates(primary, files, quality, audioIndex, preferAc3, streamingType, options).map(c => c.url)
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
