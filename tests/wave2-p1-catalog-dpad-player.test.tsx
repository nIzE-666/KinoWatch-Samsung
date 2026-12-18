import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { CategoryScreen } from '../src/screens/CategoryScreen'
import { MainScreen } from '../src/screens/MainScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import { ItemScreen } from '../src/screens/ItemScreen'
import { SearchScreen } from '../src/screens/SearchScreen'
import { BookmarksScreen } from '../src/screens/BookmarksScreen'
import { CollectionsScreen } from '../src/screens/CollectionsScreen'
import { NewEpisodesScreen } from '../src/screens/NewEpisodesScreen'
import { SeasonsScreen } from '../src/screens/SeasonsScreen'
import { SamsungPlaybackScreen } from '../src/screens/SamsungPlaybackScreen'
import * as kinopub from '../src/api/kinopub'
import * as tvmaze from '../src/api/tvmaze'
import * as storage from '../src/storage'

vi.mock('../src/api/kinopub', async () => {
  const actual = await vi.importActual<typeof import('../src/api/kinopub')>('../src/api/kinopub')
  return {
    ...actual,
    getItems: vi.fn(),
    getFreshItems: vi.fn(),
    getWatching: vi.fn(),
    getWatchingSerials: vi.fn(),
    enrichMovieItemsMeta: vi.fn(async (items: kinopub.MovieItem[]) => items),
    getGenres: vi.fn().mockResolvedValue([]),
    getCountries: vi.fn().mockResolvedValue([]),
    getSubtitleLanguages: vi.fn().mockResolvedValue([]),
    getContentTypes: vi.fn().mockResolvedValue([]),
    getHistory: vi.fn(),
    clearHistoryForItem: vi.fn().mockResolvedValue(undefined),
    clearHistoryForMedia: vi.fn().mockResolvedValue(undefined),
    clearHistoryForSeason: vi.fn().mockResolvedValue(undefined),
    cancelPendingMarkTimeForTarget: vi.fn(),
    getItem: vi.fn(),
    getMediaLinks: vi.fn(),
    getSimilarItems: vi.fn().mockResolvedValue([]),
    getBookmarkFolders: vi.fn(),
    getBookmarkItems: vi.fn(),
    getItemFolders: vi.fn(),
    addToBookmark: vi.fn().mockResolvedValue(undefined),
    removeFromBookmark: vi.fn().mockResolvedValue(undefined),
    createBookmarkFolder: vi.fn(),
    deleteBookmarkFolder: vi.fn().mockResolvedValue(undefined),
    toggleWatchlist: vi.fn().mockResolvedValue(undefined),
    isItemInWatchlist: vi.fn().mockResolvedValue(false),
    getItemComments: vi.fn().mockResolvedValue([]),
    voteItem: vi.fn(),
    getItemTrailer: vi.fn().mockResolvedValue(null),
    searchItems: vi.fn(),
    getCollections: vi.fn(),
    getCollectionItems: vi.fn(),
    toggleWatched: vi.fn().mockResolvedValue(undefined),
  }
})

vi.mock('../src/api/tvmaze', async () => {
  const actual = await vi.importActual<typeof import('../src/api/tvmaze')>('../src/api/tvmaze')
  return {
    ...actual,
    fetchTvMazeSchedule: vi.fn().mockResolvedValue(null)
  }
})

vi.mock('../src/screens/SamsungPlayerScreen', () => ({
  SamsungPlayerScreen: ({ url }: { url: string }) => <object data-native-stream={url} />
}))

vi.mock('../src/screens/SamsungLivePlayerScreen', () => ({
  SamsungLivePlayerScreen: ({ url }: { url: string }) => <div data-live-player={url} />
}))

function renderWithI18n(component: preact.ComponentChild) {
  return render(<I18nProvider>{component}</I18nProvider>)
}

function makeMovie(id: number, overrides: Partial<kinopub.MovieItem> = {}): kinopub.MovieItem {
  return {
    id,
    title: `Movie ${id}`,
    type: 'movie',
    year: 2024,
    plot: `Plot ${id}`,
    posters: { small: '', medium: '', big: '', wide: '' },
    rating: 8,
    imdbRating: 7.5,
    kinopoiskRating: 8.0,
    ratingPercentage: 85,
    quality: 0,
    views: 1000,
    ...overrides
  }
}

function makeHistory(id: number, type: string, overrides: Partial<kinopub.HistoryItem> = {}): kinopub.HistoryItem {
  return {
    ...makeMovie(id, { type, title: `${type === 'serial' ? 'Series' : 'Movie'} ${id}` }),
    watchedAt: 1700000000 + id,
    ...overrides
  }
}

describe('Wave 2 P1 (#38-#50, #52): Catalog, D-pad, Item, Search, History, Bookmarks, ErrorState & MP4 Hidden', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      decode() { return Promise.resolve() }
      set src(_v: string) { setTimeout(() => this.onload?.(), 0) }
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
    vi.mocked(kinopub.getGenres).mockResolvedValue([])
    vi.mocked(kinopub.getCountries).mockResolvedValue([])
    vi.mocked(kinopub.getSubtitleLanguages).mockResolvedValue([])
    vi.mocked(kinopub.getContentTypes).mockResolvedValue([])
    vi.mocked(kinopub.getMediaLinks).mockResolvedValue({ files: [], subtitles: [] })
    vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  describe('#38 CategoryScreen pagination under hideAnime & failed loadMore', () => {
    it('fetches exact sequential pages 1,2,3,4,5,6 without skipping page 4 under hideAnime', async () => {
      storage.saveLocalSettings({ hideAnime: true })
      const requestedPages: number[] = []

      vi.mocked(kinopub.getItems).mockImplementation(async (params) => {
        const page = params?.page ?? 1
        requestedPages.push(page)
        return {
          items: [makeMovie(page)],
          pagination: { current: page, total: 9, totalItems: 9, perpage: 48 }
        }
      })

      renderWithI18n(
        <CategoryScreen
          categoryId="movies"
          title="Movies"
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(requestedPages).toEqual([1, 2, 3])
        expect(screen.getByText('Movie 3')).toBeDefined()
      })

      // Single Down press triggers exactly ONE loadMore for pages 4, 5, 6 (no skipped page 4, no duplicate 5)
      fireEvent.keyDown(document, { keyCode: 40 })

      await waitFor(() => {
        expect(requestedPages).toEqual([1, 2, 3, 4, 5, 6])
        expect(screen.getByText('Movie 4')).toBeDefined()
      })
    })

    it('does not advance page counter on failed loadMore so Retry requests the exact failed page', async () => {
      const requestedPages: number[] = []
      let failPage2Once = true

      vi.mocked(kinopub.getItems).mockImplementation(async (params) => {
        const page = params?.page ?? 1
        requestedPages.push(page)
        if (page === 2 && failPage2Once) {
          failPage2Once = false
          throw new Error('Page 2 failed')
        }
        return {
          items: Array.from({ length: 6 }, (_, i) => makeMovie(page * 100 + i)),
          pagination: { current: page, total: 4, totalItems: 24, perpage: 48 }
        }
      })

      renderWithI18n(
        <CategoryScreen
          categoryId="movies"
          title="Movies"
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => expect(screen.getByText('Movie 100')).toBeDefined())

      // Press Down -> page 2 fails; loaded page 1 cards stay visible + Retry button appears
      fireEvent.keyDown(document, { keyCode: 40 })
      await waitFor(() => {
        expect(document.querySelector('.category-load-more-error')).not.toBeNull()
        expect(screen.getByText('Movie 100')).toBeDefined()
      })

      // Retry -> must request page 2 again (NOT page 3!)
      fireEvent.click(document.querySelector('.category-load-more-error .error-retry-button') as HTMLElement)
      await waitFor(() => {
        expect(screen.getByText('Movie 200')).toBeDefined()
      })
      expect(requestedPages).toEqual([1, 2, 2])
    })
  })

  describe('#39 ignore Down/Right pagination while initial page 1 / shelf is loading', () => {
    it('blocks Down in CategoryScreen while page 1 is pending so page 2 never replaces page 1', async () => {
      let resolvePage1!: (v: kinopub.ItemsResponse) => void
      const requestedPages: number[] = []

      vi.mocked(kinopub.getItems).mockImplementation((params) => {
        const page = params?.page ?? 1
        requestedPages.push(page)
        if (page === 1) {
          return new Promise(resolve => { resolvePage1 = resolve })
        }
        return Promise.resolve({
          items: [makeMovie(200)],
          pagination: { current: page, total: 5, totalItems: 50, perpage: 48 }
        })
      })

      renderWithI18n(
        <CategoryScreen
          categoryId="movies"
          title="Movies"
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      // Press Down repeatedly while page 1 is still loading
      fireEvent.keyDown(document, { keyCode: 40 })
      fireEvent.keyDown(document, { keyCode: 40 })
      expect(requestedPages).toEqual([1])

      resolvePage1({
        items: [makeMovie(101), makeMovie(102)],
        pagination: { current: 1, total: 5, totalItems: 50, perpage: 48 }
      })

      await waitFor(() => {
        expect(screen.getByText('Movie 101')).toBeDefined()
      })
      expect(screen.queryByText('Movie 200')).toBeNull()
      expect(requestedPages).toEqual([1])
    })

    it('blocks Right shelf pagination in MainScreen while focused shelf is still loading', async () => {
      storage.saveLocalSettings({ showContinueWatching: false })
      const requestedPages: number[] = []
      vi.mocked(kinopub.getItems).mockImplementation((params) => {
        requestedPages.push(params?.page ?? 0)
        // Keep first shelf pending while another shelf resolves so MainScreen renders rows
        if (params?.type === 'movie') {
          return new Promise(() => {})
        }
        return Promise.resolve({
          items: [makeMovie(301)],
          pagination: { current: 1, total: 3, totalItems: 60, perpage: 20 }
        })
      })
      vi.mocked(kinopub.getFreshItems).mockResolvedValue({
        items: [makeMovie(401)],
        pagination: { current: 1, total: 3, totalItems: 60, perpage: 20 }
      })

      renderWithI18n(
        <MainScreen
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(document.querySelector('.rows-container')).not.toBeNull()
      })

      // Focused row 0 (popular-movies) is still loading (items.length === 0): Right must NOT request page 1!
      const callsBefore = vi.mocked(kinopub.getItems).mock.calls.filter(c => c[0]?.type === 'movie').length
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 39 })
      const callsAfter = vi.mocked(kinopub.getItems).mock.calls.filter(c => c[0]?.type === 'movie').length
      expect(callsAfter).toBe(callsBefore)
    })
  })

  describe('#41 HistoryScreen unified hub stops when preview slice is empty but See all exists', () => {
    it('renders visible focusable Movies See all header when pages 1-4 have only series and hubApiHasMore is true', async () => {
      vi.mocked(kinopub.getHistory).mockImplementation(async (page = 1) => {
        if (page <= 4) {
          return {
            items: [makeHistory(page, 'serial')],
            pagination: { current: page, total: 5, totalItems: 5, perpage: 50 }
          }
        }
        return {
          items: [makeHistory(99, 'movie')],
          pagination: { current: 5, total: 5, totalItems: 5, perpage: 50 }
        }
      })

      renderWithI18n(
        <HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )

      await waitFor(() => {
        expect(screen.getByText('Series')).toBeDefined()
        expect(screen.getByText('Movies')).toBeDefined()
      })

      // Movies header has a visible See all button even though movies preview has 0 items!
      const seeAllButtons = document.querySelectorAll('.history-see-all')
      expect(seeAllButtons).toHaveLength(2)

      // Press Down from single-row series preview -> visibly focuses Movies "See all" button
      fireEvent.keyDown(document, { keyCode: 40 })
      await waitFor(() => {
        expect(seeAllButtons[1].classList.contains('focused')).toBe(true)
      })

      // Enter opens full Movies list and finds page 5 movie!
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(screen.getByText(/History · Movies/)).toBeDefined()
        expect(screen.getByText('Movie 99')).toBeDefined()
      })
    })

    it('supports the mirror case: movies-only pages 1-4 with hubApiHasMore renders focusable Series See all reachable via Up', async () => {
      vi.mocked(kinopub.getHistory).mockImplementation(async (page = 1) => {
        if (page <= 4) {
          return {
            items: [makeHistory(page, 'movie')],
            pagination: { current: page, total: 5, totalItems: 5, perpage: 50 }
          }
        }
        return {
          items: [makeHistory(88, 'serial')],
          pagination: { current: 5, total: 5, totalItems: 5, perpage: 50 }
        }
      })

      renderWithI18n(
        <HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )

      await waitFor(() => {
        expect(screen.getByText('Series')).toBeDefined()
        expect(screen.getByText('Movies')).toBeDefined()
      })

      const seeAllButtons = document.querySelectorAll('.history-see-all')
      expect(seeAllButtons).toHaveLength(2)

      // Movies preview is focused initially -> Up focuses Movies See all -> Up focuses Series See all!
      fireEvent.keyDown(document, { keyCode: 38 })
      await waitFor(() => expect(seeAllButtons[1].classList.contains('focused')).toBe(true))
      fireEvent.keyDown(document, { keyCode: 38 })
      await waitFor(() => expect(seeAllButtons[0].classList.contains('focused')).toBe(true))

      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(screen.getByText(/History · Series/)).toBeDefined()
        expect(screen.getByText('Series 88')).toBeDefined()
      })
    })
  })

  describe('#42-#44 ItemScreen preview error/timeout, mediaId patch isolation & cross-item guard', () => {
    it('#42 stops infinite banner spinner on getItem failure/timeout with preview and offers focused Retry', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const preview = makeMovie(10, { title: 'Preview Film' })
      let resolveLate!: (d: kinopub.ItemDetails) => void
      vi.mocked(kinopub.getItem)
        .mockImplementationOnce(() => new Promise(r => { resolveLate = r }))
        .mockResolvedValueOnce({
          ...preview,
          directors: [],
          actors: [],
          countries: [],
          genres: [],
          videos: [{ id: 1001, number: 1, title: 'Main', files: [{ quality: '1080p', url: { hls: 'a.m3u8' } }], audios: [], subtitles: [] }]
        })

      renderWithI18n(
        <ItemScreen
          itemId={10}
          preview={preview}
          onBack={vi.fn()}
          onPlay={vi.fn()}
          onPlayTrailer={vi.fn()}
          onSelectSeries={vi.fn()}
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      expect(document.querySelector('.item-banner-loading')).not.toBeNull()

      // Advance past 25s timeout -> spinner stops, preview stays, Retry button is focused!
      await act(async () => { await vi.advanceTimersByTimeAsync(25100) })

      expect(document.querySelector('.item-banner-loading')).toBeNull()
      expect(screen.getAllByText('Preview Film').length).toBeGreaterThan(0)
      expect(document.querySelector('[data-action-area="retry"].focused')).not.toBeNull()

      // Late resolution of timed-out first request must be ignored!
      resolveLate({
        ...preview,
        title: 'Stale Timed Out Title',
        directors: [],
        actors: [],
        countries: [],
        genres: [],
        videos: []
      })
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByText('Stale Timed Out Title')).toBeNull()

      // Pressing Enter triggers retry and loads item cleanly!
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(kinopub.getItem).toHaveBeenCalledTimes(2)
        expect(document.querySelector('.item-load-error')).toBeNull()
      })
    })

    it('#43 patches getMediaLinks by mediaId so late version A never wipes out already-resolved version B', async () => {
      let resolveLinksA!: (v: kinopub.MediaLinks) => void
      let resolveLinksB!: (v: kinopub.MediaLinks) => void

      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...makeMovie(20, { title: 'Multi Version Film' }),
        subtype: 'multi',
        directors: [],
        actors: [],
        countries: [],
        genres: [],
        videos: [
          { id: 101, number: 1, title: 'Version A', files: [], audios: [], subtitles: [] },
          { id: 102, number: 2, title: 'Version B', files: [], audios: [], subtitles: [] }
        ]
      })
      vi.mocked(kinopub.getMediaLinks).mockImplementation((mediaId) => {
        if (mediaId === 101) return new Promise(r => { resolveLinksA = r })
        return new Promise(r => { resolveLinksB = r })
      })

      const onPlay = vi.fn()
      renderWithI18n(
        <ItemScreen
          itemId={20}
          onBack={vi.fn()}
          onPlay={onPlay}
          onPlayTrailer={vi.fn()}
          onSelectSeries={vi.fn()}
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => expect(kinopub.getMediaLinks).toHaveBeenCalledWith(101))

      // Switch to Version B while A is still pending
      fireEvent.click(screen.getByText('Version A'))
      fireEvent.click(screen.getByText('Version B'))
      await waitFor(() => expect(kinopub.getMediaLinks).toHaveBeenCalledWith(102))

      // Resolve Version B FIRST with 2160p
      resolveLinksB({
        files: [{ quality: '2160p', url: { hls: 'https://cdn/b-4k.m3u8' } }],
        subtitles: []
      })
      await waitFor(() => {
        expect(document.querySelector('.item-quality-badge')?.textContent).toBe('2160p')
      })

      // Resolve Version A SECOND with 720p -> MUST NOT overwrite Version B's files or 2160p quality!
      resolveLinksA({
        files: [{ quality: '720p', url: { hls: 'https://cdn/a-720.m3u8' } }],
        subtitles: []
      })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      expect(document.querySelector('.item-quality-badge')?.textContent).toBe('2160p')
      fireEvent.click(screen.getByText('Play'))
      expect(onPlay).toHaveBeenCalledWith(20, undefined, undefined, { quality: '2160p', video: 2 })
    })

    it('#44 guards cross-item folder/vote completions and shows Retry inside FolderDialog when getItemFolders fails', async () => {
      let resolveFoldersA!: (v: kinopub.BookmarkFolder[]) => void
      let resolveVoteA!: (v: { voted: boolean; alreadyVoted: boolean }) => void

      const makeDetails = (id: number): kinopub.ItemDetails => ({
        ...makeMovie(id, { title: `Film ${id}` }),
        directors: [],
        actors: [],
        countries: [],
        genres: [],
        videos: [{ id: id * 10, number: 1, title: 'Main', files: [{ quality: '1080p', url: { hls: 'x.m3u8' } }], audios: [], subtitles: [] }]
      })
      vi.mocked(kinopub.getItem).mockImplementation(async (id) => makeDetails(id))
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([{ id: 1, title: 'Favorites', count: 2 }])
      vi.mocked(kinopub.getItemFolders).mockImplementation((id) => {
        if (id === 1) return new Promise(r => { resolveFoldersA = r })
        return Promise.reject(new Error('Folders API failed'))
      })
      vi.mocked(kinopub.voteItem).mockImplementation(() => new Promise(r => { resolveVoteA = r }))

      const props = {
        onBack: vi.fn(),
        onPlay: vi.fn(),
        onPlayTrailer: vi.fn(),
        onSelectSeries: vi.fn(),
        onSelectItem: vi.fn(),
        onNavigateToMenu: vi.fn(),
        isActive: true
      }

      const { rerender } = renderWithI18n(<ItemScreen {...props} itemId={1} />)
      await waitFor(() => expect(screen.getAllByText('Film 1').length).toBeGreaterThan(0))

      // Trigger folder dialog + vote on Film 1
      fireEvent.click(screen.getByText('Add to Bookmarks'))
      fireEvent.click(screen.getByLabelText('Like'))

      // Navigate to Film 2 BEFORE Film 1's requests settle!
      rerender(<I18nProvider><ItemScreen {...props} itemId={2} /></I18nProvider>)
      await waitFor(() => expect(screen.getAllByText('Film 2').length).toBeGreaterThan(0))

      // Resolve Film 1's stale requests -> MUST NOT open Film 1's folder dialog or mark Film 2 voted!
      resolveFoldersA([{ id: 1, title: 'Favorites', count: 2 }])
      resolveVoteA({ voted: true, alreadyVoted: false })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      expect(document.querySelector('.item-folder-dialog')).toBeNull()
      expect(screen.getByLabelText('Like').classList.contains('is-voted')).toBe(false)

      // On Film 2, getItemFolders rejects -> FolderDialog opens with Error + Retry (NOT empty list!)
      fireEvent.click(screen.getByText('Add to Bookmarks'))
      await waitFor(() => {
        expect(document.querySelector('.item-folder-error')).not.toBeNull()
        expect(document.querySelector('.item-folder-empty')).toBeNull()
      })
    })
  })

  describe('#45 SearchScreen immediate generation invalidation & stale activation block', () => {
    it('discards slow query A response arriving 100ms after editing to B and blocks OK on stale results', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      let resolveA!: (v: kinopub.ItemsResponse) => void
      vi.mocked(kinopub.searchItems)
        .mockImplementationOnce(() => new Promise(r => { resolveA = r }))
        .mockResolvedValueOnce({
          items: [makeMovie(222, { title: 'Result B' })],
          pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
        })

      const onSelectItem = vi.fn()
      renderWithI18n(
        <SearchScreen
          initialQuery="aa"
          onBack={vi.fn()}
          onSelectItem={onSelectItem}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => expect(kinopub.searchItems).toHaveBeenCalledTimes(1))

      // Edit query from "aa" -> "bb" BEFORE A resolves (invalidates A immediately before 500ms debounce!)
      const input = document.querySelector('.search-query-input') as HTMLInputElement
      fireEvent.input(input, { target: { value: 'bb' } })

      // 100ms later (still inside 500ms debounce!), query A resolves -> MUST be discarded!
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      resolveA({
        items: [makeMovie(111, { title: 'Stale Result A' })],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
      })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      expect(screen.queryByText('Stale Result A')).toBeNull()
      // Pressing Down + OK must NOT select stale item
      fireEvent.keyDown(document, { keyCode: 40 })
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(onSelectItem).not.toHaveBeenCalled()

      // After 500ms debounce completes -> Result B loads and CAN be activated
      await act(async () => { await vi.advanceTimersByTimeAsync(450) })
      await waitFor(() => expect(screen.getByText('Result B')).toBeDefined())
    })
  })

  describe('#46 text-editing vs D-pad navigation in SearchScreen & BookmarksScreen', () => {
    it('lets Left/Right/Backspace/IME pass natively without preventDefault while editing SearchScreen input, and exits editing on Escape/Back/Enter', async () => {
      const onNavigateToMenu = vi.fn()
      renderWithI18n(
        <SearchScreen
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onNavigateToMenu={onNavigateToMenu}
          isActive={true}
        />
      )

      const input = document.querySelector('.search-query-input') as HTMLInputElement
      input.focus()
      expect(document.activeElement).toBe(input)

      const leftEvt = new KeyboardEvent('keydown', { keyCode: 37, bubbles: true, cancelable: true })
      const rightEvt = new KeyboardEvent('keydown', { keyCode: 39, bubbles: true, cancelable: true })
      const bsEvt = new KeyboardEvent('keydown', { keyCode: 8, bubbles: true, cancelable: true })
      const composingDown = new KeyboardEvent('keydown', { keyCode: 40, isComposing: true, bubbles: true, cancelable: true })

      input.dispatchEvent(leftEvt)
      input.dispatchEvent(rightEvt)
      input.dispatchEvent(bsEvt)
      input.dispatchEvent(composingDown)

      expect(leftEvt.defaultPrevented).toBe(false)
      expect(rightEvt.defaultPrevented).toBe(false)
      expect(bsEvt.defaultPrevented).toBe(false)
      expect(composingDown.defaultPrevented).toBe(false)
      expect(onNavigateToMenu).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(input)

      // Pressing Escape exits editing cleanly -> subsequent Left opens menu!
      fireEvent.keyDown(input, { key: 'Escape', keyCode: 27 })
      expect(document.activeElement).not.toBe(input)

      fireEvent.keyDown(document, { keyCode: 37 })
      expect(onNavigateToMenu).toHaveBeenCalledTimes(1)
    })

    it('does not call preventDefault on Left/Right while editing BookmarksScreen create-folder input', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([])
      renderWithI18n(
        <BookmarksScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )
      await waitFor(() => expect(document.querySelector('.bookmarks-folder-create')).not.toBeNull())

      fireEvent.keyDown(document, { keyCode: 13 })
      const input = await waitFor(() => {
        const el = document.querySelector('.bookmarks-dialog-input') as HTMLInputElement
        expect(el).not.toBeNull()
        return el
      })
      input.focus()

      const leftEvt = new KeyboardEvent('keydown', { keyCode: 37, bubbles: true, cancelable: true })
      const rightEvt = new KeyboardEvent('keydown', { keyCode: 39, bubbles: true, cancelable: true })
      input.dispatchEvent(leftEvt)
      input.dispatchEvent(rightEvt)

      expect(leftEvt.defaultPrevented).toBe(false)
      expect(rightEvt.defaultPrevented).toBe(false)
    })
  })

  describe('#47 Director chips & TVMaze upcoming schedule reachable via TV remote D-pad', () => {
    it('navigates to Director chips in ItemScreen via D-pad and invokes onSelectDirector on OK', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...makeMovie(30, { title: 'Director Film' }),
        directors: [{ id: 1, name: 'Christopher Nolan' }, { id: 2, name: 'Denis Villeneuve' }],
        actors: [{ id: 10, name: 'Actor One' }],
        countries: [{ id: 1, title: 'USA' }],
        genres: [{ id: 1, title: 'Sci-Fi', type: 'movie' }],
        videos: [{ id: 3001, number: 1, title: 'Main', files: [{ quality: '1080p', url: { hls: 'x.m3u8' } }], audios: [], subtitles: [] }]
      })

      const onSelectDirector = vi.fn()
      renderWithI18n(
        <ItemScreen
          itemId={30}
          onBack={vi.fn()}
          onPlay={vi.fn()}
          onPlayTrailer={vi.fn()}
          onSelectSeries={vi.fn()}
          onSelectItem={vi.fn()}
          onSelectDirector={onSelectDirector}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => expect(screen.getAllByText('Christopher Nolan').length).toBeGreaterThan(0))

      // Play -> Up -> Genres -> Down -> Directors[0] -> Right -> Directors[1] -> Enter!
      fireEvent.keyDown(document, { keyCode: 38 }) // genres
      fireEvent.keyDown(document, { keyCode: 40 }) // directors[0]
      fireEvent.keyDown(document, { keyCode: 39 }) // directors[1]
      await waitFor(() => {
        const focused = document.querySelector('.item-summary .item-detail-director .item-person-chip.focused')
        expect(focused?.textContent).toBe('Denis Villeneuve')
      })

      fireEvent.keyDown(document, { keyCode: 13 })
      expect(onSelectDirector).toHaveBeenCalledWith('Denis Villeneuve')
    })

    it('navigates into TVMaze upcoming episodes via Down in SeasonsScreen, fires notice on OK, and returns to episode on Up/Back', async () => {
      const futureDate = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000)
      const isoDate = `${futureDate.getUTCFullYear()}-${String(futureDate.getUTCMonth() + 1).padStart(2, '0')}-${String(futureDate.getUTCDate()).padStart(2, '0')}`
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...makeMovie(40, { title: 'Schedule Series', type: 'serial' }),
        imdb: 903747,
        directors: [],
        actors: [],
        countries: [],
        genres: [],
        seasons: [{
          number: 1,
          episodes: [{ id: 1, number: 1, title: 'Ep 1', files: [{ quality: '1080p', url: { hls: 'e1.m3u8' } }], audios: [], watched: 0 }]
        }]
      })
      vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValue({
        imdbId: 'tt0903747',
        showId: 10,
        name: 'Schedule Series',
        status: 'Running',
        episodes: [
          { id: 101, season: 1, number: 2, name: 'Future Ep 2', airdate: isoDate, airstamp: null },
          { id: 102, season: 1, number: 3, name: 'Future Ep 3', airdate: isoDate, airstamp: null }
        ]
      })

      const onPlay = vi.fn()
      const onBack = vi.fn()
      renderWithI18n(
        <SeasonsScreen itemId={40} onBack={onBack} onPlay={onPlay} onNavigateToMenu={vi.fn()} isActive={true} />
      )

      await waitFor(() => {
        expect(document.querySelectorAll('.seasons-upcoming-row')).toHaveLength(2)
      })

      // Down from last episode row enters upcoming[0], Down moves to upcoming[1], OK shows notice without playing!
      fireEvent.keyDown(document, { keyCode: 40 })
      await waitFor(() => {
        expect(document.querySelectorAll('.seasons-upcoming-row')[0].classList.contains('focused')).toBe(true)
      })
      fireEvent.keyDown(document, { keyCode: 40 })
      await waitFor(() => {
        expect(document.querySelectorAll('.seasons-upcoming-row')[1].classList.contains('focused')).toBe(true)
      })
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(onPlay).not.toHaveBeenCalled()
      expect(document.querySelector('.seasons-notice')?.textContent).toContain('Episode airs on')

      // Back returns cleanly to previous episode row without exiting SeasonsScreen!
      fireEvent.keyDown(document, { keyCode: 461 })
      expect(onBack).not.toHaveBeenCalled()
      await waitFor(() => {
        expect(document.querySelector('.seasons-upcoming-row.focused')).toBeNull()
        expect(document.querySelector('.episode-card.focused .episode-title')?.textContent).toBe('Ep 1')
      })
    })
  })

  describe('#48 BookmarksScreen cross-folder delete guard & page boundary refresh', () => {
    it('does not mutate Folder B when deleting in Folder A resolves late, and refreshes page boundary on multi-page delete', async () => {
      const folderA = { id: 1, title: 'Folder A', count: 2 }
      const folderB = { id: 2, title: 'Folder B', count: 2 }
      const sharedIdItem = makeMovie(500, { title: 'Shared Movie 500' })
      const otherBItem = makeMovie(501, { title: 'Only In B' })

      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([folderA, folderB])
      vi.mocked(kinopub.getBookmarkItems).mockImplementation(async (folderId) => {
        if (folderId === 1) {
          return { items: [sharedIdItem], pagination: { current: 1, total: 1, totalItems: 1, perpage: 50 } }
        }
        return { items: [sharedIdItem, otherBItem], pagination: { current: 1, total: 1, totalItems: 2, perpage: 50 } }
      })

      let resolveRemoveA!: () => void
      vi.mocked(kinopub.removeFromBookmark).mockImplementationOnce(() => new Promise(r => { resolveRemoveA = r }))

      renderWithI18n(
        <BookmarksScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )
      await waitFor(() => expect(screen.getByText('Folder A')).toBeDefined())

      // Open Folder A, press Red (403) to start removing item 500
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => expect(screen.getByText('Shared Movie 500')).toBeDefined())
      fireEvent.keyDown(document, { keyCode: 403 })
      expect(kinopub.removeFromBookmark).toHaveBeenCalledWith(500, 1)

      // Immediately press Back to folders, Down to Folder B, Enter to open Folder B!
      fireEvent.keyDown(document, { keyCode: 461 })
      await waitFor(() => expect(screen.getByText('Folder B')).toBeDefined())
      fireEvent.keyDown(document, { keyCode: 40 })
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => expect(screen.getByText('Only In B')).toBeDefined())

      // Resolve Folder A's deletion late -> MUST NOT remove item 500 from Folder B!
      resolveRemoveA()
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(screen.getByText('Shared Movie 500')).toBeDefined()
      expect(screen.getByText('Only In B')).toBeDefined()

      // Going back to folders shows Folder A count decremented from 2 -> 1 while Folder B stays 2!
      fireEvent.keyDown(document, { keyCode: 461 })
      await waitFor(() => {
        const folderCards = document.querySelectorAll('.bookmarks-folder')
        expect(folderCards[0].textContent).toContain('1')
        expect(folderCards[1].textContent).toContain('2')
      })
    })

    it('refreshes affected page boundary after deleting from a multi-page bookmark folder', async () => {
      const folder = { id: 10, title: 'Big Folder', count: 3 }
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([folder])
      vi.mocked(kinopub.getBookmarkItems)
        .mockResolvedValueOnce({
          items: [makeMovie(1), makeMovie(2)],
          pagination: { current: 1, total: 2, totalItems: 3, perpage: 50 }
        })
        .mockResolvedValueOnce({
          items: [makeMovie(2), makeMovie(3)], // Server shifted Movie 3 up to page 1 after deleting Movie 1!
          pagination: { current: 1, total: 1, totalItems: 2, perpage: 50 }
        })
      vi.mocked(kinopub.removeFromBookmark).mockResolvedValue(undefined)

      renderWithI18n(
        <BookmarksScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )
      await waitFor(() => expect(screen.getByText('Big Folder')).toBeDefined())
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => expect(screen.getByText('Movie 1')).toBeDefined())

      fireEvent.keyDown(document, { keyCode: 403 })
      await waitFor(() => {
        expect(screen.queryByText('Movie 1')).toBeNull()
        expect(screen.getByText('Movie 2')).toBeDefined()
        expect(screen.getByText('Movie 3')).toBeDefined()
      })
    })
  })

  describe('#49 HistoryScreen re-hydrates prior watched episode after single-episode clear', () => {
    it('re-fetches history slice in full series view so S2E9 reappears after clearing S2E10 and restores focus by id', async () => {
      const siloE10 = makeHistory(10, 'serial', {
        title: 'Silo',
        mediaId: 910,
        episodeInfo: { season: 2, episode: 10, title: 'Finale' }
      })
      const siloE9 = makeHistory(10, 'serial', {
        title: 'Silo',
        mediaId: 909,
        episodeInfo: { season: 2, episode: 9, title: 'Prev Ep' }
      })
      const friendsE1 = makeHistory(20, 'serial', {
        title: 'Friends',
        mediaId: 920,
        episodeInfo: { season: 1, episode: 1, title: 'Pilot' }
      })

      let deleted910 = false
      vi.mocked(kinopub.getHistory).mockImplementation(async (page = 1) => {
        if (!deleted910) {
          if (page === 1) {
            return { items: [siloE10, friendsE1, siloE9], pagination: { current: 1, total: 20, totalItems: 200, perpage: 50 } }
          }
          return { items: [], pagination: { current: page, total: 20, totalItems: 200, perpage: 50 } }
        }
        // After deleting mediaId 910, server has Friends first then Silo S2E9!
        return { items: [friendsE1, siloE9], pagination: { current: 1, total: 1, totalItems: 2, perpage: 50 } }
      })
      vi.mocked(kinopub.clearHistoryForMedia).mockImplementation(async (mediaId) => {
        if (mediaId === 910) deleted910 = true
      })

      renderWithI18n(
        <HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )
      await waitFor(() => expect(screen.getAllByText('See all').length).toBeGreaterThan(0))

      // Open full Series list
      fireEvent.click(screen.getAllByText('See all')[0])
      await waitFor(() => {
        expect(screen.getByText(/History · Series/)).toBeDefined()
        expect(screen.getByText('Silo')).toBeDefined()
        expect(document.body.textContent).toContain('S2E10')
      })

      // Delete single episode S2E10 (Red -> Right -> Enter = "This episode")
      fireEvent.keyDown(document, { keyCode: 403 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })

      // Silo MUST NOT vanish — S2E9 re-hydrates and focus restores onto Silo (now at index 1)!
      await waitFor(() => {
        expect(screen.getByText('Silo')).toBeDefined()
        expect(document.body.textContent).toContain('S2E9')
        expect(document.querySelector('.movie-card.focused')?.textContent).toContain('Silo')
      })
    })
  })

  describe('#50 distinct loading/error/empty states with ErrorState across catalog screens', () => {
    it('shows ErrorState with working OK retry across Category, NewEpisodes, Bookmarks, Collections, History, Seasons and preserves CategoryScreen grid on filter error', async () => {
      // 1. CategoryScreen initial error -> ErrorState + Enter retry succeeds
      vi.mocked(kinopub.getItems)
        .mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce({ items: [makeMovie(1)], pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 } })
        .mockRejectedValueOnce(new Error('Filter failed'))
      vi.mocked(kinopub.getGenres).mockResolvedValue([{ id: 7, title: 'Action', type: 'movie' }])

      const catView = renderWithI18n(
        <CategoryScreen categoryId="movies" title="Movies" onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )
      await waitFor(() => expect(document.querySelector('.error-state')).not.toBeNull())
      expect(document.querySelector('.category-empty')).toBeNull()

      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => expect(screen.getByText('Movie 1')).toBeDefined())

      // Filter change failure MUST keep previous grid visible + show focusable Retry notice!
      fireEvent.keyDown(document, { keyCode: 38 }) // filter bar
      fireEvent.keyDown(document, { keyCode: 13 }) // open genre dropdown
      fireEvent.keyDown(document, { keyCode: 40 }) // Action
      fireEvent.keyDown(document, { keyCode: 13 }) // select Action -> fails!
      await waitFor(() => {
        expect(document.querySelector('.category-filter-error')).not.toBeNull()
        expect(screen.getByText('Movie 1')).toBeDefined()
      })
      catView.unmount()

      // 2. NewEpisodesScreen error -> ErrorState
      vi.mocked(kinopub.getWatchingSerials).mockRejectedValueOnce(new Error('Offline'))
      const neView = renderWithI18n(<NewEpisodesScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
      await waitFor(() => expect(document.querySelector('.error-state')).not.toBeNull())
      neView.unmount()

      // 3. BookmarksScreen error -> ErrorState
      vi.mocked(kinopub.getBookmarkFolders).mockRejectedValueOnce(new Error('Offline'))
      const bmView = renderWithI18n(<BookmarksScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
      await waitFor(() => expect(document.querySelector('.error-state')).not.toBeNull())
      bmView.unmount()

      // 4. CollectionsScreen error -> ErrorState
      vi.mocked(kinopub.getCollections).mockRejectedValueOnce(new Error('Offline'))
      const colView = renderWithI18n(<CollectionsScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
      await waitFor(() => expect(document.querySelector('.error-state')).not.toBeNull())
      colView.unmount()

      // 5. HistoryScreen error -> ErrorState
      vi.mocked(kinopub.getHistory).mockRejectedValueOnce(new Error('Offline'))
      const histView = renderWithI18n(<HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
      await waitFor(() => expect(document.querySelector('.error-state')).not.toBeNull())
      histView.unmount()

      // 6. SeasonsScreen error -> ErrorState
      vi.mocked(kinopub.getItem).mockRejectedValueOnce(new Error('Offline'))
      const seasView = renderWithI18n(
        <SeasonsScreen itemId={1} onBack={vi.fn()} onPlay={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
      )
      await waitFor(() => expect(document.querySelector('.error-state')).not.toBeNull())
      seasView.unmount()
    })
  })

  describe('#52 HTML MP4 retry cancelled on document.hidden without auto-playing in background', () => {
    it('cancels scheduled HTML MP4 retry timer on visibilitychange hidden and never calls play() while hidden', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.mocked(kinopub.getMediaLinks).mockResolvedValue({
        files: [{ quality: '720p', url: { http: 'https://cdn.test/fresh.mp4' } }],
        subtitles: []
      })

      renderWithI18n(
        <SamsungPlaybackScreen
          url="https://cdn.test/720.mp4"
          files={[{ quality: '720p', url: { http: 'https://cdn.test/720.mp4' } }]}
          initialQuality="720p"
          startTime={45}
          mediaId={77}
          title="MP4 Test"
          onBack={vi.fn()}
        />
      )

      const video = document.querySelector('video')!
      Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
      fireEvent.error(video)

      // Hide app BEFORE 1.5s retry timer fires!
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))

      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })

      expect(kinopub.getMediaLinks).not.toHaveBeenCalled()
      expect(video.src).toBe('https://cdn.test/720.mp4')

      // Even if loadedmetadata fires while hidden, play() MUST NOT be called!
      playSpy.mockClear()
      fireEvent.loadedMetadata(video)
      expect(playSpy).not.toHaveBeenCalled()

      // Restore visibility properties
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })

    it('aborts in-flight getMediaLinks refresh on hidden and does not remount or auto-play after late resolution', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

      let capturedSignal: AbortSignal | undefined
      let resolveLinks!: (v: kinopub.MediaLinks) => void
      vi.mocked(kinopub.getMediaLinks).mockImplementation((_id, opts) => {
        capturedSignal = opts?.signal
        return new Promise(r => { resolveLinks = r })
      })

      renderWithI18n(
        <SamsungPlaybackScreen
          url="https://cdn.test/720.mp4"
          files={[{ quality: '720p', url: { http: 'https://cdn.test/720.mp4' } }]}
          initialQuality="720p"
          startTime={45}
          mediaId={77}
          title="MP4 Test 2"
          onBack={vi.fn()}
        />
      )

      const video = document.querySelector('video')!
      Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
      fireEvent.error(video)

      // Advance 1.6s so timer fires and getMediaLinks is now in flight
      await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
      expect(kinopub.getMediaLinks).toHaveBeenCalledTimes(1)
      expect(capturedSignal?.aborted).toBe(false)

      // Hide app while getMediaLinks is in flight -> signal MUST abort!
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(capturedSignal?.aborted).toBe(true)

      // Even if mock resolves anyway, player MUST NOT remount with fresh.mp4 or call play()!
      playSpy.mockClear()
      resolveLinks({ files: [{ quality: '720p', url: { http: 'https://cdn.test/fresh.mp4' } }], subtitles: [] })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      expect(document.querySelector('video')!.src).toBe('https://cdn.test/720.mp4')
      expect(playSpy).not.toHaveBeenCalled()

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })
  })
})
