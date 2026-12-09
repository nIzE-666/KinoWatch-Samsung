export const QUALITY_ORDER = ['2160p', '1080p', '720p', '480p'] as const

export function getAvailableQualities(
  files?: Array<{ quality: string }> | null
): string[] {
  if (!files || files.length === 0) return []
  return QUALITY_ORDER.filter(q => files.some(f => f.quality === q))
}

export function getStreamUrl(
  files: Array<{ quality: string; url: { http?: string; hls?: string; hls2?: string; hls4?: string } }>,
  preferredQuality?: string,
  streamingType?: string,
  options?: { preferClassicHls?: boolean; preferHttp?: boolean }
): string | null {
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
  const type = streamingType?.trim().toLowerCase() as keyof typeof url | undefined

  if (options?.preferHttp && url.http) return url.http

  // Classic HLS embeds озвучка as master-v1a1/a2… — faster startup and needed for builtin/MSE track switch.
  // Never override an explicit user preference for hls4 or hls2.
  if (options?.preferClassicHls && type !== 'hls4' && type !== 'hls2' && url.hls) {
    return url.hls
  }

  if (type && url[type]) return url[type]

  const fallbackOrder: (keyof typeof url)[] = options?.preferClassicHls
    ? ['hls', 'hls4', 'hls2', 'http']
    : ['hls4', 'hls2', 'hls', 'http']

  for (const key of fallbackOrder) {
    if (url[key]) return url[key]
  }

  return null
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
