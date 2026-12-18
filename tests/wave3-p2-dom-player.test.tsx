import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { MovieRow } from '../src/components/MovieRow'
import { EpisodeRow } from '../src/components/EpisodeRow'
import { VirtualGrid, computeVirtualBands } from '../src/components/VirtualGrid'
import { SideMenu } from '../src/components/SideMenu'
import { MainScreen } from '../src/screens/MainScreen'
import { LiveTVScreen, LiveTVChannelCard } from '../src/screens/LiveTVScreen'
import { SeasonsScreen } from '../src/screens/SeasonsScreen'
import { NewEpisodesScreen } from '../src/screens/NewEpisodesScreen'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SamsungLivePlayerScreen } from '../src/screens/SamsungLivePlayerScreen'
import { KEY_CODES } from '../src/hooks'
import { saveLocalSettings, getLocalSettings } from '../src/storage'
import * as kinopub from '../src/api/kinopub'
import * as mseHls from '../src/player/mseHls'
import type { Episode, MovieItem, TVChannel, ItemDetails } from '../src/api/kinopub'

vi.mock('../src/api/kinopub', async () => {
  const actual = await vi.importActual<typeof import('../src/api/kinopub')>('../src/api/kinopub')
  return {
    ...actual,
    getItems: vi.fn(),
    getFreshItems: vi.fn(),
    getWatching: vi.fn(),
    getTVChannels: vi.fn(),
    getItem: vi.fn(),
    getWatchingSerials: vi.fn(),
    enrichMovieItemsMeta: vi.fn(),
    getDeviceInfo: vi.fn(),
    getMediaLinks: vi.fn(),
  }
})

vi.mock('../src/api/tvmaze', () => ({
  fetchTvMazeSchedule: vi.fn().mockResolvedValue(null),
  getUpcomingEpisodesForSeason: vi.fn(() => []),
  getMsUntilNextLocalMidnight: vi.fn(() => 60_000),
}))

vi.mock('../src/api/introdb', () => ({
  fetchIntroDbSegments: vi.fn().mockResolvedValue(null),
  findActiveSkipSegment: vi.fn(() => null),
  validateSkipSegmentForDuration: vi.fn(() => null),
}))

vi.mock('../src/tizen/cdnProbe', () => ({
  probeStreamCdn: vi.fn().mockResolvedValue({ ok: true, host: 'cdn.test' }),
}))

const mockPlayerCallbacks: {
  onTime?: (s: number) => void
  onState?: (s: string) => void
  onDuration?: (d: number) => void
} = {}

function createMockPlayerSession(events: typeof mockPlayerCallbacks) {
  mockPlayerCallbacks.onTime = events?.onTime
  mockPlayerCallbacks.onState = events?.onState
  mockPlayerCallbacks.onDuration = events?.onDuration
  return {
    load: vi.fn().mockResolvedValue(undefined),
    play: vi.fn(),
    pause: vi.fn(),
    togglePlay: vi.fn(() => false),
    seek: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    suspend: vi.fn(),
    restore: vi.fn().mockResolvedValue(true),
    tracks: vi.fn(() => []),
    selectTrack: vi.fn(),
    setDisplayMode: vi.fn(),
    currentTime: vi.fn(() => 10),
    duration: vi.fn(() => 3600),
    isPlaying: vi.fn(() => true),
  }
}

vi.mock('../src/tizen/avplay', async () => {
  const actual = await vi.importActual<typeof import('../src/tizen/avplay')>('../src/tizen/avplay')
  class MockSamsungAVPlayer {
    load: ReturnType<typeof vi.fn>
    play: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    togglePlay: ReturnType<typeof vi.fn>
    seek: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
    suspend: ReturnType<typeof vi.fn>
    restore: ReturnType<typeof vi.fn>
    tracks: ReturnType<typeof vi.fn>
    selectTrack: ReturnType<typeof vi.fn>
    setDisplayMode: ReturnType<typeof vi.fn>
    currentTime: ReturnType<typeof vi.fn>
    duration: ReturnType<typeof vi.fn>
    isPlaying: ReturnType<typeof vi.fn>
    constructor(events: typeof mockPlayerCallbacks) {
      const m = createMockPlayerSession(events)
      this.load = m.load
      this.play = m.play
      this.pause = m.pause
      this.togglePlay = m.togglePlay
      this.seek = m.seek
      this.close = m.close
      this.suspend = m.suspend
      this.restore = m.restore
      this.tracks = m.tracks
      this.selectTrack = m.selectTrack
      this.setDisplayMode = m.setDisplayMode
      this.currentTime = m.currentTime
      this.duration = m.duration
      this.isPlaying = m.isPlaying
    }
  }
  return {
    ...actual,
    SamsungAVPlayer: MockSamsungAVPlayer,
  }
})

vi.mock('../src/tizen/vodMse', async () => {
  const actual = await vi.importActual<typeof import('../src/tizen/vodMse')>('../src/tizen/vodMse')
  class MockSamsungVodMsePlayer {
    load: ReturnType<typeof vi.fn>
    play: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    togglePlay: ReturnType<typeof vi.fn>
    seek: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
    suspend: ReturnType<typeof vi.fn>
    restore: ReturnType<typeof vi.fn>
    tracks: ReturnType<typeof vi.fn>
    selectTrack: ReturnType<typeof vi.fn>
    setDisplayMode: ReturnType<typeof vi.fn>
    currentTime: ReturnType<typeof vi.fn>
    duration: ReturnType<typeof vi.fn>
    isPlaying: ReturnType<typeof vi.fn>
    constructor(_video: unknown, events: typeof mockPlayerCallbacks) {
      const m = createMockPlayerSession(events)
      this.load = m.load
      this.play = m.play
      this.pause = m.pause
      this.togglePlay = m.togglePlay
      this.seek = m.seek
      this.close = m.close
      this.suspend = m.suspend
      this.restore = m.restore
      this.tracks = m.tracks
      this.selectTrack = m.selectTrack
      this.setDisplayMode = m.setDisplayMode
      this.currentTime = m.currentTime
      this.duration = m.duration
      this.isPlaying = m.isPlaying
    }
  }
  return {
    ...actual,
    SamsungVodMsePlayer: MockSamsungVodMsePlayer,
  }
})

function makeMovie(id: number): MovieItem {
  return {
    id,
    title: `Movie ${id}`,
    type: 'movie',
    year: 2025,
    plot: '',
    posters: { small: `https://img.test/s${id}.jpg`, medium: `https://img.test/m${id}.jpg`, big: `https://img.test/b${id}.jpg` },
    rating: 8,
    imdbRating: 7.8,
    kinopoiskRating: 8.1,
    ratingPercentage: 85,
    quality: 1080,
    views: 100
  }
}

function makeEpisode(id: number, number: number): Episode {
  return {
    id,
    number,
    title: `Episode ${number}`,
    thumbnail: `https://img.test/ep${id}.jpg`,
    duration: 2700,
    watched: 0,
    files: [],
    audios: []
  }
}

function makeChannel(id: number): TVChannel {
  return {
    id,
    title: `Channel ${id}`,
    name: `ch-${id}`,
    stream: `https://live.test/ch${id}/index.m3u8`,
    logo: `https://img.test/ch${id}.png`,
    logos: { s: `https://img.test/ch${id}.png`, m: `https://img.test/ch${id}.png` },
    current: 'Live Show'
  }
}

function renderWithI18n(ui: preact.ComponentChild) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

describe('Wave 3 P2 (#53-#58): Player CPU, Shelf/LiveTV/VirtualGrid Windowing, Memo & SideMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    localStorage.setItem('kpuppy_language', 'en')
    delete (window as unknown as { webapis?: unknown }).webapis
    mockPlayerCallbacks.onTime = undefined
    mockPlayerCallbacks.onState = undefined
    mockPlayerCallbacks.onDuration = undefined
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete (window as unknown as { webapis?: unknown }).webapis
  })

  describe('#53 Lazy player panels & windowed episode/channel drawers', () => {
    it('does not re-run resolveInitialEngine / canUseVodMseHls on 1s playback ticks when panels are closed, and windows 500 episodes when panel opens', async () => {
      ;(window as unknown as { webapis?: unknown }).webapis = { avplay: {} }
      const mseSpy = vi.spyOn(mseHls, 'canUseVodMseHls').mockReturnValue(true)

      const seasonsSummary = Array.from({ length: 10 }, (_, s) => ({
        number: s + 1,
        episodes: Array.from({ length: 50 }, (_, e) => ({
          number: e + 1,
          title: `S${s + 1}E${e + 1}`,
          duration: 2400,
          watched: 0
        }))
      }))

      renderWithI18n(
        <SamsungPlayerScreen
          url="https://cdn.test/master-v1a1.m3u8"
          title="Long Series"
          files={[{ quality: '1080p', url: { hls: 'https://cdn.test/master-v1a1.m3u8' } }]}
          streamingType="hls"
          season={5}
          episode={25}
          seasonsSummary={seasonsSummary}
          onPlayEpisode={vi.fn()}
          onBack={vi.fn()}
        />
      )

      await waitFor(() => {
        expect(mockPlayerCallbacks.onTime).toBeDefined()
      })

      const callsAfterInit = mseSpy.mock.calls.length
      // Simulate 5 playback ticks while panels remain closed.
      act(() => {
        for (let t = 1; t <= 5; t += 1) {
          mockPlayerCallbacks.onTime?.(t)
        }
      })
      expect(mseSpy.mock.calls.length).toBe(callsAfterInit)

      // Open episodes panel (Blue / keyCode 52 -> '4').
      fireEvent.keyDown(document, { keyCode: 52 })
      await waitFor(() => {
        expect(document.querySelector('.player-panel')).not.toBeNull()
      })

      const renderedButtons = document.querySelectorAll('.player-panel .player-panel-item')
      // 500 total episodes must be windowed (around ±15), never mounting all 500 DOM nodes!
      expect(renderedButtons.length).toBeGreaterThan(0)
      expect(renderedButtons.length).toBeLessThan(45)
      // Current episode (S5 E25) is focused inside the window.
      const focused = document.querySelector('.player-panel .player-panel-item.focused')
      expect(focused).not.toBeNull()
      expect(focused?.textContent).toContain('S5E25')
    })

    it('windows 150 live TV channels in SamsungLivePlayerScreen drawer', async () => {
      vi.spyOn(mseHls, 'canUseLiveMseHls').mockReturnValue(false)
      ;(window as unknown as { webapis?: unknown }).webapis = { avplay: {} }
      const channels = Array.from({ length: 150 }, (_, i) => makeChannel(i + 1))

      renderWithI18n(
        <SamsungLivePlayerScreen
          url={channels[75].stream}
          title={channels[75].title}
          channelId={channels[75].id}
          channels={channels}
          channelIndex={75}
          onSelectChannel={vi.fn()}
          onBack={vi.fn()}
        />
      )

      // Open channel drawer via OK (KEY_CODES.ENTER).
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      await waitFor(() => {
        expect(document.querySelector('.player-panel')).not.toBeNull()
      })

      const renderedChannels = document.querySelectorAll('.player-panel .player-panel-item')
      expect(renderedChannels.length).toBeGreaterThan(0)
      expect(renderedChannels.length).toBeLessThan(45)
      const focused = document.querySelector('.player-panel .player-panel-item.focused')
      expect(focused).not.toBeNull()
      expect(focused?.textContent).toContain('Channel 76')
    })
  })

  describe('#54 Horizontal shelf windowing & vertical row windowing', () => {
    it('windows MovieRow horizontally with spacers and preserves absolute data-card-index', () => {
      const movies = Array.from({ length: 80 }, (_, i) => makeMovie(i + 1))
      const { container } = renderWithI18n(
        <MovieRow
          title="Popular"
          movies={movies}
          rowIndex={0}
          focusedIndex={40}
          isFocusedRow={true}
          onSelectItem={vi.fn()}
          onFocusItem={vi.fn()}
        />
      )

      const cards = container.querySelectorAll('.movie-card')
      expect(cards.length).toBeGreaterThan(0)
      expect(cards.length).toBeLessThan(25)
      const focusedCard = container.querySelector('.movie-card.focused')
      expect(focusedCard?.getAttribute('data-card-index')).toBe('40')
      expect(container.querySelectorAll('.row-spacer').length).toBeGreaterThanOrEqual(1)
    })

    it('windows EpisodeRow horizontally with spacers and preserves absolute data-card-index', () => {
      const episodes = Array.from({ length: 60 }, (_, i) => makeEpisode(i + 1, i + 1))
      const { container } = renderWithI18n(
        <EpisodeRow
          seasonNumber={1}
          episodes={episodes}
          seriesPoster="https://img.test/poster.jpg"
          focusedIndex={30}
          isFocusedRow={true}
          onSelectEpisode={vi.fn()}
          onFocusEpisode={vi.fn()}
        />
      )

      const cards = container.querySelectorAll('.episode-card')
      expect(cards.length).toBeGreaterThan(0)
      expect(cards.length).toBeLessThan(25)
      const focusedCard = container.querySelector('.episode-card.focused')
      expect(focusedCard?.getAttribute('data-card-index')).toBe('30')
      expect(container.querySelectorAll('.row-spacer').length).toBeGreaterThanOrEqual(1)
    })

    it('windows vertical shelves in MainScreen so distant rows render placeholders instead of 180+ cards', async () => {
      let rowCounter = 1
      const makePage = () => {
        const offset = rowCounter++
        return {
          items: Array.from({ length: 20 }, (_, i) => makeMovie(offset * 100 + i + 1)),
          pagination: { current: 1, total: 1, totalItems: 20, perpage: 20 }
        }
      }
      vi.mocked(kinopub.getWatching).mockResolvedValue(makePage().items)
      vi.mocked(kinopub.getItems).mockImplementation(async () => makePage())
      vi.mocked(kinopub.getFreshItems).mockImplementation(async () => makePage())

      const { container } = renderWithI18n(
        <MainScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.movie-row').length).toBeGreaterThanOrEqual(2)
        expect(container.querySelectorAll('.movie-row-placeholder').length).toBeGreaterThanOrEqual(4)
      })

      // Distant shelves hold measured height placeholders instead of mounting all 200+ cards!
      expect(container.querySelectorAll('.movie-card').length).toBeLessThan(60)
    })
  })

  describe('#55 LiveTVScreen grid windowing & localized per-card logo failure', () => {
    it('windows a 120-channel catalog and isolates single-channel logo failure & URL recovery', async () => {
      const channels = Array.from({ length: 120 }, (_, i) => makeChannel(i + 1))
      vi.mocked(kinopub.getTVChannels).mockResolvedValue(channels)

      const { container, rerender } = renderWithI18n(
        <LiveTVScreen
          onSelectChannel={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.livetv-card').length).toBeGreaterThan(0)
      })

      // Must mount only a compact window around focus, NOT all 120 channels.
      expect(container.querySelectorAll('.livetv-card').length).toBeLessThan(48)

      // Failing logo 0 shows placeholder ONLY for card 0; card 1 keeps its <img>.
      const card0 = container.querySelector('.livetv-card[data-channel-index="0"]') as HTMLElement
      const card1 = container.querySelector('.livetv-card[data-channel-index="1"]') as HTMLElement
      const img0 = card0.querySelector('img.livetv-logo') as HTMLImageElement
      expect(img0).not.toBeNull()
      expect(card1.querySelector('img.livetv-logo')).not.toBeNull()

      fireEvent.error(img0)
      await waitFor(() => {
        expect(card0.querySelector('.livetv-logo-placeholder')).not.toBeNull()
      })
      expect(card1.querySelector('img.livetv-logo')).not.toBeNull()
      expect(card1.querySelector('.livetv-logo-placeholder')).toBeNull()

      // Refresh/update with a new `logo` URL (not `logos`) clears failure ONLY for that changed URL.
      const failedLogoUrlsRef = { current: new Map<number, string>([[1, channels[0].logo]]) }
      const updatedChannel = { ...channels[0], logo: 'https://img.test/ch1-fixed.png' }
      const cardHarness = renderWithI18n(
        <LiveTVChannelCard
          channel={channels[0]}
          index={0}
          focused={true}
          failedLogoUrlsRef={failedLogoUrlsRef}
          onHoverIndex={vi.fn()}
          onSelectIndex={vi.fn()}
        />
      )
      // Same broken URL stays placeholder without creating an <img>.
      expect(cardHarness.container.querySelector('.livetv-logo-placeholder')).not.toBeNull()
      expect(cardHarness.container.querySelector('img.livetv-logo')).toBeNull()

      // Mutating `channel.logo` clears the persisted failure and mounts the new <img>.
      cardHarness.rerender(
        <I18nProvider>
          <LiveTVChannelCard
            channel={updatedChannel}
            index={0}
            focused={true}
            failedLogoUrlsRef={failedLogoUrlsRef}
            onHoverIndex={vi.fn()}
            onSelectIndex={vi.fn()}
          />
        </I18nProvider>
      )
      expect(cardHarness.container.querySelector('.livetv-logo-placeholder')).toBeNull()
      const recoveredImg = cardHarness.container.querySelector('img.livetv-logo') as HTMLImageElement | null
      expect(recoveredImg).not.toBeNull()
      expect(recoveredImg?.getAttribute('src')).toBe('https://img.test/ch1-fixed.png')
      expect(failedLogoUrlsRef.current.has(1)).toBe(false)
      cardHarness.unmount()

      // Unchanged rerender on main screen still keeps card 0 placeholder and card 1 image intact.
      rerender(
        <I18nProvider>
          <LiveTVScreen
            onSelectChannel={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )
      expect(container.querySelector('.livetv-card[data-channel-index="0"] .livetv-logo-placeholder')).not.toBeNull()
      expect(container.querySelector('.livetv-card[data-channel-index="1"] img.livetv-logo')).not.toBeNull()
    })
  })

  describe('#56 VirtualGrid local coordinates & disjoint far-focus band', () => {
    it('never merges [0..visibleEnd] and far focusedIndex=600 into [0..630)', () => {
      const bands = computeVirtualBands(800, 5, 340, 15, 0, 900, 600)

      expect(bands.length).toBe(2)
      const totalRenderedRows = bands.reduce((sum, b) => sum + (b.endRow - b.startRow), 0)
      expect(totalRenderedRows * 5).toBeLessThan(80)
      // Focused row 120 (index 600 / 5) is inside the second disjoint band.
      expect(bands[1].startRow).toBeLessThanOrEqual(120)
      expect(bands[1].endRow).toBeGreaterThan(120)
    })

    it('renders bounded DOM nodes in VirtualGrid when jumping to focusedIndex=600 at scrollTop=0', () => {
      const items = Array.from({ length: 800 }, (_, i) => i)
      const scrollRef = { current: null as HTMLDivElement | null }

      const { container } = render(
        <div
          ref={(el) => {
            scrollRef.current = el
            if (el) {
              Object.defineProperty(el, 'clientHeight', { configurable: true, value: 900 })
              Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 54000 })
              Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 0 })
            }
          }}
        >
          <VirtualGrid
            items={items}
            focusedIndex={600}
            itemsPerRow={5}
            itemHeight={340}
            renderBuffer={15}
            scrollContainerRef={scrollRef}
            scrollToFocused={false}
            getItemKey={(n) => n}
            renderItem={(n, idx, focused) => (
              <div class={`vg-item ${focused ? 'focused' : ''}`}>{n}:{idx}</div>
            )}
          />
        </div>
      )

      const rendered = container.querySelectorAll('.vg-item')
      expect(rendered.length).toBeGreaterThan(0)
      expect(rendered.length).toBeLessThan(80)
      expect(container.querySelector('[data-category-index="600"] .vg-item.focused')).not.toBeNull()
    })
  })

  describe('#57 Memo stability across D-pad moves', () => {
    it('keeps SeasonsScreen episode list stable and updates only focus on D-pad Right', async () => {
      const seriesDetails: ItemDetails = {
        ...makeMovie(10),
        type: 'serial',
        seasons: [
          {
            id: 1,
            number: 1,
            episodes: Array.from({ length: 8 }, (_, i) => makeEpisode(100 + i, i + 1))
          }
        ]
      }
      vi.mocked(kinopub.getItem).mockResolvedValue(seriesDetails)

      const { container } = renderWithI18n(
        <SeasonsScreen
          itemId={10}
          onBack={vi.fn()}
          onPlay={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.episode-card').length).toBe(8)
      })

      const card5Before = container.querySelector('.episode-card[data-card-index="5"]')
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })

      await waitFor(() => {
        expect(container.querySelector('.episode-card[data-card-index="1"]')?.classList.contains('focused')).toBe(true)
      })
      // Unrelated card DOM node remains the exact same instance.
      expect(container.querySelector('.episode-card[data-card-index="5"]')).toBe(card5Before)
    })

    it('memoizes base movies per item ID in NewEpisodesScreen across D-pad moves', async () => {
      vi.mocked(kinopub.getWatchingSerials).mockResolvedValue([
        { id: 1, title: 'Show 1', type: 'serial', posters: { small: '', medium: '', big: '' }, total: 10, watched: 8, new: 2 },
        { id: 2, title: 'Show 2', type: 'serial', posters: { small: '', medium: '', big: '' }, total: 10, watched: 9, new: 1 },
        { id: 3, title: 'Show 3', type: 'serial', posters: { small: '', medium: '', big: '' }, total: 10, watched: 7, new: 3 },
      ])
      vi.mocked(kinopub.enrichMovieItemsMeta).mockImplementation(async () => new Promise(() => {}))

      const { container } = renderWithI18n(
        <NewEpisodesScreen
          onSelectItem={vi.fn()}
          onNavigateToMenu={vi.fn()}
          isActive={true}
        />
      )

      await waitFor(() => {
        expect(container.querySelectorAll('.movie-card').length).toBe(3)
      })

      const card2Before = container.querySelector('.movie-card[data-card-index="2"]')
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      await waitFor(() => {
        expect(container.querySelector('.movie-card[data-card-index="1"]')?.classList.contains('focused')).toBe(true)
      })
      expect(container.querySelector('.movie-card[data-card-index="2"]')).toBe(card2Before)
    })
  })

  describe('#58 Single playerType storage write, no-op save suppression & SideMenu double rAF cleanup', () => {
    it('suppresses no-op localStorage writes and events in saveLocalSettings', () => {
      saveLocalSettings({ playerType: 'native' })
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      const eventSpy = vi.fn()
      window.addEventListener('kpuppy-settings-changed', eventSpy)

      // Writing identical settings must perform 0 storage writes and emit 0 events.
      saveLocalSettings({ playerType: getLocalSettings().playerType })
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(eventSpy).not.toHaveBeenCalled()

      // Writing a changed setting performs exactly 1 write and 1 event.
      saveLocalSettings({ playerType: 'builtin' })
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      expect(eventSpy).toHaveBeenCalledTimes(1)

      window.removeEventListener('kpuppy-settings-changed', eventSpy)
    })

    it('persists playerType only once on engine switch when onVodEngineChange owner is provided', async () => {
      ;(window as unknown as { webapis?: unknown }).webapis = { avplay: {} }
      vi.spyOn(mseHls, 'canUseVodMseHls').mockReturnValue(true)
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValue({
        id: 1,
        title: 'TV',
        hardware: 'Tizen',
        software: '5.5',
        settings: {
          supportSsl: true,
          supportHevc: false,
          supportHdr: false,
          support4k: true,
          mixedPlaylist: false,
          serverLocation: [],
          streamingType: []
        }
      })

      saveLocalSettings({ playerType: 'native' })
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      const eventSpy = vi.fn()
      window.addEventListener('kpuppy-settings-changed', eventSpy)

      const onVodEngineChange = vi.fn((engine: 'native' | 'builtin') => {
        saveLocalSettings({ playerType: engine })
      })

      renderWithI18n(
        <SamsungPlayerScreen
          url="https://cdn.test/master-v1a1.m3u8"
          title="Engine Switch Test"
          files={[{ quality: '1080p', url: { hls: 'https://cdn.test/master-v1a1.m3u8' } }]}
          streamingType="hls"
          vodEngine="native"
          onVodEngineChange={onVodEngineChange}
          onBack={vi.fn()}
        />
      )

      // Open Settings panel ('5' = keyCode 53).
      fireEvent.keyDown(document, { keyCode: 53 })
      await waitFor(() => {
        expect(document.querySelector('.player-panel')).not.toBeNull()
      })

      // Find and click the engine toggle choice inside Settings panel.
      const choices = Array.from(document.querySelectorAll('.player-panel .player-panel-item')) as HTMLButtonElement[]
      const engineBtn = choices.find(btn => /hls\.js|AVPlay/i.test(btn.textContent || ''))
      expect(engineBtn).toBeDefined()
      fireEvent.click(engineBtn!)

      expect(onVodEngineChange).toHaveBeenCalledTimes(1)
      expect(onVodEngineChange).toHaveBeenCalledWith('builtin')
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      expect(eventSpy).toHaveBeenCalledTimes(1)

      window.removeEventListener('kpuppy-settings-changed', eventSpy)
    })

    it('cancels both nested requestAnimationFrame callbacks on SideMenu unmount', () => {
      const callbacks = new Map<number, FrameRequestCallback>()
      let nextId = 1
      const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
        callbacks.delete(id)
      })
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
        const id = nextId++
        callbacks.set(id, cb)
        return id
      })

      const resizeSpy = vi.fn()
      window.addEventListener('kpuppy-content-resize', resizeSpy)

      const { unmount } = renderWithI18n(
        <SideMenu selectedId="home" focusedIndex={0} onSelect={vi.fn()} />
      )

      // Initial synchronous fire + raf1 scheduled.
      expect(resizeSpy).toHaveBeenCalledTimes(1)
      const firstId = Array.from(callbacks.keys())[0]
      expect(firstId).toBeDefined()

      // Execute outer rAF1 -> schedules inner rAF2.
      const cb1 = callbacks.get(firstId)!
      callbacks.delete(firstId)
      cb1(16)
      const secondId = Array.from(callbacks.keys())[0]
      expect(secondId).toBeDefined()

      // Unmount BEFORE rAF2 runs -> must cancel rAF2 and never fire resize again!
      unmount()
      expect(cancelSpy).toHaveBeenCalledWith(secondId)
      expect(callbacks.size).toBe(0)
      expect(resizeSpy).toHaveBeenCalledTimes(1)

      window.removeEventListener('kpuppy-content-resize', resizeSpy)
    })
  })
})
