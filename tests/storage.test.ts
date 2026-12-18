import { describe, it, expect, beforeEach } from 'vitest'
import {
  saveTokens,
  getTokens,
  clearTokens,
  isAuthenticated,
  Tokens,
  saveLocalPlaybackProgress,
  getLocalPlaybackProgress,
  getSavedDisplayModePreference,
  saveDisplayModePreference,
  DISPLAY_MODE_PREF_LIMIT,
  normalizeApiBaseUrl,
  sanitizeHiddenMenuItems,
  PROTECTED_MENU_ITEMS,
  saveLocalSettings,
  getLocalSettings
} from '../src/storage'

describe('storage', () => {
  beforeEach(() => {
    localStorage.removeItem('kpuppy_tokens')
    localStorage.removeItem('kpuppy_settings')
    localStorage.removeItem('kpuppy_playback_progress')
  })

  describe('getLocalSettings defaults', () => {
    it('defaults to builtin player, auto quality, continue watching on', async () => {
      const { getLocalSettings } = await import('../src/storage')
      expect(getLocalSettings()).toEqual({
        defaultQuality: 'auto',
        playerType: 'builtin',
        showContinueWatching: true,
        pinSideMenu: false
      })
    })
  })

  describe('saveTokens', () => {
    it('stores tokens to localStorage', () => {
      const tokens: Tokens = {
        access: 'test-access-token',
        refresh: 'test-refresh-token',
        expiresAt: Date.now() + 3600000
      }

      saveTokens(tokens)

      const stored = localStorage.getItem('kpuppy_tokens')
      expect(stored).not.toBeNull()
      expect(JSON.parse(stored!)).toEqual(tokens)
    })
  })

  describe('getTokens', () => {
    it('retrieves stored tokens', () => {
      const tokens: Tokens = {
        access: 'test-access-token',
        refresh: 'test-refresh-token',
        expiresAt: Date.now() + 3600000
      }

      localStorage.setItem('kpuppy_tokens', JSON.stringify(tokens))

      const result = getTokens()
      expect(result).toEqual(tokens)
    })

    it('returns null when storage is empty', () => {
      const result = getTokens()
      expect(result).toBeNull()
    })

    it('returns null for invalid JSON', () => {
      localStorage.setItem('kpuppy_tokens', 'invalid-json')

      const result = getTokens()
      expect(result).toBeNull()
    })
  })

  describe('clearTokens', () => {
    it('removes all tokens from storage', () => {
      const tokens: Tokens = {
        access: 'test-access-token',
        refresh: 'test-refresh-token',
        expiresAt: Date.now() + 3600000
      }

      localStorage.setItem('kpuppy_tokens', JSON.stringify(tokens))
      clearTokens()

      expect(localStorage.getItem('kpuppy_tokens')).toBeNull()
    })
  })

  describe('isAuthenticated', () => {
    it('returns false when no tokens exist', () => {
      expect(isAuthenticated()).toBe(false)
    })

    it('returns false when token is expired', () => {
      const tokens: Tokens = {
        access: 'test-access-token',
        refresh: 'test-refresh-token',
        expiresAt: Date.now() - 1000
      }

      localStorage.setItem('kpuppy_tokens', JSON.stringify(tokens))

      expect(isAuthenticated()).toBe(false)
    })

    it('returns true when token is valid', () => {
      const tokens: Tokens = {
        access: 'test-access-token',
        refresh: 'test-refresh-token',
        expiresAt: Date.now() + 3600000
      }

      localStorage.setItem('kpuppy_tokens', JSON.stringify(tokens))

      expect(isAuthenticated()).toBe(true)
    })
  })

  describe('safe localStorage helpers', () => {
    it('does not throw when localStorage is unavailable and uses explicit in-memory token fallback', async () => {
      const {
        readStorage,
        writeStorage,
        removeStorage,
        getTokens,
        saveTokens,
        clearTokens,
        isTokenStorageFallbackActive
      } = await import('../src/storage')
      const original = globalThis.localStorage
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem: () => { throw new Error('disabled') },
          setItem: () => { throw new Error('disabled') },
          removeItem: () => { throw new Error('disabled') },
        }
      })

      try {
        expect(() => readStorage('kpuppy_tokens')).not.toThrow()
        expect(readStorage('kpuppy_tokens')).toBeNull()
        expect(() => writeStorage('kpuppy_tokens', '{}')).not.toThrow()
        expect(writeStorage('kpuppy_tokens', '{}')).toBe(false)
        expect(() => removeStorage('kpuppy_tokens')).not.toThrow()
        expect(saveTokens({ access: 'a', refresh: 'r', expiresAt: 1 })).toBe(false)
        expect(isTokenStorageFallbackActive()).toBe(true)
        expect(getTokens()).toEqual({ access: 'a', refresh: 'r', expiresAt: 1 })
        clearTokens()
        expect(isTokenStorageFallbackActive()).toBe(false)
        expect(getTokens()).toBeNull()
      } finally {
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: original
        })
      }
    })
  })

  describe('local playback progress', () => {
    it('stores and reads the last position', () => {
      saveLocalPlaybackProgress(10, 321, 1)
      expect(getLocalPlaybackProgress(10, 1)).toBe(321)
    })

    it('keeps movie and episode positions separate', () => {
      saveLocalPlaybackProgress(10, 100, 1)
      saveLocalPlaybackProgress(10, 200, 2, 1)
      expect(getLocalPlaybackProgress(10, 1)).toBe(100)
      expect(getLocalPlaybackProgress(10, 2, 1)).toBe(200)
    })
  })

  describe('display mode per-item preferences and API base normalization', () => {
    it('stores per-item display mode overrides and evicts oldest beyond LRU cap', () => {
      localStorage.clear()
      saveDisplayModePreference(101, 'fullscreen')
      expect(getSavedDisplayModePreference(101)).toBe('fullscreen')

      for (let id = 1; id <= DISPLAY_MODE_PREF_LIMIT + 5; id++) {
        saveDisplayModePreference(id, 'auto')
      }
      expect(getSavedDisplayModePreference(1)).toBeNull()
      expect(getSavedDisplayModePreference(DISPLAY_MODE_PREF_LIMIT + 5)).toBe('auto')
    })

    it('normalizes valid https apiBaseUrl and rejects http/userinfo/invalid values', () => {
      expect(normalizeApiBaseUrl('https://mirror.example.com///')).toBe('https://mirror.example.com')
      expect(normalizeApiBaseUrl('https://mirror.example.com:8443/kp/')).toBe('https://mirror.example.com:8443/kp')
      expect(normalizeApiBaseUrl('http://10.0.0.5:8080/kp/')).toBeUndefined()
      expect(normalizeApiBaseUrl('https://user:pass@mirror.example.com')).toBeUndefined()
      expect(normalizeApiBaseUrl('ftp://invalid.example')).toBeUndefined()
      expect(normalizeApiBaseUrl('not-a-url')).toBeUndefined()

      saveLocalSettings({ apiBaseUrl: 'https://mirror.example.com/' })
      expect(getLocalSettings().apiBaseUrl).toBe('https://mirror.example.com')

      saveLocalSettings({ apiBaseUrl: undefined })
      expect(getLocalSettings().apiBaseUrl).toBeUndefined()
    })

    it('persists hideAnime, showActorPortraits, and sanitized hiddenMenuItems protecting home/settings/user', () => {
      expect(PROTECTED_MENU_ITEMS).toEqual(['home', 'settings', 'user'])
      expect(sanitizeHiddenMenuItems(['home', '3d', 'settings', 'concerts', 'user', '3d', ''])).toEqual(['3d', 'concerts'])

      saveLocalSettings({ hideAnime: true, showActorPortraits: false, hiddenMenuItems: ['home', '3d', 'settings', 'user', 'livetv'] })
      const loaded = getLocalSettings()
      expect(loaded.hideAnime).toBe(true)
      expect(loaded.showActorPortraits).toBe(false)
      expect(loaded.hiddenMenuItems).toEqual(['3d', 'livetv'])

      saveLocalSettings({ hiddenMenuItems: [] })
      expect(getLocalSettings().hiddenMenuItems).toBeUndefined()
    })
  })
})
