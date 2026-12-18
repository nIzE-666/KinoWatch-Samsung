import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TVMAZE_TIMEOUT_MS,
  clearTvMazeCache,
  fetchTvMazeSchedule,
  findNextUpcomingEpisode,
  flushTvMazeCache,
  getUpcomingEpisodesForSeason,
  type TvMazeEpisode
} from '../../src/api/tvmaze'

describe('TVMaze direct episode schedule client', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    localStorage.clear()
    clearTvMazeCache()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.useRealTimers()
  })

  it('looks up show by IMDb ID, fetches episodes, and caches active schedule', async () => {
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/lookup/shows?imdb=tt0903747')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 169, name: 'Breaking Bad', status: 'Running' })
        } as unknown as Response
      }
      if (url.includes('/shows/169/episodes')) {
        const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
        return {
          ok: true,
          status: 200,
          json: async () => ([
            { id: 1, season: 1, number: 1, name: 'Pilot', airdate: '2020-01-01', airstamp: '2020-01-01T20:00:00+00:00' },
            { id: 2, season: 1, number: 2, name: 'Next Ep', airdate: futureDate, airstamp: `${futureDate}T20:00:00+00:00` }
          ])
        } as unknown as Response
      }
      return { ok: false, status: 404 } as unknown as Response
    })

    const first = await fetchTvMazeSchedule(903747)
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(first?.showId).toBe(169)
    expect(first?.episodes).toHaveLength(1)
    expect(first?.episodes[0].name).toBe('Next Ep')

    // Cached second call makes zero network requests.
    const second = await fetchTvMazeSchedule('tt0903747')
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(second).toEqual(first)
  })

  it('negative-caches 404 lookups and uses 7d TTL for ended shows without upcoming episodes', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response)

    expect(await fetchTvMazeSchedule('tt9999999')).toBeNull()
    expect(await fetchTvMazeSchedule('tt9999999')).toBeNull()
    expect(global.fetch).toHaveBeenCalledTimes(1)

    const now = Date.now()
    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/lookup/shows')) {
        return { ok: true, status: 200, json: async () => ({ id: 500, name: 'Ended Show', status: 'Ended' }) } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ([{ id: 1, season: 1, number: 1, name: 'Old', airdate: '2020-01-01', airstamp: '2020-01-01T20:00:00+00:00' }])
      } as unknown as Response
    })

    await fetchTvMazeSchedule('tt8888888')
    flushTvMazeCache()
    const raw = JSON.parse(localStorage.getItem('kpuppy_tvmaze_cache') || '{}')
    // Ended show with no future episodes gets ~7 days TTL (> 6 days from now).
    expect(raw.tt8888888.expiresAt - now).toBeGreaterThan(6 * 24 * 60 * 60 * 1000)
  })

  it('returns null silently on timeout, network errors, or invalid IMDb IDs', async () => {
    global.fetch = vi.fn()
    expect(await fetchTvMazeSchedule(0)).toBeNull()
    expect(await fetchTvMazeSchedule('invalid')).toBeNull()
    expect(global.fetch).not.toHaveBeenCalled()

    vi.useFakeTimers()
    global.fetch = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal | undefined
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))

    const pending = fetchTvMazeSchedule('tt7777777')
    await vi.advanceTimersByTimeAsync(TVMAZE_TIMEOUT_MS + 50)
    expect(await pending).toBeNull()
    vi.useRealTimers()

    global.fetch = vi.fn(async () => { throw new TypeError('Offline') })
    expect(await fetchTvMazeSchedule('tt7777777')).toBeNull()
  })

  it('finds next upcoming episode and filters upcoming episodes for a specific season', () => {
    const now = new Date(2026, 11, 7, 12, 0, 0).getTime()
    const earlierToday = new Date(2026, 11, 7, 2, 0, 0).toISOString()
    const tonight = new Date(2026, 11, 7, 20, 0, 0).toISOString()
    const nextWeek = new Date(2026, 11, 14, 20, 0, 0).toISOString()
    const episodes: TvMazeEpisode[] = [
      { id: 1, season: 2, number: 3, name: 'Aired Earlier Today', airdate: '2026-12-07', airstamp: earlierToday },
      { id: 2, season: 2, number: 4, name: 'Airs Tonight', airdate: '2026-12-07', airstamp: tonight },
      { id: 3, season: 2, number: 5, name: 'Next Week', airdate: '2026-12-14', airstamp: nextWeek },
      { id: 4, season: 2, number: 6, name: 'Date Only Future', airdate: '2026-12-21', airstamp: null },
      { id: 5, season: 3, number: 1, name: 'Season 3 Premiere', airdate: '2027-01-10', airstamp: null }
    ]

    const next = findNextUpcomingEpisode(episodes, now)
    expect(next).toMatchObject({ season: 2, number: 4, name: 'Airs Tonight', daysUntil: 0, displayDate: '2026-12-07' })

    // Exclude already-available episode 4 in KinoPub -> should return episodes 5 and 6 for Season 2.
    const season2Upcoming = getUpcomingEpisodesForSeason(episodes, 2, [1, 2, 3, 4], now)
    expect(season2Upcoming.map(e => ({ number: e.number, daysUntil: e.daysUntil }))).toEqual([
      { number: 5, daysUntil: 7 },
      { number: 6, daysUntil: 14 }
    ])
  })

  it('prunes old aired episodes and caps stored upcoming episodes to 40 earliest in localStorage', async () => {
    const todayMs = Date.now()
    const makeDate = (offsetDays: number) => new Date(todayMs + offsetDays * 86_400_000).toISOString().slice(0, 10)
    const manyEpisodes = [
      // 10 old episodes from years ago -> must all be pruned
      ...Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        season: 1,
        number: i + 1,
        name: `Past ${i + 1}`,
        airdate: makeDate(-365 + i),
        airstamp: null
      })),
      // 55 future episodes out of order -> must keep earliest 40 sorted ascending
      ...Array.from({ length: 55 }, (_, i) => ({
        id: 100 + i,
        season: 2,
        number: 55 - i,
        name: `Future ${55 - i}`,
        airdate: makeDate(56 - i),
        airstamp: null
      }))
    ]

    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/lookup/shows')) {
        return { ok: true, status: 200, json: async () => ({ id: 700, name: 'Long Show', status: 'Running' }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => manyEpisodes } as unknown as Response
    })

    const schedule = await fetchTvMazeSchedule('tt0700700')
    expect(schedule?.episodes).toHaveLength(40)
    expect(schedule?.episodes[0].number).toBe(1)
    expect(schedule?.episodes[39].number).toBe(40)

    flushTvMazeCache()
    const raw = JSON.parse(localStorage.getItem('kpuppy_tvmaze_cache') || '{}')
    expect(raw.tt0700700.data.episodes).toHaveLength(40)
  })
})
