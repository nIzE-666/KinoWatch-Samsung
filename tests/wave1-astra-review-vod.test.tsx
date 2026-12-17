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

import { getDeviceInfo, getMediaLinks, updateDeviceSettings } from '../src/api/kinopub'
import { fetchIntroDbSegments } from '../src/api/introdb'
import { SamsungPlaybackScreen } from '../src/screens/SamsungPlaybackScreen'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SamsungVodMsePlayer } from '../src/tizen/vodMse'
import { KEY_CODES } from '../src/hooks'

function createMockTimeRanges(ranges: Array<[number, number]>): TimeRanges {
  return {
    length: ranges.length,
    start: (i: number) => ranges[i][0],
    end: (i: number) => ranges[i][1]
  }
}

function createMockVideo() {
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
    set currentTime(v: number) { currentTime = v },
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

describe('Astra Wave 1 review regressions: VOD Findings #3, #4, #5, #7, #8, #9, #10, #11, #12, #13, #14', () => {
  let state: AVPlayState
  let listener: AVPlayListener
  let avApi: AVPlayApi
  let tracks: AVPlayTrack[]
  let durationMs: number
  let htmlPlaySpy: ReturnType<typeof vi.spyOn>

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
      files: [{ quality: '1080p', url: { hls: 'https://cdn.test/fresh-1080.m3u8' } }],
      subtitles: []
    })
    vi.mocked(fetchIntroDbSegments).mockResolvedValue(null)
    htmlPlaySpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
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

  it('Finding #3: routes opaque HTTP trailer to HTML <video> (never AVPlay) and never routes /hls4/master-v1a1.m3u8 to hls.light', async () => {
    vodMseSupported = true

    // Case A: opaque HTTP URL with files=[] and unknown streamingType -> HTML <video>, NOT AVPlay.
    render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url="https://cdn.test/opaque?format=mp4"
          files={[]}
          title="Opaque Trailer"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    await waitFor(() => {
      const video = document.querySelector('video.player-video') as HTMLVideoElement | null
      expect(video).not.toBeNull()
      expect(video?.getAttribute('src') || video?.src).toContain('https://cdn.test/opaque?format=mp4')
    })
    expect(avApi.open).not.toHaveBeenCalled()

    cleanup()
    vi.mocked(avApi.open).mockClear()
    mockVodHlsInstances.length = 0

    // Case B: /hls4/master-v1a1.m3u8 with files=[] and unknown streamingType -> AVPlay (never hls.light!).
    render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url="https://cdn.test/hls4/master-v1a1.m3u8"
          files={[]}
          vodEngine="builtin"
          title="HLS4 Trailer"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/hls4/master-v1a1.m3u8'))
    expect(mockVodHlsInstances).toHaveLength(0)
  })

  it('Finding #4: preserves Pause pressed during prepareAsync across HTML MP4 handoff and clears spinner on canplay/seeked when paused', async () => {
    let failPrepare!: (err: string) => void
    vi.mocked(avApi.prepareAsync).mockImplementation((_ok, err) => {
      failPrepare = err as (err: string) => void
    })

    const files: VideoFile[] = [
      { quality: '720p', url: { hls: 'https://cdn.test/720.m3u8', http: 'https://cdn.test/720.mp4' } }
    ]

    render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url="https://cdn.test/720.m3u8"
          files={files}
          initialQuality="720p"
          startTime={41}
          title="Paused MP4 Handoff"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/720.m3u8'))
    htmlPlaySpy.mockClear()

    // User presses Pause while AVPlay prepareAsync is still in flight!
    key(KEY_CODES.PAUSE)

    // Now last HLS candidate fails -> hands off to HTML MP4 preserving paused=true!
    act(() => failPrepare('PLAYER_ERROR_NOT_SUPPORTED_FORMAT'))

    const video = await waitFor(() => {
      const el = document.querySelector('video.player-video') as HTMLVideoElement | null
      expect(el).not.toBeNull()
      return el!
    })
    Object.defineProperty(video, 'paused', { value: true, configurable: true })
    fireEvent(video, new Event('loadedmetadata'))
    expect(htmlPlaySpy).not.toHaveBeenCalled()

    // Loading spinner must clear cleanly on canplay/seeked when video is already paused!
    expect(document.querySelector('.samsung-buffer')).not.toBeNull()
    fireEvent(video, new Event('canplay'))
    await waitFor(() => expect(document.querySelector('.samsung-buffer')).toBeNull())
  })

  it('Finding #5: filters HEVC Main10 before applying audio index so 4K AVC /avc/master-v1a2.m3u8 opens on TU7000 (direct & MSE->AVPlay)', async () => {
    vi.stubGlobal('tizen', {})
    vi.stubGlobal('webapis', {
      avplay: avApi,
      productinfo: { getModel: () => 'UE43TU7090UXRU', getFirmware: () => 'T-KTS2DEUC' }
    })

    const files: VideoFile[] = [
      {
        quality: '2160p',
        codec: 'hevc',
        profile: 'Main 10',
        bitDepth: 10,
        url: { hls: 'https://cdn.test/main/master-v1a1.m3u8' }
      },
      {
        quality: '2160p',
        codec: 'h264',
        url: { hls: 'https://cdn.test/avc/master-v1a1.m3u8' }
      }
    ]

    // Direct AVPlay launch with rewritten initialAudioIndex=1 URL from unsafe Main10 file.
    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/main/master-v1a2.m3u8"
          files={files}
          initialQuality="2160p"
          initialAudioIndex={1}
          title="TU7000 4K Safe AVC"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.open).toHaveBeenCalledOnce())
    expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/avc/master-v1a2.m3u8')
    expect(avApi.open).not.toHaveBeenCalledWith(expect.stringContaining('/main/'))

    // MSE -> AVPlay fallback on TU7000 with same dual-2160p files also opens /avc/master-v1a2.m3u8!
    cleanup()
    vi.mocked(avApi.open).mockClear()
    mockVodHlsInstances.length = 0
    vodMseSupported = true

    render(
      <I18nProvider>
        <SamsungPlaybackScreen
          url="https://cdn.test/main/master-v1a1.m3u8"
          files={files}
          initialQuality="2160p"
          initialAudioIndex={1}
          vodEngine="builtin"
          title="TU7000 MSE->AVPlay Safe AVC"
          onBack={vi.fn()}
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

    await waitFor(() => expect(avApi.open).toHaveBeenCalledOnce())
    expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/avc/master-v1a2.m3u8')
    expect(avApi.open).not.toHaveBeenCalledWith(expect.stringContaining('/main/'))
  })

  it('Finding #7: does not clear pendingResumeSec on intermediate 3.2s while video.seeking=true; corrects after seeked drops to 0', async () => {
    vodMseSupported = true
    const video = createMockVideo()
    const events = {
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

    // loadedmetadata fires while video.seeking=true and currentTime temporarily reads 3.2!
    video.seeking = true
    video.currentTime = 3.2
    video.buffered = createMockTimeRanges([[0, 40]])
    video.seekable = createMockTimeRanges([[0, 600]])
    video.dispatch('loadedmetadata')
    video.dispatch('timeupdate')

    // Must NOT have cleared pendingResumeSec or emitted unstable 3.2 yet!
    expect(events.onTime).not.toHaveBeenCalled()

    // Now browser finishes seeked at 0s -> single bounded correction MUST seek back to 3.2s!
    video.seeking = false
    video.currentTime = 0
    video.dispatch('seeked')

    expect(video.currentTime).toBeCloseTo(3.2, 1)
    expect(events.onTime).not.toHaveBeenCalledWith(0)

    // Correction finishes at 3.2s, then playing + clock advance settles load cleanly.
    video.dispatch('seeked')
    expect(events.onTime).toHaveBeenCalledWith(3.2)
    video.dispatch('canplay')
    video.dispatch('playing')
    video.currentTime = 3.6
    video.dispatch('timeupdate')
    await loadPromise
  })

  it('Finding #8: MSE does not confirm onPlaying(true) without playing+clock advance, survives waiting/playing pairs and technical pause during recovery', async () => {
    vodMseSupported = true
    const video = createMockVideo()
    const events = {
      onTime: vi.fn(),
      onDuration: vi.fn(),
      onBuffering: vi.fn(),
      onPlaying: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn()
    }

    const player = new SamsungVodMsePlayer(video as unknown as HTMLVideoElement, events)
    const loadPromise = player.load('https://cdn.test/master-v1a1.m3u8', 0, false)

    // canplay + resolved play() WITHOUT playing event or clock movement -> MUST NOT emit onPlaying(true)!
    video.dispatch('canplay')
    await act(async () => { await Promise.resolve() })
    expect(events.onPlaying).not.toHaveBeenCalledWith(true)

    // Now genuine playing + advancing clock confirms playback!
    video.dispatch('playing')
    video.currentTime = 0.5
    video.dispatch('timeupdate')
    await loadPromise
    expect(events.onPlaying).toHaveBeenCalledWith(true)

    // Repeated waiting/playing pairs every 5s with frozen currentTime must NOT defeat 12s watchdog!
    const hls = mockVodHlsInstances[0]
    hls.recoverMediaError.mockImplementation(() => {
      // Simulate Chromium technical pause during MediaSource detach/reattach!
      video.dispatch('pause')
    })

    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(5000)
      video.dispatch('waiting')
      video.dispatch('playing')
    }
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1)

    // Bounded media recovery timer MUST still fire MSE_CODEC_UNSUPPORTED even after technical pause!
    await vi.advanceTimersByTimeAsync(4500)
    expect(events.onError).toHaveBeenCalledWith('MSE_CODEC_UNSUPPORTED')
  })

  it('Finding #9: flushes queued user seek right after performSkipSeek completes (both success and failure)', async () => {
    durationMs = 600_000
    vi.mocked(fetchIntroDbSegments).mockResolvedValue({ intro: { startSec: 0, endSec: 80 } })
    let resolveSkipSeek!: () => void
    let seekCalls = 0
    vi.mocked(avApi.seekTo).mockImplementation((ms, ok) => {
      seekCalls += 1
      if (seekCalls === 1 && ms === 80_000) {
        resolveSkipSeek = ok
        return
      }
      ok()
    })

    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/master-v1a1.m3u8"
          files={[{ quality: '720p', url: { hls: 'https://cdn.test/master-v1a1.m3u8' } }]}
          initialQuality="720p"
          title="Skip + Seek"
          imdbId="tt0123456"
          season={1}
          episode={1}
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(5000))
    await waitFor(() => expect(document.querySelector('.samsung-skip-prompt')).not.toBeNull())

    // Press OK to start performSkipSeek to 80s (held in flight!).
    key(13)
    expect(avApi.seekTo).toHaveBeenCalledWith(80_000, expect.any(Function), expect.any(Function))

    // User presses Right during in-flight skip seek and 450ms debounce elapses!
    key(39)
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })

    // Complete first skip seek -> queued user seek MUST fire immediately!
    act(() => resolveSkipSeek())
    await waitFor(() => expect(avApi.seekTo).toHaveBeenCalledTimes(2))

    // Also verify failure branch of performSkipSeek flushes a queued user seek!
    let rejectSkipSeek!: (err: string) => void
    vi.mocked(avApi.seekTo).mockImplementationOnce((_ms, _ok, err) => {
      rejectSkipSeek = err as (err: string) => void
    })
    act(() => listener.oncurrentplaytime(2000))
    vi.mocked(fetchIntroDbSegments).mockResolvedValue({ intro: { startSec: 0, endSec: 80 } })
    // Re-trigger skip on a fresh mount with failing skip seek:
    cleanup()
    vi.mocked(avApi.seekTo).mockReset()
    vi.mocked(avApi.seekTo)
      .mockImplementationOnce((_ms, _ok, err) => { rejectSkipSeek = err as (err: string) => void })
      .mockImplementation((_ms, ok) => ok())

    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/master-v1a1.m3u8"
          files={[{ quality: '720p', url: { hls: 'https://cdn.test/master-v1a1.m3u8' } }]}
          initialQuality="720p"
          title="Skip Error + Seek"
          imdbId="tt0123456"
          season={1}
          episode={2}
          onBack={vi.fn()}
        />
      </I18nProvider>
    )
    await waitFor(() => expect(avApi.play).toHaveBeenCalledTimes(2))
    act(() => listener.oncurrentplaytime(5000))
    await waitFor(() => expect(document.querySelector('.samsung-skip-prompt')).not.toBeNull())
    key(13)
    key(39)
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    act(() => rejectSkipSeek('SeekFailed'))
    await waitFor(() => expect(avApi.seekTo).toHaveBeenCalledTimes(2))
  })

  it('Finding #10: suppresses autoSkipIntro while saved bookmark is protected after AVPlay resume seekTo failure', async () => {
    durationMs = 3600_000
    saveLocalSettings({ skipIntros: true, autoSkipIntro: true })
    vi.mocked(fetchIntroDbSegments).mockResolvedValue({ intro: { startSec: 0, endSec: 80 } })
    vi.mocked(avApi.seekTo).mockImplementationOnce((_ms, _ok, err) => err('TypeMismatchError'))

    const onTimeUpdate = vi.fn()
    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/master-v1a1.m3u8"
          files={[{ quality: '720p', url: { hls: 'https://cdn.test/master-v1a1.m3u8' } }]}
          initialQuality="720p"
          startTime={2700}
          title="Protected Bookmark"
          itemId={77}
          imdbId="tt0123456"
          season={1}
          episode={1}
          onTimeUpdate={onTimeUpdate}
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.seekTo).toHaveBeenCalledWith(2700_000, expect.any(Function), expect.any(Function)))
    vi.mocked(avApi.seekTo).mockClear()

    // Playback ticks at 5s inside intro 0..80 -> autoSkipIntro MUST NOT run or wipe 2700s bookmark!
    act(() => listener.oncurrentplaytime(5000))
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })

    expect(avApi.seekTo).not.toHaveBeenCalled()
    expect(onTimeUpdate).not.toHaveBeenCalled()
  })

  it('Finding #11: does not mark failed initialAudioIndex active or substitute mismatched native language (DEU for ENG)', async () => {
    tracks = [
      { type: 'AUDIO', index: 0, extra_info: JSON.stringify({ language: 'rus' }) },
      { type: 'AUDIO', index: 1, extra_info: JSON.stringify({ language: 'deu' }) }
    ]

    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/720-hls4.m3u8"
          files={[{ quality: '720p', url: { hls4: 'https://cdn.test/720-hls4.m3u8' } }]}
          streamingType="hls4"
          initialQuality="720p"
          initialAudioIndex={1}
          title="Language Match"
          itemId={89}
          audios={[
            { lang: 'rus', title: 'Russian' },
            { lang: 'eng', title: 'English' }
          ]}
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
    // Must NOT substitute DEU track index 1 when ENG was requested, and must NOT save wrong preference!
    expect(avApi.setSelectTrack).not.toHaveBeenCalledWith('AUDIO', 1)
    expect(getSavedAudioPreference(89)).toBeNull()

    // Open Audio panel (key '2' = 50): track 0 (Russian) is active, NOT English!
    key(50)
    await waitFor(() => expect(document.querySelector('.player-panel')).not.toBeNull())
    const items = Array.from(document.querySelectorAll('.player-panel-item'))
    expect(items[0]?.textContent).toContain('✓')
    expect(items[1]?.textContent).not.toContain('✓')
  })

  it('Finding #12: captures live time (26s) and late Pause even when getMediaLinks fails during applyDeviceSettingChange', async () => {
    let rejectLinks!: (err: Error) => void
    vi.mocked(getMediaLinks).mockImplementation(() => new Promise((_res, rej) => { rejectLinks = rej }))

    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/master-v1a1.m3u8"
          files={[{ quality: '720p', url: { hls: 'https://cdn.test/master-v1a1.m3u8' } }]}
          initialQuality="720p"
          title="Failed Links Refresh"
          mediaId={77}
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(18_000))

    // Open Panel 5 and pick Germany server -> updateDeviceSettings resolves at 18s, then getMediaLinks starts.
    key(53)
    await waitFor(() => expect(document.querySelector('.samsung-settings-panel')).not.toBeNull())
    const germanyBtn = Array.from(document.querySelectorAll('.samsung-settings-panel button'))
      .find(b => /Germany/i.test(b.textContent || '')) as HTMLButtonElement
    fireEvent.click(germanyBtn)
    await waitFor(() => expect(getMediaLinks).toHaveBeenCalledTimes(1))

    // While getMediaLinks is pending, movie advances to 26s and user presses Pause!
    act(() => listener.oncurrentplaytime(26_000))
    key(KEY_CODES.PAUSE)
    vi.mocked(avApi.pause).mockClear()
    vi.mocked(avApi.seekTo).mockClear()

    // getMediaLinks fails -> fallback reload of old URL MUST resume at 26s AND stay paused!
    act(() => rejectLinks(new Error('Network down')))
    await waitFor(() => expect(avApi.seekTo).toHaveBeenCalledWith(26_000, expect.any(Function), expect.any(Function)))
    await waitFor(() => expect(avApi.pause).toHaveBeenCalled())
  })

  it('Finding #13: re-resolves native TEXT subtitle by language on quality switch and disables if preferred language disappears', async () => {
    tracks = [
      { type: 'TEXT', index: 2, extra_info: JSON.stringify({ language: 'eng' }) }
    ]

    const files: VideoFile[] = [
      { quality: '720p', url: { hls4: 'https://cdn.test/720-hls4.m3u8' } },
      { quality: '1080p', url: { hls4: 'https://cdn.test/1080-hls4.m3u8' } }
    ]

    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/720-hls4.m3u8"
          files={files}
          streamingType="hls4"
          initialQuality="720p"
          title="Quality Subtitle Re-resolve"
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())

    // Select native English TEXT track #2 on 720p.
    key(51)
    await waitFor(() => expect(document.querySelector('.player-panel')).not.toBeNull())
    const engSubBtn = Array.from(document.querySelectorAll('.player-panel-item'))
      .find(el => /eng/i.test(el.textContent || '')) as HTMLButtonElement
    expect(engSubBtn).toBeDefined()
    fireEvent.click(engSubBtn)
    expect(avApi.setSelectTrack).toHaveBeenCalledWith('TEXT', 2)

    // Switch quality to 1080p where index #2 is now GERMAN ('deu'), NOT English!
    vi.mocked(avApi.setSelectTrack).mockClear()
    tracks = [
      { type: 'TEXT', index: 2, extra_info: JSON.stringify({ language: 'deu' }) }
    ]
    key(49) // Quality panel
    await waitFor(() => expect(document.querySelector('.player-panel')).not.toBeNull())
    const q1080Btn = Array.from(document.querySelectorAll('.player-panel-item'))
      .find(el => /1080p/i.test(el.textContent || '')) as HTMLButtonElement
    fireEvent.click(q1080Btn)

    await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/1080-hls4.m3u8'))
    await waitFor(() => expect(avApi.play).toHaveBeenCalledTimes(2))

    // Must NOT select German TEXT #2!
    expect(avApi.setSelectTrack).not.toHaveBeenCalledWith('TEXT', 2)
    expect(avApi.setSilentSubtitle).toHaveBeenCalledWith(true)
  })

  it('Finding #14: launches cdnProbe on mid-playback quality switch when new quality hangs at 0% and refreshes on 403', async () => {
    let openCount = 0
    vi.mocked(avApi.prepareAsync).mockImplementation(success => {
      openCount += 1
      if (openCount === 2) return // 1080p quality switch hangs at 0%
      state = 'READY'
      success()
    })

    const fetchMock = vi.fn().mockResolvedValue({
      status: 403,
      ok: false,
      url: 'https://cdn.test/1080.m3u8',
      headers: new Headers(),
      body: { cancel: vi.fn().mockResolvedValue(undefined) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const files: VideoFile[] = [
      { quality: '720p', url: { hls: 'https://cdn.test/720.m3u8' } },
      { quality: '1080p', url: { hls: 'https://cdn.test/1080.m3u8' } }
    ]

    render(
      <I18nProvider>
        <SamsungPlayerScreen
          url="https://cdn.test/720.m3u8"
          files={files}
          initialQuality="720p"
          title="Mid-Playback Probe"
          mediaId={77}
          onBack={vi.fn()}
        />
      </I18nProvider>
    )

    // 720p starts playing cleanly (playing.current === true).
    await waitFor(() => expect(avApi.play).toHaveBeenCalledTimes(1))
    expect(state).toBe('PLAYING')

    // Switch quality to 1080p mid-playback -> hangs at 0% -> cdnProbe MUST run and refresh on 403!
    key(49)
    await waitFor(() => expect(document.querySelector('.player-panel')).not.toBeNull())
    const q1080Btn = Array.from(document.querySelectorAll('.player-panel-item'))
      .find(el => /1080p/i.test(el.textContent || '')) as HTMLButtonElement
    fireEvent.click(q1080Btn)

    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await waitFor(() => expect(getMediaLinks).toHaveBeenCalledWith(77, { refresh: true, signal: expect.any(AbortSignal) }))
    await waitFor(() => expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/fresh-1080.m3u8'))
  })
})
