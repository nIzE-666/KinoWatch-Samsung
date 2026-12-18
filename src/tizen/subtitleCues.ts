import { readBoundedResponseBytes, ResponseTooLargeError } from '../utils/boundedResponse'

export interface SubtitleCue {
  start: number
  end: number
  text: string
}

export const MAX_SUBTITLE_BYTES = 4 * 1024 * 1024
export const MAX_SUBTITLE_CUES = 10000

/** Compact per-array prefix maximum of cue `end` times (avoids extra properties per cue object). */
const prefixMaxEndCache = new WeakMap<SubtitleCue[], Float64Array>()

function computePrefixMaxEnd(cues: SubtitleCue[]): Float64Array {
  const prefix = new Float64Array(cues.length)
  let maxEnd = -Infinity
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].end > maxEnd) maxEnd = cues[i].end
    prefix[i] = maxEnd
  }
  prefixMaxEndCache.set(cues, prefix)
  return prefix
}

function getPrefixMaxEnd(cues: SubtitleCue[]): Float64Array {
  const cached = prefixMaxEndCache.get(cues)
  if (cached && cached.length === cues.length) return cached
  return computePrefixMaxEnd(cues)
}

function timestamp(value: string): number {
  const parts = value.replace(',', '.').split(':').map(Number)
  if (parts.some(part => !Number.isFinite(part))) return NaN
  return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2]
    : parts.length === 2 ? parts[0] * 60 + parts[1] : NaN
}

/** SRT and WebVTT only. Render plain text, never subtitle markup as HTML. */
export function parseSubtitleCues(text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  for (const block of text.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n\s*\n/)) {
    if (cues.length >= MAX_SUBTITLE_CUES) break
    const lines = block.split('\n')
    const timing = lines.findIndex(line => line.includes('-->'))
    if (timing < 0) continue
    const match = lines[timing].trim().match(/^(\S+)\s+-->\s+(\S+)/)
    if (!match) continue
    const start = timestamp(match[1])
    const end = timestamp(match[2])
    const body = lines.slice(timing + 1).join('\n')
      .replace(/\{\\[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, '\u00A0')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
      .split('\n')
      .map(line => line.replace(/^[ \t]+|[ \t]+$/g, ''))
      .filter(line => line.length > 0)
      .join('\n')
    if (Number.isFinite(start) && end > start && body) cues.push({ start, end, text: body })
  }
  cues.sort((a, b) => a.start - b.start)
  computePrefixMaxEnd(cues)
  return cues
}

export function subtitleAt(cues: SubtitleCue[], seconds: number): string {
  if (cues.length === 0) return ''
  // Binary search to the latest started cue; walk back while any earlier cue
  // can still overlap `seconds` (bounded by precomputed `prefixMaxEnd`).
  let low = 0
  let high = cues.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (cues[mid].start <= seconds) low = mid + 1
    else high = mid
  }
  const prefixMaxEnd = getPrefixMaxEnd(cues)
  const active: string[] = []
  for (let i = low - 1; i >= 0; i--) {
    if (prefixMaxEnd[i] <= seconds) break
    if (cues[i].end > seconds) active.unshift(cues[i].text)
  }
  return active.join('\n')
}

export async function loadSubtitleCues(url: string, signal: AbortSignal): Promise<SubtitleCue[]> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Субтитры недоступны')
  let bytes: Uint8Array
  try {
    bytes = await readBoundedResponseBytes(response, MAX_SUBTITLE_BYTES, signal)
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      throw new Error('Слишком большой файл субтитров')
    }
    throw err
  }
  let text = new TextDecoder('utf-8').decode(bytes)
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('windows-1251').decode(bytes)
    } catch {
      // Keep UTF-8 decoded text when windows-1251 decoder is unavailable
    }
  }
  const cues = parseSubtitleCues(text)
  if (!cues.length) throw new Error('Поддерживаются текстовые субтитры SRT и WebVTT')
  return cues
}
