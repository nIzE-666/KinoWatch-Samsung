import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact'
import { I18nProvider } from '../src/i18n'
import {
  clearAllPlaybackProgress,
  clearTokens,
  getApiBaseUrl,
  getAuthSessionGeneration,
  getLocalPlaybackProgress,
  getLocalSettings,
  getTokens,
  normalizeApiBaseUrl,
  saveLocalPlaybackProgress,
  saveLocalSettings,
  saveTokens,
  trustCustomApiOrigin
} from '../src/storage'
import {
  cancelPendingMarkTime,
  createBookmarkFolder,
  forceRefreshTokens,
  getBookmarkFolders,
  getLastGoodApiBase,
  getTVChannels,
  isFailoverSafeRequest,
  markTime,
  pollForToken,
  refreshAccessToken,
  resetApiBaseState,
  setOnAuthError,
  toggleWatched,
  toggleWatchlist,
  voteItem
} from '../src/api/kinopub'
import { invalidateCache } from '../src/api/cache'
import { SettingsScreen } from '../src/screens/SettingsScreen'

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
  const headers = new Headers({ 'content-type': 'application/json' })
  return {
    ok: status >= 200 && status < 300,
    status,
    url: init.url ?? '',
    headers,
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response
}

describe('Wave 1 P0 #01-#04 regressions: auth isolation, markTime ownership, mirror trust, failover idempotency', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    invalidateCache()
    resetApiBaseState()
    setOnAuthError(null)
    cancelPendingMarkTime()
  })

  afterEach(() => {
    cleanup()
    setOnAuthError(null)
    cancelPendingMarkTime()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('#01 Auth session generation isolation', () => {
    it('prevents stale refresh from account A from overwriting account B tokens after logout + re-login', async () => {
      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 60_000 },
        { newSession: true }
      )

      const deferredRefreshA = createDeferred<Response>()
      const fetchMock = vi.fn(() => deferredRefreshA.promise)
      vi.stubGlobal('fetch', fetchMock)

      const refreshPromiseA = forceRefreshTokens('refresh-A')
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

      // Account A logs out and Account B signs in while A's refresh HTTP call is genuinely in flight.
      clearTokens()
      saveTokens(
        { access: 'access-B', refresh: 'refresh-B', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )

      deferredRefreshA.resolve(
        jsonResponse({ access_token: 'access-A2', refresh_token: 'refresh-A2', expires_in: 3600 })
      )

      await expect(refreshPromiseA).rejects.toThrow(/invalidated|superseded|expired/i)
      expect(getTokens()).toMatchObject({ access: 'access-B', refresh: 'refresh-B' })
    })

    it('prevents stale refresh from resurrecting tokens after logout without re-login', async () => {
      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 60_000 },
        { newSession: true }
      )

      const deferredRefresh = createDeferred<Response>()
      const fetchMock = vi.fn(() => deferredRefresh.promise)
      vi.stubGlobal('fetch', fetchMock)

      const refreshPromise = forceRefreshTokens('refresh-A')
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      clearTokens()
      expect(getTokens()).toBeNull()

      deferredRefresh.resolve(
        jsonResponse({ access_token: 'access-A2', refresh_token: 'refresh-A2', expires_in: 3600 })
      )

      await expect(refreshPromise).rejects.toThrow(/invalidated|superseded|expired/i)
      expect(getTokens()).toBeNull()
    })

    it('prevents a late 401 from account A from retrying with account B Bearer token or logging out account B', async () => {
      const onAuthError = vi.fn()
      setOnAuthError(onAuthError)

      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )

      const deferredCallA = createDeferred<Response>()
      const fetchMock = vi.fn(() => deferredCallA.promise)
      vi.stubGlobal('fetch', fetchMock)

      const reqA = getBookmarkFolders()
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

      // Switch to account B while account A's HTTP call is in flight (before 401 arrives).
      clearTokens()
      saveTokens(
        { access: 'access-B', refresh: 'refresh-B', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )

      deferredCallA.resolve(jsonResponse({ message: 'Unauthorized' }, { status: 401 }))

      await expect(reqA).rejects.toThrow()
      // Only the original request for A was dispatched — no refresh and no retry under B's token.
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(onAuthError).not.toHaveBeenCalled()
      expect(getTokens()).toMatchObject({ access: 'access-B', refresh: 'refresh-B' })
    })
  })

  describe('#02 markTime queue and playback progress account isolation', () => {
    it('drops queued markTime entries on logout so account B never receives account A progress', async () => {
      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )

      const firstMark = createDeferred<Response>()
      const dispatchedCalls: Array<{ url: string; auth: string | null }> = []
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        dispatchedCalls.push({ url, auth: headers.get('Authorization') })
        if (dispatchedCalls.length === 1) return firstMark.promise
        return Promise.resolve(jsonResponse({ status: 200 }))
      })
      vi.stubGlobal('fetch', fetchMock)

      // Queue two distinct markTime targets under account A.
      const p1 = markTime({ id: 101, time: 120, video: 1, season: 1 })
      const p2 = markTime({ id: 202, time: 240, video: 2, season: 1 })
      await waitFor(() => expect(dispatchedCalls).toHaveLength(1))

      // Logout account A and login account B while p1 is still in flight and p2 is queued.
      const genBeforeLogout = getAuthSessionGeneration()
      cancelPendingMarkTime()
      clearTokens()
      clearAllPlaybackProgress()
      saveTokens(
        { access: 'access-B', refresh: 'refresh-B', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )
      expect(getAuthSessionGeneration()).toBeGreaterThan(genBeforeLogout)

      // Complete p1 — p2 MUST resolve cleanly without dispatching under account B's Bearer token!
      firstMark.resolve(jsonResponse({ status: 200 }))
      await Promise.all([p1, p2])

      expect(dispatchedCalls).toHaveLength(1)
      expect(dispatchedCalls[0].auth).toBe('Bearer access-A')
      expect(getLocalPlaybackProgress(101, 1, 1)).toBe(0)
      expect(getLocalPlaybackProgress(202, 2, 1)).toBe(0)
    })

    it('prevents stale session generation from writing local playback progress after logout', () => {
      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )
      const sessionGen = getAuthSessionGeneration()
      cancelPendingMarkTime()
      clearTokens()
      clearAllPlaybackProgress()

      // Guard pattern used by player cleanup/flush: check generation before saving.
      if (sessionGen === getAuthSessionGeneration()) {
        saveLocalPlaybackProgress(101, 300, 1, 1)
      }
      expect(getLocalPlaybackProgress(101, 1, 1)).toBe(0)
    })
  })

  describe('#03 HTTPS-only trusted API mirrors & OAuth origin guard', () => {
    it('rejects non-HTTPS, userinfo, query/hash mirror URLs on save and purges tampered localStorage on read', () => {
      expect(normalizeApiBaseUrl('http://evil.example')).toBeUndefined()
      expect(normalizeApiBaseUrl('https://user:pass@mirror.example')).toBeUndefined()
      expect(normalizeApiBaseUrl('https://:@mirror.example')).toBeUndefined()
      expect(normalizeApiBaseUrl('https://mirror.example/api?foo=1')).toBeUndefined()
      expect(normalizeApiBaseUrl('https://mirror.example/api#frag')).toBeUndefined()
      expect(normalizeApiBaseUrl('https://mirror.example/')).toBe('https://mirror.example')

      // Tamper localStorage directly with insecure http:// and userinfo values.
      localStorage.setItem('kpuppy_settings', JSON.stringify({ apiBaseUrl: 'http://evil.example' }))
      localStorage.setItem('kpuppy_last_good_api_base', 'https://user:pass@evil.example')

      expect(getApiBaseUrl()).toBeUndefined()
      expect(getLocalSettings().apiBaseUrl).toBeUndefined()
      expect(getLastGoodApiBase()).toBeNull()
      expect(localStorage.getItem('kpuppy_last_good_api_base')).toBeNull()
    })

    it('requires explicit confirmation displaying exact origin before saving a custom HTTPS mirror in SettingsScreen', async () => {
      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse({
        device: {
          id: 1,
          settings: {
            support4k: 1,
            supportHevc: 0,
            supportHdr: 0,
            supportSsl: 1,
            mixedPlaylist: 0,
            serverLocation: [{ id: 1, label: 'NL', selected: 1 }],
            streamingType: [{ id: 1, label: 'hls', selected: 1 }]
          }
        }
      }))))

      render(
        <I18nProvider>
          <SettingsScreen isActive onBack={() => {}} />
        </I18nProvider>
      )

      await waitFor(() => expect(screen.getByText('API Mirror')).toBeDefined())
      fireEvent.click(screen.getByText('API Mirror'))

      const input = document.querySelector('.settings-mirror-input') as HTMLInputElement
      expect(input).not.toBeNull()

      // Step 1: insecure HTTP mirror is rejected immediately and never persisted.
      fireEvent.input(input, { target: { value: 'http://insecure.mirror.test' } })
      fireEvent.click(screen.getByText('Save mirror'))
      expect(getApiBaseUrl()).toBeUndefined()

      // Step 2: custom HTTPS mirror requires explicit trust confirmation showing exact origin.
      fireEvent.input(input, { target: { value: 'https://custom.mirror.example/v1' } })
      fireEvent.click(screen.getByText('Save mirror'))
      expect(getApiBaseUrl()).toBeUndefined()

      const warning = await waitFor(() => {
        const el = document.querySelector('.settings-mirror-warning')
        expect(el).not.toBeNull()
        return el!
      })
      expect(warning.textContent).toContain('https://custom.mirror.example')

      // Confirm trusting the custom mirror -> now saved cleanly (preserving path prefix).
      fireEvent.click(screen.getByText('Trust & save'))
      expect(getApiBaseUrl()).toBe('https://custom.mirror.example/v1')
    })

    it('guards OAuth refreshAccessToken and pollForToken with redirect:error and rejects cross-origin response URLs', async () => {
      const seenInits: RequestInit[] = []
      vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init) seenInits.push(init)
        return Promise.resolve(
          jsonResponse(
            { access_token: 'stolen', refresh_token: 'stolen-r', expires_in: 3600 },
            { status: 200, url: 'https://attacker.evil/oauth2/device' }
          )
        )
      }))

      await expect(refreshAccessToken('refresh-1')).rejects.toThrow(/untrusted|origin/i)
      await expect(pollForToken('dev-code-1')).rejects.toThrow(/untrusted|origin/i)
      expect(seenInits.every(init => init.redirect === 'error')).toBe(true)
    })
  })

  describe('#04 Non-idempotent API mutations never fail over to backup mirror', () => {
    it('classifies mutating GET and POST endpoints as non-failover-safe while keeping read-only GET failover-safe', () => {
      expect(isFailoverSafeRequest('v1/items')).toBe(true)
      expect(isFailoverSafeRequest('v1/tv')).toBe(true)
      expect(isFailoverSafeRequest('v1/watching/toggle?id=1')).toBe(false)
      expect(isFailoverSafeRequest('v1/watching/togglewatchlist?id=1')).toBe(false)
      expect(isFailoverSafeRequest('v1/watching/marktime?id=1&time=10')).toBe(false)
      expect(isFailoverSafeRequest('v1/items/vote?id=1&like=1')).toBe(false)
      expect(isFailoverSafeRequest('v1/bookmarks/create', { method: 'POST' })).toBe(false)
      expect(isFailoverSafeRequest('v1/device/unlink', { method: 'POST' })).toBe(false)
      expect(isFailoverSafeRequest('oauth2/device', { method: 'POST' })).toBe(false)
    })

    it('executes toggleWatched, toggleWatchlist, voteItem, and createBookmarkFolder only once on 503 while read-only GET fails over', async () => {
      saveTokens(
        { access: 'access-A', refresh: 'refresh-A', expiresAt: Date.now() + 3_600_000 },
        { newSession: true }
      )
      // Configure a trusted custom primary mirror so failover candidates = [custom, default].
      trustCustomApiOrigin('https://primary-mirror.example')
      saveLocalSettings({ apiBaseUrl: 'https://primary-mirror.example' })

      const requestedUrls: string[] = []
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        requestedUrls.push(url)
        if (url.startsWith('https://primary-mirror.example')) {
          return Promise.resolve(jsonResponse({ error: 'temporary' }, { status: 503 }))
        }
        return Promise.resolve(jsonResponse({ channels: [{ id: 1, title: 'Ch1', stream: 'https://cdn.test/1.m3u8' }] }))
      }))

      await expect(toggleWatched({ id: 10 })).rejects.toThrow()
      expect(requestedUrls).toHaveLength(1)

      requestedUrls.length = 0
      await expect(toggleWatchlist(10)).rejects.toThrow()
      expect(requestedUrls).toHaveLength(1)

      requestedUrls.length = 0
      await expect(voteItem(10, true)).rejects.toThrow()
      expect(requestedUrls).toHaveLength(1)

      requestedUrls.length = 0
      await expect(createBookmarkFolder('Favorites')).rejects.toThrow()
      expect(requestedUrls).toHaveLength(1)

      // Read-only GET (getTVChannels) STILL fails over cleanly to backup mirror!
      requestedUrls.length = 0
      const channels = await getTVChannels({ refresh: true })
      expect(channels).toHaveLength(1)
      expect(requestedUrls).toHaveLength(2)
      expect(requestedUrls[0]).toContain('primary-mirror.example')
      expect(requestedUrls[1]).toContain('api.service-kp.com')
    })
  })
})
