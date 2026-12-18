import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invalidateCache } from '../src/api/cache'
import {
  DEFAULT_API_BASE_URL,
  getApiBaseCandidates,
  getTVChannels,
  resetApiBaseState,
  setLastGoodApiBase
} from '../src/api/kinopub'
import {
  clearTokens,
  revokeTrustedCustomApiOrigin,
  saveLocalSettings,
  saveTokens,
  trustCustomApiOrigin
} from '../src/storage'

describe('Wave 1 Astra Round 2 regression — #1 Revoked mirror during in-flight failover', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    localStorage.clear()
    invalidateCache()
    resetApiBaseState()
    revokeTrustedCustomApiOrigin()
    clearTokens()
    saveTokens({
      access: 'secret-bearer-token',
      refresh: 'secret-refresh-token',
      expiresAt: Date.now() + 3600_000
    }, { newSession: true })
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    localStorage.clear()
    resetApiBaseState()
    revokeTrustedCustomApiOrigin()
  })

  it('does NOT send Bearer token to a custom mirror revoked while primary GET /v1/tv is in flight and returns 503', async () => {
    const mirror = 'https://previous.example'
    trustCustomApiOrigin(mirror)
    saveLocalSettings({ apiBaseUrl: mirror })
    setLastGoodApiBase(DEFAULT_API_BASE_URL)
    expect(getApiBaseCandidates()).toEqual([DEFAULT_API_BASE_URL, mirror])

    let resolvePrimary!: (res: Response) => void
    const primaryPromise = new Promise<Response>(resolve => {
      resolvePrimary = resolve
    })

    const requestedUrls: string[] = []
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.startsWith(DEFAULT_API_BASE_URL)) {
        return primaryPromise
      }
      return Promise.resolve(new Response(JSON.stringify({ channels: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }))
    }) as typeof fetch

    const tvRequest = getTVChannels()
    await vi.waitFor(() => expect(requestedUrls).toHaveLength(1))
    expect(requestedUrls[0]).toBe(`${DEFAULT_API_BASE_URL}/v1/tv`)

    // Reset custom mirror while primary request is still in flight.
    saveLocalSettings({ apiBaseUrl: undefined })
    expect(getApiBaseCandidates()).toEqual([DEFAULT_API_BASE_URL])

    // Primary responds with 503 -> must NOT fail over to revoked https://previous.example!
    resolvePrimary(new Response(JSON.stringify({ message: 'Service Unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json' }
    }))

    await expect(tvRequest).rejects.toThrow()
    expect(requestedUrls).toEqual([`${DEFAULT_API_BASE_URL}/v1/tv`])
    expect(requestedUrls.some(u => u.includes('previous.example'))).toBe(false)
  })

  it('does NOT fail over to previous mirror A after mirror was switched to mirror B while primary was awaiting 503', async () => {
    const mirrorA = 'https://mirror-a.example'
    const mirrorB = 'https://mirror-b.example'
    trustCustomApiOrigin(mirrorA)
    saveLocalSettings({ apiBaseUrl: mirrorA })
    setLastGoodApiBase(DEFAULT_API_BASE_URL)
    expect(getApiBaseCandidates()).toEqual([DEFAULT_API_BASE_URL, mirrorA])

    let resolvePrimary!: (res: Response) => void
    const primaryPromise = new Promise<Response>(resolve => {
      resolvePrimary = resolve
    })

    const requestedUrls: string[] = []
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.startsWith(DEFAULT_API_BASE_URL)) return primaryPromise
      return Promise.resolve(new Response(JSON.stringify({ channels: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }))
    }) as typeof fetch

    const tvRequest = getTVChannels()
    await vi.waitFor(() => expect(requestedUrls).toEqual([`${DEFAULT_API_BASE_URL}/v1/tv`]))

    // Replace mirror A with mirror B while request is in flight.
    trustCustomApiOrigin(mirrorB)
    saveLocalSettings({ apiBaseUrl: mirrorB })

    resolvePrimary(new Response('Service Unavailable', { status: 503 }))
    await expect(tvRequest).rejects.toThrow()

    expect(requestedUrls).toEqual([`${DEFAULT_API_BASE_URL}/v1/tv`])
    expect(requestedUrls.some(u => u.includes('mirror-a.example'))).toBe(false)
  })
})
