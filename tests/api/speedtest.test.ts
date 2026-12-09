import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SPEEDTEST_CONNECT_TIMEOUT_MS,
  SPEEDTEST_DEFAULT_CK_SIZE,
  SPEEDTEST_TIMEOUT_MS,
  buildSpeedtestUrl,
  extractSpeedtestHostFromUrl,
  findFastestSpeedtestResult,
  getSpeedtestCandidateHosts,
  measureServerSpeed,
  resolveSpeedtestRegion,
  runSpeedtest
} from '../../src/api/speedtest'

describe('CDN speedtest', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.useRealTimers()
  })

  it('maps Russian, English, German, Ukrainian labels and explicit codes to region slugs', () => {
    expect(resolveSpeedtestRegion({ label: 'Нидерланды' })).toBe('nl')
    expect(resolveSpeedtestRegion({ label: 'Netherlands' })).toBe('nl')
    expect(resolveSpeedtestRegion({ label: 'Германия' })).toBe('de')
    expect(resolveSpeedtestRegion({ label: 'Frankfurt' })).toBe('de')
    expect(resolveSpeedtestRegion({ label: 'Россия' })).toBe('ru')
    expect(resolveSpeedtestRegion({ label: 'Москва' })).toBe('ru')
    expect(resolveSpeedtestRegion({ label: 'Россия 2' })).toBe('ru2')
    expect(resolveSpeedtestRegion({ label: 'de' })).toBe('de')
    expect(resolveSpeedtestRegion({ label: 'Custom Node (fi)' })).toBe('fi')
    expect(resolveSpeedtestRegion({ label: 'Europe West', location: 'nl' })).toBe('nl')
    expect(resolveSpeedtestRegion({ label: 'Unknown Planet' })).toBeNull()
  })

  it('builds verified cdntogo.net speedtest URLs with modest ckSize=2 by default', () => {
    expect(SPEEDTEST_DEFAULT_CK_SIZE).toBe(2)
    expect(SPEEDTEST_TIMEOUT_MS).toBe(18000)
    expect(SPEEDTEST_CONNECT_TIMEOUT_MS).toBe(6500)
    expect(buildSpeedtestUrl('NL', '12345')).toBe(
      'https://speed.ams-static-01.cdntogo.net/speedtest/garbage.php?r=12345&ckSize=2'
    )
    expect(buildSpeedtestUrl('ru', '12345')).toBe(
      'https://speed.msk-static-06.cdntogo.net/speedtest/garbage.php?r=12345&ckSize=2'
    )
    expect(buildSpeedtestUrl('de', '12345')).toBe(
      'https://speed.fra-static-01.cdntogo.net/speedtest/garbage.php?r=12345&ckSize=2'
    )
  })

  it('extracts speedtest host from active stream URLs and orders region fallback candidates', () => {
    expect(extractSpeedtestHostFromUrl('https://ams-static-02.cdntogo.net/hls/123/index.m3u8')).toBe(
      'speed.ams-static-02.cdntogo.net'
    )
    expect(extractSpeedtestHostFromUrl('https://msk-static-07.cdntogo.net/video.mp4')).toBe(
      'speed.msk-static-07.cdntogo.net'
    )
    expect(extractSpeedtestHostFromUrl('https://example.com/stream.m3u8')).toBeNull()

    expect(getSpeedtestCandidateHosts('nl')).toEqual([
      'speed.ams-static-01.cdntogo.net',
      'speed.ams-static-02.cdntogo.net',
      'speed.ams-static-03.cdntogo.net'
    ])
    expect(getSpeedtestCandidateHosts('nl', 'https://ams-static-03.cdntogo.net/stream.m3u8')).toEqual([
      'speed.ams-static-03.cdntogo.net',
      'speed.ams-static-01.cdntogo.net',
      'speed.ams-static-02.cdntogo.net'
    ])
    expect(getSpeedtestCandidateHosts('ru')).toEqual([
      'speed.msk-static-06.cdntogo.net',
      'speed.msk-static-07.cdntogo.net',
      'speed.msk-static-05.cdntogo.net'
    ])
    expect(getSpeedtestCandidateHosts('ru2')).toEqual([
      'speed.spb-static-01.cdntogo.net',
      'speed.msk-static-06.cdntogo.net',
      'speed.msk-static-07.cdntogo.net'
    ])
    expect(getSpeedtestCandidateHosts('msk')).toEqual([
      'speed.msk-static-06.cdntogo.net',
      'speed.msk-static-07.cdntogo.net',
      'speed.msk-static-05.cdntogo.net'
    ])
    expect(getSpeedtestCandidateHosts('de')).toEqual([
      'speed.fra-static-01.cdntogo.net',
      'speed.ger-static-01.cdntogo.net',
      'speed.de-static-01.cdntogo.net'
    ])
  })

  it('streams chunks via ReadableStream reader without buffering and computes latency + Mbps', async () => {
    let nowValue = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => nowValue)

    const releaseLock = vi.fn()
    const cancel = vi.fn(() => Promise.resolve())
    let readCount = 0
    const reader = {
      read: vi.fn(async () => {
        readCount += 1
        if (readCount <= 2) {
          nowValue += 250 // 250 ms per 1 MB chunk -> 2 MB in 500 ms = 32 Mbps
          return { done: false, value: new Uint8Array(1_000_000) }
        }
        return { done: true, value: undefined }
      }),
      cancel,
      releaseLock
    }

    global.fetch = vi.fn(async () => {
      nowValue += 45 // 45 ms TTFB
      return {
        ok: true,
        status: 200,
        body: { getReader: () => reader }
      } as unknown as Response
    })

    const result = await measureServerSpeed({ id: 1, label: 'Нидерланды', selected: 1 })

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/speed\.ams-static-01\.cdntogo\.net\/speedtest\/garbage\.php\?r=.*&ckSize=2$/),
      expect.objectContaining({ method: 'GET', cache: 'no-store' })
    )
    expect(result.status).toBe('done')
    expect(result.region).toBe('nl')
    expect(result.host).toBe('speed.ams-static-01.cdntogo.net')
    expect(result.latencyMs).toBe(45)
    expect(result.bytesRead).toBe(2_000_000)
    expect(result.speedMbps).toBe(32)
    expect(releaseLock).toHaveBeenCalledOnce()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('stops streaming early when maxDurationMs is exceeded and cancels reader', async () => {
    let nowValue = 0
    vi.spyOn(performance, 'now').mockImplementation(() => nowValue)

    const cancel = vi.fn(() => Promise.resolve())
    const releaseLock = vi.fn()
    let calls = 0
    const reader = {
      read: vi.fn(async () => {
        calls += 1
        nowValue += 2500 // 2 chunks = 5000ms >= 4500ms cap
        return { done: false, value: new Uint8Array(500_000) }
      }),
      cancel,
      releaseLock
    }

    global.fetch = vi.fn(async () => {
      nowValue += 20
      return {
        ok: true,
        status: 200,
        body: { getReader: () => reader }
      } as unknown as Response
    })

    const result = await measureServerSpeed(
      { id: 2, label: 'Germany', selected: 0 },
      { maxDurationMs: 4500 }
    )

    expect(calls).toBe(2)
    expect(cancel).toHaveBeenCalledOnce()
    expect(releaseLock).toHaveBeenCalledOnce()
    expect(result.status).toBe('done')
    expect(result.bytesRead).toBe(1_000_000)
    expect(result.speedMbps).toBe(1.6)
  })

  it('falls back to arrayBuffer when ReadableStream getReader is unavailable', async () => {
    let nowValue = 100
    vi.spyOn(performance, 'now').mockImplementation(() => nowValue)

    global.fetch = vi.fn(async () => {
      nowValue += 30
      return {
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => {
          nowValue += 500
          return new ArrayBuffer(1_000_000)
        }
      } as unknown as Response
    })

    const result = await measureServerSpeed({ id: 3, label: 'Москва', selected: 0 })
    expect(result.status).toBe('done')
    expect(result.region).toBe('ru')
    expect(result.host).toBe('speed.msk-static-06.cdntogo.net')
    expect(result.latencyMs).toBe(30)
    expect(result.speedMbps).toBe(16)
  })

  it('falls back to the next candidate host in a region when the primary node fails', async () => {
    let nowValue = 500
    vi.spyOn(performance, 'now').mockImplementation(() => nowValue)
    const triedUrls: string[] = []

    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      triedUrls.push(url)
      if (url.includes('ams-static-01')) {
        throw new TypeError('NXDOMAIN')
      }
      nowValue += 35
      return {
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => {
          nowValue += 250
          return new ArrayBuffer(1_000_000)
        }
      } as unknown as Response
    })

    const result = await measureServerSpeed({ id: 1, label: 'Нидерланды', selected: 1 })
    expect(triedUrls).toHaveLength(2)
    expect(triedUrls[0]).toContain('speed.ams-static-01.cdntogo.net')
    expect(triedUrls[1]).toContain('speed.ams-static-02.cdntogo.net')
    expect(result.status).toBe('done')
    expect(result.host).toBe('speed.ams-static-02.cdntogo.net')
    expect(result.speedMbps).toBe(32)
  })

  it('fails over quickly when primary node stalls before TTFB and succeeds on the next host', async () => {
    vi.useFakeTimers()
    const triedUrls: string[] = []

    global.fetch = vi.fn((input, init) => {
      const url = String(input)
      triedUrls.push(url)
      if (url.includes('msk-static-06')) {
        return new Promise((_resolve, reject) => {
          const signal = init?.signal as AbortSignal | undefined
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      }
      return new Promise(resolve => {
        window.setTimeout(() => {
          resolve({
            ok: true,
            status: 200,
            body: null,
            arrayBuffer: async () => new Promise<ArrayBuffer>(done => {
              window.setTimeout(() => done(new ArrayBuffer(1_000_000)), 500)
            })
          } as unknown as Response)
        }, 400)
      })
    })

    const promise = measureServerSpeed({ id: 3, label: 'Россия', selected: 0 })
    await vi.advanceTimersByTimeAsync(SPEEDTEST_CONNECT_TIMEOUT_MS + 1000)
    const result = await promise

    expect(triedUrls).toHaveLength(2)
    expect(triedUrls[0]).toContain('speed.msk-static-06.cdntogo.net')
    expect(triedUrls[1]).toContain('speed.msk-static-07.cdntogo.net')
    expect(result.status).toBe('done')
    expect(result.host).toBe('speed.msk-static-07.cdntogo.net')
    expect(result.bytesRead).toBe(1_000_000)
    expect(result.speedMbps).toBe(16)
  })

  it('returns status done with computed Mbps when timeout aborts mid-stream after >= 64 KiB', async () => {
    vi.useFakeTimers()

    global.fetch = vi.fn((_input, init) => {
      const signal = init?.signal as AbortSignal | undefined
      return new Promise(resolve => {
        window.setTimeout(() => {
          let readStep = 0
          const reader = {
            read: vi.fn(() => {
              readStep += 1
              if (readStep === 1) {
                return new Promise(done => {
                  window.setTimeout(() => done({ done: false, value: new Uint8Array(500_000) }), 1000)
                })
              }
              // Second read hangs until transfer timeout aborts the signal -> throws AbortError.
              return new Promise((_done, reject) => {
                signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
              })
            }),
            cancel: vi.fn(() => Promise.resolve()),
            releaseLock: vi.fn()
          }
          resolve({
            ok: true,
            status: 200,
            body: { getReader: () => reader }
          } as unknown as Response)
        }, 300)
      })
    })

    const promise = measureServerSpeed(
      { id: 3, label: 'Россия', selected: 0 },
      { maxDurationMs: 2000 }
    )
    await vi.advanceTimersByTimeAsync(2500)
    const result = await promise

    expect(result.status).toBe('done')
    expect(result.host).toBe('speed.msk-static-06.cdntogo.net')
    expect(result.bytesRead).toBe(500_000)
    expect(result.latencyMs).toBeGreaterThanOrEqual(290)
    expect(result.speedMbps).toBe(2) // 500_000 bytes * 8 / (2000 ms * 1000) = 2.0 Mbps
  })

  it('handles timeouts, network errors, HTTP errors, and external aborts gracefully', async () => {
    vi.useFakeTimers()

    global.fetch = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal | undefined
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))

    const timeoutPromise = measureServerSpeed({ id: 1, label: 'Netherlands', selected: 0 }, { timeoutMs: 8000 })
    await vi.advanceTimersByTimeAsync(8100)
    const timedOut = await timeoutPromise
    expect(timedOut.status).toBe('error')
    expect(timedOut.error).toBe('Timeout')

    // External abort returns status: 'aborted'
    const external = new AbortController()
    const abortPromise = measureServerSpeed({ id: 1, label: 'Netherlands', selected: 0 }, { signal: external.signal })
    external.abort()
    const aborted = await abortPromise
    expect(aborted.status).toBe('aborted')

    vi.useRealTimers()

    // CORS / network TypeError
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    const netErr = await measureServerSpeed({ id: 1, label: 'Germany', selected: 0 })
    expect(netErr.status).toBe('error')
    expect(netErr.error).toContain('Failed to fetch')

    // Non-OK HTTP status
    global.fetch = vi.fn(async () => ({ ok: false, status: 503 }) as unknown as Response)
    const httpErr = await measureServerSpeed({ id: 1, label: 'Russia', selected: 0 })
    expect(httpErr.status).toBe('error')
    expect(httpErr.error).toBe('HTTP 503')
  })

  it('runs sequentially, reports progress, and identifies the fastest server', async () => {
    let nowValue = 0
    vi.spyOn(performance, 'now').mockImplementation(() => nowValue)
    const speedsByPrefix: Record<string, number> = { ams: 200, fra: 100, msk: 0 }

    global.fetch = vi.fn(async (input) => {
      const url = String(input)
      const match = url.match(/speed\.([a-z]+)-static-\d+/)
      const prefix = match ? match[1] : ''
      if (prefix === 'msk') throw new TypeError('CORS blocked')
      nowValue += 25
      return {
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => {
          nowValue += speedsByPrefix[prefix]
          return new ArrayBuffer(1_000_000)
        }
      } as unknown as Response
    })

    const progressEvents: Array<{ id: number; status: string }> = []
    const results = await runSpeedtest(
      [
        { id: 1, label: 'Нидерланды', selected: 1 },
        { id: 2, label: 'Германия', selected: 0 },
        { id: 3, label: 'Россия', selected: 0 }
      ],
      {
        onProgress: (result) => progressEvents.push({ id: result.serverId, status: result.status })
      }
    )

    expect(results).toHaveLength(3)
    expect(results[0].status).toBe('done')
    expect(results[0].speedMbps).toBe(40)
    expect(results[1].status).toBe('done')
    expect(results[1].speedMbps).toBe(80)
    expect(results[2].status).toBe('error')
    expect(progressEvents.map(e => `${e.id}:${e.status}`)).toEqual([
      '1:running', '1:done',
      '2:running', '2:done',
      '3:running', '3:error'
    ])
    expect(findFastestSpeedtestResult(results)?.serverId).toBe(2)
  })
})
