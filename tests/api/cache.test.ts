import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { getCached, setCache, invalidateCache, createCacheKey, MAX_CACHE_ENTRIES } from '../../src/api/cache'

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
