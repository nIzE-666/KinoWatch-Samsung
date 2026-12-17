import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import { KEY_CODES } from '../src/hooks'
import type { AVPlayApi, AVPlayListener, AVPlayState } from '../src/tizen/avplay'

type HlsHandler = (event: string, data: Record<string, unknown>) => void

const hlsInstances: MockHlsInstance[] = []
let hlsSupported = true

class MockHlsInstance {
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

  constructor() {
    hlsInstances.push(this)
  }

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
  const HlsMock = vi.fn(() => new MockHlsInstance())
  ;(HlsMock as unknown as { isSupported: () => boolean }).isSupported = vi.fn(() => hlsSupported)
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

vi.mock('../src/api/kinopub', () => ({
  refreshTVChannelUrl: vi.fn()
}))

import { refreshTVChannelUrl } from '../src/api/kinopub'
import {
  SamsungLivePlayerScreen,
  clearLiveEngineCache,
  getCachedLiveEngine
} from '../src/screens/SamsungLivePlayerScreen'

describe('Wave 1 P1 #21-#25 regressions: Live TV clock gate, watchdog phases, zap isolation, pause intent, decoder settle', () => {
  let avState: AVPlayState
  let avListener: AVPlayListener
  let avApi: AVPlayApi
  let playSpy: ReturnType<typeof vi.spyOn>
  let pauseSpy: ReturnType<typeof vi.spyOn>
  const onBack = vi.fn()
  const onSelectChannel = vi.fn()

  const channels = [
    { id: 1, title: 'Channel A', currentTitle: 'Show A', url: 'https://edge.test/chA.m3u8' },
    { id: 2, title: 'Channel B', currentTitle: 'Show B', url: 'https://edge.test/chB.m3u8' },
    { id: 3, title: 'Broken Channel', currentTitle: 'None', url: '' }
  ]

  const key = (keyCode: number) => fireEvent.keyDown(document, { keyCode })

  beforeEach(() => {
    vi.clearAllMocks()
    clearLiveEngineCache()
    hlsInstances.length = 0
    hlsSupported = true
    vi.useFakeTimers({ shouldAdvanceTime: true })

    avState = 'NONE'
    avApi = {
      open: vi.fn(() => { avState = 'IDLE' }),
      close: vi.fn(() => { avState = 'NONE' }),
      getState: vi.fn(() => avState),
      setDisplayRect: vi.fn(),
      setDisplayMethod: vi.fn(),
      setListener: vi.fn(l => { avListener = l }),
      prepareAsync: vi.fn(success => { avState = 'READY'; success() }),
      play: vi.fn(() => { avState = 'PLAYING'; avListener.oncurrentplaytime(1000) }),
      pause: vi.fn(() => { avState = 'PAUSED' }),
      stop: vi.fn(() => { avState = 'IDLE' }),
      seekTo: vi.fn(),
      getDuration: vi.fn(() => 0),
      getCurrentTime: vi.fn(() => 0),
      getTotalTrackInfo: vi.fn(() => []),
      setSelectTrack: vi.fn(),
      setSilentSubtitle: vi.fn(),
      getStreamingProperty: vi.fn(() => 'TRUE'),
      setStreamingProperty: vi.fn(),
      setBufferingParam: vi.fn(),
      setTimeoutForBuffering: vi.fn()
    }
    vi.stubGlobal('webapis', {
      avplay: avApi,
      appcommon: { setScreenSaver: vi.fn() }
    })
    playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.mocked(refreshTVChannelUrl).mockResolvedValue('https://edge.test/chA-fresh.m3u8')
    Element.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('#21 Genuine media clock advancement for health gate & stall watchdog', () => {
    it('does NOT cache engine or reset stall timer when currentTime stays frozen despite incoming FRAG_BUFFERED events', async () => {
      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))
      const video = document.querySelector('video.live-video') as HTMLVideoElement
      video.currentTime = 5
      fireEvent.playing(video)

      // Network keeps delivering fragments every 2s, but video.currentTime remains frozen at 5s!
      for (let i = 0; i < 6; i++) {
        await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
        act(() => hlsInstances[0].emit('hlsFragBuffered'))
      }

      // Engine MUST NOT be cached as healthy, and 12s stall watchdog must trigger reconnect!
      expect(getCachedLiveEngine(1)).toBeUndefined()
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      await waitFor(() => expect(hlsInstances.length).toBe(2))
    })

    it('does NOT push bufferingSince forward on repeated waiting events so 12s stall still triggers on time', async () => {
      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))
      const video = document.querySelector('video.live-video') as HTMLVideoElement
      fireEvent.playing(video)
      fireEvent.waiting(video)

      // Emit repeated waiting events every 4s (3 x 4s = 12s since FIRST waiting).
      for (let i = 0; i < 3; i++) {
        await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
        fireEvent.waiting(video)
      }

      // Watchdog must trigger reconnect despite repeated waiting events.
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      await waitFor(() => expect(hlsInstances.length).toBe(2))
    })
  })

  describe('#22 Phase-separated watchdog & immediate seq invalidation on failure', () => {
    it('does NOT abort a slow 11s refreshTVChannelUrl or a 15s AVPlay prepare with the 12s playback watchdog', async () => {
      // Disable MSE so Live starts on AVPlay directly.
      hlsSupported = false
      let resolvePrepare!: () => void
      vi.mocked(avApi.prepareAsync).mockImplementation((success) => {
        resolvePrepare = () => { avState = 'READY'; success() }
      })

      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.open).toHaveBeenCalledTimes(1))

      // 15s inside AVPlay prepareAsync (still below AVPlay's own 20s/35s timeout) -> watchdog MUST NOT abort it!
      await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
      expect(avApi.close).not.toHaveBeenCalled()
      expect(avApi.open).toHaveBeenCalledTimes(1)

      // Prepare finishes cleanly at 15s -> playback begins!
      act(() => resolvePrepare())
      await waitFor(() => expect(avApi.play).toHaveBeenCalledTimes(1))
    })

    it('invalidates failed run seq immediately so an in-flight slow refresh cannot launch during reconnect backoff', async () => {
      let resolveRefresh!: (url: string) => void
      vi.mocked(refreshTVChannelUrl).mockImplementation(() => new Promise(resolve => { resolveRefresh = resolve }))

      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))

      // Trigger manual refresh (enters refresh phase for 11s — watchdog must NOT abort it!).
      key(KEY_CODES.UP)
      key(KEY_CODES.ENTER)
      await waitFor(() => expect(refreshTVChannelUrl).toHaveBeenCalledTimes(1))

      await act(async () => { await vi.advanceTimersByTimeAsync(11000) })
      expect(hlsInstances.length).toBe(1) // Still awaiting refresh, not prematurely killed by watchdog!

      // Resolve slow refresh at 11s -> MSE starts with a fresh full 12s prepare budget!
      act(() => resolveRefresh('https://edge.test/chA-slow-fresh.m3u8'))
      await waitFor(() => expect(hlsInstances.length).toBe(2))
      expect(hlsInstances[1].loadSource).toHaveBeenCalledWith('https://edge.test/chA-slow-fresh.m3u8')

      // Advance 5s into prepare (total 16s since click, only 5s into prepare) -> still NOT killed!
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(hlsInstances.length).toBe(2)
    })
  })

  describe('#23 Preview vs committed channel isolation during 300ms zap debounce', () => {
    it('isolates Channel A error during 300ms zap debounce from Channel B and rolls back preview on hidden', async () => {
      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onSelectChannel={onSelectChannel}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))

      // Press ChannelUp -> banner previews Channel B, but Channel A is still the committed channel!
      key(KEY_CODES.CHANNEL_UP)
      expect(screen.getByText('Channel B')).toBeDefined()
      expect(onSelectChannel).not.toHaveBeenCalled()

      // Channel A hits a fatal codec error during the 300ms debounce window -> fallback runs on Channel A, NOT Channel B!
      act(() => {
        hlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(120) })
      expect(avApi.open).toHaveBeenCalledWith(channels[0].url)
      expect(avApi.open).not.toHaveBeenCalledWith(channels[1].url)

      // Now document becomes hidden BEFORE 300ms commit -> pending zap cancels & preview rolls back to Channel A!
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))
      expect(onSelectChannel).not.toHaveBeenCalled()
      expect(screen.getByText('Channel A')).toBeDefined()

      // Returning visible reconnects committed Channel A (not uncommitted Channel B).
      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))
      await waitFor(() => expect(refreshTVChannelUrl).toHaveBeenCalledWith(1, expect.any(AbortSignal)))
    })

    it('bumps seq before tearing down when committing a channel with missing URL', async () => {
      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))
      // Open channel list (OK), move down x2 to Broken Channel (url=''), press OK.
      key(KEY_CODES.ENTER)
      key(KEY_CODES.DOWN)
      key(KEY_CODES.DOWN)
      key(KEY_CODES.ENTER)

      expect(screen.getByRole('alert')).toBeDefined()
      // Late error from previous Channel A instance must be ignored because seq bumped on commit!
      act(() => {
        hlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(avApi.open).not.toHaveBeenCalled()
    })
  })

  describe('#24 Respect Pause intent across all Live autoplay paths', () => {
    it('does NOT call video.play() when Pause is pressed before MANIFEST_PARSED or FRAG_BUFFERED in MSE', async () => {
      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))
      playSpy.mockClear()
      pauseSpy.mockClear()

      // User presses Pause during startup before MANIFEST_PARSED!
      key(KEY_CODES.PAUSE)

      act(() => {
        hlsInstances[0].emit('hlsManifestParsed')
        hlsInstances[0].emit('hlsFragBuffered')
      })

      expect(playSpy).not.toHaveBeenCalled()

      // Even if a late native playing event fires, it must immediately pause again!
      const video = document.querySelector('video.live-video') as HTMLVideoElement
      fireEvent.playing(video)
      expect(pauseSpy).toHaveBeenCalled()
    })

    it('honors Pause pressed during AVPlay prepareAsync so stream pauses upon ready', async () => {
      hlsSupported = false
      let resolvePrepare!: () => void
      vi.mocked(avApi.prepareAsync).mockImplementation((success) => {
        resolvePrepare = () => { avState = 'READY'; success() }
      })

      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.open).toHaveBeenCalledTimes(1))

      // Press Pause while prepareAsync is still pending!
      key(KEY_CODES.PAUSE)

      act(() => resolvePrepare())
      await waitFor(() => expect(avApi.pause).toHaveBeenCalled())
    })
  })

  describe('#25 Cancellable MSE -> AVPlay decoder settle window without slowing single-engine startups', () => {
    it('cancels pending MSE -> AVPlay settle window cleanly if document becomes hidden before avplay.open', async () => {
      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(hlsInstances.length).toBe(1))

      // Trigger MSE -> AVPlay fallback via fatal codec error.
      act(() => {
        hlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })

      // Immediately after MSE teardown (before rAF + 50ms settle finishes), avplay.open has NOT been called yet!
      expect(hlsInstances[0].destroy).toHaveBeenCalledOnce()
      expect(avApi.open).not.toHaveBeenCalled()

      // Hide document during settle window -> settle is cancelled and avplay.open MUST NOT fire!
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))

      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(avApi.open).not.toHaveBeenCalled()
    })

    it('starts AVPlay immediately with zero settle delay on ordinary single-engine AVPlay startup', async () => {
      hlsSupported = false

      render(
        <I18nProvider>
          <SamsungLivePlayerScreen
            url={channels[0].url}
            title={channels[0].title}
            channelId={channels[0].id}
            channels={channels}
            channelIndex={0}
            onBack={onBack}
          />
        </I18nProvider>
      )

      // No timer advance needed — AVPlay opens synchronously on single-engine startup!
      await act(async () => { await Promise.resolve() })
      expect(avApi.open).toHaveBeenCalledTimes(1)
    })
  })
})
