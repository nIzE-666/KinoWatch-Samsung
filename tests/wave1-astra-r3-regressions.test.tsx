import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import { saveLocalSettings } from '../src/storage'
import type { AVPlayApi, AVPlayListener, AVPlayState, AVPlayTrack, PlayerEvents } from '../src/tizen/avplay'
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
  prepareHandler?: (url: string, attempt: number, ok: () => void, fail: (err: unknown) => void) => void
}) {
  let state: AVPlayState = 'NONE'
  let listener: AVPlayListener = {}
  let currentUrl = ''
  let attempts = 0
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
      attempts += 1
      if (options?.prepareHandler) {
        options.prepareHandler(currentUrl, attempts, () => { state = 'READY'; ok() }, err => fail?.(err))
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

describe('Wave 1 Astra Round 3 regressions (#1–#5)', () => {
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
    vi.restoreAllMocks()
    globalThis.fetch = originalFetch
    window.webapis = originalWebapis
  })

  describe('#1 (P0 #05): Pause preserved across MSE prepare, MSE->AVPlay settle gap, and AVPlay retry backoff into HTML MP4 handoff', () => {
    it('preserves Pause pressed during MSE prepare when MSE fails to AVPlay and AVPlay rejects format -> HTML MP4 does not autoplay', async () => {
      vi.useFakeTimers()
      vodMseSupported = true
      saveLocalSettings({ playerType: 'builtin' })

      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
      const av = createFakeAvPlay({
        prepareHandler: (_url, _attempt, _ok, fail) => fail(new Error('PLAYER_ERROR_NOT_SUPPORTED_FILE'))
      })
      window.webapis = { avplay: av.api }

      const files: VideoFile[] = [{
        quality: '720p',
        url: {
          hls: 'https://cdn.test/hls/master-v1a1.m3u8',
          http: 'https://cdn.test/movie-41.mp4'
        }
      }]

      const { container } = render(
        <I18nProvider>
          <SamsungPlaybackScreen
            url={files[0].url.hls!}
            files={files}
            initialQuality="720p"
            startTime={41}
            vodEngine="builtin"
            title="Pause During MSE Prepare"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      expect(mockVodHlsInstances).toHaveLength(1)

      // Press Pause while MSE is preparing, then MSE fails with incompatible codecs -> switches to AVPlay.
      act(() => { pressKey(KEY_CODES.PAUSE) })
      act(() => {
        mockVodHlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
        await Promise.resolve()
        await Promise.resolve()
      })

      const video = container.querySelector('.player-video') as HTMLVideoElement | null
      expect(video).not.toBeNull()
      expect(video?.getAttribute('src')).toBe('https://cdn.test/movie-41.mp4')

      playSpy.mockClear()
      Object.defineProperty(video!, 'duration', { value: 600, configurable: true })
      act(() => { video!.dispatchEvent(new Event('loadedmetadata')) })

      expect(video!.currentTime).toBe(41)
      expect(playSpy).not.toHaveBeenCalled()
    })

    it('preserves Pause pressed DURING the rAF+50ms MSE->AVPlay switch gap before AVPlay opens and hands off to HTML MP4', async () => {
      vi.useFakeTimers()
      vodMseSupported = true
      saveLocalSettings({ playerType: 'builtin' })

      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
      const av = createFakeAvPlay({
        prepareHandler: (_url, _attempt, _ok, fail) => fail(new Error('PLAYER_ERROR_NOT_SUPPORTED_FILE'))
      })
      window.webapis = { avplay: av.api }

      const files: VideoFile[] = [{
        quality: '720p',
        url: {
          hls: 'https://cdn.test/hls/master-v1a1.m3u8',
          http: 'https://cdn.test/movie-gap-41.mp4'
        }
      }]

      const { container } = render(
        <I18nProvider>
          <SamsungPlaybackScreen
            url={files[0].url.hls!}
            files={files}
            initialQuality="720p"
            startTime={41}
            vodEngine="builtin"
            title="Pause During Switch Gap"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      expect(mockVodHlsInstances).toHaveLength(1)

      // MSE fails with manifestIncompatibleCodecsError -> enters rAF + 50ms switch gap.
      act(() => {
        mockVodHlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })
      expect(av.openedUrls).toHaveLength(0)

      // User presses Pause DURING the rAF + 50ms gap BEFORE AVPlay opens!
      act(() => { pressKey(KEY_CODES.PAUSE) })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
        await Promise.resolve()
        await Promise.resolve()
      })

      const video = container.querySelector('.player-video') as HTMLVideoElement | null
      expect(video).not.toBeNull()
      expect(video?.getAttribute('src')).toBe('https://cdn.test/movie-gap-41.mp4')

      playSpy.mockClear()
      Object.defineProperty(video!, 'duration', { value: 600, configurable: true })
      act(() => { video!.dispatchEvent(new Event('loadedmetadata')) })

      expect(video!.currentTime).toBe(41)
      expect(playSpy).not.toHaveBeenCalled()
    })

    it('preserves Pause pressed at 500ms during AVPlay connection retry backoff when retry fails format and hands off to HTML MP4', async () => {
      vi.useFakeTimers()

      const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
      const av = createFakeAvPlay({
        prepareHandler: (_url, attempt, _ok, fail) => {
          if (attempt === 1) {
            fail('PLAYER_ERROR_CONNECTION_FAILED')
          } else {
            fail('PLAYER_ERROR_NOT_SUPPORTED_FILE')
          }
        }
      })
      window.webapis = { avplay: av.api }

      vi.mocked(getMediaLinks).mockResolvedValue({
        files: [{
          quality: '720p',
          url: {
            hls: 'https://cdn.test/retry-hls.m3u8',
            http: 'https://cdn.test/retry-41.mp4'
          }
        }],
        subtitles: []
      })

      const files: VideoFile[] = [{
        quality: '720p',
        url: {
          hls: 'https://cdn.test/initial-hls.m3u8',
          http: 'https://cdn.test/initial-41.mp4'
        }
      }]

      const { container } = render(
        <I18nProvider>
          <SamsungPlaybackScreen
            url={files[0].url.hls!}
            files={files}
            mediaId={505}
            initialQuality="720p"
            startTime={41}
            title="Pause During Retry Backoff"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      // Attempt 1 fails with recoverable PLAYER_ERROR_CONNECTION_FAILED -> 1500ms backoff timer starts.
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(av.openedUrls).toEqual(['https://cdn.test/initial-hls.m3u8'])

      // At 500ms into the 1500ms retry backoff, user presses Pause!
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
      act(() => { pressKey(KEY_CODES.PAUSE) })

      // Advance past 1500ms backoff -> getMediaLinks refreshes -> attempt 2 fails format -> HTML MP4 handoff!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100)
        await Promise.resolve()
        await Promise.resolve()
      })

      const video = container.querySelector('.player-video') as HTMLVideoElement | null
      expect(video).not.toBeNull()
      expect(video?.getAttribute('src')).toBe('https://cdn.test/retry-41.mp4')

      playSpy.mockClear()
      Object.defineProperty(video!, 'duration', { value: 600, configurable: true })
      act(() => { video!.dispatchEvent(new Event('loadedmetadata')) })

      expect(video!.currentTime).toBe(41)
      expect(playSpy).not.toHaveBeenCalled()
    })
  })

  describe('#2 (P1 #08): Repeated play() never resets MSE confirmation or postpones stall recovery', () => {
    it('keeps sawResumePlaying across a second play() before first timeupdate so onPlaying(true) fires and screen shows Pause button', async () => {
      vi.useFakeTimers()
      vodMseSupported = true

      const video = createMockVideo()
      const events: PlayerEvents = {
        onTime: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      }
      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
      const loadPromise = player.load('https://cdn.test/hls/master-v1a1.m3u8', 0, false)
      video.dispatch('canplay')
      video.dispatch('playing')
      video.currentTime = 1
      video.dispatch('timeupdate')
      await loadPromise

      // Pause, then Play #1 -> playing arrives -> Play #2 pressed BEFORE first timeupdate!
      player.pause()
      vi.mocked(events.onPlaying).mockClear()

      player.play()
      video.dispatch('playing')
      player.play() // Repeated Play must NOT clear sawResumePlaying!

      video.currentTime = 2
      video.dispatch('timeupdate')
      expect(events.onPlaying).toHaveBeenCalledWith(true)
      player.close()

      // Full SamsungPlayerScreen check: toolbar shows "Ⅱ Pause" after repeated KEY_CODES.PLAY.
      saveLocalSettings({ playerType: 'builtin' })
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
      const { container } = render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://cdn.test/hls/master-v1a1.m3u8"
            files={[{ quality: '1080p', url: { hls: 'https://cdn.test/hls/master-v1a1.m3u8' } }]}
            initialQuality="1080p"
            vodEngine="builtin"
            title="Repeated Play UI"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      const mseVideo = container.querySelector('.samsung-vod-mse-video') as HTMLVideoElement
      Object.defineProperty(mseVideo, 'duration', { value: 600, configurable: true })

      await act(async () => {
        mseVideo.currentTime = 0
        mseVideo.dispatchEvent(new Event('canplay'))
        mseVideo.dispatchEvent(new Event('playing'))
        mseVideo.currentTime = 1
        mseVideo.dispatchEvent(new Event('timeupdate'))
        await Promise.resolve()
      })

      act(() => { pressKey(KEY_CODES.PAUSE) })
      act(() => { pressKey(KEY_CODES.PLAY) })
      act(() => { mseVideo.dispatchEvent(new Event('playing')) })
      act(() => { pressKey(KEY_CODES.PLAY) }) // Second Play before timeupdate
      await act(async () => {
        mseVideo.currentTime = 22
        mseVideo.dispatchEvent(new Event('timeupdate'))
        await Promise.resolve()
      })

      const playButton = container.querySelector('.samsung-controls button')
      expect(playButton?.textContent).toContain('Ⅱ')
    })

    it('does not postpone stall recovery when play() is pressed repeatedly every 10s on a frozen stream', async () => {
      vi.useFakeTimers()
      vodMseSupported = true

      const video = createMockVideo()
      const events: PlayerEvents = {
        onTime: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      }
      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
      const loadPromise = player.load('https://cdn.test/hls/master-v1a1.m3u8', 0, true)
      video.dispatch('canplay')
      await loadPromise

      const hls = mockVodHlsInstances[mockVodHlsInstances.length - 1]

      // Start frozen resume at t=0s, then spam play() at t=10s (and verify recovery still happens at 12s + 4s = 16s!).
      player.play()
      await vi.advanceTimersByTimeAsync(10000)
      player.play()
      expect(hls.recoverMediaError).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(2500)
      expect(hls.recoverMediaError).toHaveBeenCalledTimes(1)

      player.play() // Repeated play during media recovery must NOT cancel/delay recovery failure!
      await vi.advanceTimersByTimeAsync(4500)
      expect(events.onError).toHaveBeenCalledWith('MSE_CODEC_UNSUPPORTED')
      player.close()
    })
  })

  it('#3 (P1 #08): REWIND / seek() after ended keeps stopped state without re-arming watchdog or switching to AVPlay', async () => {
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
          title="Rewind After Ended"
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

    // Movie finishes at 600s (no onPlayNextEpisode).
    await act(async () => {
      video.currentTime = 600
      video.dispatchEvent(new Event('timeupdate'))
      video.dispatchEvent(new Event('pause'))
      video.dispatchEvent(new Event('ended'))
      await Promise.resolve()
    })

    playSpy.mockClear()

    // Press ONLY REWIND (-30s -> 570s), wait for debounce + seeked, leave paused!
    act(() => { pressKey(KEY_CODES.REWIND) })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(video.currentTime).toBe(570)
    await act(async () => {
      video.dispatchEvent(new Event('seeked'))
      await Promise.resolve()
    })

    // Leave paused for 25s -> MUST NOT recoverMediaError, MUST NOT switch to AVPlay, MUST NOT autoplay!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25000)
    })

    expect(mockVodHlsInstances[0].recoverMediaError).not.toHaveBeenCalled()
    expect(av.openedUrls).toHaveLength(0)
    expect(av.api.seekTo).not.toHaveBeenCalled()
    expect(playSpy).not.toHaveBeenCalled()

    // Explicit Play AFTER rewind resumes cleanly from 570s!
    act(() => { pressKey(KEY_CODES.PLAY) })
    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  describe('#4 (P1 #13): Verifies audio index 0 against native tracks on HLS4', () => {
    it('marks ENG✓ (not RUS✓) when 1080p has only native ENG while catalog order is [RUS, ENG], and keeps RUS retryable', async () => {
      const av = createFakeAvPlay({
        tracksByUrl: (url) => url.includes('720')
          ? [
              { type: 'AUDIO', index: 0, extra_info: '{"language":"rus"}' },
              { type: 'AUDIO', index: 1, extra_info: '{"language":"eng"}' }
            ]
          : [
              { type: 'AUDIO', index: 0, extra_info: '{"language":"eng"}' }
            ]
      })
      window.webapis = { avplay: av.api }

      const files: VideoFile[] = [
        { quality: '1080p', url: { hls4: 'https://cdn.test/1080-eng-only.m3u8' } },
        { quality: '720p', url: { hls4: 'https://cdn.test/720-both.m3u8' } }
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
            itemId={401}
            title="Index 0 Verification"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/720-both.m3u8']))

      // Switch to 1080p (only ENG in container).
      act(() => { pressKey(49) })
      act(() => { pressKey(KEY_CODES.UP) })
      act(() => { pressKey(KEY_CODES.ENTER) })
      await waitFor(() => expect(av.openedUrls).toContain('https://cdn.test/1080-eng-only.m3u8'))

      // Open audio panel: RUS (index 0) MUST NOT have checkmark; ENG (index 1) MUST have checkmark!
      act(() => { pressKey(50) })
      const items = Array.from(container.querySelectorAll('.player-panel-item'))
      expect(items[0]?.textContent).not.toContain('✓')
      expect(items[1]?.textContent).toContain('✓')

      // Selecting RUS (index 0) is NOT ignored as a no-op -> reports track unavailable notice.
      act(() => { pressKey(KEY_CODES.UP) })
      act(() => { pressKey(KEY_CODES.ENTER) })
      await waitFor(() => expect(container.querySelector('.samsung-message')).not.toBeNull())
    })

    it('selects native track 1 (RUS) when catalog is [RUS, ENG] and container order is reversed [ENG (0), RUS (1)]', async () => {
      const av = createFakeAvPlay({
        tracksByUrl: () => [
          { type: 'AUDIO', index: 0, extra_info: '{"language":"eng"}' },
          { type: 'AUDIO', index: 1, extra_info: '{"language":"rus"}' }
        ]
      })
      window.webapis = { avplay: av.api }

      const files: VideoFile[] = [{ quality: '1080p', url: { hls4: 'https://cdn.test/1080-reversed.m3u8' } }]
      const audios = [
        { id: 1, index: 1, codec: 'aac', channels: 2, lang: 'rus', type: { id: 1, title: 'Dub', short_title: 'Дубляж' }, author: null },
        { id: 2, index: 2, codec: 'aac', channels: 2, lang: 'eng', type: { id: 2, title: 'Original', short_title: 'Оригинал' }, author: null }
      ]

      const { container } = render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={files[0].url.hls4!}
            files={files}
            audios={audios}
            streamingType="hls4"
            initialQuality="1080p"
            itemId={402}
            title="Reversed Native Order"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/1080-reversed.m3u8']))

      // Catalog index 0 (RUS) matched native track 1 -> setSelectTrack('AUDIO', 1) MUST be called!
      expect(av.selectedTracks).toContainEqual({ type: 'AUDIO', index: 1 })

      // Switch to ENG (index 1 -> native 0), then back to RUS (index 0 -> native 1).
      av.selectedTracks.length = 0
      act(() => { pressKey(50) })
      act(() => { pressKey(KEY_CODES.DOWN) })
      act(() => { pressKey(KEY_CODES.ENTER) })
      expect(av.selectedTracks).toEqual([{ type: 'AUDIO', index: 0 }])

      act(() => { pressKey(50) })
      act(() => { pressKey(KEY_CODES.UP) })
      act(() => { pressKey(KEY_CODES.ENTER) })
      expect(av.selectedTracks).toEqual([
        { type: 'AUDIO', index: 0 },
        { type: 'AUDIO', index: 1 }
      ])

      act(() => { pressKey(50) })
      const items = Array.from(container.querySelectorAll('.player-panel-item'))
      expect(items[0]?.textContent).toContain('✓')
      expect(items[1]?.textContent).not.toContain('✓')
    })
  })

  it('#5 (P1 #13): returning to 720p after temporary RUS-only fallback on 1080p automatically restores ENG via setSelectTrack', async () => {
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
          itemId={503}
          title="Quality Roundtrip Audio Restore"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(av.openedUrls).toEqual(['https://cdn.test/720-rus-eng.m3u8']))

    // Step 1: Select ENG (#1) on 720p -> setSelectTrack('AUDIO', 1) call #1.
    act(() => { pressKey(50) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    expect(av.selectedTracks).toEqual([{ type: 'AUDIO', index: 1 }])

    // Step 2: Switch to 1080p (only RUS) -> temporarily displays RUS✓ without losing requested ENG!
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.UP) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    await waitFor(() => expect(av.openedUrls).toContain('https://cdn.test/1080-rus-only.m3u8'))

    act(() => { pressKey(50) })
    const items1080 = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(items1080[0]?.textContent).toContain('✓')
    expect(items1080[1]?.textContent).not.toContain('✓')
    act(() => { pressKey(KEY_CODES.BACK) })

    // Step 3: Return to 720p (both RUS & ENG) -> MUST automatically re-select ENG via setSelectTrack('AUDIO', 1) call #2!
    act(() => { pressKey(49) })
    act(() => { pressKey(KEY_CODES.DOWN) })
    act(() => { pressKey(KEY_CODES.ENTER) })
    await waitFor(() => expect(av.openedUrls).toHaveLength(3))

    expect(av.selectedTracks).toEqual([
      { type: 'AUDIO', index: 1 },
      { type: 'AUDIO', index: 1 }
    ])

    act(() => { pressKey(50) })
    const itemsBack720 = Array.from(container.querySelectorAll('.player-panel-item'))
    expect(itemsBack720[0]?.textContent).not.toContain('✓')
    expect(itemsBack720[1]?.textContent).toContain('✓')
  })
})
