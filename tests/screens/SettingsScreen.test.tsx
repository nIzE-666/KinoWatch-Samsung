import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/preact'
import { h } from 'preact'
import { SettingsScreen } from '../../src/screens/SettingsScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'
import * as speedtest from '../../src/api/speedtest'
import * as storage from '../../src/storage'

vi.mock('../../src/storage', () => ({
  getLocalSettings: vi.fn(() => ({ defaultQuality: 'auto', playerType: 'native', language: 'en', showContinueWatching: true, pinSideMenu: false })),
  saveLocalSettings: vi.fn(),
  sanitizeHiddenMenuItems: vi.fn((items?: ReadonlyArray<string> | null) =>
    Array.isArray(items)
      ? items.filter(id => typeof id === 'string' && id.trim() && !['home', 'settings', 'user'].includes(id.trim()))
      : []
  ),
  normalizeApiBaseUrl: (raw?: string | null) => {
    if (typeof raw !== 'string') return undefined
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const schemeIdx = trimmed.indexOf('://')
    if (schemeIdx === -1) return undefined
    const afterScheme = trimmed.slice(schemeIdx + 3)
    const authorityEnd = afterScheme.search(/[/?#]/)
    const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
    if (!authority || authority.includes('@')) return undefined
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return undefined
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
    } catch {
      return undefined
    }
  },
  isTrustedDefaultApiBase: (raw?: string | null) => raw?.trim().replace(/\/+$/, '') === 'https://api.service-kp.com',
  trustCustomApiOrigin: vi.fn(),
  revokeTrustedCustomApiOrigin: vi.fn(),
  getAuthSessionGeneration: vi.fn(() => 0)
}))

vi.mock('../../src/preferredDefaults', () => ({
  applyPreferredDeviceDefaults: vi.fn(() => Promise.resolve()),
  isHevcMain10UnsafeModel: vi.fn(() => false),
  setHevcUserOverride: vi.fn(),
}))

vi.mock('../../src/api/speedtest', async () => {
  const actual = await vi.importActual<typeof import('../../src/api/speedtest')>('../../src/api/speedtest')
  return {
    ...actual,
    runSpeedtest: vi.fn()
  }
})

vi.mock('../../src/api/kinopub', () => ({
  DEFAULT_API_BASE_URL: 'https://api.service-kp.com',
  getActiveApiBaseUrl: vi.fn(() => 'https://api.service-kp.com'),
  setLastGoodApiBase: vi.fn(),
  getDeviceInfo: vi.fn(() => Promise.resolve({
    id: 1,
    settings: {
      support4k: 1,
      supportHevc: 1,
      supportHdr: 0,
      supportSsl: 1,
      mixedPlaylist: 0,
      serverLocation: [],
      streamingType: [],
    }
  })),
  updateDeviceSettings: vi.fn(() => Promise.resolve()),
  runWithAuthSessionGeneration: vi.fn((_gen: number, fn: () => unknown) => fn()),
}))

function renderWithI18n(component: preact.ComponentChild) {
  return render(
    <I18nProvider>
      {component}
    </I18nProvider>
  )
}

describe('SettingsScreen', () => {
  const mockNavigateToMenu = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
  })

  describe('rendering', () => {
    it('shows title', async () => {
      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        expect(screen.getByText('Settings')).toBeDefined()
      })
    })

    it('renders settings screen container', async () => {
      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        const settingsScreen = document.querySelector('.settings-screen')
        expect(settingsScreen).toBeDefined()
      })
    })

    it('shows settings sections after loading', async () => {
      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        const sections = document.querySelectorAll('.settings-section')
        expect(sections.length).toBeGreaterThan(0)
      })
    })

    it('shows settings items', async () => {
      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        const items = document.querySelectorAll('.settings-item')
        expect(items.length).toBeGreaterThan(0)
      })
    })

    it('shows toggle controls for toggle settings', async () => {
      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        const toggles = document.querySelectorAll('.settings-toggle')
        expect(toggles.length).toBeGreaterThan(0)
      })
    })
  })

  describe('focus state', () => {
    it('shows focused state on first item', async () => {
      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        const focusedItem = document.querySelector('.settings-item.focused')
        expect(focusedItem).toBeDefined()
      })
    })
  })

  describe('error handling', () => {
    it('handles API error gracefully', async () => {
      vi.mocked(kinopub.getDeviceInfo).mockRejectedValueOnce(new Error('API Error'))

      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      await waitFor(() => {
        const settingsScreen = document.querySelector('.settings-screen')
        expect(settingsScreen).toBeDefined()
      })
    })

    it('keeps Left and Back active to reach menu while loading', () => {
      vi.mocked(kinopub.getDeviceInfo).mockImplementationOnce(() => new Promise(() => {}))

      renderWithI18n(
        <SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />
      )

      fireEvent.keyDown(document, { keyCode: 37 }) // Left
      fireEvent.keyDown(document, { keyCode: 10009 }) // Tizen Back
      expect(mockNavigateToMenu).toHaveBeenCalledTimes(2)
    })
  })

  describe('speedtest, AC-3 toggle, and API mirror controls', () => {
    it('runs CDN speedtest, marks fastest server, and applies selected server on Enter', async () => {
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValueOnce({
        id: 7,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [
            { id: 10, label: 'Netherlands', selected: 1 },
            { id: 20, label: 'Germany', selected: 0 }
          ],
          streamingType: []
        }
      })
      vi.mocked(speedtest.runSpeedtest).mockImplementationOnce(async (servers, opts) => {
        const r0: speedtest.SpeedtestResult = {
          serverId: servers[0].id,
          label: servers[0].label,
          region: 'nl',
          status: 'done',
          latencyMs: 42,
          speedMbps: 55.2,
          bytesRead: 4_000_000
        }
        const r1: speedtest.SpeedtestResult = {
          serverId: servers[1].id,
          label: servers[1].label,
          region: 'de',
          status: 'done',
          latencyMs: 28,
          speedMbps: 92.4,
          bytesRead: 4_000_000
        }
        opts?.onProgress?.(r0, 0, 2)
        opts?.onProgress?.(r1, 1, 2)
        return [r0, r1]
      })

      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => expect(screen.getByText('Server Speedtest')).toBeDefined())

      fireEvent.click(screen.getByText('Server Speedtest'))
      await waitFor(() => expect(screen.getByText('Fastest')).toBeDefined())
      expect(screen.getByText('28 ms · 92.4 Mbps')).toBeDefined()

      // Move down to Germany (row 1) and press Enter -> applies serverLocation: 20.
      fireEvent.keyDown(document, { keyCode: 40 })
      fireEvent.keyDown(document, { keyCode: 13 })

      await waitFor(() => expect(kinopub.updateDeviceSettings).toHaveBeenCalledWith(7, { serverLocation: 20 }))
      expect(document.querySelector('.settings-speedtest-modal')).toBeNull()
    })

    it('toggles preferAc3 and persists it via saveLocalSettings', async () => {
      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => expect(screen.getByText('Prefer AC-3 (ac3default=1)')).toBeDefined())

      fireEvent.click(screen.getByText('Prefer AC-3 (ac3default=1)'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ preferAc3: true })
    })

    it('validates, saves, and resets API mirror URL via Settings modal', async () => {
      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => expect(screen.getByText('API Mirror')).toBeDefined())
      expect(screen.getByText('api.service-kp.com')).toBeDefined()

      fireEvent.click(screen.getByText('API Mirror'))
      const input = document.querySelector('.settings-mirror-input') as HTMLInputElement
      expect(input).not.toBeNull()

      // Invalid URL shows validation error and does not save.
      fireEvent.input(input, { target: { value: 'ftp://bad.host' } })
      fireEvent.click(screen.getByText('Save mirror'))
      expect(screen.getByRole('alert')).toBeDefined()
      expect(storage.saveLocalSettings).not.toHaveBeenCalled()

      // Valid custom HTTPS mirror requires explicit origin trust confirmation before saving.
      fireEvent.input(input, { target: { value: 'https://mirror.example.com/' } })
      fireEvent.click(screen.getByText('Save mirror'))
      expect(storage.saveLocalSettings).not.toHaveBeenCalled()
      expect(screen.getByRole('status').textContent).toContain('https://mirror.example.com')

      fireEvent.click(screen.getByText('Trust & save'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ apiBaseUrl: 'https://mirror.example.com' })
      expect(kinopub.setLastGoodApiBase).toHaveBeenCalledWith(null)

      // Re-open and reset to default.
      fireEvent.click(screen.getByText('API Mirror'))
      fireEvent.click(screen.getByText('Reset to default (api.service-kp.com)'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ apiBaseUrl: undefined })
      expect(kinopub.setLastGoodApiBase).toHaveBeenCalledWith(null)
    })

    it('aborts in-flight speedtest cleanly when Back is pressed', async () => {
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValueOnce({
        id: 7,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [{ id: 10, label: 'Netherlands', selected: 1 }],
          streamingType: []
        }
      })
      let capturedSignal: AbortSignal | undefined
      vi.mocked(speedtest.runSpeedtest).mockImplementationOnce((_servers, opts) => {
        capturedSignal = opts?.signal
        return new Promise(() => {})
      })

      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => expect(screen.getByText('Server Speedtest')).toBeDefined())

      fireEvent.click(screen.getByText('Server Speedtest'))
      expect(document.querySelector('.settings-speedtest-modal')).not.toBeNull()
      expect(capturedSignal?.aborted).toBe(false)

      fireEvent.keyDown(document, { keyCode: 10009 }) // Back
      expect(capturedSignal?.aborted).toBe(true)
      expect(document.querySelector('.settings-speedtest-modal')).toBeNull()
    })

    it('toggles hideAnime, showActorPortraits, and optional SideMenu sections in Settings', async () => {
      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => {
        expect(screen.getByText('Hide anime')).toBeDefined()
        expect(screen.getByText('Actor portraits')).toBeDefined()
        expect(screen.getByText('Menu sections')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Hide anime'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ hideAnime: true })

      fireEvent.click(screen.getByText('Actor portraits'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ showActorPortraits: false })

      fireEvent.click(screen.getByText('Menu sections'))
      await waitFor(() => {
        expect(document.querySelector('.settings-menu-modal')).not.toBeNull()
      })
      // Protected sections (Home, Settings, Profile) must not appear inside the toggleable rows.
      const rowsList = document.querySelector('.settings-menu-sections-list') as HTMLElement
      expect(rowsList.textContent).not.toContain('Home')
      expect(rowsList.textContent).not.toContain('Settings')
      expect(rowsList.textContent).not.toContain('Profile')

      // Enter toggles the first optional section ('search') off.
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ hiddenMenuItems: ['search'] })

      // Back closes the modal cleanly.
      fireEvent.keyDown(document, { keyCode: 10009 })
      expect(document.querySelector('.settings-menu-modal')).toBeNull()
    })

    it('toggles enableIntroSkip, autoSkipIntro, and showEpisodeSchedule settings', async () => {
      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => {
        expect(screen.getByText('Skip intros (IntroDB)')).toBeDefined()
        expect(screen.getByText('Auto-skip intro')).toBeDefined()
        expect(screen.getByText('Episode schedule (TVMaze)')).toBeDefined()
      })

      fireEvent.click(screen.getByText('Skip intros (IntroDB)'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ enableIntroSkip: false })

      fireEvent.click(screen.getByText('Auto-skip intro'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ autoSkipIntro: true })

      fireEvent.click(screen.getByText('Episode schedule (TVMaze)'))
      expect(storage.saveLocalSettings).toHaveBeenCalledWith({ showEpisodeSchedule: false })
    })

    it('scrolls .settings-screen vertically to keep lower focused rows visible on 1080p', async () => {
      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => {
        expect(document.querySelectorAll('.settings-item').length).toBeGreaterThan(8)
      })

      const screenEl = document.querySelector('.settings-screen') as HTMLElement
      Object.defineProperty(screenEl, 'clientHeight', { value: 900, configurable: true })
      screenEl.scrollTop = 0

      // Switch to Local Settings column (col 1, 13 items tall on 1080p)
      fireEvent.keyDown(document, { keyCode: 39 })
      const col1Items = document.querySelectorAll('.settings-section:nth-child(2) .settings-item')
      col1Items.forEach((el, idx) => {
        Object.defineProperty(el, 'offsetTop', { value: 180 + idx * 92, configurable: true })
        Object.defineProperty(el, 'offsetHeight', { value: 76, configurable: true })
      })

      // Move down to row 10 (y = 1100 + 76 = 1176 > 900 - 80 = 820)
      for (let i = 0; i < 10; i += 1) {
        fireEvent.keyDown(document, { keyCode: 40 })
      }
      await waitFor(() => {
        expect(screenEl.scrollTop).toBeGreaterThan(200)
      })

      // Returning to row 0 resets scrollTop back to 0 so section title is visible.
      for (let i = 0; i < 10; i += 1) {
        fireEvent.keyDown(document, { keyCode: 38 })
      }
      await waitFor(() => {
        expect(screenEl.scrollTop).toBe(0)
      })
    })

    it('wraps speedtest modal in dark overlay backdrop and ignores Enter while speedtest is running', async () => {
      vi.mocked(kinopub.getDeviceInfo).mockResolvedValueOnce({
        id: 7,
        settings: {
          support4k: 1,
          supportHevc: 0,
          supportHdr: 0,
          supportSsl: 1,
          mixedPlaylist: 0,
          serverLocation: [
            { id: 10, label: 'Netherlands', selected: 1 },
            { id: 20, label: 'Germany', selected: 0 }
          ],
          streamingType: []
        }
      })
      vi.mocked(speedtest.runSpeedtest).mockImplementationOnce(() => new Promise(() => {}))

      renderWithI18n(<SettingsScreen onNavigateToMenu={mockNavigateToMenu} isActive={true} />)
      await waitFor(() => expect(screen.getByText('Server Speedtest')).toBeDefined())

      fireEvent.click(screen.getByText('Server Speedtest'))
      expect(document.querySelector('.settings-modal-overlay')).not.toBeNull()
      expect(document.querySelector('.settings-speedtest-modal')).not.toBeNull()

      // Pressing Enter mid-test must not close the modal or apply a half-tested server.
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(document.querySelector('.settings-speedtest-modal')).not.toBeNull()
      expect(kinopub.updateDeviceSettings).not.toHaveBeenCalled()
    })
  })
})
