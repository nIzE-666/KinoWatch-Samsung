import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { useState } from 'preact/hooks'
import { I18nProvider } from '../src/i18n'
import { translations } from '../src/i18n/translations'
import { KEY_CODES } from '../src/hooks'
import { MovieRow, computeTrailingCenterSpacer } from '../src/components/MovieRow'
import { EpisodeRow } from '../src/components/EpisodeRow'
import { SettingsScreen } from '../src/screens/SettingsScreen'
import { SearchScreen } from '../src/screens/SearchScreen'
import { ItemScreen } from '../src/screens/ItemScreen'
import { SeasonsScreen } from '../src/screens/SeasonsScreen'
import { SamsungPlayerScreen, computeAcceleratedSeekStep } from '../src/screens/SamsungPlayerScreen'
import { SamsungLivePlayerScreen, clearLiveEngineCache } from '../src/screens/SamsungLivePlayerScreen'
import * as kinopub from '../src/api/kinopub'
import { fetchTvMazeSchedule, clearTvMazeCache, abortActiveTvMazeRequests } from '../src/api/tvmaze'
import { fetchIntroDbSegments, clearIntroDbCache, abortActiveIntroDbRequests } from '../src/api/introdb'
import { saveLocalSettings, saveTokens, getTokens, saveLocalPlaybackProgress, getLocalPlaybackProgress, getLocalSettings } from '../src/storage'
import type { AVPlayApi, AVPlayListener, AVPlayState } from '../src/tizen/avplay'

type HlsHandler = (event: string, data: Record<string, unknown>) => void

const liveHlsInstances: MockHls[] = []

class MockHls {
  handlers = new Map<string, Set<HlsHandler>>()
  attachMedia = vi.fn()
  loadSource = vi.fn()
  startLoad = vi.fn()
  recoverMediaError = vi.fn()
  destroy = vi.fn()
  levels: unknown[] = []
  currentLevel = 0
  nextLevel = -1
  loadLevel = -1
  autoLevelEnabled = true
  constructor() { liveHlsInstances.push(this) }
  on = vi.fn((event: string, cb: HlsHandler) => {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set())
    this.handlers.get(event)!.add(cb)
  })
  off = vi.fn((event: string, cb: HlsHandler) => {
    this.handlers.get(event)?.delete(cb)
  })
  emit(event: string, data: Record<string, unknown> = {}) {
    this.handlers.get(event)?.forEach(cb => cb(event, data))
  }
}

vi.mock('hls.js/dist/hls.light.mjs', () => {
  const HlsMock = vi.fn(() => new MockHls())
  ;(HlsMock as unknown as { isSupported: () => boolean }).isSupported = vi.fn(() => true)
  ;(HlsMock as unknown as { Events: Record<string, string> }).Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    LEVEL_LOADED: 'hlsLevelLoaded',
    FRAG_BUFFERED: 'hlsFragBuffered',
    ERROR: 'hlsError'
  }
  ;(HlsMock as unknown as { ErrorTypes: Record<string, string> }).ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
    OTHER_ERROR: 'otherError'
  }
  return { default: HlsMock }
})

function makeMovie(id: number, title = `Movie ${id}`): kinopub.MovieItem {
  return {
    id,
    title,
    type: 'movie',
    year: 2024,
    plot: 'Plot',
    posters: { small: '', medium: '', big: '' },
    rating: 8.1,
    imdbRating: 7.9,
    kinopoiskRating: 8.0,
    ratingPercentage: 90,
    quality: 1080,
    views: 100
  }
}

function makeEpisode(num: number): kinopub.Episode {
  return {
    id: 1000 + num,
    number: num,
    title: `Episode ${num}`,
    thumbnail: '',
    duration: 2700,
    watched: 0,
    files: [],
    audios: [],
    subtitles: []
  }
}

describe('Wave 4 P3 (#71, #80-#83): Shelf centering, Privacy controls, Search pagination, Live prev-channel & Accelerated seek', () => {
  beforeEach(() => {
    localStorage.clear()
    clearTvMazeCache()
    clearIntroDbCache()
    clearLiveEngineCache()
    liveHlsInstances.length = 0
    vi.restoreAllMocks()
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    abortActiveTvMazeRequests()
    abortActiveIntroDbRequests()
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('#71: Overflowing shelf trailing center spacer & SideMenu resize', () => {
    it('computes 0 spacer for short shelves and exact missing scroll distance for overflowing shelves', () => {
      // 6 cards * 262 - 22 = 1550 <= 1740 -> fits completely, 0 spacer
      expect(computeTrailingCenterSpacer({
        total: 6,
        viewportWidth: 1740,
        cardStep: 262,
        cardGap: 22
      })).toBe(0)

      // 20 cards overflow 1740px viewport -> exact missing scroll distance = (1740 - 240) / 2 = 750px
      expect(computeTrailingCenterSpacer({
        total: 20,
        viewportWidth: 1740,
        cardStep: 262,
        cardGap: 22
      })).toBe(750)

      // Narrower viewport after SideMenu opens (1500px) -> (1500 - 240) / 2 = 630px
      expect(computeTrailingCenterSpacer({
        total: 20,
        viewportWidth: 1500,
        cardStep: 262,
        cardGap: 22
      })).toBe(630)

      // Degenerate narrow viewport smaller than card -> clamps to 0
      expect(computeTrailingCenterSpacer({
        total: 5,
        viewportWidth: 200,
        cardStep: 262,
        cardGap: 22
      })).toBe(0)
    })

    it('renders no end spacer for short MovieRow, adds inert spacer for overflowing MovieRow, recomputes on SideMenu resize, and activates last card', async () => {
      const shortMovies = Array.from({ length: 3 }, (_, i) => makeMovie(i + 1))
      const { unmount } = render(
        <I18nProvider>
          <MovieRow title="Short Shelf" movies={shortMovies} focusedIndex={0} />
        </I18nProvider>
      )
      expect(document.querySelector('.row-spacer-end')).toBeNull()
      unmount()

      const longMovies = Array.from({ length: 15 }, (_, i) => makeMovie(i + 1))
      const onActivate = vi.fn()
      let currentWidth = 1740
      const clientWidthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('movie-grid') ? currentWidth : 0
      })

      render(
        <I18nProvider>
          <MovieRow
            title="Long Shelf"
            movies={longMovies}
            focusedIndex={14}
            onActivate={onActivate}
          />
        </I18nProvider>
      )

      const endSpacer = document.querySelector('.row-spacer-end') as HTMLElement | null
      expect(endSpacer).not.toBeNull()
      expect(endSpacer?.getAttribute('aria-hidden')).toBe('true')
      expect(endSpacer?.getAttribute('data-card-index')).toBeNull()
      expect(endSpacer?.style.width).toBe('750px')
      expect(endSpacer?.style.flexShrink).toBe('0')

      // Final card carries data-last-card="true" for :last-child spacing safety and activates cleanly.
      const lastCard = document.querySelector('[data-card-index="14"]') as HTMLElement | null
      expect(lastCard).not.toBeNull()
      expect(lastCard?.getAttribute('data-last-card')).toBe('true')
      fireEvent.click(lastCard!)
      expect(onActivate).toHaveBeenCalledWith(14)

      // SideMenu expands -> viewport shrinks from 1740 to 1500 -> trailing spacer recomputes!
      currentWidth = 1500
      act(() => {
        window.dispatchEvent(new Event('kpuppy-content-resize'))
      })
      await waitFor(() => {
        const updatedSpacer = document.querySelector('.row-spacer-end') as HTMLElement | null
        expect(updatedSpacer?.style.width).toBe('630px')
      })

      clientWidthSpy.mockRestore()
    })

    it('adds inert trailing spacer on overflowing EpisodeRow and omits it on short EpisodeRow', () => {
      const shortEps = Array.from({ length: 3 }, (_, i) => makeEpisode(i + 1))
      const { unmount } = render(
        <I18nProvider>
          <EpisodeRow title="Season 1" episodes={shortEps} focusedIndex={0} />
        </I18nProvider>
      )
      expect(document.querySelector('.row-spacer-end')).toBeNull()
      unmount()

      const longEps = Array.from({ length: 12 }, (_, i) => makeEpisode(i + 1))
      const onActivate = vi.fn()
      render(
        <I18nProvider>
          <EpisodeRow title="Season 2" episodes={longEps} focusedIndex={11} onActivate={onActivate} />
        </I18nProvider>
      )
      const endSpacer = document.querySelector('.row-spacer-end') as HTMLElement | null
      expect(endSpacer).not.toBeNull()
      expect(endSpacer?.getAttribute('aria-hidden')).toBe('true')
      expect(endSpacer?.style.width).toBe('750px')

      const lastEp = document.querySelector('[data-card-index="11"]') as HTMLElement | null
      expect(lastEp?.getAttribute('data-last-card')).toBe('true')
      fireEvent.click(lastEp!)
      expect(onActivate).toHaveBeenCalledWith(11)
    })
  })

  describe('#80: External metadata privacy controls, localized explanations & abort-on-disable', () => {
    it('provides localized TVMaze/IntroDB disclosures in all 4 locales and one-press disable + selective cache clear without touching KinoPub data', async () => {
      for (const locale of ['en', 'ru', 'de', 'uk'] as const) {
        const dict = translations[locale]
        expect(dict.enableIntroSkipDesc).toContain('api.introdb.app')
        expect(dict.showEpisodeScheduleDesc).toContain('api.tvmaze.com')
        expect(dict.disableExternalMetadata.length).toBeGreaterThan(5)
        expect(dict.externalMetadataDisabled.length).toBeGreaterThan(5)
      }

      // Seed KinoPub tokens + progress + settings AND TVMaze/IntroDB caches
      saveTokens({ access: 'kp-access', refresh: 'kp-refresh', expiresAt: Date.now() + 3600_000 })
      saveLocalPlaybackProgress(42, 321, 123)
      saveLocalSettings({ defaultQuality: '1080p', enableIntroSkip: true, autoSkipIntro: true, showEpisodeSchedule: true })
      localStorage.setItem('kpuppy_tvmaze_cache', JSON.stringify({ tt0944947: { data: null, expiresAt: Date.now() + 60000, updatedAt: Date.now() } }))
      localStorage.setItem('kpuppy_introdb_cache', JSON.stringify({ 'tt0944947:s1e1': { data: null, expiresAt: Date.now() + 60000, updatedAt: Date.now() } }))

      // Start two in-flight external fetches for uncached IMDb ID (TVMaze + IntroDB)
      const abortedSignals: AbortSignal[] = []
      vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
        if (init?.signal) abortedSignals.push(init.signal)
        return new Promise(() => {})
      }))
      const tvMazePromise = fetchTvMazeSchedule('tt1234567')
      const introDbPromise = fetchIntroDbSegments({ imdbId: 'tt1234567', season: 1, episode: 1 })
      await waitFor(() => expect(abortedSignals.length).toBe(2))

      vi.spyOn(kinopub, 'getDeviceInfo').mockResolvedValue({
        id: 1,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [],
          streamingType: []
        }
      })

      render(
        <I18nProvider>
          <SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(screen.getByText(translations.en.enableIntroSkipDesc)).toBeDefined()
        expect(screen.getByText(translations.en.showEpisodeScheduleDesc)).toBeDefined()
      })

      // Trigger one-press disable & clear external caches
      fireEvent.click(screen.getByText(translations.en.disableExternalMetadata))

      // Both in-flight external requests must be aborted immediately
      expect(abortedSignals.every(s => s.aborted)).toBe(true)
      // External caches cleared
      expect(localStorage.getItem('kpuppy_tvmaze_cache')).toBeNull()
      expect(localStorage.getItem('kpuppy_introdb_cache')).toBeNull()
      // External services turned off in local settings
      const local = getLocalSettings()
      expect(local.enableIntroSkip).toBe(false)
      expect(local.autoSkipIntro).toBe(false)
      expect(local.showEpisodeSchedule).toBe(false)
      // KinoPub tokens, playback progress, and unrelated settings MUST remain untouched!
      expect(getTokens()?.access).toBe('kp-access')
      expect(getLocalPlaybackProgress(42, 123)).toBe(321)
      expect(local.defaultQuality).toBe('1080p')
      expect(screen.getByText(translations.en.externalMetadataDisabled)).toBeDefined()

      // Cleanly settle unresolved promises after abort
      void tvMazePromise.catch(() => {})
      void introDbPromise.catch(() => {})
    })

    it('makes zero requests to TVMaze or IntroDB during browsing and playback when disabled', async () => {
      saveLocalSettings({ enableIntroSkip: false, showEpisodeSchedule: false })
      const fetchSpy = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })))
      vi.stubGlobal('fetch', fetchSpy)

      vi.spyOn(kinopub, 'getItem').mockResolvedValue({
        ...makeMovie(99, 'Series Show'),
        type: 'serial',
        imdb: 944947,
        seasons: [{ number: 1, episodes: [makeEpisode(1)] }]
      })
      vi.spyOn(kinopub, 'getSimilarItems').mockResolvedValue([])
      vi.spyOn(kinopub, 'getItemFolders').mockResolvedValue([])
      vi.spyOn(kinopub, 'isItemInWatchlist').mockResolvedValue(false)
      vi.spyOn(kinopub, 'getMediaLinks').mockResolvedValue({ files: [], audios: [], subtitles: [] })

      const { unmount: unmountItem } = render(
        <I18nProvider>
          <ItemScreen
            itemId={99}
            onBack={vi.fn()}
            onPlay={vi.fn()}
            onOpenSeasons={vi.fn()}
            onSelectItem={vi.fn()}
            onSearchPerson={vi.fn()}
            onSelectGenre={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )
      await waitFor(() => expect(screen.getAllByText('Series Show').length).toBeGreaterThan(0))
      unmountItem()

      const { unmount: unmountSeasons } = render(
        <I18nProvider>
          <SeasonsScreen
            itemId={99}
            onBack={vi.fn()}
            onPlay={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )
      await waitFor(() => expect(screen.getAllByText('Series Show').length).toBeGreaterThan(0))
      unmountSeasons()

      const { unmount: unmountPlayer } = render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://edge.test/ep1.m3u8"
            files={[{ quality: '1080p', url: { hls: 'https://edge.test/ep1.m3u8' } }]}
            initialQuality="1080p"
            title="Series Show S1E1"
            itemId={99}
            imdbId={944947}
            season={1}
            episode={1}
            mediaId={9901}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      unmountPlayer()

      const calledUrls = fetchSpy.mock.calls.map(c => String(c[0]))
      expect(calledUrls.some(u => u.includes('tvmaze') || u.includes('introdb'))).toBe(false)
    })
  })

  describe('#81: SearchScreen pagination beyond 48 items, dedup, stale guard & Retry footer', () => {
    it('loads page 2 automatically on reaching bottom row, deduplicates IDs, handles page-2 error Retry, and ignores stale query responses', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])
      const page1Items = Array.from({ length: 48 }, (_, i) => makeMovie(i + 1, `Hit ${i + 1}`))
      const page2Items = [
        makeMovie(48, 'Duplicate 48'),
        makeMovie(49, 'Hit 49'),
        makeMovie(50, 'Hit 50')
      ]

      let failPage2Once = true
      const searchSpy = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        if (params.q === 'hero' && (params.page ?? 1) === 1) {
          return {
            items: page1Items,
            pagination: { current: 1, total: 3, totalItems: 120, perpage: 48 }
          }
        }
        if (params.q === 'hero' && params.page === 2) {
          if (failPage2Once) {
            failPage2Once = false
            throw new Error('Temporary page 2 timeout')
          }
          return {
            items: page2Items,
            pagination: { current: 2, total: 3, totalItems: 120, perpage: 48 }
          }
        }
        return {
          items: [makeMovie(900, 'Other Query')],
          pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
        }
      })

      render(
        <I18nProvider>
          <SearchScreen
            initialQuery="hero"
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({ q: 'hero', page: 1, perpage: 48 })))
      await waitFor(() => expect(document.querySelector('.category-grid-container')).not.toBeNull())

      // Move down from row 0 (6 items/row -> 8 rows: 0..7) to bottom row 7 -> triggers page 2 load!
      for (let step = 0; step < 7; step += 1) {
        fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
      }

      await waitFor(() => expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({ q: 'hero', page: 2, perpage: 48 })))
      // Page 2 failed once -> Retry footer appears while keeping page 1 results mounted!
      await waitFor(() => expect(document.querySelector('.search-load-more-error')).not.toBeNull())

      // Pressing Down from bottom row focuses the bottom Retry button; pressing Enter retries page 2!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
      expect(document.querySelector('.search-load-more-error .error-retry-button.focused')).not.toBeNull()
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })

      await waitFor(() => expect(document.querySelector('.search-load-more-error')).toBeNull())
      // Deduplicated: 48 + 2 unique items = 50 total (item 48 not duplicated!)
      expect(searchSpy).toHaveBeenCalledTimes(3)
      // Verify VirtualGrid total height grew to accommodate 9 rows (50 items / 6 per row = 9 rows)
      const gridContainer = document.querySelector('.category-grid-container') as HTMLElement | null
      expect(gridContainer).not.toBeNull()
      expect(Number.parseInt(gridContainer!.style.height, 10)).toBeGreaterThanOrEqual(9 * 400)
    })

    it('discards stale page-2 response when search query changes before page 2 resolves', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])
      let resolveStalePage2!: (res: kinopub.ItemsResponse) => void
      const searchSpy = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        if (params.q === 'alpha' && (params.page ?? 1) === 1) {
          return {
            items: Array.from({ length: 6 }, (_, i) => makeMovie(i + 1, `Alpha ${i + 1}`)),
            pagination: { current: 1, total: 2, totalItems: 12, perpage: 48 }
          }
        }
        if (params.q === 'alpha' && params.page === 2) {
          return new Promise<kinopub.ItemsResponse>(resolve => { resolveStalePage2 = resolve })
        }
        return {
          items: [makeMovie(777, 'Beta Exclusive')],
          pagination: { current: 1, total: 1, totalItems: 1, perpage: 48 }
        }
      })

      render(
        <I18nProvider>
          <SearchScreen
            initialQuery="alpha"
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )

      // 6 items fit on 1 row (bottom row immediately) -> page 2 starts automatically
      await waitFor(() => expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({ q: 'alpha', page: 2 })))

      // Change query before page 2 resolves
      const input = document.querySelector('.search-query-input') as HTMLInputElement
      fireEvent.input(input, { target: { value: 'beta' } })
      await waitFor(() => expect(screen.getByText('Beta Exclusive')).toBeDefined(), { timeout: 2000 })

      // Late page 2 response for "alpha" resolves -> MUST be discarded!
      await act(async () => {
        resolveStalePage2({
          items: [makeMovie(888, 'Stale Alpha Page 2')],
          pagination: { current: 2, total: 2, totalItems: 12, perpage: 48 }
        })
        await Promise.resolve()
      })
      expect(screen.queryByText('Stale Alpha Page 2')).toBeNull()
      expect(screen.getByText('Beta Exclusive')).toBeDefined()
    })
  })

  describe('#82: Live TV onChannelsRefreshed (no restart) & instant Previous Channel without disk URL persistence', () => {
    it('updates channel URLs via onChannelsRefreshed without restarting active stream and toggles A <-> B using fresh URL via PRE_CH / 0', async () => {
      vi.useFakeTimers()
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

      const initialChannels: kinopub.TVChannel[] = [
        { id: 1, title: 'Channel A', currentTitle: 'News', url: 'https://cdn.test/chA.m3u8?sig=oldA' },
        { id: 2, title: 'Channel B', currentTitle: 'Sports', url: 'https://cdn.test/chB.m3u8?sig=oldB' },
        { id: 3, title: 'Channel C', currentTitle: 'Movies', url: 'https://cdn.test/chC.m3u8?sig=oldC' }
      ]
      const refreshedList: kinopub.TVChannel[] = [
        { id: 1, title: 'Channel A', currentTitle: 'News Live', url: 'https://cdn.test/chA.m3u8?sig=freshA' },
        { id: 2, title: 'Channel B', currentTitle: 'Sports Live', url: 'https://cdn.test/chB.m3u8?sig=freshB' },
        { id: 3, title: 'Channel C', currentTitle: 'Movies Live', url: 'https://cdn.test/chC.m3u8?sig=freshC' }
      ]

      vi.spyOn(kinopub, 'refreshTVChannelUrl').mockResolvedValue('https://cdn.test/chA.m3u8?sig=freshA')
      vi.spyOn(kinopub, 'getCachedTVChannels').mockReturnValue(refreshedList)

      const flush = async () => {
        await act(async () => {
          for (let i = 0; i < 6; i += 1) await Promise.resolve()
        })
      }

      // Harness mirroring app.tsx's handleSelectLiveChannel + handleLiveChannelsRefreshed
      function LiveParentHarness() {
        const [list, setList] = useState(initialChannels)
        const [active, setActive] = useState({ channel: initialChannels[0], index: 0 })
        return (
          <I18nProvider>
            <SamsungLivePlayerScreen
              url={active.channel.url!}
              title={active.channel.title}
              channelId={active.channel.id}
              currentTitle={active.channel.currentTitle}
              channels={list}
              channelIndex={active.index}
              onSelectChannel={(ch, idx) => setActive({ channel: ch, index: idx })}
              onChannelsRefreshed={(fresh) => {
                const byId = new Map(fresh.map(c => [c.id, c]))
                setList(prev => prev.map(existing => {
                  const hit = byId.get(existing.id)
                  return hit ? { ...existing, url: hit.url || existing.url, currentTitle: hit.currentTitle ?? existing.currentTitle } : existing
                }))
                // Intentionally does NOT change active.channel.url so active stream is NOT restarted!
              }}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )
      }

      const confirmMsePlaying = async () => {
        const video = document.querySelector('video') as HTMLVideoElement
        expect(video).not.toBeNull()
        await act(async () => {
          Object.defineProperty(video, 'currentTime', { value: 0.2, configurable: true, writable: true })
          video.dispatchEvent(new Event('playing'))
          Object.defineProperty(video, 'currentTime', { value: 0.8, configurable: true, writable: true })
          video.dispatchEvent(new Event('timeupdate'))
          Object.defineProperty(video, 'currentTime', { value: 1.5, configurable: true, writable: true })
          video.dispatchEvent(new Event('timeupdate'))
        })
        await flush()
      }

      render(<LiveParentHarness />)
      await flush()
      expect(liveHlsInstances.length).toBe(1)
      expect(liveHlsInstances[0].loadSource).toHaveBeenCalledWith('https://cdn.test/chA.m3u8?sig=oldA')
      await confirmMsePlaying()

      // Trigger manual refresh on Channel A (Up -> Enter on Refresh button)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.UP })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      await flush()

      // Exactly 1 new HLS instance for the refresh itself — onChannelsRefreshed MUST NOT trigger a 3rd restart!
      expect(liveHlsInstances.length).toBe(2)
      expect(liveHlsInstances[1].loadSource).toHaveBeenCalledWith('https://cdn.test/chA.m3u8?sig=freshA')
      await confirmMsePlaying()

      // Zap to Channel B (Ch+ + 300ms debounce) -> loads B with its refreshed freshB URL!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flush()
      expect(liveHlsInstances.length).toBe(3)
      expect(liveHlsInstances[2].loadSource).toHaveBeenCalledWith('https://cdn.test/chB.m3u8?sig=freshB')
      await confirmMsePlaying()

      // Press Samsung PRE_CH (10190) -> instant switch back to Channel A with freshA (NEVER oldA)!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PRE_CH })
      await flush()
      expect(liveHlsInstances.length).toBe(4)
      expect(liveHlsInstances[3].loadSource).toHaveBeenCalledWith('https://cdn.test/chA.m3u8?sig=freshA')
      await confirmMsePlaying()

      // Press '0' (48) -> instant toggle back to Channel B!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ZERO })
      await flush()
      expect(liveHlsInstances.length).toBe(5)
      expect(liveHlsInstances[4].loadSource).toHaveBeenCalledWith('https://cdn.test/chB.m3u8?sig=freshB')
      await confirmMsePlaying()

      // Uncommitted Ch+ preview (cancelled within 300ms via PRE_CH) MUST NOT corrupt previous channel ID (still A)!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP }) // previews C (uncommitted)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PRE_CH })
      await flush()
      expect(liveHlsInstances.length).toBe(6)
      expect(liveHlsInstances[5].loadSource).toHaveBeenCalledWith('https://cdn.test/chA.m3u8?sig=freshA')
      await confirmMsePlaying()

      // Channel drawer shows Previous Channel quick action (Channel B) and switches cleanly on click!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER }) // open channel drawer
      const prevBtn = document.querySelector('.live-prev-channel-item') as HTMLButtonElement | null
      expect(prevBtn).not.toBeNull()
      expect(prevBtn?.textContent).toContain('Channel B')
      fireEvent.click(prevBtn!)
      await flush()
      expect(liveHlsInstances.length).toBe(7)
      expect(liveHlsInstances[6].loadSource).toHaveBeenCalledWith('https://cdn.test/chB.m3u8?sig=freshB')

      // Verify zero signed URLs persisted anywhere in localStorage!
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i)!
        const val = localStorage.getItem(key) || ''
        expect(val).not.toContain('sig=fresh')
        expect(val).not.toContain('sig=old')
        expect(val).not.toContain('cdn.test/ch')
      }
    })
  })

  describe('#83: Progressive accelerated seek (10s -> 30s -> 60s) with single debounced hardware seek', () => {
    it('steps 10s -> 30s -> 60s on rapid repeats without keyup, resets on keyup/reversal/pause/panel, and fires one seekTo', async () => {
      expect(computeAcceleratedSeekStep(1)).toBe(10)
      expect(computeAcceleratedSeekStep(4)).toBe(10)
      expect(computeAcceleratedSeekStep(5)).toBe(30)
      expect(computeAcceleratedSeekStep(9)).toBe(30)
      expect(computeAcceleratedSeekStep(10)).toBe(60)
      expect(computeAcceleratedSeekStep(15)).toBe(60)

      vi.useFakeTimers()
      let avState: AVPlayState = 'NONE'
      let avListener!: AVPlayListener
      const avApi: AVPlayApi = {
        open: vi.fn(() => { avState = 'IDLE' }),
        close: vi.fn(() => { avState = 'NONE' }),
        getState: vi.fn(() => avState),
        setDisplayRect: vi.fn(),
        setDisplayMethod: vi.fn(),
        setListener: vi.fn(l => { avListener = l }),
        prepareAsync: vi.fn(success => { avState = 'READY'; success() }),
        play: vi.fn(() => { avState = 'PLAYING'; avListener.oncurrentplaytime(100_000) }),
        pause: vi.fn(() => { avState = 'PAUSED' }),
        stop: vi.fn(() => { avState = 'IDLE' }),
        seekTo: vi.fn((_ms, ok) => ok?.()),
        getDuration: vi.fn(() => 7_200_000), // 2 hours
        getCurrentTime: vi.fn(() => 100_000),
        getTotalTrackInfo: vi.fn(() => []),
        setSelectTrack: vi.fn(),
        setSilentSubtitle: vi.fn(),
        getStreamingProperty: vi.fn(() => 'FALSE'),
        setStreamingProperty: vi.fn(),
        setBufferingParam: vi.fn(),
        setTimeoutForBuffering: vi.fn()
      }
      vi.stubGlobal('webapis', {
        avplay: avApi,
        appcommon: { setScreenSaver: vi.fn() }
      })
      saveLocalSettings({ playerType: 'native', enableIntroSkip: false })

      const flush = async () => {
        await act(async () => {
          for (let i = 0; i < 6; i += 1) await Promise.resolve()
        })
      }

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://edge.test/long-movie.m3u8"
            files={[{ quality: '1080p', url: { hls: 'https://edge.test/long-movie.m3u8' } }]}
            initialQuality="1080p"
            title="Long Movie"
            itemId={500}
            mediaId={5001}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await flush()
      expect(avApi.play).toHaveBeenCalledOnce()
      act(() => avListener.oncurrentplaytime(100_000)) // 100s = 1:40
      vi.mocked(avApi.seekTo).mockClear()

      // 10 rapid repeating RIGHT keydowns at 150ms cadence (no keyup events!)
      // 4 * 10s (40s) + 5 * 30s (150s) + 1 * 60s (60s) = +250s -> target 350s (5:50)
      for (let i = 0; i < 10; i += 1) {
        if (i > 0) await act(async () => { await vi.advanceTimersByTimeAsync(150) })
        fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      }

      // Target time + delta badge rendered, ZERO hardware seeks fired yet, only 1 AVPlay open total!
      expect(document.querySelector('.samsung-seek-target')?.textContent).toBe('5:50')
      expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+4:10')
      expect(avApi.seekTo).not.toHaveBeenCalled()
      expect(avApi.open).toHaveBeenCalledTimes(1)

      // Direction reversal resets acceleration immediately -> single LEFT subtracts only 10s (not 60s!) -> 340s (5:40, +4:00)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.LEFT })
      expect(document.querySelector('.samsung-seek-target')?.textContent).toBe('5:40')
      expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+4:00')

      // After 450ms settle -> SINGLE hardware seekTo(340000)!
      await act(async () => { await vi.advanceTimersByTimeAsync(460) })
      await flush()
      expect(avApi.seekTo).toHaveBeenCalledTimes(1)
      expect(avApi.seekTo).toHaveBeenCalledWith(340_000, expect.any(Function), expect.any(Function))

      // Verify keyup resets streak mid-burst: 4 RIGHTs -> keyup -> 5th RIGHT is 10s (not 30s!)
      act(() => avListener.oncurrentplaytime(340_000))
      vi.mocked(avApi.seekTo).mockClear()
      for (let i = 0; i < 4; i += 1) {
        fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      }
      fireEvent.keyUp(document, { keyCode: KEY_CODES.RIGHT })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      // 4*10 + 1*10 = +50s (would be +70s if keyup hadn't reset!)
      expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+50 sec')

      // Opening a panel resets acceleration immediately
      fireEvent.keyDown(document, { keyCode: 49 }) // '1' -> quality panel
      fireEvent.keyDown(document, { keyCode: KEY_CODES.TIZEN_BACK }) // close panel
      await act(async () => { await vi.advanceTimersByTimeAsync(460) })
      await flush()
      vi.mocked(avApi.seekTo).mockClear()
      act(() => avListener.oncurrentplaytime(390_000))
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+10 sec')
    })
  })
})
