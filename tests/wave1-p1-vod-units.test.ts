import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

vi.mock('../src/platform/tizen', () => ({
  setScreensaver: vi.fn()
}))

vi.mock('../src/player/mseHls', () => {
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
    canUseVodMseHls: vi.fn((url?: string) => !url || /\.m3u8(?:\?|$|#)/i.test(url)),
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

import { SamsungVodMsePlayer, stripAc3DefaultParam } from '../src/tizen/vodMse'
import { probeStreamCdn } from '../src/tizen/cdnProbe'
import { validateSkipSegmentForDuration } from '../src/api/introdb'
import { getStreamUrl } from '../src/platform/media'
import type { PlayerEvents } from '../src/tizen/avplay'

function createMockTimeRanges(ranges: Array<[number, number]>): TimeRanges {
  return {
    length: ranges.length,
    start: (i: number) => ranges[i][0],
    end: (i: number) => ranges[i][1]
  }
}

function createMockVideo(opts?: { rejectSeek?: boolean }) {
  const listeners = new Map<string, Set<EventListener>>()
  let paused = true
  let seeking = false
  let duration = 600
  let currentTime = 0
  let buffered = createMockTimeRanges([])
  let seekable = createMockTimeRanges([])
  const style: Record<string, string> = {}

  const video = {
    style,
    get paused() { return paused },
    get seeking() { return seeking },
    set seeking(v: boolean) { seeking = v },
    get duration() { return duration },
    set duration(v: number) { duration = v },
    get currentTime() { return currentTime },
    set currentTime(v: number) {
      if (opts?.rejectSeek) return
      currentTime = v
    },
    get buffered() { return buffered },
    set buffered(r: TimeRanges) { buffered = r },
    get seekable() { return seekable },
    set seekable(r: TimeRanges) { seekable = r },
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

function mockFetchResponse(opts: {
  status?: number
  url?: string
  contentType?: string
  bodyText?: string
  cancelSpy?: ReturnType<typeof vi.fn>
}): Response {
  const status = opts.status ?? 200
  const cancelSpy = opts.cancelSpy ?? vi.fn().mockResolvedValue(undefined)
  const encoded = opts.bodyText != null ? new TextEncoder().encode(opts.bodyText) : new Uint8Array([1, 2, 3])
  let done = false
  return {
    status,
    ok: status >= 200 && status < 300,
    url: opts.url ?? '',
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? (opts.contentType ?? '') : null)
    },
    body: {
      cancel: cancelSpy,
      getReader: () => ({
        read: vi.fn(async () => {
          if (done) return { done: true, value: undefined }
          done = true
          return { done: false, value: encoded }
        }),
        cancel: cancelSpy,
        releaseLock: vi.fn()
      })
    },
    text: vi.fn(async () => opts.bodyText ?? '')
  } as unknown as Response
}

describe('Wave 1 P1 #07, #08, #14, #18, #19, #20 unit regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHlsInstances.length = 0
    vi.useFakeTimers()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('#07 MSE resume position verification & single bounded correction', () => {
    it('suppresses startup 0s ticks, performs at most one bounded correction seek for 3.2s resume, and verifies actual seek()', async () => {
      const video = createMockVideo()
      const events: PlayerEvents = {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn(),
        onWarning: vi.fn()
      }

      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
      const loadPromise = player.load('https://cdn.test/master-v1a1.m3u8', 3.2, false)

      // Video starts at currentTime=0 before resume is confirmed: early 0 tick must NOT leak to onTime!
      video.currentTime = 0
      video.dispatch('timeupdate')
      expect(events.onTime).not.toHaveBeenCalledWith(0)

      // Loaded metadata + canplay with buffered/seekable covering 3.2s triggers single correction seek to 3.2s.
      video.buffered = createMockTimeRanges([[0, 20]])
      video.seekable = createMockTimeRanges([[0, 600]])
      video.dispatch('loadedmetadata')
      video.dispatch('canplay')

      expect(video.currentTime).toBeCloseTo(3.2, 1)
      video.dispatch('seeked')
      video.dispatch('playing')
      video.currentTime = 3.5
      video.dispatch('timeupdate')
      await loadPromise
      expect(events.onTime).toHaveBeenCalledWith(3.2)

      // Calling seek() when the underlying video stays stuck at 0 must NOT lie by returning true!
      const stuckVideo = createMockVideo({ rejectSeek: true })
      const stuckEvents: PlayerEvents = {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn(),
        onWarning: vi.fn()
      }
      const stuckPlayer = new SamsungVodMsePlayer(stuckVideo as unknown as HTMLVideoElement, stuckEvents)
      const p = stuckPlayer.load('https://cdn.test/master-v1a1.m3u8', 0, true)
      stuckVideo.dispatch('canplay')
      await p

      const seekPromise = stuckPlayer.seek(3.2)
      stuckVideo.dispatch('seeked')
      const seekOk = await seekPromise
      expect(seekOk).toBe(false)
      expect(stuckEvents.onTime).not.toHaveBeenCalledWith(3.2)
    })
  })

  describe('#08 MSE play() rejection, MEDIA_ERR_DECODE recovery -> fallback, and stall watchdog', () => {
    it('does not emit onPlaying(true) on non-AbortError play() rejection and fails cleanly for AVPlay fallback', async () => {
      const video = createMockVideo()
      const notSupported = new DOMException('Codec unsupported', 'NotSupportedError')
      video.play.mockRejectedValueOnce(notSupported)

      const events: PlayerEvents = {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      }

      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
      const loadPromise = player.load('https://cdn.test/master-v1a1.m3u8', 0, false)
      video.dispatch('canplay')

      await expect(loadPromise).rejects.toThrow(/MSE_CODEC_UNSUPPORTED|MSE_PLAY_FAILED/i)
      expect(events.onPlaying).not.toHaveBeenCalledWith(true)
    })

    it('attempts one recoverMediaError within 2.5s on MEDIA_ERR_DECODE even with hls attached, then fails to AVPlay fallback', async () => {
      const video = createMockVideo()
      const events: PlayerEvents = {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      }

      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
      const loadPromise = player.load('https://cdn.test/master-v1a1.m3u8', 0, false)
      video.dispatch('canplay')
      video.dispatch('playing')
      video.currentTime = 0.5
      video.dispatch('timeupdate')
      await loadPromise

      const hls = mockHlsInstances[0]
      video.error = { code: 3 } // MEDIA_ERR_DECODE
      video.dispatch('error')

      expect(hls.recoverMediaError).toHaveBeenCalledTimes(1)
      expect(events.onError).not.toHaveBeenCalled()

      // Still unrecovered after 2.5s -> fails with MSE_CODEC_UNSUPPORTED so SamsungPlayerScreen falls back to AVPlay!
      await vi.advanceTimersByTimeAsync(2600)
      expect(events.onError).toHaveBeenCalledWith(expect.stringMatching(/MSE_CODEC_UNSUPPORTED|MSE_MEDIA_ERROR/))
    })

    it('triggers post-start stall watchdog when playing clock freezes, but stays idle while paused, hidden, or seeking', async () => {
      const video = createMockVideo()
      const events: PlayerEvents = {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      }

      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
      const loadPromise = player.load('https://cdn.test/master-v1a1.m3u8', 0, false)
      video.dispatch('canplay')
      video.dispatch('playing')
      video.currentTime = 0.5
      video.dispatch('timeupdate')
      await loadPromise
      video.dispatch('playing')

      // While paused -> watchdog must NOT fire even after 30s.
      player.pause()
      await vi.advanceTimersByTimeAsync(30000)
      expect(events.onError).not.toHaveBeenCalled()
      expect(mockHlsInstances[0].recoverMediaError).not.toHaveBeenCalled()

      // Resume -> while hidden, watchdog must NOT fire.
      player.play()
      video.dispatch('playing')
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      await vi.advanceTimersByTimeAsync(30000)
      expect(events.onError).not.toHaveBeenCalled()

      // Visible + playing + frozen currentTime -> watchdog recovers then fails cleanly for AVPlay fallback!
      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
      await vi.advanceTimersByTimeAsync(13000)
      expect(mockHlsInstances[0].recoverMediaError).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(13000)
      expect(events.onError).toHaveBeenCalledWith('MSE_CODEC_UNSUPPORTED')
    })
  })

  describe('#14 Exact ac3default=1 stripping, demuxed HLS4 rejection, and explicit streamingType alignment', () => {
    it('strips only exact ac3default=1 while preserving ac3default=10 and signed query bytes', () => {
      expect(stripAc3DefaultParam('https://cdn.test/master.m3u8?sig=Ab+C%2F1&ac3default=1&exp=999')).toBe(
        'https://cdn.test/master.m3u8?sig=Ab+C%2F1&exp=999'
      )
      expect(stripAc3DefaultParam('https://cdn.test/master.m3u8?ac3default=1')).toBe(
        'https://cdn.test/master.m3u8'
      )
      expect(stripAc3DefaultParam('https://cdn.test/master.m3u8?ac3default=10&sig=Xy%3D1')).toBe(
        'https://cdn.test/master.m3u8?ac3default=10&sig=Xy%3D1'
      )
      expect(stripAc3DefaultParam('https://cdn.test/master.m3u8?ac3default=1#frag')).toBe(
        'https://cdn.test/master.m3u8#frag'
      )
    })

    it('rejects explicit isDemuxedHls4 streams in SamsungVodMsePlayer and honors explicit http/hls4 in getStreamUrl', async () => {
      const video = createMockVideo()
      const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      })
      await expect(
        player.load('https://cdn.test/hls4-master.m3u8', 0, false, 30000, { isDemuxedHls4: true })
      ).rejects.toThrow('MSE_UNSUPPORTED_STREAM')

      const files = [
        {
          quality: '1080p',
          url: {
            hls: 'https://cdn.test/classic.m3u8',
            hls4: 'https://cdn.test/demuxed.m3u8',
            http: 'https://cdn.test/direct.mp4'
          }
        }
      ]
      expect(getStreamUrl(files, '1080p', 'http', { preferClassicHls: true })).toBe('https://cdn.test/direct.mp4')
      expect(getStreamUrl(files, '1080p', 'hls4', { preferClassicHls: true })).toBe('https://cdn.test/demuxed.m3u8')
      expect(getStreamUrl(files, '1080p', undefined, { preferClassicHls: true })).toBe('https://cdn.test/classic.m3u8')
    })
  })

  describe('#18 IntroDB segment duration validation', () => {
    it('rejects out-of-bounds, >40% span, final-5s, and unknown-duration segments from automatic skip', () => {
      // Unknown duration (0) -> cannot auto-skip.
      expect(validateSkipSegmentForDuration({ kind: 'intro', startSec: 10, endSec: 60 }, 0)).toEqual({
        kind: 'intro',
        startSec: 10,
        endSec: 60,
        allowAutoSkip: false
      })

      // Mismatched long cut (0..9999) on a 120s clip -> rejected completely (null)!
      expect(validateSkipSegmentForDuration({ kind: 'intro', startSec: 0, endSec: 9999 }, 120)).toBeNull()

      // Intro covering > 40% of video (10..80 on 120s = 58%) -> downgraded to manual-only (allowAutoSkip: false).
      expect(validateSkipSegmentForDuration({ kind: 'intro', startSec: 10, endSec: 80 }, 120)).toEqual({
        kind: 'intro',
        startSec: 10,
        endSec: 80,
        allowAutoSkip: false
      })

      // Intro landing within final 5s of video (90..118 on 120s) -> downgraded to manual-only.
      expect(validateSkipSegmentForDuration({ kind: 'intro', startSec: 90, endSec: 118 }, 120)).toEqual({
        kind: 'intro',
        startSec: 90,
        endSec: 118,
        allowAutoSkip: false
      })

      // Normal 60s intro inside a 2400s episode -> auto-skip allowed!
      expect(validateSkipSegmentForDuration({ kind: 'intro', startSec: 30, endSec: 90 }, 2400)).toEqual({
        kind: 'intro',
        startSec: 30,
        endSec: 90,
        allowAutoSkip: true
      })
    })
  })

  describe('#19 & #20 cdnProbe auth-expired detection and actual segment probing', () => {
    it('returns auth-expired on HTTP 401/403/410 without reading body as a playlist', async () => {
      for (const status of [401, 403, 410]) {
        const cancelSpy = vi.fn().mockResolvedValue(undefined)
        const textSpy = vi.fn(async () => '#EXTM3U\nshould-never-read.ts')
        const res = mockFetchResponse({
          status,
          url: 'https://nl-cdn.cdntogo.net/master.m3u8',
          contentType: 'application/vnd.apple.mpegurl',
          cancelSpy
        })
        ;(res as unknown as { text: typeof textSpy }).text = textSpy
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(res))

        const result = await probeStreamCdn('https://nl-cdn.cdntogo.net/master.m3u8')
        expect(result).toMatchObject({
          status: 'auth-expired',
          host: 'nl-cdn.cdntogo.net',
          httpStatus: status
        })
        expect(cancelSpy).toHaveBeenCalledTimes(1)
        expect(textSpy).not.toHaveBeenCalled()
      }
    })

    it('probes an actual media segment on the same host AND across variant .m3u8 on another host with body.cancel()', async () => {
      const segCancel1 = vi.fn().mockResolvedValue(undefined)
      const fetchSameHost = vi.fn()
        .mockResolvedValueOnce(mockFetchResponse({
          status: 200,
          url: 'https://edge1.cdntogo.net/video/index.m3u8',
          contentType: 'application/vnd.apple.mpegurl',
          bodyText: '#EXTM3U\n#EXTINF:6.0,\nseg-001.ts\n'
        }))
        .mockResolvedValueOnce(mockFetchResponse({
          status: 200,
          url: 'https://edge1.cdntogo.net/video/seg-001.ts',
          contentType: 'video/mp2t',
          cancelSpy: segCancel1
        }))
      vi.stubGlobal('fetch', fetchSameHost)

      const res1 = await probeStreamCdn('https://edge1.cdntogo.net/video/index.m3u8')
      expect(res1).toMatchObject({ status: 'ok', host: 'edge1.cdntogo.net' })
      expect(fetchSameHost).toHaveBeenCalledTimes(2)
      expect(fetchSameHost.mock.calls[1][0]).toBe('https://edge1.cdntogo.net/video/seg-001.ts')
      expect(segCancel1).toHaveBeenCalledTimes(1)

      // Master -> cross-host variant .m3u8 -> cross-host media segment!
      const segCancel2 = vi.fn().mockResolvedValue(undefined)
      const fetchCrossHost = vi.fn()
        .mockResolvedValueOnce(mockFetchResponse({
          status: 200,
          url: 'https://master.cdntogo.net/master.m3u8',
          contentType: 'application/vnd.apple.mpegurl',
          bodyText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000\nhttps://node2.cdntogo.net/720/index.m3u8\n'
        }))
        .mockResolvedValueOnce(mockFetchResponse({
          status: 200,
          url: 'https://node2.cdntogo.net/720/index.m3u8',
          contentType: 'application/vnd.apple.mpegurl',
          bodyText: '#EXTM3U\n#EXTINF:6.0,\nchunk-0.ts\n'
        }))
        .mockResolvedValueOnce(mockFetchResponse({
          status: 200,
          url: 'https://node2.cdntogo.net/720/chunk-0.ts',
          contentType: 'video/mp2t',
          cancelSpy: segCancel2
        }))
      vi.stubGlobal('fetch', fetchCrossHost)

      const res2 = await probeStreamCdn('https://master.cdntogo.net/master.m3u8')
      expect(res2).toMatchObject({ status: 'ok', host: 'node2.cdntogo.net' })
      expect(fetchCrossHost).toHaveBeenCalledTimes(3)
      expect(fetchCrossHost.mock.calls[2][0]).toBe('https://node2.cdntogo.net/720/chunk-0.ts')
      expect(segCancel2).toHaveBeenCalledTimes(1)
    })
  })
})
