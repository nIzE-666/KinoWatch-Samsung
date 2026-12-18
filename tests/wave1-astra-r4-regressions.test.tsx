import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import { getSavedAudioPreference, saveLocalSettings } from '../src/storage'
import type { AVPlayApi, AVPlayListener, AVPlayState, AVPlayTrack } from '../src/tizen/avplay'
import type { VideoFile } from '../src/api/kinopub'

const mockVodHlsInstances: Array<{
  listeners: Map<string, Set<(...args: unknown[]) => void>>
  attachMedia: ReturnType<typeof vi.fn>
  loadSource: ReturnType<typeof vi.fn>
  recoverMediaError: ReturnType<typeof vi.fn>
  startLoad: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  emit: (event: string, ...args: unknown[]) => void
}> = []

let vodMseSupported = false

vi.mock('../src/player/mseHls', async () => {
  const actual = await vi.importActual<typeof import('../src/player/mseHls')>('../src/player/mseHls')
  const Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    LEVEL_LOADED: 'hlsLevelLoaded',
    FRAG_BUFFERED: 'hlsFragBuffered',
    ERROR: 'hlsError'
  }
  const ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
    OTHER_ERROR: 'otherError'
  }
  return {
    ...actual,
    Hls: { Events, ErrorTypes },
    canUseVodMseHls: vi.fn((url?: string) => {
      if (!vodMseSupported) return false
      return !url || /\.m3u8(?:\?|$|#)/i.test(url)
    }),
    canUseLiveMseHls: vi.fn(() => false),
    createTizenVodHls: vi.fn(() => {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
      const instance = {
        listeners,
        on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
          let set = listeners.get(event)
          if (!set) {
            set = new Set()
            listeners.set(event, set)
          }
          set.add(cb)
        }),
        off: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
          listeners.get(event)?.delete(cb)
        }),
        attachMedia: vi.fn(),
        loadSource: vi.fn(),
        recoverMediaError: vi.fn(),
        startLoad: vi.fn(),
        destroy: vi.fn(),
        emit(event: string, ...args: unknown[]) {
          for (const cb of listeners.get(event) ?? []) {
            cb(event, ...args)
          }
        }
      }
      mockVodHlsInstances.push(instance)
      return instance
    })
  }
})

vi.mock('../src/api/kinopub', () => ({
  getMediaLinks: vi.fn(),
  getDeviceInfo: vi.fn(),
  updateDeviceSettings: vi.fn()
}))

vi.mock('../src/api/introdb', async () => {
  const actual = await vi.importActual<typeof import('../src/api/introdb')>('../src/api/introdb')
  return {
    ...actual,
    fetchIntroDbSegments: vi.fn(() => Promise.resolve(null))
  }
})

import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { KEY_CODES } from '../src/hooks'

function createFakeAvPlay(options?: {
  tracksByUrl?: (url: string) => AVPlayTrack[]
}) {
  let state: AVPlayState = 'NONE'
  let listener: AVPlayListener = {}
  let currentUrl = ''
  const openedUrls: string[] = []
  const selectedTracks: Array<{ type: string; index: number }> = []

  const api: AVPlayApi = {
    open: vi.fn((url: string) => {
      currentUrl = url
      openedUrls.push(url)
      state = 'IDLE'
    }),
    close: vi.fn(() => { state = 'NONE' }),
    prepareAsync: vi.fn((ok: () => void) => {
      state = 'READY'
      ok()
    }),
    play: vi.fn(() => { state = 'PLAYING' }),
    pause: vi.fn(() => { state = 'PAUSED' }),
    stop: vi.fn(() => { state = 'IDLE' }),
    seekTo: vi.fn((_ms: number, ok?: () => void) => ok?.()),
    getDuration: vi.fn(() => 600_000),
    getCurrentTime: vi.fn(() => 0),
    getState: vi.fn(() => state),
    setDisplayRect: vi.fn(),
    setDisplayMethod: vi.fn(),
    setListener: vi.fn((next: AVPlayListener) => { listener = next }),
    setStreamingProperty: vi.fn(),
    setSilentSubtitle: vi.fn(),
    getTotalTrackInfo: vi.fn(() => options?.tracksByUrl ? options.tracksByUrl(currentUrl) : []),
    setSelectTrack: vi.fn((type: 'AUDIO' | 'TEXT', index: number) => {
      selectedTracks.push({ type, index })
    }),
    suspend: vi.fn(),
    restore: vi.fn()
  }

  return {
    api,
    openedUrls,
    selectedTracks,
    getState: () => state,
    getListener: () => listener
  }
}

function pressKey(keyCode: number) {
  fireEvent.keyDown(document, { keyCode })
}

describe('Wave 1 Astra Round 4 regressions (#1–#4)', () => {
  const originalWebapis = window.webapis

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockVodHlsInstances.length = 0
    vodMseSupported = false
    saveLocalSettings({ playerType: 'native' })
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn()
    }
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    window.webapis = originalWebapis
  })

  it('#1 (P1 #13): restores selected native ENG audio across 720p -> 1080p when API audios=[]', async () => {
    const av = createFakeAvPlay({
      tracksByUrl: () => [
        { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' },
        { type: 'AUDIO', index: 1, extra_info: '{"language":"eng"}' }
      ]
    })
    window.webapis = { avplay: av.api }

    const files: VideoFile[] = [
      { quality: '1080p', url: { hls4: 'https://cdn.test/1080-hls4.m3u8' } },
      { quality: '720p', url: { hls4: 'https://cdn.test/720-hls4.m3u8' } }
    ]

    const { container } = render(
      <I18nProvider>
        <SamsungPlayerScreen
          url={files[1].url.hls4!}
          files={files}
          audios={[]}
          streamingType="hls4"
          initialQuality="720p"
          itemId={101}
          title="Native Only Audio"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/720-hls4.m3u8']))

    // Select native ENG (#1) on 720p -> setSelectTrack('AUDIO', 1) call #1.
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(av.selectedTracks).toEqual([{ type: 'AUDIO', index: 1 }])

    // Switch quality 720p -> 1080p (same native [RUS, ENG]): must re-select ENG (#2) with no error notice!
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.UP) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    await waitFor(() => expect(av.openedUrls).toContain('https://cdn.test/1080-hls4.m3u8'))

    expect(av.selectedTracks).toEqual([
      { type: 'AUDIO', index: 1 },
      { type: 'AUDIO', index: 1 }
    ])
    expect(container.querySelector('.samsung-message')).toBeNull()

    act(() => { pressKey(50) })
    const items = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).not.toContain('✓')
    expect(items[1]?.textContent).toContain('✓')
  })

  it('#2 (P1 #13): pressing OK on temporary fallback RUS on 1080p confirms RUS without redundant selectAudio so returning to 720p keeps RUS', async () => {
    const av = createFakeAvPlay({
      tracksByUrl: (url) => url.includes('720')
        ? [
            { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' },
            { type: 'AUDIO', index: 1, extra_info: '{"language":"eng"}' }
          ]
        : [
            { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' }
          ]
    })
    window.webapis = { avplay: av.api }

    const files: VideoFile[] = [
      { quality: '1080p', url: { hls4: 'https://cdn.test/1080-rus-only.m3u8' } },
      { quality: '720p', url: { hls4: 'https://cdn.test/720-rus-eng.m3u8' } }
    ]
    const audios = [
      { id: 1, index: 1, codec: 'aac', channels: 2, lang: 'rus', type: { id: 1, title: 'Dub', short_title: 'Дубляж' }, author: null },
      { id: 2, index: 2, codec: 'aac', channels: 2, lang: 'eng', type: { id: 2, title: 'Original', short_title: 'Оригинал' }, author: null }
    ]

    const { container } = render(
      <I18nProvider>
        <SamsungPlayerScreen
          url={files[1].url.hls4!}
          files={files}
          audios={audios}
          streamingType="hls4"
          initialQuality="720p"
          itemId={202}
          title="Confirm Temporary Fallback"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/720-rus-eng.m3u8']))

    // Select ENG on 720p -> persisted ENG (id=2).
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(av.selectedTracks).toEqual([{ type: 'AUDIO', index: 1 }])
    expect(getSavedAudioPreference(202)?.id).toBe(2)

    // Switch to 1080p (only RUS) -> temporarily playing RUS.
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.UP) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    await waitFor(() => expect(av.openedUrls).toContain('https://cdn.test/1080-rus-only.m3u8'))

    // Open audio panel and press OK on already-marked RUS (index 0):
    // must NOT call selectAudio redundantly, and MUST update requested + saved preference to RUS (id=1)!
    av.selectedTracks.length = 0
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(av.selectedTracks).toEqual([])
    expect(getSavedAudioPreference(202)?.id).toBe(1)

    // Return to 720p (both RUS & ENG) -> MUST keep RUS (NOT switch back to ENG)!
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    await waitFor(() => expect(av.openedUrls).toHaveLength(3))

    expect(av.selectedTracks).toEqual([])
    expect(getSavedAudioPreference(202)?.id).toBe(1)

    act(() => { pressKey(50) })
    const items = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).toContain('✓')
    expect(items[1]?.textContent).not.toContain('✓')
  })

  it('#3 (P1 #08): FRAG_BUFFERED both before and after seeked following ended + REWIND never calls video.play()', async () => {
    vi.useFakeTimers()
    vodMseSupported = true
    saveLocalSettings({ playerType: 'builtin' })

    const av = createFakeAvPlay()
    window.webapis = { avplay: av.api }
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)

    const { container } = render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/hls/master-v1a1.m3u8"
          files={[{ quality: '1080p', url: { hls: 'https://cdn.test/hls/master-v1a1.m3u8' } }]}
          initialQuality="1080p"
          vodEngine="builtin"
          title="Ended Rewind Frag Buffered"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    const video = container.querySelector('.samsung-vod-mse-video') as HTMLVideoElement
    Object.defineProperty(video, 'duration', { value: 600, configurable: true })

    await act(async () => {
      video.currentTime = 0
      video.dispatchEvent(new Event('canplay'))
      video.dispatchEvent(new Event('playing'))
      video.currentTime = 1
      video.dispatchEvent(new Event('timeupdate'))
      await Promise.resolve()
    })

    // Movie ends at 600s -> pause + ended.
    await act(async () => {
      video.currentTime = 600
      video.dispatchEvent(new Event('timeupdate'))
      video.dispatchEvent(new Event('pause'))
      video.dispatchEvent(new Event('ended'))
      await Promise.resolve()
    })

    const hls = mockVodHlsInstances[0]
    playSpy.mockClear()

    // Press REWIND (-30s -> 570s): hls.js loads new segment (beyond 10s backBufferLength)
    // and emits FRAG_BUFFERED both BEFORE and AFTER seeked!
    act(() => { pressKey(KEY_CODES.REWIND) })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(video.currentTime).toBe(570)

    act(() => { hls.emit('hlsFragBuffered') })
    expect(playSpy).not.toHaveBeenCalled()

    await act(async () => {
      video.dispatchEvent(new Event('seeked'))
      await Promise.resolve()
    })
    act(() => { hls.emit('hlsFragBuffered') })
    expect(playSpy).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(25000)
    })
    expect(playSpy).not.toHaveBeenCalled()
    expect(hls.recoverMediaError).not.toHaveBeenCalled()
    expect(av.openedUrls).toHaveLength(0)

    // Explicit Play resumes cleanly!
    act(() => { pressKey(KEY_CODES.PLAY) })
    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  it('#4 (P1 #08): automatic MSE->AVPlay fallback after Pause -> Play on frozen MSE finishes AVPlay in PLAYING state (never calls pause)', async () => {
    vi.useFakeTimers()
    vodMseSupported = true
    saveLocalSettings({ playerType: 'builtin' })

    const av = createFakeAvPlay()
    window.webapis = { avplay: av.api }
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)

    const { container } = render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/hls/master-v1a1.m3u8"
          files={[{ quality: '1080p', url: { hls: 'https://cdn.test/hls/master-v1a1.m3u8' } }]}
          initialQuality="1080p"
          vodEngine="builtin"
          title="Pause Play Fallback"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    const video = container.querySelector('.samsung-vod-mse-video') as HTMLVideoElement
    Object.defineProperty(video, 'duration', { value: 600, configurable: true })

    // Normal MSE startup and advance to 42s.
    await act(async () => {
      video.currentTime = 0
      video.dispatchEvent(new Event('canplay'))
      video.dispatchEvent(new Event('playing'))
      video.currentTime = 42
      video.dispatchEvent(new Event('timeupdate'))
      await Promise.resolve()
    })

    // User presses Pause, then explicitly presses Play while MSE stays frozen (never confirms playing).
    act(() => { pressKey(KEY_CODES.PAUSE) })
    act(() => { pressKey(KEY_CODES.PLAY) })

    // Advance 18s -> MSE watchdog calls recoverMediaError() at 12s, fails MSE_CODEC_UNSUPPORTED at +4s,
    // switches to AVPlay after rAF + 50ms settle!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(18000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(av.openedUrls).toEqual(['https://cdn.test/hls/master-v1a1.m3u8'])
    expect(av.api.play).toHaveBeenCalled()

    // First AVPlay clock tick triggers PLAYING-state resume seekTo(42000) and completion.
    await act(async () => {
      av.getListener().oncurrentplaytime?.(1000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(av.api.seekTo).toHaveBeenCalledWith(42000, expect.any(Function), expect.any(Function))
    expect(av.api.pause).not.toHaveBeenCalled()
    expect(av.getState()).toBe('PLAYING')
  })
})
