import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../../src/i18n'
import { KEY_CODES } from '../../src/hooks'
import type { AVPlayApi, AVPlayListener, AVPlayState } from '../../src/tizen/avplay'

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

vi.mock('../../src/api/kinopub', () => ({
  refreshTVChannelUrl: vi.fn()
}))

import { refreshTVChannelUrl } from '../../src/api/kinopub'
import {
  SamsungLivePlayerScreen,
  clearLiveEngineCache,
  getCachedLiveEngine
} from '../../src/screens/SamsungLivePlayerScreen'

describe('SamsungLivePlayerScreen', () => {
  let avState: AVPlayState
  let avListener: AVPlayListener
  let avApi: AVPlayApi
  let setScreenSaver: ReturnType<typeof vi.fn>
  const onBack = vi.fn()
  const onSelectChannel = vi.fn()

  const channels = [
    { id: 1, title: 'Channel One', currentTitle: 'Morning News', url: 'https://edge.test/ch1.m3u8?token=a' },
    { id: 2, title: 'Sports HD', currentTitle: 'Live Match', url: 'https://edge.test/ch2.m3u8?token=b' },
    { id: 3, title: 'Cinema Live', currentTitle: 'Action Film', url: 'https://edge.test/ch3.m3u8?token=c' }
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
    setScreenSaver = vi.fn()
    vi.stubGlobal('webapis', {
      avplay: avApi,
      appcommon: { setScreenSaver }
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.mocked(refreshTVChannelUrl).mockResolvedValue('https://edge.test/ch1-fresh.m3u8?token=new')
    Element.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('starts on MSE by default for HLS live channels with Live UI badges and no VOD controls', async () => {
    render(
      <I18nProvider>
        <SamsungLivePlayerScreen
          url={channels[0].url}
          title={channels[0].title}
          channelId={channels[0].id}
          currentTitle={channels[0].currentTitle}
          channels={channels}
          channelIndex={0}
          onBack={onBack}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(hlsInstances.length).toBe(1))
    expect(hlsInstances[0].loadSource).toHaveBeenCalledWith(channels[0].url)
    expect(avApi.open).not.toHaveBeenCalled()
    expect(document.body.classList.contains('avplay-active')).toBe(false)

    // Verify Live UI elements and absence of VOD progress bar / Ends at.
    expect(document.querySelector('.live-badge')?.textContent).toContain('LIVE')
    expect(screen.getByText('Channel One')).toBeDefined()
    expect(screen.getByText('Morning News')).toBeDefined()
    expect(document.querySelector('.live-engine-badge')?.textContent).toBe('MSE')
    expect(document.querySelector('.samsung-clock-now')?.textContent).toMatch(/^\d{2}:\d{2}$/)
    expect(document.querySelector('.player-progress-bar')).toBeNull()
    expect(document.querySelector('.samsung-clock-ends')).toBeNull()

    // Playing disables screensaver and caches MSE engine only after 10s of actual media clock advancement.
    const video = document.querySelector('video.live-video') as HTMLVideoElement
    fireEvent.playing(video)
    expect(setScreenSaver).toHaveBeenCalledWith('SCREEN_SAVER_OFF')
    expect(getCachedLiveEngine(1)).toBeUndefined()
    for (let sec = 2; sec <= 10; sec += 2) {
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      video.currentTime = sec
      fireEvent.timeUpdate(video)
    }
    expect(getCachedLiveEngine(1)).toBe('mse')
  })

  it('strictly tears down MSE before switching manually to AVPlay and persists choice in session cache', async () => {
    const callOrder: string[] = []
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => { callOrder.push('video.pause') })
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => { callOrder.push('video.load') })
    vi.mocked(avApi.open).mockImplementation(() => {
      avState = 'IDLE'
      callOrder.push('avplay.open')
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

    await waitFor(() => expect(hlsInstances.length).toBe(1))
    const firstHls = hlsInstances[0]
    firstHls.destroy.mockImplementation(() => { callOrder.push('hls.destroy') })
    callOrder.length = 0

    // Open toolbar (Up), navigate to Engine button (Right x2), press OK.
    key(KEY_CODES.UP)
    key(KEY_CODES.RIGHT)
    key(KEY_CODES.RIGHT)
    key(KEY_CODES.ENTER)

    await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
    expect(callOrder.indexOf('hls.destroy')).toBeGreaterThanOrEqual(0)
    expect(callOrder.indexOf('video.pause')).toBeGreaterThan(callOrder.indexOf('hls.destroy'))
    expect(callOrder.indexOf('video.load')).toBeGreaterThan(callOrder.indexOf('video.pause'))
    expect(callOrder.indexOf('avplay.open')).toBeGreaterThan(callOrder.indexOf('video.load'))
    expect(document.body.classList.contains('avplay-active')).toBe(true)
    expect(document.querySelector('.live-engine-badge')?.textContent).toBe('AVPlay')
    expect(getCachedLiveEngine(1)).toBe('avplay')
  })

  it('auto-falls back from MSE to AVPlay on fatal codec error and from AVPlay to MSE on NOT_SUPPORTED_FORMAT', async () => {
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
    act(() => {
      hlsInstances[0].emit('hlsError', {
        fatal: true,
        type: 'mediaError',
        details: 'manifestIncompatibleCodecsError'
      })
    })

    await waitFor(() => expect(avApi.open).toHaveBeenCalledOnce())
    expect(document.querySelector('.live-engine-badge')?.textContent).toBe('AVPlay')
  })

  it('auto-falls back from AVPlay to MSE when AVPlay rejects format with PLAYER_ERROR_NOT_SUPPORTED_FORMAT', async () => {
    // Seed cache to start on AVPlay for channel 2.
    render(
      <I18nProvider>
        <SamsungLivePlayerScreen
          url={channels[1].url}
          title={channels[1].title}
          channelId={channels[1].id}
          channels={channels}
          channelIndex={1}
          onBack={onBack}
        />
      </I18nProvider>
    )
    await waitFor(() => expect(hlsInstances.length).toBe(1))

    // Force AVPlay to fail with PLAYER_ERROR_NOT_SUPPORTED_FORMAT after manual toggle.
    vi.mocked(avApi.prepareAsync).mockImplementationOnce((_success, failure) => {
      failure('PLAYER_ERROR_NOT_SUPPORTED_FORMAT')
    })

    key(KEY_CODES.UP)
    key(KEY_CODES.RIGHT)
    key(KEY_CODES.RIGHT)
    key(KEY_CODES.ENTER)

    // AVPlay failed with NOT_SUPPORTED_FORMAT -> must immediately fall back to MSE!
    await waitFor(() => expect(hlsInstances.length).toBe(2))
    expect(document.body.classList.contains('avplay-active')).toBe(false)
    expect(document.querySelector('.live-engine-badge')?.textContent).toBe('MSE')
  })

  it('debounces ChannelUp/ChannelDown zapping by 300ms while updating banner immediately', async () => {
    render(
      <I18nProvider>
        <SamsungLivePlayerScreen
          url={channels[0].url}
          title={channels[0].title}
          channelId={channels[0].id}
          currentTitle={channels[0].currentTitle}
          channels={channels}
          channelIndex={0}
          onSelectChannel={onSelectChannel}
          onBack={onBack}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(hlsInstances.length).toBe(1))

    // Rapid ChannelUp x2 -> banner updates immediately to Cinema Live, but callback waits 300ms.
    key(KEY_CODES.CHANNEL_UP)
    expect(screen.getByText('Sports HD')).toBeDefined()
    key(KEY_CODES.CHANNEL_UP)
    expect(screen.getByText('Cinema Live')).toBeDefined()
    expect(onSelectChannel).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(310) })
    expect(onSelectChannel).toHaveBeenCalledTimes(1)
    expect(onSelectChannel).toHaveBeenCalledWith(channels[2], 2)
  })

  it('opens channel list on OK, selects channel on Enter, and exits on Back', async () => {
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

    key(KEY_CODES.ENTER) // opens channel list
    expect(document.querySelector('.live-channels-panel')).not.toBeNull()
    expect(document.querySelector('.live-channels-panel .player-panel-item.focused')?.textContent).toContain('Channel One')

    key(KEY_CODES.DOWN) // focus Sports HD (index 1)
    expect(document.querySelector('.live-channels-panel .player-panel-item.focused')?.textContent).toContain('Sports HD')
    key(KEY_CODES.ENTER) // select
    expect(onSelectChannel).toHaveBeenCalledWith(channels[1], 1)
    expect(document.querySelector('.live-channels-panel')).toBeNull()

    key(KEY_CODES.TIZEN_BACK)
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('triggers stall watchdog after 12s, reconnects with backoff, and refreshes URL on HTTP 403', async () => {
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

    // HTTP 403 network error -> reconnect after 1.5s with refreshTVChannelUrl.
    act(() => {
      hlsInstances[0].emit('hlsError', {
        fatal: true,
        type: 'networkError',
        details: 'manifestLoadError',
        response: { code: 403 }
      })
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(refreshTVChannelUrl).toHaveBeenCalledWith(1, expect.any(AbortSignal)))
    await waitFor(() => expect(hlsInstances.length).toBe(2))
    expect(hlsInstances[1].loadSource).toHaveBeenCalledWith('https://edge.test/ch1-fresh.m3u8?token=new')

    // Keep buffering for > 12s -> 12s stall watchdog triggers reconnect.
    await act(async () => { await vi.advanceTimersByTimeAsync(14000) })
    await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
    await waitFor(() => expect(hlsInstances.length).toBeGreaterThanOrEqual(3))
  })

  it('closes active engine on visibilitychange hidden and reconnects with fresh URL on visible', async () => {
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

    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(hlsInstances[0].destroy).toHaveBeenCalledOnce()

    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    await waitFor(() => expect(refreshTVChannelUrl).toHaveBeenCalledWith(1, expect.any(AbortSignal)))
    await waitFor(() => expect(hlsInstances.length).toBe(2))
  })

  it('reconnects to live edge with fresh URL when resuming after pause > 10s', async () => {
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

    key(KEY_CODES.PAUSE)
    await act(async () => { await vi.advanceTimersByTimeAsync(11000) })
    key(KEY_CODES.PLAY)

    await waitFor(() => expect(refreshTVChannelUrl).toHaveBeenCalledWith(1, expect.any(AbortSignal)))
    await waitFor(() => expect(hlsInstances.length).toBe(2))
  })

  it('bans broken HLS levels on 400/403/502 and switches to fallback level before reconnecting', async () => {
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
    const hls = hlsInstances[0]
    hls.levels = [
      { height: 480, bitrate: 1_000_000 },
      { height: 720, bitrate: 2_500_000 },
      { height: 1080, bitrate: 5_000_000 }
    ]
    hls.currentLevel = 2
    hls.loadLevel = 2

    // 502 on 1080p level -> bans level 2, switches to 720p (index 1) without destroying HLS or reconnecting.
    act(() => {
      hls.emit('hlsError', {
        fatal: true,
        type: 'networkError',
        details: 'levelLoadError',
        level: 2,
        response: { code: 502 }
      })
    })
    expect(hls.nextLevel).toBe(1)
    expect(hls.loadLevel).toBe(1)
    expect(hls.currentLevel).toBe(1)
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
    expect(hls.destroy).not.toHaveBeenCalled()
    expect(document.querySelector('.samsung-message')?.textContent).toContain('fallback stream')

    // 403 on 720p frag -> bans level 1, switches to 480p (index 0).
    act(() => {
      hls.emit('hlsError', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
        frag: { level: 1 },
        response: { code: 403 }
      })
    })
    expect(hls.nextLevel).toBe(0)
    expect(hls.loadLevel).toBe(0)
    expect(hls.startLoad).toHaveBeenCalledTimes(2)
    expect(hls.destroy).not.toHaveBeenCalled()

    // 400 on final remaining 480p level -> all levels exhausted -> escalates to reconnect!
    act(() => {
      hls.emit('hlsError', {
        fatal: true,
        type: 'networkError',
        details: 'levelLoadError',
        level: 0,
        response: { code: 400 }
      })
    })
    expect(hls.destroy).toHaveBeenCalledOnce()
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(hlsInstances.length).toBe(2))
  })
})
