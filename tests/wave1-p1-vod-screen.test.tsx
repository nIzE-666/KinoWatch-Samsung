import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import {
  getSavedAudioPreference,
  saveLocalSettings,
  saveSubtitlePreference
} from '../src/storage'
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

import { getDeviceInfo, getMediaLinks, updateDeviceSettings } from '../src/api/kinopub'
import { fetchIntroDbSegments } from '../src/api/introdb'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SamsungPlaybackScreen } from '../src/screens/SamsungPlaybackScreen'

function mockFetchResponse(opts: {
  status?: number
  url?: string
  contentType?: string
  bodyText?: string
}): Response {
  const status = opts.status ?? 200
  const cancel = vi.fn().mockResolvedValue(undefined)
  const encoded = new TextEncoder().encode(opts.bodyText ?? '')
  let done = false
  return {
    status,
    ok: status >= 200 && status < 300,
    url: opts.url ?? '',
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? (opts.contentType ?? '') : null)
    },
    body: {
      cancel,
      getReader: () => ({
        read: vi.fn(async () => {
          if (done) return { done: true, value: undefined }
          done = true
          return { done: false, value: encoded }
        }),
        cancel,
        releaseLock: vi.fn()
      })
    },
    arrayBuffer: async () => encoded.buffer,
    text: async () => opts.bodyText ?? ''
  } as unknown as Response
}

describe('Wave 1 P1 #09-#20 VOD screen regressions', () => {
  let state: AVPlayState
  let listener: AVPlayListener
  let avApi: AVPlayApi
  let tracks: AVPlayTrack[]
  let durationMs: number

  const baseFiles: VideoFile[] = [
    {
      quality: '720p',
      url: {
        hls: 'https://cdn.test/master-v1a1.m3u8',
        hls4: 'https://cdn.test/720-hls4.m3u8',
        http: 'https://cdn.test/720.mp4'
      }
    }
  ]

  const key = (keyCode: number) => fireEvent.keyDown(document, { keyCode })

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockVodHlsInstances.length = 0
    vodMseSupported = false
    vi.useFakeTimers({ shouldAdvanceTime: true })

    state = 'NONE'
    tracks = []
    durationMs = 3600_000
    avApi = {
      open: vi.fn(() => { state = 'IDLE' }),
      close: vi.fn(() => { state = 'NONE' }),
      getState: vi.fn(() => state),
      setDisplayRect: vi.fn(),
      setDisplayMethod: vi.fn(),
      setListener: vi.fn(l => { listener = l }),
      prepareAsync: vi.fn(success => { state = 'READY'; success() }),
      play: vi.fn(() => { state = 'PLAYING'; listener.oncurrentplaytime(1000) }),
      pause: vi.fn(() => { state = 'PAUSED' }),
      stop: vi.fn(() => { state = 'IDLE' }),
      seekTo: vi.fn((_ms, success) => success()),
      getDuration: vi.fn(() => durationMs),
      getCurrentTime: vi.fn(() => 1000),
      getTotalTrackInfo: vi.fn(() => tracks),
      getStreamingProperty: vi.fn(() => 'FALSE'),
      setSelectTrack: vi.fn(),
      setSilentSubtitle: vi.fn()
    }
    vi.stubGlobal('webapis', { avplay: avApi })
    vi.mocked(getDeviceInfo).mockResolvedValue({
      id: 99,
      settings: {
        support4k: 1,
        supportHevc: 0,
        supportHdr: 0,
        supportSsl: 1,
        mixedPlaylist: 0,
        serverLocation: [
          { id: 1, label: 'Netherlands', selected: 1 },
          { id: 2, label: 'Germany', selected: 0 }
        ],
        streamingType: [{ id: 1, label: 'hls', selected: 1 }]
      }
    })
    vi.mocked(updateDeviceSettings).mockResolvedValue(undefined)
    vi.mocked(getMediaLinks).mockResolvedValue({
      files: [{ quality: '720p', url: { hls: 'https://cdn.test/fresh-v1a1.m3u8' } }],
      subtitles: []
    })
    vi.mocked(fetchIntroDbSegments).mockResolvedValue(null)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    Element.prototype.scrollIntoView = vi.fn()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('#09 visibilitychange: hidden during MSE -> AVPlay settle gap', () => {
    it('recovers pending AVPlay engine creation on visible after hidden cancels rAF/50ms gap and still allows Back exit', async () => {
      vodMseSupported = true
      const onBack = vi.fn()

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            vodEngine="builtin"
            title="Gap Recovery"
            mediaId={77}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(mockVodHlsInstances.length).toBe(1))

      // Trigger MSE -> AVPlay fallback via fatal codec error.
      act(() => {
        mockVodHlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })

      // Wait until switchVodEngine('avplay') has torn down MSE and entered the rAF + 50ms gap (before avplay.open)!
      await waitFor(() => expect(document.querySelector('.vod-engine-badge')?.textContent).toBe('AVPlay'))
      expect(avApi.open).not.toHaveBeenCalled()

      // Hide BEFORE rAF + 50ms completes -> session.current is null, but pendingEngineSwitchRef preserves AVPlay target!
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(avApi.open).not.toHaveBeenCalled()

      // Return visible -> shows resume-required notice and recreates AVPlay session; pressing OK launches AVPlay!
      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))
      await waitFor(() => {
        expect(document.querySelector('.samsung-message')?.textContent).toMatch(/OK|resume/i)
      })

      key(13) // OK -> resumes into newly recreated AVPlay session!
      await waitFor(() => expect(avApi.open).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(avApi.play).toHaveBeenCalledTimes(1))

      // Back exits cleanly.
      key(10009)
      expect(onBack).toHaveBeenCalledOnce()
    })

    it('also recovers cleanly when hidden fires AFTER rAF and BEFORE the 50ms settle timer finishes', async () => {
      vodMseSupported = true
      const onBack = vi.fn()

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            vodEngine="builtin"
            title="Post-rAF Gap Recovery"
            mediaId={77}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(mockVodHlsInstances.length).toBe(1))
      act(() => {
        mockVodHlsInstances[0].emit('hlsError', {
          fatal: true,
          type: 'mediaError',
          details: 'manifestIncompatibleCodecsError'
        })
      })
      await waitFor(() => expect(document.querySelector('.vod-engine-badge')?.textContent).toBe('AVPlay'))

      // Advance past rAF (~16-32ms) into the 50ms settle window (before avplay.open fires).
      await act(async () => { await vi.advanceTimersByTimeAsync(25) })
      expect(avApi.open).not.toHaveBeenCalled()

      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))
      await act(async () => { await vi.advanceTimersByTimeAsync(150) })
      expect(avApi.open).not.toHaveBeenCalled()

      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
      act(() => document.dispatchEvent(new Event('visibilitychange')))
      key(13) // OK -> opens AVPlay!
      await waitFor(() => expect(avApi.open).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(avApi.play).toHaveBeenCalledTimes(1))

      key(10009)
      expect(onBack).toHaveBeenCalledOnce()
    })
  })

  describe('#10 Cancelled or failed episode switch unblocks clock, progress saves, and next attempts', () => {
    it('resets transitioning state and restores clock/progress saves when onPlayNextEpisode resolves false', async () => {
      const onTimeUpdate = vi.fn()
      let calls = 0
      const onPlayNextEpisode = vi.fn(async () => {
        calls += 1
        return calls > 1 // 1st attempt cancelled/failed, 2nd succeeds
      })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="S1E1"
            itemId={10}
            video={1}
            season={1}
            episode={1}
            mediaId={77}
            onPlayNextEpisode={onPlayNextEpisode}
            onTimeUpdate={onTimeUpdate}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      onTimeUpdate.mockClear()

      // Click Next episode button in controls -> resolves false (cancelled).
      const nextBtn = Array.from(document.querySelectorAll('.samsung-controls button'))
        .find(b => /Next/i.test(b.textContent || '')) as HTMLButtonElement | undefined
      expect(nextBtn).toBeDefined()
      fireEvent.click(nextBtn!)
      await waitFor(() => expect(onPlayNextEpisode).toHaveBeenCalledTimes(1))

      // Playback resumes, clock ticks update, and interval progress saving still works!
      act(() => listener.oncurrentplaytime(45000))
      await act(async () => { await vi.advanceTimersByTimeAsync(10100) })
      expect(onTimeUpdate).toHaveBeenCalledWith(45, { itemId: 10, video: 1, season: 1 })

      // Subsequent Next Episode press is NOT stuck behind transitioningEpisodeRef!
      fireEvent.click(nextBtn!)
      await waitFor(() => expect(onPlayNextEpisode).toHaveBeenCalledTimes(2))
    })
  })

  describe('#11 Early seek committed during loading flushes once ready (clamped to duration)', () => {
    it('queues seek committed during prepareAsync and executes it clamped to duration once ready', async () => {
      durationMs = 120_000
      let resolvePrepare!: () => void
      vi.mocked(avApi.prepareAsync).mockImplementation(success => {
        resolvePrepare = () => { state = 'READY'; success() }
      })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Early Seek"
            mediaId={77}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.open).toHaveBeenCalledOnce())

      // Press Right x3 while still loading and let 450ms seek debounce fire before prepareAsync completes!
      key(39)
      key(39)
      key(39)
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
      expect(avApi.seekTo).not.toHaveBeenCalled()

      // Now prepare completes -> queued seek MUST flush automatically!
      act(() => resolvePrepare())
      await waitFor(() => expect(avApi.seekTo).toHaveBeenCalledWith(30000, expect.any(Function), expect.any(Function)))
    })
  })

  describe('#12 Preserve saved bookmark when AVPlay resume seekTo fails on PLAYING', () => {
    it('does not overwrite saved 45:00 bookmark with 0:05 after resume seekTo fails unless passed or manually seeked', async () => {
      const onTimeUpdate = vi.fn()
      const onBack = vi.fn()
      vi.mocked(avApi.seekTo).mockImplementationOnce((_ms, _ok, err) => {
        err('TypeMismatchError')
      })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            startTime={2700}
            title="Bookmark Protection"
            itemId={55}
            video={1}
            mediaId={77}
            onTimeUpdate={onTimeUpdate}
            onBack={onBack}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      await waitFor(() => expect(avApi.seekTo).toHaveBeenCalledWith(2700_000, expect.any(Function), expect.any(Function)))

      // Stream keeps playing from 0:05 — 10s interval and Back MUST NOT overwrite 2700s bookmark with 5s!
      act(() => listener.oncurrentplaytime(5000))
      await act(async () => { await vi.advanceTimersByTimeAsync(10500) })
      expect(onTimeUpdate).not.toHaveBeenCalled()

      key(10009) // Back
      expect(onBack).toHaveBeenCalledOnce()
      expect(onTimeUpdate).not.toHaveBeenCalled()
    })
  })

  describe('#13 Audio selection rollback on failure & independent AUDIO/TEXT track restore', () => {
    it('rolls back audio UI selection & preference when selectAudio fails so user can retry immediately', async () => {
      tracks = [
        { type: 'AUDIO', index: 0, extra_info: JSON.stringify({ language: 'rus' }) },
        { type: 'AUDIO', index: 1, extra_info: JSON.stringify({ language: 'eng' }) }
      ]
      vi.mocked(avApi.setSelectTrack).mockImplementationOnce(() => {
        throw new Error('PLAYER_ERROR_INVALID_PARAMETER')
      })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls4!}
            files={[{ quality: '720p', url: { hls4: baseFiles[0].url.hls4 } }]}
            streamingType="hls4"
            initialQuality="720p"
            title="Audio Rollback"
            itemId={88}
            audios={[
              { lang: 'rus', title: 'Russian' },
              { lang: 'eng', title: 'English' }
            ]}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())

      // Open Audio panel (key '2' = 50), select track 1 (English) -> fails!
      key(50)
      await waitFor(() => expect(document.querySelector('.player-panel')).not.toBeNull())
      key(40)
      key(13)

      // Failed track MUST NOT persist audio preference!
      expect(getSavedAudioPreference(88)).toBeNull()

      // Retrying English immediately MUST attempt setSelectTrack again (not be treated as no-op)!
      key(50)
      await waitFor(() => expect(document.querySelector('.player-panel')).not.toBeNull())
      key(40)
      key(13)
      expect(avApi.setSelectTrack).toHaveBeenCalledTimes(2)
      expect(getSavedAudioPreference(88)).not.toBeNull()
    })

    it('still restores native AUDIO track even when native TEXT subtitle restoration fails', async () => {
      tracks = [
        { type: 'AUDIO', index: 0, extra_info: JSON.stringify({ language: 'rus' }) },
        { type: 'AUDIO', index: 1, extra_info: JSON.stringify({ language: 'eng' }) },
        { type: 'TEXT', index: 2, extra_info: JSON.stringify({ language: 'eng' }) }
      ]
      saveSubtitlePreference(91, { source: 'native', lang: 'eng' })

      vi.mocked(avApi.setSelectTrack).mockImplementation((type) => {
        if (type === 'TEXT') throw new Error('TEXT_TRACK_FAILED')
      })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls4!}
            files={[{ quality: '720p', url: { hls4: baseFiles[0].url.hls4 } }]}
            streamingType="hls4"
            initialQuality="720p"
            initialAudioIndex={1}
            title="Independent Track Restore"
            itemId={91}
            audios={[
              { lang: 'rus', title: 'Russian' },
              { lang: 'eng', title: 'English' }
            ]}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      expect(avApi.setSelectTrack).toHaveBeenCalledWith('AUDIO', 1)
    })
  })

  describe('#14 Anonymous empty-files .m3u8 defaults to AVPlay & explicit http routes to HTML <video>', () => {
    it('routes empty-files anonymous .m3u8 safely to AVPlay (not MSE) and routes streamingType=http to HTML <video>', async () => {
      vodMseSupported = true
      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://cdn.test/trailer-unknown.m3u8"
            files={[]}
            vodEngine="builtin"
            title="Trailer"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/trailer-unknown.m3u8'))
      expect(mockVodHlsInstances).toHaveLength(0)

      cleanup()
      vi.mocked(avApi.open).mockClear()

      render(
        <I18nProvider>
          <SamsungPlaybackScreen
            url="https://cdn.test/direct.mp4"
            files={baseFiles}
            initialQuality="720p"
            streamingType="http"
            title="Direct HTTP MP4"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        const video = document.querySelector('video.player-video') as HTMLVideoElement | null
        expect(video).not.toBeNull()
        expect(video?.getAttribute('src') || video?.src).toContain('https://cdn.test/720.mp4')
      })
      expect(avApi.open).not.toHaveBeenCalled()
    })
  })

  describe('#15 Fresh live time capture after slow updateDeviceSettings + link refresh', () => {
    it('resumes at live playback position captured after slow updateDeviceSettings instead of stale pre-POST timestamp', async () => {
      let resolveUpdate!: () => void
      vi.mocked(updateDeviceSettings).mockImplementation(() => new Promise(resolve => { resolveUpdate = resolve }))

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Slow Settings Reload"
            mediaId={77}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      // Current playback time before changing server is 10s.
      act(() => listener.oncurrentplaytime(10_000))

      // Open Panel 5 (53), click Germany server option to start slow updateDeviceSettings.
      key(53)
      await waitFor(() => expect(document.querySelector('.samsung-settings-panel')).not.toBeNull())
      const germanyBtn = Array.from(document.querySelectorAll('.samsung-settings-panel button'))
        .find(b => /Germany/i.test(b.textContent || '')) as HTMLButtonElement | undefined
      expect(germanyBtn).toBeDefined()
      fireEvent.click(germanyBtn!)
      await waitFor(() => expect(updateDeviceSettings).toHaveBeenCalledWith(99, { serverLocation: 2 }))

      // Video keeps playing for 8 more seconds (to 18s) while updateDeviceSettings is still in flight!
      act(() => listener.oncurrentplaytime(18_000))

      // Now POST finishes -> reload MUST resume at fresh 18s (18000ms), NOT stale 10s!
      act(() => resolveUpdate())
      await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/fresh-v1a1.m3u8'))
      await waitFor(() => expect(avApi.seekTo).toHaveBeenLastCalledWith(18_000, expect.any(Function), expect.any(Function)))
    })
  })

  describe('#16 & #17 Subtitle timeout notice, native clear, loadSequence binding, and empty refresh', () => {
    it('distinguishes 15s subtitle fetch timeout from user abort, clears loading notice, and restores previous cues', async () => {
      let fetchCalls = 0
      const fetchSpy = vi.fn((_url: string, init?: RequestInit) => {
        fetchCalls += 1
        if (fetchCalls === 1) {
          return Promise.resolve(mockFetchResponse({
            status: 200,
            bodyText: '1\n00:00:00,000 --> 00:01:00,000\nWorking Sub\n'
          }))
        }
        // Second subtitle hangs forever until 15s timeout aborts it!
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      })
      vi.stubGlobal('fetch', fetchSpy)

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Sub Timeout"
            mediaId={77}
            subtitles={[
              { lang: 'en', title: 'English', url: 'https://cdn.test/en.srt' },
              { lang: 'ru', title: 'Russian', url: 'https://cdn.test/ru.srt' }
            ]}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      act(() => listener.oncurrentplaytime(5000))

      // Select first subtitle track (Russian is sorted first -> fetch #1 succeeds!).
      key(51)
      key(40)
      key(13)
      await waitFor(() => expect(document.querySelector('.samsung-subtitle-text')?.textContent).toContain('Working Sub'))

      // Open subtitles menu again and select English (fetch #2 hangs until 15s timeout!).
      key(51)
      const englishBtn = await waitFor(() => {
        const btn = Array.from(document.querySelectorAll('.player-panel-item'))
          .find(el => /English/i.test(el.textContent || '')) as HTMLButtonElement | undefined
        expect(btn).toBeDefined()
        return btn!
      })
      fireEvent.click(englishBtn)
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))

      await act(async () => { await vi.advanceTimersByTimeAsync(15_200) })

      // Loading notice replaced by timeout message, and previous working cue is restored!
      await waitFor(() => {
        expect(document.querySelector('.samsung-message')?.textContent).toMatch(/timed out|timeout|превысил/i)
      })
      expect(document.querySelector('.samsung-subtitle-text')?.textContent).toContain('Working Sub')
    })

    it('ignores stale SRT completion from before a stream reload and accepts empty refreshed subtitle list', async () => {
      let resolveLateSrt!: (res: Response) => void
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { resolveLateSrt = resolve })))

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Sub Reload Generation"
            mediaId={77}
            subtitles={[{ lang: 'en', title: 'English', url: 'https://cdn.test/late.srt' }]}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())

      // Start loading external subtitle.
      key(51)
      key(40)
      key(13)
      await waitFor(() => expect(resolveLateSrt).toBeDefined())

      // Trigger connection error -> reload refreshes links with empty subtitles: []!
      act(() => listener.onerror('PLAYER_ERROR_CONNECTION_FAILED'))
      await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
      await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/fresh-v1a1.m3u8'))

      // Late SRT response from old loadSequence MUST be ignored!
      resolveLateSrt(mockFetchResponse({
        status: 200,
        bodyText: '1\n00:00:00,000 --> 00:01:00,000\nStale Cue\n'
      }))
      await act(async () => { await Promise.resolve() })
      act(() => listener.oncurrentplaytime(5000))
      expect(document.querySelector('.samsung-subtitle-text')).toBeNull()

      // Subtitle panel now reflects empty refreshed subtitle list (no stale English entry).
      key(51)
      const panelItems = Array.from(document.querySelectorAll('.player-panel-item')).map(el => el.textContent || '')
      expect(panelItems.some(text => /English/i.test(text))).toBe(false)
    })
  })

  describe('#18 IntroDB invalid duration guard in player auto-skip', () => {
    it('never auto-skips to duration-1 when IntroDB returns mismatched 0..9999 bounds for a 120s cut', async () => {
      durationMs = 120_000
      saveLocalSettings({ skipIntros: true, autoSkipIntro: true })
      vi.mocked(fetchIntroDbSegments).mockResolvedValue({
        intro: { startSec: 0, endSec: 9999 }
      })

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Short Cut"
            imdbId="tt1234567"
            season={1}
            episode={1}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      vi.mocked(avApi.seekTo).mockClear()

      act(() => listener.oncurrentplaytime(10_000))
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })

      expect(avApi.seekTo).not.toHaveBeenCalled()
      expect(document.querySelector('.samsung-skip-prompt')).toBeNull()
    })
  })

  describe('#19 & #20 CDN probe auth-expired refresh, immediate 503 banner, and toolbar collision guard', () => {
    it('triggers a single stream refresh on HTTP 403 auth-expired probe instead of showing dead-CDN banner', async () => {
      let openCount = 0
      vi.mocked(avApi.prepareAsync).mockImplementation(success => {
        openCount += 1
        if (openCount === 1) return // hangs on expired token
        state = 'READY'
        success()
      })
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockFetchResponse({
        status: 403,
        url: baseFiles[0].url.hls!,
        bodyText: 'Forbidden'
      })))

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Expired CDN Token"
            mediaId={77}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
      await waitFor(() => {
        expect(getMediaLinks).toHaveBeenCalledWith(77, { refresh: true, signal: expect.any(AbortSignal) })
      })
      await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/fresh-v1a1.m3u8'))
      expect(document.querySelector('.samsung-dead-cdn-banner')).toBeNull()
    })

    it('shows dead-CDN banner immediately on confirmed HTTP 503 and hides it while toolbar is open so OK never collides', async () => {
      vi.mocked(avApi.prepareAsync).mockImplementation(() => { /* hang at 0% */ })
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockFetchResponse({
        status: 503,
        url: baseFiles[0].url.hls!
      })))

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url={baseFiles[0].url.hls!}
            files={baseFiles}
            initialQuality="720p"
            title="Confirmed 503 CDN"
            mediaId={77}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      // Confirmed 503 -> banner appears promptly (< 1.5s, no 3.5s ambiguous delay).
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
      await waitFor(() => expect(document.querySelector('.samsung-dead-cdn-banner')).not.toBeNull())

      // Press Up to open toolbar -> dead-CDN banner hides and OK does NOT trigger server switch!
      key(38)
      await waitFor(() => expect(document.querySelector('.samsung-dead-cdn-banner')).toBeNull())
      key(13)
      expect(updateDeviceSettings).not.toHaveBeenCalled()
    })
  })
})
