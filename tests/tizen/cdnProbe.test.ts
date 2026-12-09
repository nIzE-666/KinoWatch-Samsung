import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { probeStreamCdn, CDN_PROBE_TIMEOUT_MS } from '../../src/tizen/cdnProbe'

function mockResponse(opts: {
  status?: number
  url?: string
  contentType?: string
  bodyText?: string
  cancelSpy?: ReturnType<typeof vi.fn>
}): Response {
  const status = opts.status ?? 200
  const cancelSpy = opts.cancelSpy ?? vi.fn().mockResolvedValue(undefined)
  const encoded = opts.bodyText != null ? new TextEncoder().encode(opts.bodyText) : new Uint8Array([1, 2, 3, 4])
  let readDone = false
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
          if (readDone) return { done: true, value: undefined }
          readDone = true
          return { done: false, value: encoded }
        }),
        cancel: cancelSpy,
        releaseLock: vi.fn()
      })
    },
    text: vi.fn(async () => opts.bodyText ?? '')
  } as unknown as Response
}

describe('probeStreamCdn', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reports dead after 2 fast network failures (ECONNRESET) without Range header', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)

    const promise = probeStreamCdn('https://ru-cdn.cdntogo.net/segment-0.ts')
    await vi.advanceTimersByTimeAsync(400)
    const result = await promise

    expect(result).toMatchObject({
      status: 'dead',
      host: 'ru-cdn.cdntogo.net',
      reason: 'network'
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('GET')
    expect(init.cache).toBe('no-store')
    expect(init.credentials).toBe('omit')
    expect(init.headers).toBeUndefined()
  })

  it('reports dead after 2 fast 502/503/504 responses and cancels their bodies', async () => {
    const cancel1 = vi.fn().mockResolvedValue(undefined)
    const cancel2 = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(mockResponse({ status: 503, url: 'https://bad.cdntogo.net/seg.ts', cancelSpy: cancel1 }))
      .mockResolvedValueOnce(mockResponse({ status: 502, url: 'https://bad.cdntogo.net/seg.ts', cancelSpy: cancel2 }))
    vi.stubGlobal('fetch', fetchMock)

    const promise = probeStreamCdn('https://bad.cdntogo.net/seg.ts')
    await vi.advanceTimersByTimeAsync(400)
    const result = await promise

    expect(result).toMatchObject({
      status: 'dead',
      host: 'bad.cdntogo.net',
      reason: 'http',
      httpStatus: 502
    })
    expect(cancel1).toHaveBeenCalledTimes(1)
    expect(cancel2).toHaveBeenCalledTimes(1)
  })

  it('does NOT false-positive a slow 5.3s cold TLS handshake as dead (returns ok)', async () => {
    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => (
      new Promise<Response>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          resolve(mockResponse({ status: 200, url: 'https://nl-cdn.cdntogo.net/seg.ts', cancelSpy }))
        }, 5300)
        init?.signal?.addEventListener('abort', () => {
          window.clearTimeout(timer)
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    ))
    vi.stubGlobal('fetch', fetchMock)

    const promise = probeStreamCdn('https://nl-cdn.cdntogo.net/seg.ts')
    await vi.advanceTimersByTimeAsync(5400)
    const result = await promise

    expect(result).toMatchObject({
      status: 'ok',
      host: 'nl-cdn.cdntogo.net',
      httpStatus: 200
    })
    expect(cancelSpy).toHaveBeenCalledTimes(1)
  })

  it('returns slow (not dead) when probe exceeds 8000ms timeout', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => (
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    ))
    vi.stubGlobal('fetch', fetchMock)

    const promise = probeStreamCdn('https://slow.cdntogo.net/seg.ts')
    await vi.advanceTimersByTimeAsync(CDN_PROBE_TIMEOUT_MS + 50)
    const result = await promise

    expect(result).toMatchObject({
      status: 'slow',
      host: 'slow.cdntogo.net'
    })
  })

  it('follows master .m3u8 -> API variant .m3u8 -> CDN segment host and cancels media body immediately', async () => {
    const segCancel = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://api.service-kp.com/hls/master-v1a1.m3u8') {
        return mockResponse({
          status: 200,
          url,
          contentType: 'application/vnd.apple.mpegurl',
          bodyText: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\n/hls/index-v1a1.m3u8\n'
        })
      }
      if (url === 'https://api.service-kp.com/hls/index-v1a1.m3u8') {
        return mockResponse({
          status: 200,
          url,
          contentType: 'application/vnd.apple.mpegurl',
          bodyText: '#EXTM3U\n#EXTINF:6.0,\nhttps://nl01.cdntogo.net/seg001.ts\n'
        })
      }
      if (url === 'https://nl01.cdntogo.net/seg001.ts') {
        return mockResponse({
          status: 200,
          url,
          contentType: 'video/mp2t',
          cancelSpy: segCancel
        })
      }
      throw new Error(`Unexpected url ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await probeStreamCdn('https://api.service-kp.com/hls/master-v1a1.m3u8')

    expect(result).toMatchObject({
      status: 'ok',
      host: 'nl01.cdntogo.net',
      httpStatus: 200
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(segCancel).toHaveBeenCalledTimes(1)
  })

  it('detects a dead CDN host reached via healthy master .m3u8 playlist', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('api.service-kp.com')) {
        return mockResponse({
          status: 200,
          url,
          contentType: 'application/vnd.apple.mpegurl',
          bodyText: '#EXTM3U\n#EXTINF:6.0,\nhttps://ru01.cdntogo.net/seg001.ts\n'
        })
      }
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)

    const promise = probeStreamCdn('https://api.service-kp.com/hls/master-v1a1.m3u8')
    await vi.advanceTimersByTimeAsync(400)
    const result = await promise

    expect(result).toMatchObject({
      status: 'dead',
      host: 'ru01.cdntogo.net',
      reason: 'network'
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('returns aborted cleanly when external AbortSignal aborts', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => (
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    ))
    vi.stubGlobal('fetch', fetchMock)

    const promise = probeStreamCdn('https://nl01.cdntogo.net/seg.ts', controller.signal)
    controller.abort()
    const result = await promise

    expect(result).toEqual({ status: 'aborted' })
  })
})
