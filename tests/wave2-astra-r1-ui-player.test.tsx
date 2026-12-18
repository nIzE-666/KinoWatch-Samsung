import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { CategoryScreen } from '../src/screens/CategoryScreen'
import { ItemScreen } from '../src/screens/ItemScreen'
import { SearchScreen } from '../src/screens/SearchScreen'
import { SeasonsScreen } from '../src/screens/SeasonsScreen'
import { BookmarksScreen } from '../src/screens/BookmarksScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import { SamsungPlaybackScreen } from '../src/screens/SamsungPlaybackScreen'
import * as kinopub from '../src/api/kinopub'
import * as tvmaze from '../src/api/tvmaze'
import { runSpeedtest } from '../src/api/speedtest'
import { invalidateCache } from '../src/api/cache'
import { saveLocalSettings, saveTokens, trustCustomApiOrigin } from '../src/storage'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function makeMovie(id: number, title = `Movie ${id}`): kinopub.MovieItem {
  return {
    id,
    title,
    type: 'movie',
    year: 2024,
    plot: '',
    posters: { small: '', medium: '', big: '' },
    rating: 8,
    imdbRating: 7.5,
    kinopoiskRating: 7.8,
    ratingPercentage: 80,
    quality: 1080,
    views: 100
  }
}

function makeHistory(id: number, title: string, mediaId: number, season: number, episode: number): kinopub.HistoryItem {
  return {
    ...makeMovie(id, title),
    type: 'serial',
    watchedAt: 1700000000 + episode,
    mediaId,
    episodeInfo: { season, episode, title: `Episode ${episode}` }
  }
}

function renderWithI18n(ui: preact.ComponentChild) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

describe('Astra Wave 2 Review Regressions (#22-#33): Catalog, D-pad, Speedtest & Playback', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    invalidateCache()
    kinopub.resetApiBaseState()
    kinopub.cancelPendingMarkTime()
    saveTokens({ access: 'tok', refresh: 'ref', expiresAt: Date.now() + 3_600_000 }, { newSession: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    global.fetch = originalFetch
    invalidateCache()
    localStorage.clear()
  })

  it('#22 (#38): CategoryScreen offers D-pad-focusable Load more when hideAnime filters pages 1-3 empty with hasMore=true', async () => {
    saveLocalSettings({ hideAnime: true })
    const requestedPages: number[] = []
    vi.spyOn(kinopub, 'getGenres').mockResolvedValue([])
    vi.spyOn(kinopub, 'getCountries').mockResolvedValue([])
    vi.spyOn(kinopub, 'getSubtitleLanguages').mockResolvedValue([])
    vi.spyOn(kinopub, 'getItems').mockImplementation(async (params) => {
      const page = params?.page ?? 1
      requestedPages.push(page)
      if (page <= 3) {
        return {
          items: [],
          pagination: { current: page, total: 5, totalItems: 25, perpage: 5 }
        }
      }
      return {
        items: [makeMovie(404, 'Page 4 Movie')],
        pagination: { current: page, total: 5, totalItems: 25, perpage: 5 }
      }
    })

    renderWithI18n(
      <CategoryScreen categoryId="movies" title="Movies" onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
    )

    await waitFor(() => {
      expect(requestedPages).toEqual([1, 2, 3])
      expect(screen.getByText('Load more')).toBeDefined()
    })

    // Press Down then OK -> MUST fetch page 4 (and auto-fill stops cleanly once enough items arrive)
    fireEvent.keyDown(document, { keyCode: 40 })
    fireEvent.keyDown(document, { keyCode: 13 })

    await waitFor(() => {
      expect(requestedPages.slice(0, 4)).toEqual([1, 2, 3, 4])
      expect(screen.getByText('Page 4 Movie')).toBeDefined()
    })
  })

  it('#23 (#42): ItemScreen 25s timeout detaches subscriber and Retry starts a fresh revision without re-attaching to hung request', async () => {
    vi.useFakeTimers()
    // Configure trusted mirror + primary so mirror times out at 7s and primary stays
    // in-flight past ItemScreen's 25s safety timer (until 27s) — exact Astra #23 scenario!
    const mirror = 'https://slow-mirror.example.test'
    trustCustomApiOrigin(mirror)
    saveLocalSettings({ apiBaseUrl: mirror })

    let primaryCalls = 0
    let resolveFirstPrimary!: (res: Response) => void
    let resolveSecondPrimary!: (res: Response) => void

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/v1/items/700?nolinks=1')) {
        if (u.startsWith(mirror)) {
          return new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
          })
        }
        primaryCalls += 1
        if (primaryCalls === 1) {
          return new Promise<Response>(resolve => { resolveFirstPrimary = resolve })
        }
        return new Promise<Response>(resolve => { resolveSecondPrimary = resolve })
      }
      return Promise.resolve(jsonResponse({ files: [], subtitles: [] }))
    })

    // A separate background subscriber holds onto the initial inflight request
    const siblingSubscriber = kinopub.getItem(700)

    const preview = makeMovie(700, 'Preview Title')
    renderWithI18n(
      <ItemScreen
        itemId={700}
        preview={preview}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onSelectSeries={vi.fn()}
        onSelectItem={vi.fn()}
        onNavigateToMenu={vi.fn()}
        isActive={true}
      />
    )

    // Advance 25.1s -> mirror failed over at 7s, primary #1 still pending (until 27s),
    // ItemScreen safety timeout fires at 25s and shows Retry!
    await act(async () => { await vi.advanceTimersByTimeAsync(25_100) })
    expect(primaryCalls).toBe(1)
    expect(document.querySelector('[data-action-area="retry"]')).not.toBeNull()

    // Press OK on Retry -> starts fresh revision (mirror probe fails over at 7s -> primary #2!)
    fireEvent.keyDown(document, { keyCode: 13 })
    // Resolve old primary #1 at 25.5s with "Old" -> sibling gets "Old", ItemScreen MUST NOT show "Old"!
    resolveFirstPrimary(jsonResponse({
      item: { id: 700, title: 'Old', type: 'movie', year: 2024, posters: { small: '', medium: '', big: '' }, videos: [] }
    }))
    const siblingItem = await siblingSubscriber
    expect(siblingItem.title).toBe('Old')

    // Advance past Retry's 7s mirror probe so primary #2 starts, then resolve primary #2 with "Fresh"
    await act(async () => { await vi.advanceTimersByTimeAsync(7_100) })
    expect(primaryCalls).toBe(2)

    resolveSecondPrimary(jsonResponse({
      item: { id: 700, title: 'Fresh', type: 'movie', year: 2024, posters: { small: '', medium: '', big: '' }, videos: [] }
    }))
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getAllByText('Fresh').length).toBeGreaterThan(0)
    expect(screen.queryByText('Old')).toBeNull()
  })

  it('#24 (#44): closing failed FolderDialog via Back (10009) during Retry prevents dialog from popping back open when Retry resolves', async () => {
    vi.spyOn(kinopub, 'getItem').mockResolvedValue({
      ...makeMovie(800, 'Folder Race'),
      directors: [],
      actors: [],
      countries: [],
      genres: [],
      videos: [{ id: 8001, number: 1, title: '', files: [], audios: [] }]
    })
    vi.spyOn(kinopub, 'getMediaLinks').mockResolvedValue({ files: [], subtitles: [] })
    vi.spyOn(kinopub, 'getBookmarkFolders').mockResolvedValue([{ id: 1, title: 'Favs', count: 1, created: 0, updated: 0 }])
    let resolveRetryFolders!: (folders: kinopub.BookmarkFolder[]) => void
    vi.spyOn(kinopub, 'getItemFolders')
      .mockRejectedValueOnce(new Error('Folders failed'))
      .mockImplementationOnce(() => new Promise(resolve => { resolveRetryFolders = resolve }))

    renderWithI18n(
      <ItemScreen
        itemId={800}
        onBack={vi.fn()}
        onPlay={vi.fn()}
        onSelectSeries={vi.fn()}
        onSelectItem={vi.fn()}
        onNavigateToMenu={vi.fn()}
        isActive={true}
      />
    )

    await waitFor(() => expect(screen.getAllByText('Folder Race').length).toBeGreaterThan(0))
    // Open folder dialog -> fails -> error dialog shown
    fireEvent.click(document.querySelector('[data-action-area="watchlist"]')!)
    await waitFor(() => expect(document.querySelector('.item-folder-dialog')).not.toBeNull())

    // Press OK to retry, then immediately press Back (10009) to close dialog
    fireEvent.keyDown(document, { keyCode: 13 })
    fireEvent.keyDown(document, { keyCode: 10009 })
    await waitFor(() => expect(document.querySelector('.item-folder-dialog')).toBeNull())

    // Now retry resolves -> closed dialog MUST NOT pop back open!
    resolveRetryFolders([{ id: 1, title: 'Favs', count: 1, created: 0, updated: 0 }])
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(document.querySelector('.item-folder-dialog')).toBeNull()
  })

  it('#25 (#45): SearchScreen re-confirming an already-selected filter does not strand in-flight search in permanent loading', async () => {
    vi.useFakeTimers()
    vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([{ id: 'movie', title: 'Movies' }])
    let resolveSearch!: (res: kinopub.ItemsResponse) => void
    const searchSpy = vi.spyOn(kinopub, 'searchItems').mockImplementation(
      () => new Promise(resolve => { resolveSearch = resolve })
    )

    renderWithI18n(
      <SearchScreen onSelectItem={vi.fn()} onBack={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })

    const input = document.querySelector('.search-query-input') as HTMLInputElement
    fireEvent.input(input, { target: { value: 'aa' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(520) })
    expect(searchSpy).toHaveBeenCalledTimes(1)

    // Open field dropdown and re-select already-selected 'title' option via click
    const filterButtons = document.querySelectorAll('.search-filter-button')
    fireEvent.click(filterButtons[0])
    const firstOption = document.querySelector('.search-filter-option') as HTMLButtonElement
    fireEvent.click(firstOption)

    // Resolve in-flight search "aa" -> results MUST render and spinner MUST clear!
    resolveSearch({
      items: [makeMovie(1, 'AA Result')],
      pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByText('AA Result')).toBeDefined()
    expect(document.querySelector('.search-loading-indicator')).toBeNull()
  })

  it('#26 (#47): SeasonsScreen allows entering TVMaze upcoming schedule on middle season S2 via Right in both row and grid modes, and Back returns to S2E1', async () => {
    const futureDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
    const isoDate = futureDate.toISOString().slice(0, 10)
    const seriesWith3Seasons: kinopub.ItemDetails = {
      ...makeMovie(900, 'Middle Season Show'),
      type: 'serial',
      imdb: 123456,
      directors: [],
      actors: [],
      countries: [],
      genres: [],
      seasons: [
        { id: 1, number: 1, episodes: [{ id: 101, number: 1, title: 'S1E1', files: [], audios: [], watched: 1 }] },
        { id: 2, number: 2, episodes: [{ id: 201, number: 1, title: 'S2E1', files: [], audios: [], watched: 0 }] },
        { id: 3, number: 3, episodes: [{ id: 301, number: 1, title: 'S3E1', files: [], audios: [], watched: 0 }] }
      ]
    }
    vi.spyOn(kinopub, 'getItem').mockResolvedValue(seriesWith3Seasons)
    vi.spyOn(tvmaze, 'fetchTvMazeSchedule').mockResolvedValue({
      imdbId: 'tt0123456',
      showId: 99,
      fetchedAt: Date.now(),
      episodes: [{ season: 2, number: 2, name: 'S2 Future Ep', airdate: isoDate }]
    })

    const onPlay = vi.fn()
    renderWithI18n(
      <SeasonsScreen itemId={900} onBack={vi.fn()} onPlay={onPlay} onNavigateToMenu={vi.fn()} isActive={true} />
    )

    // Starts focused on S2E1 (continue target) and displays S2 upcoming schedule
    await waitFor(() => expect(screen.getByText('S2 Future Ep')).toBeDefined())

    // Press Right from S2E1 (last episode of middle season S2!) -> focuses upcoming schedule
    fireEvent.keyDown(document, { keyCode: 39 })
    await waitFor(() => {
      const row = document.querySelector('.seasons-upcoming-row')
      expect(row?.classList.contains('focused')).toBe(true)
    })

    // Press OK on upcoming -> shows notice, never calls onPlay
    fireEvent.keyDown(document, { keyCode: 13 })
    expect(onPlay).not.toHaveBeenCalled()

    // Press Back -> returns cleanly to S2E1 (upcoming no longer focused, still on S2!)
    fireEvent.keyDown(document, { keyCode: 10009 })
    await waitFor(() => {
      const row = document.querySelector('.seasons-upcoming-row')
      expect(row?.classList.contains('focused')).toBe(false)
    })
    fireEvent.keyDown(document, { keyCode: 13 })
    expect(onPlay).toHaveBeenCalledWith(900, 2, 1)

    // Also verify grid mode (seasons.length <= 2): Right from S1E1 (last episode of S1) enters schedule and Back returns to S1E1
    cleanup()
    onPlay.mockClear()
    const seriesGridMode: kinopub.ItemDetails = {
      ...seriesWith3Seasons,
      id: 901,
      seasons: [
        { id: 1, number: 1, episodes: [{ id: 101, number: 1, title: 'S1E1', files: [], audios: [], watched: 0 }] },
        { id: 2, number: 2, episodes: [{ id: 201, number: 1, title: 'S2E1', files: [], audios: [], watched: 0 }] }
      ]
    }
    vi.spyOn(kinopub, 'getItem').mockResolvedValue(seriesGridMode)
    vi.spyOn(tvmaze, 'fetchTvMazeSchedule').mockResolvedValue({
      imdbId: 'tt0123456',
      showId: 99,
      fetchedAt: Date.now(),
      episodes: [{ season: 1, number: 2, name: 'S1 Grid Upcoming', airdate: isoDate }]
    })

    renderWithI18n(
      <SeasonsScreen itemId={901} onBack={vi.fn()} onPlay={onPlay} onNavigateToMenu={vi.fn()} isActive={true} />
    )
    await waitFor(() => expect(screen.getByText('S1 Grid Upcoming')).toBeDefined())
    fireEvent.keyDown(document, { keyCode: 39 }) // Right from S1E1 -> enters upcoming schedule in grid mode
    await waitFor(() => {
      expect(document.querySelector('.seasons-upcoming-row')?.classList.contains('focused')).toBe(true)
    })
    fireEvent.keyDown(document, { keyCode: 10009 }) // Back -> returns to S1E1
    await waitFor(() => {
      expect(document.querySelector('.seasons-upcoming-row')?.classList.contains('focused')).toBe(false)
    })
    fireEvent.keyDown(document, { keyCode: 13 })
    expect(onPlay).toHaveBeenCalledWith(901, 1, 1)
  })

  it('#27 & #28 (#48/#50): BookmarksScreen pauses loadMore during delete and retries failed boundary GET before advancing to page 2', async () => {
    vi.spyOn(kinopub, 'getBookmarkFolders').mockResolvedValue([
      { id: 10, title: 'Watchlist', count: 3, created: 0, updated: 0 }
    ])
    let resolveDelete!: () => void
    const deleteSpy = vi.spyOn(kinopub, 'removeFromBookmark').mockImplementation(
      () => new Promise<void>(resolve => { resolveDelete = resolve })
    )
    const pagesRequested: number[] = []
    let page1Calls = 0
    vi.spyOn(kinopub, 'getBookmarkItems').mockImplementation(async (_folderId, page = 1) => {
      pagesRequested.push(page)
      if (page === 1) {
        page1Calls += 1
        if (page1Calls === 1) {
          return {
            items: [makeMovie(1, 'Film 1'), makeMovie(2, 'Film 2')],
            pagination: { current: 1, total: 2, totalItems: 3, perpage: 2 }
          }
        }
        if (page1Calls === 2) {
          throw new Error('503 boundary refresh failed')
        }
        return {
          items: [makeMovie(2, 'Film 2'), makeMovie(3, 'Film 3 Shifted')],
          pagination: { current: 1, total: 1, totalItems: 2, perpage: 2 }
        }
      }
      return {
        items: [makeMovie(4, 'Page 2 Item')],
        pagination: { current: 2, total: 2, totalItems: 3, perpage: 2 }
      }
    })

    renderWithI18n(
      <BookmarksScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
    )
    await waitFor(() => expect(screen.getByText('Watchlist')).toBeDefined())
    fireEvent.keyDown(document, { keyCode: 13 }) // Open folder
    await waitFor(() => expect(screen.getByText('Film 1')).toBeDefined())

    // Press Red to delete Film 1, then press Down while delete POST is still pending!
    fireEvent.keyDown(document, { keyCode: 403 })
    fireEvent.keyDown(document, { keyCode: 40 })
    // loadMore MUST be paused while delete is in progress (no page 2 request!)
    expect(pagesRequested).toEqual([1])

    // Resolve delete -> Film 1 disappears, boundary refresh page 1 fails with 503 -> Retry appears
    resolveDelete()
    await waitFor(() => {
      expect(screen.queryByText('Film 1')).toBeNull()
      expect(document.querySelector('.category-load-more-error')).not.toBeNull()
    })
    expect(pagesRequested).toEqual([1, 1])

    // Focus Retry via Down and press OK -> retries GET page 1 (NO repeat delete POST, NO skipping to page 2!)
    fireEvent.keyDown(document, { keyCode: 40 })
    fireEvent.keyDown(document, { keyCode: 13 })
    await waitFor(() => {
      expect(screen.getByText('Film 3 Shifted')).toBeDefined()
    })
    expect(pagesRequested).toEqual([1, 1, 1])
    expect(deleteSpy).toHaveBeenCalledTimes(1)
  })

  it('#29 (#49/#50): HistoryScreen preserves prior episode E9 on 503 recovery, offers GET Retry, and blocks concurrent loadMore during recovery', async () => {
    const deleteSpy = vi.spyOn(kinopub, 'clearHistoryForMedia').mockResolvedValue(undefined)
    let mode: 'initial' | 'fail_recovery' | 'delay_recovery' = 'initial'
    const recoveryPagesRequested: number[] = []
    let resolveDelayedRecovery!: (res: kinopub.HistoryResponse) => void

    const page1WithBothEpisodes = Array.from({ length: 24 }, (_, idx) => {
      if (idx === 0) return makeHistory(100, 'Silo', 1010, 1, 10)
      return makeHistory(200 + idx, `Series ${idx}`, 2000 + idx, 1, 1)
    })
    page1WithBothEpisodes.splice(1, 0, makeHistory(100, 'Silo', 1009, 1, 9))

    vi.spyOn(kinopub, 'getHistory').mockImplementation(async (page = 1) => {
      if (mode === 'initial') {
        return {
          items: page1WithBothEpisodes,
          pagination: { current: page, total: 4, totalItems: 100, perpage: 50 }
        }
      }
      recoveryPagesRequested.push(page)
      if (mode === 'fail_recovery') {
        throw new Error('503 recovery failed')
      }
      return new Promise<kinopub.HistoryResponse>(resolve => {
        resolveDelayedRecovery = resolve
      })
    })

    renderWithI18n(<HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getAllByText('See all').length).toBeGreaterThan(0))
    fireEvent.click(screen.getAllByText('See all')[0])
    await waitFor(() => expect(screen.getByText('Silo')).toBeDefined())

    // Delete E10 -> recovery GET fails with 503 -> Silo MUST NOT vanish (E9 surfaced from raw list) + Retry visible!
    mode = 'fail_recovery'
    fireEvent.keyDown(document, { keyCode: 403 })
    fireEvent.keyDown(document, { keyCode: 39 })
    fireEvent.keyDown(document, { keyCode: 13 })

    await waitFor(() => {
      expect(screen.getByText('Silo')).toBeDefined()
      expect(screen.getByText(/S1E9/)).toBeDefined()
      expect(document.querySelector('.category-load-more-error')).not.toBeNull()
    })

    // Retry recovery with a delayed page-1 GET and press Down 3 times -> MUST NOT fire pages 2-4 concurrently!
    recoveryPagesRequested.length = 0
    mode = 'delay_recovery'
    fireEvent.click(document.querySelector('.category-load-more-error .error-retry-button')!)
    await waitFor(() => expect(recoveryPagesRequested).toEqual([1]))

    fireEvent.keyDown(document, { keyCode: 40 })
    fireEvent.keyDown(document, { keyCode: 40 })
    fireEvent.keyDown(document, { keyCode: 40 })
    expect(recoveryPagesRequested).toEqual([1])

    resolveDelayedRecovery({
      items: page1WithBothEpisodes.filter(i => i.mediaId !== 1010),
      pagination: { current: 1, total: 1, totalItems: 24, perpage: 50 }
    })
    await waitFor(() => expect(document.querySelector('.category-load-more-error')).toBeNull())
    expect(screen.getByText('Silo')).toBeDefined()
    expect(deleteSpy).toHaveBeenCalledTimes(1)
  })

  it('#30 (#50): CategoryScreen filter error (503) on empty grid transfers OK control to ErrorState Retry instead of reopening filter', async () => {
    vi.spyOn(kinopub, 'getGenres').mockResolvedValue([{ id: 12, title: 'Sci-Fi', type: 'movie' }])
    vi.spyOn(kinopub, 'getCountries').mockResolvedValue([])
    vi.spyOn(kinopub, 'getSubtitleLanguages').mockResolvedValue([])
    let getItemsCalls = 0
    vi.spyOn(kinopub, 'getItems').mockImplementation(async () => {
      getItemsCalls += 1
      if (getItemsCalls === 1) {
        return { items: [], pagination: { current: 1, total: 1, totalItems: 0, perpage: 48 } }
      }
      if (getItemsCalls === 2) {
        throw new Error('503 Filter Failed')
      }
      return { items: [makeMovie(77, 'Recovered Sci-Fi')], pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 } }
    })

    renderWithI18n(
      <CategoryScreen categoryId="movies" title="Movies" onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
    )
    await waitFor(() => expect(getItemsCalls).toBe(1))

    // Up -> filter bar, OK -> open Genre dropdown, Down -> Sci-Fi, OK -> select Sci-Fi -> fails with 503
    fireEvent.keyDown(document, { keyCode: 38 })
    fireEvent.keyDown(document, { keyCode: 13 })
    fireEvent.keyDown(document, { keyCode: 40 })
    fireEvent.keyDown(document, { keyCode: 13 })

    await waitFor(() => {
      expect(getItemsCalls).toBe(2)
      expect(document.querySelector('.error-state')).not.toBeNull()
    })

    // Next OK MUST activate ErrorState Retry (3rd getItems call), NOT reopen genre dropdown!
    fireEvent.keyDown(document, { keyCode: 13 })
    await waitFor(() => {
      expect(getItemsCalls).toBe(3)
      expect(screen.getByText('Recovered Sci-Fi')).toBeDefined()
    })
  })

  it('#31 (#50): focusing CategoryScreen bottom pagination Retry scrolls button into container 1080p viewport and Up returns to grid', async () => {
    vi.spyOn(kinopub, 'getGenres').mockResolvedValue([])
    vi.spyOn(kinopub, 'getCountries').mockResolvedValue([])
    vi.spyOn(kinopub, 'getSubtitleLanguages').mockResolvedValue([])
    vi.spyOn(kinopub, 'getItems')
      .mockResolvedValueOnce({
        items: Array.from({ length: 12 }, (_, i) => makeMovie(i + 1)),
        pagination: { current: 1, total: 2, totalItems: 24, perpage: 12 }
      })
      .mockRejectedValueOnce(new Error('503 page 2'))

    renderWithI18n(
      <CategoryScreen categoryId="movies" title="Movies" onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
    )
    await waitFor(() => expect(screen.getByText('Movie 1')).toBeDefined())

    // Trigger page 2 failure via Down
    for (let i = 0; i < 6; i += 1) {
      fireEvent.keyDown(document, { keyCode: 40 })
    }
    await waitFor(() => expect(document.querySelector('.category-load-more-error .error-retry-button')).not.toBeNull())

    const scrollEl = document.querySelector('.category-scroll') as HTMLDivElement
    const retryBtn = document.querySelector('.category-load-more-error .error-retry-button') as HTMLButtonElement
    scrollEl.scrollTop = 3981
    vi.spyOn(scrollEl, 'getBoundingClientRect').mockReturnValue({
      top: 120, bottom: 1050, left: 0, right: 1920, width: 1920, height: 930, x: 0, y: 120, toJSON: () => ({})
    })
    vi.spyOn(retryBtn, 'getBoundingClientRect').mockReturnValue({
      top: 1068, bottom: 1110, left: 860, right: 1060, width: 200, height: 42, x: 860, y: 1068, toJSON: () => ({})
    })

    // Move focus to Retry footer button -> scrollTop MUST advance by >= 84px (1110 - (1050 - 24))
    fireEvent.keyDown(document, { keyCode: 40 })
    await waitFor(() => expect(retryBtn.classList.contains('focused')).toBe(true))
    expect(scrollEl.scrollTop).toBeGreaterThanOrEqual(3981 + 84)

    // Press Up -> focus leaves Retry button cleanly back to grid
    fireEvent.keyDown(document, { keyCode: 38 })
    await waitFor(() => expect(retryBtn.classList.contains('focused')).toBe(false))
  })

  it('#32 (#51): speedtest rejects HTML split across chunks ("<ht" + "ml><body>" + 80KB) with no Content-Type', async () => {
    const encoder = new TextEncoder()
    const payload = new Uint8Array(80_000).fill(0x41)

    global.fetch = vi.fn().mockImplementation(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('<ht'))
          controller.enqueue(encoder.encode('ml><body>Error page</body></html>'))
          controller.enqueue(payload)
          controller.close()
        }
      })
      return Promise.resolve(new Response(stream, { status: 200 }))
    })

    const results = await runSpeedtest([{ id: 1, label: 'Netherlands', selected: 1 }])
    expect(results).toHaveLength(1)
    expect(results[0].status).toBe('error')
    expect(results[0].speedMbps).toBeNull()
  })

  it('#33 (#52): SamsungPlaybackScreen HTML MP4 blocks duplicate retryAbort and invalidates entire attempt across hidden -> visible', async () => {
    vi.useFakeTimers()
    const issuedSignals: AbortSignal[] = []
    let resolveLinks!: (links: kinopub.MediaLinks) => void
    const getMediaLinksSpy = vi.spyOn(kinopub, 'getMediaLinks').mockImplementation((_mid, opts) => {
      if (opts?.signal) issuedSignals.push(opts.signal)
      return new Promise(resolve => { resolveLinks = resolve })
    })

    let hiddenFlag = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenFlag })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hiddenFlag ? 'hidden' : 'visible') })

    renderWithI18n(
      <SamsungPlaybackScreen
        url="https://cdn.test/video.mp4"
        title="MP4 Retry Guard"
        files={[{ quality: '1080p', url: { http: 'https://cdn.test/video.mp4' } }]}
        initialQuality="1080p"
        mediaId={777}
        onBack={vi.fn()}
      />
    )

    const video = document.querySelector('.player-video') as HTMLVideoElement
    expect(video).not.toBeNull()
    vi.spyOn(video, 'pause').mockImplementation(() => {})
    Object.defineProperty(video, 'error', { configurable: true, value: { code: 2 } })

    // Error #1 -> timer fires at 1.5s -> getMediaLinks pending
    fireEvent(video, new Event('error'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(getMediaLinksSpy).toHaveBeenCalledTimes(1)

    // Error #2 while retry #1 is still in flight -> MUST NOT leak un-aborted first controller!
    fireEvent(video, new Event('error'))
    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })

    // App goes hidden -> ALL issued signals MUST be aborted!
    hiddenFlag = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(issuedSignals.length).toBeGreaterThanOrEqual(1)
    expect(issuedSignals.every(sig => sig.aborted)).toBe(true)

    // Even if app returns visible BEFORE old promise resolves, invalidated attempt MUST NOT restart player!
    hiddenFlag = false
    document.dispatchEvent(new Event('visibilitychange'))
    resolveLinks({
      files: [{ quality: '1080p', url: { http: 'https://cdn.test/new.mp4' } }],
      subtitles: []
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    const latestVideo = document.querySelector('.player-video') as HTMLVideoElement
    expect(latestVideo.getAttribute('src')).toBe('https://cdn.test/video.mp4')
  })
})
