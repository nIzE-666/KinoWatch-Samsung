import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { getCached, setCache, invalidateCache, createCacheKey, withInflight, cachedFetch, MAX_CACHE_ENTRIES } from '../../src/api/cache'

describe('cache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    invalidateCache()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('getCached/setCache', () => {
    it('returns null for missing key', () => {
      expect(getCached('missing')).toBeNull()
    })

    it('stores and retrieves value', () => {
      setCache('test', { foo: 'bar' })
      expect(getCached('test')).toEqual({ foo: 'bar' })
    })

    it('returns null after TTL expires', () => {
      setCache('test', { foo: 'bar' })

      vi.advanceTimersByTime(4 * 60 * 1000)
      expect(getCached('test')).toEqual({ foo: 'bar' })

      vi.advanceTimersByTime(2 * 60 * 1000)
      expect(getCached('test')).toBeNull()
    })

    it('uses custom TTL', () => {
      setCache('test', { foo: 'bar' })

      vi.advanceTimersByTime(30 * 1000)
      expect(getCached('test', 60 * 1000)).toEqual({ foo: 'bar' })

      vi.advanceTimersByTime(31 * 1000)
      expect(getCached('test', 60 * 1000)).toBeNull()
    })
    it('evicts least recently used entries when exceeding MAX_CACHE_ENTRIES', () => {
      for (let i = 0; i < MAX_CACHE_ENTRIES; i++) {
        setCache(`key:${i}`, i)
      }
      // Touch key:0 so it becomes most recently used.
      expect(getCached('key:0')).toBe(0)

      // Inserting one more should evict key:1 (oldest unused), keeping key:0.
      setCache('key:overflow', 'new')
      expect(getCached('key:1')).toBeNull()
      expect(getCached('key:0')).toBe(0)
      expect(getCached('key:overflow')).toBe('new')
    })
  })

  describe('invalidateCache', () => {
    it('clears all cache when called without pattern', () => {
      setCache('key1', 'value1')
      setCache('key2', 'value2')

      invalidateCache()

      expect(getCached('key1')).toBeNull()
      expect(getCached('key2')).toBeNull()
    })

    it('clears only matching keys when called with pattern', () => {
      setCache('items:movie:1', 'movie1')
      setCache('items:movie:2', 'movie2')
      setCache('user', 'userData')

      invalidateCache('items')

      expect(getCached('items:movie:1')).toBeNull()
      expect(getCached('items:movie:2')).toBeNull()
      expect(getCached('user')).toEqual('userData')
    })

    it('respects key segment boundaries so bookmark:1 does not clear bookmark:10', () => {
      setCache('bookmark:1:1:50', 'folder1')
      setCache('bookmark:10:1:50', 'folder10')
      setCache('bookmarks', 'list')
      setCache('watching_v2', 'w1')
      setCache('watching_serials', 'w2')

      invalidateCache('bookmark:1')

      expect(getCached('bookmark:1:1:50')).toBeNull()
      expect(getCached('bookmark:10:1:50')).toBe('folder10')
      expect(getCached('bookmarks')).toBe('list')

      invalidateCache('watching')

      expect(getCached('watching_v2')).toBeNull()
      expect(getCached('watching_serials')).toBeNull()
    })

    it('prevents stale invalidated in-flight requests from writing cache or evicting newer inflight', async () => {
      let resolveFirst!: (val: string) => void
      let resolveSecond!: (val: string) => void

      const first = cachedFetch('watching_v2', () => new Promise<string>(r => { resolveFirst = r }))
      invalidateCache('watching')

      const second = cachedFetch('watching_v2', () => new Promise<string>(r => { resolveSecond = r }))
      const shouldNotRun = vi.fn(async () => 'should-not-run')
      const secondJoined = withInflight('watching_v2', shouldNotRun)
      expect(shouldNotRun).not.toHaveBeenCalled()

      resolveFirst('stale')
      await expect(first).resolves.toBe('stale')
      // Stale resolution must NOT write cache or delete second's inflight entry.
      expect(getCached('watching_v2')).toBeNull()
      const stillJoined = withInflight('watching_v2', shouldNotRun)
      expect(stillJoined).toBe(secondJoined)
      expect(shouldNotRun).not.toHaveBeenCalled()

      resolveSecond('fresh')
      await expect(second).resolves.toBe('fresh')
      await expect(stillJoined).resolves.toBe('fresh')
      expect(getCached('watching_v2')).toBe('fresh')
    })
  })

  describe('createCacheKey', () => {
    it('joins parts with colon', () => {
      expect(createCacheKey('items', 'movie', 1)).toBe('items:movie:1')
    })

    it('filters out undefined values', () => {
      expect(createCacheKey('items', undefined, 'movie', undefined)).toBe('items:movie')
    })

    it('handles single part', () => {
      expect(createCacheKey('user')).toBe('user')
    })
  })
})
