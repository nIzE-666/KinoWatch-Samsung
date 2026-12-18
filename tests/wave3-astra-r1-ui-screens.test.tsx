import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { MovieRow } from '../src/components/MovieRow'
import { EpisodeRow } from '../src/components/EpisodeRow'
import { VirtualGrid } from '../src/components/VirtualGrid'
import { SeasonsScreen } from '../src/screens/SeasonsScreen'
import { CollectionsScreen } from '../src/screens/CollectionsScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import { LiveTVScreen } from '../src/screens/LiveTVScreen'
import { SettingsScreen } from '../src/screens/SettingsScreen'
import { ItemScreen } from '../src/screens/ItemScreen'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SamsungLivePlayerScreen, clearLiveEngineCache } from '../src/screens/SamsungLivePlayerScreen'
import { KEY_CODES } from '../src/hooks'
import * as kinopub from '../src/api/kinopub'
import * as tvmaze from '../src/api/tvmaze'
import * as mseHls from '../src/player/mseHls'
import type {
  BookmarkFolder,
  Collection,
  DeviceSettings,
  Episode,
  HistoryItem,
  ItemDetails,
  MovieItem,
  TVChannel
} from '../src/api/kinopub'

vi.mock('../src/api/kinopub', async () => {
  const actual = await vi.importActual<typeof import('../src/api/kinopub')>('../src/api/kinopub')
  return {
    ...actual,
    getItem: vi.fn(),
    getItems: vi.fn(),
    getCollections: vi.fn(),
    getCollectionItems: vi.fn(),
    getHistory: vi.fn(),
    getTVChannels: vi.fn(),
    getDeviceInfo: vi.fn(),
    updateDeviceSettings: vi.fn(),
    getBookmarkFolders: vi.fn(),
    getItemFolders: vi.fn(),
    addToFolder: vi.fn(),
    removeFromFolder: vi.fn(),
    getWatchingSerials: vi.fn(),
    getMediaLinks: vi.fn(),
    getSimilarItems: vi.fn(),
    getItemComments: vi.fn(),
    getTrailer: vi.fn()
  }
})

vi.mock('../src/api/tvmaze', async () => {
  const actual = await vi.importActual<typeof import('../src/api/tvmaze')>('../src/api/tvmaze')
  return {
    ...actual,
    fetchTvMazeSchedule: vi.fn().mockResolvedValue(null),
    getUpcomingEpisodesForSeason: vi.fn(() => []),
    findNextUpcomingEpisode: vi.fn(() => null),
    getMsUntilNextLocalMidnight: vi.fn(() => 60_000)
  }
})

vi.mock('../src/api/introdb', () => ({
  fetchIntroDbSegments: vi.fn().mockResolvedValue(null),
  findActiveSkipSegment: vi.fn(() => null)
}))

vi.mock('../src/tizen/avplay', async () => {
  const actual = await vi.importActual<typeof import('../src/tizen/avplay')>('../src/tizen/avplay')
  class MockSamsungAVPlayer {
    load = vi.fn().mockResolvedValue(undefined)
    play = vi.fn()
    pause = vi.fn()
    togglePlay = vi.fn(() => false)
    seek = vi.fn().mockResolvedValue(undefined)
    close = vi.fn()
    suspend = vi.fn()
    restore = vi.fn().mockResolvedValue(true)
    tracks = vi.fn(() => [])
    selectTrack = vi.fn()
    selectSubtitle = vi.fn()
    setDisplayMode = vi.fn()
    currentTime = vi.fn(() => 0)
    duration = vi.fn(() => 3600)
    isPlaying = vi.fn(() => true)
  }
  return {
    ...actual,
    SamsungAVPlayer: MockSamsungAVPlayer
  }
})

vi.mock('../src/tizen/vodMse', () => ({
  SamsungVodMsePlayer: class MockSamsungVodMsePlayer {
    load = vi.fn().mockResolvedValue(undefined)
    play = vi.fn()
    pause = vi.fn()
    togglePlay = vi.fn(() => false)
    seek = vi.fn().mockResolvedValue(undefined)
    close = vi.fn()
    suspend = vi.fn()
    restore = vi.fn().mockResolvedValue(true)
    tracks = vi.fn(() => [])
    selectTrack = vi.fn()
    selectSubtitle = vi.fn()
    setDisplayMode = vi.fn()
    currentTime = vi.fn(() => 0)
    duration = vi.fn(() => 3600)
    isPlaying = vi.fn(() => true)
  }
}))

vi.mock('../src/tizen/cdnProbe', () => ({
  probeStreamCdn: vi.fn().mockResolvedValue({ ok: true })
}))

function renderWithI18n(ui: h.JSX.Element) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

function makeMovie(id: number, title = `Movie ${id}`): MovieItem {
  return {
    id,
    title,
    type: 'movie',
    year: 2024,
    plot: '',
    posters: { small: '', medium: '', big: '' },
    rating: 8.0,
    imdbRating: 8.0,
    kinopoiskRating: 8.0,
    ratingPercentage: 90,
    quality: 1080
  }
}

function makeEpisode(n: number): Episode {
  return {
    id: 1000 + n,
    number: n,
    title: `Episode ${n}`,
    thumbnail: `https://img.test/ep-${n}.jpg`,
    duration: 2400,
    watched: 0,
    files: []
  }
}

function makeChannel(id: number): TVChannel {
  return {
    id,
    title: `Channel ${id}`,
    name: `ch-${id}`,
    logo: `https://img.test/ch-${id}.png`,
    stream: `https://stream.test/ch-${id}.m3u8`,
    current: `Show ${id}`
  }
}

function makeCollection(id: number, title: string): Collection {
  return {
    id,
    title,
    watchers: 10,
    views: 100,
    created: 1700000000,
    updated: 1700000000,
    posters: { small: '', medium: '', big: '' }
  }
}

function makeHistoryItem(id: number, type: 'movie' | 'serial', title: string): HistoryItem {
  return {
    ...makeMovie(id, title),
    type,
    watchedAt: 1700000000 - id
  }
}

function fireKey(keyCode: number) {
  act(() => {
    fireEvent.keyDown(document, { keyCode })
  })
}

describe('Wave 3 Astra Round 1 Regressions — UI Virtualization, Scans, Dates, Modals & Engines (#53-#68)', () => {
  beforeEach(() => {
    localStorage.clear()
    clearLiveEngineCache()
    vi.clearAllMocks()
    vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValue(null)
    vi.mocked(tvmaze.getUpcomingEpisodesForSeason).mockReturnValue([])
    vi.mocked(tvmaze.findNextUpcomingEpisode).mockReturnValue(null)
    vi.mocked(kinopub.getSimilarItems).mockResolvedValue([])
    vi.mocked(kinopub.getWatchingSerials).mockResolvedValue([])
    vi.mocked(kinopub.getTrailer).mockResolvedValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('Astra #1 (#54): MovieRow & EpisodeRow preserve visible viewport window on manual/wheel scroll', () => {
    it('renders visible cards around scrollLeft=5200 when scrollToFocused=false & focusedIndex=0, handles click, and restores on scroll back', async () => {
      const movies = Array.from({ length: 40 }, (_, i) => makeMovie(i + 1))
      const onActivate = vi.fn()
      const rafCallbacks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })

      const { container } = renderWithI18n(
        <MovieRow
          title="Popular"
          movies={movies}
          focusedIndex={0}
          scrollToFocused={false}
          onActivate={onActivate}
        />
      )

      const grid = container.querySelector('.movie-grid') as HTMLDivElement
      Object.defineProperty(grid, 'clientWidth', { configurable: true, value: 1740 })

      // Manual/wheel scroll to far right (card ~20 at 20*262 = 5240px) while focusedIndex remains 0.
      grid.scrollLeft = 5200
      act(() => {
        fireEvent.scroll(grid)
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(performance.now())
      })

      // Card 20 MUST be mounted in the visible viewport (NOT empty shelf [0..11]!).
      const card20 = container.querySelector('.movie-card[data-card-index="20"]') as HTMLElement | null
      expect(card20).not.toBeNull()
      // Still keeps focused card 0 as a compact disjoint band; total mounted cards stays bounded.
      expect(container.querySelector('.movie-card[data-card-index="0"]')).not.toBeNull()
      expect(container.querySelectorAll('.movie-card').length).toBeLessThanOrEqual(14)

      // Clicking visible card 20 passes exact absolute index 20.
      fireEvent.click(card20!)
      expect(onActivate).toHaveBeenCalledWith(20)

      // Scrolling back to 0 restores cards 0..10.
      grid.scrollLeft = 0
      act(() => {
        fireEvent.scroll(grid)
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(performance.now())
      })
      expect(container.querySelector('.movie-card[data-card-index="0"]')).not.toBeNull()
      expect(container.querySelector('.movie-card[data-card-index="5"]')).not.toBeNull()
      expect(container.querySelector('.movie-card[data-card-index="20"]')).toBeNull()
    })

    it('renders visible EpisodeRow cards around scrollLeft=6200 when scrollToFocused=false & focusedIndex=0 and handles click', () => {
      const episodes = Array.from({ length: 40 }, (_, i) => makeEpisode(i + 1))
      const onActivate = vi.fn()
      const rafCallbacks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })

      const { container } = renderWithI18n(
        <EpisodeRow
          seasonNumber={1}
          episodes={episodes}
          focusedIndex={0}
          scrollToFocused={false}
          onActivate={onActivate}
        />
      )

      const grid = container.querySelector('.episode-grid') as HTMLDivElement
      Object.defineProperty(grid, 'clientWidth', { configurable: true, value: 1740 })

      // Card 20 at 20*312 = 6240px.
      grid.scrollLeft = 6200
      act(() => {
        fireEvent.scroll(grid)
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(performance.now())
      })

      const ep20 = container.querySelector('.episode-card[data-card-index="20"]') as HTMLElement | null
      expect(ep20).not.toBeNull()
      expect(container.querySelectorAll('.episode-card').length).toBeLessThanOrEqual(14)

      fireEvent.click(ep20!)
      expect(onActivate).toHaveBeenCalledWith(20)
    })
  })

  describe('Astra #2 (#54): SeasonsScreen placeholders use flex: 0 0 auto and never collapse to 0px height', () => {
    it('prevents flex shrinking of distant placeholders across 60 seasons via CSS and inline styles', async () => {
      const css = fs.readFileSync(path.resolve(__dirname, '../src/styles/seasons.css'), 'utf8')
      expect(css).toMatch(/\.seasons-container\s*>\s*\[data-season-row\][\s\S]*?flex:\s*0\s+0\s+auto/)

      const series: ItemDetails = {
        ...makeMovie(555, '60-Season Show'),
        type: 'serial',
        seasons: Array.from({ length: 60 }, (_, sIdx) => ({
          number: sIdx + 1,
          title: `Season ${sIdx + 1}`,
          episodes: [makeEpisode(1), makeEpisode(2)]
        }))
      }
      vi.mocked(kinopub.getItem).mockResolvedValue(series)

      const { container } = renderWithI18n(
        <SeasonsScreen
          itemId={555}
          onSelectEpisode={vi.fn()}
          onBack={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('[data-season-row]').length).toBe(60)
      })

      const placeholders = Array.from(container.querySelectorAll('.episode-row-placeholder')) as HTMLElement[]
      expect(placeholders.length).toBeGreaterThan(40)
      for (const ph of placeholders) {
        expect(ph.style.flex).toBe('0 0 auto')
        expect(parseInt(ph.style.height, 10)).toBeGreaterThanOrEqual(300)
      }
    })
  })

  describe('Astra #3 (#64): CollectionsScreen defers sort until complete=true, pins status bar, and preserves page 2 on Back', () => {
    it('keeps original order on incomplete batch 1, renders pinned scan bar inside .collections-chrome, and sorts A-Z once complete', async () => {
      vi.mocked(kinopub.getCollections).mockImplementation(async (page) => {
        if (page === 1) return { items: [makeCollection(1, 'Zeta')], pagination: { current: 1, total: 7, perpage: 48, totalItems: 7 } }
        if (page === 7) return { items: [makeCollection(7, 'AAAA')], pagination: { current: 7, total: 7, perpage: 48, totalItems: 7 } }
        return { items: [makeCollection(page, `Bravo ${page}`)], pagination: { current: page, total: 7, perpage: 48, totalItems: 7 } }
      })

      const { container } = renderWithI18n(
        <CollectionsScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('Zeta')
      })

      // Trigger A–Z (Red key) -> batch 1 fetches pages 2..6 (5 pages), leaving page 7 unfetched (complete=false).
      fireKey(KEY_CODES.RED)

      await waitFor(() => {
        expect(vi.mocked(kinopub.getCollections)).toHaveBeenCalledTimes(6)
        expect(container.querySelector('.collections-chrome .collections-scan-bar .collections-scan-btn-continue')).not.toBeNull()
      })

      // Original order MUST remain untouched while complete === false: Zeta MUST still be first, NOT Bravo!
      const titlesAfterBatch1 = Array.from(container.querySelectorAll('.collections-item-title')).map(n => n.textContent)
      expect(titlesAfterBatch1[0]).toBe('Zeta')

      // Pinned scan bar MUST live inside .collections-chrome (always visible in 1080p!) with Continue & Cancel.
      const scanBar = container.querySelector('.collections-chrome .collections-scan-bar') as HTMLElement
      const continueBtn = scanBar.querySelector('.collections-scan-btn-continue') as HTMLButtonElement
      expect(continueBtn).not.toBeNull()

      // Continue completes page 7 -> NOW A–Z sort runs ONCE and AAAA moves to index 0!
      fireEvent.click(continueBtn)
      await waitFor(() => {
        expect(vi.mocked(kinopub.getCollections)).toHaveBeenCalledTimes(7)
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('AAAA')
      })
      expect(container.querySelector('.collections-scan-bar')).toBeNull()
    })

    it('preserves confirmed page 2 on Back cancellation during in-flight page 3 and resumes at page 3', async () => {
      let resolvePage3!: (val: { items: Collection[]; pagination: { current: number; total: number; perpage: number; totalItems: number } }) => void
      const requestedPages: number[] = []
      const onNavigateToMenu = vi.fn()

      vi.mocked(kinopub.getCollections).mockImplementation((page) => {
        requestedPages.push(page)
        if (page === 1) {
          return Promise.resolve({ items: [makeCollection(1, 'Zeta')], pagination: { current: 1, total: 4, perpage: 48, totalItems: 4 } })
        }
        if (page === 2) {
          return Promise.resolve({ items: [makeCollection(2, 'Beta')], pagination: { current: 2, total: 4, perpage: 48, totalItems: 4 } })
        }
        if (page === 3 && requestedPages.filter(p => p === 3).length === 1) {
          return new Promise((resolve) => { resolvePage3 = resolve })
        }
        return Promise.resolve({ items: [makeCollection(page, page === 3 ? 'Gamma' : 'Alpha')], pagination: { current: page, total: 4, perpage: 48, totalItems: 4 } })
      })

      const { container } = renderWithI18n(
        <CollectionsScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={onNavigateToMenu}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('Zeta')
      })

      // Start A–Z scan: page 2 resolves and commits, page 3 stays in-flight.
      fireKey(KEY_CODES.RED)
      await waitFor(() => {
        expect(requestedPages).toEqual([1, 2, 3])
      })

      // Press Back during page 3 -> cancels scan without leaving screen, keeps confirmed page 2!
      fireKey(KEY_CODES.TIZEN_BACK)
      expect(onNavigateToMenu).not.toHaveBeenCalled()
      expect(Array.from(container.querySelectorAll('.collections-item-title')).map(n => n.textContent)).toEqual(['Zeta', 'Beta'])

      // Late cancelled page 3 resolves -> ignored.
      act(() => {
        resolvePage3({ items: [makeCollection(3, 'Late Stale')], pagination: { current: 3, total: 4, perpage: 48, totalItems: 4 } })
      })
      await new Promise(r => setTimeout(r, 10))
      expect(Array.from(container.querySelectorAll('.collections-item-title')).map(n => n.textContent)).toEqual(['Zeta', 'Beta'])

      // Resume A–Z -> MUST start at page 3 (NEVER re-fetch page 2!) and finish page 4 -> sorted with Alpha first!
      fireKey(KEY_CODES.RED)
      await waitFor(() => {
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('Alpha')
      })
      expect(requestedPages).toEqual([1, 2, 3, 3, 4])
      expect(requestedPages.filter(p => p === 2)).toHaveLength(1)
    })
  })

  describe('Astra #4 (#64): HistoryScreen caps pages per user action (110 pages, rare matches) & preserves state on error/Back', () => {
    it('stops after 5 pages on initial open and 5 pages on Load more even with rare matches every 5th page', async () => {
      const requestedPages: number[] = []
      vi.mocked(kinopub.getHistory).mockImplementation(async (page) => {
        requestedPages.push(page)
        const items: HistoryItem[] = [makeHistoryItem(1000 + page, 'serial', `Series P${page}`)]
        if (page === 1 || page % 5 === 0) {
          items.push(makeHistoryItem(5000 + page, 'movie', `Rare Movie P${page}`))
        }
        return { items, pagination: { current: page, total: 110, perpage: 50, totalItems: 5500 } }
      })

      const { container } = renderWithI18n(
        <HistoryScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      // Hub loads page 1 -> click "All" for Movies to open full Movies list.
      await waitFor(() => {
        expect(container.querySelectorAll('.history-see-all').length).toBeGreaterThan(0)
      })
      const allButtons = Array.from(container.querySelectorAll('.history-see-all')) as HTMLButtonElement[]
      const moviesAllBtn = allButtons[allButtons.length - 1]
      requestedPages.length = 0

      fireEvent.click(moviesAllBtn)

      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error .error-retry-button')).not.toBeNull()
      })

      // Hard budget: at most 5 pages fetched on initial open (NEVER 110!).
      expect(requestedPages).toEqual([1, 2, 3, 4, 5])
      expect(container.textContent).toContain('Rare Movie P1')
      expect(container.textContent).toContain('Rare Movie P5')

      // Trigger Load more -> fetches at most 5 more pages (6..10).
      const loadMoreBtn = container.querySelector('.category-load-more-error .error-retry-button') as HTMLButtonElement
      fireEvent.click(loadMoreBtn)

      await waitFor(() => {
        expect(requestedPages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      })
      expect(container.textContent).toContain('Rare Movie P10')
    })

    it('preserves confirmed pages and cursor atomically when page 3 errors during openFullList', async () => {
      let failPage3 = false
      const requestedPages: number[] = []
      vi.mocked(kinopub.getHistory).mockImplementation(async (page) => {
        requestedPages.push(page)
        if (page === 3 && failPage3) {
          throw new Error('Transient page 3 error')
        }
        return {
          items: [
            makeHistoryItem(2000 + page, 'serial', `Series ${page}`),
            makeHistoryItem(6000 + page, 'movie', `Confirmed Movie P${page}`)
          ],
          pagination: { current: page, total: 10, perpage: 50, totalItems: 20 }
        }
      })

      const { container } = renderWithI18n(
        <HistoryScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.history-see-all').length).toBeGreaterThan(0)
      })
      const allButtons = Array.from(container.querySelectorAll('.history-see-all')) as HTMLButtonElement[]
      requestedPages.length = 0
      failPage3 = true
      fireEvent.click(allButtons[allButtons.length - 1])

      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error')).not.toBeNull()
      })

      // Confirmed pages 1 & 2 MUST still be rendered (not wiped in catch!).
      expect(container.textContent).toContain('Confirmed Movie P1')
      expect(container.textContent).toContain('Confirmed Movie P2')

      // Retry resumes from page 3 (never re-fetching pages 1 & 2!).
      failPage3 = false
      requestedPages.length = 0
      const retryBtn = container.querySelector('.category-load-more-error .error-retry-button') as HTMLButtonElement
      fireEvent.click(retryBtn)

      await waitFor(() => {
        expect(container.textContent).toContain('Confirmed Movie P3')
      })
      expect(requestedPages[0]).toBe(3)
    })

    it('preserves confirmed page 6 when Back cancels loadMoreList during in-flight page 7', async () => {
      let resolvePage7!: (val: { items: HistoryItem[]; pagination: { current: number; total: number; perpage: number; totalItems: number } }) => void
      const requestedPages: number[] = []
      vi.mocked(kinopub.getHistory).mockImplementation((page) => {
        requestedPages.push(page)
        if (page === 7) {
          return new Promise((resolve) => { resolvePage7 = resolve })
        }
        const items: HistoryItem[] = [makeHistoryItem(3000 + page, 'serial', `Series ${page}`)]
        if (page === 1 || page === 6) {
          items.push(makeHistoryItem(7000 + page, 'movie', `Confirmed Movie P${page}`))
        }
        return Promise.resolve({
          items,
          pagination: { current: page, total: 20, perpage: 50, totalItems: 100 }
        })
      })

      const { container } = renderWithI18n(
        <HistoryScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.history-see-all').length).toBeGreaterThan(0)
      })
      const allButtons = Array.from(container.querySelectorAll('.history-see-all')) as HTMLButtonElement[]
      requestedPages.length = 0
      fireEvent.click(allButtons[allButtons.length - 1])

      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error .error-retry-button')).not.toBeNull()
      })
      expect(requestedPages).toEqual([1, 2, 3, 4, 5])

      // Click Load more -> page 6 resolves & commits, page 7 stays in-flight.
      const loadMoreBtn = container.querySelector('.category-load-more-error .error-retry-button') as HTMLButtonElement
      fireEvent.click(loadMoreBtn)
      await waitFor(() => {
        expect(requestedPages).toContain(7)
      })

      // Press Back during page 7 -> cancels remaining pages, stays in Movies list, keeps confirmed page 6!
      fireKey(KEY_CODES.TIZEN_BACK)
      expect(container.textContent).toContain('Confirmed Movie P6')
      expect(container.querySelector('.history-see-all')).toBeNull()

      // Late cancelled page 7 resolves -> ignored.
      act(() => {
        resolvePage7({
          items: [makeHistoryItem(7999, 'movie', 'Late Stale Movie P7')],
          pagination: { current: 7, total: 20, perpage: 50, totalItems: 100 }
        })
      })
      await new Promise(r => setTimeout(r, 10))
      expect(container.textContent).toContain('Confirmed Movie P6')
      expect(container.textContent).not.toContain('Late Stale Movie P7')
    })
  })

  describe('Astra #7 (#55-#57): LiveTVScreen & VirtualGrid keep visible DOM nodes across startRow shifts and persist failed logos', () => {
    it('keeps channel 32 DOM node intact when scrolling shifts startRow and persists failed logo across scroll-out/scroll-in', async () => {
      const channels = Array.from({ length: 160 }, (_, i) => makeChannel(i + 1))
      vi.mocked(kinopub.getTVChannels).mockResolvedValue(channels)

      const { container } = renderWithI18n(
        <LiveTVScreen
          onPlayChannel={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.livetv-card').length).toBeGreaterThan(0)
      })
      // Let LiveTVScreen's scroll-listener effect finish attaching before intercepting rAF.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      const scroller = container.querySelector('.livetv-screen') as HTMLDivElement
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 960 })

      // Scroll to row 8 (channel 32 = row 8, 8*248 = 1984px).
      scroller.scrollTop = 1800
      fireEvent.scroll(scroller)

      let card32Before: HTMLElement | null = null
      await waitFor(() => {
        card32Before = container.querySelector('.livetv-card[data-channel-index="32"]') as HTMLElement | null
        expect(card32Before).not.toBeNull()
      })

      // Scroll slightly further so startRow shifts by +2 rows while card 32 stays visible.
      scroller.scrollTop = 2300
      fireEvent.scroll(scroller)

      await waitFor(() => {
        const bandStarts = Array.from(container.querySelectorAll('[data-livetv-band]')).map(el => Number(el.getAttribute('data-livetv-band')))
        expect(bandStarts).toContain(7)
      })

      const card32After = container.querySelector('.livetv-card[data-channel-index="32"]') as HTMLElement | null
      expect(card32After).toBe(card32Before)

      // Fail channel 32's logo -> placeholder shown.
      const img32 = card32After!.querySelector('img.livetv-logo') as HTMLImageElement
      expect(img32).not.toBeNull()
      fireEvent.error(img32)
      await waitFor(() => {
        expect(card32After!.querySelector('.livetv-logo-placeholder')).not.toBeNull()
      })

      // Scroll far away so row 8 unmounts completely, then scroll back to row 8.
      scroller.scrollTop = 8000
      fireEvent.scroll(scroller)
      await waitFor(() => {
        expect(container.querySelector('.livetv-card[data-channel-index="32"]')).toBeNull()
      })

      scroller.scrollTop = 1800
      fireEvent.scroll(scroller)
      await waitFor(() => {
        expect(container.querySelector('.livetv-card[data-channel-index="32"]')).not.toBeNull()
      })
      const card32Remounted = container.querySelector('.livetv-card[data-channel-index="32"]') as HTMLElement | null
      expect(card32Remounted).not.toBeNull()
      // Persisted failed logo -> still placeholder, ZERO new <img> for the broken URL!
      expect(card32Remounted!.querySelector('.livetv-logo-placeholder')).not.toBeNull()
      expect(card32Remounted!.querySelector('img.livetv-logo')).toBeNull()
    })

    it('keeps VirtualGrid cell 45 DOM node intact when scrolling shifts startRow', () => {
      const items = Array.from({ length: 1200 }, (_, i) => i)
      const scrollRef = { current: null as HTMLDivElement | null }
      const rafCallbacks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })

      const { container } = render(
        <div
          ref={(el) => {
            scrollRef.current = el
            if (el) {
              Object.defineProperty(el, 'clientHeight', { configurable: true, value: 900 })
            }
          }}
          style={{ height: '900px', overflow: 'auto' }}
        >
          <VirtualGrid
            items={items}
            itemsPerRow={6}
            focusedIndex={0}
            scrollContainerRef={scrollRef}
            estimatedRowHeight={300}
            renderBuffer={18}
            getItemKey={(n) => n}
            renderItem={(n) => <div data-cell={n}>Cell {n}</div>}
          />
        </div>
      )

      const scroller = scrollRef.current!
      // Row 7 contains cell 45 (45 / 6 = 7.5 -> row 7, y = 2100).
      scroller.scrollTop = 2100
      act(() => {
        fireEvent.scroll(scroller)
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(performance.now())
      })

      const cell45Before = container.querySelector('[data-cell="45"]')
      expect(cell45Before).not.toBeNull()

      // Shift startRow by scrolling +600px (2 rows) while cell 45 stays inside the visible window.
      scroller.scrollTop = 2700
      act(() => {
        fireEvent.scroll(scroller)
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(performance.now())
      })

      const cell45After = container.querySelector('[data-cell="45"]')
      expect(cell45After).toBe(cell45Before)
    })
  })

  describe('Astra #12 (#66): SeasonsScreen D-pad OK uses ep.displayDate (same as row and click)', () => {
    it('shows Dec 19 (displayDate, not UTC airdate Dec 18) on row, mouse click, and D-pad OK', async () => {
      const series: ItemDetails = {
        ...makeMovie(888, 'Timezone Show'),
        type: 'serial',
        imdb: 1234567,
        seasons: [
          { number: 1, title: 'Season 1', episodes: [makeEpisode(1)] }
        ]
      }
      vi.mocked(kinopub.getItem).mockResolvedValue(series)
      const upcomingEp = {
        id: 9902,
        season: 1,
        number: 2,
        name: 'Midnight Ep',
        airdate: '2026-12-18',
        airstamp: '2026-12-18T16:00:00Z'
      }
      vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValue({
        showId: 99,
        showName: 'Timezone Show',
        status: 'Running',
        episodes: [upcomingEp]
      })
      vi.mocked(tvmaze.getUpcomingEpisodesForSeason).mockReturnValue([
        {
          ...upcomingEp,
          daysUntil: 1,
          displayDate: '2026-12-19'
        }
      ])

      const { container } = renderWithI18n(
        <SeasonsScreen
          itemId={888}
          onSelectEpisode={vi.fn()}
          onBack={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelector('.seasons-upcoming-row')).not.toBeNull()
      })

      const upcomingCard = container.querySelector('.seasons-upcoming-row') as HTMLElement
      // Row badge shows Dec 19 (NOT Dec 18).
      expect(upcomingCard.textContent).toContain('Dec 19')
      expect(upcomingCard.textContent).not.toContain('Dec 18')

      // D-pad Right from episode 1 (index 0) enters upcoming row -> Enter (OK) MUST show Dec 19 (NOT Dec 18)!
      fireKey(KEY_CODES.RIGHT)
      await waitFor(() => {
        expect(upcomingCard.className).toContain('focused')
      })
      fireKey(KEY_CODES.ENTER)
      await waitFor(() => {
        const notice = container.querySelector('.seasons-notice')
        expect(notice?.textContent).toContain('Dec 19')
        expect(notice?.textContent).not.toContain('Dec 18')
      })

      // Mouse click also shows identical Dec 19 text.
      fireEvent.click(upcomingCard)
      expect(container.querySelector('.seasons-notice')?.textContent).toContain('Dec 19')
      expect(container.querySelector('.seasons-notice')?.textContent).not.toContain('Dec 18')
    })
  })

  describe('Astra #13 (#68): Modal focus trapping, background tabindex disable, dialog name & confirmed aria-selected', () => {
    it('SettingsScreen traps DOM focus inside Server & Language dialogs, disables background tabindex, names dialog, and separates confirmed aria-selected from cursor focus', async () => {
      const servers = Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        label: `Server ${i + 1}`,
        selected: i === 0 ? 1 : 0
      }))
      const deviceSettings: DeviceSettings = {
        support4k: 1,
        supportHevc: 1,
        supportHdr: 1,
        supportSsl: 1,
        mixedPlaylist: 0,
        serverLocation: servers,
        streamingType: [{ id: 1, label: 'HLS', selected: 1 }]
      }
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValue({
        id: 1,
        title: 'Samsung TV',
        hardware: 'Tizen',
        software: '5.5',
        created: 0,
        updated: 0,
        settings: deviceSettings
      })
      vi.mocked(kinopub.updateDeviceSettings).mockResolvedValue(undefined)

      const { container } = renderWithI18n(
        <SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.settings-item').length).toBeGreaterThan(5)
      })
      // Allow useKeyboardNavigation effect to switch from loadingHandlers to full handlers.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Navigate down to Server item (aria-haspopup="listbox") and focus it as opener.
      for (let i = 0; i < 5; i += 1) fireKey(KEY_CODES.DOWN)
      const serverOpener = container.querySelector('.settings-item.focused') as HTMLElement
      expect(serverOpener.getAttribute('aria-haspopup')).toBe('listbox')
      serverOpener.focus()
      expect(document.activeElement).toBe(serverOpener)

      // Open Server select dialog via Enter.
      fireKey(KEY_CODES.ENTER)
      await waitFor(() => {
        expect(container.querySelector('.settings-select-dropdown')).not.toBeNull()
      })

      // Dialog has accessible name, background sections are aria-hidden, and ONLY ONE tabindex="0" exists!
      const dialog = container.querySelector('.settings-select-dropdown') as HTMLElement
      expect(dialog.getAttribute('role')).toBe('dialog')
      expect(dialog.getAttribute('aria-label')).toBeTruthy()
      expect(container.querySelector('.settings-sections')?.getAttribute('aria-hidden')).toBe('true')
      expect(container.querySelectorAll('[tabindex="0"]').length).toBe(1)

      // Move down 75 steps to Server 76 -> document.activeElement MUST be Server 76 inside the modal!
      for (let i = 0; i < 75; i += 1) fireKey(KEY_CODES.DOWN)
      expect(dialog.contains(document.activeElement)).toBe(true)
      expect(document.activeElement?.textContent).toContain('Server 76')
      // Confirmed Server 1 still has aria-selected="true"; focused Server 76 has aria-selected="false"!
      const serverOptions = dialog.querySelectorAll('.settings-select-item')
      expect(serverOptions[0].getAttribute('aria-selected')).toBe('true')
      expect(serverOptions[75].getAttribute('aria-selected')).toBe('false')
      expect(serverOptions[75].getAttribute('tabindex')).toBe('0')

      // Close via Back -> opener focus restores on rAF, and a single Enter opens ONE dialog.
      fireKey(KEY_CODES.TIZEN_BACK)
      await waitFor(() => {
        expect(container.querySelector('.settings-select-dropdown')).toBeNull()
        expect(document.activeElement).toBe(serverOpener)
      })

      // Now open Language select (last item in column 1): click it directly.
      const allItems = Array.from(container.querySelectorAll('.settings-item')) as HTMLElement[]
      const langItem = allItems[allItems.length - 1]
      fireEvent.click(langItem)
      await waitFor(() => {
        expect(container.querySelector('.settings-select-dropdown')).not.toBeNull()
      })

      // Initial English confirmed -> move Down once to Русский.
      fireKey(KEY_CODES.DOWN)
      const langDialog = container.querySelector('.settings-select-dropdown') as HTMLElement
      const langOptions = langDialog.querySelectorAll('.settings-select-item')
      expect(document.activeElement).toBe(langOptions[1])
      expect(langOptions[0].getAttribute('aria-selected')).toBe('true')
      expect(langOptions[1].getAttribute('aria-selected')).toBe('false')
    })

    it('ItemScreen + FolderDialog disables background buttons, moves DOM focus to active folder, and keeps aria-selected on bookmarked folders only', async () => {
      const movieItem: ItemDetails = {
        ...makeMovie(777, 'Bookmarked Movie'),
        videos: [{
          id: 1,
          number: 1,
          title: 'Main',
          duration: 3600,
          watched: 0,
          files: [{ quality: '1080p', qualityId: 3, url: { hls: 'https://cdn.test/m.m3u8' } }],
          audios: [],
          subtitles: []
        }]
      }
      const folders: BookmarkFolder[] = Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        title: `Folder ${i + 1}`,
        count: i
      }))
      vi.mocked(kinopub.getItem).mockResolvedValue(movieItem)
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue(folders)
      vi.mocked(kinopub.getItemFolders).mockResolvedValue([folders[1]])

      const { container } = renderWithI18n(
        <ItemScreen
          itemId={777}
          onPlay={vi.fn()}
          onSelectSeries={vi.fn()}
          onSelectItem={vi.fn()}
          onBack={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelector('[data-action-area="watchlist"]')).not.toBeNull()
      })

      const watchlistBtn = container.querySelector('[data-action-area="watchlist"]') as HTMLButtonElement
      watchlistBtn.focus()
      fireEvent.click(watchlistBtn)

      await waitFor(() => {
        expect(container.querySelector('.item-folder-dialog')).not.toBeNull()
      })

      // Background .item-screen is hidden from AT and background buttons have tabindex="-1".
      expect(container.querySelector('.item-screen')?.getAttribute('aria-hidden')).toBe('true')
      expect(watchlistBtn.getAttribute('tabindex')).toBe('-1')
      // Only ONE tabindex="0" exists (the active folder option inside FolderDialog).
      expect(container.querySelectorAll('[tabindex="0"]').length).toBe(1)

      const folderDialog = container.querySelector('.item-folder-dialog') as HTMLElement
      expect(folderDialog.contains(document.activeElement)).toBe(true)

      // Move down to folder 87 (index 86).
      for (let i = 0; i < 86; i += 1) fireKey(KEY_CODES.DOWN)
      const folderOptions = folderDialog.querySelectorAll('.item-folder-option')
      expect(document.activeElement).toBe(folderOptions[86])
      expect(folderOptions[1].getAttribute('aria-selected')).toBe('true')
      expect(folderOptions[86].getAttribute('aria-selected')).toBe('false')

      // Back restores focus to the focused background action button cleanly.
      fireKey(KEY_CODES.TIZEN_BACK)
      await waitFor(() => {
        expect(container.querySelector('.item-folder-dialog')).toBeNull()
        expect(container.querySelector('.item-screen')?.getAttribute('aria-hidden')).toBeNull()
      })
    })
  })

  describe('Astra #15 (#53): SamsungPlayerScreen & SamsungLivePlayerScreen resolve initial engine only once on first mount', () => {
    it('calls canUseVodMseHls once for initial engine resolution on SamsungPlayerScreen first mount and recomputes once on session change', async () => {
      const canUseSpy = vi.spyOn(mseHls, 'canUseVodMseHls').mockReturnValue(true)
      const files = [{ quality: '1080p', qualityId: 3, url: { hls: 'https://cdn.test/v1/master-v1a1.m3u8' } }]

      const { rerender } = renderWithI18n(
        <SamsungPlayerScreen
          url={files[0].url.hls}
          files={files}
          title="Test VOD"
          itemId={10}
          mediaId={1}
          initialQuality="1080p"
          onBack={vi.fn()}
        />
      )

      await waitFor(() => {
        // 1 call in lazy useState(resolveInitialEngine) + 1 stream-eligibility check in reload() = 2 total
        // (previously 3 because session effect called resolveInitialEngine a second time!).
        expect(canUseSpy).toHaveBeenCalledTimes(2)
      })

      // Next session with a different URL calls resolveInitialEngine once + reload check once (+2 = 4).
      const files2 = [{ quality: '1080p', qualityId: 3, url: { hls: 'https://cdn.test/v2/master-v1a1.m3u8' } }]
      rerender(
        <I18nProvider>
          <SamsungPlayerScreen
            url={files2[0].url.hls}
            files={files2}
            title="Test VOD 2"
            itemId={10}
            mediaId={2}
            initialQuality="1080p"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(canUseSpy).toHaveBeenCalledTimes(4)
      })
    })

    it('calls canUseLiveMseHls once for initial engine resolution on SamsungLivePlayerScreen first mount and recomputes once on channel switch', async () => {
      const origWebapis = (window as unknown as { webapis?: unknown }).webapis
      ;(window as unknown as { webapis?: unknown }).webapis = {
        avplay: {
          open: vi.fn(),
          prepareAsync: vi.fn((ok: () => void) => ok()),
          play: vi.fn(),
          stop: vi.fn(),
          close: vi.fn(),
          setListener: vi.fn(),
          setDisplayRect: vi.fn(),
          getState: vi.fn(() => 'PLAYING')
        }
      }
      const canUseLiveSpy = vi.spyOn(mseHls, 'canUseLiveMseHls').mockReturnValue(false)

      try {
        const { rerender } = renderWithI18n(
          <SamsungLivePlayerScreen
            url="https://stream.test/ch-1.m3u8"
            title="Channel 1"
            channelId={1}
            channelIndex={0}
            channels={[makeChannel(1), makeChannel(2)]}
            onBack={vi.fn()}
          />
        )

        await waitFor(() => {
          // Strictly 1 call from lazy useState(pickDefaultEngine) — effect reuses it!
          expect(canUseLiveSpy).toHaveBeenCalledTimes(1)
        })

        rerender(
          <I18nProvider>
            <SamsungLivePlayerScreen
              url="https://stream.test/ch-2.m3u8"
              title="Channel 2"
              channelId={2}
              channelIndex={1}
              channels={[makeChannel(1), makeChannel(2)]}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )

        await waitFor(() => {
          expect(canUseLiveSpy).toHaveBeenCalledTimes(2)
        })
      } finally {
        ;(window as unknown as { webapis?: unknown }).webapis = origWebapis
      }
    })
  })
})
