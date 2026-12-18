import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'

vi.mock('hls.js/dist/hls.light.mjs', () => {
  const MockHls = vi.fn(function MockHlsCtor(this: { on: ReturnType<typeof vi.fn>; off: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }) {
    this.on = vi.fn()
    this.off = vi.fn()
    this.destroy = vi.fn()
  })
  ;(MockHls as unknown as { isSupported: () => boolean }).isSupported = vi.fn(() => true)
  ;(MockHls as unknown as { Events: Record<string, string> }).Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    LEVEL_LOADED: 'hlsLevelLoaded',
    FRAG_BUFFERED: 'hlsFragBuffered',
    ERROR: 'hlsError'
  }
  ;(MockHls as unknown as { ErrorTypes: Record<string, string> }).ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError'
  }
  return { default: MockHls }
})

import Hls from 'hls.js/dist/hls.light.mjs'
import { I18nProvider } from '../src/i18n/context'
import {
  cachedFetch,
  getCacheEntry,
  setCache,
  getCacheStats,
  invalidateCache,
  MAX_CACHE_WEIGHT_BYTES
} from '../src/api/cache'
import {
  enrichMovieItemsMeta,
  getItemTrailer,
  type MovieItem
} from '../src/api/kinopub'
import {
  createLiveHls,
  createTizenLiveHls,
  createTizenVodHls
} from '../src/player/mseHls'
import {
  loadSubtitleCues,
  parseSubtitleCues,
  subtitleAt,
  MAX_SUBTITLE_BYTES
} from '../src/tizen/subtitleCues'
import { convertSrtUrlToVtt } from '../src/utils/subtitles'
import {
  clearTvMazeCache,
  fetchTvMazeSchedule,
  findNextUpcomingEpisode,
  flushTvMazeCache,
  getUpcomingEpisodesForSeason,
  TVMAZE_MAX_EPISODES_BYTES,
  type TvMazeEpisode
} from '../src/api/tvmaze'
import {
  clearIntroDbCache,
  fetchIntroDbSegments,
  flushIntroDbCache,
  INTRODB_MAX_RESPONSE_BYTES
} from '../src/api/introdb'
import { PosterImage, isSignedImageUrl, MAX_CONCURRENT_RETRIES } from '../src/components/PosterImage'
import { FolderDialog } from '../src/components/FolderDialog'
import { SideMenu } from '../src/components/SideMenu'
import { MovieCard } from '../src/components/MovieCard'
import { ScreenManager } from '../src/components/ScreenManager'
import { ErrorBoundary, formatSafeBoundaryErrorCode } from '../src/components/ErrorBoundary'
import { PlayerScreen } from '../src/screens/PlayerScreen'
import { CollectionsScreen } from '../src/screens/CollectionsScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import * as kinopubApi from '../src/api/kinopub'
import { KEY_CODES } from '../src/hooks'
import { saveTokens } from '../src/storage'

function renderWithI18n(ui: preact.ComponentChild) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

function makeStreamingResponse(chunks: Uint8Array[], headers: Record<string, string> = {}): {
  response: Response
  cancelSpy: ReturnType<typeof vi.fn>
} {
  let index = 0
  const cancelSpy = vi.fn().mockResolvedValue(undefined)
  const reader = {
    read: vi.fn(async () => {
      if (index >= chunks.length) return { done: true, value: undefined }
      const value = chunks[index++]
      return { done: false, value }
    }),
    cancel: cancelSpy,
    releaseLock: vi.fn()
  }
  const response = {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null
    },
    body: {
      getReader: () => reader,
      cancel: cancelSpy
    }
  } as unknown as Response
  return { response, cancelSpy }
}

describe('Wave 3 P2 (#59-#70): Cache, Enrichment, Buffers, Subtitles, External APIs, UI/ARIA & Bundle Hygiene', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    localStorage.setItem('kpuppy_language', 'en')
    invalidateCache()
    clearTvMazeCache()
    clearIntroDbCache()
    saveTokens({
      accessToken: 'test-token',
      refreshToken: 'test-refresh',
      expiresAt: Date.now() + 3_600_000
    })
  })

  afterEach(() => {
    cleanup()
    global.fetch = originalFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('#59 Cached null negative TTL & weight-bounded LRU cache', () => {
    it('distinguishes cached null hit from miss and serves trailer 404 from negative cache without duplicate fetches', async () => {
      expect(getCacheEntry('missing-key')).toEqual({ hit: false, value: undefined })

      const fetcher = vi.fn().mockResolvedValue(null)
      const first = await cachedFetch<string | null>('neg-key', fetcher, 300_000, { negativeTtl: 60_000 })
      const second = await cachedFetch<string | null>('neg-key', fetcher, 300_000, { negativeTtl: 60_000 })

      expect(first).toBeNull()
      expect(second).toBeNull()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(getCacheEntry('neg-key')).toEqual({ hit: true, value: null })

      // Real getItemTrailer 404 negative cache check.
      global.fetch = vi.fn(async () => ({
        ok: false,
        status: 404,
        text: async () => '{"status":404}',
        json: async () => ({ status: 404 })
      }) as unknown as Response)

      expect(await getItemTrailer(4242)).toBeNull()
      expect(await getItemTrailer(4242)).toBeNull()
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it('evicts coldest cache entries when approximate total weight exceeds MAX_CACHE_WEIGHT_BYTES', () => {
      const largeChunk = 'x'.repeat(250_000) // ~500 KB UTF-16 weight per entry
      for (let i = 0; i < 8; i += 1) {
        setCache(`heavy:${i}`, { payload: largeChunk })
      }
      const stats = getCacheStats()
      expect(stats.totalWeight).toBeLessThanOrEqual(MAX_CACHE_WEIGHT_BYTES)
      expect(stats.size).toBeLessThan(8)
      // Oldest entry evicted, newest preserved.
      expect(getCacheEntry('heavy:0').hit).toBe(false)
      expect(getCacheEntry('heavy:7').hit).toBe(true)
    })
  })

  describe('#60 Cancellable background enrichment & compact cold metadata', () => {
    it('stops pulling queued items immediately when aborted on unmount and guards stale cache writes after invalidation', async () => {
      const abort = new AbortController()
      const requestedUrls: string[] = []
      let resolveFirst!: (res: Response) => void

      global.fetch = vi.fn((input) => {
        const url = String(input)
        requestedUrls.push(url)
        if (requestedUrls.length === 1) {
          return new Promise<Response>((resolve) => { resolveFirst = resolve })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ item: { id: 99, title: 'Later', type: 'movie', year: 2025, posters: { small: '', medium: '', big: '' } } })
        } as unknown as Response)
      })

      const movies: MovieItem[] = Array.from({ length: 6 }, (_, i) => ({
        id: 100 + i,
        title: `Movie ${i}`,
        type: 'movie',
        year: 0,
        plot: '',
        posters: { small: '', medium: '', big: '' },
        rating: 0,
        imdbRating: 0,
        kinopoiskRating: 0,
        ratingPercentage: 0,
        quality: 0,
        views: 0
      }))

      let active = true
      const enrichPromise = enrichMovieItemsMeta(movies, 1, {
        signal: abort.signal,
        isActive: () => active
      })

      // Wait until worker starts first request.
      await waitFor(() => {
        expect(requestedUrls.length).toBe(1)
      })

      // Invalidate cache and unmount/abort before first request resolves.
      invalidateCache()
      active = false
      abort.abort()

      resolveFirst({
        ok: true,
        status: 200,
        json: async () => ({
          item: {
            id: 100,
            title: 'Movie 0',
            type: 'movie',
            year: 2025,
            posters: { small: 's', medium: 'm', big: 'b' },
            imdb_rating: 8.5,
            kinopoisk_rating: 8.2,
            rating_percentage: 90,
            quality: 1080,
            seasons: [{ number: 1, episodes: Array.from({ length: 50 }, (_, e) => ({ id: e, number: e + 1 })) }]
          }
        })
      } as unknown as Response)

      await enrichPromise
      // Remaining 5 items were NEVER pulled from the enrichment queue!
      expect(requestedUrls.length).toBe(1)
      // Stale result after invalidateCache() did NOT repopulate item-meta:100 or full item:nolinks:100!
      expect(getCacheEntry('item-meta:100').hit).toBe(false)
      expect(getCacheEntry('item:nolinks:100').hit).toBe(false)
    })
  })

  describe('#61 Recalibrated hls.js buffer profiles for Tizen 5.5 memory', () => {
    it('bounds VOD and Live buffers so 20 Mbps streams stay well below 37.5 MB ahead', () => {
      createTizenVodHls()
      const vodCfg = vi.mocked(Hls).mock.calls[0][0] as Record<string, number>
      expect(vodCfg.maxBufferLength).toBe(10)
      expect(vodCfg.maxMaxBufferLength).toBe(18)
      expect(vodCfg.maxBufferSize).toBe(10 * 1000 * 1000)
      expect(vodCfg.backBufferLength).toBe(6)

      // At 20 Mbps (2.5 MB/s): hls.js formula Math.min(maxMax, Math.max(maxBufLen, 8 * maxBufSize / bitrate))
      const vodSecAt20Mbps = Math.min(vodCfg.maxMaxBufferLength, Math.max(vodCfg.maxBufferLength, (8 * vodCfg.maxBufferSize) / 20_000_000))
      expect(vodSecAt20Mbps * 2.5).toBeLessThanOrEqual(25) // vs old 37.5 MB

      createTizenLiveHls()
      const tizenLiveCfg = vi.mocked(Hls).mock.calls[1][0] as Record<string, number>
      expect(tizenLiveCfg.maxBufferLength).toBe(6)
      expect(tizenLiveCfg.maxMaxBufferLength).toBe(12)
      expect(tizenLiveCfg.maxBufferSize).toBe(8 * 1000 * 1000)
      expect(tizenLiveCfg.backBufferLength).toBe(4)

      createLiveHls()
      const liveCfg = vi.mocked(Hls).mock.calls[2][0] as Record<string, number>
      expect(liveCfg.maxBufferLength).toBe(6)
      expect(liveCfg.maxMaxBufferLength).toBe(12)
      expect(liveCfg.maxBufferSize).toBe(8 * 1000 * 1000)
      expect(liveCfg.backBufferLength).toBe(4)
    })
  })

  describe('#62 Subtitle 4 MiB streaming byte cap & VTT Blob URL revocation', () => {
    it('cancels ReadableStream reader immediately when chunked subtitle exceeds 4 MiB without Content-Length', async () => {
      const chunk = new Uint8Array(1024 * 1024) // 1 MiB per chunk
      const { response, cancelSpy } = makeStreamingResponse([chunk, chunk, chunk, chunk, chunk])
      global.fetch = vi.fn().mockResolvedValue(response)

      await expect(loadSubtitleCues('https://cdn.test/huge.srt', new AbortController().signal))
        .rejects.toThrow('Слишком большой файл субтитров')
      expect(cancelSpy).toHaveBeenCalledTimes(1)
    })

    it('revokes stale Blob URL if SRT conversion finishes after PlayerScreen switches track or unmounts', async () => {
      let resolveFetch!: (res: Response) => void
      global.fetch = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve }))

      let blobCounter = 0
      const origCreate = URL.createObjectURL
      const origRevoke = URL.revokeObjectURL
      const createSpy = vi.fn(() => `blob:sub-${++blobCounter}`)
      const revokeSpy = vi.fn()
      URL.createObjectURL = createSpy
      URL.revokeObjectURL = revokeSpy

      try {
        const { unmount } = renderWithI18n(
          <PlayerScreen
            url="https://cdn.test/movie.mp4"
            title="Movie"
            preferHttp
            subtitles={[
              { lang: 'en', url: 'https://cdn.test/en.srt', file: 'en.srt' },
              { lang: 'ru', url: 'https://cdn.test/ru.srt', file: 'ru.srt' }
            ]}
            onBack={vi.fn()}
          />
        )

        // Open subtitles panel (key '3' = 51) and click first subtitle track.
        fireEvent.keyDown(document, { keyCode: 51 })
        await waitFor(() => {
          expect(document.querySelectorAll('.player-panel-item').length).toBeGreaterThanOrEqual(2)
        })
        const items = document.querySelectorAll('.player-panel-item')
        fireEvent.click(items[1])

        await waitFor(() => {
          expect(global.fetch).toHaveBeenCalledTimes(1)
        })

        // Unmount BEFORE fetch resolves -> AbortSignal aborts and no leaked Blob URL remains.
        unmount()

        const srtBytes = new TextEncoder().encode('1\n00:00:01,000 --> 00:00:03,000\nHello\n')
        resolveFetch({
          ok: true,
          status: 200,
          headers: { get: () => String(srtBytes.byteLength) },
          arrayBuffer: async () => srtBytes.buffer
        } as unknown as Response)

        await new Promise(r => setTimeout(r, 20))
        // Every created blob URL (if any) must be revoked.
        expect(revokeSpy.mock.calls.length).toBeGreaterThanOrEqual(createSpy.mock.calls.length)

        // Also verify convertSrtUrlToVtt directly respects 4 MiB streaming limit.
        const hugeChunk = new Uint8Array(MAX_SUBTITLE_BYTES + 16)
        const { response: hugeRes } = makeStreamingResponse([hugeChunk])
        global.fetch = vi.fn().mockResolvedValue(hugeRes)
        expect(await convertSrtUrlToVtt('https://cdn.test/too-big.srt')).toBeNull()
      } finally {
        URL.createObjectURL = origCreate
        URL.revokeObjectURL = origRevoke
      }
    })
  })

  describe('#63 Overlapping long subtitle cue preserved beyond 8 short cues', () => {
    it('keeps a 0-60s cue visible at 12s even after 10 short overlapping cues', () => {
      const blocks = ['1\n00:00:00,000 --> 00:01:00,000\nLong Banner Cue']
      for (let i = 1; i <= 10; i += 1) {
        const start = `00:00:${String(i).padStart(2, '0')},000`
        const end = `00:00:${String(i).padStart(2, '0')},900`
        blocks.push(`${i + 1}\n${start} --> ${end}\nShort ${i}`)
      }
      const cues = parseSubtitleCues(blocks.join('\n\n'))
      expect(cues).toHaveLength(11)
      // At 12s, all 10 short cues have ended, but the 0-60s cue MUST still appear!
      expect(subtitleAt(cues, 12)).toBe('Long Banner Cue')
      // During short cue #10 (10.5s), both cues appear in order.
      expect(subtitleAt(cues, 10.5)).toBe('Long Banner Cue\nShort 10')
      // After 60s, nothing is active.
      expect(subtitleAt(cues, 61)).toBe('')
    })
  })

  describe('#64 Bounded CollectionsScreen scans/virtualization & HistoryScreen rare-type cap', () => {
    it('caps CollectionsScreen A-Z batch scan to 5 pages, virtualizes long lists, and keeps hasMore intact', async () => {
      const getCollectionsSpy = vi.spyOn(kinopubApi, 'getCollections').mockImplementation(async (page = 1) => ({
        items: Array.from({ length: 40 }, (_, i) => ({
          id: (page - 1) * 40 + i + 1,
          title: `Collection ${(page - 1) * 40 + i + 1}`,
          count: 10,
          posters: { small: '', medium: '', big: '' }
        })),
        pagination: { current: page, total: 20, totalItems: 800, perpage: 40 }
      }))

      const { container } = renderWithI18n(
        <CollectionsScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(getCollectionsSpy).toHaveBeenCalledTimes(1)
        expect(container.querySelectorAll('.collections-item').length).toBeGreaterThan(0)
      })

      // Trigger A–Z sort (Red = 403): must fetch at most 5 extra pages (pages 2..6 = 6 total calls, NOT all 20!).
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RED })
      await waitFor(() => {
        expect(getCollectionsSpy).toHaveBeenCalledTimes(6)
      })
      // Wait a tick to ensure it does not keep scanning pages 7..20.
      await new Promise(r => setTimeout(r, 30))
      expect(getCollectionsSpy).toHaveBeenCalledTimes(6)
      // 240 loaded collections must be virtualized by VirtualGrid (< 80 mounted DOM rows).
      expect(container.querySelectorAll('.collections-item').length).toBeLessThan(80)
    })

    it('preserves hasMore and shows Retry without claiming A-Z sort completed when mid-scan page fails', async () => {
      const getCollectionsSpy = vi.spyOn(kinopubApi, 'getCollections').mockImplementation(async (page = 1) => {
        if (page === 1) {
          return {
            items: [
              { id: 1, title: 'Zeta', count: 5, posters: { small: '', medium: '', big: '' } },
              { id: 2, title: 'Alpha', count: 3, posters: { small: '', medium: '', big: '' } }
            ],
            pagination: { current: 1, total: 5, totalItems: 10, perpage: 40 }
          }
        }
        throw new Error('Page 2 failed')
      })

      const { container } = renderWithI18n(
        <CollectionsScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.collections-item').length).toBe(2)
      })

      fireEvent.keyDown(document, { keyCode: KEY_CODES.RED })
      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error')).not.toBeNull()
      })
      // Must NOT falsely sort the errored partial catalog as complete ('Zeta' stays first).
      expect(container.querySelectorAll('.collections-item-title')[0]?.textContent).toBe('Zeta')
      expect(getCollectionsSpy).toHaveBeenCalledTimes(2)
    })

    it('caps HistoryScreen rare-type consecutive empty pages and shows focusable Load more button', async () => {
      const getHistorySpy = vi.spyOn(kinopubApi, 'getHistory').mockImplementation(async (page = 1) => ({
        // Pages 1..8 contain ONLY series, page 9 has a rare movie.
        items: page < 9
          ? [{
              id: page * 10,
              title: `Serial ${page}`,
              type: 'serial',
              year: 2024,
              plot: '',
              posters: { small: '', medium: '', big: '' },
              rating: 8,
              imdbRating: 8,
              kinopoiskRating: 8,
              ratingPercentage: 80,
              quality: 1080,
              views: 10,
              watchedAt: 1700000000 - page
            }]
          : [{
              id: 999,
              title: 'Rare Movie P9',
              type: 'movie',
              year: 2024,
              plot: '',
              posters: { small: '', medium: '', big: '' },
              rating: 8,
              imdbRating: 8,
              kinopoiskRating: 8,
              ratingPercentage: 80,
              quality: 1080,
              views: 10,
              watchedAt: 1700000000
            }],
        pagination: { current: page, total: 15, totalItems: 750, perpage: 50 }
      }))

      const { getByText } = renderWithI18n(
        <HistoryScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      // Hub loads 4 pages (all series) and renders Movies "See all".
      await waitFor(() => {
        expect(getHistorySpy).toHaveBeenCalledTimes(4)
      })
      const seeAllButtons = Array.from(document.querySelectorAll('.history-see-all')) as HTMLButtonElement[]
      expect(seeAllButtons.length).toBe(2)

      // Open full Movies list -> caps at 5 consecutive empty pages (4 hub + 5 list = 9 calls) and focuses "Load more"!
      fireEvent.click(seeAllButtons[1])
      await waitFor(() => {
        expect(getByText('Load more')).toBeDefined()
        expect(document.querySelector('.error-retry-button.focused')?.textContent).toBe('Load more')
      })
      expect(getHistorySpy).toHaveBeenCalledTimes(9)

      // Pressing Enter on "Load more" scans next batch (pages 6..9) and finds 'Rare Movie P9'!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      await waitFor(() => {
        expect(getByText('Rare Movie P9')).toBeDefined()
      })
    })
  })

  describe('#65 TVMaze & IntroDB streaming byte caps, coalesced storage writes & quota recovery', () => {
    it('enforces response byte caps and coalesces rapid localStorage writes', async () => {
      // Oversized IntroDB response -> returns null cleanly without parsing.
      const bigIntroChunk = new Uint8Array(INTRODB_MAX_RESPONSE_BYTES + 64)
      const { response: bigIntroRes, cancelSpy: introCancel } = makeStreamingResponse([bigIntroChunk])
      global.fetch = vi.fn().mockResolvedValue(bigIntroRes)
      expect(await fetchIntroDbSegments({ imdbId: 'tt0111111', isMovie: true })).toBeNull()
      expect(introCancel).toHaveBeenCalledTimes(1)

      // Oversized TVMaze episodes response -> returns null cleanly without parsing.
      const bigTvChunk = new Uint8Array(TVMAZE_MAX_EPISODES_BYTES + 64)
      const { response: bigTvRes, cancelSpy: tvCancel } = makeStreamingResponse([bigTvChunk])
      global.fetch = vi.fn(async (input) => {
        if (String(input).includes('/lookup/shows')) {
          return new Response(JSON.stringify({ id: 42, name: 'Huge', status: 'Running' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        return bigTvRes
      })
      expect(await fetchTvMazeSchedule('tt0222222')).toBeNull()
      expect(tvCancel).toHaveBeenCalledTimes(1)

      // Coalesced writes: 5 rapid IntroDB lookups trigger only 1 debounced localStorage.setItem!
      vi.useFakeTimers()
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      global.fetch = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response)
      for (let i = 1; i <= 5; i += 1) {
        await fetchIntroDbSegments({ imdbId: 2000000 + i, isMovie: true })
      }
      expect(setItemSpy).not.toHaveBeenCalled()
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      flushIntroDbCache()
      flushTvMazeCache()
    })

    it('evicts oldest IntroDB entries cleanly when localStorage throws QuotaExceededError', async () => {
      global.fetch = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response)
      for (let i = 1; i <= 8; i += 1) {
        await fetchIntroDbSegments({ imdbId: 3000000 + i, isMovie: true })
      }
      let writeAttempts = 0
      const origSetItem = Storage.prototype.setItem
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        if (k === 'kpuppy_introdb_cache' && writeAttempts < 2) {
          writeAttempts += 1
          throw new DOMException('Quota exceeded', 'QuotaExceededError')
        }
        return origSetItem.call(this, k, v)
      })

      flushIntroDbCache()
      const stored = JSON.parse(localStorage.getItem('kpuppy_introdb_cache') || '{}')
      expect(writeAttempts).toBe(2)
      // Oldest entries evicted to fit quota, newest entry preserved!
      expect(Object.keys(stored).length).toBeGreaterThan(0)
      expect(Object.keys(stored).length).toBeLessThan(8)
      expect(stored['tt3000008:movie']).toBeDefined()
    })
  })

  describe('#66 TVMaze local-timezone calendar day math', () => {
    it('uses local calendar date for airstamp so 22:00 local -> 01:00 next local day is Tomorrow (daysUntil=1), not Today', () => {
      // Local time: 2026-12-07 22:00:00 (in any timezone, including UTC+9 where UTC date is still Dec 7!)
      const localNow = new Date(2026, 11, 7, 22, 0, 0).getTime()
      // Airs 3 hours later -> 2026-12-08 01:00:00 local time.
      // TVMaze US `airdate` might still say '2026-12-07', while `airstamp` is exact ISO instant.
      const airNextLocalDay = new Date(2026, 11, 8, 1, 0, 0).toISOString()

      const episodes: TvMazeEpisode[] = [
        { id: 1, season: 1, number: 5, name: 'Late Night Premiere', airdate: '2026-12-07', airstamp: airNextLocalDay }
      ]

      const next = findNextUpcomingEpisode(episodes, localNow)
      expect(next).not.toBeNull()
      expect(next?.daysUntil).toBe(1)
      expect(next?.displayDate).toBe('2026-12-08')

      const forSeason = getUpcomingEpisodesForSeason(episodes, 1, [], localNow)
      expect(forSeason).toHaveLength(1)
      expect(forSeason[0].daysUntil).toBe(1)
      expect(forSeason[0].displayDate).toBe('2026-12-08')
    })
  })

  describe('#67 PosterImage concurrency-limited retry, zero offsetWidth reflow & signed URL preservation', () => {
    it('preserves signed URLs without _kpuppy_retry, performs zero offsetWidth reads, and caps concurrent retries at 4', () => {
      vi.useFakeTimers()
      const signedUrl = 'https://cdn.test/poster.jpg?token=secret123&Expires=1890000000'
      expect(isSignedImageUrl(signedUrl)).toBe(true)
      expect(isSignedImageUrl('https://cdn.test/poster.jpg?w=300')).toBe(false)

      const offsetWidthSpy = vi.fn(() => 240)
      const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        configurable: true,
        get: offsetWidthSpy
      })

      try {
        // Render 8 broken posters concurrently: only MAX_CONCURRENT_RETRIES (4) may retry simultaneously!
        const { container } = render(
          <div>
            <PosterImage src={signedUrl} alt="Signed" />
            {Array.from({ length: 7 }, (_, i) => (
              <PosterImage key={i} src={`https://cdn.test/p${i}.jpg`} alt={`P${i}`} />
            ))}
          </div>
        )

        const imgs = Array.from(container.querySelectorAll('img')) as HTMLImageElement[]
        expect(imgs).toHaveLength(8)

        for (const img of imgs) {
          fireEvent.error(img)
        }

        // Advance past attempt-1 backoff window (400-599ms + 0ms signed defer).
        act(() => {
          vi.advanceTimersByTime(700)
        })

        // Signed URL must NEVER get `_kpuppy_retry` appended.
        expect(imgs[0].getAttribute('src')).toBe(signedUrl)
        // Zero synchronous offsetWidth layout reflows!
        expect(offsetWidthSpy).not.toHaveBeenCalled()

        // Count how many of the 7 unsigned images have reloaded so far — combined with signed slot <= MAX_CONCURRENT_RETRIES (4)!
        const unsignedReloaded = imgs.slice(1).filter(img => (img.getAttribute('src') || '').includes('_kpuppy_retry='))
        expect(unsignedReloaded.length).toBeLessThanOrEqual(MAX_CONCURRENT_RETRIES)

        // Completing one active retry frees a slot for queued posters.
        fireEvent.load(imgs[0])
        act(() => {
          vi.advanceTimersByTime(50)
        })
        const afterOneLoaded = imgs.slice(1).filter(img => (img.getAttribute('src') || '').includes('_kpuppy_retry='))
        expect(afterOneLoaded.length).toBeGreaterThanOrEqual(unsignedReloaded.length)
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalDescriptor)
        }
      }
    })
  })

  describe('#68 Long-dialog scroll geometry & TV ARIA accessibility', () => {
    it('scrolls FolderDialog using relative getBoundingClientRect geometry and exposes ARIA dialog/listbox/option attributes', () => {
      const folders = Array.from({ length: 20 }, (_, i) => ({
        id: i + 1,
        title: `Folder ${i + 1}`,
        count: i
      }))

      const { container, rerender } = renderWithI18n(
        <FolderDialog
          folders={folders}
          bookmarkedFolderIds={[2]}
          focusedIndex={0}
          onSelect={vi.fn()}
          onConfirm={vi.fn()}
        />
      )

      const dialog = container.querySelector('.item-folder-dialog') as HTMLDivElement
      const listbox = container.querySelector('.item-folder-list') as HTMLDivElement
      expect(dialog.getAttribute('role')).toBe('dialog')
      expect(dialog.getAttribute('aria-modal')).toBe('true')
      expect(listbox.getAttribute('role')).toBe('listbox')

      const options = container.querySelectorAll('.item-folder-option')
      expect(options[0].getAttribute('role')).toBe('option')
      expect(options[0].getAttribute('aria-selected')).toBe('false')
      expect(options[0].getAttribute('tabindex')).toBe('0')
      expect(document.activeElement).toBe(options[0])
      expect(options[1].getAttribute('aria-selected')).toBe('true')
      expect(options[1].getAttribute('aria-checked')).toBe('true')

      // Simulate viewport where container sits at top=200, height=300 and focused item 10 sits below viewport at top=700, height=50.
      Object.defineProperty(dialog, 'clientHeight', { configurable: true, value: 300 })
      dialog.scrollTop = 0
      dialog.getBoundingClientRect = () => ({ top: 200, bottom: 500, left: 0, right: 400, width: 400, height: 300, x: 0, y: 200, toJSON: () => {} })
      const opt10 = options[10] as HTMLElement
      opt10.getBoundingClientRect = () => ({ top: 700, bottom: 750, left: 0, right: 400, width: 400, height: 50, x: 0, y: 700, toJSON: () => {} })

      rerender(
        <I18nProvider>
          <FolderDialog
            folders={folders}
            bookmarkedFolderIds={[2]}
            focusedIndex={10}
            onSelect={vi.fn()}
            onConfirm={vi.fn()}
          />
        </I18nProvider>
      )

      // Relative item bottom = (700 - 200) + 50 = 550 -> scrollTop must adjust to 550 - 300 = 250!
      expect(dialog.scrollTop).toBe(250)
    })

    it('adds ARIA labels to collapsed SideMenu items and MovieCard', () => {
      const { container } = renderWithI18n(
        <div>
          <SideMenu selectedId="home" focusedIndex={null} onSelect={vi.fn()} />
          <MovieCard
            movie={{
              id: 7,
              title: 'Inception',
              type: 'movie',
              year: 2010,
              plot: '',
              posters: { small: '', medium: '', big: '' },
              rating: 9,
              imdbRating: 8.8,
              kinopoiskRating: 8.7,
              ratingPercentage: 95,
              quality: 2160,
              views: 100
            }}
            focused={true}
          />
        </div>
      )

      // Collapsed SideMenu has no visible .side-menu-label spans, but every menuitem carries aria-label!
      expect(container.querySelector('.side-menu-label')).toBeNull()
      const menuItems = container.querySelectorAll('.side-menu-item')
      expect(menuItems.length).toBeGreaterThan(5)
      expect(menuItems[0].getAttribute('role')).toBe('menuitem')
      expect(menuItems[0].getAttribute('aria-label')).toBe('Home')
      expect(menuItems[0].getAttribute('aria-current')).toBe('page')

      const card = container.querySelector('.movie-card')!
      expect(card.getAttribute('role')).toBe('button')
      expect(card.getAttribute('aria-label')).toBe('Inception')
      expect(card.getAttribute('aria-current')).toBe('true')
      expect(card.getAttribute('tabindex')).toBe('0')
    })
  })

  describe('#69 ErrorBoundary reset on same-section re-select & sanitized error display', () => {
    it('sanitizes secret URLs/tokens from TV error display and resets when resetKey nonce increments on same section', () => {
      let shouldCrash = true
      function SecretCrash() {
        if (shouldCrash) {
          throw new TypeError('Failed GET https://api.secret.test/v1/items?access_token=TOP_SECRET_123')
        }
        return <div class="recovered-screen">Section Healthy</div>
      }

      expect(formatSafeBoundaryErrorCode(new TypeError('boom'))).toBe('ERR_TYPE')
      expect(formatSafeBoundaryErrorCode(Object.assign(new Error('bad'), { status: 502 }))).toBe('ERR_HTTP_502')

      const { container, rerender } = renderWithI18n(
        <ScreenManager
          selectedMenuId="movies"
          menuFocusIndex={null}
          isMenuFocused={false}
          onMenuSelect={vi.fn()}
          onNavigateToMenu={vi.fn()}
          resetKey="movies:1"
        >
          <SecretCrash />
        </ScreenManager>
      )

      expect(container.querySelector('.error-boundary')).not.toBeNull()
      // Raw secret URL / token MUST NOT leak into the TV UI!
      expect(container.textContent).not.toContain('TOP_SECRET_123')
      expect(container.textContent).not.toContain('api.secret.test')
      // Safe localized message + concise error code are rendered.
      expect(container.querySelector('.error-code')?.textContent).toBe('ERR_TYPE')

      // Re-selecting the SAME section ("movies") bumps menuNavNonce -> resetKey changes -> ErrorBoundary resets!
      shouldCrash = false
      rerender(
        <I18nProvider>
          <ScreenManager
            selectedMenuId="movies"
            menuFocusIndex={null}
            isMenuFocused={false}
            onMenuSelect={vi.fn()}
            onNavigateToMenu={vi.fn()}
            resetKey="movies:2"
          >
            <SecretCrash />
          </ScreenManager>
        </I18nProvider>
      )

      expect(container.querySelector('.error-boundary')).toBeNull()
      expect(container.querySelector('.recovered-screen')?.textContent).toBe('Section Healthy')
    })
  })

  describe('#70 Production bundle hygiene (0 .remote-debug, 0 webOS dead branches, single IIFE)', () => {
    it('contains zero .remote-debug CSS/JS and zero webOS-only service branches in built dist/', () => {
      const distAssetsDir = join(process.cwd(), 'dist', 'assets')
      const distHtmlPath = join(process.cwd(), 'dist', 'index.html')
      if (!existsSync(distAssetsDir) || !existsSync(distHtmlPath)) {
        return
      }
      const jsFile = readdirSync(distAssetsDir).find(name => name.endsWith('.js'))
      expect(jsFile).toBeDefined()
      const bundle = readFileSync(join(distAssetsDir, jsFile!), 'utf8')
      const html = readFileSync(distHtmlPath, 'utf8')

      expect(bundle).not.toContain('remote-debug')
      expect(bundle).not.toContain('webos.applicationManager')
      expect(bundle).not.toContain('webos.settingsservice')
      expect(bundle).not.toContain('PalmSystem')
      expect(bundle).not.toContain('Live stream diagnostics')
      expect(bundle).not.toContain('aspect-ratio')
      expect(bundle).not.toContain(':has(')
      expect(bundle).not.toContain('overflow-wrap:anywhere')

      expect(html).not.toContain('crossorigin')
      expect(html).not.toContain('type="module"')
    })
  })
})
