import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockHlsInstances: Array<{
  listeners: Map<string, Set<(...args: unknown[]) => void>>
  startPosition: number | undefined
  attachMedia: ReturnType<typeof vi.fn>
  loadSource: ReturnType<typeof vi.fn>
  recoverMediaError: ReturnType<typeof vi.fn>
  startLoad: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  emit: (event: string, ...args: unknown[]) => void
}> = []

let canUseVodMseValue = true

vi.mock('../../src/platform/tizen', () => ({
  setScreensaver: vi.fn()
}))

vi.mock('../../src/player/mseHls', () => {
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
    Hls: { Events, ErrorTypes },
    canUseVodMseHls: vi.fn((url?: string) => {
      if (!canUseVodMseValue) return false
      if (!url) return true
      return /\.m3u8(?:\?|$|#)/i.test(url)
    }),
    createTizenVodHls: vi.fn((startPositionSec?: number) => {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
      const instance = {
        listeners,
        startPosition: startPositionSec,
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
      mockHlsInstances.push(instance)
      return instance
    })
  }
})

import { SamsungVodMsePlayer, displayModeToCssObjectFit } from '../../src/tizen/vodMse'
import { Hls, createTizenVodHls } from '../../src/player/mseHls'
import type { PlayerEvents } from '../../src/tizen/avplay'

function createMockVideo() {
  const listeners = new Map<string, Set<EventListener>>()
  let paused = true
  let duration = 3600
  let currentTime = 0
  let srcAttr: string | null = null
  const style: Record<string, string> = {}
  const video = {
    style,
    get paused() { return paused },
    get duration() { return duration },
    set duration(v: number) { duration = v },
    get currentTime() { return currentTime },
    set currentTime(v: number) { currentTime = v },
    error: null as { code: number } | null,
    play: vi.fn(() => {
      paused = false
      return Promise.resolve()
    }),
    pause: vi.fn(() => {
      paused = true
    }),
    load: vi.fn(),
    removeAttribute: vi.fn((attr: string) => {
      if (attr === 'src') srcAttr = null
    }),
    getAttribute: vi.fn((attr: string) => (attr === 'src' ? srcAttr : null)),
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

describe('SamsungVodMsePlayer', () => {
  let events: PlayerEvents

  beforeEach(() => {
    vi.clearAllMocks()
    mockHlsInstances.length = 0
    canUseVodMseValue = true
    events = {
      onTime: vi.fn(),
      onBuffering: vi.fn(),
      onPlaying: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn(),
      onStage: vi.fn()
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('plays muxed classic HLS via createTizenVodHls, strips ac3default=1, and passes startPosition', async () => {
    const video = createMockVideo()
    const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)

    const loadPromise = player.load(
      'https://cdn.test/hls/master-v1a1.m3u8?token=abc&ac3default=1',
      245,
      false
    )

    expect(createTizenVodHls).toHaveBeenCalledWith(245)
    expect(mockHlsInstances).toHaveLength(1)
    const hls = mockHlsInstances[0]
    expect(hls.attachMedia).toHaveBeenCalledWith(video)
    expect(hls.loadSource).toHaveBeenCalledWith('https://cdn.test/hls/master-v1a1.m3u8?token=abc')
    expect(events.onStage).toHaveBeenCalledWith('connecting')

    hls.emit(Hls.Events.MANIFEST_PARSED)
    expect(events.onStage).toHaveBeenCalledWith('preparing')
    video.currentTime = 245
    video.dispatch('canplay')
    video.dispatch('playing')
    video.currentTime = 245.5
    video.dispatch('timeupdate')

    const media = await loadPromise
    expect(media).toEqual({ duration: 3600, tracks: [], live: false })
    expect(video.play).toHaveBeenCalled()
    expect(events.onPlaying).toHaveBeenCalledWith(true)
    expect(events.onBuffering).toHaveBeenLastCalledWith(false, 100)
  })

  it('rejects demuxed HLS4 and non-HLS MP4 streams with MSE_UNSUPPORTED_STREAM', async () => {
    const video = createMockVideo()
    const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)

    await expect(
      player.load('https://cdn.test/hls4/master.m3u8', 0, false, 30000, { isDemuxedHls4: true })
    ).rejects.toThrow('MSE_UNSUPPORTED_STREAM')

    await expect(
      player.load('https://cdn.test/movie.mp4', 0, false)
    ).rejects.toThrow('MSE_UNSUPPORTED_STREAM')

    expect(mockHlsInstances).toHaveLength(0)
  })

  it('fails fast with MSE_CODEC_UNSUPPORTED on bufferAddCodecError and after 1 media error recovery', async () => {
    const video = createMockVideo()
    const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)

    const p1 = player.load('https://cdn.test/hls/master-v1a1.m3u8', 0, false)
    mockHlsInstances[0].emit(Hls.Events.ERROR, {
      fatal: true,
      type: Hls.ErrorTypes.MEDIA_ERROR,
      details: 'bufferAddCodecError'
    })
    await expect(p1).rejects.toThrow('MSE_CODEC_UNSUPPORTED')
    expect(mockHlsInstances[0].recoverMediaError).not.toHaveBeenCalled()

    const p2 = player.load('https://cdn.test/hls/master-v1a1.m3u8', 0, false)
    const hls2 = mockHlsInstances[1]
    hls2.emit(Hls.Events.ERROR, {
      fatal: true,
      type: Hls.ErrorTypes.MEDIA_ERROR,
      details: 'bufferStalledError'
    })
    expect(hls2.recoverMediaError).toHaveBeenCalledTimes(1)
    hls2.emit(Hls.Events.ERROR, {
      fatal: true,
      type: Hls.ErrorTypes.MEDIA_ERROR,
      details: 'bufferStalledError'
    })
    await expect(p2).rejects.toThrow('MSE_CODEC_UNSUPPORTED')
  })

  it('respects paused=true on load and never calls video.play()', async () => {
    const video = createMockVideo()
    const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)

    const loadPromise = player.load('https://cdn.test/hls/master-v1a1.m3u8', 60, true)
    const hls = mockHlsInstances[0]
    hls.emit(Hls.Events.MANIFEST_PARSED)
    hls.emit(Hls.Events.FRAG_BUFFERED)

    await loadPromise
    expect(video.play).not.toHaveBeenCalled()
    expect(video.pause).toHaveBeenCalled()
    expect(events.onPlaying).toHaveBeenCalledWith(false)
  })

  it('maps display modes to CSS objectFit and releases HW decoder on suspend()', async () => {
    expect(displayModeToCssObjectFit('letterbox')).toBe('contain')
    expect(displayModeToCssObjectFit('auto')).toBe('contain')
    expect(displayModeToCssObjectFit('fullscreen')).toBe('fill')
    expect(displayModeToCssObjectFit('stretch')).toBe('fill')
    expect(displayModeToCssObjectFit('zoom')).toBe('cover')

    const video = createMockVideo()
    const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
    expect(player.setDisplayMode('fullscreen')).toBe(true)
    expect(video.style.objectFit).toBe('fill')
    expect(player.setDisplayMode('letterbox')).toBe(true)
    expect(video.style.objectFit).toBe('contain')

    const loadPromise = player.load('https://cdn.test/hls/master-v1a1.m3u8', 10, false)
    video.currentTime = 10
    video.dispatch('canplay')
    video.dispatch('playing')
    video.currentTime = 10.5
    video.dispatch('timeupdate')
    await loadPromise

    const hls = mockHlsInstances[0]
    player.suspend()
    expect(player.isSuspended()).toBe(true)
    expect(hls.destroy).toHaveBeenCalledTimes(1)
    expect(video.removeAttribute).toHaveBeenCalledWith('src')
    expect(video.load).toHaveBeenCalled()
    // Returning false tells SamsungPlayerScreen to reload cleanly at the saved time.
    expect(player.resumeFromSuspend()).toBe(false)
    expect(player.isSuspended()).toBe(false)
  })
})
