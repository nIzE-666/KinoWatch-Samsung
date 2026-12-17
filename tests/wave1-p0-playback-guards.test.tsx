import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import { buildStreamCandidates, isHttpMp4Url, streamCandidates } from '../src/tizen/streamCandidates'
import { SamsungAVPlayer, type AVPlayApi, type AVPlayListener, type AVPlayState } from '../src/tizen/avplay'
import { isHevcMain10UnsafeModel } from '../src/platform/tizen'
import { filterSafeVideoFiles, isUnsafeHevcMain10File } from '../src/platform/media'
import {
  applyPreferredDeviceDefaults,
  buildPreferredDeviceSettings,
  clearDeviceDefaultsApplied,
  setHevcUserOverride
} from '../src/preferredDefaults'
import type { VideoFile } from '../src/api/kinopub'

vi.mock('../src/api/kinopub', async () => {
  const actual = await vi.importActual<typeof import('../src/api/kinopub')>('../src/api/kinopub')
  return {
    ...actual,
    getDeviceInfo: vi.fn(),
    updateDeviceSettings: vi.fn(),
    getMediaLinks: vi.fn()
  }
})

vi.mock('../src/api/introdb', async () => {
  const actual = await vi.importActual<typeof import('../src/api/introdb')>('../src/api/introdb')
  return {
    ...actual,
    fetchIntroDbSegments: vi.fn(() => Promise.resolve(null))
  }
})

import { getDeviceInfo, getMediaLinks, updateDeviceSettings } from '../src/api/kinopub'
import { SamsungPlaybackScreen } from '../src/screens/SamsungPlaybackScreen'
import { SamsungPlayerScreen } from '../src/screens/SamsungPlayerScreen'
import { SettingsScreen } from '../src/screens/SettingsScreen'

describe('Wave 1 P0 #05-#06 regressions: AVPlay MP4 ban, HTML MP4 handoff, TU7000 HEVC Main10 protection', () => {
  let state: AVPlayState
  let listener: AVPlayListener
  let avApi: AVPlayApi

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    clearDeviceDefaultsApplied()
    setHevcUserOverride(false)
    vi.useFakeTimers({ shouldAdvanceTime: true })

    state = 'NONE'
    avApi = {
      open: vi.fn(() => { state = 'IDLE' }),
      close: vi.fn(() => { state = 'NONE' }),
      getState: vi.fn(() => state),
      setDisplayRect: vi.fn(),
      setDisplayMethod: vi.fn(),
      setListener: vi.fn(l => { listener = l }),
      prepareAsync: vi.fn(success => { state = 'READY'; success() }),
      play: vi.fn(() => { state = 'PLAYING'; listener.oncurrentplaytime(12000) }),
      pause: vi.fn(() => { state = 'PAUSED' }),
      stop: vi.fn(() => { state = 'IDLE' }),
      seekTo: vi.fn((_ms, success) => success()),
      getDuration: vi.fn(() => 600000),
      getCurrentTime: vi.fn(() => 12000),
      getTotalTrackInfo: vi.fn(() => []),
      getStreamingProperty: vi.fn(() => 'FALSE'),
      setSelectTrack: vi.fn(),
      setSilentSubtitle: vi.fn()
    }
    vi.stubGlobal('tizen', {})
    vi.stubGlobal('webapis', {
      avplay: avApi,
      productinfo: { getModel: () => 'UE43TU7090UXRU', getFirmware: () => 'T-KTS2DEUC' }
    })
    vi.mocked(getDeviceInfo).mockResolvedValue({
      id: 42,
      settings: {
        support4k: 1,
        supportHevc: 0,
        supportHdr: 0,
        supportSsl: 1,
        mixedPlaylist: 0,
        serverLocation: [{ id: 1, label: 'Netherlands', selected: 1 }],
        streamingType: [{ id: 1, label: 'hls', selected: 1 }]
      }
    })
    vi.mocked(updateDeviceSettings).mockResolvedValue(undefined)
    vi.mocked(getMediaLinks).mockResolvedValue({ files: [], subtitles: [] })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('#05 Strict AVPlay HLS-only boundary & clean HTML MP4 handoff', () => {
    it('excludes HTTP MP4 from AVPlay stream candidates by default and rejects MP4 inside SamsungAVPlayer.openAndPlay', async () => {
      const files: VideoFile[] = [
        {
          quality: '1080p',
          url: {
            hls: 'https://cdn.test/1080.m3u8',
            hls4: 'https://cdn.test/1080-hls4.m3u8',
            http: 'https://cdn.test/1080.mp4'
          }
        }
      ]

      expect(isHttpMp4Url('https://cdn.test/1080.mp4?token=abc')).toBe(true)
      expect(isHttpMp4Url('https://cdn.test/1080.m3u8')).toBe(false)
      expect(streamCandidates('https://cdn.test/1080.mp4', files, '1080p', 0)).toEqual([
        'https://cdn.test/1080.m3u8',
        'https://cdn.test/1080-hls4.m3u8'
      ])
      expect(buildStreamCandidates('https://cdn.test/1080.mp4', files, '1080p', 0)).toEqual([
        'https://cdn.test/1080.m3u8',
        'https://cdn.test/1080-hls4.m3u8'
      ])

      const player = new SamsungAVPlayer(avApi, {
        onTime: vi.fn(),
        onDuration: vi.fn(),
        onBuffering: vi.fn(),
        onPlaying: vi.fn(),
        onEnded: vi.fn(),
        onError: vi.fn()
      })
      await expect(player.openAndPlay('https://cdn.test/1080.mp4')).rejects.toThrow(/UnsupportedMp4Url|MP4/i)
      expect(avApi.open).not.toHaveBeenCalled()
    })

    it('closes AVPlay, clears .avplay-active, and mounts HTML <video> preserving time, quality, and paused state when HLS exhausts', async () => {
      vi.mocked(avApi.prepareAsync).mockImplementation((_success, failure) => {
        failure('PLAYER_ERROR_NOT_SUPPORTED_FORMAT')
      })

      const files: VideoFile[] = [
        {
          quality: '720p',
          url: {
            hls: 'https://cdn.test/720.m3u8',
            http: 'https://cdn.test/720.mp4'
          }
        }
      ]

      render(
        <I18nProvider>
          <SamsungPlaybackScreen
            url="https://cdn.test/720.m3u8"
            files={files}
            initialQuality="720p"
            startTime={145}
            title="MP4 Fallback Film"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      // Wait for AVPlay to exhaust HLS and cleanly hand off to HTML <video> (PlayerScreen).
      await waitFor(() => {
        const video = document.querySelector('video.player-video') as HTMLVideoElement | null
        expect(video).not.toBeNull()
        expect(video?.getAttribute('src') || video?.src).toContain('https://cdn.test/720.mp4')
      })

      expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/720.m3u8')
      expect(avApi.open).not.toHaveBeenCalledWith('https://cdn.test/720.mp4')
      expect(avApi.close).toHaveBeenCalled()
      expect(document.body.classList.contains('avplay-active')).toBe(false)
      expect(document.documentElement.classList.contains('avplay-active')).toBe(false)
    })
  })

  describe('#06 TU7000 HEVC Main10 hardware guard beyond initial defaults', () => {
    it('identifies TU7000 hardware, classifies Main10 files, preserves 4K AVC, and migrates v1 -> v2 defaults safely', async () => {
      expect(isHevcMain10UnsafeModel('UE43TU7090UXRU')).toBe(true)
      expect(isHevcMain10UnsafeModel('UN55TU7000FXZA')).toBe(true)
      expect(isHevcMain10UnsafeModel('QN55S90CAFXZA')).toBe(false)

      const hevcMain10: VideoFile = {
        quality: '2160p',
        codec: 'hevc',
        profile: 'Main 10',
        bitDepth: 10,
        url: { hls: 'https://cdn.test/4k-hevc10.m3u8' }
      }
      const avc4k: VideoFile = {
        quality: '2160p',
        codec: 'h264',
        url: { hls: 'https://cdn.test/4k-avc.m3u8' }
      }
      const avc1080: VideoFile = {
        quality: '1080p',
        codec: 'avc1',
        url: { hls: 'https://cdn.test/1080-avc.m3u8' }
      }

      expect(isUnsafeHevcMain10File(hevcMain10)).toBe(true)
      expect(isUnsafeHevcMain10File(avc4k)).toBe(false)
      expect(filterSafeVideoFiles([hevcMain10, avc4k, avc1080], true)).toEqual([avc4k, avc1080])
      expect(filterSafeVideoFiles([hevcMain10, avc4k, avc1080], false)).toEqual([hevcMain10, avc4k, avc1080])

      // v1 -> v2 migration on TU7000 enforces supportHevc=0 and supportHdr=0 unless overridden.
      localStorage.setItem('kinowatch_tizen_avc_hls4_defaults_applied', '1')
      vi.mocked(getDeviceInfo).mockResolvedValueOnce({
        id: 42,
        settings: {
          support4k: 1,
          supportHevc: 1,
          supportHdr: 1,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [],
          streamingType: [{ id: 1, label: 'hls', selected: 1 }]
        }
      })

      await applyPreferredDeviceDefaults()
      expect(updateDeviceSettings).toHaveBeenCalledWith(42, expect.objectContaining({
        supportHevc: 0,
        supportHdr: 0
      }))

      // Non-TU7000 models are unaffected by TU7000 clamp if already v2.
      const preferred = buildPreferredDeviceSettings({
        support4k: 1,
        supportHevc: 1,
        supportHdr: 1,
        supportSsl: 1,
        mixedPlaylist: 0,
        serverLocation: [],
        streamingType: []
      })
      expect(preferred.supportHevc).toBe(0)
      expect(preferred.supportHdr).toBe(0)
    })

    it('filters out HEVC Main10 before AVPlay.open on TU7000 and picks highest safe AVC variant (without banning 4K AVC)', async () => {
      const files: VideoFile[] = [
        {
          quality: '2160p',
          codec: 'h265',
          bitDepth: 10,
          hevc: true,
          url: { hls: 'https://cdn.test/2160-hevc10.m3u8' }
        },
        {
          quality: '1080p',
          codec: 'h264',
          url: { hls: 'https://cdn.test/1080-avc.m3u8' }
        }
      ]

      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://cdn.test/2160-hevc10.m3u8"
            files={files}
            initialQuality="2160p"
            title="HEVC Guard Film"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.open).toHaveBeenCalledOnce())
      expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/1080-avc.m3u8')
      expect(avApi.open).not.toHaveBeenCalledWith('https://cdn.test/2160-hevc10.m3u8')

      // 4K H.264/AVC on TU7000 IS allowed!
      cleanup()
      vi.mocked(avApi.open).mockClear()

      const avc4kFiles: VideoFile[] = [
        { quality: '2160p', codec: 'avc1', url: { hls: 'https://cdn.test/2160-avc.m3u8' } }
      ]
      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://cdn.test/2160-avc.m3u8"
            files={avc4kFiles}
            initialQuality="2160p"
            title="4K AVC Film"
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.open).toHaveBeenCalledOnce())
      expect(avApi.open).toHaveBeenCalledWith('https://cdn.test/2160-avc.m3u8')
    })

    it('requires confirmation warning in SettingsScreen and Panel 5 before enabling HEVC on TU7000', async () => {
      // SettingsScreen confirmation modal on TU7000
      render(
        <I18nProvider>
          <SettingsScreen isActive onBack={vi.fn()} />
        </I18nProvider>
      )

      const hevcRow = await waitFor(() => {
        const el = screen.getByText(/HEVC/i).closest('button, .settings-item') as HTMLElement | null
        expect(el).not.toBeNull()
        return el!
      })
      fireEvent.click(hevcRow)

      // Must NOT immediately send supportHevc: 1 without confirmation!
      expect(updateDeviceSettings).not.toHaveBeenCalledWith(42, expect.objectContaining({ supportHevc: 1 }))
      await waitFor(() => {
        expect(document.querySelector('.settings-mirror-warning')).not.toBeNull()
      })

      cleanup()
      vi.mocked(updateDeviceSettings).mockClear()

      // Panel 5 in SamsungPlayerScreen requires two presses (warning first, confirm second) on TU7000.
      const files: VideoFile[] = [
        { quality: '1080p', codec: 'h264', url: { hls: 'https://cdn.test/1080.m3u8' } }
      ]
      render(
        <I18nProvider>
          <SamsungPlayerScreen
            url="https://cdn.test/1080.m3u8"
            files={files}
            initialQuality="1080p"
            title="Panel 5 HEVC Guard"
            mediaId={77}
            onBack={vi.fn()}
          />
        </I18nProvider>
      )

      await waitFor(() => expect(avApi.play).toHaveBeenCalledOnce())
      // Open Panel 5 (key '5' = 53)
      fireEvent.keyDown(document, { keyCode: 53 })
      await waitFor(() => expect(document.querySelector('.samsung-settings-panel')).not.toBeNull())

      const hevcPanelBtn = Array.from(document.querySelectorAll('.samsung-settings-panel button'))
        .find(btn => /HEVC/i.test(btn.textContent || '')) as HTMLButtonElement | undefined
      expect(hevcPanelBtn).toBeDefined()

      // First click warns without calling updateDeviceSettings!
      await act(async () => { fireEvent.click(hevcPanelBtn!) })
      expect(updateDeviceSettings).not.toHaveBeenCalled()
      expect(document.querySelector('.samsung-message')?.textContent).toMatch(/HEVC|TU7000|Main10/i)

      // Second click confirms and applies updateDeviceSettings.
      await act(async () => { fireEvent.click(hevcPanelBtn!) })
      await waitFor(() => {
        expect(updateDeviceSettings).toHaveBeenCalledWith(42, { supportHevc: 1 })
      })
    })
  })
})
