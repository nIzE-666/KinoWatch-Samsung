import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { useState } from 'preact/hooks'
import { I18nProvider } from '../src/i18n'
import { KEY_CODES } from '../src/hooks'
import { SettingsScreen } from '../src/screens/SettingsScreen'
import { SearchScreen } from '../src/screens/SearchScreen'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SamsungLivePlayerScreen, clearLiveEngineCache } from '../src/screens/SamsungLivePlayerScreen'
import * as kinopub from '../src/api/kinopub'
import * as diagnostics from '../src/tizen/diagnostics'
import { validateDiagnosticEvent } from '../scripts/tv-diagnostics.mjs'
import { clearTvMazeCache, abortActiveTvMazeRequests } from '../src/api/tvmaze'
import { clearIntroDbCache, abortActiveIntroDbRequests } from '../src/api/introdb'
import {
  saveLocalSettings,
  saveTokens,
  getTokens,
  saveLocalPlaybackProgress,
  getLocalPlaybackProgress,
  getLocalSettings
} from '../src/storage'
import type { AVPlayApi, AVPlayListener, AVPlayState } from '../src/tizen/avplay'

type HlsHandler = (event: string, data: Record<string, unknown>) => void

const hlsInstances: MockHls[] = []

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
  constructor() { hlsInstances.push(this) }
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

vi.mock('../src/tizen/diagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tizen/diagnostics')>()
  return {
    ...actual,
    playerDiagnostic: vi.fn((event: string, fields?: Record<string, string | number | boolean>) => {
      actual.playerDiagnostic(event, fields)
    })
  }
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

function createMockAvPlay(durationMs = 7_200_000) {
  let state: AVPlayState = 'NONE'
  let listener!: AVPlayListener
  const api: AVPlayApi = {
    open: vi.fn(() => { state = 'IDLE' }),
    close: vi.fn(() => { state = 'NONE' }),
    getState: vi.fn(() => state),
    setDisplayRect: vi.fn(),
    setDisplayMethod: vi.fn(),
    setListener: vi.fn(l => { listener = l }),
    prepareAsync: vi.fn(success => { state = 'READY'; success() }),
    play: vi.fn(() => { state = 'PLAYING'; listener.oncurrentplaytime(100_000) }),
    pause: vi.fn(() => { state = 'PAUSED' }),
    stop: vi.fn(() => { state = 'IDLE' }),
    seekTo: vi.fn((_ms, ok) => ok?.()),
    getDuration: vi.fn(() => durationMs),
    getCurrentTime: vi.fn(() => 100_000),
    getTotalTrackInfo: vi.fn(() => []),
    setSelectTrack: vi.fn(),
    setSilentSubtitle: vi.fn(),
    getStreamingProperty: vi.fn(() => 'FALSE'),
    setStreamingProperty: vi.fn(),
    setBufferingParam: vi.fn(),
    setTimeoutForBuffering: vi.fn()
  }
  return {
    api,
    getListener: () => listener,
    setState: (next: AVPlayState) => { state = next }
  }
}

async function flushMicrotasks(count = 6) {
  await act(async () => {
    for (let i = 0; i < count; i += 1) await Promise.resolve()
  })
}

async function confirmMsePlaying() {
  const video = document.querySelector('video') as HTMLVideoElement
  expect(video).not.toBeNull()
  await act(async () => {
    Object.defineProperty(video, 'currentTime', { value: 0.2, configurable: true, writable: true })
    video.dispatchEvent(new Event('playing'))
    Object.defineProperty(video, 'currentTime', { value: 0.9, configurable: true, writable: true })
    video.dispatchEvent(new Event('timeupdate'))
    Object.defineProperty(video, 'currentTime', { value: 1.6, configurable: true, writable: true })
    video.dispatchEvent(new Event('timeupdate'))
  })
  await flushMicrotasks()
}

describe('Wave 4 Astra Review Fixes — UI, Storage, Search & Player (#3-#8, #15)', () => {
  beforeEach(() => {
    localStorage.clear()
    hlsInstances.length = 0
    clearLiveEngineCache()
    clearTvMazeCache()
    clearIntroDbCache()
    vi.restoreAllMocks()
    vi.mocked(diagnostics.playerDiagnostic).mockClear()
  })

  afterEach(() => {
    abortActiveTvMazeRequests()
    abortActiveIntroDbRequests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    cleanup()
  })

  describe('Finding #3 (#80): Disabling external metadata under QuotaExceededError preserves KinoPub progress', () => {
    it('frees external caches first so settings save succeeds under transient quota and kpuppy_playback_progress (321s) stays intact', async () => {
      saveTokens({ access: 'kp-tok', refresh: 'kp-ref', expiresAt: Date.now() + 3600_000 })
      saveLocalPlaybackProgress(42, 321, 123)
      saveLocalSettings({ defaultQuality: '1080p', enableIntroSkip: true, autoSkipIntro: true, showEpisodeSchedule: true })
      localStorage.setItem('kpuppy_tvmaze_cache', JSON.stringify({ tt0944947: { data: null, expiresAt: Date.now() + 60000, updatedAt: Date.now() } }))
      localStorage.setItem('kpuppy_introdb_cache', JSON.stringify({ 'tt0944947:s1e1': { data: null, expiresAt: Date.now() + 60000, updatedAt: Date.now() } }))

      vi.spyOn(kinopub, 'getDeviceInfo').mockResolvedValue({
        id: 1,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [{ id: 1, label: 'NL', selected: 1 }],
          streamingType: [{ id: 1, label: 'HLS', selected: 1 }]
        }
      })

      // Simulate QuotaExceededError on kpuppy_settings ONLY while external metadata caches still exist.
      const originalSetItem = Storage.prototype.setItem
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === 'kpuppy_settings' && (this.getItem('kpuppy_tvmaze_cache') || this.getItem('kpuppy_introdb_cache'))) {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError')
        }
        return originalSetItem.call(this, key, value)
      })

      render(
        <I18nProvider>
          <SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />
        </I18nProvider>
      )

      const disableBtn = await waitFor(() => {
        const el = Array.from(document.querySelectorAll('.settings-item')).find(node =>
          (node.textContent || '').includes('Disable external services')
        ) as HTMLElement | undefined
        expect(el).toBeDefined()
        return el!
      })

      fireEvent.click(disableBtn)

      expect(localStorage.getItem('kpuppy_tvmaze_cache')).toBeNull()
      expect(localStorage.getItem('kpuppy_introdb_cache')).toBeNull()
      expect(getLocalSettings().enableIntroSkip).toBe(false)
      expect(getLocalSettings().autoSkipIntro).toBe(false)
      expect(getLocalSettings().showEpisodeSchedule).toBe(false)
      expect(getTokens()?.access).toBe('kp-tok')
      expect(getLocalPlaybackProgress(42, 123)).toBe(321)
      expect(document.querySelector('.settings-saving-error')).toBeNull()
    })

    it('preserves kpuppy_playback_progress, keeps disabled flags in memory, and reports save error on permanent setItem failure', async () => {
      saveTokens({ access: 'kp-tok', refresh: 'kp-ref', expiresAt: Date.now() + 3600_000 })
      saveLocalPlaybackProgress(42, 321, 123)
      saveLocalSettings({ defaultQuality: '1080p', enableIntroSkip: true, autoSkipIntro: true, showEpisodeSchedule: true })
      localStorage.setItem('kpuppy_tvmaze_cache', JSON.stringify({ tt0944947: { data: null, expiresAt: Date.now() + 60000, updatedAt: Date.now() } }))
      localStorage.setItem('kpuppy_introdb_cache', JSON.stringify({ 'tt0944947:s1e1': { data: null, expiresAt: Date.now() + 60000, updatedAt: Date.now() } }))

      vi.spyOn(kinopub, 'getDeviceInfo').mockResolvedValue({
        id: 1,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [{ id: 1, label: 'NL', selected: 1 }],
          streamingType: [{ id: 1, label: 'HLS', selected: 1 }]
        }
      })

      // Simulate permanent write failure for kpuppy_settings even after external caches are cleared.
      const originalSetItem = Storage.prototype.setItem
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === 'kpuppy_settings') {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError')
        }
        return originalSetItem.call(this, key, value)
      })

      render(
        <I18nProvider>
          <SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />
        </I18nProvider>
      )

      const disableBtn = await waitFor(() => {
        const el = Array.from(document.querySelectorAll('.settings-item')).find(node =>
          (node.textContent || '').includes('Disable external services')
        ) as HTMLElement | undefined
        expect(el).toBeDefined()
        return el!
      })

      fireEvent.click(disableBtn)

      // External caches cleared, KinoPub progress & tokens untouched!
      expect(localStorage.getItem('kpuppy_tvmaze_cache')).toBeNull()
      expect(localStorage.getItem('kpuppy_introdb_cache')).toBeNull()
      expect(getTokens()?.access).toBe('kp-tok')
      expect(getLocalPlaybackProgress(42, 123)).toBe(321)

      // Disabled state enforced in memory and save-error status shown!
      expect(getLocalSettings().enableIntroSkip).toBe(false)
      expect(getLocalSettings().autoSkipIntro).toBe(false)
      expect(getLocalSettings().showEpisodeSchedule).toBe(false)
      expect(document.querySelector('.settings-saving-error')).not.toBeNull()
    })
  })

  describe('Finding #4 (#82): CH+ resolves fresh URL when refresh finishes mid-debounce with reordered channels', () => {
    it('loads A-old -> A-new -> B-new (never B-old) when refresh resolves at 100ms inside 300ms CH+ debounce', async () => {
      vi.useFakeTimers()
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

      const initialChannels: kinopub.TVChannel[] = [
        { id: 1, title: 'Channel A', currentTitle: 'Show A', url: 'https://cdn.test/chA.m3u8?sig=oldA' },
        { id: 2, title: 'Channel B', currentTitle: 'Show B', url: 'https://cdn.test/chB.m3u8?sig=oldB' }
      ]
      // Server returns channels in REVERSED order with fresh signed URLs.
      const reversedFresh: kinopub.TVChannel[] = [
        { id: 2, title: 'Channel B', currentTitle: 'Show B Live', url: 'https://cdn.test/chB.m3u8?sig=newB' },
        { id: 1, title: 'Channel A', currentTitle: 'Show A Live', url: 'https://cdn.test/chA.m3u8?sig=newA' }
      ]

      let resolveRefresh!: (url: string) => void
      vi.spyOn(kinopub, 'refreshTVChannelUrl').mockImplementation(() => new Promise(res => { resolveRefresh = res }))
      const cachedSpy = vi.spyOn(kinopub, 'getCachedTVChannels').mockReturnValue(initialChannels)
      const onSelectCalls: Array<{ channel: kinopub.TVChannel; index: number }> = []

      function ReorderingLiveHarness() {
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
              onSelectChannel={(ch, idx) => {
                onSelectCalls.push({ channel: ch, index: idx })
                setActive({ channel: ch, index: idx })
              }}
              onChannelsRefreshed={(fresh) => {
                // Replace list in server's reversed order WITHOUT restarting active stream.
                setList(fresh)
              }}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )
      }

      render(<ReorderingLiveHarness />)
      await flushMicrotasks()
      expect(hlsInstances.map(i => i.loadSource.mock.calls[0]?.[0])).toEqual(['https://cdn.test/chA.m3u8?sig=oldA'])

      // Start manual refresh on A at t=0
      fireEvent.keyDown(document, { keyCode: KEY_CODES.UP })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      await flushMicrotasks()

      // At t=60ms press CH+ (debounces commit to t=360ms)
      await act(async () => { await vi.advanceTimersByTimeAsync(60) })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })

      // At t=100ms refresh resolves with reversed [B-new, A-new]
      await act(async () => { await vi.advanceTimersByTimeAsync(40) })
      cachedSpy.mockReturnValue(reversedFresh)
      resolveRefresh('https://cdn.test/chA.m3u8?sig=newA')
      await flushMicrotasks()

      // Active A loaded A-new, NOT restarted by list update
      expect(hlsInstances.map(i => i.loadSource.mock.calls[0]?.[0])).toEqual([
        'https://cdn.test/chA.m3u8?sig=oldA',
        'https://cdn.test/chA.m3u8?sig=newA'
      ])

      // Advance past remaining debounce (t=360ms+) -> commits B with fresh B-new at its new index 0!
      await act(async () => { await vi.advanceTimersByTimeAsync(270) })
      await flushMicrotasks()

      expect(hlsInstances.map(i => i.loadSource.mock.calls[0]?.[0])).toEqual([
        'https://cdn.test/chA.m3u8?sig=oldA',
        'https://cdn.test/chA.m3u8?sig=newA',
        'https://cdn.test/chB.m3u8?sig=newB'
      ])
      expect(onSelectCalls.length).toBe(1)
      expect(onSelectCalls[0].channel.url).toBe('https://cdn.test/chB.m3u8?sig=newB')
      expect(onSelectCalls[0].index).toBe(0)
    })
  })

  describe('Finding #5 (#82): Failed 404 channel never enters Previous Channel history (MSE & AVPlay)', () => {
    it('keeps A as Previous Channel when B fails 404 before C plays, and lets PRE_CH escape failed B back to A', async () => {
      vi.useFakeTimers()
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
      vi.spyOn(kinopub, 'refreshTVChannelUrl').mockResolvedValue(null)

      const channels: kinopub.TVChannel[] = [
        { id: 1, title: 'Channel A', url: 'https://cdn.test/A.m3u8' },
        { id: 2, title: 'Channel B', url: 'https://cdn.test/B-404.m3u8' },
        { id: 3, title: 'Channel C', url: 'https://cdn.test/C.m3u8' }
      ]

      function LiveHarness() {
        const [active, setActive] = useState({ channel: channels[0], index: 0 })
        return (
          <I18nProvider>
            <SamsungLivePlayerScreen
              url={active.channel.url!}
              title={active.channel.title}
              channelId={active.channel.id}
              channels={channels}
              channelIndex={active.index}
              onSelectChannel={(ch, idx) => setActive({ channel: ch, index: idx })}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )
      }

      render(<LiveHarness />)
      await flushMicrotasks()
      // Confirm A is actually playing (playing + advancing timeupdate)
      await confirmMsePlaying()

      // Switch to B (404) -> fatal manifestLoadError, NEVER advances media clock
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flushMicrotasks()
      expect(hlsInstances[1].loadSource).toHaveBeenCalledWith('https://cdn.test/B-404.m3u8')
      act(() => {
        hlsInstances[1].emit('hlsError', {
          fatal: true,
          type: 'networkError',
          details: 'manifestLoadError',
          response: { code: 404 }
        })
      })
      await flushMicrotasks()

      // While stuck on failed B, pressing PRE_CH returns cleanly to confirmed A!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PRE_CH })
      await flushMicrotasks()
      expect(hlsInstances[hlsInstances.length - 1].loadSource).toHaveBeenCalledWith('https://cdn.test/A.m3u8')
      await confirmMsePlaying()

      // Now try B (fails 404) -> then zap to C (confirmed playing) -> Previous Channel MUST stay A, NOT B!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP }) // -> B
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flushMicrotasks()
      const failedBInstance = hlsInstances[hlsInstances.length - 1]
      expect(failedBInstance.loadSource).toHaveBeenCalledWith('https://cdn.test/B-404.m3u8')
      act(() => {
        failedBInstance.emit('hlsError', {
          fatal: true,
          type: 'networkError',
          details: 'manifestLoadError',
          response: { code: 404 }
        })
      })
      await flushMicrotasks()

      // Zap to C and genuinely confirm playback clock advancement
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP }) // -> C
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flushMicrotasks()
      expect(hlsInstances[hlsInstances.length - 1].loadSource).toHaveBeenCalledWith('https://cdn.test/C.m3u8')
      await confirmMsePlaying()

      // Open channel drawer: Previous Channel MUST show Channel A (NEVER Channel B!)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      const prevBtn = document.querySelector('.live-prev-channel-item') as HTMLElement | null
      expect(prevBtn).not.toBeNull()
      expect(prevBtn?.textContent).toContain('Channel A')
      expect(prevBtn?.textContent).not.toContain('Channel B')

      // Close drawer and press PRE_CH -> switches directly to A (NOT B!)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.TIZEN_BACK })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PRE_CH })
      await flushMicrotasks()
      expect(hlsInstances[hlsInstances.length - 1].loadSource).toHaveBeenCalledWith('https://cdn.test/A.m3u8')
    })

    it('confirms AVPlay live channels only on advancing onTime ticks so a failed AVPlay channel never enters Previous Channel', async () => {
      vi.useFakeTimers()
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
      const HlsMod = (await import('hls.js/dist/hls.light.mjs')).default as unknown as { isSupported: ReturnType<typeof vi.fn> }
      HlsMod.isSupported.mockReturnValue(false)
      vi.spyOn(kinopub, 'refreshTVChannelUrl').mockResolvedValue(null)

      const openedUrls: string[] = []
      let state: AVPlayState = 'NONE'
      let listener!: AVPlayListener
      const avApi: AVPlayApi = {
        open: vi.fn((u: string) => { openedUrls.push(u); state = 'IDLE' }),
        close: vi.fn(() => { state = 'NONE' }),
        getState: vi.fn(() => state),
        setDisplayRect: vi.fn(),
        setDisplayMethod: vi.fn(),
        setListener: vi.fn(l => { listener = l }),
        prepareAsync: vi.fn((ok, fail) => {
          const lastUrl = openedUrls[openedUrls.length - 1] || ''
          if (lastUrl.includes('B-404')) {
            fail?.('PLAYER_ERROR_INVALID_URI')
            return
          }
          state = 'READY'
          ok()
        }),
        play: vi.fn(() => { state = 'PLAYING' }),
        pause: vi.fn(() => { state = 'PAUSED' }),
        stop: vi.fn(() => { state = 'IDLE' }),
        seekTo: vi.fn((_ms, ok) => ok?.()),
        getDuration: vi.fn(() => 0),
        getCurrentTime: vi.fn(() => 0),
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

      const channels: kinopub.TVChannel[] = [
        { id: 10, title: 'AV A', url: 'https://cdn.test/av-A.m3u8' },
        { id: 20, title: 'AV B', url: 'https://cdn.test/av-B-404.m3u8' },
        { id: 30, title: 'AV C', url: 'https://cdn.test/av-C.m3u8' }
      ]

      function AvLiveHarness() {
        const [active, setActive] = useState({ channel: channels[0], index: 0 })
        return (
          <I18nProvider>
            <SamsungLivePlayerScreen
              url={active.channel.url!}
              title={active.channel.title}
              channelId={active.channel.id}
              channels={channels}
              channelIndex={active.index}
              onSelectChannel={(ch, idx) => setActive({ channel: ch, index: idx })}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )
      }

      try {
        render(<AvLiveHarness />)
        await flushMicrotasks()
        expect(openedUrls[openedUrls.length - 1]).toBe('https://cdn.test/av-A.m3u8')
        // Advance AVPlay clock on A (baseline 500ms -> advancing 1500ms)
        act(() => {
          listener.oncurrentplaytime(500)
          listener.oncurrentplaytime(1500)
        })
        await flushMicrotasks()

        // Zap to B (fails prepareAsync, never advances clock)
        fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })
        await act(async () => { await vi.advanceTimersByTimeAsync(310) })
        await flushMicrotasks()
        expect(openedUrls[openedUrls.length - 1]).toBe('https://cdn.test/av-B-404.m3u8')

        // Zap to C and confirm via advancing AVPlay clock
        fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })
        await act(async () => { await vi.advanceTimersByTimeAsync(310) })
        await flushMicrotasks()
        expect(openedUrls[openedUrls.length - 1]).toBe('https://cdn.test/av-C.m3u8')
        act(() => {
          listener.oncurrentplaytime(500)
          listener.oncurrentplaytime(1500)
        })
        await flushMicrotasks()

      // PRE_CH MUST switch back to A (NEVER failed B!)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PRE_CH })
      await flushMicrotasks()
      expect(openedUrls[openedUrls.length - 1]).toBe('https://cdn.test/av-A.m3u8')
      } finally {
        HlsMod.isSupported.mockReturnValue(true)
      }
    })

    it('Round 2 #4: unifies OSD label, drawer button, PRE_CH (10190), and 0 (48) when switching to a URL-less channel B', async () => {
      vi.useFakeTimers()
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

      const channels: kinopub.TVChannel[] = [
        { id: 1, title: 'Channel A', url: 'https://cdn.test/A.m3u8' },
        { id: 2, title: 'Channel B (No URL)', url: '' },
        { id: 3, title: 'Channel C', url: 'https://cdn.test/C.m3u8' }
      ]

      function UrlLessLiveHarness({ startIndex }: { startIndex: number }) {
        const [active, setActive] = useState({ channel: channels[startIndex], index: startIndex })
        return (
          <I18nProvider>
            <SamsungLivePlayerScreen
              url={active.channel.url!}
              title={active.channel.title}
              channelId={active.channel.id}
              channels={channels}
              channelIndex={active.index}
              onSelectChannel={(ch, idx) => setActive({ channel: ch, index: idx })}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )
      }

      // Case 1: Confirmed history [A] -> CH+ to URL-less B -> OSD shows A, PRE_CH and 0 both reload A and clear error!
      const { unmount } = render(<UrlLessLiveHarness startIndex={0} />)
      await flushMicrotasks()
      await confirmMsePlaying()

      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP }) // -> B (no URL)
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flushMicrotasks()
      expect(document.querySelector('.samsung-message[role="alert"]')).not.toBeNull()
      // Open toolbar to confirm OSD label matches PRE_CH target (Channel A)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.UP })
      expect(document.body.textContent).toContain('Channel A')

      const countBeforePreCh = hlsInstances.length
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PRE_CH })
      await flushMicrotasks()
      expect(hlsInstances.length).toBe(countBeforePreCh + 1)
      expect(hlsInstances[hlsInstances.length - 1].loadSource).toHaveBeenCalledWith('https://cdn.test/A.m3u8')
      expect(document.querySelector('.samsung-message[role="alert"]')).toBeNull()
      unmount()

      // Case 2: Confirmed history [C -> A] -> CH+ to URL-less B -> OSD promises A, and 0 / PRE_CH MUST load A (NOT C!)
      hlsInstances.length = 0
      render(<UrlLessLiveHarness startIndex={2} />) // Start on C
      await flushMicrotasks()
      expect(hlsInstances[0].loadSource).toHaveBeenCalledWith('https://cdn.test/C.m3u8')
      await confirmMsePlaying()

      // CH+ wraps C (index 2) -> A (index 0) and confirm A
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flushMicrotasks()
      expect(hlsInstances[hlsInstances.length - 1].loadSource).toHaveBeenCalledWith('https://cdn.test/A.m3u8')
      await confirmMsePlaying()

      // CH+ moves A (index 0) -> B (index 1, no URL)
      fireEvent.keyDown(document, { keyCode: KEY_CODES.CHANNEL_UP })
      await act(async () => { await vi.advanceTimersByTimeAsync(310) })
      await flushMicrotasks()
      expect(document.querySelector('.samsung-message[role="alert"]')).not.toBeNull()

      // Pressing '0' (KEY_CODES.ZERO) MUST switch to A (matching the displayed Previous Channel label), NEVER C!
      const countBeforeZero = hlsInstances.length
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ZERO })
      await flushMicrotasks()
      expect(hlsInstances.length).toBe(countBeforeZero + 1)
      expect(hlsInstances[hlsInstances.length - 1].loadSource).toHaveBeenCalledWith('https://cdn.test/A.m3u8')
      expect(document.querySelector('.samsung-message[role="alert"]')).toBeNull()
    })
  })

  describe('Findings #6 & #7 (#81): Empty filtered page 1 auto-scan/Load more & remount focus restore beyond page 1', () => {
    it('scans empty filtered page 1 under hideAnime and offers focusable Load more when batch cap is reached', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])

      // Case A: page 1 filtered to [] (total=3), page 2 has normal movies -> automatically advances to page 2!
      const searchSpy = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        if (params.page === 1) {
          return { items: [], pagination: { current: 1, total: 3, totalItems: 100, perpage: 48 } }
        }
        return {
          items: [makeMovie(201, 'Normal Film Page 2')],
          pagination: { current: 2, total: 3, totalItems: 100, perpage: 48 }
        }
      })

      const { unmount } = render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialQuery="demo"
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(screen.getByText('Normal Film Page 2')).toBeDefined()
      })
      expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2])
      expect(document.querySelector('.search-empty')).toBeNull()
      unmount()

      // Case B: pages 1..4 filtered to [] (total=6), page 5 has movies -> stops at batch cap 4 & offers D-pad focusable Load more!
      searchSpy.mockReset()
      searchSpy.mockImplementation(async (params) => {
        const page = params.page || 1
        if (page <= 4) {
          return { items: [], pagination: { current: page, total: 6, totalItems: 288, perpage: 48 } }
        }
        return {
          items: [makeMovie(501, 'Normal Film Page 5')],
          pagination: { current: page, total: 6, totalItems: 288, perpage: 48 }
        }
      })

      render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialQuery="anime"
          />
        </I18nProvider>
      )

      // Stops after 4 scanned empty pages and exposes focused Load more control (not dead-end No results found)
      await waitFor(() => {
        const btn = document.querySelector('.search-empty-more .error-retry-button.focused')
        expect(btn).not.toBeNull()
      })
      expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2, 3, 4])
      expect(document.querySelector('.search-empty')).toBeNull()

      // Pressing OK loads page 5 and displays its cards!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      await waitFor(() => {
        expect(screen.getByText('Normal Film Page 5')).toBeDefined()
      })
      expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2, 3, 4, 5])
    })

    it('restores initialFocusIndex=65 across page 2 on remount without clamping to 47 and cancels restore on explicit D-pad navigation', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])
      const page1 = Array.from({ length: 48 }, (_, i) => makeMovie(i + 1, `Item ${i + 1}`))
      const page2 = Array.from({ length: 48 }, (_, i) => makeMovie(49 + i, `Item ${49 + i}`))

      vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        if (params.page === 2) {
          return { items: page2, pagination: { current: 2, total: 2, totalItems: 96, perpage: 48 } }
        }
        return { items: page1, pagination: { current: 1, total: 2, totalItems: 96, perpage: 48 } }
      })

      const onSelectItem = vi.fn()
      const onFocusChange = vi.fn()
      const { unmount } = render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={onSelectItem}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'matrix', field: undefined, type: null }}
            initialFocusIndex={65}
            onFocusChange={onFocusChange}
          />
        </I18nProvider>
      )

      // Must NOT clamp to 47; automatically fetches page 2 and restores index 65 (id 66).
      await waitFor(() => {
        expect(onFocusChange).toHaveBeenLastCalledWith(65, 66)
      })
      expect(onFocusChange).not.toHaveBeenCalledWith(47, 48)

      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      expect(onSelectItem).toHaveBeenCalledWith(66, expect.objectContaining({ id: 66 }))
      unmount()

      // Explicit user navigation during page-2 load MUST cancel pending restore!
      let resolvePage2!: (res: { items: kinopub.MovieItem[]; pagination: kinopub.Pagination }) => void
      vi.spyOn(kinopub, 'searchItems')
        .mockResolvedValueOnce({ items: page1, pagination: { current: 1, total: 2, totalItems: 96, perpage: 48 } })
        .mockImplementationOnce(() => new Promise(res => { resolvePage2 = res }))

      const onFocus2 = vi.fn()
      render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'matrix', field: undefined, type: null }}
            initialFocusIndex={65}
            onFocusChange={onFocus2}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(resolvePage2).toBeDefined()
      })

      // User explicitly presses Back to move to query (or navigates left/up) -> cancels pending restore!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.BACK })
      resolvePage2({ items: page2, pagination: { current: 2, total: 2, totalItems: 96, perpage: 48 } })
      await flushMicrotasks()
      expect(onFocus2).not.toHaveBeenCalledWith(65, 66)
    })

    it('Round 2 #2: pauses auto-load after 4 empty filtered pages on non-empty grid (never scanning 33 pages) and restores focus after empty/duplicate last-page Retry', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])
      const page1 = Array.from({ length: 48 }, (_, i) => makeMovie(i + 1, `Film ${i + 1}`))

      // Case A: page 1 has 48 films, pages 2..33 are all filtered out ([]), total=33.
      const searchSpy = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        const page = params.page || 1
        return {
          items: page === 1 ? page1 : [],
          pagination: { current: page, total: 33, totalItems: 33 * 48, perpage: 48 }
        }
      })

      const { unmount } = render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialQuery="test"
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(document.querySelectorAll('.search-results-grid .movie-card').length).toBeGreaterThan(0)
      })
      expect(searchSpy).toHaveBeenCalledTimes(1)

      // Navigate to bottom row (id 43) and stop input -> must scan ONLY 1 bounded batch (pages 2..5), NOT all 33 pages!
      // Default jsdom grid itemsPerRow = 6 -> 7 Down presses reaches row 7 (index 42, id 43).
      for (let i = 0; i < 7; i += 1) {
        fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
      }

      await waitFor(() => {
        expect(document.querySelector('.search-load-more-error .error-retry-button')).not.toBeNull()
      })
      // Ordinary pagination footer (NOT restore-paused) MUST render BELOW VirtualGrid!
      const gridEl = document.querySelector('.category-grid-container') as HTMLElement
      const footerEl = document.querySelector('.search-load-more-error') as HTMLElement
      expect(document.querySelector('.search-restore-banner')).toBeNull()
      expect(Boolean(gridEl.compareDocumentPosition(footerEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
      await flushMicrotasks(12)
      expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2, 3, 4, 5])

      // Down moves focus onto the Load more button; OK triggers exactly ONE more bounded batch (pages 6..9)!
      fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
      expect(document.querySelector('.search-load-more-error .error-retry-button.focused')).not.toBeNull()
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      await waitFor(() => {
        expect(searchSpy).toHaveBeenCalledTimes(9)
      })
      await flushMicrotasks(12)
      expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
      unmount()

      // Case B: page 2 (last page, total=2) fails once, then Retry returns [] (and duplicate IDs in second sub-case).
      // Focus MUST return immediately to saved id 43 so OK opens id 43!
      for (const retryItems of [[], [page1[0], page1[1]]]) {
        let page2Attempts = 0
        searchSpy.mockReset()
        searchSpy.mockImplementation(async (params) => {
          if (params.page === 1) {
            return { items: page1, pagination: { current: 1, total: 2, totalItems: 96, perpage: 48 } }
          }
          page2Attempts += 1
          if (page2Attempts === 1) {
            throw new Error('Temporary page 2 failure')
          }
          return { items: retryItems, pagination: { current: 2, total: 2, totalItems: 96, perpage: 48 } }
        })

        const onSelectItem = vi.fn()
        const rendered = render(
          <I18nProvider>
            <SearchScreen
              onBack={vi.fn()}
              onSelectItem={onSelectItem}
              onNavigateToMenu={vi.fn()}
              isActive={true}
              initialQuery="retry"
            />
          </I18nProvider>
        )

        await waitFor(() => {
          expect(document.querySelectorAll('.search-results-grid .movie-card').length).toBeGreaterThan(0)
        })
        for (let i = 0; i < 7; i += 1) {
          fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
        }
        await waitFor(() => {
          expect(document.querySelector('.search-load-more-error .error-retry-button')).not.toBeNull()
        })

        // Down -> Retry button -> OK retries page 2 (empty or duplicates on final page)
        fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
        expect(document.querySelector('.search-load-more-error .error-retry-button.focused')).not.toBeNull()
        fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })

        await waitFor(() => {
          expect(document.querySelector('.search-load-more-error')).toBeNull()
          expect(document.querySelector('.search-results .movie-card.focused')).not.toBeNull()
        })
        fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
        expect(onSelectItem).toHaveBeenCalledWith(43, expect.objectContaining({ id: 43 }))
        rendered.unmount()
      }
    })

    it('Round 2 #3: preserves initialFocusItemId=97 on page 3 across sorted remount (both isolated and with persisted reachedPage)', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])
      const makeYearMovie = (id: number, year: number): kinopub.MovieItem => ({
        ...makeMovie(id, `Film ${id}`),
        year
      })
      const p1 = Array.from({ length: 48 }, (_, i) => makeYearMovie(i + 1, 2023))
      const p2 = Array.from({ length: 48 }, (_, i) => makeYearMovie(49 + i, 2023))
      const p3 = Array.from({ length: 48 }, (_, i) => makeYearMovie(97 + i, i === 0 ? 2026 : 2023))

      const searchSpy = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        const page = params.page || 1
        const items = page === 1 ? p1 : page === 2 ? p2 : p3
        return { items, pagination: { current: page, total: 3, totalItems: 144, perpage: 48 } }
      })

      // Sub-case A: isolated remount with sortMode='year', initialFocusIndex=0, initialFocusItemId=97 (no reachedPage passed)
      const onSelectA = vi.fn()
      const onStateA = vi.fn()
      const first = render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={onSelectA}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'sci', field: undefined, type: null, sortMode: 'year' }}
            initialFocusIndex={0}
            initialFocusItemId={97}
            onStateChange={onStateA}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2, 3])
      })
      await waitFor(() => {
        expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      expect(onSelectA).toHaveBeenCalledWith(97, expect.objectContaining({ id: 97 }))
      // onStateChange persisted sortMode + reachedPage=3 for app.tsx navHistory!
      await waitFor(() => {
        expect(onStateA).toHaveBeenLastCalledWith({
          query: 'sci',
          field: undefined,
          type: null,
          sortMode: 'year',
          reachedPage: 3
        })
      })
      first.unmount()

      // Sub-case B: remount with persisted reachedPage=3 restores item 97 cleanly without losing position!
      searchSpy.mockClear()
      const onSelectB = vi.fn()
      render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={onSelectB}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'sci', field: undefined, type: null, sortMode: 'year', reachedPage: 3 }}
            initialFocusIndex={0}
            initialFocusItemId={97}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(searchSpy.mock.calls.map(c => c[0].page)).toEqual([1, 2, 3])
      })
      await waitFor(() => {
        expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      expect(onSelectB).toHaveBeenCalledWith(97, expect.objectContaining({ id: 97 }))
    })

    it('Round 3 #1: respects 20-page auto-restore cap on the 20/21 boundary (full 48/page and sparse hideAnime) without falling back to film 1', async () => {
      vi.spyOn(kinopub, 'getContentTypes').mockResolvedValue([])
      const makeYearMovie = (id: number, year: number): kinopub.MovieItem => ({
        ...makeMovie(id, `Film ${id}`),
        year
      })

      // 1. Page 20 boundary (id=913 on page 20 has year=2026) -> auto-restores immediately at 20 requests!
      const spy20 = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        const page = params.page || 1
        const baseId = (page - 1) * 48 + 1
        const items = Array.from({ length: 48 }, (_, i) => {
          const id = baseId + i
          return makeYearMovie(id, id === 913 ? 2026 : 2023)
        })
        return { items, pagination: { current: page, total: 21, totalItems: 21 * 48, perpage: 48 } }
      })

      const onSelect20 = vi.fn()
      const r20 = render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={onSelect20}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'deep', field: undefined, type: null, sortMode: 'year', reachedPage: 20 }}
            initialFocusIndex={0}
            initialFocusItemId={913}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(spy20).toHaveBeenCalledTimes(20)
        expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      expect(onSelect20).toHaveBeenCalledWith(913, expect.objectContaining({ id: 913 }))
      r20.unmount()

      // 2. Page 21 boundary — test BOTH full 48/page AND sparse hideAnime (6/page)!
      for (const perPageVisible of [48, 6]) {
        const spy21 = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
          const page = params.page || 1
          const baseId = (page - 1) * 48 + 1
          const items = Array.from({ length: perPageVisible }, (_, i) => {
            const id = baseId + i
            return makeYearMovie(id, id === 961 ? 2026 : 2023)
          })
          return { items, pagination: { current: page, total: 21, totalItems: 21 * 48, perpage: 48 } }
        })

        const onSelect21 = vi.fn()
        const r21 = render(
          <I18nProvider>
            <SearchScreen
              onBack={vi.fn()}
              onSelectItem={onSelect21}
              onNavigateToMenu={vi.fn()}
              isActive={true}
              initialState={{ query: 'deep', field: undefined, type: null, sortMode: 'year', reachedPage: 21 }}
              initialFocusIndex={0}
              initialFocusItemId={961}
            />
          </I18nProvider>
        )

        // Must stop auto-fetching at page 20, focus Load more button, and NEVER highlight/open film 1!
        await waitFor(() => {
          expect(spy21).toHaveBeenCalledTimes(20)
          expect(document.querySelector('.search-load-more-error .error-retry-button.focused')).not.toBeNull()
        })
        expect(document.querySelector('.search-results-grid .movie-card.focused')).toBeNull()
        expect(onSelect21).not.toHaveBeenCalled()

        // Pressing OK on Load more continues restore to page 21 (does NOT open film 1!)
        fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
        expect(onSelect21).not.toHaveBeenCalled()

        await waitFor(() => {
          expect(spy21).toHaveBeenCalledTimes(21)
          expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
        })

        // Next OK activates restored id 961 (NOT id 1)!
        fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
        expect(onSelect21).toHaveBeenCalledWith(961, expect.objectContaining({ id: 961 }))
        r21.unmount()
      }

      // 3. Pressing Down while paused above the grid cancels pending restore and enters row 0;
      //    pressing Up returns to query bar!
      const spyCancel = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        const page = params.page || 1
        const baseId = (page - 1) * 48 + 1
        const items = Array.from({ length: 6 }, (_, i) => makeYearMovie(baseId + i, baseId + i === 961 ? 2026 : 2023))
        return { items, pagination: { current: page, total: 21, totalItems: 21 * 48, perpage: 48 } }
      })
      const onSelectCancel = vi.fn()
      const rCancel = render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={onSelectCancel}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'deep', field: undefined, type: null, sortMode: 'year', reachedPage: 21 }}
            initialFocusIndex={0}
            initialFocusItemId={961}
          />
        </I18nProvider>
      )
      await waitFor(() => {
        expect(spyCancel).toHaveBeenCalledTimes(20)
        expect(document.querySelector('.search-restore-banner .error-retry-button.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.DOWN })
      await waitFor(() => {
        expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
      expect(onSelectCancel).toHaveBeenCalledWith(1, expect.objectContaining({ id: 1 }))
      rCancel.unmount()

      // 4. Round 4 #1: Hidden remount (isActive=false under ItemScreen) -> pauses at page 20 -> becomes active (isActive=true):
      //    single Load more button renders ABOVE VirtualGrid (zero duplicate footer), scrolls ONLY once active,
      //    Up returns to query bar, and OK loads page 21 and focuses id 961!
      const spyHidden = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        const page = params.page || 1
        const baseId = (page - 1) * 48 + 1
        const items = Array.from({ length: 6 }, (_, i) => makeYearMovie(baseId + i, baseId + i === 961 ? 2026 : 2023))
        return { items, pagination: { current: page, total: 21, totalItems: 21 * 48, perpage: 48 } }
      })
      const scrollSpy = vi.fn()
      const origScrollIntoView = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = scrollSpy
      try {
        const onSelectHidden = vi.fn()
        const { rerender } = render(
          <I18nProvider>
            <SearchScreen
              onBack={vi.fn()}
              onSelectItem={onSelectHidden}
              onNavigateToMenu={vi.fn()}
              isActive={false}
              initialState={{ query: 'deep', field: undefined, type: null, sortMode: 'year', reachedPage: 21 }}
              initialFocusIndex={0}
              initialFocusItemId={961}
            />
          </I18nProvider>
        )

        await waitFor(() => {
          expect(spyHidden).toHaveBeenCalledTimes(20)
          expect(document.querySelector('.search-restore-banner .error-retry-button.focused')).not.toBeNull()
        })

        // Exactly ONE Load more button, positioned ABOVE VirtualGrid (.category-grid-container)!
        const buttons = document.querySelectorAll('.search-load-more-error .error-retry-button')
        expect(buttons.length).toBe(1)
        const banner = document.querySelector('.search-restore-banner') as HTMLElement
        const grid = document.querySelector('.category-grid-container') as HTMLElement
        expect(banner).not.toBeNull()
        expect(grid).not.toBeNull()
        expect(Boolean(banner.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

        // While hidden (isActive=false), scrollIntoView MUST NOT fire against 0-height display:none DOM!
        expect(scrollSpy).not.toHaveBeenCalled()

        // Simulate second Back making SearchScreen active (isActive=false -> true)
        const container = document.querySelector('.search-results') as HTMLElement
        container.scrollTop = 500
        rerender(
          <I18nProvider>
            <SearchScreen
              onBack={vi.fn()}
              onSelectItem={onSelectHidden}
              onNavigateToMenu={vi.fn()}
              isActive={true}
              initialState={{ query: 'deep', field: undefined, type: null, sortMode: 'year', reachedPage: 21 }}
              initialFocusIndex={0}
              initialFocusItemId={961}
            />
          </I18nProvider>
        )

        await waitFor(() => {
          expect(scrollSpy).toHaveBeenCalledTimes(1)
        })
        expect(container.scrollTop).toBe(0)

        // OK loads page 21, removes top restore banner, focuses id 961; next OK opens id 961!
        fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
        await waitFor(() => {
          expect(spyHidden).toHaveBeenCalledTimes(21)
          expect(document.querySelector('.search-restore-banner')).toBeNull()
          expect(document.querySelector('.search-results-grid .movie-card.focused')).not.toBeNull()
        })
        fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
        expect(onSelectHidden).toHaveBeenCalledWith(961, expect.objectContaining({ id: 961 }))
      } finally {
        Element.prototype.scrollIntoView = origScrollIntoView
      }

      // 5. Pressing Up from above-grid restore banner moves focus to query bar!
      const spyUp = vi.spyOn(kinopub, 'searchItems').mockImplementation(async (params) => {
        const page = params.page || 1
        const baseId = (page - 1) * 48 + 1
        const items = Array.from({ length: 6 }, (_, i) => makeYearMovie(baseId + i, baseId + i === 961 ? 2026 : 2023))
        return { items, pagination: { current: page, total: 21, totalItems: 21 * 48, perpage: 48 } }
      })
      cleanup()
      render(
        <I18nProvider>
          <SearchScreen
            onBack={vi.fn()}
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
            initialState={{ query: 'deep', field: undefined, type: null, sortMode: 'year', reachedPage: 21 }}
            initialFocusIndex={0}
            initialFocusItemId={961}
          />
        </I18nProvider>
      )
      await waitFor(() => {
        expect(spyUp).toHaveBeenCalledTimes(20)
        expect(document.querySelector('.search-restore-banner .error-retry-button.focused')).not.toBeNull()
      })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.UP })
      await waitFor(() => {
        expect(document.querySelector('.search-input-container.focused')).not.toBeNull()
      })
    })
  })

  describe('Finding #8 (#83): Hardware PAUSE (19) and TIZEN_PLAY_PAUSE (10252) reset seek acceleration', () => {
    it('resets streak on PAUSE (19) and TIZEN_PLAY_PAUSE (10252) so 4x RIGHT -> PAUSE -> RIGHT within 450ms yields +50 sec (not +1:10)', async () => {
      vi.useFakeTimers()
      const mockAv = createMockAvPlay()
      vi.stubGlobal('webapis', {
        avplay: mockAv.api,
        appcommon: { setScreenSaver: vi.fn() }
      })
      saveLocalSettings({ playerType: 'native', enableIntroSkip: false })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://edge.test/long-movie.m3u8"
            files={[{ quality: '1080p', url: { hls: 'https://edge.test/long-movie.m3u8' } }]}
            initialQuality="1080p"
            title="Long Movie"
            itemId={600}
            mediaId={6001}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await flushMicrotasks()
      act(() => mockAv.getListener().oncurrentplaytime(100_000))
      vi.mocked(mockAv.api.seekTo).mockClear()

      // 4 rapid RIGHT presses (no keyup) = +40s, then hardware PAUSE (19), then RIGHT within 450ms!
      for (let i = 0; i < 4; i += 1) {
        if (i > 0) await act(async () => { await vi.advanceTimersByTimeAsync(100) })
        fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.PAUSE }) // keyCode 19
      expect(mockAv.api.pause).toHaveBeenCalledTimes(1)

      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })

      // Must be +50 sec (4*10 + 10), NOT +1:10 (4*10 + 30)!
      expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+50 sec')
      expect(mockAv.api.seekTo).not.toHaveBeenCalled()

      // Single hardware seek fires after 450ms settle
      await act(async () => { await vi.advanceTimersByTimeAsync(460) })
      await flushMicrotasks()
      expect(mockAv.api.seekTo).toHaveBeenCalledTimes(1)
      expect(mockAv.api.seekTo).toHaveBeenCalledWith(150_000, expect.any(Function), expect.any(Function))

      // Same verification for TIZEN_PLAY_PAUSE (10252)
      act(() => mockAv.getListener().oncurrentplaytime(150_000))
      vi.mocked(mockAv.api.seekTo).mockClear()
      for (let i = 0; i < 4; i += 1) {
        if (i > 0) await act(async () => { await vi.advanceTimersByTimeAsync(100) })
        fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.TIZEN_PLAY_PAUSE }) // keyCode 10252
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      fireEvent.keyDown(document, { keyCode: KEY_CODES.RIGHT })

      expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+50 sec')
      await act(async () => { await vi.advanceTimersByTimeAsync(460) })
      await flushMicrotasks()
      expect(mockAv.api.seekTo).toHaveBeenCalledTimes(1)
      expect(mockAv.api.seekTo).toHaveBeenCalledWith(200_000, expect.any(Function), expect.any(Function))
    })
  })

  describe('Finding #15 (#79): End-to-end VOD switch & reconnect diagnostics flow from SamsungPlayerScreen to receiver', () => {
    it('emits vod-engine-switch (from/to) and reconnect (engine/refresh) validated by both client sanitizer and receiver schema', async () => {
      vi.useFakeTimers()
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
      vi.spyOn(kinopub, 'getDeviceInfo').mockResolvedValue({
        id: 1,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [{ id: 1, label: 'NL', selected: 1 }],
          streamingType: [{ id: 1, label: 'HLS', selected: 1 }]
        }
      })
      vi.spyOn(kinopub, 'getMediaLinks').mockResolvedValue({
        files: [{ quality: '1080p', url: { hls: 'https://edge.test/refreshed.m3u8' } }],
        audios: [],
        subtitles: []
      })

      const mockAv = createMockAvPlay()
      vi.stubGlobal('webapis', {
        avplay: mockAv.api,
        appcommon: { setScreenSaver: vi.fn() }
      })
      saveLocalSettings({ playerType: 'native', enableIntroSkip: false })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://edge.test/movie.m3u8"
            files={[{ quality: '1080p', url: { hls: 'https://edge.test/movie.m3u8' } }]}
            initialQuality="1080p"
            title="Diag Movie"
            itemId={700}
            mediaId={7001}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await flushMicrotasks()
      act(() => mockAv.getListener().oncurrentplaytime(100_000))

      // 1. Trigger connection-loss reconnect in AVPlay -> must emit reconnect with actual engine & refresh!
      act(() => {
        mockAv.getListener().onerror('PLAYER_ERROR_CONNECTION_FAILED')
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
      await flushMicrotasks()

      const diagCalls = vi.mocked(diagnostics.playerDiagnostic).mock.calls
      const reconnectCall = diagCalls.find(([evt]) => evt === 'reconnect')
      expect(reconnectCall).toBeDefined()
      const reconnectClient = diagnostics.sanitizeDiagnosticPayload(reconnectCall![0], reconnectCall![1] || {})
      expect(reconnectClient).toMatchObject({
        event: 'reconnect',
        attempt: 1,
        engine: 'avplay',
        refresh: true
      })
      const reconnectServer = validateDiagnosticEvent(reconnectClient)
      expect(reconnectServer).toEqual(reconnectClient)

      // 2. Open Panel 5 (Quick Settings) and toggle VOD engine AVPlay -> MSE!
      fireEvent.keyDown(document, { keyCode: 53 }) // key '5'
      await flushMicrotasks()
      const engineBtn = Array.from(document.querySelectorAll('.player-panel-item')).find(el =>
        (el.textContent || '').includes('AVPlay')
      ) as HTMLElement | undefined
      expect(engineBtn).toBeDefined()
      fireEvent.click(engineBtn!)
      await act(async () => { await vi.advanceTimersByTimeAsync(120) })
      await flushMicrotasks()

      const switchCall = vi.mocked(diagnostics.playerDiagnostic).mock.calls.find(([evt]) => evt === 'vod-engine-switch')
      expect(switchCall).toBeDefined()
      const switchClient = diagnostics.sanitizeDiagnosticPayload(switchCall![0], switchCall![1] || {})
      expect(switchClient).toEqual({
        event: 'vod-engine-switch',
        from: 'avplay',
        to: 'mse'
      })
      expect(validateDiagnosticEvent(switchClient)).toEqual({
        event: 'vod-engine-switch',
        from: 'avplay',
        to: 'mse'
      })
    })
  })
})
