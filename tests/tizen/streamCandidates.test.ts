import { describe, expect, it } from 'vitest'
import { streamCandidates, buildStreamCandidates, liveStreamCandidates, withAc3Default } from '../../src/tizen/streamCandidates'
import { getStreamUrl, hasHlsAudioSegment, withHlsAudioIndex } from '../../src/platform/media'

describe('Samsung format fallback', () => {
  it('returns only HLS streams for AVPlay by default and keeps selected HLS audio', () => {
    const files = [
      { quality: '720p', url: { hls: 'https://example.test/master-v1a1.m3u8', hls2: 'https://example.test/modern.m3u8', http: 'https://example.test/720.mp4' } },
      { quality: '2160p', url: { http: 'https://example.test/4k.mp4' } }
    ]
    expect(streamCandidates(files[0].url.hls!, files, '720p', 2)).toEqual([
      'https://example.test/master-v1a3.m3u8', 'https://example.test/modern.m3u8'
    ])
    expect(streamCandidates(files[1].url.http!, files, '2160p', 0)).toEqual([])
  })

  it('deduplicates URLs and rejects unsupported protocols', () => {
    expect(streamCandidates('https://example.test/a.m3u8', [{ quality: '720p', url: { hls2: 'https://example.test/a.m3u8', http: 'file:///tmp/a.mp4' } }], '720p', 0)).toEqual(['https://example.test/a.m3u8'])
  })

  it('keeps explicitly selected HLS4 and excludes HTTP MP4 from AVPlay candidates', () => {
    const urls = { hls4: 'https://example.test/avc.m3u8', hls2: 'https://example.test/avc2.m3u8', http: 'https://example.test/avc.mp4' }
    expect(streamCandidates(urls.hls4, [{ quality: '720p', url: urls }], '720p', 0)).toEqual([urls.hls4, urls.hls2])
  })

  it('keeps HLS4 first when audio switching changes master-v1a1 to master-v1aN without including MP4', () => {
    const urls = {
      hls4: 'https://example.test/hls4/master-v1a1.m3u8',
      hls2: 'https://example.test/hls2/master-v1a1.m3u8',
      hls: 'https://example.test/hls/master-v1a1.m3u8',
      http: 'https://example.test/movie.mp4'
    }
    expect(streamCandidates('https://example.test/hls4/master-v1a2.m3u8', [{ quality: '1080p', url: urls }], '1080p', 1)).toEqual([
      'https://example.test/hls4/master-v1a2.m3u8',
      'https://example.test/hls/master-v1a2.m3u8',
      'https://example.test/hls2/master-v1a2.m3u8'
    ])
  })

  it('preserves primary HLS first (classic hls audio switch not hijacked by hls4) and excludes MP4 by default', () => {
    const urls = {
      hls4: 'https://example.test/avc4.m3u8',
      hls2: 'https://example.test/avc2.m3u8',
      hls: 'https://example.test/master-v1a1.m3u8',
      http: 'https://example.test/avc.mp4'
    }
    expect(streamCandidates(urls.hls, [{ quality: '1080p', url: urls }], '1080p', 2)).toEqual([
      'https://example.test/master-v1a3.m3u8',
      'https://example.test/avc4.m3u8',
      'https://example.test/avc2.m3u8'
    ])
  })

  it('builds validated liveStreamCandidates without appending |COMPONENT=HLS', () => {
    expect(liveStreamCandidates('  //cdn.test/live.m3u8?token=abc  ')).toEqual(['https://cdn.test/live.m3u8?token=abc'])
    expect(liveStreamCandidates('https://cdn.test/live.m3u8')).toEqual(['https://cdn.test/live.m3u8'])
    expect(liveStreamCandidates('file:///local.m3u8')).toEqual([])
    expect(liveStreamCandidates('')).toEqual([])
  })

  it('appends ac3default=1 idempotently only when enabled', () => {
    expect(withAc3Default('https://example.test/master.m3u8', false)).toBe('https://example.test/master.m3u8')
    expect(withAc3Default('https://example.test/master.m3u8', true)).toBe('https://example.test/master.m3u8?ac3default=1')
    expect(withAc3Default('https://example.test/master.m3u8?token=xyz', true)).toBe('https://example.test/master.m3u8?token=xyz&ac3default=1')
    expect(withAc3Default('https://example.test/master.m3u8?ac3default=1', true)).toBe('https://example.test/master.m3u8?ac3default=1')
    expect(withAc3Default('https://example.test/master.m3u8?token=xyz&ac3default=1', true)).toBe('https://example.test/master.m3u8?token=xyz&ac3default=1')
    expect(withAc3Default('https://example.test/master.m3u8#frag', true)).toBe('https://example.test/master.m3u8?ac3default=1#frag')
  })

  it('keeps streamCandidates HLS-only by default and applies ac3default=1 only when opted in', () => {
    const urls = {
      hls4: 'https://example.test/hls4/master.m3u8?token=1',
      hls: 'https://example.test/hls/master-v1a1.m3u8',
      http: 'https://example.test/movie.mp4'
    }
    expect(streamCandidates(urls.hls4, [{ quality: '1080p', url: urls }], '1080p', 1)).toEqual([
      'https://example.test/hls4/master.m3u8?token=1',
      'https://example.test/hls/master-v1a2.m3u8'
    ])
    expect(streamCandidates(urls.hls4, [{ quality: '1080p', url: urls }], '1080p', 1, true)).toEqual([
      'https://example.test/hls4/master.m3u8?token=1&ac3default=1',
      'https://example.test/hls/master-v1a2.m3u8?ac3default=1'
    ])
    // Already suffixed primary does not duplicate HLS4 or ac3default=1
    expect(streamCandidates(
      'https://example.test/hls4/master.m3u8?token=1&ac3default=1',
      [{ quality: '1080p', url: urls }],
      '1080p',
      0,
      true
    )).toEqual([
      'https://example.test/hls4/master.m3u8?token=1&ac3default=1',
      'https://example.test/hls/master-v1a1.m3u8?ac3default=1'
    ])
  })

  it('orders HLS candidates by streamingType (classic hls default vs explicit hls4 / hls2) and excludes HTTP MP4 unless allowMp4 is true', () => {
    const urls = {
      hls: 'https://example.test/hls/master-v1a1.m3u8',
      hls4: 'https://example.test/hls4/master.m3u8',
      hls2: 'https://example.test/hls2/master.m3u8',
      http: 'https://example.test/movie.mp4'
    }
    expect(buildStreamCandidates(urls.http, [{ quality: '1080p', url: urls }], '1080p', 0, false)).toEqual([
      urls.hls,
      urls.hls4,
      urls.hls2
    ])
    expect(buildStreamCandidates(urls.http, [{ quality: '1080p', url: urls }], '1080p', 0, false, 'hls4')).toEqual([
      urls.hls4,
      urls.hls,
      urls.hls2
    ])
    expect(buildStreamCandidates(urls.http, [{ quality: '1080p', url: urls }], '1080p', 0, false, 'hls2')).toEqual([
      urls.hls2,
      urls.hls,
      urls.hls4
    ])
    expect(buildStreamCandidates(urls.http, [{ quality: '1080p', url: urls }], '1080p', 0, false, undefined, { allowMp4: true })).toEqual([
      urls.hls,
      urls.hls4,
      urls.hls2,
      urls.http
    ])
  })

  it('supports index-v1-aN and master-v1aN HLS audio rewriting and honours explicit preferredType in getStreamUrl', () => {
    expect(hasHlsAudioSegment('https://cdn.test/index-v1-a1.m3u8?t=1')).toBe(true)
    expect(hasHlsAudioSegment('https://cdn.test/master-v1a1.m3u8')).toBe(true)
    expect(hasHlsAudioSegment('https://cdn.test/hls4/master.m3u8')).toBe(false)
    expect(withHlsAudioIndex('https://cdn.test/index-v1-a1.m3u8?t=1', 2)).toBe('https://cdn.test/index-v1-a3.m3u8?t=1')

    const urls = {
      hls: 'https://cdn.test/master-v1a1.m3u8',
      hls4: 'https://cdn.test/hls4.m3u8',
      hls2: 'https://cdn.test/hls2.m3u8',
      http: 'https://cdn.test/movie.mp4'
    }
    const files = [{ quality: '1080p', url: urls }]
    expect(getStreamUrl(files, 'auto', undefined, { preferClassicHls: true })).toBe(urls.hls)
    expect(getStreamUrl(files, 'auto', 'hls4', { preferClassicHls: true })).toBe(urls.hls4)
    expect(getStreamUrl(files, 'auto', 'hls2', { preferClassicHls: true })).toBe(urls.hls2)
  })
})
