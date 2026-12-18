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

export function parseSubtitleTimestamp(value: string): number {
  const parts = value.replace(',', '.').split(':').map(Number)
  if (parts.some(part => !Number.isFinite(part))) return NaN
  return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2]
    : parts.length === 2 ? parts[0] * 60 + parts[1] : NaN
}

/**
 * Incrementally scan SRT/WebVTT cue blocks line-by-line with early exit at `maxCues`
 * (never splitting the entire subtitle file into an array upfront, #62).
 */
export function scanSubtitleBlocks(
  text: string,
  maxCues: number,
  onCue: (startRaw: string, endRaw: string, settings: string, bodyLines: string[]) => boolean
): void {
  const len = text.length
  let pos = len > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0
  let emitted = 0
  const blockLines: string[] = []

  const flushBlock = () => {
    if (blockLines.length === 0 || emitted >= maxCues) {
      blockLines.length = 0
      return
    }
    let timingIdx = -1
    for (let i = 0; i < blockLines.length; i += 1) {
      if (blockLines[i].includes('-->')) {
        timingIdx = i
        break
      }
    }
    if (timingIdx >= 0) {
      const match = blockLines[timingIdx].trim().match(/^(\S+)\s+-->\s+(\S+)(.*)$/)
      if (match) {
        const bodyLines = blockLines.slice(timingIdx + 1)
        if (onCue(match[1], match[2], match[3] || '', bodyLines)) {
          emitted += 1
        }
      }
    }
    blockLines.length = 0
  }

  while (pos < len && emitted < maxCues) {
    const nl = text.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    let cleanEnd = lineEnd
    if (cleanEnd > pos && text.charCodeAt(cleanEnd - 1) === 13) {
      cleanEnd -= 1
    }
    const line = text.slice(pos, cleanEnd)
    pos = nl === -1 ? len : nl + 1

    if (line.trim().length === 0) {
      flushBlock()
    } else {
      blockLines.push(line)
    }
  }
  if (emitted < maxCues) {
    flushBlock()
  }
}

/** SRT and WebVTT only. Render plain text, never subtitle markup as HTML. */
export function parseSubtitleCues(text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  scanSubtitleBlocks(text, MAX_SUBTITLE_CUES, (startRaw, endRaw, _settings, bodyLines) => {
    const start = parseSubtitleTimestamp(startRaw)
    const end = parseSubtitleTimestamp(endRaw)
    if (!Number.isFinite(start) || !(end > start)) return false
    const body = bodyLines.join('\n')
      .replace(/\{\\[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, '\u00A0')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
      .split('\n')
      .map(line => line.replace(/^[ \t]+|[ \t]+$/g, ''))
      .filter(line => line.length > 0)
      .join('\n')
    if (!body) return false
    cues.push({ start, end, text: body })
    return true
  })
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
