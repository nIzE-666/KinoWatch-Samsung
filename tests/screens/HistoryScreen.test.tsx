import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/preact'
import { h } from 'preact'
import { HistoryScreen } from '../../src/screens/HistoryScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'

vi.mock('../../src/api/kinopub', () => ({
  getHistory: vi.fn(),
  clearHistoryForItem: vi.fn(),
  clearHistoryForMedia: vi.fn(),
  cancelPendingMarkTimeForTarget: vi.fn(),
}))

function renderWithI18n(component: preact.ComponentChild) {
  return render(
    <I18nProvider>
      {component}
    </I18nProvider>
  )
}

function historyItem(overrides: Partial<kinopub.HistoryItem> & Pick<kinopub.HistoryItem, 'id' | 'title' | 'type'>): kinopub.HistoryItem {
  return {
    year: 2024,
    plot: '',
    posters: { small: '', medium: '', big: '' },
    rating: 8,
    imdbRating: 7.5,
    kinopoiskRating: 8.2,
    ratingPercentage: 0,
    quality: 0,
    views: 1000,
    watchedAt: 1700000000,
    ...overrides,
  }
}

function pageResult(items: kinopub.HistoryItem[], current = 1, total = 1) {
  return {
    items,
    pagination: { current, total, totalItems: items.length, perpage: 50 }
  }
}

describe('HistoryScreen', () => {
  const mockProps = {
    onSelectItem: vi.fn(),
    onNavigateToMenu: vi.fn(),
    isActive: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(kinopub.getHistory).mockResolvedValue(pageResult([]))
    vi.mocked(kinopub.clearHistoryForItem).mockResolvedValue(undefined)
    vi.mocked(kinopub.clearHistoryForMedia).mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
  })

  describe('loading state', () => {
    it('shows loading spinner initially', () => {
      vi.mocked(kinopub.getHistory).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<HistoryScreen {...mockProps} />)

      expect(document.querySelector('.spinner')).not.toBeNull()
    })

    it('shows title during loading', () => {
      vi.mocked(kinopub.getHistory).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<HistoryScreen {...mockProps} />)

      expect(screen.getByText('History')).toBeDefined()
    })
  })

  describe('content display', () => {
    it('fetches history on mount with pagination', async () => {
      renderWithI18n(<HistoryScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getHistory).toHaveBeenCalledWith(1, 50)
      })
    })

    it('shows no items message when history is empty', async () => {
      renderWithI18n(<HistoryScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.category-empty')).toBeDefined()
      })
    })

    it('dedupes series and shows See all when API has more pages', async () => {
      const items = [
        historyItem({
          id: 1,
          title: 'Silo',
          type: 'serial',
          episodeInfo: { season: 2, episode: 10, title: '' }
        }),
        historyItem({
          id: 1,
          title: 'Silo',
          type: 'serial',
          episodeInfo: { season: 2, episode: 9, title: '' },
          watchedAt: 1699999999
        }),
        historyItem({ id: 5, title: 'Click', type: 'movie' }),
      ]
      vi.mocked(kinopub.getHistory).mockImplementation(async (page = 1) => (
        page === 1 ? pageResult(items, 1, 20) : pageResult([], page, 20)
      ))

      renderWithI18n(<HistoryScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Series')).toBeDefined()
        expect(screen.getByText('Movies')).toBeDefined()
      })

      expect(document.querySelectorAll('.history-series-grid .movie-card').length).toBe(1)
      expect(document.querySelectorAll('.history-movies-grid .movie-card').length).toBe(1)
      expect(screen.getAllByText('See all').length).toBeGreaterThanOrEqual(1)
    })

    it('opens full series list from See all', async () => {
      const hubItems = [
        historyItem({ id: 1, title: 'Silo', type: 'serial' }),
        historyItem({ id: 5, title: 'Click', type: 'movie' }),
      ]
      const listItems = [
        historyItem({ id: 1, title: 'Silo', type: 'serial' }),
        historyItem({ id: 2, title: 'Friends', type: 'serial' }),
      ]
      vi.mocked(kinopub.getHistory).mockImplementation(async (page = 1) => {
        // Hub stops after HUB_MAX_PAGES while total stays high → See all stays visible.
        if (page === 1) return pageResult(hubItems, 1, 20)
        return pageResult(listItems, page, 20)
      })

      renderWithI18n(<HistoryScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getAllByText('See all').length).toBeGreaterThan(0)
      })

      fireEvent.click(screen.getAllByText('See all')[0])

      await waitFor(() => {
        expect(screen.getByText(/History · Series/)).toBeDefined()
      })
    })
  })

  describe('error handling', () => {
    it('handles API error gracefully', async () => {
      vi.mocked(kinopub.getHistory).mockRejectedValue(new Error('API Error'))

      renderWithI18n(<HistoryScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.category-screen')).toBeDefined()
      })
    })
  })

  describe('granular history clear confirmation', () => {
    it('opens confirmation on Red key with Cancel focused and clears single episode via mediaId or full title', async () => {
      const items = [
        historyItem({
          id: 10,
          mediaId: 901,
          title: 'Silo',
          type: 'serial',
          episodeInfo: { season: 1, episode: 2, title: '' }
        }),
        historyItem({
          id: 20,
          title: 'Solo Movie',
          type: 'movie'
        })
      ]
      vi.mocked(kinopub.getHistory).mockResolvedValue(pageResult(items, 1, 1))

      renderWithI18n(<HistoryScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Silo')).toBeDefined()
      })

      // Red key (403) opens confirmation dialog with Cancel focused (index 0).
      fireEvent.keyDown(document, { keyCode: 403 })
      await waitFor(() => {
        expect(document.querySelector('.history-dialog')).not.toBeNull()
      })
      const buttons = document.querySelectorAll('.history-dialog-button')
      expect(buttons).toHaveLength(3)
      expect(buttons[0].classList.contains('focused')).toBe(true)

      // Enter immediately cancels without calling API.
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(kinopub.clearHistoryForMedia).not.toHaveBeenCalled()
      expect(kinopub.clearHistoryForItem).not.toHaveBeenCalled()
      expect(document.querySelector('.history-dialog')).toBeNull()

      // Re-open, move Right to "This episode" (index 1) and confirm -> clearHistoryForMedia(901).
      fireEvent.keyDown(document, { keyCode: 403 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(kinopub.clearHistoryForMedia).toHaveBeenCalledWith(901, { itemId: 10, season: 1, video: 2 })
      })
    })

    it('reconciles focus from empty series section to movies after deleting the last series and uses 2-button dialog for movies', async () => {
      const items = [
        historyItem({
          id: 10,
          mediaId: 901,
          title: 'Only Series',
          type: 'serial',
          episodeInfo: { season: 1, episode: 1, title: '' }
        }),
        historyItem({
          id: 20,
          mediaId: 902,
          title: 'Solo Movie',
          type: 'movie'
        })
      ]
      vi.mocked(kinopub.getHistory).mockResolvedValue(pageResult(items, 1, 1))

      renderWithI18n(<HistoryScreen {...mockProps} />)
      await waitFor(() => {
        expect(screen.getByText('Only Series')).toBeDefined()
        expect(screen.getByText('Solo Movie')).toBeDefined()
      })

      // Delete the only series (Red -> Right -> Right -> Enter = clear full item)
      fireEvent.keyDown(document, { keyCode: 403 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })

      // Focus must automatically move to the remaining movie card instead of trapping on empty series.
      await waitFor(() => {
        expect(screen.queryByText('Only Series')).toBeNull()
        const focusedCard = document.querySelector('.history-movies-grid .movie-card.focused')
        expect(focusedCard).not.toBeNull()
      })

      // Pressing Red on the movie (even with mediaId=902, no episodeInfo) renders only 2 buttons: Cancel + Clear history.
      fireEvent.keyDown(document, { keyCode: 403 })
      await waitFor(() => {
        const buttons = document.querySelectorAll('.history-dialog-button')
        expect(buttons).toHaveLength(2)
        expect(buttons[0].classList.contains('focused')).toBe(true)
      })
    })
  })
})
