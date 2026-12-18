import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('hls.js/dist/hls.light.mjs', () => {
  const Hls = vi.fn(function MockHls(this: { on: ReturnType<typeof vi.fn> }) {
    this.on = vi.fn()
  })
  ;(Hls as unknown as { isSupported: () => boolean }).isSupported = vi.fn(() => true)
  ;(Hls as unknown as { Events: Record<string, string> }).Events = {
    MANIFEST_PARSED: 'hlsManifestParsed',
    FRAG_BUFFERED: 'hlsFragBuffered',
    ERROR: 'hlsError'
  }
  ;(Hls as unknown as { ErrorTypes: Record<string, string> }).ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError'
  }
  return { default: Hls }
})

import Hls from 'hls.js/dist/hls.light.mjs'
import {
  canUseLiveMseHls,
  collectLiveHlsDiagnostics,
  createLiveHls,
  createTizenLiveHls,
  isBrokenLevelHttpStatus,
  isHlsPlaylistUrl,
  isLivePlaybackStalled,
  recoverLiveEdge,
  seekIntoBuffered,
  selectFallbackHlsLevel,
  shouldPreferMseHls
} from '../../src/player/mseHls'

describe('mseHls', () => {
  beforeEach(() => {
    vi.mocked(Hls.isSupported).mockReturnValue(true)
  })

  it('detects HLS playlist URLs', () => {
    expect(isHlsPlaylistUrl('https://edge/index.m3u8')).toBe(true)
    expect(isHlsPlaylistUrl('https://edge/index.m3u8?token=abc')).toBe(true)
    expect(isHlsPlaylistUrl('https://edge/video.mp4')).toBe(false)
  })

  it('offers MSE for live-style streams without VOD files', () => {
    expect(shouldPreferMseHls('https://edge/index.m3u8', 0)).toBe(true)
    expect(shouldPreferMseHls('https://edge/index.m3u8', 2)).toBe(false)
    expect(shouldPreferMseHls('https://edge/video.mp4', 0)).toBe(false)
  })

  it('skips MSE when Hls.isSupported is false', () => {
    vi.mocked(Hls.isSupported).mockReturnValue(false)
    expect(shouldPreferMseHls('https://edge/index.m3u8', 0)).toBe(false)
  })

  it('creates an HLS instance tuned for live with bounded backBufferLength', () => {
    createLiveHls()
    expect(Hls).toHaveBeenCalledWith(expect.objectContaining({
      enableWorker: false,
      lowLatencyMode: false,
      startLevel: 0,
      liveDurationInfinity: true,
      backBufferLength: 4,
      maxBufferLength: 6,
      maxMaxBufferLength: 12,
      maxBufferSize: 8 * 1000 * 1000
    }))
  })

  it('creates a Tizen 5.5 live HLS profile with compact buffers and finite retries', () => {
    createTizenLiveHls()
    expect(Hls).toHaveBeenCalledWith(expect.objectContaining({
      enableWorker: false,
      lowLatencyMode: false,
      startLevel: 0,
      testBandwidth: false,
      liveDurationInfinity: true,
      backBufferLength: 4,
      maxBufferLength: 6,
      maxMaxBufferLength: 12,
      maxBufferSize: 8 * 1000 * 1000,
      liveSyncDurationCount: 3,
      liveMaxLatencyDurationCount: 8,
      manifestLoadingTimeOut: 12000,
      manifestLoadingMaxRetry: 3
    }))
  })

  it('allows any non-MP4 http(s) URL in canUseLiveMseHls when explicitLive is true', () => {
    expect(canUseLiveMseHls('https://edge.test/channel/42', true)).toBe(true)
    expect(canUseLiveMseHls('https://edge.test/channel/42.m3u8?token=abc', true)).toBe(true)
    expect(canUseLiveMseHls('https://edge.test/video.mp4', true)).toBe(false)
    expect(canUseLiveMseHls('https://edge.test/channel/42', false)).toBe(false)
    vi.mocked(Hls.isSupported).mockReturnValue(false)
    expect(canUseLiveMseHls('https://edge.test/channel/42.m3u8', true)).toBe(false)
  })

  it('seeks forward into buffer only when playhead is still before it', () => {
    const video = {
      currentTime: 0,
      buffered: {
        length: 1,
        start: () => 1200,
        end: () => 1230
      }
    } as unknown as HTMLMediaElement

    expect(seekIntoBuffered(video)).toBe(true)
    expect(video.currentTime).toBeCloseTo(1200.1)
  })

  it('does not pull playhead backward near the live edge', () => {
    const video = {
      currentTime: 1229.5,
      buffered: {
        length: 1,
        start: () => 1200,
        end: () => 1230
      }
    } as unknown as HTMLMediaElement

    expect(seekIntoBuffered(video)).toBe(false)
    expect(video.currentTime).toBe(1229.5)
  })

  it('recovers a stall at the buffer end by jumping behind the live edge', () => {
    const video = {
      currentTime: 1229.8,
      buffered: {
        length: 1,
        start: () => 1200,
        end: () => 1230
      }
    } as unknown as HTMLMediaElement

    expect(recoverLiveEdge(video)).toBe(true)
    expect(video.currentTime).toBeCloseTo(1228.5)
  })

  it('detects stalled live playback', () => {
    expect(isLivePlaybackStalled({
      videoWidth: 0,
      currentTime: 0
    } as HTMLVideoElement)).toBe(true)
    expect(isLivePlaybackStalled({
      videoWidth: 1920,
      currentTime: 2
    } as HTMLVideoElement)).toBe(false)
  })

  it('builds readable live diagnostics lines', () => {
    const hls = {
      levels: [{
        height: 720,
        videoCodec: 'avc1.4d401f',
        audioCodec: 'mp4a.40.2',
        attrs: { CODECS: 'avc1.4d401f,mp4a.40.2' }
      }],
      currentLevel: 0,
      autoLevelEnabled: true
    } as unknown as InstanceType<typeof Hls>
    const video = {
      videoWidth: 0,
      videoHeight: 0,
      currentTime: 0,
      paused: true,
      buffered: { length: 0 },
      error: null
    } as unknown as HTMLVideoElement

    const lines = collectLiveHlsDiagnostics(hls, video, {
      lastError: 'warn mediaError: bufferAppendError',
      url: 'https://edge.example.test/fox/index.m3u8?token=secret123'
    })

    expect(lines[0]).not.toMatch(/webOS/i)
    expect(lines.some(line => /webOS/i.test(line))).toBe(false)
    expect(lines.some(line => line.includes('0×0'))).toBe(true)
    expect(lines.some(line => line.includes('720p'))).toBe(true)
    expect(lines.some(line => line.includes('bufferAppendError'))).toBe(true)
    expect(lines.some(line => line.includes('Host: edge.example.test'))).toBe(true)
    // Must never leak URL path or query tokens.
    expect(lines.some(line => line.includes('secret123') || line.includes('fox/index.m3u8'))).toBe(false)
  })

  it('matches broken HLS variant HTTP status codes 400, 403, and 502', () => {
    expect(isBrokenLevelHttpStatus(400)).toBe(true)
    expect(isBrokenLevelHttpStatus(403)).toBe(true)
    expect(isBrokenLevelHttpStatus(502)).toBe(true)
    expect(isBrokenLevelHttpStatus(200)).toBe(false)
    expect(isBrokenLevelHttpStatus(404)).toBe(false)
    expect(isBrokenLevelHttpStatus(500)).toBe(false)
    expect(isBrokenLevelHttpStatus(undefined)).toBe(false)
  })

  it('selects fallback HLS level preferring lower height/bitrate before higher remaining levels', () => {
    const levels = [
      { height: 480, bitrate: 1_000_000 },
      { height: 720, bitrate: 2_500_000 },
      { height: 1080, bitrate: 5_000_000 }
    ]

    // 1080p fails -> step down to 720p first
    expect(selectFallbackHlsLevel(levels, 2, new Set([2]))).toBe(1)
    // 1080p and 720p fail -> step down to 480p
    expect(selectFallbackHlsLevel(levels, 1, new Set([2, 1]))).toBe(0)
    // All levels banned -> -1
    expect(selectFallbackHlsLevel(levels, 0, new Set([2, 1, 0]))).toBe(-1)
    // Lowest 480p fails -> pick next lowest remaining healthy level (720p)
    expect(selectFallbackHlsLevel(levels, 0, new Set([0]))).toBe(1)
    // Single level -> -1
    expect(selectFallbackHlsLevel([{ height: 720 }], 0, new Set([0]))).toBe(-1)
  })
})
