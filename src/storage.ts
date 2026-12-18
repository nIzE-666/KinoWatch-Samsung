import { isTizen } from './platform/tizen'

const STORAGE_KEY = 'kpuppy_tokens'
const AUTH_OWNER_KEY = 'kpuppy_auth_owner_id'
const SETTINGS_KEY = 'kpuppy_settings'
const TRUSTED_API_ORIGIN_KEY = 'kpuppy_trusted_api_origin'
const RETURN_TO_KEY = 'kpuppy_return_to'
const CONTENT_TYPES_KEY = 'kpuppy_content_types'
const PENDING_MARKTIME_KEY = 'kpuppy_pending_marktime'
const TVMAZE_CACHE_KEY = 'kpuppy_tvmaze_cache'
const INTRODB_CACHE_KEY = 'kpuppy_introdb_cache'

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

export function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch (err) {
    if (import.meta.env.DEV) console.warn('localStorage write failed:', err)
    return false
  }
}

export function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch (err) {
    if (import.meta.env.DEV) console.warn('localStorage remove failed:', err)
  }
}

/**
 * Evict ONLY recoverable non-auth caches on localStorage quota exhaustion.
 * Never touches auth tokens, settings, trusted custom API origin, or language.
 */
function evictRecoverableStorageCaches(excludeKey?: string): boolean {
  let evicted = false
  const recoverableKeys = [TVMAZE_CACHE_KEY, INTRODB_CACHE_KEY, CONTENT_TYPES_KEY]
  for (const key of recoverableKeys) {
    if (key === excludeKey) continue
    if (readStorage(key) !== null) {
      removeStorage(key)
      evicted = true
    }
  }

  // Trim oldest half of local playback progress entries to reclaim quota without wiping all progress.
  // Skip when the caller itself is writing PLAYBACK_PROGRESS_KEY (writePlaybackProgressMap shrinks it directly).
  if (excludeKey !== PLAYBACK_PROGRESS_KEY) {
    const rawProgress = readStorage(PLAYBACK_PROGRESS_KEY)
    if (rawProgress) {
      try {
        const parsed = JSON.parse(rawProgress) as LocalPlaybackMap
        if (parsed && typeof parsed === 'object') {
          const entries = Object.entries(parsed)
          if (entries.length > 0) {
            entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
            const keepCount = Math.min(10, Math.floor(entries.length / 2))
            if (keepCount <= 0) {
              removeStorage(PLAYBACK_PROGRESS_KEY)
            } else {
              const trimmed: LocalPlaybackMap = {}
              for (const [k, v] of entries.slice(0, keepCount)) {
                trimmed[k] = v
              }
              if (!writeStorage(PLAYBACK_PROGRESS_KEY, JSON.stringify(trimmed))) {
                removeStorage(PLAYBACK_PROGRESS_KEY)
              }
            }
            evicted = true
          }
        }
      } catch {
        removeStorage(PLAYBACK_PROGRESS_KEY)
        evicted = true
      }
    }
  }

  return evicted
}

function writeStorageWithRecovery(key: string, value: string, verifyReadBack = false): boolean {
  const attempt = (): boolean => {
    if (!writeStorage(key, value)) return false
    if (!verifyReadBack) return true
    return readStorage(key) === value
  }
  if (attempt()) return true
  evictRecoverableStorageCaches(key)
  return attempt()
}

let cachedSettingsRaw: string | null | undefined = undefined
let cachedSettingsTizen: boolean | undefined = undefined
let cachedSettingsValue: LocalSettings | null = null
let memoryFallbackSettings: LocalSettings | null = null
let fallbackObservedSettingsRaw: string | null | undefined = undefined

let cachedTokensRaw: string | null | undefined = undefined
let cachedTokensValue: Tokens | null = null
let memoryFallbackTokens: Tokens | null = null
let fallbackObservedTokensRaw: string | null | undefined = undefined
let tokenStorageFallbackActive = false
let authSessionGeneration = 0
let authOwnerSeq = 0
let memoryFallbackAuthOwnerId: string | null = null
let fallbackObservedAuthOwnerRaw: string | null | undefined = undefined

function generateAuthOwnerId(): string {
  authOwnerSeq += 1
  return `sess_${Date.now().toString(36)}_${authOwnerSeq}_${Math.random().toString(36).slice(2, 10)}`
}

function ensureAuthOwnerId(rotate: boolean): string {
  const stored = readStorage(AUTH_OWNER_KEY)
  if (!rotate) {
    if (stored) {
      memoryFallbackAuthOwnerId = null
      fallbackObservedAuthOwnerRaw = undefined
      return stored
    }
    if (memoryFallbackAuthOwnerId) {
      const clearedExternally = fallbackObservedAuthOwnerRaw !== null && stored === null
      if (!clearedExternally) {
        return memoryFallbackAuthOwnerId
      }
      memoryFallbackAuthOwnerId = null
      fallbackObservedAuthOwnerRaw = undefined
    }
  }

  const nextOwnerId = generateAuthOwnerId()
  const persisted = writeStorageWithRecovery(AUTH_OWNER_KEY, nextOwnerId, true)
  if (persisted) {
    memoryFallbackAuthOwnerId = null
    fallbackObservedAuthOwnerRaw = undefined
  } else {
    memoryFallbackAuthOwnerId = nextOwnerId
    fallbackObservedAuthOwnerRaw = readStorage(AUTH_OWNER_KEY)
  }
  return nextOwnerId
}

export function getAuthOwnerId(): string {
  if (!getTokens()) return ''
  return ensureAuthOwnerId(false)
}

export function isTokenStorageFallbackActive(): boolean {
  return tokenStorageFallbackActive
}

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
  if (memoryFallbackSettings) {
    const clearedExternally = fallbackObservedSettingsRaw !== null && data === null
    const updatedExternally = data !== null && data !== fallbackObservedSettingsRaw
    if (!clearedExternally && !updatedExternally) {
      return { ...memoryFallbackSettings }
    }
    memoryFallbackSettings = null
    fallbackObservedSettingsRaw = undefined
  }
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
            if (writeStorageWithRecovery(SETTINGS_KEY, cleanedRaw)) {
              cachedSettingsRaw = cleanedRaw
            } else {
              cachedSettingsRaw = data
            }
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

export function saveLocalSettings(
  settings: Partial<LocalSettings>,
  options?: { skipCacheEviction?: boolean }
): boolean {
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
  // Suppress redundant localStorage writes and settings-changed broadcasts when serialized
  // payload already matches what is persisted in storage (#58).
  const existingRaw = memoryFallbackSettings ? null : readStorage(SETTINGS_KEY)
  if (existingRaw !== null && existingRaw === raw) {
    cachedSettingsRaw = raw
    cachedSettingsTizen = isTizen()
    cachedSettingsValue = next
    return true
  }
  const persisted = options?.skipCacheEviction
    ? (writeStorage(SETTINGS_KEY, raw) && readStorage(SETTINGS_KEY) === raw)
    : writeStorageWithRecovery(SETTINGS_KEY, raw, true)
  if (persisted) {
    memoryFallbackSettings = null
    fallbackObservedSettingsRaw = undefined
    cachedSettingsRaw = raw
    cachedSettingsTizen = isTizen()
    cachedSettingsValue = next
  } else {
    memoryFallbackSettings = { ...next }
    fallbackObservedSettingsRaw = readStorage(SETTINGS_KEY)
    cachedSettingsRaw = undefined
    cachedSettingsValue = null
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('kpuppy-settings-changed'))
  }
  return persisted
}

export function saveTokens(tokens: Tokens, options?: { newSession?: boolean }): boolean {
  if (options?.newSession) {
    bumpAuthSessionGeneration()
    ensureAuthOwnerId(true)
  } else {
    ensureAuthOwnerId(false)
  }
  const raw = JSON.stringify(tokens)
  const persisted = writeStorageWithRecovery(STORAGE_KEY, raw, true)
  if (persisted) {
    memoryFallbackTokens = null
    fallbackObservedTokensRaw = undefined
    tokenStorageFallbackActive = false
    cachedTokensRaw = raw
    cachedTokensValue = { ...tokens }
    return true
  }

  // Keep an explicit in-memory session fallback when storage remains unwritable
  // so subsequent getTokens() calls never silently read stale tokens.
  memoryFallbackTokens = { ...tokens }
  fallbackObservedTokensRaw = readStorage(STORAGE_KEY)
  tokenStorageFallbackActive = true
  cachedTokensRaw = undefined
  cachedTokensValue = null
  return false
}

export function getTokens(): Tokens | null {
  const data = readStorage(STORAGE_KEY)
  if (tokenStorageFallbackActive && memoryFallbackTokens) {
    const clearedExternally = fallbackObservedTokensRaw !== null && data === null
    const updatedExternally = data !== null && data !== fallbackObservedTokensRaw
    if (!clearedExternally && !updatedExternally) {
      return { ...memoryFallbackTokens }
    }
    memoryFallbackTokens = null
    fallbackObservedTokensRaw = undefined
    tokenStorageFallbackActive = false
  }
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
  removeStorage(AUTH_OWNER_KEY)
  clearAllDurablePendingMarkTimes()
  cachedTokensRaw = null
  cachedTokensValue = null
  memoryFallbackTokens = null
  fallbackObservedTokensRaw = undefined
  memoryFallbackAuthOwnerId = null
  fallbackObservedAuthOwnerRaw = undefined
  tokenStorageFallbackActive = false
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

function saveIndexedPreference(
  prefix: string,
  indexKey: string,
  limit: number,
  readIndex: () => number[],
  itemId: number,
  payload: string
): boolean {
  const prevIndex = readIndex()
  const nextIndex = prevIndex.filter(id => id !== itemId)
  nextIndex.push(itemId)

  const evictedIds = nextIndex.length > limit
    ? nextIndex.splice(0, nextIndex.length - limit)
    : []

  const itemKey = `${prefix}${itemId}`
  const prevItemRaw = readStorage(itemKey)
  const evictedSnapshots: Array<{ key: string; value: string }> = []
  let removedEvictedEarly = false

  let itemPersisted = writeStorageWithRecovery(itemKey, payload, true)
  if (!itemPersisted && evictedIds.length > 0) {
    // Only remove overflow items early when quota headroom is needed to write the new item,
    // snapshotting them so we can roll back if either item or index write fails.
    for (const oldId of evictedIds) {
      const oldKey = `${prefix}${oldId}`
      const oldRaw = readStorage(oldKey)
      if (oldRaw !== null) {
        evictedSnapshots.push({ key: oldKey, value: oldRaw })
      }
      removeStorage(oldKey)
    }
    removedEvictedEarly = true
    itemPersisted = writeStorageWithRecovery(itemKey, payload, true)
  }

  if (!itemPersisted) {
    for (const snap of evictedSnapshots) {
      writeStorage(snap.key, snap.value)
    }
    return false
  }

  const indexPayload = JSON.stringify(nextIndex)
  if (!writeStorageWithRecovery(indexKey, indexPayload, true)) {
    // Roll back item write and restore any evicted entries so no orphaned or lost keys remain.
    if (prevItemRaw !== null) {
      writeStorage(itemKey, prevItemRaw)
    } else {
      removeStorage(itemKey)
    }
    for (const snap of evictedSnapshots) {
      writeStorage(snap.key, snap.value)
    }
    return false
  }

  // Defer deleting overflow items until both item and index writes are confirmed by read-back.
  if (!removedEvictedEarly && evictedIds.length > 0) {
    for (const oldId of evictedIds) {
      removeStorage(`${prefix}${oldId}`)
    }
  }
  return true
}

export function saveAudioPreference(itemId: number, audio: {
  id: number
  lang?: string
  codec?: string | null
  type?: { title?: string } | null
  author?: { title?: string } | null
}): boolean {
  const pref: SavedAudioPreference = {
    id: audio.id,
    name: getAudioTrackName(audio)
  }
  return saveIndexedPreference(
    AUDIO_PREF_PREFIX,
    AUDIO_PREF_INDEX_KEY,
    AUDIO_PREF_LIMIT,
    readAudioPrefIndex,
    itemId,
    JSON.stringify(pref)
  )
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

function writePlaybackProgressMap(map: LocalPlaybackMap, priorityKey?: string): boolean {
  const entries = Object.entries(map)
  if (entries.length === 0) {
    removeStorage(PLAYBACK_PROGRESS_KEY)
    return true
  }

  entries.sort((a, b) => {
    if (priorityKey) {
      if (a[0] === priorityKey && b[0] !== priorityKey) return -1
      if (b[0] === priorityKey && a[0] !== priorityKey) return 1
    }
    return (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0)
  })

  const buildPayload = (slice: Array<[string, { time: number; updatedAt: number }]>): string => {
    const out: LocalPlaybackMap = {}
    for (const [k, v] of slice) {
      out[k] = v
    }
    return JSON.stringify(out)
  }

  const tryPersist = (payload: string): boolean => (
    writeStorage(PLAYBACK_PROGRESS_KEY, payload) && readStorage(PLAYBACK_PROGRESS_KEY) === payload
  )

  const capped = entries.slice(0, PLAYBACK_PROGRESS_LIMIT)
  const initialPayload = buildPayload(capped)
  if (tryPersist(initialPayload)) return true

  // Reclaim non-progress recoverable caches first, then retry full capped set.
  evictRecoverableStorageCaches(PLAYBACK_PROGRESS_KEY)
  if (tryPersist(initialPayload)) return true

  // Still over quota: progressively evict oldest entries while preserving the new priority entry.
  let keepCount = capped.length
  while (keepCount > 1) {
    keepCount = keepCount <= 8 ? keepCount - 1 : Math.max(1, Math.floor(keepCount / 2))
    const shrunkPayload = buildPayload(capped.slice(0, keepCount))
    if (tryPersist(shrunkPayload)) return true
  }

  return false
}

/** Sync snapshot so a power-off still has the last known position. */
export function saveLocalPlaybackProgress(
  itemId: number,
  time: number,
  video?: number,
  season?: number
): boolean {
  const seconds = Math.floor(time)
  if (itemId <= 0 || seconds <= 0) return false
  const map = readPlaybackProgressMap()
  const key = playbackProgressKey(itemId, video, season)
  map[key] = { time: seconds, updatedAt: Date.now() }
  return writePlaybackProgressMap(map, key)
}

export function getLocalPlaybackProgressEntry(
  itemId: number,
  video?: number,
  season?: number
): { time: number; updatedAt: number } | null {
  const entry = readPlaybackProgressMap()[playbackProgressKey(itemId, video, season)]
  if (!entry || typeof entry.time !== 'number') return null
  return { time: entry.time, updatedAt: Number(entry.updatedAt) || 0 }
}

export function getLocalPlaybackProgress(
  itemId: number,
  video?: number,
  season?: number
): number {
  const entry = getLocalPlaybackProgressEntry(itemId, video, season)
  return entry?.time ?? 0
}

export function clearPlaybackProgressForVideo(
  itemId: number,
  video?: number,
  season?: number
): void {
  if (itemId <= 0) return
  const map = readPlaybackProgressMap()
  const key = playbackProgressKey(itemId, video, season)
  if (!(key in map)) return
  delete map[key]
  writePlaybackProgressMap(map)
}

export function clearPlaybackProgressForSeason(itemId: number, season: number): void {
  if (itemId <= 0) return
  const map = readPlaybackProgressMap()
  const prefix = `${itemId}:${season}:`
  let changed = false
  for (const key of Object.keys(map)) {
    if (key.startsWith(prefix)) {
      delete map[key]
      changed = true
    }
  }
  if (changed) writePlaybackProgressMap(map)
}

export function clearPlaybackProgressForItem(itemId: number): void {
  if (itemId <= 0) return
  const map = readPlaybackProgressMap()
  const prefix = `${itemId}:`
  let changed = false
  for (const key of Object.keys(map)) {
    if (key.startsWith(prefix)) {
      delete map[key]
      changed = true
    }
  }
  if (changed) writePlaybackProgressMap(map)
}

/**
 * Granular per-key progress deletion for a reset scope (video, season, or whole item),
 * optionally preserving specific keys written strictly after the reset began (#30/#31).
 */
export function clearPlaybackProgressByScope(
  scope: { itemId: number; season?: number; video?: number },
  options?: { preserveKeys?: ReadonlySet<string> }
): void {
  if (scope.itemId <= 0) return
  const preserveKeys = options?.preserveKeys
  const map = readPlaybackProgressMap()
  let changed = false
  if (scope.video !== undefined) {
    const key = playbackProgressKey(scope.itemId, scope.video, scope.season)
    if (key in map && !preserveKeys?.has(key)) {
      delete map[key]
      changed = true
    }
  } else if (scope.season !== undefined) {
    const prefix = `${scope.itemId}:${scope.season}:`
    for (const key of Object.keys(map)) {
      if (key.startsWith(prefix) && !preserveKeys?.has(key)) {
        delete map[key]
        changed = true
      }
    }
  } else {
    const prefix = `${scope.itemId}:`
    for (const key of Object.keys(map)) {
      if (key.startsWith(prefix) && !preserveKeys?.has(key)) {
        delete map[key]
        changed = true
      }
    }
  }
  if (changed) writePlaybackProgressMap(map)
}

export function clearAllPlaybackProgress(): void {
  removeStorage(PLAYBACK_PROGRESS_KEY)
}

const PENDING_MARKTIME_LIMIT = 20

export interface DurablePendingMarkTime {
  id: number
  time: number
  video?: number
  season?: number
  revision: number
  writeId?: string
  updatedAt: number
  ownerTag: string
}

export function getMaxDurablePendingRevision(): number {
  const map = readDurablePendingMarkTimeMap()
  let maxRev = 0
  for (const entry of Object.values(map)) {
    if (entry && typeof entry.revision === 'number' && Number.isFinite(entry.revision) && entry.revision > maxRev) {
      maxRev = entry.revision
    }
  }
  return maxRev
}

export function getDurablePendingMarkTime(
  target: { id: number; video?: number; season?: number },
  ownerTag?: string
): DurablePendingMarkTime | null {
  const map = readDurablePendingMarkTimeMap()
  const entry = map[playbackProgressKey(target.id, target.video, target.season)]
  if (!entry || typeof entry.id !== 'number' || typeof entry.time !== 'number') return null
  if (ownerTag !== undefined && entry.ownerTag !== ownerTag) return null
  return entry
}

type DurablePendingMarkTimeMap = Record<string, DurablePendingMarkTime>

function readDurablePendingMarkTimeMap(): DurablePendingMarkTimeMap {
  const data = readStorage(PENDING_MARKTIME_KEY)
  if (!data) return {}
  try {
    const parsed = JSON.parse(data) as DurablePendingMarkTimeMap
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeDurablePendingMarkTimeMap(map: DurablePendingMarkTimeMap): boolean {
  const entries = Object.entries(map)
  if (entries.length === 0) {
    removeStorage(PENDING_MARKTIME_KEY)
    return true
  }
  if (entries.length <= PENDING_MARKTIME_LIMIT) {
    return writeStorageWithRecovery(PENDING_MARKTIME_KEY, JSON.stringify(map))
  }
  entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
  const trimmed: DurablePendingMarkTimeMap = {}
  for (const [k, v] of entries.slice(0, PENDING_MARKTIME_LIMIT)) {
    trimmed[k] = v
  }
  return writeStorageWithRecovery(PENDING_MARKTIME_KEY, JSON.stringify(trimmed))
}

export function saveDurablePendingMarkTime(entry: DurablePendingMarkTime): boolean {
  if (entry.id <= 0 || entry.time <= 0 || !entry.ownerTag) return false
  const map = readDurablePendingMarkTimeMap()
  const key = playbackProgressKey(entry.id, entry.video, entry.season)
  map[key] = entry
  return writeDurablePendingMarkTimeMap(map)
}

export function getDurablePendingMarkTimes(ownerTag?: string): DurablePendingMarkTime[] {
  const map = readDurablePendingMarkTimeMap()
  const result: DurablePendingMarkTime[] = []
  for (const entry of Object.values(map)) {
    if (!entry || typeof entry.id !== 'number' || typeof entry.time !== 'number') continue
    if (ownerTag !== undefined && entry.ownerTag !== ownerTag) continue
    result.push(entry)
  }
  return result.sort((a, b) => a.updatedAt - b.updatedAt)
}

export function hasDurablePendingMarkTime(
  itemId: number,
  video?: number,
  season?: number,
  ownerTag?: string
): boolean {
  const map = readDurablePendingMarkTimeMap()
  const entry = map[playbackProgressKey(itemId, video, season)]
  if (!entry) return false
  if (ownerTag !== undefined && entry.ownerTag !== ownerTag) return false
  return true
}

export function clearDurablePendingMarkTime(
  target: { id: number; video?: number; season?: number },
  confirmed?: number | { revision?: number; writeId?: string; ownerTag?: string }
): void {
  const map = readDurablePendingMarkTimeMap()
  const key = playbackProgressKey(target.id, target.video, target.season)
  const existing = map[key]
  if (!existing) return
  if (typeof confirmed === 'number') {
    if (existing.revision > confirmed) {
      return
    }
  } else if (confirmed && typeof confirmed === 'object') {
    if (confirmed.ownerTag !== undefined && existing.ownerTag !== confirmed.ownerTag) {
      return
    }
    if (confirmed.writeId !== undefined) {
      if (existing.writeId !== confirmed.writeId) return
    } else if (existing.writeId !== undefined) {
      // Confirming a legacy entry without writeId must never delete a newer writeId-tagged record.
      return
    }
    if (confirmed.revision !== undefined && existing.revision !== confirmed.revision) {
      return
    }
  }
  delete map[key]
  writeDurablePendingMarkTimeMap(map)
}

export function clearDurablePendingMarkTimeByScope(scope: {
  itemId: number
  season?: number
  video?: number
  ownerTag?: string
  maxRevision?: number
}): void {
  const map = readDurablePendingMarkTimeMap()
  let changed = false
  const shouldDelete = (entry: DurablePendingMarkTime | undefined): boolean => {
    if (!entry) return false
    if (scope.ownerTag !== undefined && entry.ownerTag !== scope.ownerTag) return false
    if (scope.maxRevision !== undefined && entry.revision > scope.maxRevision) return false
    return true
  }
  if (scope.video !== undefined) {
    const key = playbackProgressKey(scope.itemId, scope.video, scope.season)
    if (key in map && shouldDelete(map[key])) {
      delete map[key]
      changed = true
    }
  } else if (scope.season !== undefined) {
    const prefix = `${scope.itemId}:${scope.season}:`
    for (const key of Object.keys(map)) {
      if (key.startsWith(prefix) && shouldDelete(map[key])) {
        delete map[key]
        changed = true
      }
    }
  } else {
    const prefix = `${scope.itemId}:`
    for (const key of Object.keys(map)) {
      if (key.startsWith(prefix) && shouldDelete(map[key])) {
        delete map[key]
        changed = true
      }
    }
  }
  if (changed) writeDurablePendingMarkTimeMap(map)
}

export function clearAllDurablePendingMarkTimes(): void {
  removeStorage(PENDING_MARKTIME_KEY)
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

export function saveSubtitlePreference(itemId: number, pref: SavedSubtitlePreference): boolean {
  if (itemId <= 0) return false
  return saveIndexedPreference(
    SUBTITLE_PREF_PREFIX,
    SUBTITLE_PREF_INDEX_KEY,
    SUBTITLE_PREF_LIMIT,
    readSubtitlePrefIndex,
    itemId,
    JSON.stringify(pref)
  )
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

export function saveDisplayModePreference(itemId: number, mode: DisplayMode): boolean {
  if (itemId <= 0 || !isDisplayMode(mode)) return false
  return saveIndexedPreference(
    DISPLAY_MODE_PREF_PREFIX,
    DISPLAY_MODE_PREF_INDEX_KEY,
    DISPLAY_MODE_PREF_LIMIT,
    readDisplayModePrefIndex,
    itemId,
    JSON.stringify(mode)
  )
}
