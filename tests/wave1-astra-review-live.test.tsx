import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/preact'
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

describe('Astra Wave 1 review regressions: Live TV Findings #15, #16, #17', () => {
  let avState: AVPlayState
  let avListener: AVPlayListener
  let avApi: AVPlayApi
  const onBack = vi.fn()
  const onSelectChannel = vi.fn()

  const channels = [
    { id: 1, title: 'Channel One', currentTitle: 'News', url: 'https://edge.test/ch1.m3u8' },
    { id: 2, title: 'Channel Two', currentTitle: 'Sports', url: 'https://edge.test/ch2.m3u8' },
    { id: 3, title: 'No Url Channel', currentTitle: 'Offline', url: '' }
  ]

  const key = (keyCode: number) => fireEvent.keyDown(document, { keyCode })
  const flushMicrotasks = async () => {
    await act(async () => {
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve()
      }
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    clearLiveEngineCache()
    hlsInstances.length = 0
    hlsSupported = true
    vi.useFakeTimers()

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
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.mocked(refreshTVChannelUrl).mockResolvedValue('https://edge.test/ch1-fresh.m3u8')
    Element.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('Finding #15a (P1 #21): waiting/playing pairs every 5s with frozen clock do NOT defeat the 12s watchdog', async () => {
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

    await flushMicrotasks()
    expect(hlsInstances.length).toBe(1)
    const video = document.querySelector('video.live-video') as HTMLVideoElement
    video.currentTime = 5
    fireEvent.playing(video)

    // Alternate waiting + playing every 5s while currentTime stays frozen at 5s!
    for (let i = 0; i < 3; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      fireEvent.waiting(video)
      fireEvent.playing(video)
    }

    // Watchdog MUST trigger reconnect (not stuck for 30s)!
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    await flushMicrotasks()
    expect(hlsInstances.length).toBe(2)
    expect(getCachedLiveEngine(1)).toBeUndefined()
  })

  it('Finding #15b (P1 #21): single 1s -> 25s PTS jump after 10.2s waiting establishes baseline and does NOT mark MSE healthy', async () => {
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

    await flushMicrotasks()
    expect(hlsInstances.length).toBe(1)
    const video = document.querySelector('video.live-video') as HTMLVideoElement
    video.currentTime = 1
    fireEvent.playing(video)

    // Enter waiting for 10.2s, then jump straight to 25s on a single timeupdate tick!
    fireEvent.waiting(video)
    await act(async () => { await vi.advanceTimersByTimeAsync(10200) })
    fireEvent.playing(video)
    video.currentTime = 25
    fireEvent.timeUpdate(video)

    // Single PTS jump after buffering MUST NOT mark MSE healthy or cache it!
    expect(getCachedLiveEngine(1)).toBeUndefined()
  })

  it('Finding #16 (P1 #23): selecting a URL-less channel invalidates old run without diverging committed channel from parent on hidden/visible', async () => {
    vi.mocked(refreshTVChannelUrl).mockImplementation(async (id: number) => `https://edge.test/ch${id}-fresh.m3u8`)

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

    await flushMicrotasks()
    expect(hlsInstances.length).toBe(1)

    // Open channel list (OK), move down x2 to Channel 3 (no URL), press OK.
    key(KEY_CODES.ENTER)
    key(KEY_CODES.DOWN)
    key(KEY_CODES.DOWN)
    key(KEY_CODES.ENTER)

    expect(onSelectChannel).not.toHaveBeenCalled()
    expect(document.querySelector('.samsung-message[role="alert"]')).not.toBeNull()

    // Background & foreground -> MUST refresh & resume parent's committed Channel 1, NOT URL-less Channel 3!
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    await flushMicrotasks()
    expect(refreshTVChannelUrl).toHaveBeenCalledWith(1, expect.any(AbortSignal))
    expect(refreshTVChannelUrl).not.toHaveBeenCalledWith(3, expect.anything())
  })

  it('Finding #17 (P1 #25): manual refresh (Up + OK) immediately after MSE format error still honors remaining rAF + 50ms decoder release before AVPlay.open', async () => {
    // Fast immediate URL refresh so it returns well before rAF + 50ms elapses!
    vi.mocked(refreshTVChannelUrl).mockResolvedValue('https://edge.test/ch1-fast.m3u8')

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

    await flushMicrotasks()
    expect(hlsInstances.length).toBe(1)

    // Fatal MSE codec error tears down MSE and enters rAF + 50ms decoder release wait.
    act(() => {
      hlsInstances[0].emit('hlsError', {
        fatal: true,
        type: 'mediaError',
        details: 'manifestIncompatibleCodecsError'
      })
    })
    expect(hlsInstances[0].destroy).toHaveBeenCalledOnce()
    expect(avApi.open).not.toHaveBeenCalled()

    // Immediately press Up + OK (manual refresh) BEFORE rAF + 50ms settles!
    key(KEY_CODES.UP)
    key(KEY_CODES.ENTER)

    // Flush microtasks so fast refreshTVChannelUrl resolves -> AVPlay.open MUST STILL wait for rAF + 50ms!
    await flushMicrotasks()
    expect(refreshTVChannelUrl).toHaveBeenCalledTimes(1)
    expect(avApi.open).not.toHaveBeenCalled()

    // Once rAF + 50ms elapses, AVPlay.open fires cleanly with the fresh URL!
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    await flushMicrotasks()
    expect(avApi.open).toHaveBeenCalledWith('https://edge.test/ch1-fast.m3u8')
  })

  it('R2 #10 (P1 #25): starts 50ms decoder-release timer strictly AFTER 20ms rAF completes (not open at 69ms, opens at 70ms) even after cancelled+retried manual refresh', async () => {
    vi.mocked(refreshTVChannelUrl).mockResolvedValue('https://edge.test/ch1-exact-70ms.m3u8')

    // Controlled 20ms rAF clock so we can assert the exact 69ms vs 70ms boundary (20ms rAF + 50ms settle).
    const rafTimers = new Map<number, number>()
    let nextRafId = 1
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      const id = nextRafId++
      const handle = window.setTimeout(() => {
        rafTimers.delete(id)
        cb(Date.now())
      }, 20)
      rafTimers.set(id, handle)
      return id
    })
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
      const handle = rafTimers.get(id)
      if (handle !== undefined) {
        window.clearTimeout(handle)
        rafTimers.delete(id)
      }
    })

    try {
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

      await flushMicrotasks()
      expect(hlsInstances.length).toBe(1)

      // Fatal MSE format error at t=0ms tears down MSE and starts rAF(20ms) + 50ms wait.
      act(() => {
        hlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })
      expect(hlsInstances[0].destroy).toHaveBeenCalledOnce()

      // Immediately press Up + OK (manual refresh) at t=0ms -> cancels auto-switch and retries with instant URL refresh.
      key(KEY_CODES.UP)
      key(KEY_CODES.ENTER)
      await flushMicrotasks()
      expect(refreshTVChannelUrl).toHaveBeenCalledTimes(1)

      // t=49ms: NOT opened yet.
      await act(async () => { await vi.advanceTimersByTimeAsync(49) })
      expect(avApi.open).not.toHaveBeenCalled()

      // t=50ms (would falsely open if rAF latency were counted inside the 50ms window!): STILL NOT opened!
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(avApi.open).not.toHaveBeenCalled()

      // t=69ms (1ms before 20ms rAF + 50ms settle boundary): STILL NOT opened!
      await act(async () => { await vi.advanceTimersByTimeAsync(19) })
      expect(avApi.open).not.toHaveBeenCalled()

      // t=70ms (exact 20ms rAF + 50ms settle boundary): AVPlay.open fires!
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      await flushMicrotasks()
      expect(avApi.open).toHaveBeenCalledWith('https://edge.test/ch1-exact-70ms.m3u8')
    } finally {
      rafSpy.mockRestore()
      cancelRafSpy.mockRestore()
    }
  })

  it('R2 #10b (P1 #25): cancelling AFTER rAF finished (t=30ms) preserves exact remaining 40ms until t=70ms, while direct AVPlay startup has 0ms delay', async () => {
    vi.mocked(refreshTVChannelUrl).mockResolvedValue('https://edge.test/ch1-after-raf.m3u8')

    const rafTimers = new Map<number, number>()
    let nextRafId = 1
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      const id = nextRafId++
      const handle = window.setTimeout(() => {
        rafTimers.delete(id)
        cb(Date.now())
      }, 20)
      rafTimers.set(id, handle)
      return id
    })
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
      const handle = rafTimers.get(id)
      if (handle !== undefined) {
        window.clearTimeout(handle)
        rafTimers.delete(id)
      }
    })

    try {
      const { unmount } = render(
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

      await flushMicrotasks()
      expect(hlsInstances.length).toBe(1)

      // MSE error at t=0ms -> rAF finishes at t=20ms (deadline = 70ms).
      act(() => {
        hlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })

      // Advance to t=30ms (rAF already done at 20ms, 40ms remaining in 50ms settle window).
      await act(async () => { await vi.advanceTimersByTimeAsync(30) })
      expect(avApi.open).not.toHaveBeenCalled()

      // Press Up + OK at t=30ms -> cancels timer and retries immediately.
      key(KEY_CODES.UP)
      key(KEY_CODES.ENTER)
      await flushMicrotasks()

      // t=69ms: STILL NOT open!
      await act(async () => { await vi.advanceTimersByTimeAsync(39) })
      expect(avApi.open).not.toHaveBeenCalled()

      // t=70ms: opens with refreshed URL!
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      await flushMicrotasks()
      expect(avApi.open).toHaveBeenCalledWith('https://edge.test/ch1-after-raf.m3u8')
      unmount()

      // Direct AVPlay first startup (when MSE is unsupported) opens immediately with 0ms delay.
      hlsSupported = false
      avApi.open.mockClear()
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
      await flushMicrotasks()
      expect(avApi.open).toHaveBeenCalledWith(channels[0].url)
    } finally {
      hlsSupported = true
      rafSpy.mockRestore()
      cancelRafSpy.mockRestore()
    }
  })
})
