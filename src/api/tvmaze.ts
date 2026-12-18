import { readStorage, removeStorage, writeStorage } from '../storage'
import { readBoundedJson } from '../utils/boundedResponse'
import { formatImdbId } from '../utils/imdb'

export const TVMAZE_API_BASE = 'https://api.tvmaze.com'
export const TVMAZE_TIMEOUT_MS = 5000
export const TVMAZE_CACHE_MAX_SHOWS = 80
export const TVMAZE_ACTIVE_TTL_MS = 24 * 60 * 60 * 1000
export const TVMAZE_ENDED_OR_NEGATIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const TVMAZE_MAX_LOOKUP_BYTES = 128 * 1024
export const TVMAZE_MAX_EPISODES_BYTES = 1536 * 1024

const TVMAZE_CACHE_STORAGE_KEY = 'kpuppy_tvmaze_cache'
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_CACHED_EPISODES_PER_SHOW = 40
const MAX_EPISODE_NAME_LENGTH = 120
const PERSIST_DEBOUNCE_MS = 250

export interface TvMazeEpisode {
  id: number
  season: number
  number: number
  name: string
  airdate: string
  airstamp: string | null
}

export interface TvMazeShowSchedule {
  imdbId: string
  showId: number
  name: string
  status: string
  episodes: TvMazeEpisode[]
}

export interface UpcomingEpisodeInfo extends TvMazeEpisode {
  daysUntil: number
  /** Local-timezone calendar ISO date (YYYY-MM-DD) for display. */
  displayDate?: string
}

interface TvMazeCacheEntry {
  data: TvMazeShowSchedule | null
  expiresAt: number
  updatedAt: number
}

interface CalendarDay {
  dayNum: number
  isoDate: string
}

let memoryCache: Map<string, TvMazeCacheEntry> | null = null
let persistTimer = 0
let persistDirty = false
let lifecycleBound = false
const activeTvMazeControllers = new Set<AbortController>()

/** Abort all currently in-flight TVMaze lookups/episode fetches (#80). */
export function abortActiveTvMazeRequests(): void {
  for (const controller of Array.from(activeTvMazeControllers)) {
    try { controller.abort() } catch { /* ignore */ }
  }
  activeTvMazeControllers.clear()
}

function formatCalendarIso(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function getLocalCalendarDay(timestampMs: number): CalendarDay {
  const d = new Date(timestampMs)
  const year = d.getFullYear()
  const month = d.getMonth()
  const day = d.getDate()
  return {
    dayNum: Math.floor(Date.UTC(year, month, day) / DAY_MS),
    isoDate: formatCalendarIso(year, month, day)
  }
}

function parseCalendarIsoDate(airdate: string): CalendarDay | null {
  const trimmed = (airdate || '').trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const utc = Date.UTC(year, month, day)
  if (!Number.isFinite(utc)) return null
  return {
    dayNum: Math.floor(utc / DAY_MS),
    isoDate: trimmed
  }
}

/** Milliseconds until the next local calendar midnight (plus a small safety margin). */
export function getMsUntilNextLocalMidnight(nowMs: number = Date.now()): number {
  const now = new Date(nowMs)
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50).getTime()
  return Math.max(1000, nextMidnight - nowMs)
}

function getEpisodeSortMs(episode: TvMazeEpisode): number | null {
  if (episode.airstamp) {
    const parsed = Date.parse(episode.airstamp)
    if (Number.isFinite(parsed)) return parsed
  }
  const day = parseCalendarIsoDate(episode.airdate)
  return day ? day.dayNum * DAY_MS : null
}

function evaluateUpcoming(episode: TvMazeEpisode, nowMs: number, todayLocal: CalendarDay): UpcomingEpisodeInfo | null {
  const airStampMs = episode.airstamp ? Date.parse(episode.airstamp) : NaN
  const hasValidStamp = Number.isFinite(airStampMs)

  if (hasValidStamp) {
    if (airStampMs <= nowMs) return null
    const airLocal = getLocalCalendarDay(airStampMs)
    const daysUntil = Math.max(0, airLocal.dayNum - todayLocal.dayNum)
    return { ...episode, daysUntil, displayDate: airLocal.isoDate }
  }

  const parsedAirDay = parseCalendarIsoDate(episode.airdate)
  if (parsedAirDay === null || parsedAirDay.dayNum < todayLocal.dayNum) return null
  const daysUntil = Math.max(0, parsedAirDay.dayNum - todayLocal.dayNum)
  return { ...episode, daysUntil, displayDate: parsedAirDay.isoDate }
}

/** Find the earliest upcoming unaired episode at `now`. */
export function findNextUpcomingEpisode(
  episodes: ReadonlyArray<TvMazeEpisode> | null | undefined,
  now: number = Date.now()
): UpcomingEpisodeInfo | null {
  if (!Array.isArray(episodes) || episodes.length === 0) return null
  const todayLocal = getLocalCalendarDay(now)
  let best: UpcomingEpisodeInfo | null = null
  let bestSortMs = Number.POSITIVE_INFINITY

  for (const episode of episodes) {
    const candidate = evaluateUpcoming(episode, now, todayLocal)
    if (!candidate) continue
    const sortMs = getEpisodeSortMs(candidate) ?? Number.POSITIVE_INFINITY
    if (
      !best ||
      sortMs < bestSortMs ||
      (sortMs === bestSortMs && (candidate.season < best.season || (candidate.season === best.season && candidate.number < best.number)))
    ) {
      best = candidate
      bestSortMs = sortMs
    }
  }

  return best
}

/** Return upcoming unaired episodes for a given season that are not already present in KinoPub. */
export function getUpcomingEpisodesForSeason(
  episodes: ReadonlyArray<TvMazeEpisode> | null | undefined,
  seasonNumber: number,
  existingEpisodeNumbers: ReadonlyArray<number> | ReadonlySet<number>,
  now: number = Date.now()
): UpcomingEpisodeInfo[] {
  if (!Array.isArray(episodes) || episodes.length === 0) return []
  const existingSet = existingEpisodeNumbers instanceof Set
    ? existingEpisodeNumbers
    : new Set(existingEpisodeNumbers)
  const todayLocal = getLocalCalendarDay(now)
  const upcoming: UpcomingEpisodeInfo[] = []

  for (const episode of episodes) {
    if (episode.season !== seasonNumber) continue
    if (existingSet.has(episode.number)) continue
    const candidate = evaluateUpcoming(episode, now, todayLocal)
    if (candidate) upcoming.push(candidate)
  }

  return upcoming.sort((a, b) => a.number - b.number)
}

function loadCache(): Map<string, TvMazeCacheEntry> {
  if (memoryCache) return memoryCache
  const map = new Map<string, TvMazeCacheEntry>()
  const raw = readStorage(TVMAZE_CACHE_STORAGE_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, TvMazeCacheEntry>
      if (parsed && typeof parsed === 'object') {
        const now = Date.now()
        const entries = Object.entries(parsed)
          .filter(([, entry]) => entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now)
          .sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0))
        const trimmed = entries.length > TVMAZE_CACHE_MAX_SHOWS
          ? entries.slice(entries.length - TVMAZE_CACHE_MAX_SHOWS)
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

function serializeCacheMap(map: Map<string, TvMazeCacheEntry>): string {
  const serialized: Record<string, TvMazeCacheEntry> = {}
  for (const [key, entry] of map.entries()) {
    serialized[key] = entry
  }
  return JSON.stringify(serialized)
}

function persistCache(map: Map<string, TvMazeCacheEntry>): void {
  const now = Date.now()
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) map.delete(key)
  }
  while (map.size > TVMAZE_CACHE_MAX_SHOWS) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
  if (map.size === 0) {
    removeStorage(TVMAZE_CACHE_STORAGE_KEY)
    return
  }
  while (map.size > 0) {
    if (writeStorage(TVMAZE_CACHE_STORAGE_KEY, serializeCacheMap(map))) {
      return
    }
    const evictCount = Math.max(1, Math.ceil(map.size / 4))
    for (let i = 0; i < evictCount; i += 1) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }
  removeStorage(TVMAZE_CACHE_STORAGE_KEY)
}

function bindLifecycleFlush(): void {
  if (lifecycleBound || typeof window === 'undefined') return
  lifecycleBound = true
  window.addEventListener('pagehide', () => { flushTvMazeCache() })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        flushTvMazeCache()
      }
    })
  }
}

export function flushTvMazeCache(): void {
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

function getCachedSchedule(imdbId: string): { hit: boolean; value: TvMazeShowSchedule | null } {
  const cache = loadCache()
  const entry = cache.get(imdbId)
  if (!entry) return { hit: false, value: null }
  const now = Date.now()
  if (entry.expiresAt <= now) {
    cache.delete(imdbId)
    return { hit: false, value: null }
  }
  cache.delete(imdbId)
  cache.set(imdbId, { ...entry, updatedAt: now })
  return { hit: true, value: entry.data }
}

function setCachedSchedule(imdbId: string, value: TvMazeShowSchedule | null, ttlMs: number): void {
  const cache = loadCache()
  const now = Date.now()
  cache.delete(imdbId)
  cache.set(imdbId, {
    data: value,
    expiresAt: now + ttlMs,
    updatedAt: now
  })
  while (cache.size > TVMAZE_CACHE_MAX_SHOWS) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  schedulePersist()
}

export function clearTvMazeCache(): void {
  if (persistTimer) {
    window.clearTimeout(persistTimer)
    persistTimer = 0
  }
  persistDirty = false
  memoryCache = null
  if (typeof removeStorage === 'function') {
    removeStorage(TVMAZE_CACHE_STORAGE_KEY)
  }
}

function normalizeEpisodes(raw: unknown, nowMs: number = Date.now()): TvMazeEpisode[] {
  if (!Array.isArray(raw)) return []
  const cutoff = getLocalCalendarDay(nowMs).dayNum * DAY_MS - 2 * DAY_MS
  const upcoming: TvMazeEpisode[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const season = Number(rec.season)
    const number = Number(rec.number)
    const airdate = typeof rec.airdate === 'string' ? rec.airdate.trim() : ''
    if (!Number.isFinite(season) || season <= 0 || !Number.isFinite(number) || number <= 0 || !airdate) {
      continue
    }
    const rawId = Number(rec.id)
    const rawName = typeof rec.name === 'string' ? rec.name.trim() : ''
    const episode: TvMazeEpisode = {
      id: Number.isFinite(rawId) && rawId > 0 ? rawId : season * 10000 + number,
      season,
      number,
      name: rawName.length > MAX_EPISODE_NAME_LENGTH ? rawName.slice(0, MAX_EPISODE_NAME_LENGTH) : rawName,
      airdate,
      airstamp: typeof rec.airstamp === 'string' && rec.airstamp.trim() ? rec.airstamp.trim() : null
    }
    const airMs = getEpisodeSortMs(episode)
    if (airMs !== null && airMs >= cutoff) {
      upcoming.push(episode)
    }
  }
  upcoming.sort((a, b) => {
    const aMs = getEpisodeSortMs(a) ?? Number.POSITIVE_INFINITY
    const bMs = getEpisodeSortMs(b) ?? Number.POSITIVE_INFINITY
    if (aMs !== bMs) return aMs - bMs
    if (a.season !== b.season) return a.season - b.season
    return a.number - b.number
  })
  return upcoming.length > MAX_CACHED_EPISODES_PER_SHOW
    ? upcoming.slice(0, MAX_CACHED_EPISODES_PER_SHOW)
    : upcoming
}

/**
 * Fetch TVMaze show metadata and episode schedule by IMDb ID.
 * Enforces a shared 5000 ms timeout across lookup + episodes, uses bounded LRU
 * localStorage caching (24h active / 7d 404 or ended without upcoming episodes),
 * and returns null silently on any failure.
 */
export async function fetchTvMazeSchedule(
  rawImdbId: string | number | null | undefined,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<TvMazeShowSchedule | null> {
  const imdbId = formatImdbId(rawImdbId)
  if (!imdbId) return null

  const cached = getCachedSchedule(imdbId)
  if (cached.hit) return cached.value

  const externalSignal = options?.signal
  if (externalSignal?.aborted) return null

  const timeoutMs = options?.timeoutMs ?? TVMAZE_TIMEOUT_MS
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  if (controller) activeTvMazeControllers.add(controller)
  let onExternalAbort: (() => void) | null = null
  if (controller && externalSignal) {
    onExternalAbort = () => controller.abort()
    externalSignal.addEventListener('abort', onExternalAbort)
  }

  let timer = 0
  if (controller) {
    timer = window.setTimeout(() => controller.abort(), timeoutMs)
  }

  const fetchSignal = controller ? controller.signal : externalSignal

  try {
    const lookupRes = await fetch(
      `${TVMAZE_API_BASE}/lookup/shows?imdb=${encodeURIComponent(imdbId)}`,
      { method: 'GET', signal: fetchSignal }
    )

    if (lookupRes.status === 404) {
      setCachedSchedule(imdbId, null, TVMAZE_ENDED_OR_NEGATIVE_TTL_MS)
      return null
    }
    if (!lookupRes.ok) return null

    const showData = await readBoundedJson<Record<string, unknown>>(lookupRes, TVMAZE_MAX_LOOKUP_BYTES, fetchSignal)
    const showId = Number(showData?.id)
    if (!Number.isFinite(showId) || showId <= 0) return null

    const rawShowName = typeof showData.name === 'string' ? showData.name.trim() : ''
    const showName = rawShowName.length > MAX_EPISODE_NAME_LENGTH ? rawShowName.slice(0, MAX_EPISODE_NAME_LENGTH) : rawShowName
    const showStatus = typeof showData.status === 'string' ? showData.status.trim() : ''

    const episodesRes = await fetch(
      `${TVMAZE_API_BASE}/shows/${showId}/episodes`,
      { method: 'GET', signal: fetchSignal }
    )

    if (episodesRes.status === 404) {
      setCachedSchedule(imdbId, null, TVMAZE_ENDED_OR_NEGATIVE_TTL_MS)
      return null
    }
    if (!episodesRes.ok) return null

    const rawEpisodes = await readBoundedJson<unknown>(episodesRes, TVMAZE_MAX_EPISODES_BYTES, fetchSignal)
    const episodes = normalizeEpisodes(rawEpisodes)
    const schedule: TvMazeShowSchedule = {
      imdbId,
      showId,
      name: showName,
      status: showStatus,
      episodes
    }

    const hasUpcoming = findNextUpcomingEpisode(episodes) !== null
    const isEndedWithoutUpcoming = showStatus.toLowerCase() === 'ended' && !hasUpcoming
    const ttl = isEndedWithoutUpcoming ? TVMAZE_ENDED_OR_NEGATIVE_TTL_MS : TVMAZE_ACTIVE_TTL_MS
    setCachedSchedule(imdbId, schedule, ttl)
    return schedule
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
    if (controller) activeTvMazeControllers.delete(controller)
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }
}
