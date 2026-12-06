interface CacheEntry<T> {
  data: T
  timestamp: number
}

interface InflightEntry {
  promise: Promise<unknown>
  invalidated: boolean
}

const cache = new Map<string, CacheEntry<unknown>>()
const inflight = new Map<string, InflightEntry>()
let invalidationVersion = 0

const DEFAULT_TTL = 5 * 60 * 1000
export const MAX_CACHE_ENTRIES = 250

function matchesCachePattern(key: string, pattern: string): boolean {
  if (key === pattern) return true
  if (pattern.endsWith(':')) return key.startsWith(pattern)
  return key.startsWith(`${pattern}:`) || key.startsWith(`${pattern}_`)
}

export function getInvalidationVersion(): number {
  return invalidationVersion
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
  }
}

export function invalidateCache(pattern?: string): void {
  invalidationVersion += 1
  if (!pattern) {
    cache.clear()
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

/** Share one in-flight Promise per key so parallel callers do not duplicate network. */
export function withInflight<T>(
  key: string,
  fetchFn: (isCurrent: () => boolean) => Promise<T>
): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing.promise as Promise<T>

  const entry: InflightEntry = {
    promise: Promise.resolve(),
    invalidated: false
  }
  const isCurrent = () => !entry.invalidated && inflight.get(key) === entry
  inflight.set(key, entry)

  const run = async (): Promise<T> => {
    try {
      return await fetchFn(isCurrent)
    } finally {
      if (inflight.get(key) === entry) {
        inflight.delete(key)
      }
    }
  }

  const promise = run()
  entry.promise = promise
  return promise
}

export async function cachedFetch<T>(
  key: string,
  fetchFn: () => Promise<T>,
  ttl?: number
): Promise<T> {
  const cached = getCached<T>(key, ttl)
  if (cached) return cached

  return withInflight(key, async (isCurrent) => {
    const result = await fetchFn()
    if (isCurrent()) {
      setCache(key, result)
    }
    return result
  })
}
