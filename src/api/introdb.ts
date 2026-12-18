import { readStorage, removeStorage, writeStorage } from '../storage'
import { readBoundedJson } from '../utils/boundedResponse'
import { formatImdbId } from '../utils/imdb'

export const INTRODB_API_BASE = 'https://api.introdb.app'
export const INTRODB_TIMEOUT_MS = 5000
export const INTRODB_CACHE_MAX_ENTRIES = 100
export const INTRODB_HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000
export const INTRODB_NEGATIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const INTRODB_MAX_RESPONSE_BYTES = 128 * 1024

const INTRODB_CACHE_STORAGE_KEY = 'kpuppy_introdb_cache'
const PERSIST_DEBOUNCE_MS = 250

export type IntroDbSegmentKind = 'intro' | 'recap' | 'outro'

export interface IntroDbSegmentRange {
  startSec: number
  endSec: number
  confidence?: number
}

export interface IntroDbSegments {
  imdbId: string
  isMovie: boolean
  season?: number
  episode?: number
  intro: IntroDbSegmentRange | null
  recap: IntroDbSegmentRange | null
  outro: IntroDbSegmentRange | null
  postCredits: IntroDbSegmentRange | null
}

export interface ActiveSkipSegment {
  kind: IntroDbSegmentKind
  startSec: number
  endSec: number
}

export interface ValidatedSkipSegment extends ActiveSkipSegment {
  allowAutoSkip: boolean
}

export interface FetchIntroDbParams {
  imdbId: string | number | null | undefined
  isMovie?: boolean
  season?: number
  episode?: number
  signal?: AbortSignal
  timeoutMs?: number
}

interface IntroDbCacheEntry {
  data: IntroDbSegments | null
  expiresAt: number
  updatedAt: number
}

let memoryCache: Map<string, IntroDbCacheEntry> | null = null
let persistTimer = 0
let persistDirty = false
let lifecycleBound = false
const activeIntroDbControllers = new Set<AbortController>()

/** Abort all currently in-flight IntroDB segment fetches (#80). */
export function abortActiveIntroDbRequests(): void {
  for (const controller of Array.from(activeIntroDbControllers)) {
    try { controller.abort() } catch { /* ignore */ }
  }
  activeIntroDbControllers.clear()
}

function parseSegmentRange(raw: unknown): IntroDbSegmentRange | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const startSec = typeof record.start_sec === 'number' && Number.isFinite(record.start_sec)
    ? record.start_sec
    : (typeof record.start_ms === 'number' && Number.isFinite(record.start_ms) ? record.start_ms / 1000 : NaN)
  const endSec = typeof record.end_sec === 'number' && Number.isFinite(record.end_sec)
    ? record.end_sec
    : (typeof record.end_ms === 'number' && Number.isFinite(record.end_ms) ? record.end_ms / 1000 : NaN)
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) return null
  if (startSec < 0 || endSec - startSec < 1) return null
  const confidence = typeof record.confidence === 'number' && Number.isFinite(record.confidence)
    ? record.confidence
    : undefined
  return confidence !== undefined
    ? { startSec, endSec, confidence }
    : { startSec, endSec }
}

function hasAnySegment(segments: IntroDbSegments): boolean {
  return Boolean(segments.intro || segments.recap || segments.outro || segments.postCredits)
}

function buildCacheKey(imdbId: string, isMovie: boolean, season?: number, episode?: number): string {
  return isMovie ? `${imdbId}:movie` : `${imdbId}:s${season ?? 0}e${episode ?? 0}`
}

function loadCache(): Map<string, IntroDbCacheEntry> {
  if (memoryCache) return memoryCache
  const map = new Map<string, IntroDbCacheEntry>()
  const raw = readStorage(INTRODB_CACHE_STORAGE_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, IntroDbCacheEntry>
      if (parsed && typeof parsed === 'object') {
        const now = Date.now()
        const entries = Object.entries(parsed)
          .filter(([, entry]) => entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now)
          .sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0))
        const trimmed = entries.length > INTRODB_CACHE_MAX_ENTRIES
          ? entries.slice(entries.length - INTRODB_CACHE_MAX_ENTRIES)
          : entries
        for (const [key, entry] of trimmed) {
          map.set(key, entry)
        }
      }
    } catch {
      // Ignore corrupt cache payload
    }
  }
  memoryCache = map
  return map
}

function serializeCacheMap(map: Map<string, IntroDbCacheEntry>): string {
  const serialized: Record<string, IntroDbCacheEntry> = {}
  for (const [key, entry] of map.entries()) {
    serialized[key] = entry
  }
  return JSON.stringify(serialized)
}

function persistCache(map: Map<string, IntroDbCacheEntry>): void {
  const now = Date.now()
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) map.delete(key)
  }
  while (map.size > INTRODB_CACHE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
  if (map.size === 0) {
    removeStorage(INTRODB_CACHE_STORAGE_KEY)
    return
  }
  while (map.size > 0) {
    if (writeStorage(INTRODB_CACHE_STORAGE_KEY, serializeCacheMap(map))) {
      return
    }
    const evictCount = Math.max(1, Math.ceil(map.size / 4))
    for (let i = 0; i < evictCount; i += 1) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }
  removeStorage(INTRODB_CACHE_STORAGE_KEY)
}

function bindLifecycleFlush(): void {
  if (lifecycleBound || typeof window === 'undefined') return
  lifecycleBound = true
  window.addEventListener('pagehide', () => { flushIntroDbCache() })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        flushIntroDbCache()
      }
    })
  }
}

export function flushIntroDbCache(): void {
  if (persistTimer) {
    window.clearTimeout(persistTimer)
    persistTimer = 0
  }
  if (!persistDirty || !memoryCache) return
  persistDirty = false
  persistCache(memoryCache)
}

function schedulePersist(): void {
  persistDirty = true
  bindLifecycleFlush()
  if (persistTimer) return
  persistTimer = window.setTimeout(() => {
    persistTimer = 0
    if (!persistDirty || !memoryCache) return
    persistDirty = false
    persistCache(memoryCache)
  }, PERSIST_DEBOUNCE_MS)
}

function getCachedEntry(key: string): { hit: boolean; value: IntroDbSegments | null } {
  const cache = loadCache()
  const entry = cache.get(key)
  if (!entry) return { hit: false, value: null }
  const now = Date.now()
  if (entry.expiresAt <= now) {
    cache.delete(key)
    return { hit: false, value: null }
  }
  // Touch LRU order in memory.
  cache.delete(key)
  cache.set(key, { ...entry, updatedAt: now })
  return { hit: true, value: entry.data }
}

function setCachedEntry(key: string, value: IntroDbSegments | null, ttlMs: number): void {
  const cache = loadCache()
  const now = Date.now()
  cache.delete(key)
  cache.set(key, {
    data: value,
    expiresAt: now + ttlMs,
    updatedAt: now
  })
  while (cache.size > INTRODB_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  schedulePersist()
}

export function clearIntroDbCache(): void {
  if (persistTimer) {
    window.clearTimeout(persistTimer)
    persistTimer = 0
  }
  persistDirty = false
  memoryCache = null
  if (typeof removeStorage === 'function') {
    removeStorage(INTRODB_CACHE_STORAGE_KEY)
  }
}

export function buildIntroDbUrl(imdbId: string, isMovie: boolean, season?: number, episode?: number): string {
  const encodedId = encodeURIComponent(imdbId)
  if (isMovie) {
    return `${INTRODB_API_BASE}/segments?imdb_id=${encodedId}&is_movie=true`
  }
  return `${INTRODB_API_BASE}/segments?imdb_id=${encodedId}&season=${encodeURIComponent(String(season ?? 1))}&episode=${encodeURIComponent(String(episode ?? 1))}`
}

/**
 * Fetch intro/recap/outro timestamps directly from IntroDB.
 * Strictly non-blocking, 5000 ms timeout, LRU + localStorage negative/positive cache,
 * and 100% silent (returns null) on offline, timeout, 404, or parse errors.
 */
export async function fetchIntroDbSegments(params: FetchIntroDbParams): Promise<IntroDbSegments | null> {
  const imdbId = formatImdbId(params.imdbId)
  if (!imdbId) return null

  const isMovie = params.isMovie === true || (params.season === undefined && params.episode === undefined)
  if (!isMovie) {
    if (typeof params.season !== 'number' || typeof params.episode !== 'number' || params.season < 0 || params.episode <= 0) {
      return null
    }
  }

  const cacheKey = buildCacheKey(imdbId, isMovie, params.season, params.episode)
  const cached = getCachedEntry(cacheKey)
  if (cached.hit) return cached.value

  if (params.signal?.aborted) return null

  const timeoutMs = params.timeoutMs ?? INTRODB_TIMEOUT_MS
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  if (controller) activeIntroDbControllers.add(controller)
  let onExternalAbort: (() => void) | null = null
  if (controller && params.signal) {
    onExternalAbort = () => controller.abort()
    params.signal.addEventListener('abort', onExternalAbort)
  }

  let timer = 0
  if (controller) {
    timer = window.setTimeout(() => controller.abort(), timeoutMs)
  }

  const fetchSignal = controller ? controller.signal : params.signal

  try {
    const url = buildIntroDbUrl(imdbId, isMovie, params.season, params.episode)
    const response = await fetch(url, {
      method: 'GET',
      signal: fetchSignal
    })

    if (response.status === 404) {
      setCachedEntry(cacheKey, null, INTRODB_NEGATIVE_TTL_MS)
      return null
    }

    if (!response.ok) {
      return null
    }

    const raw = await readBoundedJson<Record<string, unknown>>(response, INTRODB_MAX_RESPONSE_BYTES, fetchSignal)
    if (!raw || typeof raw !== 'object') return null

    const segments: IntroDbSegments = {
      imdbId,
      isMovie,
      ...(isMovie ? {} : { season: params.season, episode: params.episode }),
      intro: raw.no_intro === true ? null : parseSegmentRange(raw.intro),
      recap: raw.no_recap === true ? null : parseSegmentRange(raw.recap),
      outro: raw.no_outro === true ? null : parseSegmentRange(raw.outro),
      postCredits: parseSegmentRange(raw.post_credits)
    }

    if (!hasAnySegment(segments)) {
      setCachedEntry(cacheKey, null, INTRODB_NEGATIVE_TTL_MS)
      return null
    }

    setCachedEntry(cacheKey, segments, INTRODB_HIT_TTL_MS)
    return segments
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
    if (controller) activeIntroDbControllers.delete(controller)
    if (params.signal && onExternalAbort) {
      params.signal.removeEventListener('abort', onExternalAbort)
    }
  }
}

/**
 * Validate an IntroDB skip segment against actual playback duration so a
 * mismatched cut (e.g. 0–9999s for a shorter release) cannot auto-skip to the end.
 */
export function validateSkipSegmentForDuration(
  seg: ActiveSkipSegment | null | undefined,
  durationSec: number
): ValidatedSkipSegment | null {
  if (!seg || !Number.isFinite(seg.startSec) || !Number.isFinite(seg.endSec)) return null
  if (seg.startSec < 0 || seg.endSec - seg.startSec < 1) return null

  // Never execute auto-skip before duration is known.
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { ...seg, allowAutoSkip: false }
  }

  if (seg.startSec >= durationSec - 1) return null

  if (seg.kind === 'intro' || seg.kind === 'recap') {
    if (seg.endSec > durationSec + 2) return null
    const spanRatio = (seg.endSec - seg.startSec) / durationSec
    const landsNearEnd = seg.endSec >= durationSec - 5
    const allowAutoSkip = seg.kind === 'intro' && spanRatio <= 0.4 && !landsNearEnd
    return { ...seg, allowAutoSkip }
  }

  // Outro segment: reject grossly mismatched bounds, otherwise manual confirmation only.
  if (seg.endSec > durationSec + 30) return null
  return {
    ...seg,
    endSec: Math.min(seg.endSec, durationSec),
    allowAutoSkip: false
  }
}

/**
 * Determine if the current playback position lies inside an actionable skip window.
 * Matches when `currentSeconds >= startSec && currentSeconds < endSec - 0.5`.
 */
export function findActiveSkipSegment(
  segments: IntroDbSegments | null | undefined,
  currentSeconds: number
): ActiveSkipSegment | null {
  if (!segments || !Number.isFinite(currentSeconds) || currentSeconds < 0) return null

  const candidates: Array<{ kind: IntroDbSegmentKind; range: IntroDbSegmentRange | null }> = [
    { kind: 'recap', range: segments.recap },
    { kind: 'intro', range: segments.intro },
    { kind: 'outro', range: segments.outro }
  ]

  for (const candidate of candidates) {
    const range = candidate.range
    if (!range) continue
    if (currentSeconds >= range.startSec && currentSeconds < range.endSec - 0.5) {
      return {
        kind: candidate.kind,
        startSec: range.startSec,
        endSec: range.endSec
      }
    }
  }

  return null
}
