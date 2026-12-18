interface CacheEntry<T> {
  data: T
  timestamp: number
  ttl?: number
  weight: number
}

interface InflightEntry {
  promise: Promise<unknown>
  invalidated: boolean
  controller: AbortController | null
  subscribers: number
}

export type CacheLookupResult<T> =
  | { hit: true; value: T }
  | { hit: false }

const cache = new Map<string, CacheEntry<unknown>>()
const inflight = new Map<string, InflightEntry>()
const keyRevisions = new Map<string, number>()
let invalidationVersion = 0
let writeRevisionCounter = 0
let totalCacheWeight = 0

const DEFAULT_TTL = 5 * 60 * 1000
export const MAX_CACHE_ENTRIES = 250
export const MAX_CACHE_WEIGHT_BYTES = 2 * 1024 * 1024

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError')
  }
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

function matchesCachePattern(key: string, pattern: string): boolean {
  if (key === pattern) return true
  if (pattern.endsWith(':')) return key.startsWith(pattern)
  return key.startsWith(`${pattern}:`) || key.startsWith(`${pattern}_`)
}

/**
 * Fast approximate memory-weight estimator (bytes) without calling `JSON.stringify`.
 * Accounts for strings, arrays (seasons/episodes/videos/items), and nested objects.
 */
export function estimateCacheWeight(value: unknown, depth = 0): number {
  if (value === null || value === undefined) return 8
  const type = typeof value
  if (type === 'boolean' || type === 'number') return 8
  if (type === 'string') return 16 + (value as string).length * 2
  if (depth >= 5) return 64

  if (Array.isArray(value)) {
    const len = value.length
    if (len === 0) return 32
    const sampleCount = Math.min(len, 128)
    let sum = 32
    for (let i = 0; i < sampleCount; i += 1) {
      sum += estimateCacheWeight(value[i], depth + 1)
    }
    if (len > sampleCount) {
      const avg = (sum - 32) / sampleCount
      sum += Math.round(avg * (len - sampleCount))
    }
    return sum
  }

  if (type === 'object') {
    const obj = value as Record<string, unknown>
    const keys = Object.keys(obj)
    let sum = 48
    const maxKeys = Math.min(keys.length, 64)
    for (let i = 0; i < maxKeys; i += 1) {
      const k = keys[i]
      sum += 16 + k.length * 2 + estimateCacheWeight(obj[k], depth + 1)
    }
    if (keys.length > maxKeys) {
      sum += (keys.length - maxKeys) * 64
    }
    return sum
  }

  return 16
}

function deleteCacheKey(key: string): void {
  const existing = cache.get(key)
  if (!existing) return
  cache.delete(key)
  totalCacheWeight = Math.max(0, totalCacheWeight - existing.weight)
}

function pruneExpiredEntries(now: number): void {
  for (const [key, entry] of cache.entries()) {
    const entryTtl = entry.ttl ?? DEFAULT_TTL
    if (now - entry.timestamp > entryTtl) {
      deleteCacheKey(key)
      if (!inflight.has(key) && !inflight.has(`${key}:refresh`)) {
        keyRevisions.delete(key)
      }
    }
  }
}

export function getCacheStats(): { size: number; totalWeight: number } {
  return { size: cache.size, totalWeight: totalCacheWeight }
}

export function getInvalidationVersion(): number {
  return invalidationVersion
}

export function beginCacheWrite(key: string): number {
  const next = ++writeRevisionCounter
  keyRevisions.set(key, next)
  return next
}

export function isCacheWriteCurrent(key: string, revision: number): boolean {
  return keyRevisions.get(key) === revision
}

export function setCacheIfCurrent<T>(key: string, revision: number, data: T, ttl?: number): boolean {
  if (!isCacheWriteCurrent(key, revision)) return false
  setCache(key, data, ttl)
  return true
}

export function getCachedEntriesByPrefix<T>(prefix: string): Array<[string, T]> {
  const now = Date.now()
  const result: Array<[string, T]> = []
  for (const [key, entry] of cache.entries()) {
    if (!key.startsWith(prefix)) continue
    const entryTtl = entry.ttl ?? DEFAULT_TTL
    if (now - entry.timestamp > entryTtl) continue
    result.push([key, entry.data as T])
  }
  return result
}

/**
 * Explicit cache lookup distinguishing a cached `null` hit from a cache miss (#59).
 */
export function getCacheEntry<T>(key: string, ttl: number = DEFAULT_TTL): CacheLookupResult<T> {
  const entry = cache.get(key)
  if (!entry) return { hit: false }

  const effectiveTtl = entry.ttl !== undefined ? Math.min(ttl, entry.ttl) : ttl
  if (Date.now() - entry.timestamp > effectiveTtl) {
    deleteCacheKey(key)
    return { hit: false }
  }

  // Refresh LRU recency in Map insertion order.
  cache.delete(key)
  cache.set(key, entry)
  return { hit: true, value: entry.data as T }
}

export function getCached<T>(key: string, ttl: number = DEFAULT_TTL): T | null {
  const lookup = getCacheEntry<T>(key, ttl)
  return lookup.hit ? lookup.value : null
}

export function setCache<T>(key: string, data: T, ttl?: number): void {
  const now = Date.now()
  const weight = estimateCacheWeight(data)
  if (weight > MAX_CACHE_WEIGHT_BYTES) {
    // Oversized entry cannot fit inside the shared LRU weight budget: drop any stale
    // value for this key without evicting useful existing entries or exceeding the cap (#59).
    if (cache.has(key)) {
      deleteCacheKey(key)
    }
    return
  }

  if (cache.has(key)) {
    deleteCacheKey(key)
  }
  pruneExpiredEntries(now)

  const entry: CacheEntry<T> = {
    data,
    timestamp: now,
    ...(ttl !== undefined ? { ttl } : {}),
    weight
  }
  cache.set(key, entry)
  totalCacheWeight += weight

  while (
    cache.size > MAX_CACHE_ENTRIES ||
    totalCacheWeight > MAX_CACHE_WEIGHT_BYTES
  ) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    deleteCacheKey(oldestKey)
    if (!inflight.has(oldestKey) && !inflight.has(`${oldestKey}:refresh`)) {
      keyRevisions.delete(oldestKey)
    }
  }
}

export function invalidateCache(pattern?: string): void {
  invalidationVersion += 1
  if (!pattern) {
    cache.clear()
    totalCacheWeight = 0
    keyRevisions.clear()
    for (const entry of inflight.values()) {
      entry.invalidated = true
    }
    inflight.clear()
    return
  }

  for (const key of Array.from(cache.keys())) {
    if (matchesCachePattern(key, pattern)) {
      deleteCacheKey(key)
    }
  }
  for (const key of Array.from(keyRevisions.keys())) {
    if (matchesCachePattern(key, pattern)) {
      keyRevisions.delete(key)
    }
  }
  for (const [key, entry] of Array.from(inflight.entries())) {
    if (matchesCachePattern(key, pattern)) {
      entry.invalidated = true
      inflight.delete(key)
    }
  }
}

export function createCacheKey(...parts: (string | number | undefined)[]): string {
  return parts.filter(p => p !== undefined).join(':')
}

function subscribeToInflight<T>(
  key: string,
  entry: InflightEntry,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  entry.subscribers += 1
  if (!signal) {
    return entry.promise as Promise<T>
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      entry.subscribers = Math.max(0, entry.subscribers - 1)
      if (entry.subscribers === 0) {
        entry.invalidated = true
        if (inflight.get(key) === entry) {
          inflight.delete(key)
        }
        try {
          entry.controller?.abort()
        } catch {
          // ignore
        }
      }
      reject(createAbortError())
    }

    signal.addEventListener('abort', onAbort)

    ;(entry.promise as Promise<T>).then(
      value => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        entry.subscribers = Math.max(0, entry.subscribers - 1)
        resolve(value)
      },
      err => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        entry.subscribers = Math.max(0, entry.subscribers - 1)
        reject(err)
      }
    )
  })
}

export interface InflightOptions {
  signal?: AbortSignal
}

export interface CachedFetchOptions extends InflightOptions {
  /** Shorter TTL used when the fetched result is `null` / `undefined` (#59). */
  negativeTtl?: number
}

/** Share one in-flight Promise per key so parallel callers do not duplicate network. */
export function withInflight<T>(
  key: string,
  fetchFn: (isCurrent: () => boolean, transportSignal?: AbortSignal) => Promise<T>,
  options?: InflightOptions
): Promise<T> {
  const signal = options?.signal
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }

  const existing = inflight.get(key)
  if (existing && !existing.invalidated) {
    return subscribeToInflight<T>(key, existing, signal)
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const entry: InflightEntry = {
    promise: Promise.resolve(),
    invalidated: false,
    controller,
    subscribers: 0
  }
  const isCurrent = () => !entry.invalidated && inflight.get(key) === entry
  inflight.set(key, entry)

  const run = async (): Promise<T> => {
    try {
      return await fetchFn(isCurrent, controller ? controller.signal : undefined)
    } finally {
      if (inflight.get(key) === entry) {
        inflight.delete(key)
      }
    }
  }

  const promise = run()
  // Prevent unhandled rejections if the last cancellable subscriber aborts.
  promise.catch(() => {})
  entry.promise = promise
  return subscribeToInflight<T>(key, entry, signal)
}

export async function cachedFetch<T>(
  key: string,
  fetchFn: (transportSignal?: AbortSignal) => Promise<T>,
  ttl?: number,
  options?: CachedFetchOptions
): Promise<T> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw createAbortError()
  }

  const cached = getCacheEntry<T>(key, ttl)
  if (cached.hit) return cached.value

  return withInflight(key, async (isCurrent, transportSignal) => {
    const rev = beginCacheWrite(key)
    const result = await fetchFn(transportSignal)
    if (isCurrent()) {
      const entryTtl = (result === null || result === undefined) && options?.negativeTtl !== undefined
        ? options.negativeTtl
        : ttl
      setCacheIfCurrent(key, rev, result, entryTtl)
    }
    return result
  }, { signal })
}

export interface RefreshFetchOptions<T = unknown> {
  refresh?: boolean
  /** Start a fresh request even if a previous refresh is still held by another subscriber (#42). */
  bypassInflight?: boolean
  ttl?: number
  signal?: AbortSignal
  /** Invoked when this fetch wins the key write revision (even if the full entry exceeds the LRU weight cap). */
  onCommit?: (result: T) => void
}

/**
 * Revision-safe cache read/refresh helper:
 * - A newer `refresh` bumps the key revision so a late normal read cannot overwrite it.
 * - While a `refresh` is active, new non-refresh reads attach to that active refresh
 *   without starting a stale parallel fetch, while preserving the previous cached entry
 *   until replacement succeeds.
 * - Subscriber aborts are isolated; transport only aborts when the last subscriber cancels.
 */
export function fetchWithRefresh<T>(
  key: string,
  fetchFn: (transportSignal?: AbortSignal) => Promise<T>,
  options?: RefreshFetchOptions<T>
): Promise<T> {
  const signal = options?.signal
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }

  const refreshKey = `${key}:refresh`
  if (options?.refresh) {
    if (options.bypassInflight) {
      const existingRefresh = inflight.get(refreshKey)
      if (existingRefresh && !existingRefresh.invalidated) {
        // Keep existing refresh running for any other active subscribers,
        // while letting this explicit retry start a fresh request & revision.
        existingRefresh.invalidated = true
        inflight.delete(refreshKey)
      }
    }
    return withInflight(refreshKey, async (isCurrent, transportSignal) => {
      const rev = beginCacheWrite(key)
      const result = await fetchFn(transportSignal)
      if (isCurrent() && setCacheIfCurrent(key, rev, result, options?.ttl)) {
        options?.onCommit?.(result)
      }
      return result
    }, { signal })
  }

  const activeRefresh = inflight.get(refreshKey)
  if (activeRefresh && !activeRefresh.invalidated) {
    return subscribeToInflight<T>(refreshKey, activeRefresh, signal)
  }

  const cached = getCacheEntry<T>(key, options?.ttl)
  if (cached.hit) {
    return Promise.resolve(cached.value)
  }

  return withInflight(key, async (isCurrent, transportSignal) => {
    const rev = beginCacheWrite(key)
    const result = await fetchFn(transportSignal)
    if (isCurrent() && setCacheIfCurrent(key, rev, result, options?.ttl)) {
      options?.onCommit?.(result)
    }
    return result
  }, { signal })
}
