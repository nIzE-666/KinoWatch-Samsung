import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/preact'
import { renderHook } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { AuthScreen } from '../src/screens/AuthScreen'
import { SettingsScreen } from '../src/screens/SettingsScreen'
import { UserScreen } from '../src/screens/UserScreen'
import { useAuth } from '../src/hooks/useAuth'
import { App } from '../src/app'
import * as kinopub from '../src/api/kinopub'
import * as storage from '../src/storage'
import * as speedtest from '../src/api/speedtest'

vi.mock('../src/api/kinopub', async () => {
  const actual = await vi.importActual<typeof import('../src/api/kinopub')>('../src/api/kinopub')
  return {
    ...actual,
    requestDeviceCode: vi.fn(),
    pollForToken: vi.fn(),
    forceRefreshTokens: vi.fn(),
    registerDevice: vi.fn().mockResolvedValue(undefined),
    applyPreferredDeviceDefaultsOnce: vi.fn().mockResolvedValue(undefined),
    getContentTypes: vi.fn().mockResolvedValue([]),
    getItems: vi.fn(),
    getFreshItems: vi.fn(),
    getWatching: vi.fn(),
    getGenres: vi.fn().mockResolvedValue([]),
    getCountries: vi.fn().mockResolvedValue([]),
    getSubtitleLanguages: vi.fn().mockResolvedValue([]),
    getItem: vi.fn(),
    getMediaLinks: vi.fn(),
    getWatchingProgress: vi.fn(),
    getDeviceInfo: vi.fn(),
    getCachedDeviceInfo: vi.fn(() => null),
    updateDeviceSettings: vi.fn(),
    unlinkDevice: vi.fn(),
    getUser: vi.fn(),
    markTime: vi.fn().mockResolvedValue(undefined),
    flushPendingMarkTime: vi.fn().mockResolvedValue(undefined),
    cancelPendingMarkTime: vi.fn(),
    invalidatePlaybackLists: vi.fn(),
    setOnAuthError: vi.fn(),
    setLastGoodApiBase: vi.fn(),
    resetApiBaseState: vi.fn(),
    getSimilarItems: vi.fn().mockResolvedValue([]),
    isItemInWatchlist: vi.fn().mockResolvedValue(false),
    getItemComments: vi.fn().mockResolvedValue([]),
    getItemTrailer: vi.fn().mockResolvedValue(null),
  }
})

vi.mock('../src/api/speedtest', async () => {
  const actual = await vi.importActual<typeof import('../src/api/speedtest')>('../src/api/speedtest')
  return {
    ...actual,
    runSpeedtest: vi.fn()
  }
})

function renderWithI18n(component: preact.ComponentChild) {
  return render(<I18nProvider>{component}</I18nProvider>)
}

const sampleMovie: kinopub.MovieItem = {
  id: 55,
  title: 'Genre Test Film',
  type: 'movie',
  year: 2024,
  plot: 'Plot',
  posters: { small: '', medium: '', big: '', wide: '' },
  rating: 8,
  imdbRating: 7.8,
  kinopoiskRating: 8.1,
  ratingPercentage: 90,
  quality: 0,
  views: 100
}

describe('Wave 2 P1 (#26 preflight, #32, #34, #35, #36, #40): Auth, Settings, Unlink & App', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    storage.clearTokens()
    storage.clearAllPlaybackProgress()
    vi.mocked(kinopub.getItems).mockResolvedValue({
      items: [sampleMovie],
      pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
    })
    vi.mocked(kinopub.getFreshItems).mockResolvedValue({
      items: [sampleMovie],
      pagination: { current: 1, total: 1, totalItems: 1, perpage: 20 }
    })
    vi.mocked(kinopub.getWatching).mockResolvedValue([])
    vi.mocked(kinopub.getGenres).mockResolvedValue([{ id: 12, title: 'Sci-Fi', type: 'movie' }])
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    localStorage.clear()
    storage.clearTokens()
  })

  describe('#32 useAuth adaptive polling backoff & transient error resilience', () => {
    it('backs off on slow_down and 429 Retry-After, survives transient network errors, and completes login', async () => {
      vi.useFakeTimers()
      vi.mocked(kinopub.requestDeviceCode).mockResolvedValueOnce({
        code: 'dev-code-1',
        userCode: 'ABCD',
        verificationUri: 'https://kino.pub/device',
        expiresIn: 300,
        interval: 2
      })
      vi.mocked(kinopub.pollForToken)
        .mockImplementationOnce(async (_code, onDirective) => {
          onDirective?.({ kind: 'slow_down' })
          return null
        })
        .mockImplementationOnce(async (_code, onDirective) => {
          onDirective?.({ kind: 'rate_limited', retryAfterMs: 10000 })
          return null
        })
        .mockRejectedValueOnce(new TypeError('Temporary offline'))
        .mockResolvedValueOnce({
          accessToken: 'tok-ok',
          refreshToken: 'ref-ok',
          expiresIn: 3600
        })

      const { result } = renderHook(() => useAuth())

      await act(async () => {
        result.current.startAuth()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(result.current.userCode).toBe('ABCD')

      // Initial poll after 2s -> slow_down (+5s -> 7s)
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(kinopub.pollForToken).toHaveBeenCalledTimes(1)

      // Must NOT poll at +6s after slow_down; polls at +7s -> 429 Retry-After 10s
      await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
      expect(kinopub.pollForToken).toHaveBeenCalledTimes(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      expect(kinopub.pollForToken).toHaveBeenCalledTimes(2)

      // Honors 10s Retry-After -> transient TypeError must NOT fail auth flow!
      await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
      expect(kinopub.pollForToken).toHaveBeenCalledTimes(3)
      expect(result.current.error).toBeNull()
      expect(result.current.isAuthenticated).toBe(false)

      // Recovers on next poll (currentIntervalMs=10s + SLOW_DOWN_STEP_MS=5s = 15s) -> authorized!
      await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
      expect(kinopub.pollForToken).toHaveBeenCalledTimes(4)
      expect(result.current.isAuthenticated).toBe(true)
      expect(storage.getTokens()?.access).toBe('tok-ok')
    })
  })

  describe('#34 AuthScreen custom API mirror reset on error', () => {
    it('offers D-pad-focusable Reset to default API address when custom mirror fails on AuthScreen', async () => {
      storage.saveLocalSettings({ apiBaseUrl: 'https://broken-mirror.example' })
      vi.mocked(kinopub.requestDeviceCode)
        .mockRejectedValueOnce(new Error('Mirror unreachable'))
        .mockResolvedValueOnce({
          code: 'ok-code',
          userCode: '9999',
          verificationUri: 'https://kino.pub/device',
          expiresIn: 300,
          interval: 5
        })
      vi.mocked(kinopub.pollForToken).mockResolvedValue(null)

      renderWithI18n(<AuthScreen onAuthenticated={vi.fn()} />)

      await waitFor(() => {
        expect(document.querySelector('.auth-reset-mirror-button')).not.toBeNull()
      })

      // Move Down to Reset mirror button and press Enter
      fireEvent.keyDown(document, { keyCode: 40 })
      await waitFor(() => {
        expect(document.querySelector('.auth-reset-mirror-button.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: 13 })

      await waitFor(() => {
        expect(storage.getLocalSettings().apiBaseUrl).toBeUndefined()
        expect(kinopub.resetApiBaseState).toHaveBeenCalled()
        expect(screen.getByText('9999')).toBeDefined()
      })
    })
  })

  describe('#35 SettingsScreen waits for confirmation & rolls back on error', () => {
    const mockDevice: kinopub.DeviceInfo = {
      id: 77,
      title: 'Samsung TV',
      hardware: 'Tizen',
      software: '5.5',
      settings: {
        supportSsl: true,
        supportHevc: true,
        supportHdr: false,
        support4k: true,
        mixedPlaylist: false,
        serverLocation: [
          { id: 1, label: 'Netherlands', selected: 1 },
          { id: 2, label: 'Germany', selected: 0 }
        ],
        streamingType: [{ id: 1, label: 'HLS', selected: 1 }]
      }
    }

    it('waits for updateDeviceSettings POST before showing Server updated and rolls back on failure', async () => {
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValue(mockDevice)
      vi.mocked(speedtest.runSpeedtest).mockImplementation(async (_servers, opts) => {
        const results: speedtest.SpeedtestResult[] = [
          { serverId: 1, label: 'Netherlands', region: 'nl', status: 'done', latencyMs: 40, speedMbps: 25, bytesRead: 1_000_000 },
          { serverId: 2, label: 'Germany', region: 'de', status: 'done', latencyMs: 20, speedMbps: 95, bytesRead: 1_000_000 }
        ]
        results.forEach((r, idx) => opts?.onProgress?.(r, idx, results.length))
        return results
      })

      let rejectPost!: (err: Error) => void
      vi.mocked(kinopub.updateDeviceSettings).mockImplementationOnce(() => new Promise((_res, rej) => {
        rejectPost = rej
      }))

      renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)

      await waitFor(() => {
        expect(screen.getByText('Server Speedtest')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Server Speedtest'))
      await waitFor(() => {
        expect(screen.getByText(/95\.0 Mbps/)).toBeDefined()
        const retestBtn = document.querySelector('.settings-modal-button') as HTMLButtonElement | null
        expect(retestBtn?.disabled).toBe(false)
      })

      // Select Germany (id 2) -> POST is still pending; success message MUST NOT appear yet!
      fireEvent.click(screen.getByText(/95\.0 Mbps/))
      await waitFor(() => {
        expect(kinopub.updateDeviceSettings).toHaveBeenCalledWith(77, { serverLocation: 2 })
      })
      expect(screen.queryByText(/Server changed/)).toBeNull()

      // Reject POST -> UI rolls back to Netherlands and surfaces error alert!
      rejectPost(new Error('500 Server Error'))
      await waitFor(() => {
        expect(document.querySelector('[role="alert"]')).not.toBeNull()
        expect(screen.queryByText(/Server changed/)).toBeNull()
      })
      // Server value rolled back to Netherlands
      const serverRow = screen.getByText('Server').closest('.settings-item')
      expect(serverRow?.textContent).toContain('Netherlands')
    })

    it('serializes concurrent toggles of the same device setting without out-of-order stale state', async () => {
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValue(mockDevice)
      let resolveFirst!: () => void
      let resolveSecond!: () => void
      vi.mocked(kinopub.updateDeviceSettings)
        .mockImplementationOnce(() => new Promise<void>(res => { resolveFirst = res }))
        .mockImplementationOnce(() => new Promise<void>(res => { resolveSecond = res }))

      renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)

      await waitFor(() => {
        expect(screen.getByText('4K Support')).toBeDefined()
      })

      const row4k = screen.getByText('4K Support').closest('.settings-item')!
      // Rapidly toggle 4K Support twice: true -> false -> true
      fireEvent.click(row4k)
      fireEvent.click(row4k)

      // Only the first request should be sent immediately; second waits in per-setting queue!
      await waitFor(() => {
        expect(kinopub.updateDeviceSettings).toHaveBeenCalledTimes(1)
      })
      expect(kinopub.updateDeviceSettings).toHaveBeenNthCalledWith(1, 77, { support4k: 0 })

      resolveFirst()
      await waitFor(() => {
        expect(kinopub.updateDeviceSettings).toHaveBeenCalledTimes(2)
      })
      expect(kinopub.updateDeviceSettings).toHaveBeenNthCalledWith(2, 77, { support4k: 1 })

      resolveSecond()
      await waitFor(() => {
        expect(row4k.textContent).toContain('On')
      })
    })
  })

  describe('#36 UserScreen honest unlink failure handling', () => {
    it('does not call onLogout on failed unlinkDevice; offers Retry unlink and Sign out locally only', async () => {
      vi.mocked(kinopub.getUser).mockResolvedValue({
        username: 'tester',
        regDate: 1700000000,
        subscription: { active: true, endTime: 1800000000, days: 30 }
      })
      vi.mocked(kinopub.unlinkDevice).mockRejectedValueOnce(new Error('Network down'))

      const onLogout = vi.fn()
      renderWithI18n(<UserScreen onNavigateToMenu={vi.fn()} onLogout={onLogout} isActive={true} />)

      await waitFor(() => {
        expect(screen.getByText('tester')).toBeDefined()
      })

      // Enter -> open confirm dialog -> Right -> Right (index 2 = Unlink & Sign Out) -> Enter
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => expect(document.querySelector('.user-dialog')).not.toBeNull())
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })

      await waitFor(() => {
        expect(kinopub.unlinkDevice).toHaveBeenCalledTimes(1)
        expect(document.querySelector('[role="alert"]')).not.toBeNull()
      })
      expect(onLogout).not.toHaveBeenCalled()

      // Navigate Right to "Sign out locally only" and confirm -> calls onLogout!
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(onLogout).toHaveBeenCalledTimes(1)
    })
  })

  describe('#26 App optional playback preflight bounded timeout fallback', () => {
    it('starts playback using local progress when getWatchingProgress and getDeviceInfo hang beyond 4000ms', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      storage.saveTokens({ access: 'acc', refresh: 'ref', expiresAt: Date.now() + 3600_000 })
      storage.saveLocalPlaybackProgress(55, 135, 1)

      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...sampleMovie,
        directors: [],
        actors: [],
        countries: [],
        genres: [],
        videos: [{
          id: 5501,
          number: 1,
          title: 'Main',
          files: [{ quality: '1080p', url: { hls: 'https://cdn.test/55.m3u8' } }],
          audios: [],
          subtitles: []
        }]
      })
      vi.mocked(kinopub.getMediaLinks).mockResolvedValue({
        files: [{ quality: '1080p', url: { hls: 'https://cdn.test/55.m3u8' } }],
        subtitles: []
      })
      // Hang optional preflight calls indefinitely!
      vi.mocked(kinopub.getWatchingProgress).mockImplementation(() => new Promise(() => {}))
      vi.mocked(kinopub.getDeviceInfo).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<App />)

      await waitFor(() => {
        expect(screen.getAllByText('Genre Test Film').length).toBeGreaterThan(0)
      })

      // Open item card and click Play
      fireEvent.click(screen.getAllByText('Genre Test Film')[0])
      await waitFor(() => {
        expect(screen.getByText('Play')).toBeDefined()
      })
      fireEvent.click(screen.getByText('Play'))

      // Advance past the 4000ms preflight timeout -> player mounts despite hung optional endpoints!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4200)
      })

      await waitFor(() => {
        const video = document.querySelector('.player-video') as HTMLVideoElement | null
        expect(video).not.toBeNull()
        expect(video?.src).toContain('https://cdn.test/55.m3u8')
      })
    })
  })

  describe('#40 genre navigation from ItemScreen back into already-mounted same CategoryScreen', () => {
    it('updates already-mounted Movies CategoryScreen when selecting a movie genre chip from ItemScreen', async () => {
      storage.saveTokens({ access: 'acc', refresh: 'ref', expiresAt: Date.now() + 3600_000 })
      storage.saveLocalSettings({ pinSideMenu: true })
      vi.mocked(kinopub.getItem).mockResolvedValue({
        ...sampleMovie,
        directors: [],
        actors: [],
        countries: [],
        genres: [{ id: 12, title: 'Sci-Fi', type: 'movie' }],
        videos: [{
          id: 5501,
          number: 1,
          title: 'Main',
          files: [{ quality: '1080p', url: { hls: 'https://cdn.test/55.m3u8' } }],
          audios: [],
          subtitles: []
        }]
      })
      vi.mocked(kinopub.getMediaLinks).mockResolvedValue({ files: [], subtitles: [] })

      renderWithI18n(<App />)

      // Navigate via side menu to Movies category
      await waitFor(() => {
        expect(screen.getByText('Movies')).toBeDefined()
      })
      fireEvent.click(screen.getByText('Movies'))
      await waitFor(() => {
        expect(document.querySelector('.category-screen')).not.toBeNull()
        expect(screen.getAllByText('Genre Test Film').length).toBeGreaterThan(0)
      })

      // Open Movie from Movies CategoryScreen (Movies stays mounted underneath!)
      fireEvent.click(screen.getAllByText('Genre Test Film')[0])
      await waitFor(() => {
        expect(screen.getByText('Sci-Fi')).toBeDefined()
      })

      vi.mocked(kinopub.getItems).mockClear()
      // Click genre chip "Sci-Fi" (id 12) -> returns to same mounted Movies CategoryScreen with genre: 12!
      fireEvent.click(screen.getByText('Sci-Fi'))

      await waitFor(() => {
        expect(kinopub.getItems).toHaveBeenCalledWith(expect.objectContaining({ type: 'movie', genre: 12 }))
      })
    })
  })
})
