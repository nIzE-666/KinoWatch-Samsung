export const QUALITY_ORDER = ['2160p', '1080p', '720p', '480p'] as const

export interface MediaVideoFile {
  quality: string
  codec?: string
  h265?: boolean
  hevc?: boolean
  hdr?: boolean
  profile?: string
  bitDepth?: number
  url: { http?: string; hls?: string; hls2?: string; hls4?: string }
}

const HEVC_CODEC_RE = /\b(?:hevc|h\.?265|hev1|hvc1|x265)\b/i
const MAIN10_RE = /\b(?:main\s*10|10\s*-?bit|hdr10\+?|dolby\s*vision|dv|hlg|p010)\b|hvc1\.2\.|hev1\.2\./i
const EIGHT_BIT_RE = /\b(?:main\s*8|8\s*-?bit)\b/i
const URL_HEVC_MAIN10_RE = /(?:hevc|h265|x265).*?(?:main10|10bit|hdr)|(?:main10|10bit|hdr).*?(?:hevc|h265|x265)/i
const URL_HEVC_TOKEN_RE = /(?:^|[/_.-])(?:hevc|h265|x265|main10|10bit)(?:$|[/_.-])/i

/** Detect HEVC Main10 / 10-bit H.265 file variants unsafe on TU7000 AVPlay. Allows 4K AVC/H.264. */
export function isUnsafeHevcMain10File(file?: MediaVideoFile | null): boolean {
  if (!file) return false
  const codecStr = file.codec || ''
  const profileStr = file.profile || ''
  const isHevcMeta = Boolean(file.hevc || file.h265 || HEVC_CODEC_RE.test(codecStr))
  const isTenBitOrHdr = Boolean(
    file.hdr ||
    (typeof file.bitDepth === 'number' && file.bitDepth >= 10) ||
    MAIN10_RE.test(profileStr) ||
    MAIN10_RE.test(codecStr)
  )
  if (isHevcMeta && isTenBitOrHdr) return true
  if (isHevcMeta && (!profileStr || !EIGHT_BIT_RE.test(profileStr)) && !(typeof file.bitDepth === 'number' && file.bitDepth <= 8)) {
    return true
  }
  const urls = [file.url?.hls, file.url?.hls4, file.url?.hls2, file.url?.http].filter(Boolean) as string[]
  if (urls.some(u => URL_HEVC_MAIN10_RE.test(u) || (file.hdr && URL_HEVC_TOKEN_RE.test(u)))) {
    return true
  }
  return false
}

export function filterSafeVideoFiles<T extends MediaVideoFile>(files: T[], unsafeModel: boolean): T[] {
  if (!unsafeModel) return files
  return files.filter(file => !isUnsafeHevcMain10File(file))
}

export function getAvailableQualities(
  files?: Array<{ quality: string }> | null
): string[] {
  if (!files || files.length === 0) return []
  return QUALITY_ORDER.filter(q => files.some(f => f.quality === q))
}

export type ResolvedStreamType = 'hls' | 'hls4' | 'hls2' | 'http'

export interface ResolvedStreamSelection {
  url: string
  type: ResolvedStreamType
}

export function getStreamUrlWithType(
  files: MediaVideoFile[],
  preferredQuality?: string,
  streamingType?: string,
  options?: { preferClassicHls?: boolean; preferHttp?: boolean }
): ResolvedStreamSelection | null {
  if (!files || files.length === 0) return null

  const qualityOrder = [...QUALITY_ORDER]

  let selectedFile = files[0]

  if (preferredQuality) {
    const preferred = files.find(f => f.quality === preferredQuality)
    if (preferred) selectedFile = preferred
  } else {
    for (const quality of qualityOrder) {
      const found = files.find(f => f.quality === quality)
      if (found) {
        selectedFile = found
        break
      }
    }
  }

  const url = selectedFile.url
  const rawType = streamingType?.trim().toLowerCase()
  const type: ResolvedStreamType | undefined =
    rawType === 'hls' || rawType === 'hls4' || rawType === 'hls2' || rawType === 'http'
      ? rawType
      : undefined

  if (options?.preferHttp && url.http) return { url: url.http, type: 'http' }

  // Respect an explicit user/device streamingType (http, hls4, hls2, hls) before preferClassicHls.
  if (type && url[type]) return { url: url[type]!, type }

  // Classic HLS embeds озвучка as master-v1a1/a2… — faster startup and needed for builtin/MSE track switch.
  if (options?.preferClassicHls && url.hls) {
    return { url: url.hls, type: 'hls' }
  }

  const fallbackOrder: ResolvedStreamType[] = options?.preferClassicHls
    ? ['hls', 'hls4', 'hls2', 'http']
    : ['hls4', 'hls2', 'hls', 'http']

  for (const key of fallbackOrder) {
    if (url[key]) return { url: url[key]!, type: key }
  }

  return null
}

export function getStreamUrl(
  files: MediaVideoFile[],
  preferredQuality?: string,
  streamingType?: string,
  options?: { preferClassicHls?: boolean; preferHttp?: boolean }
): string | null {
  return getStreamUrlWithType(files, preferredQuality, streamingType, options)?.url ?? null
}

const HLS_AUDIO_SEGMENT_RE = /((?:master|index)-v\d+-?a)\d+/i

export function hasHlsAudioSegment(streamUrl?: string): boolean {
  return !!streamUrl && HLS_AUDIO_SEGMENT_RE.test(streamUrl)
}

/** Kinopub classic HLS: switch озвучка via master-v1aN / index-v1-aN playlist segment */
export function withHlsAudioIndex(streamUrl: string, audioListIndex: number): string {
  if (!streamUrl || audioListIndex < 0) return streamUrl
  if (HLS_AUDIO_SEGMENT_RE.test(streamUrl)) {
    return streamUrl.replace(HLS_AUDIO_SEGMENT_RE, `$1${audioListIndex + 1}`)
  }
  return streamUrl
}
