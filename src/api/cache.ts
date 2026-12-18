interface CacheEntry<T> {
  data: T
  timestamp: number
}

interface InflightEntry {
  promise: Promise<unknown>
  invalidated: boolean
  controller: AbortController | null
  subscribers: number
}

const cache = new Map<string, CacheEntry<unknown>>()
const inflight = new Map<string, InflightEntry>()
const keyRevisions = new Map<string, number>()
let invalidationVersion = 0
let writeRevisionCounter = 0

const DEFAULT_TTL = 5 * 60 * 1000
export const MAX_CACHE_ENTRIES = 250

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

export function setCacheIfCurrent<T>(key: string, revision: number, data: T): boolean {
  if (!isCacheWriteCurrent(key, revision)) return false
  setCache(key, data)
  return true
}

export function getCachedEntriesByPrefix<T>(prefix: string): Array<[string, T]> {
  const now = Date.now()
  const result: Array<[string, T]> = []
  for (const [key, entry] of cache.entries()) {
    if (!key.startsWith(prefix)) continue
    if (now - entry.timestamp > DEFAULT_TTL) continue
    result.push([key, entry.data as T])
  }
  return result
}

export function getCached<T>(key: string, ttl: number = DEFAULT_TTL): T | null {
  const entry = cache.get(key)
  if (!entry) return null

  if (Date.now() - entry.timestamp > ttl) {
    cache.delete(key)
    return null
  }

  // Refresh LRU recency in Map insertion order.
  cache.delete(key)
  cache.set(key, entry)
  return entry.data as T
}

export function setCache<T>(key: string, data: T): void {
  if (cache.has(key)) {
    cache.delete(key)
  }
  cache.set(key, {
    data,
    timestamp: Date.now()
  })
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
    if (!inflight.has(oldestKey) && !inflight.has(`${oldestKey}:refresh`)) {
      keyRevisions.delete(oldestKey)
    }
  }
}

export function invalidateCache(pattern?: string): void {
  invalidationVersion += 1
  if (!pattern) {
    cache.clear()
    keyRevisions.clear()
    for (const entry of inflight.values()) {
      entry.invalidated = true
    }
    inflight.clear()
    return
  }

  for (const key of cache.keys()) {
    if (matchesCachePattern(key, pattern)) {
      cache.delete(key)
    }
  }
  for (const key of keyRevisions.keys()) {
    if (matchesCachePattern(key, pattern)) {
      keyRevisions.delete(key)
    }
  }
  for (const [key, entry] of inflight.entries()) {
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
  options?: InflightOptions
): Promise<T> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw createAbortError()
  }

  const cached = getCached<T>(key, ttl)
  if (cached) return cached

  return withInflight(key, async (isCurrent, transportSignal) => {
    const rev = beginCacheWrite(key)
    const result = await fetchFn(transportSignal)
    if (isCurrent()) {
      setCacheIfCurrent(key, rev, result)
    }
    return result
  }, { signal })
}

export interface RefreshFetchOptions {
  refresh?: boolean
  /** Start a fresh request even if a previous refresh is still held by another subscriber (#42). */
  bypassInflight?: boolean
  ttl?: number
  signal?: AbortSignal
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
  options?: RefreshFetchOptions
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
      if (isCurrent()) {
        setCacheIfCurrent(key, rev, result)
      }
      return result
    }, { signal })
  }

  const activeRefresh = inflight.get(refreshKey)
  if (activeRefresh && !activeRefresh.invalidated) {
    return subscribeToInflight<T>(refreshKey, activeRefresh, signal)
  }

  const cached = getCached<T>(key, options?.ttl)
  if (cached) {
    return Promise.resolve(cached)
  }

  return withInflight(key, async (isCurrent, transportSignal) => {
    const rev = beginCacheWrite(key)
    const result = await fetchFn(transportSignal)
    if (isCurrent()) {
      setCacheIfCurrent(key, rev, result)
    }
    return result
  }, { signal })
}
