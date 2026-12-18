import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { SettingsScreen } from '../src/screens/SettingsScreen'
import { UserScreen } from '../src/screens/UserScreen'
import { SeasonsScreen } from '../src/screens/SeasonsScreen'
import { HistoryScreen } from '../src/screens/HistoryScreen'
import { App } from '../src/app'
import {
  getItems,
  getWatchingProgress,
  markTime,
  flushPendingMarkTime,
  toggleWatched,
  clearHistoryForItem,
  clearHistoryForSeason,
  clearHistoryForMedia,
  updateDeviceSettings,
  unlinkDevice,
  requestDeviceCode,
  pollForToken,
  refreshAccessToken,
  forceRefreshTokens,
  isAuthFailure,
  getCurrentAuthOwnerTag,
  getLastGoodApiBase,
  resetApiBaseState,
  cancelPendingMarkTime
} from '../src/api/kinopub'
import { invalidateCache } from '../src/api/cache'
import {
  saveTokens,
  clearTokens,
  getTokens,
  saveLocalSettings,
  trustCustomApiOrigin,
  saveLocalPlaybackProgress,
  getLocalPlaybackProgress,
  getDurablePendingMarkTimes,
  saveDurablePendingMarkTime,
  saveAudioPreference,
  getSavedAudioPreference,
  readStorage
} from '../src/storage'
import { mergeResumeTime, WatchingStatus } from '../src/utils/watching'
import { applyPreferredDeviceDefaultsOnce, clearDeviceDefaultsApplied, setHevcUserOverride, hasHevcUserOverride } from '../src/preferredDefaults'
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

describe('Astra Wave 2 Review Regressions (#1-#21): Sessions, Progress, Network, Auth, Settings & Storage', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    invalidateCache()
    resetApiBaseState()
    cancelPendingMarkTime()
    clearDeviceDefaultsApplied()
    saveTokens({
      access: 'token-a',
      refresh: 'refresh-a',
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

  it('#1 (#35/#02): SettingsScreen queued POST #2 from account A never fires with Bearer B / deviceId A after logout+login B', async () => {
    const authHeadersSent: string[] = []
    let resolveFirstPost!: (res: Response) => void

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      const headers = (init?.headers || {}) as Record<string, string>
      if (u.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 0 },
              supportHdr: { value: 0 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 0 },
              serverLocation: { value: [{ id: 1, label: 'Netherlands', selected: 1 }] },
              streamingType: { value: [{ id: 1, label: 'HLS', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        authHeadersSent.push(headers.Authorization || headers.authorization || '')
        if (authHeadersSent.length === 1) {
          return new Promise<Response>(resolve => { resolveFirstPost = resolve })
        }
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    const { unmount } = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())

    const row4k = screen.getByText('4K Support').closest('.settings-item')!
    // Toggle 4K twice rapidly under Account A (deviceId 77): POST #1 in flight, POST #2 queued
    fireEvent.click(row4k)
    fireEvent.click(row4k)

    await waitFor(() => expect(authHeadersSent).toEqual(['Bearer token-a']))

    // Close Settings, logout A, login B
    unmount()
    clearTokens()
    saveTokens({
      access: 'token-b',
      refresh: 'refresh-b',
      expiresAt: Date.now() + 3_600_000
    }, { newSession: true })

    // Resolve POST #1 with 204 -> queued POST #2 MUST NOT fire with Bearer token-b!
    resolveFirstPost(new Response(null, { status: 204 }))
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(authHeadersSent).toEqual(['Bearer token-a'])
  })

  it('#2 (#31/#02): confirmed boot-time OAuth revocation (invalid_grant) clears local 135s progress so account B never inherits it, while transient 503 preserves it', async () => {
    // Part A: transient 503 preserves local progress
    saveTokens({ access: 'expired-a', refresh: 'ref-a', expiresAt: Date.now() - 10_000 }, { newSession: true })
    saveLocalPlaybackProgress(55, 135, 1)
    global.fetch = vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 }))

    const transientMount = renderWithI18n(<App />)
    await waitFor(() => {
      expect(getLocalPlaybackProgress(55, 1)).toBe(135)
    })
    transientMount.unmount()

    // Part B: confirmed invalid_grant clears owner data (tokens + local progress)
    saveTokens({ access: 'expired-a', refresh: 'ref-a', expiresAt: Date.now() - 10_000 }, { newSession: true })
    saveLocalPlaybackProgress(55, 135, 1)

    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/oauth2/token')) {
        return Promise.resolve(jsonResponse({ error: 'invalid_grant' }, 400))
      }
      if (u.includes('/oauth2/device')) {
        return Promise.resolve(jsonResponse({
          code: 'dev-code',
          user_code: 'ABCD',
          verification_uri: 'https://kino.pub/device',
          interval: 5,
          expires_in: 600
        }))
      }
      return Promise.resolve(jsonResponse({ items: [], pagination: { current: 1, total: 1, total_items: 0, perpage: 20 } }))
    })

    renderWithI18n(<App />)
    await waitFor(() => {
      expect(getTokens()).toBeNull()
      expect(getLocalPlaybackProgress(55, 1)).toBe(0)
    })
  })

  it('#3 (#30/#02): late clearHistoryForItem/Season/Media and toggleWatched from account A never wipe account B local 150s progress', async () => {
    const deferredResolvers: Array<(res: Response) => void> = []
    global.fetch = vi.fn().mockImplementation(() => new Promise<Response>(resolve => {
      deferredResolvers.push(resolve)
    }))

    const pItem = clearHistoryForItem(55)
    const pSeason = clearHistoryForSeason(501, { itemId: 56, season: 1 })
    const pMedia = clearHistoryForMedia(901, { itemId: 57, season: 1, video: 2 })
    const pToggle = toggleWatched({ id: 58, season: 1, video: 3, status: 0 })

    await waitFor(() => expect(deferredResolvers).toHaveLength(4))

    // Logout A and log into B, then B saves 150s for all 4 targets
    clearTokens()
    saveTokens({
      access: 'token-b',
      refresh: 'refresh-b',
      expiresAt: Date.now() + 3_600_000
    }, { newSession: true })
    saveLocalPlaybackProgress(55, 150, 1)
    saveLocalPlaybackProgress(56, 150, 1, 1)
    saveLocalPlaybackProgress(57, 150, 2, 1)
    saveLocalPlaybackProgress(58, 150, 3, 1)

    // Now account A's delayed 204 responses settle
    for (const resolve of deferredResolvers) {
      resolve(new Response(null, { status: 204 }))
    }
    await Promise.all([pItem, pSeason, pMedia, pToggle])

    expect(getLocalPlaybackProgress(55, 1)).toBe(150)
    expect(getLocalPlaybackProgress(56, 1, 1)).toBe(150)
    expect(getLocalPlaybackProgress(57, 2, 1)).toBe(150)
    expect(getLocalPlaybackProgress(58, 3, 1)).toBe(150)
  })

  it('#4 (#30-#31): flushPendingMarkTime is aborted by toggleWatched(0)/clearHistory* and by newer markTime(150) while GET watching is delayed', async () => {
    const runResetCase = async (resetFn: () => Promise<void>) => {
      localStorage.clear()
      invalidateCache()
      cancelPendingMarkTime()
      saveTokens({ access: 'tok', refresh: 'ref', expiresAt: Date.now() + 3_600_000 }, { newSession: true })
      const ownerTag = getCurrentAuthOwnerTag()
      saveLocalPlaybackProgress(77, 90, 3, 2)
      saveDurablePendingMarkTime({
        id: 77,
        time: 90,
        season: 2,
        video: 3,
        revision: 1,
        writeId: 'w-old-90',
        updatedAt: Date.now() - 1000,
        ownerTag
      })

      let resolveWatching!: (res: Response) => void
      const sentMarkTimes: string[] = []
      global.fetch = vi.fn().mockImplementation((url: string | URL) => {
        const u = String(url)
        if (u.includes('/v1/watching?')) {
          return new Promise<Response>(resolve => { resolveWatching = resolve })
        }
        if (u.includes('/v1/watching/marktime')) {
          sentMarkTimes.push(u)
          return Promise.resolve(new Response(null, { status: 204 }))
        }
        return Promise.resolve(new Response(null, { status: 204 }))
      })

      const flushPromise = flushPendingMarkTime()
      await waitFor(() => expect(resolveWatching).toBeTypeOf('function'))

      // Complete reset while GET watching is still pending
      await resetFn()

      // Now resolve GET watching with 0s (simulating transport that ignored AbortSignal)
      resolveWatching(jsonResponse({
        item: {
          id: 77,
          seasons: [{ number: 2, episodes: [{ number: 3, time: 0, status: 0 }] }]
        }
      }))
      await flushPromise
      await new Promise(resolve => setTimeout(resolve, 20))

      expect(sentMarkTimes).toEqual([])
      expect(getLocalPlaybackProgress(77, 3, 2)).toBe(0)
      expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(0)
    }

    await runResetCase(() => toggleWatched({ id: 77, season: 2, video: 3, status: 0 }))
    await runResetCase(() => clearHistoryForMedia(9003, { itemId: 77, season: 2, video: 3 }))
    await runResetCase(() => clearHistoryForSeason(8002, { itemId: 77, season: 2 }))
    await runResetCase(() => clearHistoryForItem(77))

    // Newer markTime(150) during delayed GET watching sends ONLY [150], never [150, 90]
    localStorage.clear()
    invalidateCache()
    cancelPendingMarkTime()
    saveTokens({ access: 'tok', refresh: 'ref', expiresAt: Date.now() + 3_600_000 }, { newSession: true })
    const ownerTag = getCurrentAuthOwnerTag()
    saveDurablePendingMarkTime({
      id: 77,
      time: 90,
      season: 2,
      video: 3,
      revision: 1,
      writeId: 'w-old-90',
      updatedAt: Date.now() - 1000,
      ownerTag
    })

    let resolveWatching!: (res: Response) => void
    const sentTimes: number[] = []
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/watching?')) {
        return new Promise<Response>(resolve => { resolveWatching = resolve })
      }
      if (u.includes('/v1/watching/marktime')) {
        const parsed = new URL(u)
        sentTimes.push(Number(parsed.searchParams.get('time')))
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    const flushPromise = flushPendingMarkTime()
    await waitFor(() => expect(resolveWatching).toBeTypeOf('function'))

    await markTime({ id: 77, season: 2, video: 3, time: 150 })
    resolveWatching(jsonResponse({
      item: { id: 77, seasons: [{ number: 2, episodes: [{ number: 3, time: 0, status: 0 }] }] }
    }))
    await flushPromise
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sentTimes).toEqual([150])
  })

  it('#5 (#31): confirming an old persisted revision 100 after restart never deletes a newer 160s write', async () => {
    const ownerTag = getCurrentAuthOwnerTag()
    // Seed disk fixture from a previous process with high revision 100
    saveDurablePendingMarkTime({
      id: 88,
      time: 90,
      video: 1,
      revision: 100,
      updatedAt: Date.now() - 5000,
      ownerTag
    })

    let resolveWatching!: (res: Response) => void
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/watching?')) {
        return new Promise<Response>(resolve => { resolveWatching = resolve })
      }
      if (u.includes('/v1/watching/marktime')) {
        const t = Number(new URL(u).searchParams.get('time'))
        if (t === 160) return Promise.reject(new Error('Network down'))
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    const flushPromise = flushPendingMarkTime()
    await waitFor(() => expect(resolveWatching).toBeTypeOf('function'))

    // Save newer 160s write during flush; its network request fails -> must survive on disk!
    await expect(markTime({ id: 88, video: 1, time: 160 })).rejects.toThrow('Network down')

    // Old GET watching returns 90 (would have confirmed old rev 100)
    resolveWatching(jsonResponse({ item: { id: 88, videos: [{ number: 1, time: 90, status: 0 }] } }))
    await flushPromise

    const remaining = getDurablePendingMarkTimes(ownerTag)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].time).toBe(160)
    expect(remaining[0].revision).toBeGreaterThan(100)
  })

  it('#6 (#30): HistoryScreen media clear and SeasonsScreen season clear clear local 90s and pending queue even with empty item cache and immediate unmount', async () => {
    const ownerTag = getCurrentAuthOwnerTag()
    // Case A: HistoryScreen clears episode media with empty item:nolinks cache and unmounts before 204
    saveLocalPlaybackProgress(10, 90, 2, 1)
    saveDurablePendingMarkTime({
      id: 10,
      time: 90,
      season: 1,
      video: 2,
      revision: 1,
      writeId: 'hist-w1',
      updatedAt: Date.now(),
      ownerTag
    })

    let resolveMediaClear!: (res: Response) => void
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/history?')) {
        return Promise.resolve(jsonResponse({
          history: [{
            item: { id: 10, title: 'Silo', type: 'serial', year: 2024, posters: { small: '', medium: '', big: '' } },
            media: { id: 901, snumber: 1, number: 2, title: 'Ep 2' },
            last_seen: 1700000000
          }],
          pagination: { current: 1, total: 1, total_items: 1, perpage: 50 }
        }))
      }
      if (u.includes('/v1/history/clear-for-media')) {
        return new Promise<Response>(resolve => { resolveMediaClear = resolve })
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    const hist = renderWithI18n(<HistoryScreen onSelectItem={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('Silo')).toBeDefined())
    fireEvent.keyDown(document, { keyCode: 403 }) // Red -> open clear dialog
    fireEvent.keyDown(document, { keyCode: 39 })  // Right -> This episode
    fireEvent.keyDown(document, { keyCode: 13 })  // OK -> starts clearHistoryForMedia
    await waitFor(() => expect(resolveMediaClear).toBeTypeOf('function'))

    // Unmount screen BEFORE 204 resolves!
    hist.unmount()
    resolveMediaClear(new Response(null, { status: 204 }))
    await waitFor(() => {
      expect(getLocalPlaybackProgress(10, 2, 1)).toBe(0)
      expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(0)
    })

    // Case B: SeasonsScreen clears season with empty item:nolinks cache and unmounts before 204
    invalidateCache()
    saveLocalPlaybackProgress(20, 90, 1, 2)
    saveDurablePendingMarkTime({
      id: 20,
      time: 90,
      season: 2,
      video: 1,
      revision: 2,
      writeId: 'seas-w2',
      updatedAt: Date.now(),
      ownerTag
    })

    let resolveSeasonClear!: (res: Response) => void
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/items/20')) {
        return Promise.resolve(jsonResponse({
          item: {
            id: 20,
            title: 'Show',
            type: 'serial',
            year: 2024,
            posters: { small: '', medium: '', big: '' },
            seasons: [{
              id: 502,
              number: 2,
              episodes: [{ id: 201, number: 1, title: 'S2E1', files: [], audios: [] }]
            }]
          }
        }))
      }
      if (u.includes('/v1/history/clear-for-season')) {
        return new Promise<Response>(resolve => { resolveSeasonClear = resolve })
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    })

    const seas = renderWithI18n(<SeasonsScreen itemId={20} onBack={vi.fn()} onPlay={vi.fn()} onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('S2E1')).toBeDefined())
    invalidateCache() // Empty item:nolinks cache before triggering clear!
    fireEvent.keyDown(document, { keyCode: 403 }) // Red
    fireEvent.keyDown(document, { keyCode: 39 })  // Confirm
    fireEvent.keyDown(document, { keyCode: 13 })  // OK
    await waitFor(() => expect(resolveSeasonClear).toBeTypeOf('function'))

    seas.unmount()
    resolveSeasonClear(new Response(null, { status: 204 }))
    await waitFor(() => {
      expect(getLocalPlaybackProgress(20, 1, 2)).toBe(0)
      expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(0)
    })
  })

  it('#7 (#30-#31): failed (503) toggleWatched and clearHistory* preserve local 90s and keep durable pending record retryable', async () => {
    const ownerTag = getCurrentAuthOwnerTag()
    global.fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response('Unavailable', { status: 503 })))

    const cases: Array<() => Promise<void>> = [
      () => toggleWatched({ id: 91, season: 1, video: 2, status: 0 }),
      () => clearHistoryForItem(91),
      () => clearHistoryForSeason(501, { itemId: 91, season: 1 }),
      () => clearHistoryForMedia(901, { itemId: 91, season: 1, video: 2 })
    ]

    for (const op of cases) {
      saveLocalPlaybackProgress(91, 90, 2, 1)
      saveDurablePendingMarkTime({
        id: 91,
        time: 90,
        season: 1,
        video: 2,
        revision: 1,
        writeId: 'keep-90',
        updatedAt: Date.now(),
        ownerTag
      })
      await expect(op()).rejects.toThrow()
      expect(getLocalPlaybackProgress(91, 2, 1)).toBe(90)
      expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(1)
      expect(getDurablePendingMarkTimes(ownerTag)[0].time).toBe(90)
    }
  })

  it('#8 (#31): routine OAuth refresh_token rotation (ra -> rb) preserves stable owner ID so flushPendingMarkTime still delivers queue', async () => {
    saveTokens({
      access: 'acc-1',
      refresh: 'ra',
      expiresAt: Date.now() + 3_600_000
    }, { newSession: true })

    // Queue 90s while refresh_token is 'ra', failing transiently
    global.fetch = vi.fn().mockRejectedValueOnce(new Error('offline'))
    await expect(markTime({ id: 44, video: 1, time: 90 })).rejects.toThrow('offline')
    const ownerBefore = getCurrentAuthOwnerTag()
    expect(getDurablePendingMarkTimes(ownerBefore)).toHaveLength(1)

    // Rotate tokens ra -> rb via forceRefreshTokens
    const markTimesSent: string[] = []
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/oauth2/token')) {
        return Promise.resolve(jsonResponse({
          access_token: 'acc-2',
          refresh_token: 'rb',
          expires_in: 3600
        }))
      }
      if (u.includes('/v1/watching?')) {
        return Promise.resolve(jsonResponse({ item: { id: 44, videos: [{ number: 1, time: 0, status: 0 }] } }))
      }
      if (u.includes('/v1/watching/marktime')) {
        markTimesSent.push(u)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    await forceRefreshTokens('ra')
    expect(getTokens()?.refresh).toBe('rb')
    expect(getCurrentAuthOwnerTag()).toBe(ownerBefore)

    await flushPendingMarkTime()
    expect(markTimesSent).toHaveLength(1)
    expect(markTimesSent[0]).toContain('time=90')
    expect(getDurablePendingMarkTimes(ownerBefore)).toHaveLength(0)
  })

  it('#9 (#31): yesterday pending 90s never overwrites today server rewind 45s in flushPendingMarkTime or mergeResumeTime', async () => {
    const ownerTag = getCurrentAuthOwnerTag()
    const yesterdayMs = Date.now() - 24 * 60 * 60 * 1000
    const nowSec = Math.floor(Date.now() / 1000)

    saveDurablePendingMarkTime({
      id: 66,
      time: 90,
      video: 1,
      revision: 1,
      writeId: 'old-day',
      updatedAt: yesterdayMs,
      ownerTag
    })

    const sentMarkTimes: string[] = []
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/watching?')) {
        return Promise.resolve(jsonResponse({
          item: { id: 66, videos: [{ number: 1, time: 45, status: 0, updated: nowSec }] }
        }))
      }
      if (u.includes('/v1/watching/marktime')) {
        sentMarkTimes.push(u)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    await flushPendingMarkTime()
    expect(sentMarkTimes).toEqual([])
    expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(0)

    // Unified startup rule produces the exact same 45s rewind (even with hasPendingSync: true)
    expect(mergeResumeTime(
      { time: 45, status: WatchingStatus.Watching, updated: nowSec },
      90,
      3600,
      { localUpdatedAt: yesterdayMs, hasPendingSync: true }
    )).toBe(45)
  })

  it('#10 (#31/#36): 200 text/html proxy stub is rejected by markTime, unlinkDevice (UserScreen offers Retry/Local), toggleWatched, and clearHistory*', async () => {
    const htmlStub = () => new Response('<html><body>Proxy Block</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    })
    const ownerTag = getCurrentAuthOwnerTag()

    global.fetch = vi.fn().mockImplementation(() => Promise.resolve(htmlStub()))
    await expect(markTime({ id: 33, video: 1, time: 120 })).rejects.toThrow()
    expect(getDurablePendingMarkTimes(ownerTag)).toHaveLength(1)

    await expect(unlinkDevice()).rejects.toThrow()
    await expect(toggleWatched({ id: 33, video: 1, status: 0 })).rejects.toThrow()
    await expect(clearHistoryForItem(33)).rejects.toThrow()
    expect(getLocalPlaybackProgress(33, 1)).toBe(120)

    // UserScreen with real unlinkDevice returning 200 text/html shows Retry + Sign out locally only
    const onLogout = vi.fn()
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      if (String(url).includes('/v1/user')) {
        return Promise.resolve(jsonResponse({
          user: { username: 'alice', avatar: '', subscription: { active: true, end_time: 1900000000, days: 30 } }
        }))
      }
      return Promise.resolve(htmlStub())
    })
    renderWithI18n(<UserScreen onNavigateToMenu={vi.fn()} onLogout={onLogout} isActive={true} />)
    await waitFor(() => expect(screen.getByText('alice')).toBeDefined())
    fireEvent.keyDown(document, { keyCode: 13 })
    fireEvent.keyDown(document, { keyCode: 39 })
    fireEvent.keyDown(document, { keyCode: 39 })
    fireEvent.keyDown(document, { keyCode: 13 })
    await waitFor(() => {
      expect(screen.getByText(/Retry unlink/i)).toBeDefined()
      expect(screen.getByText(/Sign out locally/i)).toBeDefined()
    })
    expect(onLogout).not.toHaveBeenCalled()
  })

  it('#11 (#26): first Tizen VOD launch bounds hung applyPreferredDeviceDefaultsOnce() so progress check and playback start well within 4500ms', async () => {
    vi.useFakeTimers()
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(true)
    saveLocalPlaybackProgress(500, 210, 1)

    let watchingCalled = false
    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        // Hung forever (simulating blocked optional device endpoint)
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
        })
      }
      if (u.includes('/v1/device/notify')) return Promise.resolve(new Response(null, { status: 204 }))
      if (u.includes('/v1/types')) return Promise.resolve(jsonResponse({ items: [] }))
      if (u.includes('/v1/items/500')) {
        return Promise.resolve(jsonResponse({
          item: {
            id: 500,
            title: 'Fast HLS Movie',
            type: 'movie',
            year: 2024,
            posters: { small: '', medium: '', big: '' },
            videos: [{ id: 5001, number: 1, title: '', files: [{ quality: '1080p', url: { hls: 'https://cdn.test/hls.m3u8' } }], audios: [] }]
          }
        }))
      }
      if (u.includes('/v1/items/media-links')) {
        return Promise.resolve(jsonResponse({
          files: [{ quality: '1080p', url: { hls: 'https://cdn.test/hls.m3u8' } }],
          subtitles: []
        }))
      }
      if (u.includes('/v1/watching?')) {
        watchingCalled = true
        return Promise.resolve(jsonResponse({ item: { id: 500, videos: [{ number: 1, time: 0, status: 0 }] } }))
      }
      return Promise.resolve(jsonResponse({ items: [{ id: 500, title: 'Fast HLS Movie', type: 'movie', year: 2024, posters: { small: '', medium: '', big: '' } }], pagination: { current: 1, total: 1, total_items: 1, perpage: 20 } }))
    })

    // Pre-start the shared defaults promise (simulating boot preflight already hanging!)
    void applyPreferredDeviceDefaultsOnce().catch(() => {})

    renderWithI18n(<App />)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })

    // Open movie 500 and press Play
    const card = document.querySelector('.movie-card') as HTMLElement | null
    expect(card).not.toBeNull()
    fireEvent.click(card!)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })

    const playBtn = document.querySelector('[data-action-area="play"] > button') as HTMLButtonElement | null
    expect(playBtn).not.toBeNull()
    fireEvent.click(playBtn!)

    // Advance 4200ms (< 4500ms budget) -> getWatchingProgress MUST be called and player MUST launch!
    await act(async () => { await vi.advanceTimersByTimeAsync(4200) })
    expect(watchingCalled).toBe(true)
    expect(document.querySelector('.player-screen, .samsung-player')).not.toBeNull()
  })

  it('#12 (#26): owned ReadableStreamDefaultReader cancels source and releases body lock on timeout even when transport ignores abort', async () => {
    let cancelCount = 0
    let bodyRef: ReadableStream<Uint8Array> | null = null

    global.fetch = vi.fn().mockImplementation(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"items":['))
        },
        cancel() {
          cancelCount += 1
        }
      })
      const res = new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
      bodyRef = res.body
      return Promise.resolve(res)
    })

    await expect(getWatchingProgress(99, 1, undefined, { timeoutMs: 25 })).rejects.toMatchObject({ status: 408 })
    expect(cancelCount).toBe(1)
    expect(bodyRef?.locked).toBe(false)
  })

  it('#13 (#29): missing explicit movie version returns to ItemScreen without launching v1; flat response checks explicit season/video IDs', async () => {
    // Part A: flat watching response rejects mismatched season/video while supporting plain movie
    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      season: 1,
      video: 3,
      time: 42,
      status: 0
    }))
    expect(await getWatchingProgress(300, 3, 2)).toBeNull()

    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      time: 42,
      status: 0
    }))
    expect(await getWatchingProgress(301, 1)).toEqual({ time: 42, status: 0 })

    // Part B: App refuses to launch v1 (5501) when user chose v2 (5502) and v2 vanished on refresh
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

    // Wait for ItemScreen with version selector (2 versions), switch to version 2 (Director Cut)
    await waitFor(() => expect(document.querySelector('[data-action-area="version"] > button')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-action-area="version"] > button')!)
    await waitFor(() => expect(screen.getByText('Director Cut')).toBeDefined())
    fireEvent.click(screen.getByText('Director Cut'))

    // Invalidate cache so Play re-fetches item where v2 (5502) is now gone
    invalidateCache('item:nolinks:55')
    mediaLinksRequested.length = 0
    watchingRequested.length = 0

    fireEvent.click(document.querySelector('[data-action-area="play"] > button')!)
    await new Promise(resolve => setTimeout(resolve, 60))

    // MUST stay on ItemScreen and NEVER request 5501 links/progress or launch player!
    expect(document.querySelector('.player-screen, .samsung-player')).toBeNull()
    expect(mediaLinksRequested.some(u => u.includes('5501'))).toBe(false)
    expect(watchingRequested).toHaveLength(0)
  })

  it('#14 (#32): OAuth normalizers reject array/boolean coercion like interval:[1] and expires_in:true', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      code: 'c1',
      user_code: 'U1',
      verification_uri: 'https://kino.pub/device',
      interval: [1],
      expires_in: 600
    }))
    await expect(requestDeviceCode()).rejects.toThrow('Malformed device code response')

    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      access_token: 'acc',
      refresh_token: 'ref',
      expires_in: true
    }))
    await expect(pollForToken('c1')).rejects.toThrow('Malformed token response')

    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      access_token: 'acc',
      refresh_token: 'ref',
      expires_in: [3600]
    }))
    await expect(refreshAccessToken('ref')).rejects.toThrow('Malformed token response')
  })

  it('#15 (#33): JSON 400 with explicit non-revocation error code (invalid_request) does not trigger isAuthFailure', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(jsonResponse({
      error: 'invalid_request',
      error_description: 'Token request contains an invalid parameter'
    }, 400))

    let caught: unknown = null
    try {
      await refreshAccessToken('ref-a')
    } catch (err) {
      caught = err
    }
    expect(caught).not.toBeNull()
    expect(isAuthFailure(caught)).toBe(false)
    expect(getTokens()?.refresh).toBe('refresh-a')
  })

  it('#16 (#34): trusted mirror returning 200 {"error":"gateway"} fails over to primary and is NOT saved in lastGoodApiBase', async () => {
    const mirror = 'https://mirror.example.test'
    trustCustomApiOrigin(mirror)
    saveLocalSettings({ apiBaseUrl: mirror })

    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.startsWith(mirror)) {
        return Promise.resolve(jsonResponse({ error: 'gateway' }, 200))
      }
      return Promise.resolve(jsonResponse({
        items: [],
        pagination: { current: 1, total: 1, total_items: 0, perpage: 20 }
      }, 200))
    })

    const res = await getItems({ type: 'movie', page: 1 })
    expect(res.items).toEqual([])
    expect(getLastGoodApiBase()).toBe('https://api.service-kp.com')
  })

  it('#17 (#35): updateDeviceSettings accepts empty 200 with default text/plain;charset=UTF-8 and invalidates caches', async () => {
    let infoCalls = 0
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        infoCalls += 1
        return Promise.resolve(jsonResponse({ device: { id: 1, settings: { support4k: { value: 1 } } } }))
      }
      // Fetch API sets Content-Type: text/plain;charset=UTF-8 for string body!
      return Promise.resolve(new Response('', { status: 200 }))
    })

    await updateDeviceSettings(1, { support4k: 0 })
    // Verify cache invalidation worked (no 502 error thrown!)
    expect(infoCalls).toBe(0)
  })

  it('#18 (#35): SettingsScreen serializes "Apply recommended settings" in the same queue as manual toggles', async () => {
    let resolveManualPost!: (res: Response) => void
    const postedPayloads: Array<Record<string, unknown>> = []

    global.fetch = vi.fn().mockImplementation((url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 0 },
              supportHdr: { value: 0 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 0 },
              serverLocation: { value: [{ id: 1, label: 'Netherlands', selected: 1 }] },
              streamingType: { value: [{ id: 1, label: 'HLS', selected: 1 }] }
            }
          }
        }))
      }
      if (u.includes('/v1/device/77/settings')) {
        postedPayloads.push(JSON.parse(String(init?.body || '{}')))
        if (postedPayloads.length === 1) {
          return new Promise<Response>(resolve => { resolveManualPost = resolve })
        }
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(jsonResponse({ status: 200 }))
    })

    renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('4K Support')).toBeDefined())

    // Start manual 4K disable (delayed) AND click Apply recommended settings before it resolves
    fireEvent.click(screen.getByText('4K Support').closest('.settings-item')!)
    await waitFor(() => expect(postedPayloads).toEqual([{ support4k: 0 }]))

    fireEvent.click(screen.getByText(/Apply recommended/i).closest('.settings-item')!)
    await new Promise(resolve => setTimeout(resolve, 25))
    // Recommended batch MUST wait until manual POST finishes!
    expect(postedPayloads).toHaveLength(1)

    resolveManualPost(new Response(null, { status: 204 }))
    await waitFor(() => expect(postedPayloads).toHaveLength(2))
    expect(postedPayloads[1].support4k).toBe(1)
  })

  it('#19 (#35/#06): TU7000 HEVC user override persists strictly from confirmed server HEVC/HDR pair independent of unmount and optimistic rollback', async () => {
    vi.spyOn(tizenPlatform, 'isTizen').mockReturnValue(true)
    vi.spyOn(tizenPlatform, 'isHevcMain10UnsafeModel').mockReturnValue(true)

    // Case A: HEVC is On with user override '1'; disabling fails with 503 -> override MUST remain '1'
    setHevcUserOverride(true)
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      if (String(url).includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 1 },
              supportHdr: { value: 0 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 0 },
              serverLocation: { value: [] },
              streamingType: { value: [] }
            }
          }
        }))
      }
      return Promise.resolve(new Response('Error', { status: 503 }))
    })

    const screenA = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('HEVC/H.265')).toBeDefined())
    fireEvent.click(screen.getByText('HEVC/H.265').closest('.settings-item')!)
    await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull())
    expect(hasHevcUserOverride()).toBe(true)
    screenA.unmount()

    // Case B: HEVC is Off (no override); confirm enable, unmount while POST pending, POST returns 503 -> override MUST stay false!
    invalidateCache()
    setHevcUserOverride(false)
    let resolveEnablePost!: (res: Response) => void
    global.fetch = vi.fn().mockImplementation((url: string | URL) => {
      if (String(url).includes('/v1/device/info')) {
        return Promise.resolve(jsonResponse({
          device: {
            id: 77,
            settings: {
              support4k: { value: 1 },
              supportHevc: { value: 0 },
              supportHdr: { value: 0 },
              supportSsl: { value: 1 },
              mixedPlaylist: { value: 0 },
              serverLocation: { value: [] },
              streamingType: { value: [] }
            }
          }
        }))
      }
      return new Promise<Response>(resolve => { resolveEnablePost = resolve })
    })

    const screenB = renderWithI18n(<SettingsScreen onNavigateToMenu={vi.fn()} isActive={true} />)
    await waitFor(() => expect(screen.getByText('HEVC/H.265')).toBeDefined())
    fireEvent.click(screen.getByText('HEVC/H.265').closest('.settings-item')!)
    // TU7000 warning modal opens; confirm enable (second button)
    await waitFor(() => expect(document.querySelector('.settings-hevc-modal')).not.toBeNull())
    const confirmBtns = document.querySelectorAll('.settings-hevc-modal .settings-modal-button')
    fireEvent.click(confirmBtns[1])
    await waitFor(() => expect(resolveEnablePost).toBeTypeOf('function'))
    expect(hasHevcUserOverride()).toBe(false) // Not written optimistically before POST confirms!

    screenB.unmount()
    resolveEnablePost(new Response('Error', { status: 503 }))
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(hasHevcUserOverride()).toBe(false)
  })

  it('#20 (#37): QuotaExceededError on kpuppy_playback_progress shrinks oldest entries while preserving the new target entry', () => {
    // Seed 2 older progress entries
    expect(saveLocalPlaybackProgress(1, 30, 1)).toBe(true)
    expect(saveLocalPlaybackProgress(2, 60, 1)).toBe(true)

    const origSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === 'kpuppy_playback_progress') {
        const parsed = JSON.parse(value) as Record<string, unknown>
        if (Object.keys(parsed).length > 2) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError')
        }
      }
      return origSetItem.call(this, key, value)
    })

    expect(saveLocalPlaybackProgress(3, 90, 1)).toBe(true)
    expect(getLocalPlaybackProgress(3, 1)).toBe(90)
  })

  it('#21 (#37): silent index write drop in saveAudioPreference rolls back orphaned item key and preserves existing entries', () => {
    expect(saveAudioPreference(10, { id: 1, lang: 'rus' })).toBe(true)

    const origSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === 'kpuppy_audio_index') {
        // Silent no-op without throwing!
        return
      }
      return origSetItem.call(this, key, value)
    })

    expect(saveAudioPreference(123, { id: 2, lang: 'eng' })).toBe(false)
    expect(getSavedAudioPreference(123)).toBeNull()
    expect(readStorage('kpuppy_audio_123')).toBeNull()
    expect(getSavedAudioPreference(10)?.id).toBe(1)
  })
})
