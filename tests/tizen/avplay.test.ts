import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DISPLAY_MODE_METHODS,
  displayModeToAvplayMethod,
  SamsungAVPlayer,
  type AVPlayApi,
  type AVPlayListener,
  type AVPlayState
} from '../../src/tizen/avplay'

describe('Samsung AVPlay', () => {
  let api: AVPlayApi
  let listener: AVPlayListener
  let prepare: () => void
  let state: AVPlayState
  const events = { onTime: vi.fn(), onBuffering: vi.fn(), onPlaying: vi.fn(), onEnded: vi.fn(), onError: vi.fn() }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    state = 'NONE'
    api = {
      open: vi.fn(() => { state = 'IDLE' }),
      close: vi.fn(() => { state = 'NONE' }),
      getState: vi.fn(() => state),
      setDisplayRect: vi.fn(), setDisplayMethod: vi.fn(),
      setListener: vi.fn(value => { listener = value }),
      prepareAsync: vi.fn(success => { prepare = () => { state = 'READY'; success() } }),
      play: vi.fn(() => { state = 'PLAYING' }),
      pause: vi.fn(() => { state = 'PAUSED' }),
      stop: vi.fn(() => { state = 'IDLE' }),
      seekTo: vi.fn((_time, success) => success()),
      getDuration: vi.fn(() => 120000),
      getCurrentTime: vi.fn(() => 30000),
      getTotalTrackInfo: vi.fn(() => [{ type: 'AUDIO', index: 3, extra_info: '{}' }]),
      setSelectTrack: vi.fn(), setSilentSubtitle: vi.fn(),
      getStreamingProperty: vi.fn(() => 'FALSE')
    }
  })
  afterEach(() => vi.useRealTimers())

  it('starts playback then restores milliseconds after the first clock callback', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/movie.m3u8', 32)
    expect(api.play).not.toHaveBeenCalled()
    prepare()
    expect(api.seekTo).not.toHaveBeenCalled()
    listener.oncurrentplaytime(1000)
    expect(await result).toMatchObject({ duration: 120, live: false })
    expect(api.seekTo).toHaveBeenCalledWith(32000, expect.any(Function), expect.any(Function))
    expect(api.play).toHaveBeenCalledTimes(1)
    expect(api.setDisplayRect).toHaveBeenCalledWith(0, 0, 1920, 1080)
  })
  it('waits for resume seek completion before pause or another play call', async () => {
    let sought: () => void = () => {}
    vi.mocked(api.seekTo).mockImplementation((_time, success) => { sought = success })
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8', 10)
    prepare()
    listener.oncurrentplaytime(1000)
    player.play()
    player.pause()
    expect(api.play).toHaveBeenCalledTimes(1)
    expect(api.pause).not.toHaveBeenCalled()
    sought()
    await result
    expect(api.play).toHaveBeenCalledTimes(1)
  })
  it('keeps a paused stream paused when reloading quality', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8', 20, true)
    prepare()
    listener.oncurrentplaytime(1000)
    await result
    expect(api.pause).toHaveBeenCalledOnce()
    expect(events.onPlaying).toHaveBeenLastCalledWith(false)
  })
  it('ignores a cancelled prepare callback', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8').catch(error => error.message)
    const old = prepare
    player.close()
    old()
    expect(await result).toBe('Playback cancelled')
    expect(api.play).not.toHaveBeenCalled()
    expect(api.close).toHaveBeenCalledOnce()
  })
  it('cancels the previous load and keeps its listener from changing new playback', async () => {
    const player = new SamsungAVPlayer(api, events)
    const first = player.load('https://example.test/a.m3u8').catch(error => error.message)
    const oldListener = listener
    const second = player.load('https://example.test/b.m3u8')
    oldListener.oncurrentplaytime(99000)
    oldListener.onerror('UnknownError')
    prepare()
    await second
    expect(await first).toBe('Playback cancelled')
    expect(events.onTime).not.toHaveBeenCalled()
    expect(events.onError).not.toHaveBeenCalled()
  })
  it('reports firmware errors without leaking signed URLs and avoids double-delivering load errors', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8?token=private').catch(error => error.message)
    listener.onerror('Cannot play https://example.test/a.m3u8?token=private')
    expect(await result).toBe('AVPlay: UnknownError')
    expect(events.onError).not.toHaveBeenCalled()
    expect(api.close).toHaveBeenCalledOnce()

    // Post-preparation runtime errors ARE forwarded via events.onError.
    const runtimeLoad = player.load('https://example.test/b.m3u8')
    prepare()
    await runtimeLoad
    listener.onerror('Cannot play https://example.test/b.m3u8?token=secret')
    expect(events.onError).toHaveBeenCalledWith('AVPlay: UnknownError')
  })
  it('closes a hung preparation after 30 seconds', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8').catch(error => error.message)
    await vi.advanceTimersByTimeAsync(30000)
    expect(await result).toBe('AVPlay: PrepareTimeout')
    expect(api.close).toHaveBeenCalledOnce()
  })
  it('allows late buffering progress to extend preparation', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8', 0, false, 45000)
    await vi.advanceTimersByTimeAsync(22000)
    listener.onbufferingprogress(99)
    await vi.advanceTimersByTimeAsync(40000)
    prepare()
    expect(await result).toMatchObject({ duration: 120 })
    expect(events.onError).not.toHaveBeenCalled()
  })
  it('caps preparation even if buffering keeps reporting progress', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8', 0, false, 45000).catch(error => error.message)
    for (let index = 0; index < 5; index++) {
      await vi.advanceTimersByTimeAsync(22000)
      listener.onbufferingprogress(99)
    }
    await vi.advanceTimersByTimeAsync(10000)
    expect(await result).toBe('AVPlay: PrepareTimeout')
    expect(api.close).toHaveBeenCalledOnce()
  })
  it('converts playback callbacks into seconds', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result
    listener.oncurrentplaytime(12345)
    expect(events.onTime).toHaveBeenCalledWith(12.345)
  })
  it('clamps seeks and ignores concurrent seek requests', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result
    let sought: () => void = () => {}
    vi.mocked(api.seekTo).mockImplementation((_time, success) => { sought = success })
    const seeking = player.seek(999)
    await player.seek(30)
    expect(api.seekTo).toHaveBeenCalledTimes(1)
    expect(api.seekTo).toHaveBeenCalledWith(119000, expect.any(Function), expect.any(Function))
    sought(); await seeking
  })
  it('does not restore or seek live streams as VOD', async () => {
    vi.mocked(api.getStreamingProperty).mockReturnValue('TRUE')
    vi.mocked(api.getDuration).mockReturnValue(0)
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/live.m3u8', 400)
    prepare(); expect(await result).toMatchObject({ live: true })
    expect(api.seekTo).not.toHaveBeenCalled()
    await expect(player.seek(20)).rejects.toThrow('прямого эфира')
  })
  it('switches audio in PLAYING and restores a prior pause', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8', 0, true)
    prepare(); await result
    vi.mocked(api.setSelectTrack).mockImplementation(() => { expect(state).toBe('PLAYING') })
    player.selectAudio(3)
    expect(api.setSelectTrack).toHaveBeenCalledWith('AUDIO', 3)
    expect(state).toBe('PAUSED')
  })
  it('uses actual AVPlay text track indices and can disable subtitles', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result
    player.selectSubtitle(5)
    expect(api.setSelectTrack).toHaveBeenCalledWith('TEXT', 5)
    expect(api.setSilentSubtitle).toHaveBeenLastCalledWith(false)
    player.selectSubtitle(null)
    expect(api.setSilentSubtitle).toHaveBeenLastCalledWith(true)
  })
  it('rejects malformed or empty URLs cleanly via promise instead of throwing synchronously', async () => {
    const player = new SamsungAVPlayer(api, events)
    let badPromise: Promise<unknown> | undefined
    expect(() => { badPromise = player.load('not a valid url') }).not.toThrow()
    await expect(badPromise).rejects.toThrow('AVPlay: Error')
    expect(events.onError).not.toHaveBeenCalled()
    expect(api.open).not.toHaveBeenCalled()

    let emptyPromise: Promise<unknown> | undefined
    expect(() => { emptyPromise = player.load('') }).not.toThrow()
    await expect(emptyPromise).rejects.toThrow('AVPlay: Error')
  })

  it('uses native suspend and restore when available and stays paused on return', async () => {
    api.suspend = vi.fn()
    api.restore = vi.fn(() => { state = 'PLAYING' })
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result

    player.suspend()
    expect(api.suspend).toHaveBeenCalledOnce()
    expect(events.onPlaying).toHaveBeenLastCalledWith(false)

    expect(player.restore()).toBe(true)
    expect(api.restore).toHaveBeenCalledOnce()
    expect(api.pause).toHaveBeenCalledOnce()
    expect(events.onPlaying).toHaveBeenLastCalledWith(false)
  })

  it('falls back to pause when suspend is missing and returns false if restore throws', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result

    player.suspend()
    expect(api.pause).toHaveBeenCalledOnce()
    expect(player.restore()).toBe(true)

    api.suspend = vi.fn()
    api.restore = vi.fn(() => { throw new Error('DecoderLost') })
    state = 'PLAYING'
    player.suspend()
    expect(player.restore()).toBe(false)
  })

  it('returns false from restore when post-restore AVPlay state is IDLE or NONE', async () => {
    api.suspend = vi.fn()
    api.restore = vi.fn(() => { state = 'IDLE' })
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result

    player.suspend()
    expect(player.restore()).toBe(false)
  })

  it('times out hung seekTo calls and clears seeking state', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/a.m3u8')
    prepare(); await result

    vi.mocked(api.seekTo).mockImplementationOnce(() => {})
    const hungSeek = player.seek(45)
    const caught = hungSeek.catch(err => err.message)
    await vi.advanceTimersByTimeAsync(15000)
    expect(await caught).toBe('AVPlay(seekTo): SeekTimeout')

    // Subsequent seek must be allowed because seeking flag was cleared.
    vi.mocked(api.seekTo).mockImplementationOnce((_ms, success) => success())
    await expect(player.seek(60)).resolves.toBe(true)
  })

  it('applies live load options in IDLE without IS_LIVE property, detects live via GET_LIVE_DURATION, and forwards HTTP errors', async () => {
    const onHttpError = vi.fn()
    api.setBufferingParam = vi.fn()
    api.setTimeoutForBuffering = vi.fn()
    api.setStreamingProperty = vi.fn()
    vi.mocked(api.getDuration).mockReturnValue(18000) // sliding live window
    vi.mocked(api.getStreamingProperty).mockImplementation((prop) => {
      if (prop === 'IS_LIVE') return '1'
      if (prop === 'GET_LIVE_DURATION') return '1000|19000'
      return ''
    })
    vi.mocked(api.getTotalTrackInfo).mockImplementation(() => { throw new Error('NoTracks') })
    vi.mocked(api.setSilentSubtitle).mockImplementation(() => { throw new Error('NoSubs') })

    const player = new SamsungAVPlayer(api, { ...events, onHttpError })
    const result = player.load('https://example.test/live.m3u8', 0, false, 20000, {
      isLive: true,
      hardTimeoutMs: 35000,
      bufferForPlaySec: 3,
      bufferForResumeSec: 4,
      bufferingTimeoutSec: 10,
      adaptiveInfo: 'STARTBITRATE=AVERAGE'
    })
    listener.onevent?.('PLAYER_MSG_HTTP_ERROR_CODE', 'HTTP 403 Forbidden')
    expect(onHttpError).toHaveBeenCalledWith(403)

    prepare()
    const media = await result
    expect(media).toEqual({ duration: 18, tracks: [], live: true })
    expect(api.setBufferingParam).toHaveBeenCalledWith('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', 3)
    expect(api.setBufferingParam).toHaveBeenCalledWith('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', 4)
    expect(api.setTimeoutForBuffering).toHaveBeenCalledWith(10)
    expect(api.setStreamingProperty).toHaveBeenCalledWith('ADAPTIVE_INFO', 'STARTBITRATE=AVERAGE')
    expect(api.setStreamingProperty).not.toHaveBeenCalledWith('IS_LIVE', expect.anything())

    // Must reject seek when this.isLive is true even if getDuration() returns > 0.
    await expect(player.seek(5)).rejects.toThrow('прямого эфира')
  })

  it('extends preparation timeout on PLAYER_MSG_BITRATE_CHANGE and onbufferingstart within hard cap', async () => {
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/vod.m3u8', 0, false, 15000)
    await vi.advanceTimersByTimeAsync(10000)
    listener.onevent?.('PLAYER_MSG_BITRATE_CHANGE', 'BITRATE:5014476')
    await vi.advanceTimersByTimeAsync(10000)
    listener.onbufferingstart()
    await vi.advanceTimersByTimeAsync(10000)
    prepare()
    expect(await result).toMatchObject({ duration: 120, live: false })
    expect(api.close).not.toHaveBeenCalled()
    expect(events.onError).not.toHaveBeenCalled()
  })

  it('does not misclassify finite VOD as live when GET_LIVE_DURATION would return 0|0 or 0|duration', async () => {
    vi.mocked(api.getDuration).mockReturnValue(6659808)
    vi.mocked(api.getStreamingProperty).mockImplementation(prop => {
      if (prop === 'IS_LIVE') return 'FALSE'
      if (prop === 'GET_LIVE_DURATION') return '0|6659808'
      return ''
    })
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/vod.m3u8', 4961)
    prepare()
    listener.oncurrentplaytime(173)
    const media = await result
    expect(media).toMatchObject({ duration: 6659.808, live: false })
    expect(api.getStreamingProperty).not.toHaveBeenCalledWith('GET_LIVE_DURATION')
    expect(api.seekTo).toHaveBeenCalledWith(4961000, expect.any(Function), expect.any(Function))
  })

  it('keeps working PLAYING stream alive with warning when resume seekTo rejects with TypeMismatchError', async () => {
    const onWarning = vi.fn()
    vi.mocked(api.getDuration).mockReturnValue(6659808)
    vi.mocked(api.seekTo).mockImplementation((_ms, _ok, err) => {
      err({ name: 'TypeMismatchError', message: 'Type mismatch' })
    })
    const player = new SamsungAVPlayer(api, { ...events, onWarning })
    const result = player.load('https://example.test/vod.m3u8', 4961)
    prepare()
    listener.oncurrentplaytime(173)
    const media = await result
    expect(media).toMatchObject({ duration: 6659.808, live: false, warning: 'AVPlay(seekTo): TypeMismatchError' })
    expect(onWarning).toHaveBeenCalledWith('AVPlay(seekTo): TypeMismatchError')
    expect(api.close).not.toHaveBeenCalled()
    expect(events.onError).not.toHaveBeenCalled()
    expect(state).toBe('PLAYING')
  })

  it('fails load with method-tagged error when resume seekTo drops AVPlay out of PLAYING', async () => {
    vi.mocked(api.seekTo).mockImplementation((_ms, _ok, err) => {
      state = 'NONE'
      err({ name: 'TypeMismatchError', message: 'Type mismatch' })
    })
    const player = new SamsungAVPlayer(api, events)
    const result = player.load('https://example.test/vod.m3u8', 32).catch(err => err.message)
    prepare()
    listener.oncurrentplaytime(173)
    expect(await result).toBe('AVPlay(seekTo): TypeMismatchError')
    expect(events.onError).not.toHaveBeenCalled()
    expect(api.close).toHaveBeenCalledOnce()
  })

  it('tags AVPlay method names in errors and coerces WebIDL integer track indices', async () => {
    vi.mocked(api.prepareAsync).mockImplementationOnce((_ok, fail) => fail({ name: 'TypeMismatchError' }))
    const player = new SamsungAVPlayer(api, events)
    await expect(player.load('https://example.test/a.m3u8')).rejects.toThrow('AVPlay(prepareAsync): TypeMismatchError')

    // String track index from firmware is coerced to integer before calling setSelectTrack.
    vi.mocked(api.getTotalTrackInfo).mockReturnValue([
      { type: 'AUDIO', index: '2' as unknown as number, extra_info: '{}' }
    ])
    const okLoad = player.load('https://example.test/b.m3u8')
    prepare()
    const media = await okLoad
    expect(media.tracks).toEqual([{ type: 'AUDIO', index: 2, extra_info: '{}' }])
    player.selectAudio('2' as unknown as number)
    expect(api.setSelectTrack).toHaveBeenCalledWith('AUDIO', 2)

    expect(() => player.selectAudio(Number.NaN)).toThrow('AVPlay(setSelectTrack): InvalidTrackIndex')

    vi.mocked(api.setSelectTrack).mockImplementationOnce(() => {
      const err = new Error('Type mismatch')
      err.name = 'TypeMismatchError'
      throw err
    })
    expect(() => player.selectSubtitle(1)).toThrow('AVPlay(setSelectTrack): TypeMismatchError')
  })

  it('maps display modes to Samsung AVPlay constants, applies on load and live, and catches live errors safely', async () => {
    expect(displayModeToAvplayMethod('letterbox')).toBe(DISPLAY_MODE_METHODS.letterbox)
    expect(displayModeToAvplayMethod('fullscreen')).toBe('PLAYER_DISPLAY_MODE_FULL_SCREEN')
    expect(displayModeToAvplayMethod('auto')).toBe('PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO')

    const player = new SamsungAVPlayer(api, events)
    // Setting mode before load stores it without touching AVPlay in NONE state.
    expect(player.setDisplayMode('fullscreen')).toBe(true)
    expect(player.getDisplayMode()).toBe('fullscreen')
    expect(api.setDisplayMethod).not.toHaveBeenCalled()

    const firstLoad = player.load('https://example.test/movie.m3u8')
    prepare()
    await firstLoad
    expect(api.setDisplayMethod).toHaveBeenCalledWith('PLAYER_DISPLAY_MODE_FULL_SCREEN')

    // Live switch while PLAYING applies immediately.
    expect(player.setDisplayMode('auto')).toBe(true)
    expect(api.setDisplayMethod).toHaveBeenLastCalledWith('PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO')

    // Firmware error on live switch is caught cleanly and returns false without crashing.
    vi.mocked(api.setDisplayMethod).mockImplementationOnce(() => {
      throw new Error('InvalidStateError')
    })
    expect(player.setDisplayMode('letterbox')).toBe(false)
    expect(player.getDisplayMode()).toBe('letterbox')
    expect(events.onError).not.toHaveBeenCalled()

    // Stored mode is still applied on the next load.
    const secondLoad = player.load('https://example.test/movie2.m3u8')
    prepare()
    await secondLoad
    expect(api.setDisplayMethod).toHaveBeenLastCalledWith('PLAYER_DISPLAY_MODE_LETTER_BOX')
  })

  it('cancels an in-flight 15s seek() timer cleanly on close() returning false without unhandled rejection', async () => {
    const onStage = vi.fn()
    const player = new SamsungAVPlayer(api, { ...events, onStage })
    const loaded = player.load('https://example.test/movie.m3u8')
    prepare()
    await loaded
    expect(onStage).toHaveBeenCalledWith('connecting')
    expect(onStage).toHaveBeenCalledWith('preparing')

    // Start a seek whose native callback never fires.
    vi.mocked(api.seekTo).mockImplementationOnce(() => {})
    const pendingSeek = player.seek(45)

    // Closing must immediately settle pendingSeek as false and clear the 15s timer.
    player.close()
    await expect(pendingSeek).resolves.toBe(false)

    // Advancing past the 15s seek timeout must NOT trigger any late error or rejection.
    await vi.advanceTimersByTimeAsync(20000)
    expect(events.onError).not.toHaveBeenCalled()
  })
})
