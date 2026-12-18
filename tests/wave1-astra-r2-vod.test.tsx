import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import { getSavedAudioPreference, saveLocalSettings } from '../src/storage'
import type { AVPlayApi, AVPlayListener, AVPlayState, AVPlayTrack, PlayerEvents } from '../src/tizen/avplay'
import type { VideoFile } from '../src/api/kinopub'
import { getStreamUrlWithType } from '../src/platform/media'
import { findHttpMp4FallbackUrl, typedStreamCandidates } from '../src/tizen/streamCandidates'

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

import { getMediaLinks } from '../src/api/kinopub'
import { SamsungPlaybackScreen } from '../src/screens/SamsungPlaybackScreen'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SamsungVodMsePlayer } from '../src/tizen/vodMse'
import { KEY_CODES } from '../src/hooks'

function createMockVideo() {
  const listeners = new Map<string, Set<EventListener>>()
  let paused = true
  let seeking = false
  let duration = 600
  let currentTime = 0
  const style: Record<string, string> = {}

  const video = {
    style,
    get paused() { return paused },
    get seeking() { return seeking },
    set seeking(v: boolean) { seeking = v },
    get duration() { return duration },
    set duration(v: number) { duration = v },
    get currentTime() { return currentTime },
    set currentTime(v: number) { currentTime = v },
    error: null as { code: number } | null,
    play: vi.fn(() => {
      paused = false
      return Promise.resolve()
    }),
    pause: vi.fn(() => { paused = true }),
    load: vi.fn(),
    removeAttribute: vi.fn(),
    getAttribute: vi.fn(() => null),
    addEventListener: vi.fn((name: string, cb: EventListener) => {
      let set = listeners.get(name)
      if (!set) {
        set = new Set()
        listeners.set(name, set)
      }
      set.add(cb)
    }),
    removeEventListener: vi.fn((name: string, cb: EventListener) => {
      listeners.get(name)?.delete(cb)
    }),
    dispatch(name: string) {
      for (const cb of listeners.get(name) ?? []) {
        cb(new Event(name))
      }
    }
  }
  return video
}

function createFakeAvPlay(options?: {
  tracksByUrl?: (url: string) => AVPlayTrack[]
  prepareHandler?: (url: string, ok: () => void, fail: (err: unknown) => void) => void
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
    prepareAsync: vi.fn((ok: () => void, fail?: (err: unknown) => void) => {
      if (options?.prepareHandler) {
        options.prepareHandler(currentUrl, () => { state = 'READY'; ok() }, err => fail?.(err))
        return
      }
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
    getListener: () => listener
  }
}

function pressKey(keyCode: number) {
  fireEvent.keyDown(document, { keyCode })
}

describe('Wave 1 Astra Round 2 regressions (#2–#9)', () => {
  const originalFetch = globalThis.fetch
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
    globalThis.fetch = originalFetch
    window.webapis = originalWebapis
  })

  it('#2 (P0 #05): preserves Pause pressed during hung prepareAsync across 403 CDN-probe refresh into HTML MP4 handoff', async () => {
    vi.useFakeTimers()

    const htmlPlaySpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const htmlPauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

    const av = createFakeAvPlay({
      prepareHandler: (url, _ok, fail) => {
        if (url.includes('fresh-hls')) {
          fail(new Error('PLAYER_ERROR_NOT_SUPPORTED_FILE'))
        }
        // Initial stale HLS hangs at 0% until CDN probe returns 403.
      }
    })
    window.webapis = { avplay: av.api }

    // CDN probe returns 403 -> auth-expired triggers getMediaLinks refresh.
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 })) as typeof fetch
    vi.mocked(getMediaLinks).mockResolvedValue({
      files: [{
        quality: '720p',
        url: {
          hls: 'https://cdn.test/fresh-hls.m3u8',
          http: 'https://cdn.test/fresh-41.mp4'
        }
      }],
      subtitles: []
    })

    const initialFiles: VideoFile[] = [{
      quality: '720p',
      url: {
        hls: 'https://cdn.test/stale-hls.m3u8',
        http: 'https://cdn.test/stale-41.mp4'
      }
    }]

    const { container } = render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url={initialFiles[0].url.hls!}
          files={initialFiles}
          mediaId={99}
          initialQuality="720p"
          startTime={41}
          title="Movie"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    expect(av.openedUrls).toEqual(['https://cdn.test/stale-hls.m3u8'])

    // User presses Pause while prepareAsync is hung at 0%.
    act(() => { pressKey(KEY_CODES.PAUSE) })

    // Trigger deferred CDN probe (2.5s) -> 403 -> refresh -> fresh HLS rejected -> HTML MP4 handoff!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600)
      await Promise.resolve()
      await Promise.resolve()
    })

    const video = container.querySelector('.player-video') as HTMLVideoElement | null
    expect(video).not.toBeNull()
    expect(video?.getAttribute('src')).toBe('https://cdn.test/fresh-41.mp4')

    // On loadedmetadata, PlayerScreen seeks to 41s and MUST NOT call play() because Pause was preserved!
    Object.defineProperty(video!, 'duration', { value: 600, configurable: true })
    act(() => { video!.dispatchEvent(new Event('loadedmetadata')) })

    expect(video!.currentTime).toBe(41)
    expect(htmlPlaySpy).not.toHaveBeenCalled()

    htmlPlaySpy.mockRestore()
    htmlPauseSpy.mockRestore()
  })

  it('#3 (P1 #14): never routes confirmed hls4 fallback or opaque hls4 URL to HTML MP4 while preserving opaque url.http', async () => {
    // Part A: http preference falling back to url.hls4 preserves actual type 'hls4' and enters AVPlay (NOT HTML MP4).
    const hls4OnlyFiles: VideoFile[] = [{
      quality: '720p',
      url: { hls4: 'https://cdn.test/720-hls4.m3u8' }
    }]
    expect(getStreamUrlWithType(hls4OnlyFiles, '720p', 'http')).toEqual({
      url: 'https://cdn.test/720-hls4.m3u8',
      type: 'hls4'
    })

    const avA = createFakeAvPlay()
    window.webapis = { avplay: avA.api }

    const { container: containerA, unmount: unmountA } = render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url={hls4OnlyFiles[0].url.hls4!}
          files={hls4OnlyFiles}
          streamingType="http"
          initialQuality="720p"
          title="HLS4 Only"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    await waitFor(() => expect(avA.openedUrls).toEqual(['https://cdn.test/720-hls4.m3u8']))
    expect(containerA.querySelector('.player-video')).toBeNull()
    unmountA()

    // Part B: explicit hls4 with opaque URL (/playlist?ticket=abc) and no url.http NEVER falls back to HTML MP4!
    const opaqueHls4Files: VideoFile[] = [{
      quality: '720p',
      url: { hls4: 'https://cdn.test/playlist?ticket=abc' }
    }]
    expect(findHttpMp4FallbackUrl(opaqueHls4Files, '720p', 'https://cdn.test/playlist?ticket=abc', 'hls4')).toBeNull()
    expect(findHttpMp4FallbackUrl([], '', 'https://cdn.test/playlist?ticket=abc', 'hls4')).toBeNull()

    const avB = createFakeAvPlay({
      prepareHandler: (_url, _ok, fail) => fail(new Error('PLAYER_ERROR_NOT_SUPPORTED_FILE'))
    })
    window.webapis = { avplay: avB.api }

    const { container: containerB, unmount: unmountB } = render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url={opaqueHls4Files[0].url.hls4!}
          files={opaqueHls4Files}
          streamingType="hls4"
          initialQuality="720p"
          title="Opaque HLS4"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    await waitFor(() => expect(avB.openedUrls).toEqual(['https://cdn.test/playlist?ticket=abc']))
    await waitFor(() => expect(containerB.querySelector('.samsung-message[role="alert"]')).not.toBeNull())
    expect(containerB.querySelector('.player-video')).toBeNull()
    unmountB()

    // Part C: opaque url.http STILL routes cleanly to HTML <video>!
    const opaqueHttpFiles: VideoFile[] = [{
      quality: '720p',
      url: { http: 'https://cdn.test/stream?ticket=mp4' }
    }]
    expect(findHttpMp4FallbackUrl(opaqueHttpFiles, '720p')).toBe('https://cdn.test/stream?ticket=mp4')

    const avC = createFakeAvPlay()
    window.webapis = { avplay: avC.api }
    const { container: containerC } = render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url={opaqueHttpFiles[0].url.http!}
          files={opaqueHttpFiles}
          streamingType="http"
          initialQuality="720p"
          title="Opaque MP4"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    const videoC = containerC.querySelector('.player-video') as HTMLVideoElement | null
    expect(videoC).not.toBeNull()
    expect(videoC?.getAttribute('src')).toBe('https://cdn.test/stream?ticket=mp4')
    expect(avC.openedUrls).toHaveLength(0)
  })

  it('#4 (P1 #08): MSE stops stall watchdog on ended and never switches to AVPlay after movie finishes', async () => {
    vi.useFakeTimers()
    vodMseSupported = true
    saveLocalSettings({ playerType: 'builtin' })

    const av = createFakeAvPlay()
    window.webapis = { avplay: av.api }

    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

    const files: VideoFile[] = [{
      quality: '1080p',
      url: { hls: 'https://cdn.test/hls/master-v1a1.m3u8' }
    }]

    const { container } = render(
      <I18nProvider>
        <SamsungPlayerScreen
          url={files[0].url.hls!}
          files={files}
          initialQuality="1080p"
          vodEngine="builtin"
          title="Movie Ending"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    const video = container.querySelector('.samsung-vod-mse-video') as HTMLVideoElement
    expect(video).not.toBeNull()
    Object.defineProperty(video, 'duration', { value: 600, configurable: true })

    // Normal MSE startup confirmation
    await act(async () => {
      video.currentTime = 0
      video.dispatchEvent(new Event('canplay'))
      video.dispatchEvent(new Event('playing'))
      video.currentTime = 1
      video.dispatchEvent(new Event('timeupdate'))
      await Promise.resolve()
    })

    // Reach end of movie: 600/600s, browser emits pause then ended (no onPlayNextEpisode).
    await act(async () => {
      video.currentTime = 600
      video.dispatchEvent(new Event('timeupdate'))
      video.dispatchEvent(new Event('pause'))
      video.dispatchEvent(new Event('ended'))
      await Promise.resolve()
    })

    // Advance 30s without user interaction -> MUST NOT recoverMediaError or switch to AVPlay!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })

    expect(mockVodHlsInstances[0].recoverMediaError).not.toHaveBeenCalled()
    expect(av.openedUrls).toHaveLength(0)
    expect(av.api.seekTo).not.toHaveBeenCalled()

    // Mid-playback technical pause during recoverMediaError still keeps watchdog armed (protection preserved!).
    const midVideo = createMockVideo()
    const midEvents: PlayerEvents = {
      onTime: vi.fn(),
      onBuffering: vi.fn(),
      onPlaying: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn()
    }
    const midPlayer = new SamsungVodMsePlayer(midVideo as unknown as HTMLVideoElement, midEvents)
    const midLoad = midPlayer.load('https://cdn.test/hls/master-v1a1.m3u8', 0, false)
    midVideo.dispatch('canplay')
    midVideo.dispatch('playing')
    midVideo.currentTime = 1
    midVideo.dispatch('timeupdate')
    await midLoad

    // Browser fires technical pause mid-playback (not user pause, not ended) and clock freezes.
    midVideo.dispatch('pause')
    await vi.advanceTimersByTimeAsync(17000)
    expect(mockVodHlsInstances[mockVodHlsInstances.length - 1].recoverMediaError).toHaveBeenCalledTimes(1)
    expect(midEvents.onError).toHaveBeenCalledWith('MSE_CODEC_UNSUPPORTED')
    midPlayer.close()

    playSpy.mockRestore()
    pauseSpy.mockRestore()
  })

  it('#5 (P1 #08): Play/Pause buttons respect unified MSE startup verification, arm watchdog on resume, and settle paused prepare without MSE_TIMEOUT', async () => {
    vi.useFakeTimers()
    vodMseSupported = true

    // Subcase A: calling play() after canplay must NOT emit onPlaying(true) before playing + advancing clock.
    const videoA = createMockVideo()
    const eventsA: PlayerEvents = {
      onTime: vi.fn(),
      onBuffering: vi.fn(),
      onPlaying: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn()
    }
    const playerA = new SamsungVodMsePlayer(videoA as unknown as HTMLVideoElement, eventsA)
    const loadA = playerA.load('https://cdn.test/hls/master-v1a1.m3u8', 0, false, 30000)
    videoA.dispatch('canplay')
    playerA.play()
    await Promise.resolve()
    expect(eventsA.onPlaying).not.toHaveBeenCalledWith(true)

    videoA.dispatch('playing')
    expect(eventsA.onPlaying).not.toHaveBeenCalledWith(true)
    videoA.currentTime = 0.6
    videoA.dispatch('timeupdate')
    await loadA
    expect(eventsA.onPlaying).toHaveBeenCalledWith(true)
    playerA.close()

    // Subcase B: load(..., paused=true) then play() with frozen video (no events/clock advance)
    // must NOT emit onPlaying(true) and MUST recover + fail with MSE_CODEC_UNSUPPORTED instead of hanging 95s!
    const videoB = createMockVideo()
    const eventsB: PlayerEvents = {
      onTime: vi.fn(),
      onBuffering: vi.fn(),
      onPlaying: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn()
    }
    const playerB = new SamsungVodMsePlayer(videoB as unknown as HTMLVideoElement, eventsB)
    const loadB = playerB.load('https://cdn.test/hls/master-v1a1.m3u8', 0, true, 30000)
    videoB.dispatch('canplay')
    await loadB
    expect(eventsB.onPlaying).toHaveBeenLastCalledWith(false)

    playerB.play()
    await Promise.resolve()
    expect(eventsB.onPlaying).not.toHaveBeenCalledWith(true)

    // Advance 20s -> watchdog triggers 1 recoverMediaError at 12s and fails with MSE_CODEC_UNSUPPORTED at +4s!
    await vi.advanceTimersByTimeAsync(20000)
    expect(mockVodHlsInstances[mockVodHlsInstances.length - 1].recoverMediaError).toHaveBeenCalledTimes(1)
    expect(eventsB.onError).toHaveBeenCalledWith('MSE_CODEC_UNSUPPORTED')
    playerB.close()

    // Subcase C: Pause pressed between 'playing' and first clock tick settles load() cleanly in paused state
    // and cancels the 30s startup timer so MSE_TIMEOUT NEVER fires!
    const videoC = createMockVideo()
    const eventsC: PlayerEvents = {
      onTime: vi.fn(),
      onBuffering: vi.fn(),
      onPlaying: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn()
    }
    const playerC = new SamsungVodMsePlayer(videoC as unknown as HTMLVideoElement, eventsC)
    const loadC = playerC.load('https://cdn.test/hls/master-v1a1.m3u8', 0, false, 30000)
    videoC.dispatch('canplay')
    videoC.dispatch('playing')
    playerC.pause()

    const mediaC = await loadC
    expect(mediaC.duration).toBe(600)
    expect(eventsC.onPlaying).toHaveBeenLastCalledWith(false)
    expect(eventsC.onBuffering).toHaveBeenLastCalledWith(false, 100)

    await vi.advanceTimersByTimeAsync(40000)
    expect(eventsC.onError).not.toHaveBeenCalled()
    playerC.close()
  })

  it('#6 (P1 #13): clears previous quality confirmed audio checkmark on quality switch so ENG cannot linger on RUS-only 1080p and remains retryable', async () => {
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
      { quality: '1080p', url: { hls4: 'https://cdn.test/1080-hls4.m3u8' } },
      { quality: '720p', url: { hls4: 'https://cdn.test/720-hls4.m3u8' } }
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
          itemId={601}
          title="Audio Quality Switch"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/720-hls4.m3u8']))

    // Open audio panel (key '2' = 50), pick ENG (index 1).
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(av.selectedTracks).toContainEqual({ type: 'AUDIO', index: 1 })

    // Switch quality to 1080p (key '1' = 49, top item is 1080p).
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.UP) })
    act(() => { pressKey(KEY_CODES.ENTER) })

    await waitFor(() => expect(av.openedUrls).toContain('https://cdn.test/1080-hls4.m3u8'))

    // Open audio panel -> ENG MUST NOT keep checkmark; RUS should be active!
    act(() => { pressKey(50) })
    const items = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).toContain('✓')
    expect(items[1]?.textContent).not.toContain('✓')

    // Retrying ENG must NOT be ignored as a no-op (triggers unavailable track notice).
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    await waitFor(() => expect(container.querySelector('.samsung-message')).not.toBeNull())
  })

  it('#7 (P1 #13): does NOT substitute Studio A (track 0) or persist Studio B when container has only 1 RUS audio track', async () => {
    const av = createFakeAvPlay({
      tracksByUrl: () => [
        { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' }
      ]
    })
    window.webapis = { avplay: av.api }

    const files: VideoFile[] = [{ quality: '1080p', url: { hls4: 'https://cdn.test/1080-hls4.m3u8' } }]
    const audios = [
      { id: 1, index: 1, codec: 'aac', channels: 2, lang: 'rus', type: { id: 1, title: 'Dub', short_title: 'Дубляж' }, author: { id: 10, title: 'Studio A', short_title: 'Studio A' } },
      { id: 2, index: 2, codec: 'aac', channels: 2, lang: 'rus', type: { id: 1, title: 'Dub', short_title: 'Дубляж' }, author: { id: 20, title: 'Studio B', short_title: 'Studio B' } }
    ]

    const { container } = render(
      <I18nProvider>
        <SamsungPlayerScreen
          url={files[0].url.hls4!}
          files={files}
          audios={audios}
          streamingType="hls4"
          initialQuality="1080p"
          itemId={702}
          title="Two Studios Same Lang"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/1080-hls4.m3u8']))

    // Open audio panel and try selecting Studio B (index 1).
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })

    // Must NOT call setSelectTrack('AUDIO', 0), must NOT persist Studio B, and Studio A stays checked.
    expect(av.selectedTracks).toEqual([])
    expect(getSavedAudioPreference(702)).toBeNull()

    act(() => { pressKey(50) })
    const items = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).toContain('✓')
    expect(items[1]?.textContent).not.toContain('✓')
  })

  it('#8 (P1 #13-#14): never rewrites /hls4/master-v1a1.m3u8 into master-v1a2.m3u8 or falsely confirms missing ENG audio on HLS4', async () => {
    const files: VideoFile[] = [{
      quality: '1080p',
      url: { hls4: 'https://cdn.test/hls4/master-v1a1.m3u8' }
    }]

    expect(typedStreamCandidates(files[0].url.hls4!, files, '1080p', 1, false, 'hls4')).toEqual([
      { url: 'https://cdn.test/hls4/master-v1a1.m3u8', type: 'hls4' }
    ])

    const av = createFakeAvPlay({
      tracksByUrl: () => [
        { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' },
        { type: 'AUDIO', index: 1, extra_info: '{"language":"deu"}' }
      ]
    })
    window.webapis = { avplay: av.api }

    const audios = [
      { id: 1, index: 1, codec: 'aac', channels: 2, lang: 'rus', type: { id: 1, title: 'Dub', short_title: 'Дубляж' }, author: null },
      { id: 2, index: 2, codec: 'aac', channels: 2, lang: 'eng', type: { id: 2, title: 'Original', short_title: 'Оригинал' }, author: null }
    ]

    const { container } = render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url={files[0].url.hls4!}
          files={files}
          audios={audios}
          streamingType="hls4"
          initialQuality="1080p"
          itemId={803}
          title="HLS4 v1a1 Name"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/hls4/master-v1a1.m3u8']))

    // Attempt selecting ENG (index 1) -> must check native AUDIO tracks, NOT invent master-v1a2.m3u8!
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })

    expect(av.openedUrls).toEqual(['https://cdn.test/hls4/master-v1a1.m3u8'])
    expect(av.openedUrls.some(u => u.includes('master-v1a2'))).toBe(false)
    expect(av.selectedTracks).toEqual([])
    expect(getSavedAudioPreference(803)).toBeNull()

    act(() => { pressKey(50) })
    const items = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).toContain('✓')
    expect(items[1]?.textContent).not.toContain('✓')

    cleanup()

    // When container on /hls4/master-v1a1.m3u8 DOES expose native ENG track, it switches via setSelectTrack (no v1a2 rewrite!).
    const avWithEng = createFakeAvPlay({
      tracksByUrl: () => [
        { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' },
        { type: 'AUDIO', index: 1, extra_info: '{"language":"eng"}' }
      ]
    })
    window.webapis = { avplay: avWithEng.api }
    render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url={files[0].url.hls4!}
          files={files}
          audios={audios}
          streamingType="hls4"
          initialQuality="1080p"
          itemId={804}
          title="HLS4 v1a1 Valid Native ENG"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    await waitFor(() => expect(avWithEng.openedUrls).toEqual(['https://cdn.test/hls4/master-v1a1.m3u8']))
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(avWithEng.openedUrls).toEqual(['https://cdn.test/hls4/master-v1a1.m3u8'])
    expect(avWithEng.selectedTracks).toEqual([{ type: 'AUDIO', index: 1 }])
    expect(getSavedAudioPreference(804)?.id).toBe(2)
  })

  it('#9 (P1 #17): clears stale nameless native TEXT checkmark on quality switch so Off is checked instead of foreign deu track', async () => {
    const av = createFakeAvPlay({
      tracksByUrl: (url) => url.includes('720')
        ? [
            { type: 'TEXT', index: 0, extra_info: '{"language":"rus"}' },
            { type: 'TEXT', index: 1, extra_info: '{"language":"eng"}' },
            { type: 'TEXT', index: 2, extra_info: '{}' }
          ]
        : [
            { type: 'TEXT', index: 0, extra_info: '{"language":"rus"}' },
            { type: 'TEXT', index: 1, extra_info: '{"language":"eng"}' },
            { type: 'TEXT', index: 2, extra_info: '{"language":"deu"}' }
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
          streamingType="hls4"
          initialQuality="720p"
          itemId={904}
          title="Nameless Native TEXT"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/720-hls4.m3u8']))

    // Open subtitles panel (key '3' = 51): items = [Off, rus, eng, Track 3 (nameless)].
    act(() => { pressKey(51) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(av.selectedTracks).toContainEqual({ type: 'TEXT', index: 2 })

    av.selectedTracks.length = 0

    // Switch quality 720p -> 1080p where TEXT #2 is now German (deu).
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.UP) })
    act(() => { pressKey(KEY_CODES.ENTER) })

    await waitFor(() => expect(av.openedUrls).toContain('https://cdn.test/1080-hls4.m3u8'))

    // German TEXT track MUST NOT have been selected, and panel checkmark MUST be on Off (NOT deu)!
    expect(av.selectedTracks).toEqual([])
    act(() => { pressKey(51) })
    const items = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).toContain('✓')
    expect(items[3]?.textContent?.toLowerCase()).toContain('deu')
    expect(items[3]?.textContent).not.toContain('✓')
  })
})
