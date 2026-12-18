import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { CollectionsScreen } from '../src/screens/CollectionsScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import { KEY_CODES } from '../src/hooks'
import * as kinopub from '../src/api/kinopub'
import type { Collection, HistoryItem, MovieItem } from '../src/api/kinopub'

vi.mock('../src/api/kinopub', async () => {
  const actual = await vi.importActual<typeof import('../src/api/kinopub')>('../src/api/kinopub')
  return {
    ...actual,
    getCollections: vi.fn(),
    getCollectionItems: vi.fn(),
    getHistory: vi.fn(),
    clearHistoryForItem: vi.fn(),
    clearHistoryForMedia: vi.fn()
  }
})

function renderWithI18n(ui: h.JSX.Element) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

function makeMovie(id: number, title: string): MovieItem {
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

function makeHistoryItem(id: number, type: 'movie' | 'serial', title: string): HistoryItem {
  return {
    ...makeMovie(id, title),
    type,
    watchedAt: 1700000000 - id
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

function fireKey(keyCode: number) {
  act(() => {
    fireEvent.keyDown(document, { keyCode })
  })
}

describe('Wave 3 Astra Round 2 Regressions — CollectionsScreen & HistoryScreen (#64)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  describe('Astra R2 #1 (#64): CollectionsScreen normal Down, yellow button, and Retry finish pendingScanOp', () => {
    it('completes pending A-Z sort when normal Down loads final page 7, resets focus to 0, and lets first Back navigate to menu', async () => {
      const onNavigateToMenu = vi.fn()
      vi.mocked(kinopub.getCollections).mockImplementation(async (page) => {
        const items: Collection[] = Array.from({ length: 4 }, (_, idx) => {
          const id = (page - 1) * 4 + idx + 1
          const title = page === 1
            ? `Zeta ${idx + 1}`
            : page === 7 && idx === 0
              ? 'AAAA First'
              : `Middle P${page}-${idx + 1}`
          return makeCollection(id, title)
        })
        return {
          items,
          pagination: { current: page, total: 7, perpage: 4, totalItems: 28 }
        }
      })

      const { container } = renderWithI18n(
        <CollectionsScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={onNavigateToMenu}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('Zeta 1')
      })

      // Trigger A–Z -> batch 1 loads pages 2..6 (6/7), keeping Zeta 1 first until complete.
      fireKey(KEY_CODES.RED)
      await waitFor(() => {
        expect(vi.mocked(kinopub.getCollections)).toHaveBeenCalledTimes(6)
        expect(container.querySelector('.collections-scan-bar')).not.toBeNull()
      })
      expect(container.querySelector('.collections-item-title')?.textContent).toBe('Zeta 1')

      // Scroll down via normal Down presses (NOT clicking scan bar Continue) until page 7 triggers!
      for (let step = 0; step < 10; step += 1) {
        fireKey(KEY_CODES.DOWN)
      }

      await waitFor(() => {
        expect(vi.mocked(kinopub.getCollections)).toHaveBeenCalledTimes(7)
        expect(container.querySelector('.collections-scan-bar')).toBeNull()
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('AAAA First')
      })

      // Focus reset cleanly to index 0 ('AAAA First').
      const focused = container.querySelector('.collections-item.focused .collections-item-title')
      expect(focused?.textContent).toBe('AAAA First')

      // pendingScanOp is cleared -> first Back immediately navigates to menu!
      fireKey(KEY_CODES.TIZEN_BACK)
      expect(onNavigateToMenu).toHaveBeenCalledTimes(1)
    })

    it('completes pending Shuffle when error Retry or Yellow page-jump loads the final page', async () => {
      const onNavigateToMenu = vi.fn()
      let failPage7Once = true
      vi.mocked(kinopub.getCollections).mockImplementation(async (page) => {
        if (page === 7 && failPage7Once) {
          failPage7Once = false
          throw new Error('Page 7 transient failure')
        }
        const items: Collection[] = Array.from({ length: 4 }, (_, idx) => {
          const id = (page - 1) * 4 + idx + 1
          return makeCollection(id, `Col ${String(id).padStart(2, '0')}`)
        })
        return {
          items,
          pagination: { current: page, total: 7, perpage: 4, totalItems: 28 }
        }
      })

      // Deterministic Math.random so shuffle produces a verifiable order change (not identical to original).
      vi.spyOn(Math, 'random').mockReturnValue(0)

      const { container } = renderWithI18n(
        <CollectionsScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={onNavigateToMenu}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelector('.collections-item-title')?.textContent).toBe('Col 01')
      })

      // Press Green (Shuffle) -> batch 1 loads pages 2..6 (6/7).
      fireKey(KEY_CODES.GREEN)
      await waitFor(() => {
        expect(vi.mocked(kinopub.getCollections)).toHaveBeenCalledTimes(6)
        expect(container.querySelector('.collections-scan-bar')).not.toBeNull()
      })

      // Yellow button page-jump triggers scan continuation -> page 7 fails once -> Retry button appears.
      for (let i = 0; i < 4; i += 1) fireKey(KEY_CODES.YELLOW)
      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error .error-retry-button')).not.toBeNull()
      })

      // Click bottom Retry button -> routes through pendingScanOp ('shuffle'), completes page 7 & shuffles!
      const retryBtn = container.querySelector('.category-load-more-error .error-retry-button') as HTMLButtonElement
      fireEvent.click(retryBtn)

      await waitFor(() => {
        expect(container.querySelector('.collections-scan-bar')).toBeNull()
        expect(container.querySelector('.category-load-more-error')).toBeNull()
        // With Math.random() === 0, Fisher-Yates rotates elements so index 0 is no longer 'Col 01'.
        expect(container.querySelector('.collections-item-title')?.textContent).not.toBe('Col 01')
      })

      // First Back navigates straight to menu (no dangling pendingScanOp).
      fireKey(KEY_CODES.TIZEN_BACK)
      expect(onNavigateToMenu).toHaveBeenCalledTimes(1)
    })
  })

  describe('Astra R2 #2 (#64): HistoryScreen one Load more click fetches <= 5 pages (never 9)', () => {
    it('stops at pages 6..9 (4 requests) after one Load more click when page 9 yields 12 movies at 6 columns', async () => {
      const requestedPages: number[] = []
      vi.mocked(kinopub.getHistory).mockImplementation(async (page) => {
        requestedPages.push(page)
        const items: HistoryItem[] = [makeHistoryItem(10000 + page, 'serial', `Series P${page}`)]
        if (page === 5) {
          items.push(makeHistoryItem(5001, 'movie', 'Movie P5'))
        } else if (page === 9) {
          for (let m = 0; m < 12; m += 1) {
            items.push(makeHistoryItem(9000 + m, 'movie', `Movie P9-${m + 1}`))
          }
        }
        return {
          items,
          pagination: { current: page, total: 110, perpage: 50, totalItems: 5500 }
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

      // Open full Movies list -> fetches pages 1..5 (1 movie on page 5), then pauses with Load more.
      fireEvent.click(allButtons[allButtons.length - 1])
      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error .error-retry-button')).not.toBeNull()
      })
      expect(requestedPages).toEqual([1, 2, 3, 4, 5])

      // Click Load more ONCE without moving focus -> fetches ONLY pages 6..9 (4 requests, NOT 6..14!).
      requestedPages.length = 0
      const loadMoreBtn = container.querySelector('.category-load-more-error .error-retry-button') as HTMLButtonElement
      fireEvent.click(loadMoreBtn)

      await waitFor(() => {
        expect(container.textContent).toContain('Movie P9-12')
      })
      // Let any stray auto-prefetch effects settle; MUST remain strictly 4 requests (pages 6..9)!
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(requestedPages).toEqual([6, 7, 8, 9])

      // Moving focus down explicitly is a new user action and fetches at most 5 more pages (10..14).
      requestedPages.length = 0
      fireKey(KEY_CODES.RIGHT)
      await waitFor(() => {
        expect(requestedPages).toEqual([10, 11, 12, 13, 14])
      })
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(requestedPages).toEqual([10, 11, 12, 13, 14])
    })
  })

  describe('Astra R2 #3 (#64): HistoryScreen Back during showEmptyRecoveryLoading preserves cursor 6 and shows progress', () => {
    it('shows scanProgress while empty recovery loads, cancels page 7 on Back keeping cursor 6, and resumes at page 7 on OK', async () => {
      let holdPage7 = true
      let resolveHeldPage7!: (val: { items: HistoryItem[]; pagination: { current: number; total: number; perpage: number; totalItems: number } }) => void
      const requestedPages: number[] = []
      const onNavigateToMenu = vi.fn()

      vi.mocked(kinopub.getHistory).mockImplementation((page) => {
        requestedPages.push(page)
        if (page === 7 && holdPage7) {
          return new Promise((resolve) => { resolveHeldPage7 = resolve })
        }
        const items: HistoryItem[] = [makeHistoryItem(20000 + page, 'serial', `Only Series P${page}`)]
        if (page === 7 && !holdPage7) {
          items.push(makeHistoryItem(7777, 'movie', 'Resumed Movie P7'))
        }
        return Promise.resolve({
          items,
          pagination: { current: page, total: 20, perpage: 50, totalItems: 1000 }
        })
      })

      const { container } = renderWithI18n(
        <HistoryScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={onNavigateToMenu}
          isActive={true}
        />
      )

      // Hub loads with series & movies-all? Wait: if hub sees 0 movies in pages 1..4, ensure hub shows movies-all or open via series/movies!
      // Provide 1 movie on hub page 1? No — Astra's repro has pages 1..6 all series on full list! Let's check hub button availability:
      // Actually in HistoryScreen, hub uses hubItems from pages 1..4 and sets moviesShowAll when hubApiHasMore === true!
      await waitFor(() => {
        expect(container.querySelectorAll('.history-see-all').length).toBeGreaterThanOrEqual(2)
      })
      const allButtons = Array.from(container.querySelectorAll('.history-see-all')) as HTMLButtonElement[]
      const moviesAllBtn = allButtons[allButtons.length - 1]
      requestedPages.length = 0

      // Open full Movies list -> pages 1..5 have 0 movies -> pauses with Load more focused.
      fireEvent.click(moviesAllBtn)
      await waitFor(() => {
        expect(requestedPages).toEqual([1, 2, 3, 4, 5])
        expect(container.querySelector('.category-load-more-error .error-retry-button.focused')).not.toBeNull()
      })

      // Press OK on Load more -> page 6 resolves (0 movies), page 7 stays held (showEmptyRecoveryLoading = true).
      fireKey(KEY_CODES.ENTER)
      await waitFor(() => {
        expect(requestedPages).toEqual([1, 2, 3, 4, 5, 6, 7])
        // Progress indicator MUST be visible during showEmptyRecoveryLoading!
        const status = container.querySelector('.category-loading-more[role="status"]')
        expect(status).not.toBeNull()
        expect(status?.textContent).toContain('(6/20)')
      })

      // Press Back while page 7 is held -> cancels scan without leaving Movies list, keeps cursor 6, focuses Load more!
      fireKey(KEY_CODES.TIZEN_BACK)
      await waitFor(() => {
        expect(container.querySelector('.category-load-more-error .error-retry-button.focused')).not.toBeNull()
      })
      expect(container.querySelector('.history-see-all')).toBeNull()

      // Late cancelled page 7 resolves -> ignored.
      act(() => {
        resolveHeldPage7({
          items: [makeHistoryItem(9999, 'movie', 'Stale Cancelled P7')],
          pagination: { current: 7, total: 20, perpage: 50, totalItems: 1000 }
        })
      })
      await new Promise(resolve => setTimeout(resolve, 15))
      expect(container.textContent).not.toContain('Stale Cancelled P7')

      // Press OK again -> MUST resume strictly at page 7 (NOT re-fetching 1..6)!
      holdPage7 = false
      requestedPages.length = 0
      fireKey(KEY_CODES.ENTER)
      await waitFor(() => {
        expect(container.textContent).toContain('Resumed Movie P7')
        // Wait for the 5-page resumed batch (pages 7..11) to finish so screen is idle.
        expect(container.querySelector('.category-load-more-error .error-retry-button')).not.toBeNull()
      })
      expect(requestedPages).toEqual([7, 8, 9, 10, 11])

      // Once idle, Back returns to History Hub!
      fireKey(KEY_CODES.TIZEN_BACK)
      await waitFor(() => {
        expect(container.querySelectorAll('.history-see-all').length).toBeGreaterThanOrEqual(2)
      })
    })
  })
})
