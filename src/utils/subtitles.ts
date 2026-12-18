import type { Subtitle } from '../api/kinopub'
import { MAX_SUBTITLE_BYTES, MAX_SUBTITLE_CUES, parseSubtitleTimestamp, scanSubtitleBlocks } from '../tizen/subtitleCues'
import { readBoundedResponseBytes } from './boundedResponse'

const SUBTITLE_LANG_NAMES: Record<string, string> = {
  rus: 'Русский', ru: 'Русский',
  eng: 'English', en: 'English',
  ukr: 'Українська', uk: 'Українська',
  bel: 'Беларуская', be: 'Беларуская',
  tur: 'Türkçe', tr: 'Türkçe',
  deu: 'Deutsch', de: 'Deutsch', ger: 'Deutsch',
  fra: 'Français', fr: 'Français', fre: 'Français',
  spa: 'Español', es: 'Español',
  por: 'Português', pt: 'Português',
  ita: 'Italiano', it: 'Italiano',
  pol: 'Polski', pl: 'Polski',
  ces: 'Čeština', cs: 'Čeština', cze: 'Čeština',
  slk: 'Slovenčina', sk: 'Slovenčina', slo: 'Slovenčina',
  slv: 'Slovenščina', sl: 'Slovenščina',
  hun: 'Magyar', hu: 'Magyar',
  ron: 'Română', ro: 'Română', rum: 'Română',
  bul: 'Български', bg: 'Български',
  hrv: 'Hrvatski', hr: 'Hrvatski',
  srp: 'Srpski', sr: 'Srpski',
  bos: 'Bosanski', bs: 'Bosanski',
  mkd: 'Македонски', mk: 'Македонски', mac: 'Македонски',
  dut: 'Nederlands', nld: 'Nederlands', nl: 'Nederlands',
  nor: 'Norsk', no: 'Norsk', nob: 'Norsk', nno: 'Norsk',
  swe: 'Svenska', sv: 'Svenska',
  dan: 'Dansk', da: 'Dansk',
  fin: 'Suomi', fi: 'Suomi',
  est: 'Eesti', et: 'Eesti',
  lav: 'Latviešu', lv: 'Latviešu',
  lit: 'Lietuvių', lt: 'Lietuvių',
  ice: 'Icelandic', isl: 'Icelandic', is: 'Icelandic',
  ell: 'Greek', el: 'Greek', gre: 'Greek',
  cat: 'Català', ca: 'Català',
  tha: 'Thai', th: 'Thai',
  chi: 'Chinese', zho: 'Chinese', zh: 'Chinese', cmn: 'Chinese',
  kor: 'Korean', ko: 'Korean',
  jpn: 'Japanese', ja: 'Japanese',
  vie: 'Vietnamese', vi: 'Vietnamese',
  ind: 'Indonesia', id: 'Indonesia',
  msa: 'Melayu', may: 'Melayu', ms: 'Melayu',
  fil: 'Filipino', tl: 'Filipino', tgl: 'Filipino',
  ara: 'Arabic', ar: 'Arabic',
  heb: 'Hebrew', he: 'Hebrew',
  fas: 'Persian', fa: 'Persian', per: 'Persian',
  hin: 'Hindi', hi: 'Hindi',
  kaz: 'Қазақша', kk: 'Қазақша',
  aze: 'Azərbaycan', az: 'Azərbaycan',
  uzb: 'Oʻzbek', uz: 'Oʻzbek',
  geo: 'Georgian', kat: 'Georgian', ka: 'Georgian',
  arm: 'Armenian', hye: 'Armenian', hy: 'Armenian',
  mon: 'Монгол', mn: 'Монгол',
}

function normalizeSubtitleLang(lang: string): string {
  return (lang || '')
    .trim()
    .toLowerCase()
    .replace(/[_/]/g, '-')
    .replace(/-forced$/, '')
    .split('-')[0]
}

/** Human-readable language label for a subtitle track. */
export function subtitleLanguageLabel(lang: string, forced = false): string {
  const code = normalizeSubtitleLang(lang)
  const name = SUBTITLE_LANG_NAMES[code] || (code ? code.toUpperCase() : 'SUB')
  return forced || /-forced$/i.test(lang || '') ? `${name} Forced` : name
}

const SUBTITLE_LANG_PRIORITY: Record<string, number> = {
  ru: 0, rus: 0,
  uk: 1, ukr: 1,
  en: 2, eng: 2,
}

function isForcedSubtitle(sub: { lang: string; forced?: boolean }): boolean {
  return Boolean(sub.forced) || /-forced$/i.test(sub.lang || '')
}

/** RU / UK / EN first, then A–Z by visible name. Forced stays next to its language. */
export function sortSubtitleTracks<T extends { lang: string; forced?: boolean }>(subs: T[]): T[] {
  return subs
    .map((sub, index) => ({ sub, index }))
    .sort((a, b) => {
      const pa = SUBTITLE_LANG_PRIORITY[normalizeSubtitleLang(a.sub.lang)] ?? 100
      const pb = SUBTITLE_LANG_PRIORITY[normalizeSubtitleLang(b.sub.lang)] ?? 100
      if (pa !== pb) return pa - pb
      if (pa === 100) {
        const byName = subtitleLanguageLabel(a.sub.lang, false).localeCompare(
          subtitleLanguageLabel(b.sub.lang, false),
          'uk'
        )
        if (byName !== 0) return byName
      }
      const forced = Number(isForcedSubtitle(a.sub)) - Number(isForcedSubtitle(b.sub))
      if (forced !== 0) return forced
      return a.index - b.index
    })
    .map(({ sub }) => sub)
}

/**
 * Collapse duplicate language codes for item metadata, e.g.
 * RUS RUS RUS ENG ENG → "Русский ×3 · English ×2"
 */
export function summarizeSubtitleTracks(subs: Subtitle[]): string {
  const counts = new Map<string, number>()
  for (const sub of sortSubtitleTracks(subs)) {
    const label = subtitleLanguageLabel(sub.lang, sub.forced)
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  return Array.from(counts.entries())
    .map(([label, count]) => (count > 1 ? `${label} ×${count}` : label))
    .join(' · ')
}

/** Convert remote SRT (or plain text) to a blob: URL for <track src>. ValeraGin-style lazy convert. */
export async function convertSrtUrlToVtt(src: string, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) return null
  try {
    const response = await fetch(src, signal ? { signal } : undefined)
    if (!response.ok || signal?.aborted) return null

    const buffer = await readBoundedResponseBytes(response, MAX_SUBTITLE_BYTES, signal)
    if (signal?.aborted) return null
    let text = new TextDecoder('utf-8').decode(buffer)
    if (text.includes('�')) {
      try {
        text = new TextDecoder('windows-1251').decode(buffer)
      } catch {
        // keep utf-8
      }
    }

    if (signal?.aborted) return null
    const vttBody = srtToVtt(text, MAX_SUBTITLE_CUES)

    if (signal?.aborted) return null
    const blob = new Blob([vttBody], { type: 'text/vtt' })
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

/**
 * Convert SRT or normalize WebVTT into a bounded WebVTT string capped at
 * `maxCues` (default 10,000) via sequential scanning, preserving valid
 * WebVTT cue settings (#62).
 */
export function srtToVtt(input: string, maxCues: number = MAX_SUBTITLE_CUES): string {
  const parts: string[] = ['WEBVTT\n\n']
  scanSubtitleBlocks(input, maxCues, (startRaw, endRaw, settings, bodyLines) => {
    const start = parseSubtitleTimestamp(startRaw)
    const end = parseSubtitleTimestamp(endRaw)
    if (!Number.isFinite(start) || !(end > start)) return false
    const nonEmptyBody = bodyLines.filter(line => line.trim().length > 0)
    if (nonEmptyBody.length === 0) return false
    const normalizedStart = startRaw.replace(/,/g, '.')
    const normalizedEnd = endRaw.replace(/,/g, '.')
    const trimmedSettings = settings ? settings.trim() : ''
    const cleanSettings = trimmedSettings ? ` ${trimmedSettings}` : ''
    parts.push(`${normalizedStart} --> ${normalizedEnd}${cleanSettings}\n${nonEmptyBody.join('\n')}\n\n`)
    return true
  })
  return parts.join('')
}

export function isSrtUrl(url: string, file?: string): boolean {
  const target = `${file || ''} ${url}`.toLowerCase()
  return target.includes('.srt')
}
