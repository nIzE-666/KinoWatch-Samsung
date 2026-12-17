import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/preact'
import {
  clearTokens,
  getApiBaseUrl,
  getTrustedCustomApiOrigin,
  isTrustedApiBaseUrl,
  revokeTrustedCustomApiOrigin,
  saveLocalSettings,
  saveTokens,
  trustCustomApiOrigin
} from '../src/storage'
import {
  cancelPendingMarkTime,
  DEFAULT_API_BASE_URL,
  getApiBaseCandidates,
  getItemTrailer,
  getLastGoodApiBase,
  getTVChannels,
  markTime,
  refreshAccessToken,
  resetApiBaseState
} from '../src/api/kinopub'
import { invalidateCache } from '../src/api/cache'
import {
  applyPreferredDeviceDefaults,
  clearDeviceDefaultsApplied,
  setHevcUserOverride
} from '../src/preferredDefaults'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function jsonResponse(body: unknown, init: { status?: number; url?: string } = {}): Response {
  const status = init.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    url: init.url ?? '',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response
}

describe('Astra Wave 1 review regressions: P0 #03 legacy mirror, #02 active markTime queue, #05 trailer type, #06 v2->v3 TU7000 guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    invalidateCache()
    resetApiBaseState()
    revokeTrustedCustomApiOrigin()
    cancelPendingMarkTime()
  })

  afterEach(() => {
    cancelPendingMarkTime()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('Finding #1 (P0 #03): excludes pre-existing unconfirmed HTTPS mirror from primary & fallback until trusted, and revokes trust on reset/change', async () => {
    // Legacy storage has apiBaseUrl AND last_good_api_base without explicit origin trust confirmation.
    localStorage.setItem('kpuppy_settings', JSON.stringify({ apiBaseUrl: 'https://old-mirror.example' }))
    localStorage.setItem('kpuppy_last_good_api_base', 'https://old-mirror.example')

    expect(getTrustedCustomApiOrigin()).toBeNull()
    expect(isTrustedApiBaseUrl('https://old-mirror.example')).toBe(false)
    expect(getApiBaseUrl()).toBeUndefined()
    expect(getLastGoodApiBase()).toBeNull()
    expect(getApiBaseCandidates()).toEqual([DEFAULT_API_BASE_URL])

    // First refresh & read-only GET failover MUST NOT send tokens to unconfirmed old-mirror.example!
    saveTokens(
      { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
      { newSession: true }
    )
    const seenUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      seenUrls.push(String(input))
      return Promise.resolve(jsonResponse({ error: 'down' }, { status: 503 }))
    }))

    await expect(refreshAccessToken('refresh-A')).rejects.toThrow()
    await expect(getTVChannels({ refresh: true })).rejects.toThrow()
    expect(seenUrls.length).toBeGreaterThan(0)
    expect(seenUrls.every(u => u.startsWith(DEFAULT_API_BASE_URL))).toBe(true)
    expect(seenUrls.some(u => u.includes('old-mirror.example'))).toBe(false)

    // Explicit trust enables the custom origin.
    trustCustomApiOrigin('https://old-mirror.example')
    expect(getApiBaseCandidates()).toEqual(['https://old-mirror.example', DEFAULT_API_BASE_URL])

    // Changing to a different origin without confirming revokes prior trust immediately.
    saveLocalSettings({ apiBaseUrl: 'https://other-mirror.example' })
    expect(getTrustedCustomApiOrigin()).toBeNull()
    expect(getApiBaseCandidates()).toEqual([DEFAULT_API_BASE_URL])

    // Confirming then resetting to undefined also revokes trust.
    trustCustomApiOrigin('https://other-mirror.example')
    expect(getTrustedCustomApiOrigin()).toBe('https://other-mirror.example')
    saveLocalSettings({ apiBaseUrl: undefined })
    expect(getTrustedCustomApiOrigin()).toBeNull()
  })

  it('Finding #2 (P0 #02): active markTime A stuck on shared refresh JSON settles immediately on logout and never blocks account B', async () => {
    // Account A has expired token so markTime A awaits refreshAccessToken whose json() hangs!
    saveTokens(
      { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() - 1000 },
      { newSession: true }
    )

    const hungRefreshJsonA = createDeferred<unknown>()
    const markTimeCalls: Array<{ url: string; auth: string | null }> = []
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/oauth2/token')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          url,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: () => hungRefreshJsonA.promise
        } as unknown as Response)
      }
      const headers = new Headers(init?.headers)
      markTimeCalls.push({ url, auth: headers.get('Authorization') })
      return Promise.resolve(jsonResponse({ status: 200 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    // Start markTime A -> enters refreshAccessToken and hangs inside response.json()!
    const promiseA = markTime({ id: 100, time: 55, video: 1, season: 1 })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    // Logout A -> cancelPendingMarkTime must settle promiseA immediately even while refresh JSON A is still hung!
    cancelPendingMarkTime()
    clearTokens()
    await expect(promiseA).resolves.toBeUndefined()

    // Account B logs in and dispatches markTime B while A's refresh JSON is STILL unresolved!
    saveTokens(
      { access: 'access-B', refresh: 'refresh-B', expiresAt: Date.now() + 3_600_000 },
      { newSession: true }
    )
    const promiseB = markTime({ id: 200, time: 77, video: 2, season: 1 })
    await expect(promiseB).resolves.toBeUndefined()

    expect(markTimeCalls).toHaveLength(1)
    expect(markTimeCalls[0].auth).toBe('Bearer access-B')
    expect(markTimeCalls[0].url).toContain('id=200')

    // Late resolution of A's hung JSON must not break subsequent B markTime calls!
    hungRefreshJsonA.resolve({ access_token: 'access-A2', refresh_token: 'refresh-A2', expires_in: 3600 })
    await Promise.resolve()
    await Promise.resolve()

    const promiseB2 = markTime({ id: 201, time: 88, video: 1, season: 1 })
    await expect(promiseB2).resolves.toBeUndefined()
    expect(markTimeCalls).toHaveLength(2)
    expect(markTimeCalls[1].auth).toBe('Bearer access-B')
  })

  it('Finding #3 (P0 #05 / P1 #14): getItemTrailer preserves streamType and files for opaque HTTP and HLS4 trailers', async () => {
    saveTokens(
      { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
      { newSession: true }
    )
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        trailer: {
          id: 501,
          files: [{ quality: '720p', url: { http: 'https://cdn.test/opaque?format=mp4' } }]
        }
      }))
      .mockResolvedValueOnce(jsonResponse({
        trailer: {
          id: 502,
          files: [{ quality: '1080p', url: { hls4: 'https://cdn.test/hls4/master-v1a1.m3u8' } }]
        }
      }))
    )

    const httpTrailer = await getItemTrailer(10)
    expect(httpTrailer).toMatchObject({
      url: 'https://cdn.test/opaque?format=mp4',
      streamType: 'http'
    })
    expect(httpTrailer?.files).toHaveLength(1)

    const hls4Trailer = await getItemTrailer(11)
    expect(hls4Trailer).toMatchObject({
      url: 'https://cdn.test/hls4/master-v1a1.m3u8',
      streamType: 'hls4'
    })
    expect(hls4Trailer?.files).toHaveLength(1)
  })

  it('Finding #6 (P0 #06): existing TU7000 installs with v2=1 still run one-time v3 guard disabling ONLY HEVC/HDR', async () => {
    vi.stubGlobal('tizen', {})
    vi.stubGlobal('webapis', {
      productinfo: { getModel: () => 'UE43TU7090UXRU', getFirmware: () => 'T-KTS2DEUC' }
    })
    clearDeviceDefaultsApplied()
    setHevcUserOverride(false)
    // Simulate an existing TU7000 TV that already applied v2 earlier with HEVC & HDR turned on.
    localStorage.setItem('kinowatch_tizen_avc_hls_defaults_applied_v2', '1')

    saveTokens(
      { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
      { newSession: true }
    )

    const sentPatches: Array<{ url: string; body: string }> = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 42,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 1 },
              supportHdr: { value: 1 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 0 },
              serverLocation: {
                value: [
                  { id: 1, label: 'NL', selected: 0 },
                  { id: 2, label: 'DE', selected: 1 }
                ]
              },
              streamingType: {
                value: [
                  { id: 1, label: 'hls', selected: 0 },
                  { id: 4, label: 'hls4', selected: 1 }
                ]
              }
            }
          }
        }))
      }
      sentPatches.push({ url, body: String(init?.body || '') })
      return Promise.resolve(jsonResponse({ status: 200 }))
    }))

    await applyPreferredDeviceDefaults()

    // Must patch ONLY supportHevc=0 and supportHdr=0, preserving 4K, serverLocation, and streamingType!
    expect(sentPatches).toHaveLength(1)
    const parsedPatch = JSON.parse(sentPatches[0].body)
    expect(parsedPatch).toEqual({ supportHevc: 0, supportHdr: 0 })

    // Second launch is a no-op once v3 guard is marked!
    await applyPreferredDeviceDefaults()
    expect(sentPatches).toHaveLength(1)
  })
})
