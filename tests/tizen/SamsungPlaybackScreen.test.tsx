import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/preact'
import { SamsungPlaybackScreen } from '../../src/screens/SamsungPlaybackScreen'
import { I18nProvider } from '../../src/i18n'
import { getMediaLinks } from '../../src/api/kinopub'
import { saveLocalSettings } from '../../src/storage'

vi.mock('../../src/api/kinopub', () => ({ getMediaLinks: vi.fn() }))
vi.mock('../../src/screens/SamsungPlayerScreen', () => ({
  SamsungPlayerScreen: ({ url }: { url: string }) => <object data-native-stream={url} />
}))
vi.mock('../../src/screens/SamsungLivePlayerScreen', () => ({
  SamsungLivePlayerScreen: ({ url, title }: { url: string; title: string }) => (
    <div data-live-player={url}>{title}</div>
  )
}))

describe('Samsung MP4 compatibility player', () => {
  const mp4OnlyFiles = [{ quality: '720p', url: { http: 'https://example.test/720.mp4' } }]
  const hlsAndMp4Files = [{ quality: '720p', url: { http: 'https://example.test/720.mp4', hls: 'https://example.test/720.m3u8' } }]
  const onBack = vi.fn()
  const open = vi.fn()
  const mount = () => render(<I18nProvider><SamsungPlaybackScreen url={mp4OnlyFiles[0].url.http}
    files={mp4OnlyFiles} initialQuality="720p" startTime={78} mediaId={77} title="Test"
    onBack={onBack} /></I18nProvider>)
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.stubGlobal('webapis', { avplay: { open } })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.mocked(getMediaLinks).mockResolvedValue({ files: [{ quality: '720p', url: { http: 'https://example.test/fresh.mp4' } }], subtitles: [] })
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('uses the media element for MP4-only streams without entering AVPlay and restores position on metadata', () => {
    mount()
    const video = document.querySelector('video')!
    expect(video.src).toBe('https://example.test/720.mp4')
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(78)
    expect(open).not.toHaveBeenCalled()
  })
  it('prioritizes classic HLS by default, honors explicit HLS4, and falls back to HLS2 before MP4', () => {
    const { unmount } = render(<I18nProvider><SamsungPlaybackScreen url={hlsAndMp4Files[0].url.hls}
      files={[{ quality: '720p', url: { ...hlsAndMp4Files[0].url, hls4: 'https://example.test/avc4.m3u8' } }]}
      initialQuality="720p" title="Test" onBack={onBack} /></I18nProvider>)
    expect(document.querySelector('video')).toBeNull()
    expect(document.querySelector('[data-native-stream]')?.getAttribute('data-native-stream')).toBe('https://example.test/720.m3u8')
    unmount()

    const explicitHls4 = render(<I18nProvider><SamsungPlaybackScreen url={hlsAndMp4Files[0].url.hls}
      files={[{ quality: '720p', url: { ...hlsAndMp4Files[0].url, hls4: 'https://example.test/avc4.m3u8' } }]}
      streamingType="hls4" initialQuality="720p" title="Test" onBack={onBack} /></I18nProvider>)
    expect(document.querySelector('video')).toBeNull()
    expect(document.querySelector('[data-native-stream]')?.getAttribute('data-native-stream')).toBe('https://example.test/avc4.m3u8')
    explicitHls4.unmount()

    const view2 = render(<I18nProvider><SamsungPlaybackScreen url={hlsAndMp4Files[0].url.hls}
      files={[{ quality: '720p', url: { http: 'https://example.test/720.mp4', hls2: 'https://example.test/avc2.m3u8' } }]}
      initialQuality="720p" title="Test" onBack={onBack} /></I18nProvider>)
    expect(document.querySelector('video')).toBeNull()
    expect(document.querySelector('[data-native-stream]')?.getAttribute('data-native-stream')).toBe('https://example.test/avc2.m3u8')
    view2.unmount()

    render(<I18nProvider><SamsungPlaybackScreen url={hlsAndMp4Files[0].url.hls}
      files={[{ quality: '720p', url: { ...hlsAndMp4Files[0].url, hls2: 'https://example.test/avc2.m3u8' } }]}
      initialQuality="720p" title="Test" onBack={onBack} /></I18nProvider>)
    expect(document.querySelector('video')).toBeNull()
    expect(document.querySelector('[data-native-stream]')?.getAttribute('data-native-stream')).toBe('https://example.test/720.m3u8')
  })
  it('refreshes a dropped MP4 and preserves playback time', async () => {
    mount()
    const video = document.querySelector('video')!
    video.currentTime = 92
    Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
    fireEvent.error(video)
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(document.querySelector('video')!.src).toBe('https://example.test/fresh.mp4'))
    const replacement = document.querySelector('video')!
    fireEvent.loadedMetadata(replacement)
    expect(replacement.currentTime).toBe(92)
    expect(open).not.toHaveBeenCalled()
  })
  it('cancels recovery when the player is unmounted', async () => {
    const view = mount()
    const video = document.querySelector('video')!
    Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
    fireEvent.error(video)
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(getMediaLinks).not.toHaveBeenCalled()
  })
  it('uses Samsung Back without exposing URLs in error UI', () => {
    mount()
    const video = document.querySelector('video')!
    Object.defineProperty(video, 'error', { value: { code: 3, message: 'https://example.test/private?token=secret' }, configurable: true })
    fireEvent.error(video)
    expect(document.querySelector('.player-error')!.textContent).toContain('MEDIA_ERR_DECODE')
    expect(document.querySelector('.player-error')!.textContent).not.toContain('secret')
    fireEvent.keyDown(document, { keyCode: 10009 })
    expect(onBack).toHaveBeenCalledOnce()
  })
  it('keeps MP4 quality navigation pending until OK', () => {
    render(<I18nProvider><SamsungPlaybackScreen url={mp4OnlyFiles[0].url.http}
      files={[{ quality: '1080p', url: { http: 'https://example.test/1080.mp4' } }, ...mp4OnlyFiles]}
      initialQuality="720p" title="Test" onBack={onBack} /></I18nProvider>)
    const video = document.querySelector('video')!
    Object.defineProperty(video, 'duration', { value: 300 })
    fireEvent.keyDown(document, { keyCode: 49 })
    fireEvent.keyDown(document, { keyCode: 38 })
    expect(video.src).toBe('https://example.test/720.mp4')
    fireEvent.keyDown(document, { keyCode: 13 })
    expect(video.src).toBe('https://example.test/1080.mp4')
    expect(open).not.toHaveBeenCalled()
  })

  it('routes isLive streams directly to SamsungLivePlayerScreen', () => {
    render(<I18nProvider><SamsungPlaybackScreen
      url="https://edge.test/live.m3u8"
      title="Match TV"
      isLive
      liveChannelId={1}
      onBack={onBack}
    /></I18nProvider>)
    const liveEl = document.querySelector('[data-live-player]')
    expect(liveEl).not.toBeNull()
    expect(liveEl?.getAttribute('data-live-player')).toBe('https://edge.test/live.m3u8')
    expect(liveEl?.textContent).toBe('Match TV')
  })

  it('appends ac3default=1 to native HLS URL only when preferAc3 is enabled', () => {
    const { unmount } = render(<I18nProvider><SamsungPlaybackScreen
      url={hlsAndMp4Files[0].url.hls}
      files={hlsAndMp4Files}
      initialQuality="720p"
      title="Test"
      onBack={onBack}
    /></I18nProvider>)
    expect(document.querySelector('[data-native-stream]')?.getAttribute('data-native-stream')).toBe('https://example.test/720.m3u8')
    unmount()

    saveLocalSettings({ preferAc3: true })
    render(<I18nProvider><SamsungPlaybackScreen
      url={hlsAndMp4Files[0].url.hls}
      files={hlsAndMp4Files}
      initialQuality="720p"
      title="Test"
      onBack={onBack}
    /></I18nProvider>)
    expect(document.querySelector('[data-native-stream]')?.getAttribute('data-native-stream')).toBe('https://example.test/720.m3u8?ac3default=1')
  })
})
