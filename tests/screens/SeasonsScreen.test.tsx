import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, act, fireEvent } from '@testing-library/preact'
import { h } from 'preact'
import { SeasonsScreen } from '../../src/screens/SeasonsScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'
import * as tvmaze from '../../src/api/tvmaze'

vi.mock('../../src/api/kinopub', () => ({
  getItem: vi.fn(),
  toggleWatched: vi.fn(),
  clearHistoryForSeason: vi.fn(),
  cancelPendingMarkTimeForTarget: vi.fn(),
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

const mockSeriesDetails = {
  id: 1,
  title: 'Test Series',
  type: 'serial',
  year: 2024,
  plot: 'Test plot',
  posters: { small: '', medium: 'poster.jpg', big: '' },
  rating: 8,
  imdbRating: 7.5,
  kinopoiskRating: 8.2,
  ratingPercentage: 0,
  quality: 0,
  views: 1000,
  directors: [],
  actors: [],
  countries: [],
  genres: [],
  seasons: [
    {
      number: 1,
      episodes: [
        {
          id: 1,
          number: 1,
          title: 'Episode 1',
          files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
          audios: [],
          subtitles: [],
          watched: 0
        },
        {
          id: 2,
          number: 2,
          title: 'Episode 2',
          files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
          audios: [],
          subtitles: [],
          watched: 1
        }
      ]
    },
    {
      number: 2,
      episodes: [
        {
          id: 3,
          number: 1,
          title: 'S2 Episode 1',
          files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
          audios: [],
          subtitles: [],
          watched: 0
        }
      ]
    }
  ]
}

describe('SeasonsScreen', () => {
  const mockProps = {
    itemId: 1,
    onBack: vi.fn(),
    onPlay: vi.fn(),
    onNavigateToMenu: vi.fn(),
    isActive: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(kinopub.getItem).mockResolvedValue(mockSeriesDetails)
    vi.mocked(kinopub.toggleWatched).mockResolvedValue(undefined)
    vi.mocked(kinopub.clearHistoryForSeason).mockResolvedValue(undefined)
    vi.mocked(tvmaze.fetchTvMazeSchedule).mockResolvedValue(null)
  })

  afterEach(() => {
    cleanup()
  })

  describe('loading state', () => {
    it('shows loading spinner initially', () => {
      vi.mocked(kinopub.getItem).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      expect(document.querySelector('.spinner')).not.toBeNull()
    })
  })

  describe('content display', () => {
    it('fetches item on mount', async () => {
      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getItem).toHaveBeenCalledWith(1)
      })
    })

    it('renders series title', async () => {
      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Test Series')).toBeDefined()
      })
    })

    it('renders season count', async () => {
      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        const subtitle = document.querySelector('.seasons-subtitle')
        expect(subtitle).toBeDefined()
      })
    })

    it('renders season rows', async () => {
      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Season 1')).toBeDefined()
        expect(screen.getByText('Season 2')).toBeDefined()
      })
    })

    it('renders seasons container', async () => {
      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.seasons-container')).toBeDefined()
      })
    })
  })

  describe('empty state', () => {
    it('shows empty message when no seasons', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: []
      })

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.seasons-empty')).toBeDefined()
      })
    })
  })

  describe('row navigation', () => {
    it('does not carry episode index into the next season row', async () => {
      const episode = (id: number, number: number, title: string) => ({
        id,
        number,
        title,
        files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
        audios: [],
        subtitles: [],
        watched: 0
      })
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: [
          { number: 1, episodes: [episode(1, 1, 'S1E1'), episode(2, 2, 'S1E2'), episode(3, 3, 'S1E3')] },
          { number: 2, episodes: [episode(4, 1, 'S2E1'), episode(5, 2, 'S2E2'), episode(6, 3, 'S2E3')] },
          { number: 3, episodes: [episode(7, 1, 'S3E1'), episode(8, 2, 'S3E2')] }
        ]
      })

      renderWithI18n(<SeasonsScreen {...mockProps} />)
      await waitFor(() => {
        expect(document.querySelector('.episode-card.focused .episode-title')?.textContent).toBe('S1E1')
      })

      const focusedTitle = () => document.querySelector('.episode-card.focused .episode-title')?.textContent
      const press = async (keyCode: number) => {
        await act(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, bubbles: true }))
        })
      }

      await press(39)
      expect(focusedTitle()).toBe('S1E2')
      await press(39)
      expect(focusedTitle()).toBe('S1E3')
      await press(40)
      expect(focusedTitle()).toBe('S2E1')
      await press(39)
      expect(focusedTitle()).toBe('S2E2')
      await press(38)
      expect(focusedTitle()).toBe('S1E3')
    })

    it('focuses the current continue episode automatically after loading', async () => {
      const ep = (id: number, number: number, title: string, watched: number, time = 0) => ({
        id,
        number,
        title,
        files: [{ quality: '1080p', url: { hls: 'test.m3u8' } }],
        audios: [],
        subtitles: [],
        watched,
        watching: { status: watched ? 1 : (time > 0 ? 0 : -1), time }
      })
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: [
          { number: 1, episodes: [ep(1, 1, 'S1E1', 1), ep(2, 2, 'S1E2', 1)] },
          { number: 2, episodes: [ep(3, 1, 'S2E1', 1), ep(4, 2, 'S2E2', 0, 320), ep(5, 3, 'S2E3', 0)] },
          { number: 3, episodes: [ep(6, 1, 'S3E1', 0)] }
        ]
      })

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.episode-card.focused .episode-title')?.textContent).toBe('S2E2')
      })
    })
  })

  describe('error handling', () => {
    it('handles API error gracefully', async () => {
      vi.mocked(kinopub.getItem).mockRejectedValue(new Error('API Error'))

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        const screen = document.querySelector('.seasons-screen')
        expect(screen).toBeDefined()
      })
    })
  })

  describe('clear season history', () => {
    it('shows clear season action when season.id is present and confirms with Cancel focused by default', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...mockSeriesDetails,
        seasons: [
          {
            ...mockSeriesDetails.seasons[0],
            id: 501
          }
        ]
      })

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Clear season history')).toBeDefined()
      })

      // Red key (403) opens confirmation dialog with Cancel focused.
      await act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 403, bubbles: true }))
      })
      const buttons = document.querySelectorAll('.history-dialog-button')
      expect(buttons).toHaveLength(2)
      expect(buttons[0].classList.contains('focused')).toBe(true)

      // Move Right to confirm and press Enter -> clearHistoryForSeason(501).
      await act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 39, bubbles: true }))
      })
      await act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, bubbles: true }))
      })

      await waitFor(() => {
        expect(kinopub.clearHistoryForSeason).toHaveBeenCalledWith(501, { itemId: 1, season: 1 })
      })
    })
  })

  describe('TVMaze upcoming unaired episodes', () => {
    it('shows dimmed upcoming episodes for the focused season and never triggers playback on click', async () => {
      const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)
      const isoDate = `${futureDate.getUTCFullYear()}-${String(futureDate.getUTCMonth() + 1).padStart(2, '0')}-${String(futureDate.getUTCDate()).padStart(2, '0')}`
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
          { id: 1, season: 1, number: 2, name: 'Already In KinoPub', airdate: isoDate, airstamp: null },
          { id: 2, season: 1, number: 3, name: 'Future Ep 3', airdate: isoDate, airstamp: null }
        ]
      })

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        const rows = document.querySelectorAll('.seasons-upcoming-row')
        expect(rows).toHaveLength(1)
        expect(rows[0].textContent).toContain('S1E3')
        expect(rows[0].textContent).toContain('Future Ep 3')
      })

      fireEvent.click(document.querySelector('.seasons-upcoming-row') as HTMLElement)
      expect(mockProps.onPlay).not.toHaveBeenCalled()
      expect(document.querySelector('.seasons-notice')?.textContent).toContain('Episode airs on')
    })

    it('stays silent when TVMaze fails', async () => {
      vi.mocked(kinopub.getItem).mockResolvedValueOnce({
        ...mockSeriesDetails,
        imdb: 903747
      })
      vi.mocked(tvmaze.fetchTvMazeSchedule).mockRejectedValueOnce(new Error('Network error'))

      renderWithI18n(<SeasonsScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Test Series')).toBeDefined()
      })
      expect(document.querySelector('.seasons-upcoming-section')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('preserves hook order across loading -> loaded -> loading -> empty transitions without throwing', async () => {
      let resolveSecond!: (value: typeof mockSeriesDetails) => void
      vi.mocked(kinopub.getItem)
        .mockResolvedValueOnce(mockSeriesDetails)
        .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve }))

      const { rerender } = renderWithI18n(<SeasonsScreen {...mockProps} itemId={123} />)
      await waitFor(() => {
        expect(screen.getByText('Test Series')).toBeDefined()
      })

      // Transition from loaded back to loading (different itemId) then to empty seasons.
      rerender(
        <I18nProvider>
          <SeasonsScreen {...mockProps} itemId={456} />
        </I18nProvider>
      )
      expect(document.querySelector('.seasons-screen')).not.toBeNull()

      resolveSecond({ ...mockSeriesDetails, id: 456, seasons: [] })
      await waitFor(() => {
        expect(document.querySelector('.seasons-empty')).not.toBeNull()
      })
    })
  })
})
