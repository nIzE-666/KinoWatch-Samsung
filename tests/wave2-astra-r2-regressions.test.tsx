import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { SettingsScreen } from '../src/screens/SettingsScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import { App } from '../src/app'
import {
  ApiError,
  getHistory,
  getBookmarkFolders,
  getBookmarkItems,
  getTVChannels,
  getMediaLinks,
  getDeviceInfo,
  markTime,
  toggleWatched,
  clearHistoryForItem,
  clearHistoryForSeason,
  getCurrentAuthOwnerTag,
  getLastGoodApiBase,
  resetApiBaseState,
  cancelPendingMarkTime
} from '../src/api/kinopub'
import { invalidateCache } from '../src/api/cache'
import {
  saveTokens,
  clearTokens,
  saveLocalSettings,
  trustCustomApiOrigin,
  saveLocalPlaybackProgress,
  getLocalPlaybackProgress,
  getDurablePendingMarkTimes,
  saveDurablePendingMarkTime
} from '../src/storage'
import { mergeResumeTime, WatchingStatus } from '../src/utils/watching'
import { clearDeviceDefaultsApplied } from '../src/preferredDefaults'
import * as tizenPlatform from '../src/platform/tizen'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  })
}

function renderWithI18n(ui: preact.ComponentChild) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

describe('Astra Wave 2 Round 2 Regressions (#1-#6)', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    invalidateCache()
    resetApiBaseState()
    cancelPendingMarkTime()
    clearDeviceDefaultsApplied()
    saveTokens({
      access: 'token-r2',
      refresh: 'refresh-r2',
      expiresAt: Date.now() + 3_600_000
    }, { newSession: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    global.fetch = originalFetch
    cancelPendingMarkTime()
    invalidateCache()
    resetApiBaseState()
    clearDeviceDefaultsApplied()
    localStorage.clear()
  })

  it('#1 (#30-#31): clearHistoryForSeason, toggleWatched(season), and clearHistoryForItem delete older keys per-key and dispatch newer markTime(150) right after confirmation', async () => {
    const runScenario = async (
      kind: 'season-clear' | 'season-toggle' | 'item-clear'
    ) => {
      localStorage.clear()
      invalidateCache()
      cancelPendingMarkTime()
      saveTokens({
        access: 'token-r2',
        refresh: 'refresh-r2',
        expiresAt: Date.now() + 3_600_000
      }, { newSession: true })
      const ownerTag = getCurrentAuthOwnerTag()

      // Seed item 55: S2E3 = 90s, S2E4 = 25s, S1E1 = 60s
      saveLocalPlaybackProgress(55, 90, 3, 2)
      saveLocalPlaybackProgress(55, 25, 4, 2)
      saveLocalPlaybackProgress(55, 60, 1, 1)
      saveDurablePendingMarkTime({
        id: 55,
        time: 90,
        season: 2,
        video: 3,
        revision: 1,
        writeId: 'seed-s2e3',
        updatedAt: Date.now() - 1000,
        ownerTag
      })

      let resolveReset!: (res: Response) => void
      const events: string[] = []
      const sentMarkTimes: string[] = []
      global.fetch = vi.fn().mockImplementation((url: string | URL) => {
        const u = String(url)
        if (
          u.includes('/v1/history/clear-for-season') ||
          u.includes('/v1/watching/toggle') ||
          u.includes('/v1/history/clear-for-item')
        ) {
          events.push('reset:start')
          return new Promise<Response>(resolve => {
            resolveReset = (res) => {
              events.push('reset:confirm')
              resolve(res)
            }
          })
        }
        if (u.includes('/v1/watching/marktime')) {
          events.push('marktime:send')
          sentMarkTimes.push(u)
          return Promise.resolve(new Response(null, { status: 204 }))
        }
        return Promise.resolve(new Response(null, { status: 204 }))
      })

      const resetPromise = kind === 'season-clear'
        ? clearHistoryForSeason(2002, { itemId: 55, season: 2 })
        : kind === 'season-toggle'
          ? toggleWatched({ id: 55, season: 2, status: 0 })
          : clearHistoryForItem(55)

      await waitFor(() => expect(resolveReset).toBeTypeOf('function'))

      // Newer write for S2E4 = 150s arrives while reset is in flight
      const markPromise = markTime({ id: 55, season: 2, video: 4, time: 150 })
      expect(sentMarkTimes).toEqual([])

      // Confirm reset on server -> both promises settle AFTER S2E4=150s is dispatched!
      resolveReset(new Response(null, { status: 204 }))
      await Promise.all([resetPromise, markPromise])

      // Older S2E3 = 90s MUST be deleted (never resurrect via mergeResumeTime)
      expect(getLocalPlaybackProgress(55, 3, 2)).toBe(0)
      expect(mergeResumeTime({ time: 0, status: WatchingStatus.Unwatched }, getLocalPlaybackProgress(55, 3, 2))).toBe(0)

      // Newer S2E4 = 150s MUST be preserved
      expect(getLocalPlaybackProgress(55, 4, 2)).toBe(150)

      // Season S2 clear/toggle MUST NOT touch S1E1 (60s); item clear MUST delete old S1E1 (0s)
      if (kind === 'item-clear') {
        expect(getLocalPlaybackProgress(55, 1, 1)).toBe(0)
      } else {
        expect(getLocalPlaybackProgress(55, 1, 1)).toBe(60)
      }

      // Newer markTime(150) MUST have been dispatched AFTER reset confirmation and cleared from durable queue
      expect(events).toEqual(['reset:start', 'reset:confirm', 'marktime:send'])
      expect(sentMarkTimes).toHaveLength(1)
      expect(sentMarkTimes[0]).toContain('id=55')
      expect(sentMarkTimes[0]).toContain('time=150')
      expect(sentMarkTimes[0]).toContain('video=4')
      expect(sentMarkTimes[0]).toContain('season=2')
      expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(0)
    }

    await runScenario('season-clear')
    await runScenario('season-toggle')
    await runScenario('item-clear')

    // On 503 failure of clear, earlier durable S2E3=90s stays preserved AND deferred S2E4=150s still dispatches cleanly
    localStorage.clear()
    invalidateCache()
    cancelPendingMarkTime()
    saveTokens({
      access: 'token-r2',
      refresh: 'refresh-r2',
      expiresAt: Date.now() + 3_600_000
    }, { newSession: true })
    const ownerTag = getCurrentAuthOwnerTag()
    saveLocalPlaybackProgress(55, 90, 3, 2)
    saveDurablePendingMarkTime({
      id: 55,
      time: 90,
      season: 2,
      video: 3,
      revision: 1,
      writeId: 'seed-503',
      updatedAt: Date.now() - 1000,
      ownerTag
    })

    let resolveClear503!: (res: Response) => void
    const markTimesAfter503: string[] = []
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/history/clear-for-season')) {
        return new Promise<Response>(resolve => { resolveClear503 = resolve })
      }
      if (u.includes('/v1/watching/marktime')) {
        markTimesAfter503.push(u)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    const clear503Promise = clearHistoryForSeason(2002, { itemId: 55, season: 2 })
    await waitFor(() => expect(resolveClear503).toBeTypeOf('function'))
    const mtAfter503 = markTime({ id: 55, season: 2, video: 4, time: 150 })
    resolveClear503(new Response('Service Unavailable', { status: 503 }))
    await expect(clear503Promise).rejects.toThrow()
    await mtAfter503

    expect(getLocalPlaybackProgress(55, 3, 2)).toBe(90)
    expect(getDurablePendingMarkTimes(ownerTag).some(e => e.video === 3 && e.time === 90)).toBe(true)
    expect(markTimesAfter503).toHaveLength(1)
    expect(markTimesAfter503[0]).toContain('time=150')
  })

  it('#2 (#34/#27/#50): incomplete 200 JSON on mirror fails over without pinning mirror across history, bookmarks, TV, media-links, and device/info, and failed refresh preserves valid HLS cache', async () => {
    const mirror = 'https://mirror.example.com'
    const primary = 'https://api.service-kp.com'
    const setupMirror = () => {
      invalidateCache()
      resetApiBaseState()
      trustCustomApiOrigin(mirror)
      saveLocalSettings({ apiBaseUrl: mirror })
    }

    const assertFailover = async <T,>(
      name: string,
      mirrorPayload: unknown,
      primaryPayload: unknown,
      call: () => Promise<T>,
      verify: (result: T) => void
    ) => {
      setupMirror()
      const hostsCalled: string[] = []
      global.fetch = vi.fn().mockImplementation((url: string | URL) => {
        const u = String(url)
        const origin = new URL(u).origin
        hostsCalled.push(origin)
        if (origin === mirror) {
          return Promise.resolve(jsonResponse(mirrorPayload))
        }
        return Promise.resolve(jsonResponse(primaryPayload))
      })

      const result = await call()
      verify(result)
      expect(hostsCalled, `${name} should fail over mirror -> primary`).toEqual([mirror, primary])
      expect(getLastGoodApiBase(), `${name} must pin verified primary, not broken mirror`).toBe(primary)
    }

    const brokenNotice = { message: 'Temporarily unavailable' }

    await assertFailover(
      'getHistory',
      brokenNotice,
      {
        history: [{
          item: { id: 10, title: 'Hist', type: 'movie', year: 2024, posters: {} },
          last_seen: 1700000000
        }],
        pagination: { current: 1, total: 1, total_items: 1, perpage: 50 }
      },
      () => getHistory(1, 50),
      res => expect(res.items).toHaveLength(1)
    )

    await assertFailover(
      'getBookmarkFolders',
      brokenNotice,
      { items: [{ id: 1, title: 'Fav', count: 2 }] },
      () => getBookmarkFolders(),
      res => expect(res).toHaveLength(1)
    )

    await assertFailover(
      'getBookmarkItems',
      brokenNotice,
      {
        items: [{ id: 20, title: 'Saved', type: 'movie', year: 2024, posters: {} }],
        pagination: { current: 1, total: 1, total_items: 1, perpage: 50 }
      },
      () => getBookmarkItems(1, 1, 50),
      res => expect(res.items).toHaveLength(1)
    )

    await assertFailover(
      'getTVChannels',
      brokenNotice,
      { items: [{ id: 5, title: 'Channel 1', stream: 'https://tv.example/1.m3u8' }] },
      () => getTVChannels(),
      res => expect(res).toHaveLength(1)
    )

    await assertFailover(
      'getMediaLinks',
      brokenNotice,
      { files: [{ quality: '1080p', url: { hls: 'https://cdn.example/55.m3u8' } }], subtitles: [] },
      () => getMediaLinks(55),
      res => expect(res.files).toHaveLength(1)
    )

    await assertFailover(
      'getDeviceInfo',
      { device: {} },
      { device: { id: 77, settings: { support4k: { value: 1 } } } },
      () => getDeviceInfo(),
      res => expect(res.id).toBe(77)
    )

    // Empty arrays remain valid responses
    setupMirror()
    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({ items: [] }))
    expect(await getBookmarkFolders()).toEqual([])
    expect(getLastGoodApiBase()).toBe(mirror)

    // Failed refresh with incomplete 200 JSON on all hosts MUST reject AND preserve cached HLS links
    invalidateCache()
    resetApiBaseState()
    saveLocalSettings({ apiBaseUrl: undefined })
    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      files: [{ quality: '1080p', url: { hls: 'https://cdn.example/good-55.m3u8' } }],
      subtitles: []
    }))
    const cachedGood = await getMediaLinks(55)
    expect(cachedGood.files).toHaveLength(1)
    expect(cachedGood.files[0].url.hls).toBe('https://cdn.example/good-55.m3u8')

    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse(brokenNotice))
    await expect(getMediaLinks(55, { refresh: true })).rejects.toThrow(ApiError)

    // Subsequent normal read MUST still return the intact cached 1 file (never 0 files)
    const afterFailedRefresh = await getMediaLinks(55)
    expect(afterFailedRefresh.files).toHaveLength(1)
    expect(afterFailedRefresh.files[0].url.hls).toBe('https://cdn.example/good-55.m3u8')
  })

  it('#3 (#35): module-scoped settings write queue survives SettingsScreen unmount/remount in the same auth session and serializes manual toggle before Apply recommended settings', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(false)
    let serverSupport4k = 1
    let resolveFirstPost!: (res: Response) => void
    const postedSupport4k: number[] = []

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: serverSupport4k },
              supportHevc: { value: 1 },
              supportHdr: { value: 1 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 1 },
              streamingType: { value: [{ id: 4, label: 'HLS4', selected: 1 }] },
              serverLocation: { value: [{ id: 1, label: 'EU', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, number>
        if (body.support4k !== undefined) {
          postedSupport4k.push(body.support4k)
        }
        if (postedSupport4k.length === 1) {
          return new Promise<Response>(resolve => {
            resolveFirstPost = (res) => {
              if (res.ok && body.support4k !== undefined) {
                serverSupport4k = body.support4k
              }
              resolve(res)
            }
          })
        }
        if (body.support4k !== undefined) {
          serverSupport4k = body.support4k
        }
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    // Screen instance 1: disable 4K (POST #1 stays in flight)
    const firstRender = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    fireEvent.click(screen.getByText('4K Support').closest('.settings-item')!)
    await waitFor(() => expect(postedSupport4k).toEqual([0]))

    // Close SettingsScreen and reopen in the SAME auth session
    firstRender.unmount()
    renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('Apply Recommended Device Settings')).toBeDefined())

    // Trigger "Apply Recommended Device Settings" while POST #1 is still in flight
    fireEvent.click(screen.getByText('Apply Recommended Device Settings').closest('.settings-item')!)
    await new Promise(resolve => setTimeout(resolve, 40))

    // POST #2 MUST NOT be dispatched while POST #1 is still pending!
    expect(postedSupport4k).toEqual([0])

    // Resolve POST #1 -> POST #2 now runs cleanly in sequence
    resolveFirstPost(new Response(null, { status: 204 }))
    await waitFor(() => expect(postedSupport4k).toEqual([0, 1]))
    await waitFor(() => expect(screen.getByText('Recommended settings applied')).toBeDefined())
  })

  it('#4 (#35): two consecutive 503 failures (manual 4K Off + queued Apply recommended settings) roll back UI to confirmed 4K Support On', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(false)
    let resolvePost1!: (res: Response) => void
    let resolvePost2!: (res: Response) => void
    let postCount = 0

    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 0 },
              supportHdr: { value: 0 },
              supportSsl: { value: 0 },
              mixedPlaylist: { value: 0 },
              streamingType: { value: [{ id: 1, label: 'HTTP', selected: 1 }, { id: 4, label: 'HLS4', selected: 0 }] },
              serverLocation: { value: [{ id: 1, label: 'EU', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        postCount += 1
        if (postCount === 1) {
          return new Promise<Response>(resolve => { resolvePost1 = resolve })
        }
        return new Promise<Response>(resolve => { resolvePost2 = resolve })
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    const row4k = () => screen.getByText('4K Support').closest('.settings-item')!
    expect(row4k().textContent).toContain('On')

    // Step 1: disable 4K (POST #1 in flight, optimistic UI shows Off)
    fireEvent.click(row4k())
    await waitFor(() => expect(postCount).toBe(1))
    expect(row4k().textContent).toContain('Off')

    // Step 2: while POST #1 is in flight, click "Apply Recommended Device Settings"
    fireEvent.click(screen.getByText('Apply Recommended Device Settings').closest('.settings-item')!)
    expect(postCount).toBe(1)

    // Fail POST #1 with 503 -> POST #2 starts sequentially
    resolvePost1(new Response('Service Unavailable', { status: 503 }))
    await waitFor(() => expect(postCount).toBe(2))

    // Fail POST #2 with 503 -> UI MUST roll back 4K Support to confirmed "On" and show error alert!
    resolvePost2(new Response('Service Unavailable', { status: 503 }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeDefined()
      expect(row4k().textContent).toContain('On')
    })
  })

  it('#5 (#29): when selected movie version (5502 Director Cut) vanishes on Play, mounted ItemScreen updates to available version (5501) with notice and second Play launches 5501', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(false)
    saveLocalSettings({ playerType: 'builtin' })

    let itemFetchCount = 0
    const mediaLinksRequested: string[] = []
    const watchingRequested: string[] = []
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/items/55?nolinks=1')) {
        itemFetchCount += 1
        const videos = itemFetchCount === 1
          ? [
              { id: 5501, number: 1, title: 'Theatrical', files: [{ quality: '1080p', url: { hls: 'https://cdn/1.m3u8' } }], audios: [], time: 233, status: 0 },
              { id: 5502, number: 2, title: 'Director Cut', files: [{ quality: '1080p', url: { hls: 'https://cdn/2.m3u8' } }], audios: [] }
            ]
          : [
              { id: 5501, number: 1, title: 'Theatrical', files: [{ quality: '1080p', url: { hls: 'https://cdn/1.m3u8' } }], audios: [], time: 233, status: 0 }
            ]
        return Promise.resolve(jsonResponse({
          item: { id: 55, title: 'Two Versions', type: 'movie', year: 2024, posters: { small: '', medium: '', big: '' }, videos }
        }))
      }
      if (u.includes('/v1/items/media-links')) {
        mediaLinksRequested.push(u)
        return Promise.resolve(jsonResponse({ files: [{ quality: '1080p', url: { hls: 'https://cdn/1.m3u8' } }], subtitles: [] }))
      }
      if (u.includes('/v1/watching?')) {
        watchingRequested.push(u)
        return Promise.resolve(jsonResponse({ time: 233, status: 0 }))
      }
      if (u.includes('/v1/items?')) {
        return Promise.resolve(jsonResponse({
          items: [{ id: 55, title: 'Two Versions', type: 'movie', year: 2024, posters: { small: '', medium: '', big: '' } }],
          pagination: { current: 1, total: 1, total_items: 1, perpage: 20 }
        }))
      }
      return Promise.resolve(jsonResponse({ items: [], device: { id: 1, settings: {} } }))
    })

    renderWithI18n(<App />)
    await waitFor(() => expect(screen.getByText('Two Versions')).toBeDefined())
    fireEvent.click(screen.getByText('Two Versions'))

    // Select Director Cut (5502)
    await waitFor(() => expect(document.querySelector('[data-action-area="version"] > button')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-action-area="version"] > button')!)
    await waitFor(() => expect(screen.getByText('Director Cut')).toBeDefined())
    fireEvent.click(screen.getByText('Director Cut'))
    await waitFor(() => {
      expect(document.querySelector('[data-action-area="version"] > button')?.textContent).toContain('Director Cut')
    })

    // Invalidate item cache so Play fetches refreshed item containing only 5501
    invalidateCache('item:nolinks:55')
    mediaLinksRequested.length = 0
    watchingRequested.length = 0

    // First Play: refuses silent fallback, refreshes mounted ItemScreen away from Director Cut, shows notice
    fireEvent.click(document.querySelector('[data-action-area="play"] > button')!)
    await waitFor(() => {
      expect(itemFetchCount).toBe(2)
      expect(document.querySelector('[data-action-area="version"]')).toBeNull()
      expect(screen.getByRole('status').textContent).toContain('Selected version is no longer available')
    })
    expect(document.querySelector('.player-screen, .samsung-player')).toBeNull()
    expect(mediaLinksRequested).toEqual([])
    expect(watchingRequested).toEqual([])

    // Second explicit Play: now launches available version 5501 cleanly!
    fireEvent.click(document.querySelector('[data-action-area="play"] > button')!)
    await waitFor(() => {
      expect(document.querySelector('.player-screen')).not.toBeNull()
    })
    expect(mediaLinksRequested.some(u => u.includes('5501'))).toBe(true)
    expect(watchingRequested.some(u => u.includes('id=55') && u.includes('video=1'))).toBe(true)
  })

  it('#6 (#49-#50): HistoryScreen empty-list recovery error hides "No items found" and lets D-pad Down+OK retry ONLY GET without repeating delete POST', async () => {
    let historyGetCount = 0
    let deletePostCount = 0
    let recoveryMode: 'initial' | 'fail503' | 'recovered' = 'initial'

    const movieEntries = Array.from({ length: 12 }, (_, idx) => ({
      item: {
        id: 200 + idx,
        title: `Movie ${idx + 1}`,
        type: 'movie',
        year: 2024,
        posters: { small: '', medium: '', big: '' }
      },
      last_seen: 1700000000 - idx
    }))
    const siloE10 = {
      item: { id: 500, title: 'Silo', type: 'serial', year: 2023, posters: { small: '', medium: '', big: '' } },
      media: { id: 1010, snumber: 2, number: 10, title: 'Ep 10' },
      last_seen: 1700001000
    }
    const siloE9 = {
      item: { id: 500, title: 'Silo', type: 'serial', year: 2023, posters: { small: '', medium: '', big: '' } },
      media: { id: 1009, snumber: 2, number: 9, title: 'Ep 9' },
      last_seen: 1700000900
    }

    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/history/clear-for-media')) {
        deletePostCount += 1
        recoveryMode = 'fail503'
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (u.includes('/v1/history?')) {
        historyGetCount += 1
        const parsedPage = Number(new URL(u).searchParams.get('page') || '1')
        if (recoveryMode === 'fail503') {
          recoveryMode = 'recovered'
          return Promise.resolve(new Response('Service Unavailable', { status: 503 }))
        }
        if (recoveryMode === 'recovered') {
          return Promise.resolve(jsonResponse({
            history: [siloE9, ...movieEntries],
            pagination: { current: 1, total: 1, total_items: 13, perpage: 50 }
          }))
        }
        return Promise.resolve(jsonResponse({
          history: parsedPage === 1 ? [siloE10, ...movieEntries] : movieEntries,
          pagination: { current: parsedPage, total: 5, total_items: 250, perpage: 50 }
        }))
      }
      return Promise.resolve(jsonResponse({ items: [] }))
    })

    renderWithI18n(
      <HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />
    )
    await waitFor(() => expect(screen.getAllByText('See all').length).toBeGreaterThan(0))

    // Open full series list (contains only Silo S2E10; other entries are movies)
    fireEvent.click(screen.getAllByText('See all')[0])
    await waitFor(() => expect(screen.getByText('Silo')).toBeDefined())
    expect(screen.getByText(/S2E10/)).toBeDefined()

    const getsBeforeDelete = historyGetCount

    // Delete E10 via Red -> Right ("Remove episode") -> OK; recovery GET returns 503
    fireEvent.keyDown(document, { keyCode: 403 })
    fireEvent.keyDown(document, { keyCode: 39 })
    fireEvent.keyDown(document, { keyCode: 13 })

    await waitFor(() => {
      expect(deletePostCount).toBe(1)
      expect(historyGetCount).toBe(getsBeforeDelete + 1)
      expect(document.querySelector('.error-state .error-retry-button.focused')).not.toBeNull()
    })

    // "No items found" MUST be hidden while recovery error is active!
    expect(screen.queryByText('No items found')).toBeNull()
    expect(screen.getByText('Failed to load')).toBeDefined()

    // Press Down then OK on remote -> MUST retry ONLY GET (never a 2nd delete POST!) and restore Silo S2E9!
    fireEvent.keyDown(document, { keyCode: 40 })
    fireEvent.keyDown(document, { keyCode: 13 })

    await waitFor(() => {
      expect(historyGetCount).toBe(getsBeforeDelete + 2)
      expect(screen.getByText('Silo')).toBeDefined()
      expect(screen.getByText(/S2E9/)).toBeDefined()
    })
    expect(deletePostCount).toBe(1)
    expect(document.querySelector('.error-state')).toBeNull()
  })

  it('#7 R3 (#35): delayed 204 from unmounted SettingsScreen automatically updates remounted instance to confirmed 4K Support Off', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(false)
    let serverSupport4k = 1
    let resolveFirstPost!: (res: Response) => void
    const postedSupport4k: number[] = []

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: serverSupport4k },
              supportHevc: { value: 1 },
              supportHdr: { value: 1 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 1 },
              streamingType: { value: [{ id: 4, label: 'HLS4', selected: 1 }] },
              serverLocation: { value: [{ id: 1, label: 'EU', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, number>
        if (body.support4k !== undefined) postedSupport4k.push(body.support4k)
        return new Promise<Response>(resolve => {
          resolveFirstPost = (res) => {
            if (res.ok && body.support4k !== undefined) serverSupport4k = body.support4k
            resolve(res)
          }
        })
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    // Instance 1 disables 4K and unmounts while POST #1 is still in flight
    const first = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    fireEvent.click(screen.getByText('4K Support').closest('.settings-item')!)
    await waitFor(() => expect(postedSupport4k).toEqual([0]))
    first.unmount()

    // Instance 2 remounts in the same auth session and reads stale cached support4k=1 ("On")
    renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    const row4k = () => screen.getByText('4K Support').closest('.settings-item')!
    expect(row4k().textContent).toContain('On')

    // Confirm POST #1 with 204 -> Instance 2 MUST automatically flip to "Off" without reopening!
    resolveFirstPost(new Response(null, { status: 204 }))
    await waitFor(() => expect(row4k().textContent).toContain('Off'))
    expect(postedSupport4k).toEqual([0])
  })

  it('#8 R3 (#35): remounted SettingsScreen with 204 -> 503 (delayed manual Off then failed Apply Recommended) rolls back to confirmed 4K Support Off', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(false)
    let serverSupport4k = 1
    let resolveFirstPost!: (res: Response) => void
    let resolveSecondPost!: (res: Response) => void
    const getSnapshots: number[] = []
    const postedSupport4k: number[] = []

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        getSnapshots.push(serverSupport4k)
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: serverSupport4k },
              supportHevc: { value: 1 },
              supportHdr: { value: 1 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 1 },
              streamingType: { value: [{ id: 4, label: 'HLS4', selected: 1 }] },
              serverLocation: { value: [{ id: 1, label: 'EU', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, number>
        if (body.support4k !== undefined) postedSupport4k.push(body.support4k)
        if (postedSupport4k.length === 1) {
          return new Promise<Response>(resolve => {
            resolveFirstPost = (res) => {
              if (res.ok && body.support4k !== undefined) serverSupport4k = body.support4k
              resolve(res)
            }
          })
        }
        return new Promise<Response>(resolve => {
          resolveSecondPost = (res) => {
            if (res.ok && body.support4k !== undefined) serverSupport4k = body.support4k
            resolve(res)
          }
        })
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    // Instance 1 disables 4K (POST #1 in flight) and unmounts
    const first = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    fireEvent.click(screen.getByText('4K Support').closest('.settings-item')!)
    await waitFor(() => expect(postedSupport4k).toEqual([0]))
    first.unmount()

    // Instance 2 remounts in the same auth session (cached On) and clicks Apply Recommended BEFORE POST #1 settles
    renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('Apply Recommended Device Settings')).toBeDefined())
    const row4k = () => screen.getByText('4K Support').closest('.settings-item')!
    expect(row4k().textContent).toContain('On')

    fireEvent.click(screen.getByText('Apply Recommended Device Settings').closest('.settings-item')!)
    expect(postedSupport4k).toEqual([0])

    // Confirm POST #1 with 204 -> fresh GET sees support4k=0 -> POST #2 (support4k=1) dispatches
    resolveFirstPost(new Response(null, { status: 204 }))
    await waitFor(() => expect(postedSupport4k).toEqual([0, 1]))
    expect(getSnapshots).toEqual([1, 0])

    // Fail POST #2 with 503 -> MUST show save error alert AND keep confirmed "4K Support Off" (NOT stale "On")!
    resolveSecondPost(new Response('Service Unavailable', { status: 503 }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeDefined()
      expect(row4k().textContent).toContain('Off')
    })
  })

  it('#9 R3 (#35/#02): delayed 204 from logged-out account A never bleeds confirmed state into account B SettingsScreen', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(false)
    let resolveAccountAPost!: (res: Response) => void
    const postedAuthHeaders: string[] = []

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      const headers = new Headers(init?.headers)
      if (u.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 1 },
              supportHdr: { value: 1 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 1 },
              streamingType: { value: [{ id: 4, label: 'HLS4', selected: 1 }] },
              serverLocation: { value: [{ id: 1, label: 'EU', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        postedAuthHeaders.push(headers.get('Authorization') || '')
        return new Promise<Response>(resolve => { resolveAccountAPost = resolve })
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    // Account A disables 4K (POST delayed) and unmounts
    const screenA = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    fireEvent.click(screen.getByText('4K Support').closest('.settings-item')!)
    await waitFor(() => expect(postedAuthHeaders).toEqual(['Bearer token-r2']))
    screenA.unmount()

    // Logout Account A and sign in as Account B
    cancelPendingMarkTime()
    clearTokens()
    invalidateCache()
    saveTokens({
      access: 'token-account-b',
      refresh: 'refresh-account-b',
      expiresAt: Date.now() + 3_600_000
    }, { newSession: true })

    // Account B opens SettingsScreen on device 77 with 4K Support On
    renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())
    const row4k = () => screen.getByText('4K Support').closest('.settings-item')!
    expect(row4k().textContent).toContain('On')

    // Account A's delayed POST finally resolves 204 -> Account B MUST remain untouched ("On")!
    resolveAccountAPost(new Response(null, { status: 204 }))
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(row4k().textContent).toContain('On')
  })
})
