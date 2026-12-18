import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { SamsungPlayerScreen } from '../../src/screens/SamsungPlayerScreen'
import { I18nProvider } from '../../src/i18n'
import { getDeviceInfo, getMediaLinks, updateDeviceSettings } from '../../src/api/kinopub'
import { fetchIntroDbSegments } from '../../src/api/introdb'
import { getLocalSettings, getSavedDisplayModePreference, saveLocalSettings } from '../../src/storage'
import type { AVPlayApi, AVPlayListener, AVPlayState } from '../../src/tizen/avplay'

vi.mock('../../src/api/kinopub', () => ({
  getMediaLinks: vi.fn(),
  getDeviceInfo: vi.fn(),
  updateDeviceSettings: vi.fn()
}))

vi.mock('../../src/api/introdb', async () => {
  const actual = await vi.importActual<typeof import('../../src/api/introdb')>('../../src/api/introdb')
  return {
    ...actual,
    fetchIntroDbSegments: vi.fn(() => Promise.resolve(null))
  }
})

describe('Samsung player recovery and remote controls', () => {
  let state: AVPlayState
  let listener: AVPlayListener
  let api: AVPlayApi
  const files = [
    { quality: '1080p', url: { hls: 'https://example.test/1080.m3u8', http: 'https://example.test/1080.mp4' } },
    { quality: '720p', url: { http: 'https://example.test/720.mp4', hls: 'https://example.test/master-v1a1.m3u8', hls4: 'https://example.test/720-hls4.m3u8' } }
  ]
  const onBack = vi.fn()
  const onTimeUpdate = vi.fn()
  const key = (keyCode: number) => fireEvent.keyDown(document, { keyCode })
  const mount = () => render(<I18nProvider><SamsungPlayerScreen
    url={files[1].url.hls!} files={files} initialQuality="720p" title="Test video"
    mediaId={77} onBack={onBack} onTimeUpdate={onTimeUpdate}
  /></I18nProvider>)

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    state = 'NONE'
    api = {
      open: vi.fn(() => { state = 'IDLE' }), close: vi.fn(() => { state = 'NONE' }),
      getState: vi.fn(() => state), setDisplayRect: vi.fn(), setDisplayMethod: vi.fn(),
      setListener: vi.fn(value => { listener = value }),
      prepareAsync: vi.fn(success => { state = 'READY'; success() }),
      play: vi.fn(() => { state = 'PLAYING'; listener.oncurrentplaytime(1000) }), pause: vi.fn(() => { state = 'PAUSED' }),
      stop: vi.fn(() => { state = 'IDLE' }), seekTo: vi.fn((_time, success) => success()),
      getDuration: vi.fn(() => 120000), getCurrentTime: vi.fn(() => 0),
      getTotalTrackInfo: vi.fn(() => []), getStreamingProperty: vi.fn(() => 'FALSE'),
      setSelectTrack: vi.fn(), setSilentSubtitle: vi.fn()
    }
    vi.stubGlobal('webapis', { avplay: api })
    vi.mocked(getMediaLinks).mockResolvedValue({
      files: [{ quality: '720p', url: { hls: 'https://example.test/fresh.m3u8', http: 'https://example.test/fresh.mp4' } }], subtitles: []
    })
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
        streamingType: []
      }
    })
    vi.mocked(updateDeviceSettings).mockResolvedValue(undefined)
    vi.mocked(fetchIntroDbSegments).mockResolvedValue(null)
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

  it('prefers classic HLS first and falls back to HLS4 without ever passing MP4 to AVPlay.open', async () => {
    let attempt = 0
    vi.mocked(api.prepareAsync).mockImplementation((success, failure) => {
      if (++attempt === 1) failure('PLAYER_ERROR_CONNECTION_FAILED')
      else { state = 'READY'; success() }
    })
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    expect(vi.mocked(api.open).mock.calls.map(call => call[0])).toEqual([
      'https://example.test/master-v1a1.m3u8', 'https://example.test/720-hls4.m3u8'
    ])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refreshes the service link and resumes at the last position after a dropped connection', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => { listener.oncurrentplaytime(31250); listener.onerror('PLAYER_ERROR_CONNECTION_FAILED') })
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(api.open).toHaveBeenLastCalledWith('https://example.test/fresh.m3u8'))
    expect(getMediaLinks).toHaveBeenCalledWith(77, { refresh: true, signal: expect.any(AbortSignal) })
    expect(api.seekTo).toHaveBeenLastCalledWith(31250, expect.any(Function), expect.any(Function))
    expect(onTimeUpdate).toHaveBeenCalledWith(31.25)
    expect(state).toBe('PLAYING')
  })

  it('bounds automatic recovery to two attempts and leaves a manual retry', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    for (let attempt = 1; attempt <= 2; attempt++) {
      act(() => listener.onerror('PLAYER_ERROR_CONNECTION_FAILED'))
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      await waitFor(() => expect(api.play).toHaveBeenCalledTimes(attempt + 1))
    }
    act(() => listener.onerror('PLAYER_ERROR_CONNECTION_FAILED'))
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(getMediaLinks).toHaveBeenCalledTimes(2)
    expect(api.open).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('alert').textContent).toContain('PLAYER_ERROR_CONNECTION_FAILED')
  })

  it('cancels a scheduled reconnect when Back is pressed', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => listener.onerror('PLAYER_ERROR_CONNECTION_FAILED'))
    key(10009)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(onBack).toHaveBeenCalledOnce()
    expect(api.open).toHaveBeenCalledOnce()
    expect(getMediaLinks).not.toHaveBeenCalled()
  })

  it('applies highlighted quality only on OK and preserves time and pause', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(42000))
    key(10252) // Samsung Play/Pause
    key(49) // Quality
    key(38) // Highlight 1080p
    expect(api.open).toHaveBeenCalledOnce()
    key(13)
    await waitFor(() => expect(api.open).toHaveBeenLastCalledWith('https://example.test/1080.m3u8'))
    expect(api.seekTo).toHaveBeenLastCalledWith(42000, expect.any(Function), expect.any(Function))
    expect(state).toBe('PAUSED')
  })

  it('buffers rapid seek presses into a single debounced seekTo and previews immediately', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(20000))
    onTimeUpdate.mockClear()
    vi.mocked(api.seekTo).mockClear()

    key(39) // +10s -> 30s
    key(39) // +10s -> 40s
    key(417) // FAST_FORWARD +30s -> 70s

    // Preview updates immediately while AVPlay seekTo has not fired yet.
    expect(document.querySelector('.player-time')?.textContent).toContain('1:10')
    expect(api.seekTo).not.toHaveBeenCalled()
    expect(onTimeUpdate).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(api.seekTo).toHaveBeenCalledTimes(1)
    expect(api.seekTo).toHaveBeenCalledWith(70000, expect.any(Function), expect.any(Function))
    expect(onTimeUpdate).toHaveBeenCalledTimes(1)
    expect(onTimeUpdate).toHaveBeenCalledWith(70)
  })

  it('resets recovery attempts after stable playback and recovers from INVALID_URI', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    // Exhaust 2 consecutive attempts with an expired link error.
    for (let attempt = 1; attempt <= 2; attempt++) {
      act(() => listener.onerror('PLAYER_ERROR_INVALID_URI'))
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      await waitFor(() => expect(api.play).toHaveBeenCalledTimes(attempt + 1))
    }

    // Simulate 5 distinct seconds of stable playback to reset recovery budget.
    for (let sec = 2; sec <= 6; sec++) {
      act(() => listener.oncurrentplaytime(sec * 1000))
    }

    // A later drop should recover automatically again.
    act(() => listener.onerror('PLAYER_ERROR_CONNECTION_FAILED'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(api.play).toHaveBeenCalledTimes(4))
    expect(getMediaLinks).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('focuses the currently playing episode when opening the episodes panel', async () => {
    const onPlayEpisode = vi.fn()
    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series"
      mediaId={77} season={2} episode={2}
      seasonsSummary={[
        { number: 1, episodes: [{ number: 1, title: 'Pilot' }, { number: 2, title: 'Second' }] },
        { number: 2, episodes: [{ number: 1, title: 'Return' }, { number: 2, title: 'Current Ep' }] }
      ]}
      onPlayEpisode={onPlayEpisode}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    key(52) // Episodes panel
    const selected = document.querySelector('.player-panel-item.selected')
    expect(selected?.textContent).toContain('S2 E2 Current Ep')
  })

  it('does not write localStorage on every second tick of oncurrentplaytime', async () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Test video"
      itemId={99} mediaId={77} onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    setItemSpy.mockClear()

    for (let sec = 2; sec <= 8; sec++) {
      act(() => listener.oncurrentplaytime(sec * 1000))
    }

    expect(setItemSpy).not.toHaveBeenCalled()
    setItemSpy.mockRestore()
  })

  it('prefetches nextEpisodeMediaId once within 90 seconds of episode end', async () => {
    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series E1"
      mediaId={77} nextEpisodeMediaId={88} onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    vi.mocked(getMediaLinks).mockClear()

    // 20s / 120s -> 100s left, should not prefetch yet.
    act(() => listener.oncurrentplaytime(20000))
    expect(getMediaLinks).not.toHaveBeenCalled()

    // 35s / 120s -> 85s left, should prefetch once.
    act(() => listener.oncurrentplaytime(35000))
    expect(getMediaLinks).toHaveBeenCalledTimes(1)
    expect(getMediaLinks).toHaveBeenCalledWith(88)

    // Subsequent ticks must not repeat the prefetch.
    act(() => listener.oncurrentplaytime(45000))
    expect(getMediaLinks).toHaveBeenCalledTimes(1)
  })

  it('suspends on hidden and reinitializes on Play when restore fails', async () => {
    api.suspend = vi.fn()
    api.restore = vi.fn(() => { throw new Error('RestoreFailed') })
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(25000))

    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(api.suspend).toHaveBeenCalledOnce()
    expect(onTimeUpdate).toHaveBeenCalledWith(25)

    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(api.restore).toHaveBeenCalledOnce()

    // Pressing Enter/Play after failed restore reloads the stream safely.
    key(13)
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(2))
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  it('shows local clock, estimated end time, and seek delta badge during buffered seek', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(20000))

    expect(document.querySelector('.samsung-clock-now')?.textContent).toMatch(/^\d{2}:\d{2}$/)
    expect(document.querySelector('.samsung-clock-ends')?.textContent).toMatch(/Ends at \d{2}:\d{2}/)

    key(39) // +10s
    key(39) // +20s
    expect(document.querySelector('.samsung-seek-badge')?.textContent).toBe('+20 sec')

    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(document.querySelector('.samsung-seek-badge')).toBeNull()
  })

  it('saves selected subtitle preference and auto-applies it on next episode load', async () => {
    vi.mocked(api.getTotalTrackInfo).mockReturnValue([
      { type: 'TEXT', index: 4, extra_info: JSON.stringify({ track_lang: 'rus' }) }
    ])
    const { unmount } = render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series E1"
      itemId={321} mediaId={77} onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    // Open subtitles panel, move down from Off to Track 1 (rus), press Enter.
    key(51)
    key(40)
    key(13)
    expect(api.setSelectTrack).toHaveBeenCalledWith('TEXT', 4)

    unmount()
    vi.mocked(api.setSelectTrack).mockClear()

    // Re-mount next episode for same series -> saved subtitle auto-applied.
    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series E2"
      itemId={321} mediaId={78} onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.setSelectTrack).toHaveBeenCalledWith('TEXT', 4))
  })

  it('cancels active load on document.hidden and reloads on Play when visible again', async () => {
    let firstPrepare = true
    vi.mocked(api.prepareAsync).mockImplementation(success => {
      if (firstPrepare) {
        firstPrepare = false
        return // hang initial preparation
      }
      state = 'READY'
      success()
    })
    mount()
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(1))

    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(api.close).toHaveBeenCalled()

    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    key(13) // OK reloads since restoreFailed was flagged
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(2))
    expect(state).toBe('PLAYING')
  })

  it('attributes cleanup flush to the previous episode target and avoids duplicate flush on episode switch', async () => {
    const onPlayNextEpisode = vi.fn()
    const { rerender } = render(<I18nProvider><SamsungPlayerScreen
      url="https://example.test/e1.m3u8" files={files} initialQuality="720p" title="Series E1"
      itemId={500} mediaId={11} season={1} episode={1}
      onPlayNextEpisode={onPlayNextEpisode}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    act(() => listener.oncurrentplaytime(95000))
    onTimeUpdate.mockClear()

    // Trigger end of E1 -> flushes once for E1, then parent switches props to E2.
    act(() => listener.onstreamcompleted())
    expect(onTimeUpdate).toHaveBeenCalledTimes(1)
    expect(onTimeUpdate).toHaveBeenCalledWith(95, { itemId: 500, video: 1, season: 1 })
    expect(onPlayNextEpisode).toHaveBeenCalledOnce()

    rerender(<I18nProvider><SamsungPlayerScreen
      url="https://example.test/e2.m3u8" files={files} initialQuality="720p" title="Series E2"
      itemId={500} mediaId={12} season={1} episode={2}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledTimes(2))

    // Cleanup of E1 must NOT flush a duplicate or attribute E1 time to E2.
    expect(onTimeUpdate).toHaveBeenCalledTimes(1)
  })

  it('keeps VOD playing and shows method-tagged notice when resume seekTo rejects with TypeMismatchError', async () => {
    vi.mocked(api.getDuration).mockReturnValue(6659808)
    vi.mocked(api.seekTo).mockImplementationOnce((_ms, _ok, err) => {
      err({ name: 'TypeMismatchError' })
    })
    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Resume Movie"
      mediaId={77} startTime={4961} onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)

    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    await waitFor(() => {
      expect(document.querySelector('.samsung-message')?.textContent).toContain('AVPlay(seekTo): TypeMismatchError')
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(state).toBe('PLAYING')
    expect(api.close).not.toHaveBeenCalled()
  })

  it('adjusts external subtitle delay live without reloading file and cycles subtitle style presets', async () => {
    const srt = '1\n00:00:10,000 --> 00:00:12,000\nEarly Cue\n\n2\n00:00:12,500 --> 00:00:14,500\nShifted Cue'
    const encoded = new TextEncoder().encode(srt)
    const fetchSpy = vi.fn(async () => new Response(encoded, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' }
    }))
    vi.stubGlobal('fetch', fetchSpy)

    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Subtitled Movie"
      itemId={777} mediaId={77}
      subtitles={[{ lang: 'rus', shift: 0, embed: false, forced: false, file: 'ru.srt', url: 'https://example.test/ru.srt' }]}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    // Select external subtitle track: open panel (51), Down to Russian, Enter.
    key(51)
    key(40)
    key(13)
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(document.querySelector('.samsung-message')).toBeNull()
    })

    // At 12.2s, neither cue is active (cue 1 ends at 12.0s, cue 2 starts at 12.5s).
    act(() => listener.oncurrentplaytime(12200))
    expect(document.querySelector('.samsung-subtitle')).toBeNull()

    // Reopen subtitles panel -> active track focused (index 1); move down to Delay: -0.5 s (index 2).
    key(51)
    key(40)
    key(13) // userCueShift = -0.5 -> lookup at 12.2 - (-0.5) = 12.7s -> "Shifted Cue" immediately!
    expect(document.querySelector('.player-panel')).not.toBeNull() // panel stays open
    expect(document.querySelector('.samsung-subtitle')?.textContent).toBe('Shifted Cue')
    expect(fetchSpy).toHaveBeenCalledTimes(1) // never refetched subtitle file

    // Move down to Reset delay (index 4) and press Enter -> cue disappears again.
    key(40)
    key(40)
    key(13)
    expect(document.querySelector('.samsung-subtitle')).toBeNull()

    // Shift again so subtitle is visible while previewing style presets.
    key(38)
    key(38)
    key(13)
    expect(document.querySelector('.samsung-subtitle')?.className).toContain('samsung-subtitle-size-medium')
    expect(document.querySelector('.samsung-subtitle')?.className).toContain('samsung-subtitle-bg-translucent')
    expect(document.querySelector('.samsung-subtitle')?.className).toContain('samsung-subtitle-pos-bottom')

    // Move to Size (index 5), Background (index 6), Position (index 7) and cycle each.
    key(40); key(40); key(40); key(13) // Size -> large
    key(40); key(13) // Background -> solid
    key(40); key(13) // Position -> lower

    const subEl = document.querySelector('.samsung-subtitle')!
    expect(subEl.className).toContain('samsung-subtitle-size-large')
    expect(subEl.className).toContain('samsung-subtitle-bg-solid')
    expect(subEl.className).toContain('samsung-subtitle-pos-lower')
    expect(getLocalSettings()).toMatchObject({
      subtitleSize: 'large',
      subtitleBackground: 'solid',
      subtitlePosition: 'lower'
    })
  })

  it('lazily loads device settings in panel 5, applies display mode live without reload, and reloads at current position on CDN/HEVC change', async () => {
    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Settings Movie"
      itemId={888} mediaId={77} onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    // Zero startup latency: getDeviceInfo must NOT be called before opening panel 5.
    expect(getDeviceInfo).not.toHaveBeenCalled()

    act(() => listener.oncurrentplaytime(54000))
    const opensBefore = vi.mocked(api.open).mock.calls.length

    // Press '5' (keyCode 53) to open settings panel.
    key(53)
    await waitFor(() => expect(getDeviceInfo).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(document.querySelector('.samsung-settings-panel')?.textContent).toContain('Germany'))
    expect(document.querySelector('.samsung-settings-panel')?.textContent).toContain('Samsung TV')

    // Move down from Letterbox (0) to Full screen (1) and press Enter -> live apply, NO stream reload!
    key(40)
    key(13)
    expect(api.setDisplayMethod).toHaveBeenLastCalledWith('PLAYER_DISPLAY_MODE_FULL_SCREEN')
    expect(vi.mocked(api.open).mock.calls.length).toBe(opensBefore)
    expect(getSavedDisplayModePreference(888)).toBe('fullscreen')
    expect(getLocalSettings().displayMode).toBe('fullscreen')

    // Navigate down to HEVC toggle (index 5: letterbox=0, fullscreen=1, auto=2, engine=3, 4k=4, hevc=5) and press Enter.
    key(40) // 2: auto
    key(40) // 3: engine
    key(40) // 4: 4k
    key(40) // 5: hevc
    key(13)

    await waitFor(() => expect(updateDeviceSettings).toHaveBeenCalledWith(99, { supportHevc: 1 }))
    await waitFor(() => expect(getMediaLinks).toHaveBeenCalledWith(77, { refresh: true, signal: expect.any(AbortSignal) }))
    await waitFor(() => expect(api.open).toHaveBeenLastCalledWith('https://example.test/fresh.m3u8'))
    expect(api.seekTo).toHaveBeenLastCalledWith(54000, expect.any(Function), expect.any(Function))

    // Open panel 5 again and switch CDN server to Germany (index 8: 6=hdr, 7=Netherlands, 8=Germany).
    vi.mocked(updateDeviceSettings).mockClear()
    vi.mocked(getMediaLinks).mockClear()
    key(53)
    await waitFor(() => expect(document.querySelector('.samsung-settings-panel')?.textContent).toContain('Germany'))
    // Focus starts on index 1 (fullscreen) -> 7 steps down to index 8 (Germany)
    for (let i = 0; i < 7; i++) key(40)
    key(13)

    await waitFor(() => expect(updateDeviceSettings).toHaveBeenCalledWith(99, { serverLocation: 2 }))
    await waitFor(() => expect(getMediaLinks).toHaveBeenCalledWith(77, { refresh: true, signal: expect.any(AbortSignal) }))
  })

  it('cancels pending getDeviceInfo cleanly when settings panel is closed before it resolves', async () => {
    let resolveDeviceInfo: (info: Awaited<ReturnType<typeof getDeviceInfo>>) => void = () => {}
    vi.mocked(getDeviceInfo).mockImplementationOnce(() => new Promise(resolve => {
      resolveDeviceInfo = resolve
    }))

    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    key(53) // Open settings panel -> triggers lazy getDeviceInfo
    expect(getDeviceInfo).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.samsung-settings-panel')?.textContent).toContain('Loading server settings')

    key(10009) // Close settings panel via Tizen Back before promise resolves
    expect(document.querySelector('.samsung-settings-panel')).toBeNull()

    await act(async () => {
      resolveDeviceInfo({
        id: 99,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [{ id: 1, label: 'Netherlands', selected: 1 }],
          streamingType: []
        }
      })
      await Promise.resolve()
    })

    // Panel stays closed and no error notice appears.
    expect(document.querySelector('.samsung-settings-panel')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows IntroDB skip prompt on intro, skips on OK, and does not re-trigger when seeking back', async () => {
    vi.mocked(fetchIntroDbSegments).mockResolvedValueOnce({
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 2,
      intro: { startSec: 10, endSec: 50 },
      recap: null,
      outro: null,
      postCredits: null
    })

    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series S1E2"
      itemId={10} imdbId="tt0903747" season={1} episode={2} mediaId={77}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)

    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    await waitFor(() => expect(fetchIntroDbSegments).toHaveBeenCalledWith(expect.objectContaining({
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 2
    })))

    // Enter intro window at 15s -> prompt appears.
    act(() => listener.oncurrentplaytime(15000))
    await waitFor(() => {
      expect(document.querySelector('.samsung-skip-prompt')?.textContent).toBe('Skip intro (OK)')
    })

    // Press OK (13) -> seeks directly to 50s (50000ms) and hides prompt.
    vi.mocked(api.seekTo).mockClear()
    key(13)
    await waitFor(() => {
      expect(api.seekTo).toHaveBeenCalledWith(50000, expect.any(Function), expect.any(Function))
    })
    expect(document.querySelector('.samsung-skip-prompt')).toBeNull()

    // Seeking back into intro window must NOT re-open the prompt.
    act(() => listener.oncurrentplaytime(20000))
    expect(document.querySelector('.samsung-skip-prompt')).toBeNull()
  })

  it('dismisses IntroDB skip prompt on Back without leaving player, then exits on second Back', async () => {
    vi.mocked(fetchIntroDbSegments).mockResolvedValueOnce({
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 2,
      intro: { startSec: 10, endSec: 50 },
      recap: null,
      outro: null,
      postCredits: null
    })

    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series S1E2"
      itemId={10} imdbId="tt0903747" season={1} episode={2} mediaId={77}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)

    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    await waitFor(() => expect(fetchIntroDbSegments).toHaveBeenCalled())

    act(() => listener.oncurrentplaytime(18000))
    await waitFor(() => expect(document.querySelector('.samsung-skip-prompt')).not.toBeNull())

    // First Back dismisses skip prompt without exiting playback.
    key(10009)
    expect(document.querySelector('.samsung-skip-prompt')).toBeNull()
    expect(onBack).not.toHaveBeenCalled()

    // Second Back leaves the player normally.
    key(10009)
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('auto-skips intro exactly once when autoSkipIntro is enabled and never loops', async () => {
    saveLocalSettings({ enableIntroSkip: true, autoSkipIntro: true })
    vi.mocked(fetchIntroDbSegments).mockResolvedValueOnce({
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 2,
      intro: { startSec: 10, endSec: 45 },
      recap: null,
      outro: null,
      postCredits: null
    })

    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series S1E2"
      itemId={10} imdbId="tt0903747" season={1} episode={2} mediaId={77}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)

    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    await waitFor(() => expect(fetchIntroDbSegments).toHaveBeenCalled())
    vi.mocked(api.seekTo).mockClear()

    act(() => listener.oncurrentplaytime(12000))
    await waitFor(() => {
      expect(api.seekTo).toHaveBeenCalledTimes(1)
      expect(api.seekTo).toHaveBeenCalledWith(45000, expect.any(Function), expect.any(Function))
      expect(screen.getByText('Intro skipped')).toBeDefined()
    })

    // Re-entering intro range must not auto-skip again.
    act(() => listener.oncurrentplaytime(15000))
    expect(api.seekTo).toHaveBeenCalledTimes(1)
  })

  it('offers Next episode on outro when onPlayNextEpisode exists and flushes progress before switching', async () => {
    const onPlayNextEpisode = vi.fn()
    vi.mocked(fetchIntroDbSegments).mockResolvedValueOnce({
      imdbId: 'tt0903747',
      isMovie: false,
      season: 1,
      episode: 2,
      intro: null,
      recap: null,
      outro: { startSec: 95, endSec: 118 },
      postCredits: null
    })

    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Series S1E2"
      itemId={10} imdbId="tt0903747" season={1} episode={2} mediaId={77}
      onPlayNextEpisode={onPlayNextEpisode}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)

    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    await waitFor(() => expect(fetchIntroDbSegments).toHaveBeenCalled())
    onTimeUpdate.mockClear()

    act(() => listener.oncurrentplaytime(100000))
    await waitFor(() => {
      expect(document.querySelector('.samsung-skip-prompt')?.textContent).toBe('Next episode (OK)')
    })

    key(13)
    expect(onTimeUpdate).toHaveBeenCalledWith(100, { itemId: 10, video: 2, season: 1 })
    expect(onPlayNextEpisode).toHaveBeenCalledOnce()
  })

  it('shows advisory dead-CDN banner when stuck at 0% and switches server on OK with paused=false', async () => {
    let openCount = 0
    vi.mocked(api.prepareAsync).mockImplementation((success) => {
      openCount += 1
      if (openCount === 1) {
        // First open hangs at 0% on a dead CDN node.
        return
      }
      state = 'READY'
      success()
    })
    const fetchSpy = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchSpy)

    mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900)
    })
    // Ambiguous network/CORS probe failure must not immediately show the dead-CDN banner before 3.5s at 0%.
    expect(document.querySelector('.samsung-dead-cdn-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3600)
    })

    await waitFor(() => {
      const banner = document.querySelector('.samsung-dead-cdn-banner')
      expect(banner).not.toBeNull()
      expect(banner?.textContent).toContain('Netherlands')
      expect(banner?.textContent).toContain('Germany')
    })

    // Pressing OK switches to Germany, refreshes links, and resumes playing (paused=false).
    key(13)
    await waitFor(() => {
      expect(updateDeviceSettings).toHaveBeenCalledWith(99, { serverLocation: 2 })
      expect(getMediaLinks).toHaveBeenCalledWith(77, { refresh: true, signal: expect.any(AbortSignal) })
      expect(api.play).toHaveBeenCalledOnce()
    })
    expect(state).toBe('PLAYING')
    expect(document.querySelector('.samsung-dead-cdn-banner')).toBeNull()
  })

  it('toggles VOD engine in Panel 5 and persists playerType setting', async () => {
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())
    expect(document.querySelector('.vod-engine-badge')?.textContent).toBe('AVPlay')

    // Open Panel 5 (key '5' / 53) and navigate to Engine row (index 3: 0=letterbox, 1=fullscreen, 2=auto, 3=engine).
    key(53)
    await waitFor(() => expect(document.querySelector('.samsung-settings-panel')).not.toBeNull())
    key(40)
    key(40)
    key(40)
    key(13) // Switch AVPlay -> MSE (jsdom has no MediaSource so it persists preference and cleanly falls back to AVPlay)

    await waitFor(() => {
      expect(getLocalSettings().playerType).toBe('builtin')
    })
    // Still safely playing after fallback without crashing.
    await waitFor(() => expect(state).toBe('PLAYING'))
  })

  it('isolates concurrent subtitle track fetches and clears loading notice immediately when switching to Off', async () => {
    const signals: AbortSignal[] = []
    let resolveSecond!: (res: Response) => void
    const fetchSpy = vi.fn((url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      if (url.includes('sub1.srt')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      }
      return new Promise<Response>(resolve => {
        resolveSecond = resolve
      })
    })
    vi.stubGlobal('fetch', fetchSpy)

    render(<I18nProvider><SamsungPlayerScreen
      url={files[1].url.hls!} files={files} initialQuality="720p" title="Sub Test"
      mediaId={77}
      subtitles={[
        { lang: 'ru', title: 'Russian', url: 'https://example.test/sub1.srt' },
        { lang: 'en', title: 'English', url: 'https://example.test/sub2.srt' }
      ]}
      onBack={onBack} onTimeUpdate={onTimeUpdate}
    /></I18nProvider>)

    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    // Open subtitle menu (key '3' / 51): index 0 = Off, 1 = Russian, 2 = English
    key(51)
    key(40) // Russian
    key(13) // Start hanging fetch for sub1.srt
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('https://example.test/sub1.srt', expect.anything()))

    // Switch to English while Russian is still in-flight -> must abort Russian without nulling English's controller.
    // Opening the subtitles menu resets menu focus to index 0 (Off), so 2 Down presses select English.
    key(51)
    key(40) // Russian
    key(40) // English
    key(13)
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('https://example.test/sub2.srt', expect.anything()))
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)

    // Switch to Off while English is still in-flight -> menu opens at index 0 (Off), Enter selects Off immediately.
    key(51)
    key(13)
    expect(signals[1]?.aborted).toBe(true)
    expect(document.querySelector('.samsung-message')).toBeNull()

    // Late resolution of aborted second request does not resurrect subtitles.
    resolveSecond({
      ok: true,
      headers: { get: () => null },
      arrayBuffer: async () => new TextEncoder().encode('1\n00:00:00,000 --> 00:00:10,000\nLate Cue\n').buffer
    } as unknown as Response)
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('.samsung-subtitle-overlay')).toBeNull()
  })

  it('does not flush progress via onTimeUpdate when playback position is still 0s', async () => {
    vi.mocked(api.play).mockImplementationOnce(() => { state = 'PLAYING' })
    mount()
    await waitFor(() => expect(api.play).toHaveBeenCalledOnce())

    key(10009) // Back immediately at 0s
    expect(onBack).toHaveBeenCalledOnce()
    expect(onTimeUpdate).not.toHaveBeenCalled()
  })
})
