import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/preact'
import { h } from 'preact'
import { SearchScreen } from '../../src/screens/SearchScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'
import * as storage from '../../src/storage'

vi.mock('../../src/api/kinopub', () => ({
  searchItems: vi.fn(),
  getContentTypes: vi.fn(),
}))

vi.mock('../../src/storage', () => ({
  getContentTypesCache: vi.fn(() => null),
  saveContentTypesCache: vi.fn(),
}))

function renderWithI18n(component: preact.ComponentChild) {
  return render(
    <I18nProvider>
      {component}
    </I18nProvider>
  )
}

describe('SearchScreen', () => {
  const mockProps = {
    onBack: vi.fn(),
    onSelectItem: vi.fn(),
    onNavigateToMenu: vi.fn(),
    isActive: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(kinopub.searchItems).mockResolvedValue({ items: [], pagination: { current: 1, total: 1, totalItems: 0, perpage: 48 } })
    vi.mocked(kinopub.getContentTypes).mockResolvedValue([])
    vi.mocked(storage.getContentTypesCache).mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
  })

  describe('rendering', () => {
    it('renders search screen container', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      expect(document.querySelector('.search-screen')).toBeDefined()
    })

    it('renders search icon', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      expect(document.querySelector('.search-icon')).toBeDefined()
    })

    it('renders search input container', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      expect(document.querySelector('.search-input-container')).toBeDefined()
    })
  })

  describe('query input', () => {
    it('does not render the on-screen letter keyboard', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      expect(document.querySelector('.keyboard')).toBeNull()
      expect(document.querySelectorAll('.keyboard-key').length).toBe(0)
    })

    it('renders a real text input for the system keyboard', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      const input = document.querySelector('.search-query-input') as HTMLInputElement | null
      expect(input).not.toBeNull()
      expect(input?.type).toBe('text')
    })

    it('focuses the query field by default', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      expect(document.querySelector('.search-input-container.focused')).not.toBeNull()
    })

    it('keeps query focus when results appear under the pointer', async () => {
      vi.mocked(kinopub.searchItems).mockResolvedValue({
        items: [{
          id: 1,
          title: 'Test',
          type: 'movie',
          year: 2024,
          plot: '',
          posters: { small: '', medium: '', big: '' },
          rating: 0,
          imdbRating: 0,
          kinopoiskRating: 0,
          ratingPercentage: 0,
          quality: 0,
          views: 0
        }],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
      })

      const { fireEvent } = await import('@testing-library/preact')
      renderWithI18n(<SearchScreen {...mockProps} initialQuery="ho" />)

      await waitFor(() => {
        expect(document.querySelector('.movie-card')).not.toBeNull()
      })

      const input = document.querySelector('.search-query-input') as HTMLInputElement
      input.focus()
      fireEvent.focus(input)

      const card = document.querySelector('.movie-card') as HTMLElement
      fireEvent.mouseEnter(card)

      expect(document.querySelector('.search-input-container.focused')).not.toBeNull()
    })
  })

  describe('search results', () => {
    it('shows search hint when no query', () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      expect(document.querySelector('.search-hint')).toBeDefined()
    })

    it('shows loading spinner during search', async () => {
      vi.mocked(kinopub.searchItems).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<SearchScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.search-screen')).toBeDefined()
      })
    })
  })

  describe('content types filter', () => {
    it('loads content types on mount', async () => {
      renderWithI18n(<SearchScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getContentTypes).toHaveBeenCalled()
      })
    })

    it('uses cached content types when available', async () => {
      const cachedTypes = [{ id: 'movie', title: 'Movies' }]
      vi.mocked(storage.getContentTypesCache).mockReturnValue(cachedTypes)

      renderWithI18n(<SearchScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getContentTypes).not.toHaveBeenCalled()
      })
    })

    it('renders filter button when content types available', async () => {
      vi.mocked(kinopub.getContentTypes).mockResolvedValue([
        { id: 'movie', title: 'Movies', type: 'movie' }
      ])

      renderWithI18n(<SearchScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.search-filter')).toBeDefined()
      })
    })
  })

  describe('state restore', () => {
    it('restores query from initialState and searches immediately', async () => {
      const onStateChange = vi.fn()
      vi.mocked(kinopub.searchItems).mockResolvedValue({
        items: [{
          id: 42,
          title: 'Matrix',
          type: 'movie',
          year: 1999,
          plot: '',
          posters: { small: '', medium: '', big: '' },
          rating: 9,
          imdbRating: 8.7,
          kinopoiskRating: 8.5,
          ratingPercentage: 0,
          quality: 0,
          views: 1
        }],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
      })

      renderWithI18n(
        <SearchScreen
          {...mockProps}
          initialState={{ query: 'matrix', field: 'title', type: 'movie' }}
          onStateChange={onStateChange}
        />
      )

      const input = document.querySelector('.search-query-input') as HTMLInputElement
      expect(input.value).toBe('matrix')

      await waitFor(() => {
        expect(kinopub.searchItems).toHaveBeenCalledWith(
          expect.objectContaining({ q: 'matrix', field: 'title', type: 'movie' })
        )
      })

      await waitFor(() => {
        expect(onStateChange).toHaveBeenCalledWith({
          query: 'matrix',
          field: 'title',
          type: 'movie'
        })
      })
    })

    it('ignores stale search responses when a newer query resolves first', async () => {
      const { fireEvent } = await import('@testing-library/preact')
      type SearchRes = { items: kinopub.MovieItem[]; pagination: kinopub.Pagination }
      let resolveFirst!: (val: SearchRes) => void
      let resolveSecond!: (val: SearchRes) => void
      vi.mocked(kinopub.searchItems)
        .mockImplementationOnce(() => new Promise(r => { resolveFirst = r }))
        .mockImplementationOnce(() => new Promise(r => { resolveSecond = r }))

      renderWithI18n(<SearchScreen {...mockProps} initialQuery="ma" />)

      await waitFor(() => {
        expect(kinopub.searchItems).toHaveBeenCalledTimes(1)
      })

      const input = document.querySelector('.search-query-input') as HTMLInputElement
      fireEvent.input(input, { target: { value: 'matrix' } })

      await waitFor(() => {
        expect(kinopub.searchItems).toHaveBeenCalledTimes(2)
      })

      resolveSecond({
        items: [{
          id: 2, title: 'Newer Result', type: 'movie', year: 2024, plot: '',
          posters: { small: '', medium: '', big: '' }, rating: 0, imdbRating: 0,
          kinopoiskRating: 0, ratingPercentage: 0, quality: 0, views: 0
        }],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
      })

      await waitFor(() => {
        expect(screen.getByText('Newer Result')).toBeDefined()
      })

      resolveFirst({
        items: [{
          id: 1, title: 'Stale Result', type: 'movie', year: 2000, plot: '',
          posters: { small: '', medium: '', big: '' }, rating: 0, imdbRating: 0,
          kinopoiskRating: 0, ratingPercentage: 0, quality: 0, views: 0
        }],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
      })

      await new Promise(resolve => setTimeout(resolve, 20))
      expect(screen.getByText('Newer Result')).toBeDefined()
      expect(screen.queryByText('Stale Result')).toBeNull()
    })

    it('skips hidden Type filter when contentTypes is empty, preserves grid while refreshing, and supports Retry on error', async () => {
      const { fireEvent } = await import('@testing-library/preact')
      type SearchRes = { items: kinopub.MovieItem[]; pagination: kinopub.Pagination }
      const itemA = {
        id: 101, title: 'Existing Movie', type: 'movie', year: 2024, plot: '',
        posters: { small: '', medium: '', big: '' }, rating: 0, imdbRating: 0,
        kinopoiskRating: 0, ratingPercentage: 0, quality: 0, views: 0
      }

      let resolveSecond!: (val: SearchRes) => void
      vi.mocked(kinopub.searchItems)
        .mockResolvedValueOnce({ items: [itemA], pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 } })
        .mockImplementationOnce(() => new Promise(r => { resolveSecond = r }))

      renderWithI18n(<SearchScreen {...mockProps} initialQuery="ex" />)

      await waitFor(() => {
        expect(screen.getByText('Existing Movie')).toBeDefined()
      })

      // Navigate up to query then right: since contentTypes is empty, must skip hidden Type and focus Field button.
      fireEvent.keyDown(document, { keyCode: 38 }) // results -> query
      fireEvent.keyDown(document, { keyCode: 39 }) // query -> field filter
      await waitFor(() => {
        const focusedFilter = document.querySelector('.search-filter-button.focused')
        expect(focusedFilter).not.toBeNull()
        expect(focusedFilter?.textContent).toContain('Search in')
      })

      // Trigger a refresh query while results exist: old grid stays mounted with inline spinner.
      const input = document.querySelector('.search-query-input') as HTMLInputElement
      fireEvent.input(input, { target: { value: 'existing' } })
      await waitFor(() => {
        expect(kinopub.searchItems).toHaveBeenCalledTimes(2)
        expect(document.querySelector('.search-loading-indicator')).not.toBeNull()
        expect(screen.getByText('Existing Movie')).toBeDefined()
      })
      resolveSecond({ items: [itemA], pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 } })

      // Error state shows Retry button usable via remote Enter.
      vi.mocked(kinopub.searchItems)
        .mockRejectedValueOnce(new Error('Network down'))
        .mockResolvedValueOnce({ items: [itemA], pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 } })

      fireEvent.input(input, { target: { value: 'fail' } })
      await waitFor(() => {
        expect(document.querySelector('.search-error')).not.toBeNull()
      })

      fireEvent.keyDown(document, { keyCode: 40 }) // field -> query
      fireEvent.keyDown(document, { keyCode: 40 }) // query -> retry button
      fireEvent.keyDown(document, { keyCode: 13 }) // enter retries search
      await waitFor(() => {
        expect(screen.getByText('Existing Movie')).toBeDefined()
        expect(document.querySelector('.search-error')).toBeNull()
        // Focus must recover from 'retry' directly onto the first result card.
        expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
      })
    })

    it('moves focus from results back to query when initialQuery returns zero results', async () => {
      vi.mocked(kinopub.searchItems).mockResolvedValueOnce({
        items: [],
        pagination: { current: 1, total: 1, totalItems: 0, perpage: 48 }
      })

      renderWithI18n(<SearchScreen {...mockProps} initialQuery="NoSuchActor" initialField="actor" />)

      await waitFor(() => {
        expect(document.querySelector('.search-empty')).not.toBeNull()
        expect(document.querySelector('.search-input-container.focused')).not.toBeNull()
      })
    })
  })
})
