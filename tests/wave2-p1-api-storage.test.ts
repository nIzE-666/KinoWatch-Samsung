import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  ApiError,
  isAuthFailure,
  getItems,
  searchItems,
  getMediaLinks,
  getTVChannels,
  getWatchingProgress,
  toggleWatched,
  clearHistoryForItem,
  clearHistoryForSeason,
  clearHistoryForMedia,
  markTime,
  flushPendingMarkTime,
  cancelPendingMarkTime,
  requestDeviceCode,
  pollForToken,
  refreshAccessToken,
  getLastGoodApiBase,
  resetApiBaseState,
  updateDeviceSettings,
  getDeviceInfo
} from '../src/api/kinopub'
import { invalidateCache, withInflight, getCached } from '../src/api/cache'
import {
  saveTokens,
  getTokens,
  clearTokens,
  saveLocalSettings,
  trustCustomApiOrigin,
  revokeTrustedCustomApiOrigin,
  saveLocalPlaybackProgress,
  getLocalPlaybackProgress,
  clearPlaybackProgressForVideo,
  clearPlaybackProgressForSeason,
  clearPlaybackProgressForItem,
  clearAllPlaybackProgress,
  getDurablePendingMarkTimes,
  clearAllDurablePendingMarkTimes,
  isTokenStorageFallbackActive,
  saveAudioPreference,
  getSavedAudioPreference
} from '../src/storage'
import { measureServerSpeed, findFastestSpeedtestResult, runSpeedtest } from '../src/api/speedtest'

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders }
  })
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' }
  })
}

function seedValidTokens() {
  saveTokens({
    access: 'access-tok-1',
    refresh: 'refresh-tok-1',
    expiresAt: Date.now() + 3600_000
  })
}

describe('Wave 2 P1 (#26-#34, #37, #51): API, Cache, Progress, OAuth, Storage & Speedtest', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    clearTokens()
    clearAllPlaybackProgress()
    clearAllDurablePendingMarkTimes()
    cancelPendingMarkTime()
    invalidateCache()
    resetApiBaseState()
    revokeTrustedCustomApiOrigin()
    seedValidTokens()
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.useRealTimers()
    cancelPendingMarkTime()
    invalidateCache()
  })

  describe('#26 body timeouts & shared inflight abort isolation', () => {
    it('aborts hung response.json() body read on timeout and cancels response body', async () => {
      vi.useFakeTimers()
      const cancelSpy = vi.fn().mockResolvedValue(undefined)
      let rejectJson!: (err: unknown) => void

      global.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const signal = init?.signal
        const fakeResponse = {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: { cancel: cancelSpy },
          json: () => new Promise((_resolve, reject) => {
            rejectJson = reject
            signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
            })
          })
        } as unknown as Response
        return Promise.resolve(fakeResponse)
      })

      const promise = getDeviceInfo({ timeoutMs: 1200 })
      const rejection = expect(promise).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(1300)
      await rejection
      expect(cancelSpy).toHaveBeenCalled()
      expect(typeof rejectJson).toBe('function')
    })

    it('isolates subscriber abort in withInflight without cancelling shared transport until last subscriber aborts', async () => {
      let transportAborted = false
      let resolveTransport!: (v: string) => void

      const factory = vi.fn((_isCurrent: () => boolean, signal?: AbortSignal) => new Promise<string>((resolve, reject) => {
        resolveTransport = resolve
        signal?.addEventListener('abort', () => {
          transportAborted = true
          reject(new DOMException('Transport aborted', 'AbortError'))
        })
      }))

      const acA = new AbortController()
      const acB = new AbortController()

      const pA = withInflight('shared:key', factory, { signal: acA.signal })
      const pB = withInflight('shared:key', factory, { signal: acB.signal })
      expect(factory).toHaveBeenCalledTimes(1)

      // Abort subscriber A only -> A rejects with AbortError, transport stays active, B still succeeds!
      acA.abort()
      await expect(pA).rejects.toMatchObject({ name: 'AbortError' })
      expect(transportAborted).toBe(false)

      resolveTransport('ok-payload')
      await expect(pB).resolves.toBe('ok-payload')
      expect(transportAborted).toBe(false)

      // When ALL subscribers abort, transport IS aborted!
      let transport2Aborted = false
      const factory2 = vi.fn((_isCurrent: () => boolean, signal?: AbortSignal) => new Promise<string>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          transport2Aborted = true
          reject(new DOMException('Transport aborted', 'AbortError'))
        })
      }))
      const ac1 = new AbortController()
      const ac2 = new AbortController()
      const q1 = withInflight('shared:key2', factory2, { signal: ac1.signal })
      const q2 = withInflight('shared:key2', factory2, { signal: ac2.signal })
      ac1.abort()
      await expect(q1).rejects.toMatchObject({ name: 'AbortError' })
      expect(transport2Aborted).toBe(false)
      ac2.abort()
      await expect(q2).rejects.toMatchObject({ name: 'AbortError' })
      expect(transport2Aborted).toBe(true)
    })

    it('subscriber abort on getMediaLinks rejects only that caller while peer caller receives fresh links', async () => {
      let resolveFetch!: (res: Response) => void
      let fetchSignal: AbortSignal | undefined
      global.fetch = vi.fn((_url: string, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined
        return new Promise<Response>(resolve => { resolveFetch = resolve })
      })

      const acA = new AbortController()
      const acB = new AbortController()
      const callA = getMediaLinks(555, { signal: acA.signal })
      const callB = getMediaLinks(555, { signal: acB.signal })
      await Promise.resolve()
      await Promise.resolve()
      expect(global.fetch).toHaveBeenCalledTimes(1)

      acA.abort()
      await expect(callA).rejects.toMatchObject({ name: 'AbortError' })
      expect(fetchSignal?.aborted).toBe(false)

      resolveFetch(jsonResponse({
        files: [{ quality: '1080p', url: { hls: 'https://cdn.test/555.m3u8' } }],
        subtitles: []
      }))
      const links = await callB
      expect(links.files[0].url.hls).toBe('https://cdn.test/555.m3u8')
    })
  })

  describe('#27 prevent stale normal read from overwriting newer refresh result', () => {
    it('keeps fresh media-links in cache when refresh finishes before late ordinary read', async () => {
      let resolveOld!: (res: Response) => void
      let resolveFresh!: (res: Response) => void
      let callCount = 0

      global.fetch = vi.fn(() => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>(resolve => { resolveOld = resolve })
        }
        return new Promise<Response>(resolve => { resolveFresh = resolve })
      })

      const normalRead = getMediaLinks(777)
      const refreshRead = getMediaLinks(777, { refresh: true })
      await Promise.resolve()
      await Promise.resolve()
      expect(callCount).toBe(2)

      // A third non-refresh read while refresh is active joins the active refresh instead of spawning a 3rd fetch!
      const joiningRead = getMediaLinks(777)
      await Promise.resolve()
      expect(callCount).toBe(2)

      // Refresh resolves FIRST with fresh URL
      resolveFresh(jsonResponse({
        files: [{ quality: '1080p', url: { hls: 'https://cdn.test/fresh.m3u8' } }],
        subtitles: []
      }))
      const freshResult = await refreshRead
      const joinedResult = await joiningRead
      expect(freshResult.files[0].url.hls).toBe('https://cdn.test/fresh.m3u8')
      expect(joinedResult.files[0].url.hls).toBe('https://cdn.test/fresh.m3u8')

      // Late ordinary response resolves SECOND with old URL — MUST NOT overwrite fresh cache!
      resolveOld(jsonResponse({
        files: [{ quality: '1080p', url: { hls: 'https://cdn.test/old.m3u8' } }],
        subtitles: []
      }))
      await normalRead

      // Subsequent read must serve fresh from cache without another network request
      const cached = await getMediaLinks(777)
      expect(cached.files[0].url.hls).toBe('https://cdn.test/fresh.m3u8')
      expect(callCount).toBe(2)
    })

    it('keeps fresh TV channels in cache when refresh finishes before late ordinary read', async () => {
      let resolveOld!: (res: Response) => void
      let resolveFresh!: (res: Response) => void
      let callCount = 0

      global.fetch = vi.fn(() => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>(resolve => { resolveOld = resolve })
        }
        return new Promise<Response>(resolve => { resolveFresh = resolve })
      })

      const normalRead = getTVChannels()
      const refreshRead = getTVChannels({ refresh: true })
      await Promise.resolve()
      await Promise.resolve()
      expect(callCount).toBe(2)

      resolveFresh(jsonResponse({
        channels: [{ id: 1, title: 'Fresh TV', name: 'fresh', stream: 'https://edge/fresh.m3u8' }]
      }))
      const fresh = await refreshRead
      expect(fresh[0].url).toBe('https://edge/fresh.m3u8')

      resolveOld(jsonResponse({
        channels: [{ id: 1, title: 'Old TV', name: 'old', stream: 'https://edge/old.m3u8' }]
      }))
      await normalRead

      const after = await getTVChannels()
      expect(after[0].url).toBe('https://edge/fresh.m3u8')
      expect(callCount).toBe(2)
    })
  })

  describe('#28 canonical field-named cache/inflight keys', () => {
    it('never collides genre=5 with country=5 in getItems', async () => {
      const urls: string[] = []
      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        urls.push(url)
        const isGenre = url.includes('genre=5')
        return jsonResponse({
          items: [{ id: isGenre ? 101 : 202, title: isGenre ? 'Genre 5 Movie' : 'Country 5 Movie', type: 'movie', year: 2024 }],
          pagination: { current: 1, total: 1, total_items: 1, perpage: 48 }
        })
      })

      const byGenre = await getItems({ type: 'movie', genre: 5 })
      const byCountry = await getItems({ type: 'movie', country: 5 })

      expect(urls).toHaveLength(2)
      expect(urls[0]).toContain('genre=5')
      expect(urls[1]).toContain('country=5')
      expect(byGenre.items[0].id).toBe(101)
      expect(byCountry.items[0].id).toBe(202)
    })

    it('uses distinct encoded keys for searchItems across field/type/query variations', async () => {
      const urls: string[] = []
      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        urls.push(url)
        return jsonResponse({
          items: [{ id: urls.length, title: `Res ${urls.length}`, type: 'movie', year: 2024 }],
          pagination: { current: 1, total: 1, total_items: 1, perpage: 48 }
        })
      })

      const r1 = await searchItems({ q: 'a:b', field: 'actor' })
      const r2 = await searchItems({ q: 'a:b', field: 'director' })
      expect(urls).toHaveLength(2)
      expect(r1.items[0].id).toBe(1)
      expect(r2.items[0].id).toBe(2)
    })
  })

  describe('#29 exact season/episode matching in getWatchingProgress', () => {
    it('returns null for S2E3 when server response only contains S1E3 (never falls back to seasons[0])', async () => {
      global.fetch = vi.fn().mockResolvedValue(jsonResponse({
        item: {
          seasons: [
            {
              number: 1,
              episodes: [
                { number: 3, time: 42, status: 0 }
              ]
            }
          ]
        }
      }))

      const progress = await getWatchingProgress(99, 3, 2)
      expect(progress).toBeNull()
    })

    it('supports season=0 specials and exact flat movie video matching without falling back to videos[0]', async () => {
      global.fetch = vi.fn()
        .mockResolvedValueOnce(jsonResponse({
          item: {
            seasons: [
              { number: 0, episodes: [{ number: 1, time: 185, status: 0 }] },
              { number: 1, episodes: [{ number: 1, time: 999, status: 1 }] }
            ]
          }
        }))
        .mockResolvedValueOnce(jsonResponse({
          item: {
            videos: [{ number: 1, time: 300, status: 0 }]
          }
        }))
        .mockResolvedValueOnce(jsonResponse({
          item: {
            videos: [
              { number: 1, time: 300, status: 0 },
              { number: 2, time: 777, status: 0 }
            ]
          }
        }))

      const special = await getWatchingProgress(100, 1, 0)
      expect(special).toEqual({ time: 185, status: 0 })

      const missingVersion = await getWatchingProgress(101, 2, undefined)
      expect(missingVersion).toBeNull()

      const exactVersion = await getWatchingProgress(102, 2, undefined)
      expect(exactVersion).toEqual({ time: 777, status: 0 })
    })
  })

  describe('#30 clear local progress & pending markTime on watch-reset / history clearing', () => {
    it('clears local 90s progress after toggleWatched reset to 0 and scopes video/season/item clears cleanly', async () => {
      saveLocalPlaybackProgress(500, 90, 2, 1)
      saveLocalPlaybackProgress(500, 120, 3, 1)
      saveLocalPlaybackProgress(500, 240, 1, 2)
      saveLocalPlaybackProgress(600, 300, 1, 1)

      global.fetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ status: 200 })))
      await toggleWatched({ id: 500, season: 1, video: 2, status: 0 })

      expect(getLocalPlaybackProgress(500, 2, 1)).toBe(0)
      expect(getLocalPlaybackProgress(500, 3, 1)).toBe(120)
      expect(getLocalPlaybackProgress(500, 1, 2)).toBe(240)

      clearPlaybackProgressForSeason(500, 1)
      expect(getLocalPlaybackProgress(500, 3, 1)).toBe(0)
      expect(getLocalPlaybackProgress(500, 1, 2)).toBe(240)

      clearPlaybackProgressForItem(500)
      expect(getLocalPlaybackProgress(500, 1, 2)).toBe(0)
      expect(getLocalPlaybackProgress(600, 1, 1)).toBe(300)

      clearPlaybackProgressForVideo(600, 1, 1)
      expect(getLocalPlaybackProgress(600, 1, 1)).toBe(0)
    })

    it('clears local progress and reconciles caches across clearHistoryForMedia, clearHistoryForSeason, clearHistoryForItem', async () => {
      saveLocalPlaybackProgress(700, 90, 2, 1)
      saveLocalPlaybackProgress(700, 150, 3, 1)
      global.fetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ status: 200 })))

      await clearHistoryForMedia(9001, { itemId: 700, season: 1, video: 2 })
      expect(getLocalPlaybackProgress(700, 2, 1)).toBe(0)
      expect(getLocalPlaybackProgress(700, 3, 1)).toBe(150)

      await clearHistoryForSeason(8001, { itemId: 700, season: 1 })
      expect(getLocalPlaybackProgress(700, 3, 1)).toBe(0)

      saveLocalPlaybackProgress(700, 45, 1, 2)
      await clearHistoryForItem(700)
      expect(getLocalPlaybackProgress(700, 1, 2)).toBe(0)
    })
  })

  describe('#31 durable pending markTime retry & scoped list invalidation', () => {
    it('persists unconfirmed markTime on transient failure and delivers it via flushPendingMarkTime without wiping unrelated catalog cache', async () => {
      // Seed unrelated catalog cache entry
      global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
        items: [{ id: 1, title: 'Catalog Movie', type: 'movie', year: 2024 }],
        pagination: { current: 1, total: 1, total_items: 1, perpage: 48 }
      }))
      await getItems({ type: 'movie', page: 1 })
      expect(getCached('items:type=movie&page=1')).not.toBeNull()

      // Transient network error on markTime -> pending entry persists in storage!
      global.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Offline'))
      await markTime({ id: 88, time: 345, video: 1, season: 2 }).catch(() => {})
      const pending = getDurablePendingMarkTimes()
      expect(pending).toHaveLength(1)
      expect(pending[0]).toMatchObject({ id: 88, time: 345, video: 1, season: 2 })

      // Unrelated catalog cache entry must STILL be intact!
      expect(getCached('items:type=movie&page=1')).not.toBeNull()

      // Resume / next boot flush checks server progress (stale/older) then confirms markTime & clears pending record!
      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/v1/watching')) {
          return jsonResponse({ item: { seasons: [{ number: 2, episodes: [{ number: 1, time: 100, status: 0 }] }] } })
        }
        return jsonResponse({ status: 200 })
      })

      await flushPendingMarkTime()
      expect(getDurablePendingMarkTimes()).toHaveLength(0)
      expect(getCached('items:type=movie&page=1')).not.toBeNull()
    })
  })

  describe('#32 strict OAuth device activation validation', () => {
    it('rejects invalid device code payloads (empty fields or interval: 0)', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
        code: 'abc',
        user_code: '1234',
        verification_uri: 'https://kino.pub/device',
        expires_in: 300,
        interval: 0
      }))
      await expect(requestDeviceCode()).rejects.toBeInstanceOf(ApiError)

      global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({}))
      await expect(requestDeviceCode()).rejects.toBeInstanceOf(ApiError)
    })

    it('rejects 200 OK empty {} token response instead of treating undefined access token as authenticated', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({}))
      await expect(pollForToken('dev-code')).rejects.toBeInstanceOf(ApiError)
    })

    it('distinguishes authorization_pending, slow_down, and HTTP 429 Retry-After', async () => {
      global.fetch = vi.fn()
        .mockResolvedValueOnce(jsonResponse({ error: 'authorization_pending' }, 400))
        .mockResolvedValueOnce(jsonResponse({ error: 'slow_down' }, 400))
        .mockResolvedValueOnce(jsonResponse({ error: 'rate_limit' }, 429, { 'retry-after': '12' }))

      const directives: unknown[] = []
      expect(await pollForToken('code-1', d => directives.push(d))).toBeNull()
      expect(await pollForToken('code-1', d => directives.push(d))).toBeNull()
      expect(await pollForToken('code-1', d => directives.push(d))).toBeNull()
      expect(directives).toEqual([
        { kind: 'pending' },
        { kind: 'slow_down' },
        { kind: 'rate_limited', retryAfterMs: 12000 }
      ])
    })
  })

  describe('#33 distinguish OAuth token revocation from HTML/generic HTTP 400', () => {
    it('preserves tokens on HTML 400 from proxy/WAF while marking JSON invalid_grant as auth failure', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(htmlResponse('<html><body>400 Bad Request - WAF</body></html>', 400))
      let htmlErr: unknown
      try {
        await refreshAccessToken('refresh-tok-1')
      } catch (err) {
        htmlErr = err
      }
      expect(htmlErr).toBeInstanceOf(ApiError)
      expect(isAuthFailure(htmlErr)).toBe(false)
      expect(getTokens()?.refresh).toBe('refresh-tok-1')

      global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'invalid_grant' }, 400))
      let revokeErr: unknown
      try {
        await refreshAccessToken('refresh-tok-1')
      } catch (err) {
        revokeErr = err
      }
      expect(revokeErr).toBeInstanceOf(ApiError)
      expect(isAuthFailure(revokeErr)).toBe(true)
    })
  })

  describe('#34 verify JSON before saving lastGoodApiBase & failover on HTML 200', () => {
    it('does not persist lastGoodApiBase on HTML 200 and fails over to backup host on safe GET', async () => {
      saveLocalSettings({ apiBaseUrl: 'https://bad-mirror.example' })
      trustCustomApiOrigin('https://bad-mirror.example')
      const requested: string[] = []
      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        requested.push(url)
        if (url.startsWith('https://bad-mirror.example')) {
          return htmlResponse('<!doctype html><html><body>Captive Portal</body></html>', 200)
        }
        return jsonResponse({
          items: [{ id: 1, title: 'Recovered', type: 'movie', year: 2024 }],
          pagination: { current: 1, total: 1, total_items: 1, perpage: 48 }
        })
      })

      const result = await getItems({ type: 'movie', page: 1 })
      expect(result.items[0].title).toBe('Recovered')
      expect(requested.length).toBeGreaterThanOrEqual(2)
      expect(getLastGoodApiBase()).not.toBe('https://bad-mirror.example')
      expect(getLastGoodApiBase()).toBe('https://api.service-kp.com')
    })

    it('handles empty 200/204 responses cleanly in updateDeviceSettings (#35 API)', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
      await expect(updateDeviceSettings(1, { support4k: true })).resolves.toBeUndefined()
    })
  })

  describe('#37 resilient localStorage quota recovery & in-memory token fallback', () => {
    it('evicts recoverable non-auth caches and retries saveTokens on QuotaExceededError', () => {
      localStorage.setItem('kpuppy_tvmaze_cache', JSON.stringify({ huge: 'x'.repeat(200) }))
      localStorage.setItem('kpuppy_introdb_cache', JSON.stringify({ huge: 'y'.repeat(200) }))

      const origSetItem = Storage.prototype.setItem
      let threwOnce = false
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === 'kpuppy_tokens' && !threwOnce) {
          threwOnce = true
          throw new DOMException('Quota exceeded', 'QuotaExceededError')
        }
        return origSetItem.call(this, key, value)
      })

      const saved = saveTokens({ access: 'new-acc', refresh: 'new-ref', expiresAt: Date.now() + 3600_000 })
      expect(saved).toBe(true)
      expect(localStorage.getItem('kpuppy_tvmaze_cache')).toBeNull()
      expect(localStorage.getItem('kpuppy_introdb_cache')).toBeNull()
      expect(getTokens()?.access).toBe('new-acc')
      expect(isTokenStorageFallbackActive()).toBe(false)
    })

    it('falls back to explicit in-memory tokens when localStorage remains unwritable and rolls back orphaned preference keys', () => {
      const origSetItem = Storage.prototype.setItem
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === 'kpuppy_tokens' || key === 'kpuppy_audio_index') {
          throw new DOMException('Storage full', 'QuotaExceededError')
        }
        return origSetItem.call(this, key, value)
      })

      const saved = saveTokens({ access: 'mem-acc', refresh: 'mem-ref', expiresAt: Date.now() + 3600_000 })
      expect(saved).toBe(false)
      expect(isTokenStorageFallbackActive()).toBe(true)
      expect(getTokens()?.access).toBe('mem-acc')

      // Preference write where index update fails must roll back the orphaned per-item key!
      const prefSaved = saveAudioPreference(4242, { id: 1, lang: 'rus', type: { title: 'Dub' }, author: null })
      expect(prefSaved).toBe(false)
      expect(localStorage.getItem('kpuppy_audio_4242')).toBeNull()
      expect(getSavedAudioPreference(4242)).toBeNull()
    })
  })

  describe('#51 speedtest rejects tiny / HTML 200 responses on normal EOF', () => {
    it('rejects a 16 KiB text/html 200 response and falls through to the next candidate host', async () => {
      let nowValue = 100
      vi.spyOn(performance, 'now').mockImplementation(() => nowValue)
      const urls: string[] = []

      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        urls.push(url)
        nowValue += 10
        if (url.includes('ams-static-01')) {
          const stub = new Uint8Array(16 * 1024)
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
            body: { cancel: vi.fn().mockResolvedValue(undefined) },
            arrayBuffer: async () => stub.buffer
          } as unknown as Response
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/octet-stream' }),
          body: null,
          arrayBuffer: async () => {
            nowValue += 250
            return new ArrayBuffer(1_000_000)
          }
        } as unknown as Response
      })

      const result = await measureServerSpeed({ id: 1, label: 'Netherlands', selected: 0 })
      expect(urls).toHaveLength(2)
      expect(urls[0]).toContain('ams-static-01')
      expect(urls[1]).toContain('ams-static-02')
      expect(result.status).toBe('done')
      expect(result.host).toBe('speed.ams-static-02.cdntogo.net')
      expect(result.speedMbps).toBe(32)
    })

    it('rejects < 64 KiB binary response and HTML body without headers on normal EOF so it is never selected as fastest', async () => {
      let nowValue = 100
      vi.spyOn(performance, 'now').mockImplementation(() => nowValue)

      global.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        nowValue += 1
        if (url.includes('ams-static')) {
          // 16 KiB tiny HTML payload WITHOUT content-type header
          const htmlBytes = new TextEncoder().encode(`<!doctype html><html><body>${'x'.repeat(16_000)}</body></html>`)
          return {
            ok: true,
            status: 200,
            body: null,
            arrayBuffer: async () => htmlBytes.buffer.slice(htmlBytes.byteOffset, htmlBytes.byteOffset + htmlBytes.byteLength)
          } as unknown as Response
        }
        if (/fra-static|ger-static|de-static/.test(url)) {
          // Tiny 16 KiB binary payload (< 64 KiB SPEEDTEST_MIN_BYTES) across all DE nodes
          return {
            ok: true,
            status: 200,
            body: null,
            arrayBuffer: async () => new ArrayBuffer(16_384)
          } as unknown as Response
        }
        // Real 1 MB binary payload on RU
        return {
          ok: true,
          status: 200,
          body: null,
          arrayBuffer: async () => {
            nowValue += 200
            return new ArrayBuffer(1_000_000)
          }
        } as unknown as Response
      })

      const results = await runSpeedtest([
        { id: 1, label: 'Netherlands', selected: 0 },
        { id: 2, label: 'Germany', selected: 0 },
        { id: 3, label: 'Russia', selected: 0 }
      ])
      expect(results[0].status).toBe('error')
      expect(results[1].status).toBe('error')
      expect(results[2].status).toBe('done')
      expect(findFastestSpeedtestResult(results)?.serverId).toBe(3)
    })
  })
})
