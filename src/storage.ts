import { isTizen } from './platform/tizen'

const STORAGE_KEY = 'kpuppy_tokens'
const SETTINGS_KEY = 'kpuppy_settings'
const TRUSTED_API_ORIGIN_KEY = 'kpuppy_trusted_api_origin'
const RETURN_TO_KEY = 'kpuppy_return_to'
const CONTENT_TYPES_KEY = 'kpuppy_content_types'

export interface Tokens {
  access: string
  refresh: string
  expiresAt: number
}

export type VideoQuality = '2160p' | '1080p' | '720p' | '480p' | 'auto'
export type PlayerType = 'native' | 'builtin'
export type DisplayMode = 'letterbox' | 'fullscreen' | 'auto'
export type SubtitleSize = 'small' | 'medium' | 'large' | 'xlarge'
export type SubtitleBackground = 'translucent' | 'solid' | 'none'
export type SubtitlePosition = 'bottom' | 'lower' | 'raised'

export const PROTECTED_MENU_ITEMS = ['home', 'settings', 'user'] as const
export const OPTIONAL_MENU_ITEMS = [
  'search',
  'history',
  'movies',
  'series',
  'concerts',
  '3d',
  'docs',
  'tvshows',
  'livetv',
  'collections',
  'bookmarks',
  'watching'
] as const

const PROTECTED_MENU_SET = new Set<string>(PROTECTED_MENU_ITEMS)

export function sanitizeHiddenMenuItems(items?: ReadonlyArray<string> | null): string[] {
  if (!Array.isArray(items)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of items) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || PROTECTED_MENU_SET.has(id) || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

export interface LocalSettings {
  defaultQuality: VideoQuality
  playerType: PlayerType
  showContinueWatching: boolean
  /** Keep side menu labels visible even when focus is in content. */
  pinSideMenu: boolean
  displayMode?: DisplayMode
  subtitleSize?: SubtitleSize
  subtitleBackground?: SubtitleBackground
  subtitlePosition?: SubtitlePosition
  preferAc3?: boolean
  apiBaseUrl?: string
  hideAnime?: boolean
  hiddenMenuItems?: string[]
  showActorPortraits?: boolean
  enableIntroSkip?: boolean
  autoSkipIntro?: boolean
  showEpisodeSchedule?: boolean
}

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'letterbox' || value === 'fullscreen' || value === 'auto'
}

export const DEFAULT_API_BASES = ['https://api.service-kp.com'] as const

export function normalizeApiBaseUrl(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const schemeIdx = trimmed.indexOf('://')
  if (schemeIdx === -1) return undefined
  const afterScheme = trimmed.slice(schemeIdx + 3)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (!authority || authority.includes('@')) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return undefined
    if (!parsed.hostname) return undefined
    if (parsed.username || parsed.password) return undefined
    if (parsed.search || parsed.hash) return undefined
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${pathname}`
  } catch {
    return undefined
  }
}

export function isTrustedDefaultApiBase(url?: string | null): boolean {
  const normalized = normalizeApiBaseUrl(url)
  if (!normalized) return false
  return (DEFAULT_API_BASES as readonly string[]).includes(normalized)
}

export function getApiBaseOrigin(url?: string | null): string | null {
  const normalized = normalizeApiBaseUrl(url)
  if (!normalized) return null
  try {
    return new URL(normalized).origin
  } catch {
    return null
  }
}

export function getTrustedCustomApiOrigin(): string | null {
  const raw = readStorage(TRUSTED_API_ORIGIN_KEY)
  if (!raw) return null
  const normalized = normalizeApiBaseUrl(raw)
  const origin = normalized ? getApiBaseOrigin(normalized) : null
  if (!origin || origin !== normalized || isTrustedDefaultApiBase(origin)) {
    removeStorage(TRUSTED_API_ORIGIN_KEY)
    return null
  }
  return origin
}

export function trustCustomApiOrigin(url?: string | null): string | null {
  const origin = getApiBaseOrigin(url)
  if (!origin || isTrustedDefaultApiBase(origin)) {
    removeStorage(TRUSTED_API_ORIGIN_KEY)
    return null
  }
  writeStorage(TRUSTED_API_ORIGIN_KEY, origin)
  return origin
}

export function revokeTrustedCustomApiOrigin(): void {
  removeStorage(TRUSTED_API_ORIGIN_KEY)
}

export function isTrustedApiBaseUrl(url?: string | null): boolean {
  const normalized = normalizeApiBaseUrl(url)
  if (!normalized) return false
  if (isTrustedDefaultApiBase(normalized)) return true
  const origin = getApiBaseOrigin(normalized)
  const trusted = getTrustedCustomApiOrigin()
  return Boolean(origin && trusted && origin === trusted)
}

export function getApiBaseUrl(): string | undefined {
  const configured = getLocalSettings().apiBaseUrl
  return isTrustedApiBaseUrl(configured) ? configured : undefined
}

const DEFAULT_SETTINGS: LocalSettings = {
  defaultQuality: 'auto',
  playerType: 'builtin',
  showContinueWatching: true,
  pinSideMenu: false
}

/** webOS may throw when storage is disabled — never let that crash boot. */
export function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch (err) {
    if (import.meta.env.DEV) console.warn('localStorage read failed:', err)
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch (err) {
    if (import.meta.env.DEV) console.warn('localStorage write failed:', err)
  }
}

export function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch (err) {
    if (import.meta.env.DEV) console.warn('localStorage remove failed:', err)
  }
}

let cachedSettingsRaw: string | null | undefined = undefined
let cachedSettingsTizen: boolean | undefined = undefined
let cachedSettingsValue: LocalSettings | null = null

let cachedTokensRaw: string | null | undefined = undefined
let cachedTokensValue: Tokens | null = null
let authSessionGeneration = 0

export function getAuthSessionGeneration(): number {
  return authSessionGeneration
}

export function bumpAuthSessionGeneration(): number {
  authSessionGeneration += 1
  return authSessionGeneration
}

export function getLocalSettings(): LocalSettings {
  const data = readStorage(SETTINGS_KEY)
  const tizen = isTizen()
  if (data === cachedSettingsRaw && tizen === cachedSettingsTizen && cachedSettingsValue) {
    return { ...cachedSettingsValue }
  }
  const defaults = tizen ? { ...DEFAULT_SETTINGS, playerType: 'native' as const } : { ...DEFAULT_SETTINGS }
  let resolved: LocalSettings
  if (!data) {
    resolved = defaults
  } else {
    try {
      const parsed = JSON.parse(data) as Partial<LocalSettings>
      resolved = { ...defaults, ...parsed }
      if ('apiBaseUrl' in resolved) {
        const sanitized = normalizeApiBaseUrl(resolved.apiBaseUrl)
        if (sanitized) {
          resolved.apiBaseUrl = sanitized
        } else {
          delete resolved.apiBaseUrl
          if (parsed.apiBaseUrl !== undefined) {
            const cleaned: Record<string, unknown> = { ...parsed }
            delete cleaned.apiBaseUrl
            const cleanedRaw = JSON.stringify(cleaned)
            writeStorage(SETTINGS_KEY, cleanedRaw)
            cachedSettingsRaw = cleanedRaw
            cachedSettingsTizen = tizen
            cachedSettingsValue = resolved
            return { ...resolved }
          }
        }
      }
    } catch {
      resolved = defaults
    }
  }
  cachedSettingsRaw = data
  cachedSettingsTizen = tizen
  cachedSettingsValue = resolved
  return { ...resolved }
}

export function saveLocalSettings(settings: Partial<LocalSettings>): void {
  const current = getLocalSettings()
  const next: LocalSettings = { ...current, ...settings }
  if ('apiBaseUrl' in settings) {
    const normalized = normalizeApiBaseUrl(settings.apiBaseUrl)
    const trustedOrigin = getTrustedCustomApiOrigin()
    const nextOrigin = normalized ? getApiBaseOrigin(normalized) : null
    if (!nextOrigin || isTrustedDefaultApiBase(nextOrigin) || (trustedOrigin && trustedOrigin !== nextOrigin)) {
      revokeTrustedCustomApiOrigin()
    }
    if (normalized) {
      next.apiBaseUrl = normalized
    } else {
      delete next.apiBaseUrl
    }
  }
  if ('hiddenMenuItems' in settings) {
    const sanitized = sanitizeHiddenMenuItems(settings.hiddenMenuItems)
    if (sanitized.length > 0) {
      next.hiddenMenuItems = sanitized
    } else {
      delete next.hiddenMenuItems
    }
  }
  const raw = JSON.stringify(next)
  writeStorage(SETTINGS_KEY, raw)
  cachedSettingsRaw = raw
  cachedSettingsTizen = isTizen()
  cachedSettingsValue = next
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('kpuppy-settings-changed'))
  }
}

export function saveTokens(tokens: Tokens, options?: { newSession?: boolean }): void {
  if (options?.newSession) {
    bumpAuthSessionGeneration()
  }
  const raw = JSON.stringify(tokens)
  writeStorage(STORAGE_KEY, raw)
  cachedTokensRaw = raw
  cachedTokensValue = { ...tokens }
}

export function getTokens(): Tokens | null {
  const data = readStorage(STORAGE_KEY)
  if (data === cachedTokensRaw) {
    return cachedTokensValue ? { ...cachedTokensValue } : null
  }
  if (!data) {
    cachedTokensRaw = data
    cachedTokensValue = null
    return null
  }

  try {
    const parsed = JSON.parse(data) as Tokens
    cachedTokensRaw = data
    cachedTokensValue = parsed
    return { ...parsed }
  } catch {
    cachedTokensRaw = data
    cachedTokensValue = null
    return null
  }
}

export function clearTokens(): void {
  bumpAuthSessionGeneration()
  removeStorage(STORAGE_KEY)
  cachedTokensRaw = null
  cachedTokensValue = null
}

export function isAuthenticated(): boolean {
  const tokens = getTokens()
  if (!tokens) return false

  return Date.now() < tokens.expiresAt
}

export interface ReturnToState {
  itemId: number | null
  seriesId: number | null
  selectedMenuId: string
  screenFocus?: Record<string, { row: number; col: number }>
}

export function saveReturnTo(state: ReturnToState): void {
  writeStorage(RETURN_TO_KEY, JSON.stringify(state))
}

export function getReturnTo(): ReturnToState | null {
  const data = readStorage(RETURN_TO_KEY)
  if (!data) return null

  try {
    return JSON.parse(data) as ReturnToState
  } catch {
    return null
  }
}

export function clearReturnTo(): void {
  removeStorage(RETURN_TO_KEY)
}

export interface CachedContentType {
  id: string
  title: string
}

export interface CachedContentTypes {
  types: CachedContentType[]
  fetchedAt: number
}

const CONTENT_TYPES_TTL = 24 * 60 * 60 * 1000

export function getContentTypesCache(): CachedContentType[] | null {
  const data = readStorage(CONTENT_TYPES_KEY)
  if (!data) return null

  try {
    const cached = JSON.parse(data) as CachedContentTypes
    if (Date.now() - cached.fetchedAt > CONTENT_TYPES_TTL) {
      return null
    }
    return cached.types
  } catch {
    return null
  }
}

export function saveContentTypesCache(types: CachedContentType[]): void {
  const cached: CachedContentTypes = {
    types,
    fetchedAt: Date.now()
  }
  writeStorage(CONTENT_TYPES_KEY, JSON.stringify(cached))
}


const AUDIO_PREF_PREFIX = 'kpuppy_audio_'
const AUDIO_PREF_INDEX_KEY = 'kpuppy_audio_index'
export const AUDIO_PREF_LIMIT = 100

function readAudioPrefIndex(): number[] {
  const data = readStorage(AUDIO_PREF_INDEX_KEY)
  if (!data) return []
  try {
    const parsed = JSON.parse(data)
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : []
  } catch {
    return []
  }
}

export interface SavedAudioPreference {
  id: number
  name: string
}

/** Normalize codec for labels. AAC is the default — omit it (Kinopub web style). */
export function formatAudioCodec(codec?: string | null): string {
  const value = (codec || '').trim().toUpperCase()
  if (!value || value === 'AAC') return ''
  return value
}

/** Display / preference label: «Дубляж (RUS)» or «Дубляж (RUS) AC3». */
export function getAudioTrackName(audio: {
  lang?: string
  codec?: string | null
  type?: { title?: string } | null
  author?: { title?: string } | null
}): string {
  const typeTitle = (audio.type?.title || '').trim()
  const authorTitle = (audio.author?.title || '').trim()
  const lang = (audio.lang || '').toUpperCase()
  const codec = formatAudioCodec(audio.codec)
  let base = ''
  if (typeTitle && authorTitle) {
    base = `${typeTitle}, ${authorTitle}${lang ? ` (${lang})` : ''}`
  } else if (typeTitle) {
    base = `${typeTitle}${lang ? ` (${lang})` : ''}`
  } else if (authorTitle) {
    base = `${authorTitle}${lang ? ` (${lang})` : ''}`
  } else {
    base = lang
  }
  if (codec && base) return `${base} ${codec}`
  return base || codec
}

/** Preference match without codec (legacy labels / cross-episode). */
export function getAudioTrackBaseName(audio: {
  lang?: string
  type?: { title?: string } | null
  author?: { title?: string } | null
}): string {
  return getAudioTrackName({ ...audio, codec: null })
}

function stripAudioCodecSuffix(name: string): string {
  return name.replace(/\s+(AAC|AC3|E-?AC3|EAC3|DTS(?:-?HD)?|TRUEHD|FLAC|MP3|OPUS)\s*$/i, '').trim()
}

export function getSavedAudioPreference(itemId: number): SavedAudioPreference | null {
  const data = readStorage(`${AUDIO_PREF_PREFIX}${itemId}`)
  if (!data) return null
  try {
    const parsed = JSON.parse(data) as SavedAudioPreference
    if (!parsed || typeof parsed.name !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

export function saveAudioPreference(itemId: number, audio: {
  id: number
  lang?: string
  codec?: string | null
  type?: { title?: string } | null
  author?: { title?: string } | null
}): void {
  const pref: SavedAudioPreference = {
    id: audio.id,
    name: getAudioTrackName(audio)
  }
  writeStorage(`${AUDIO_PREF_PREFIX}${itemId}`, JSON.stringify(pref))
  const index = readAudioPrefIndex().filter(id => id !== itemId)
  index.push(itemId)
  if (index.length > AUDIO_PREF_LIMIT) {
    const evicted = index.splice(0, index.length - AUDIO_PREF_LIMIT)
    for (const oldId of evicted) {
      removeStorage(`${AUDIO_PREF_PREFIX}${oldId}`)
    }
  }
  writeStorage(AUDIO_PREF_INDEX_KEY, JSON.stringify(index))
}

const PLAYBACK_PROGRESS_KEY = 'kpuppy_playback_progress'
const PLAYBACK_PROGRESS_LIMIT = 40

type LocalPlaybackMap = Record<string, { time: number; updatedAt: number }>

export function playbackProgressKey(itemId: number, video?: number, season?: number): string {
  return `${itemId}:${season ?? ''}:${video ?? 1}`
}

function readPlaybackProgressMap(): LocalPlaybackMap {
  const data = readStorage(PLAYBACK_PROGRESS_KEY)
  if (!data) return {}
  try {
    const parsed = JSON.parse(data) as LocalPlaybackMap
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writePlaybackProgressMap(map: LocalPlaybackMap): void {
  const entries = Object.entries(map)
  if (entries.length <= PLAYBACK_PROGRESS_LIMIT) {
    writeStorage(PLAYBACK_PROGRESS_KEY, JSON.stringify(map))
    return
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
  const trimmed: LocalPlaybackMap = {}
  for (const [key, value] of entries.slice(0, PLAYBACK_PROGRESS_LIMIT)) {
    trimmed[key] = value
  }
  writeStorage(PLAYBACK_PROGRESS_KEY, JSON.stringify(trimmed))
}

/** Sync snapshot so a power-off still has the last known position. */
export function saveLocalPlaybackProgress(
  itemId: number,
  time: number,
  video?: number,
  season?: number
): void {
  const seconds = Math.floor(time)
  if (itemId <= 0 || seconds <= 0) return
  const map = readPlaybackProgressMap()
  map[playbackProgressKey(itemId, video, season)] = { time: seconds, updatedAt: Date.now() }
  writePlaybackProgressMap(map)
}

export function getLocalPlaybackProgress(
  itemId: number,
  video?: number,
  season?: number
): number {
  const entry = readPlaybackProgressMap()[playbackProgressKey(itemId, video, season)]
  return entry?.time ?? 0
}

export function clearAllPlaybackProgress(): void {
  removeStorage(PLAYBACK_PROGRESS_KEY)
}

export function findAudioIndex(
  audios: Array<{ id: number; lang?: string; codec?: string | null; type?: { title?: string } | null; author?: { title?: string } | null }>,
  saved: SavedAudioPreference | null
): number {
  if (!saved || audios.length === 0) return 0
  const byId = audios.findIndex(a => a.id === saved.id)
  if (byId >= 0) return byId
  const savedBase = stripAudioCodecSuffix(saved.name)
  const byName = audios.findIndex(a => {
    const name = getAudioTrackName(a)
    const base = getAudioTrackBaseName(a)
    return name === saved.name
      || base === saved.name
      || base === savedBase
      || stripAudioCodecSuffix(name) === savedBase
  })
  return byName >= 0 ? byName : 0
}

const SUBTITLE_PREF_PREFIX = 'kpuppy_subtitle_'
const SUBTITLE_PREF_INDEX_KEY = 'kpuppy_subtitle_index'
export const SUBTITLE_PREF_LIMIT = 100

export type SavedSubtitlePreference =
  | 'off'
  | {
      lang: string
      forced: boolean
      embed: boolean
    }

function readSubtitlePrefIndex(): number[] {
  const data = readStorage(SUBTITLE_PREF_INDEX_KEY)
  if (!data) return []
  try {
    const parsed = JSON.parse(data)
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : []
  } catch {
    return []
  }
}

export function getSavedSubtitlePreference(itemId: number): SavedSubtitlePreference | null {
  const data = readStorage(`${SUBTITLE_PREF_PREFIX}${itemId}`)
  if (!data) return null
  try {
    const parsed = JSON.parse(data) as SavedSubtitlePreference
    if (parsed === 'off') return 'off'
    if (parsed && typeof parsed === 'object' && typeof parsed.lang === 'string') {
      return {
        lang: parsed.lang,
        forced: Boolean(parsed.forced),
        embed: Boolean(parsed.embed)
      }
    }
    return null
  } catch {
    return null
  }
}

export function saveSubtitlePreference(itemId: number, pref: SavedSubtitlePreference): void {
  if (itemId <= 0) return
  writeStorage(`${SUBTITLE_PREF_PREFIX}${itemId}`, JSON.stringify(pref))
  const index = readSubtitlePrefIndex().filter(id => id !== itemId)
  index.push(itemId)
  if (index.length > SUBTITLE_PREF_LIMIT) {
    const evicted = index.splice(0, index.length - SUBTITLE_PREF_LIMIT)
    for (const oldId of evicted) {
      removeStorage(`${SUBTITLE_PREF_PREFIX}${oldId}`)
    }
  }
  writeStorage(SUBTITLE_PREF_INDEX_KEY, JSON.stringify(index))
}

function normalizeSubtitleLang(lang?: string): string {
  return (lang || '').trim().toLowerCase()
}

function extractNativeTrackLang(track: { extra_info?: string; lang?: string }): string {
  if (track.lang) return normalizeSubtitleLang(track.lang)
  if (!track.extra_info) return ''
  try {
    const info = JSON.parse(track.extra_info) as { track_lang?: string; language?: string }
    return normalizeSubtitleLang(info.track_lang || info.language)
  } catch {
    return ''
  }
}

export function findSubtitleIndex(
  externalSubs: Array<{ lang?: string; forced?: boolean; embed?: boolean }>,
  nativeSubs: Array<{ extra_info?: string; lang?: string }>,
  saved: SavedSubtitlePreference | null
): number {
  if (!saved || saved === 'off') return -1
  const targetLang = normalizeSubtitleLang(saved.lang)
  if (!targetLang) return -1

  const findExternal = (): number => {
    const exact = externalSubs.findIndex(
      sub => normalizeSubtitleLang(sub.lang) === targetLang && Boolean(sub.forced) === saved.forced
    )
    if (exact >= 0) return exact
    if (!saved.forced) {
      const byLang = externalSubs.findIndex(sub => normalizeSubtitleLang(sub.lang) === targetLang)
      if (byLang >= 0) return byLang
    }
    return -1
  }

  const findNative = (): number => {
    const idx = nativeSubs.findIndex(track => extractNativeTrackLang(track) === targetLang)
    return idx >= 0 ? externalSubs.length + idx : -1
  }

  if (saved.embed) {
    const nativeIdx = findNative()
    if (nativeIdx >= 0) return nativeIdx
    return findExternal()
  }

  const extIdx = findExternal()
  if (extIdx >= 0) return extIdx
  return findNative()
}

const DISPLAY_MODE_PREF_PREFIX = 'kpuppy_display_mode_'
const DISPLAY_MODE_PREF_INDEX_KEY = 'kpuppy_display_mode_index'
export const DISPLAY_MODE_PREF_LIMIT = 100

function readDisplayModePrefIndex(): number[] {
  const data = readStorage(DISPLAY_MODE_PREF_INDEX_KEY)
  if (!data) return []
  try {
    const parsed = JSON.parse(data)
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : []
  } catch {
    return []
  }
}

export function getSavedDisplayModePreference(itemId: number): DisplayMode | null {
  if (itemId <= 0) return null
  const data = readStorage(`${DISPLAY_MODE_PREF_PREFIX}${itemId}`)
  if (!data) return null
  if (isDisplayMode(data)) return data
  try {
    const parsed = JSON.parse(data)
    return isDisplayMode(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function saveDisplayModePreference(itemId: number, mode: DisplayMode): void {
  if (itemId <= 0 || !isDisplayMode(mode)) return
  writeStorage(`${DISPLAY_MODE_PREF_PREFIX}${itemId}`, JSON.stringify(mode))
  const index = readDisplayModePrefIndex().filter(id => id !== itemId)
  index.push(itemId)
  if (index.length > DISPLAY_MODE_PREF_LIMIT) {
    const evicted = index.splice(0, index.length - DISPLAY_MODE_PREF_LIMIT)
    for (const oldId of evicted) {
      removeStorage(`${DISPLAY_MODE_PREF_PREFIX}${oldId}`)
    }
  }
  writeStorage(DISPLAY_MODE_PREF_INDEX_KEY, JSON.stringify(index))
}
