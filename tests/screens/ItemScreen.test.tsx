import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/preact'
import { h } from 'preact'
import { ItemScreen } from '../../src/screens/ItemScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'
import * as tvmaze from '../../src/api/tvmaze'
import * as storage from '../../src/storage'

vi.mock('../../src/api/kinopub', () => ({
  getItem: vi.fn(),
  runWithRequestSignal: vi.fn((_signal: AbortSignal | undefined, fn: () => unknown) => fn()),
  getMediaLinks: vi.fn().mockResolvedValue({ files: [], subtitles: [] }),
  getSimilarItems: vi.fn(),
  getBookmarkFolders: vi.fn(),
  getItemFolders: vi.fn(),
  addToBookmark: vi.fn(),
  removeFromBookmark: vi.fn(),
  toggleWatchlist: vi.fn(),
  isItemInWatchlist: vi.fn(),
  getItemComments: vi.fn(),
  voteItem: vi.fn(),
  getItemTrailer: vi.fn(),
}))

vi.mock('../../src/storage', () => ({
  getLocalSettings: vi.fn(() => ({ defaultQuality: 'auto', playerType: 'native', language: 'en' })),
}))

vi.mock('../../src/api/tvmaze', async () => {
  const actual = await vi.importActual<typeof import('../../src/api/tvmaze')>('../../src/api/tvmaze')
  return {
    ...actual,
    fetchTvMazeSchedule: vi.fn(() => Promise.resolve(null))
  }
})

function renderWithI18n(component: preact.ComponentChild) {
  return render(
    <I18nProvider>
      {component}
    </I18nProvider>
  )
}

const mockMovieDetails = {
  id: 1,
  title: 'Test Movie',
  type: 'movie',
  year: 2024,
  plot: 'A test movie plot',
  posters: { small: '', medium: 'poster.jpg', big: '', wide: 'wide.jpg' },
  rating: 8,
  imdbRating: 7.5,
  kinopoiskRating: 8.2,
  ratingPercentage: 84,
  quality: 0,
  views: 1000,
  directors: [{ id: 1, name: 'Test Director' }],
  actors: [{ id: 1, name: 'Test Actor' }],
  countries: [{ id: 1, title: 'USA' }],
  genres: [{ id: 1, title: 'Action', type: 'movie' }],
  videos: [{
    id: 101,
    number: 1,
    title: 'Main',
    files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
    audios: [],
    subtitles: []
  }],
  duration: { average: 120, total: 120 },
}

const mockSeriesDetails = {
  ...mockMovieDetails,
  id: 2,
  title: 'Test Series',
  type: 'serial',
  seasons: [{
    number: 1,
    episodes: [{
      id: 1,
      number: 1,
      title: 'Episode 1',
      files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
      audios: [],
      subtitles: [],
      watched: 0
    }]
  }]
}

describe('ItemScreen', () => {
  const mockProps = {
    itemId: 1,
    onBack: vi.fn(),
    onPlay: vi.fn(),
    onPlayTrailer: vi.fn(),
    onSelectSeries: vi.fn(),
    onSelectItem: vi.fn(),
    onNavigateToMenu: vi.fn(),
    isActive: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom never loads images; the banner pre-decoder needs onload to fire.
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      decode() {
        return Promise.resolve()
      }
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0)
      }
    })
    // jsdom has no 2d context; the banner draw guards against a null context.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
    vi.mocked(kinopub.getItem).mockResolvedValue(mockMovieDetails)
    vi.mocked(kinopub.getMediaLinks).mockResolvedValue({ files: [], subtitles: [] })
    vi.mocked(kinopub.getSimilarItems).mockResolvedValue([])
    vi.mocked(kinopub.isItemInWatchlist).mockResolvedValue(false)
    vi.mocked(kinopub.getItemComments).mockResolvedValue([])
    vi.mocked(kinopub.voteItem).mockResolvedValue({ voted: true, alreadyVoted: false })
    vi.mocked(kinopub.getItemTrailer).mockResolvedValue(null)
    vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  describe('loading state', () => {
    it('shows loading spinner initially', () => {
      vi.mocked(kinopub.getItem).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<ItemScreen {...mockProps} />)

      expect(document.querySelector('.spinner')).not.toBeNull()
    })

    it('paints preview immediately without a full-screen spinner', () => {
      vi.mocked(kinopub.getItem).mockImplementation(() => new Promise(() => {}))
      const preview = {
        id: 1,
        title: 'Preview Movie',
        type: 'movie',
        year: 2024,
        plot: '',
        posters: { small: '', medium: 'preview.jpg', big: '', wide: '' },
        rating: 0,
        imdbRating: 0,
        kinopoiskRating: 0,
        ratingPercentage: 0,
        quality: 0,
        views: 0,
        genres: []
      }

      renderWithI18n(<ItemScreen {...mockProps} preview={preview} />)

      expect(document.querySelector('.loading-container .spinner')).toBeNull()
      expect(screen.getAllByText('Preview Movie').length).toBeGreaterThan(0)
      expect(document.querySelector('.item-banner-image')).toBeNull()
      expect(document.querySelector('.item-banner-loading .spinner')).not.toBeNull()
    })

    it('renders the card without waiting for supplemental media links', async () => {
      vi.mocked(kinopub.getMediaLinks).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getAllByText('Test Movie')).toHaveLength(2)
      })
      expect(document.querySelector('.loading-container .spinner')).toBeNull()
    })
  })

  describe('movie display', () => {
    it('picks 4K for Auto even when API lists 1080p first', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockMovieDetails,
        videos: [{
          ...mockMovieDetails.videos[0],
          files: [
            { quality: '1080p', url: { hls: '1080.m3u8' } },
            { quality: '2160p', url: { hls: '4k.m3u8' } },
            { quality: '720p', url: { hls: '720.m3u8' } }
          ]
        }]
      })

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.item-quality-badge')?.textContent).toBe('2160p')
      })
      fireEvent.click(screen.getByText('Play'))
      expect(mockProps.onPlay).toHaveBeenCalledWith(1, undefined, undefined, { quality: '2160p' })
    })

    it('fetches item on mount', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getItem).toHaveBeenCalledWith(1)
      })
    })

    it('renders item title', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getAllByText('Test Movie')).toHaveLength(2)
      })
    })

    it('renders item year', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('2024')).toBeDefined()
      })
    })

    it('renders item plot', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getAllByText('A test movie plot')).toHaveLength(2)
      })
    })

    it('localizes duration and item type', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('2 h')).toBeDefined()
        expect(screen.getByText('Movie')).toBeDefined()
      })
    })

    it('opens full information with Down and returns with Up', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => expect(screen.getByText('Full information')).toBeDefined())
      await waitFor(() => expect(kinopub.getMediaLinks).toHaveBeenCalled())

      fireEvent.keyDown(document, { keyCode: 40 })
      await waitFor(() => {
        expect(document.querySelector('.item-content')?.classList.contains('details-expanded')).toBe(true)
      })
      expect(document.querySelector('.item-details-page')?.getAttribute('aria-hidden')).toBe('false')

      fireEvent.keyDown(document, { keyCode: 38 })
      await waitFor(() => {
        expect(document.querySelector('.item-content')?.classList.contains('details-expanded')).toBe(false)
      })
    })

    it('opens full information with the Magic Remote wheel', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => expect(screen.getByText('Full information')).toBeDefined())
      await waitFor(() => expect(kinopub.getMediaLinks).toHaveBeenCalled())

      fireEvent.wheel(document, { deltaY: 120 })
      await waitFor(() => {
        expect(document.querySelector('.item-content')?.classList.contains('details-expanded')).toBe(true)
      })

      fireEvent.wheel(document, { deltaY: -120 })
      await waitFor(() => {
        expect(document.querySelector('.item-content')?.classList.contains('details-expanded')).toBe(false)
      })
    })

    it('shows the backdrop canvas only after the poster is preloaded', async () => {
      const { unmount } = renderWithI18n(<ItemScreen {...mockProps} />)

      let backdrop!: HTMLCanvasElement
      await waitFor(() => {
        backdrop = document.querySelector('.item-banner-image') as HTMLCanvasElement
        expect(backdrop).not.toBeNull()
        expect(backdrop.tagName).toBe('CANVAS')
        expect(backdrop.getAttribute('data-src')).toBe('wide.jpg')
      })

      unmount()
      expect(backdrop.width).toBe(0)
      expect(backdrop.height).toBe(0)
    })

    it('prefers the wide poster once the full item is loaded', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockMovieDetails,
        posters: {
          small: 'small.jpg',
          medium: 'medium.jpg',
          big: 'big.jpg',
          wide: 'wide.jpg'
        }
      })

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        const backdrop = document.querySelector('.item-banner-image') as HTMLCanvasElement
        expect(backdrop.getAttribute('data-src')).toBe('wide.jpg')
      })
    })

    it('keeps list preview posters out of the banner until wide arrives', async () => {
      let resolveItem!: (value: typeof mockMovieDetails) => void
      vi.mocked(kinopub.getItem).mockImplementation(
        () => new Promise(resolve => { resolveItem = resolve })
      )
      const preview = {
        id: 1,
        title: 'Preview Movie',
        type: 'movie',
        year: 2024,
        plot: '',
        posters: { small: '', medium: 'preview-medium.jpg', big: '', wide: '' },
        rating: 0,
        imdbRating: 0,
        kinopoiskRating: 0,
        ratingPercentage: 0,
        quality: 0,
        views: 0,
        genres: []
      }

      renderWithI18n(<ItemScreen {...mockProps} preview={preview} />)

      expect(document.querySelector('.item-banner-image')).toBeNull()
      expect(document.querySelector('.item-banner-loading .spinner')).not.toBeNull()

      resolveItem({
        ...mockMovieDetails,
        posters: {
          small: 'small.jpg',
          medium: 'medium.jpg',
          big: 'big.jpg',
          wide: 'wide.jpg'
        }
      })

      await waitFor(() => {
        expect(
          (document.querySelector('.item-banner-image') as HTMLCanvasElement).getAttribute('data-src')
        ).toBe('wide.jpg')
      })
      expect(document.querySelector('.item-banner-loading')).toBeNull()
    })

    it('does not fall back to medium when wide is missing', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockMovieDetails,
        posters: {
          small: 'small.jpg',
          medium: 'medium.jpg',
          big: 'big.jpg',
          wide: ''
        }
      })

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getAllByText('Test Movie').length).toBeGreaterThan(0)
      })
      expect(document.querySelector('.item-banner-image')).toBeNull()
    })

    it('renders play button for movies', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Play')).toBeDefined()
      })
    })

    it('renders bookmarks button', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Add to Bookmarks')).toBeDefined()
      })
    })

    it('renders genre tags', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Action')).toBeDefined()
      })
    })

    it('lets the user pick a movie version and plays that video', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockMovieDetails,
        subtype: 'multi',
        videos: [
          {
            id: 88,
            number: 1,
            title: 'Director\'s Cut',
            duration: 11763,
            files: [{ quality: '1080p', url: { hls: 'a.m3u8' } }],
            audios: [],
            watching: { time: 0, status: -1 }
          },
          {
            id: 89,
            number: 2,
            title: 'Theatrical',
            duration: 9768,
            files: [{ quality: '1080p', url: { hls: 'b.m3u8' } }],
            audios: [],
            watching: { time: 0, status: -1 }
          }
        ]
      })

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText("Director's Cut")).toBeDefined()
      })
      fireEvent.click(screen.getByText("Director's Cut"))
      fireEvent.click(screen.getByText('Theatrical'))
      fireEvent.click(screen.getByText('Play'))

      expect(mockProps.onPlay).toHaveBeenCalledWith(1, undefined, undefined, expect.objectContaining({ video: 2 }))
    })

    it('renders country, director, and cast in the main summary', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        const summaryDetails = document.querySelector('.item-summary-details')
        expect(summaryDetails?.textContent).toContain('Country:USA')
        expect(summaryDetails?.textContent).toContain('Director:Test Director')
        expect(summaryDetails?.textContent).toContain('Cast:Test Actor')
      })
    })

    it('uses a font-independent chevron for the full information indicator', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        const icon = document.querySelector('.item-scroll-hint-icon')
        expect(icon).not.toBeNull()
        expect(icon?.textContent).toBe('')
      })
    })
  })

  describe('series display', () => {
    it('renders start watching when nothing is watched', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue(mockSeriesDetails)

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)

      await waitFor(() => {
        expect(screen.getByText(/Start watching · S1E1/)).toBeDefined()
        expect(screen.getByText(/Seasons/)).toBeDefined()
      })
    })

    it('plays continue episode from the primary button', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: [{
          number: 2,
          episodes: [
            { id: 1, number: 1, title: 'E1', files: [], audios: [], watched: 1, watching: { status: 1 } },
            { id: 2, number: 5, title: 'E5', files: [], audios: [], watched: 0, watching: { status: 0, time: 10 } }
          ]
        }]
      })

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)

      await waitFor(() => {
        expect(screen.getByText(/Continue · S2E5/)).toBeDefined()
      })
      fireEvent.click(screen.getByText(/Continue · S2E5/))
      expect(mockProps.onPlay).toHaveBeenCalledWith(2, 2, 5, expect.any(Object))
      expect(kinopub.getMediaLinks).toHaveBeenCalledWith(2)
    })

    it('opens seasons when all episodes are watched', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: [{
          number: 1,
          watching: { status: 1 },
          episodes: [
            { id: 1, number: 1, title: 'E1', files: [], audios: [], watched: 1, watching: { status: 1 } }
          ]
        }]
      })

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)

      await waitFor(() => {
        expect(screen.getByText('All watched')).toBeDefined()
      })
      fireEvent.click(screen.getByText('All watched'))
      expect(mockProps.onSelectSeries).toHaveBeenCalledWith(2)
      expect(mockProps.onPlay).not.toHaveBeenCalled()
    })

    it('checks watchlist status for series', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue(mockSeriesDetails)

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)

      await waitFor(() => {
        expect(kinopub.isItemInWatchlist).toHaveBeenCalledWith(2)
      })
    })

    it('moves focus to genres instead of hidden qualitySelect when pressing Up on series Play button', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: [{
          number: 1,
          episodes: [{
            id: 1,
            number: 1,
            title: 'Episode 1',
            files: [
              { quality: '2160p', url: { hls: '4k.m3u8' } },
              { quality: '1080p', url: { hls: '1080.m3u8' } }
            ],
            audios: [],
            subtitles: [],
            watched: 0
          }]
        }]
      })

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)

      await waitFor(() => {
        expect(screen.getByText(/Start watching · S1E1/)).toBeDefined()
      })

      fireEvent.keyDown(document, { keyCode: 38 })

      await waitFor(() => {
        expect(document.querySelector('.item-dropdown-quality')).toBeNull()
        const focusedGenre = document.querySelector('.item-chip.focused')
        expect(focusedGenre?.textContent).toBe('Action')
      })
    })
  })

  describe('similar items', () => {
    it('does not fetch similar until details are opened', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Full information')).toBeDefined()
      })
      expect(kinopub.getSimilarItems).not.toHaveBeenCalled()
    })

    it('fetches similar items when details expand', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Full information')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Full information'))

      await waitFor(() => {
        expect(kinopub.getSimilarItems).toHaveBeenCalledWith(1)
      })
    })
  })

  describe('error handling', () => {
    it('shows error message on API failure', async () => {
      vi.mocked(kinopub.getItem).mockRejectedValue(new Error('API Error'))

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('API Error')).toBeDefined()
      })
    })

    it('keeps Back and Left active while loading or on error without preview', async () => {
      vi.mocked(kinopub.getItem).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<ItemScreen {...mockProps} />)

      fireEvent.keyDown(document, { keyCode: 461 })
      expect(mockProps.onBack).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(document, { keyCode: 37 })
      expect(mockProps.onNavigateToMenu).toHaveBeenCalledTimes(1)
    })
  })

  describe('ratings display', () => {
    it('shows KP rating when available', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        const ratingElement = document.querySelector('.item-rating-kp')
        expect(ratingElement).toBeDefined()
      })
    })

    it('shows IMDb rating when available', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        const ratingElement = document.querySelector('.item-rating-imdb')
        expect(ratingElement).toBeDefined()
      })
    })

    it('shows KinoPub rating from the same field as home cards', async () => {
      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        const ratingElement = document.querySelector('.item-rating-kinopub')
        expect(ratingElement?.textContent).toContain('84%')
        expect(ratingElement?.querySelector('.item-rating-icon')).not.toBeNull()
      })
    })
  })

  describe('Priority 2 features (comments, voting, trailer fallback, random episode, portraits)', () => {
    it('loads comments in modal and closes cleanly on Back restoring focus to Comments', async () => {
      vi.mocked(kinopub.getItemComments).mockResolvedValue([
        { id: 1, message: 'Brilliant cinema!', created: 1700000000, rating: 5, user: { name: 'Bob' } }
      ])

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Comments')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Comments'))

      await waitFor(() => {
        expect(document.querySelector('.item-comments-modal')).not.toBeNull()
        expect(screen.getByText('Bob')).toBeDefined()
        expect(screen.getByText('Brilliant cinema!')).toBeDefined()
      })

      fireEvent.keyDown(document, { keyCode: 10009 }) // Tizen Back
      await waitFor(() => {
        expect(document.querySelector('.item-comments-modal')).toBeNull()
      })
      expect(mockProps.onBack).not.toHaveBeenCalled()
      expect(screen.getByText('Comments').classList.contains('focused')).toBe(true)
    })

    it('submits 👍/👎 votes and displays feedback for voted and already-voted responses', async () => {
      vi.mocked(kinopub.voteItem)
        .mockResolvedValueOnce({ voted: true, alreadyVoted: false })
        .mockResolvedValueOnce({ voted: false, alreadyVoted: true })

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByLabelText('Like')).toBeDefined()
      })

      fireEvent.click(screen.getByLabelText('Like'))
      await waitFor(() => {
        expect(kinopub.voteItem).toHaveBeenCalledWith(1, true)
        expect(screen.getByText('Vote recorded')).toBeDefined()
      })

      fireEvent.click(screen.getByLabelText('Dislike'))
      await waitFor(() => {
        expect(kinopub.voteItem).toHaveBeenCalledWith(1, false)
        expect(screen.getByText('You have already voted')).toBeDefined()
      })
    })

    it('loads trailer via fallback /v1/items/trailer when item.trailer is missing', async () => {
      vi.mocked(kinopub.getItemTrailer).mockResolvedValue({
        id: 1,
        url: 'https://cdn.example/fallback-trailer.mp4'
      })

      renderWithI18n(<ItemScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getItemTrailer).toHaveBeenCalledWith(1, undefined)
        expect(screen.getByText('Trailer')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Trailer'))
      expect(mockProps.onPlayTrailer).toHaveBeenCalledWith(
        'https://cdn.example/fallback-trailer.mp4',
        'Test Movie - Trailer'
      )
    })

    it('shows Random episode button only for series with >= 2 episodes and plays a random episode', async () => {
      // Single-episode series must NOT render Random episode button.
      vi.mocked(kinopub.getItem).mockResolvedValueOnce(mockSeriesDetails)
      const { unmount } = renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)
      await waitFor(() => {
        expect(screen.getByText(/Seasons/)).toBeDefined()
      })
      expect(screen.queryByText('Random episode')).toBeNull()
      unmount()

      // Multi-episode series renders Random episode and plays an episode from seasons.
      vi.mocked(kinopub.getItem).mockResolvedValueOnce({
        ...mockSeriesDetails,
        seasons: [
          {
            number: 1,
            episodes: [
              { id: 1, number: 1, title: 'E1', files: [], audios: [], watched: 0 },
              { id: 2, number: 2, title: 'E2', files: [], audios: [], watched: 0 }
            ]
          },
          {
            number: 2,
            episodes: [
              { id: 3, number: 1, title: 'S2E1', files: [], audios: [], watched: 0 }
            ]
          }
        ]
      })

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)
      await waitFor(() => {
        expect(screen.getByText('Random episode')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Random episode'))
      expect(mockProps.onPlay).toHaveBeenCalledTimes(1)
      const [idArg, seasonArg, episodeArg] = mockProps.onPlay.mock.calls[0]
      expect(idArg).toBe(2)
      expect([1, 2]).toContain(seasonArg)
      expect([1, 2]).toContain(episodeArg)
    })

    it('respects showActorPortraits setting on ItemScreen', async () => {
      vi.mocked(storage.getLocalSettings).mockReturnValue({
        defaultQuality: 'auto',
        playerType: 'native',
        showContinueWatching: true,
        pinSideMenu: false,
        showActorPortraits: false
      })
      renderWithI18n(<ItemScreen {...mockProps} />)
      await waitFor(() => {
        expect(document.querySelector('.item-summary-details')).not.toBeNull()
      })
      expect(document.querySelectorAll('.item-actor-avatar-img')).toHaveLength(0)
    })
  })

  describe('TVMaze upcoming episode schedule', () => {
    it('shows upcoming episode badge for series with valid IMDb ID and stays silent on failure', async () => {
      const futureDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
      const isoDate = `${futureDate.getUTCFullYear()}-${String(futureDate.getUTCMonth() + 1).padStart(2, '0')}-${String(futureDate.getUTCDate()).padStart(2, '0')}`
      vi.mocked(storage.getLocalSettings).mockReturnValue({
        defaultQuality: 'auto',
        playerType: 'native',
        showContinueWatching: true,
        pinSideMenu: false,
        showEpisodeSchedule: true
      })
      vi.mocked(kinopub.getItem).mockResolvedValueOnce({
        ...mockSeriesDetails,
        imdb: 903747
      })
      vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValueOnce({
        imdbId: 'tt0903747',
        showId: 169,
        name: 'Test Series',
        status: 'Running',
        episodes: [
          { id: 9, season: 2, number: 5, name: 'Upcoming', airdate: isoDate, airstamp: null }
        ]
      })

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)

      await waitFor(() => {
        expect(tvmaze.fetchTvMazeSchedule).toHaveBeenCalledWith('tt0903747', expect.any(Object))
        const badge = document.querySelector('.item-next-episode-badge')
        expect(badge).not.toBeNull()
        expect(badge?.textContent).toContain('S2E5')
      })

      // Failure remains completely silent without breaking the item screen.
      cleanup()
      vi.mocked(kinopub.getItem).mockResolvedValueOnce({
        ...mockSeriesDetails,
        imdb: 903747
      })
      vi.mocked(tvmaze.fetchTvMazeSchedule).mockRejectedValueOnce(new Error('Offline'))

      renderWithI18n(<ItemScreen {...mockProps} itemId={2} />)
      await waitFor(() => {
        expect(screen.getAllByText('Test Series').length).toBeGreaterThan(0)
      })
      expect(document.querySelector('.item-next-episode-badge')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })
})
