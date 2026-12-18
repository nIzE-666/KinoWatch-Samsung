import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INTRODB_CACHE_MAX_ENTRIES,
  INTRODB_TIMEOUT_MS,
  clearIntroDbCache,
  fetchIntroDbSegments,
  findActiveSkipSegment,
  flushIntroDbCache
} from '../../src/api/introdb'

describe('IntroDB direct client', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    localStorage.clear()
    clearIntroDbCache()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.useRealTimers()
  })

  it('fetches and normalizes TV episode segments (sec + ms fallback) and caches hits', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        imdb_id: 'tt0903747',
        media_type: 'tv',
        is_movie: false,
        season: 1,
        episode: 2,
        intro: { start_sec: 12, end_sec: 42, confidence: 0.96 },
        recap: { start_ms: 0, end_ms: 10000 },
        outro: { start_sec: 2700, end_sec: 2760 },
        post_credits: { start_sec: 2765, end_sec: 2780 },
        no_intro: false,
        no_recap: false,
        no_outro: false
      })
    }) as unknown as Response)

    const first = await fetchIntroDbSegments({ imdbId: 903747, season: 1, episode: 2 })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.introdb.app/segments?imdb_id=tt0903747&season=1&episode=2',
      expect.objectContaining({ method: 'GET' })
    )
    expect(first).toEqual({
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 2,
      intro: { startSec: 12, endSec: 42, confidence: 0.96 },
      recap: { startSec: 0, endSec: 10 },
      outro: { startSec: 2700, endSec: 2760 },
      postCredits: { startSec: 2765, endSec: 2780 }
    })

    // Second call uses localStorage/memory cache without refetching.
    const second = await fetchIntroDbSegments({ imdbId: 'tt0903747', season: 1, episode: 2 })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
  })

  it('supports movie queries and discards < 1s or flagged no_* segments', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        intro: { start_sec: 10, end_sec: 10.5 }, // < 1s -> discarded
        recap: { start_sec: 0, end_sec: 30 },
        no_recap: true, // explicitly suppressed
        outro: { start_sec: 6000, end_sec: 6180 }
      })
    }) as unknown as Response)

    const result = await fetchIntroDbSegments({ imdbId: 'tt0133093', isMovie: true })
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.introdb.app/segments?imdb_id=tt0133093&is_movie=true',
      expect.objectContaining({ method: 'GET' })
    )
    expect(result?.intro).toBeNull()
    expect(result?.recap).toBeNull()
    expect(result?.outro).toEqual({ startSec: 6000, endSec: 6180 })
  })

  it('negative-caches 404 and empty responses so subsequent calls skip fetch', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response)

    const first = await fetchIntroDbSegments({ imdbId: 'tt1111111', season: 1, episode: 1 })
    const second = await fetchIntroDbSegments({ imdbId: 'tt1111111', season: 1, episode: 1 })
    expect(first).toBeNull()
    expect(second).toBeNull()
    expect(global.fetch).toHaveBeenCalledTimes(1)

    // Empty segments response is also negative-cached.
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ intro: null, recap: null, outro: null, post_credits: null })
    }) as unknown as Response)

    expect(await fetchIntroDbSegments({ imdbId: 'tt2222222', isMovie: true })).toBeNull()
    expect(await fetchIntroDbSegments({ imdbId: 'tt2222222', isMovie: true })).toBeNull()
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('returns null silently on 5000ms timeout or network failure without negative caching', async () => {
    vi.useFakeTimers()
    global.fetch = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal | undefined
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))

    const pending = fetchIntroDbSegments({ imdbId: 'tt3333333', season: 1, episode: 1 })
    await vi.advanceTimersByTimeAsync(INTRODB_TIMEOUT_MS + 50)
    expect(await pending).toBeNull()
    vi.useRealTimers()

    // Subsequent call after timeout still tries network (not poisoned by transient outage).
    global.fetch = vi.fn(async () => { throw new TypeError('Offline') })
    expect(await fetchIntroDbSegments({ imdbId: 'tt3333333', season: 1, episode: 1 })).toBeNull()
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('never fetches for invalid IMDb IDs and bounds LRU cache at 100 entries', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response)
    expect(await fetchIntroDbSegments({ imdbId: 0, isMovie: true })).toBeNull()
    expect(await fetchIntroDbSegments({ imdbId: 'bad', isMovie: true })).toBeNull()
    expect(global.fetch).not.toHaveBeenCalled()

    for (let i = 1; i <= INTRODB_CACHE_MAX_ENTRIES + 5; i++) {
      await fetchIntroDbSegments({ imdbId: 1000000 + i, isMovie: true })
    }
    flushIntroDbCache()
    const stored = JSON.parse(localStorage.getItem('kpuppy_introdb_cache') || '{}')
    expect(Object.keys(stored)).toHaveLength(INTRODB_CACHE_MAX_ENTRIES)
  })

  it('evaluates findActiveSkipSegment boundaries cleanly (inclusive start, end - 0.5 exclusive)', () => {
    const segments = {
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 1,
      recap: { startSec: 0, endSec: 20 },
      intro: { startSec: 30, endSec: 90 },
      outro: { startSec: 2500, endSec: 2600 },
      postCredits: null
    }

    expect(findActiveSkipSegment(null, 50)).toBeNull()
    expect(findActiveSkipSegment(segments, 0)).toEqual({ kind: 'recap', startSec: 0, endSec: 20 })
    expect(findActiveSkipSegment(segments, 19.5)).toBeNull()
    expect(findActiveSkipSegment(segments, 29.9)).toBeNull()
    expect(findActiveSkipSegment(segments, 30)).toEqual({ kind: 'intro', startSec: 30, endSec: 90 })
    expect(findActiveSkipSegment(segments, 89.4)).toEqual({ kind: 'intro', startSec: 30, endSec: 90 })
    expect(findActiveSkipSegment(segments, 89.5)).toBeNull()
    expect(findActiveSkipSegment(segments, 2550)).toEqual({ kind: 'outro', startSec: 2500, endSec: 2600 })
  })
})
