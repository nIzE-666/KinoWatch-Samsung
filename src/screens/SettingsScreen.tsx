import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'preact/hooks'
import {
  DEFAULT_API_BASE_URL,
  getActiveApiBaseUrl,
  getDeviceInfo,
  runWithAuthSessionGeneration,
  setLastGoodApiBase,
  updateDeviceSettings,
  DeviceSettings,
  SelectOption
} from '../api/kinopub'
import { invalidateCache } from '../api/cache'
import { abortActiveIntroDbRequests, clearIntroDbCache } from '../api/introdb'
import { abortActiveTvMazeRequests, clearTvMazeCache } from '../api/tvmaze'
import {
  findFastestSpeedtestResult,
  runSpeedtest,
  type SpeedtestResult
} from '../api/speedtest'
import {
  getAuthSessionGeneration,
  getLocalSettings,
  isTrustedDefaultApiBase,
  normalizeApiBaseUrl,
  revokeTrustedCustomApiOrigin,
  sanitizeHiddenMenuItems,
  saveLocalSettings,
  trustCustomApiOrigin,
  VideoQuality,
  PlayerType
} from '../storage'
import { applyPreferredDeviceDefaults, isHevcMain10UnsafeModel, setHevcUserOverride } from '../preferredDefaults'
import { LoadingState } from '../components/LoadingSpinner'
import { OPTIONAL_MENU_CONFIGS } from '../components/SideMenu'
import { useKeyboardNavigation } from '../hooks'
import { useI18n, Language } from '../i18n'
import '../styles/settings.css'

function focusElementSafely(el: HTMLElement | null): void {
  if (!el || !el.isConnected) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    el.focus()
  }
}

function extractHostLabel(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

const QUALITY_OPTIONS: { id: VideoQuality; labelKey: keyof typeof import('../i18n/translations').translations.en }[] = [
  { id: 'auto', labelKey: 'qualityAuto' },
  { id: '2160p', labelKey: 'quality4k' },
  { id: '1080p', labelKey: 'quality1080p' },
  { id: '720p', labelKey: 'quality720p' },
  { id: '480p', labelKey: 'quality480p' },
]

const PLAYER_OPTIONS: { id: PlayerType; labelKey: keyof typeof import('../i18n/translations').translations.en }[] = [
  { id: 'native', labelKey: 'playerNative' },
  { id: 'builtin', labelKey: 'playerBuiltin' },
]

interface SettingsScreenProps {
  onNavigateToMenu: () => void
  isActive: boolean
}

type SettingType = 'toggle' | 'select' | 'language' | 'action'

interface SettingItem {
  id: string
  labelKey: keyof typeof import('../i18n/translations').translations.en
  descriptionKey?: keyof typeof import('../i18n/translations').translations.en
  type: SettingType
  key?: keyof DeviceSettings
  section: 'client' | 'local'
}

const ALL_SETTINGS: SettingItem[] = [
  { id: 'support4k', labelKey: 'support4k', type: 'toggle', key: 'support4k', section: 'client' },
  { id: 'supportHevc', labelKey: 'supportHevc', type: 'toggle', key: 'supportHevc', section: 'client' },
  { id: 'supportHdr', labelKey: 'supportHdr', type: 'toggle', key: 'supportHdr', section: 'client' },
  { id: 'supportSsl', labelKey: 'supportSsl', type: 'toggle', key: 'supportSsl', section: 'client' },
  { id: 'mixedPlaylist', labelKey: 'mixedPlaylist', type: 'toggle', key: 'mixedPlaylist', section: 'client' },
  { id: 'serverLocation', labelKey: 'server', type: 'select', key: 'serverLocation', section: 'client' },
  { id: 'speedtest', labelKey: 'speedtest', type: 'action', section: 'client' },
  { id: 'streamingType', labelKey: 'streaming', type: 'select', key: 'streamingType', section: 'client' },
  { id: 'applyRecommended', labelKey: 'applyRecommendedSettings', type: 'action', section: 'client' },
  { id: 'quality', labelKey: 'quality', type: 'select', section: 'local' },
  { id: 'player', labelKey: 'player', type: 'select', section: 'local' },
  { id: 'preferAc3', labelKey: 'preferAc3', type: 'toggle', section: 'local' },
  { id: 'apiMirror', labelKey: 'apiMirror', type: 'action', section: 'local' },
  { id: 'showContinueWatching', labelKey: 'showContinueWatching', type: 'toggle', section: 'local' },
  { id: 'hideAnime', labelKey: 'hideAnime', type: 'toggle', section: 'local' },
  { id: 'showActorPortraits', labelKey: 'showActorPortraits', type: 'toggle', section: 'local' },
  { id: 'enableIntroSkip', labelKey: 'enableIntroSkip', descriptionKey: 'enableIntroSkipDesc', type: 'toggle', section: 'local' },
  { id: 'autoSkipIntro', labelKey: 'autoSkipIntro', type: 'toggle', section: 'local' },
  { id: 'showEpisodeSchedule', labelKey: 'showEpisodeSchedule', descriptionKey: 'showEpisodeScheduleDesc', type: 'toggle', section: 'local' },
  { id: 'disableExternalMetadata', labelKey: 'disableExternalMetadata', descriptionKey: 'disableExternalMetadataDesc', type: 'action', section: 'local' },
  { id: 'pinSideMenu', labelKey: 'pinSideMenu', type: 'toggle', section: 'local' },
  { id: 'menuSections', labelKey: 'menuSections', type: 'action', section: 'local' },
  { id: 'language', labelKey: 'language', type: 'language', section: 'local' },
]

const PROTECTED_MENU_SET = new Set(['home', 'settings', 'user'])

const CLIENT_SETTING_KEYS: ReadonlyArray<keyof DeviceSettings> = [
  'support4k',
  'supportHevc',
  'supportHdr',
  'supportSsl',
  'mixedPlaylist',
  'serverLocation',
  'streamingType'
]

interface ConfirmedDeviceSettingsEntry {
  settings: DeviceSettings
  revision: number
  changedKeys?: ReadonlyArray<keyof DeviceSettings>
}

type ConfirmedDeviceSettingsListener = (entry: ConfirmedDeviceSettingsEntry) => void

/**
 * Module-scoped serialized write queue and confirmed-state bus keyed by
 * `${authSessionGeneration}:${deviceId}`.
 * Survives SettingsScreen unmount/remount within the same auth session so:
 * - manual writes and "Apply recommended settings" never race (#35),
 * - a remounted screen immediately reflects confirmed writes from an earlier
 *   instance and rolls back failed presets against the latest confirmed server
 *   state instead of a stale cached snapshot,
 * - all state and listeners from superseded auth sessions are pruned on
 *   logout/account switch (#02).
 */
const deviceSettingsSessionQueues = new Map<string, Promise<void>>()
const deviceSettingsConfirmedState = new Map<string, ConfirmedDeviceSettingsEntry>()
const deviceSettingsConfirmedListeners = new Map<string, Set<ConfirmedDeviceSettingsListener>>()
let deviceSettingsConfirmedRevision = 0

function pruneStaleDeviceSettingsSessionState(activeGeneration: number): void {
  const genPrefix = `${activeGeneration}:`
  for (const key of Array.from(deviceSettingsSessionQueues.keys())) {
    if (!key.startsWith(genPrefix)) {
      deviceSettingsSessionQueues.delete(key)
    }
  }
  for (const key of Array.from(deviceSettingsConfirmedState.keys())) {
    if (!key.startsWith(genPrefix)) {
      deviceSettingsConfirmedState.delete(key)
    }
  }
  for (const key of Array.from(deviceSettingsConfirmedListeners.keys())) {
    if (!key.startsWith(genPrefix)) {
      deviceSettingsConfirmedListeners.delete(key)
    }
  }
}

function getConfirmedDeviceSettingsEntry(
  generation: number,
  deviceId: number
): ConfirmedDeviceSettingsEntry | null {
  if (typeof getAuthSessionGeneration === 'function' && getAuthSessionGeneration() !== generation) {
    return null
  }
  return deviceSettingsConfirmedState.get(`${generation}:${deviceId}`) ?? null
}

function seedConfirmedDeviceSettings(
  generation: number,
  deviceId: number,
  settings: DeviceSettings,
  loadStartRevision: number
): ConfirmedDeviceSettingsEntry {
  pruneStaleDeviceSettingsSessionState(generation)
  const key = `${generation}:${deviceId}`
  const existing = deviceSettingsConfirmedState.get(key)
  if (existing && existing.revision > loadStartRevision) {
    return existing
  }
  const entry: ConfirmedDeviceSettingsEntry = {
    settings,
    revision: ++deviceSettingsConfirmedRevision
  }
  deviceSettingsConfirmedState.set(key, entry)
  return entry
}

function publishConfirmedDeviceSettings(
  generation: number,
  deviceId: number,
  settings: DeviceSettings,
  changedKeys?: ReadonlyArray<keyof DeviceSettings>
): ConfirmedDeviceSettingsEntry | null {
  if (typeof getAuthSessionGeneration === 'function' && getAuthSessionGeneration() !== generation) {
    return null
  }
  pruneStaleDeviceSettingsSessionState(generation)
  const key = `${generation}:${deviceId}`
  const entry: ConfirmedDeviceSettingsEntry = {
    settings,
    revision: ++deviceSettingsConfirmedRevision,
    changedKeys
  }
  deviceSettingsConfirmedState.set(key, entry)
  const listeners = deviceSettingsConfirmedListeners.get(key)
  if (listeners) {
    for (const listener of Array.from(listeners)) {
      listener(entry)
    }
  }
  return entry
}

function subscribeConfirmedDeviceSettings(
  generation: number,
  deviceId: number,
  listener: ConfirmedDeviceSettingsListener
): () => void {
  pruneStaleDeviceSettingsSessionState(generation)
  const key = `${generation}:${deviceId}`
  let set = deviceSettingsConfirmedListeners.get(key)
  if (!set) {
    set = new Set()
    deviceSettingsConfirmedListeners.set(key, set)
  }
  set.add(listener)
  return () => {
    const current = deviceSettingsConfirmedListeners.get(key)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) {
      deviceSettingsConfirmedListeners.delete(key)
    }
  }
}

function enqueueDeviceSettingsWrite<T>(
  generation: number,
  deviceId: number,
  task: () => Promise<T>
): Promise<T> {
  pruneStaleDeviceSettingsSessionState(generation)
  const queueKey = `${generation}:${deviceId}`
  const prev = deviceSettingsSessionQueues.get(queueKey) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(task)
  const tail = next.then(() => undefined, () => undefined)
  deviceSettingsSessionQueues.set(queueKey, tail)
  void tail.finally(() => {
    if (deviceSettingsSessionQueues.get(queueKey) === tail) {
      deviceSettingsSessionQueues.delete(queueKey)
    }
  })
  return next
}

function normalizeHiddenMenuList(items?: ReadonlyArray<string> | null): string[] {
  if (typeof sanitizeHiddenMenuItems === 'function') {
    return sanitizeHiddenMenuItems(items)
  }
  if (!Array.isArray(items)) return []
  return items.filter(id => typeof id === 'string' && id.trim() && !PROTECTED_MENU_SET.has(id.trim()))
}

export function SettingsScreen({ onNavigateToMenu, isActive }: SettingsScreenProps) {
  const { t, language, setLanguage, languages } = useI18n()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [deviceId, setDeviceId] = useState<number | null>(null)
  const [settings, setSettings] = useState<DeviceSettings | null>(null)
  const [quality, setQuality] = useState<VideoQuality>(() => getLocalSettings().defaultQuality)
  const [playerType, setPlayerType] = useState<PlayerType>(() => getLocalSettings().playerType)
  const [preferAc3, setPreferAc3] = useState<boolean>(() => Boolean(getLocalSettings().preferAc3))
  const [apiBaseUrl, setApiBaseUrl] = useState<string | undefined>(() => getLocalSettings().apiBaseUrl)
  const [showContinueWatching, setShowContinueWatching] = useState<boolean>(() => getLocalSettings().showContinueWatching)
  const [hideAnime, setHideAnime] = useState<boolean>(() => Boolean(getLocalSettings().hideAnime))
  const [showActorPortraits, setShowActorPortraits] = useState<boolean>(() => getLocalSettings().showActorPortraits !== false)
  const [enableIntroSkip, setEnableIntroSkip] = useState<boolean>(() => getLocalSettings().enableIntroSkip !== false)
  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(() => Boolean(getLocalSettings().autoSkipIntro))
  const [showEpisodeSchedule, setShowEpisodeSchedule] = useState<boolean>(() => getLocalSettings().showEpisodeSchedule !== false)
  const [pinSideMenu, setPinSideMenu] = useState<boolean>(() => getLocalSettings().pinSideMenu)
  const [hiddenMenuItems, setHiddenMenuItems] = useState<string[]>(() => normalizeHiddenMenuList(getLocalSettings().hiddenMenuItems))
  const [focusedCol, setFocusedCol] = useState(0)
  const [focusedRow, setFocusedRow] = useState(0)
  const [expandedSelect, setExpandedSelect] = useState<string | null>(null)
  const [selectFocusIndex, setSelectFocusIndex] = useState(0)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [statusIsError, setStatusIsError] = useState(false)
  const mountedRef = useRef(true)
  const sessionGenRef = useRef<number>(typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0)
  const confirmedSettingsRef = useRef<DeviceSettings | null>(null)
  const appliedConfirmedRevRef = useRef(0)
  const settingSeqRef = useRef<Map<string, number>>(new Map())
  const optimisticPendingKeysRef = useRef<Map<keyof DeviceSettings, number>>(new Map())
  const activeSavesRef = useRef(0)

  // Menu sections visibility modal state
  const [menuSectionsOpen, setMenuSectionsOpen] = useState(false)
  const [menuSectionsFocusIndex, setMenuSectionsFocusIndex] = useState(0)
  const screenRef = useRef<HTMLDivElement | null>(null)
  const selectDropdownRef = useRef<HTMLDivElement | null>(null)
  const speedtestModalRef = useRef<HTMLDivElement | null>(null)
  const mirrorModalRef = useRef<HTMLDivElement | null>(null)
  const hevcModalRef = useRef<HTMLDivElement | null>(null)
  const menuSectionsListRef = useRef<HTMLDivElement | null>(null)
  const wasModalOpenRef = useRef(false)

  // CDN speedtest modal state
  const [speedtestOpen, setSpeedtestOpen] = useState(false)
  const [speedtestRunning, setSpeedtestRunning] = useState(false)
  const [speedtestResults, setSpeedtestResults] = useState<SpeedtestResult[]>([])
  const [speedtestFocusIndex, setSpeedtestFocusIndex] = useState(0)
  const speedtestAbortRef = useRef<AbortController | null>(null)

  // API mirror modal state
  const [mirrorOpen, setMirrorOpen] = useState(false)
  const [mirrorDraft, setMirrorDraft] = useState('')
  const [mirrorError, setMirrorError] = useState<string | null>(null)
  const [mirrorPendingConfirm, setMirrorPendingConfirm] = useState<{ url: string; origin: string } | null>(null)
  const [mirrorFocusIndex, setMirrorFocusIndex] = useState(0)
  const mirrorInputRef = useRef<HTMLInputElement | null>(null)

  // Samsung TU7000 HEVC/HDR warning confirmation modal state
  const [hevcConfirmKey, setHevcConfirmKey] = useState<'supportHevc' | 'supportHdr' | null>(null)
  const [hevcConfirmFocusIndex, setHevcConfirmFocusIndex] = useState(0)

  const abortSpeedtest = useCallback(() => {
    speedtestAbortRef.current?.abort()
    speedtestAbortRef.current = null
    setSpeedtestRunning(false)
  }, [])

  useEffect(() => {
    if (!isActive) {
      abortSpeedtest()
    }
  }, [isActive, abortSpeedtest])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      speedtestAbortRef.current?.abort()
      speedtestAbortRef.current = null
    }
  }, [])

  const applyConfirmedUpdate = useCallback((entry: ConfirmedDeviceSettingsEntry) => {
    if (!mountedRef.current) return
    const sessionGen = sessionGenRef.current
    if (typeof getAuthSessionGeneration === 'function' && getAuthSessionGeneration() !== sessionGen) {
      return
    }
    if (entry.revision <= appliedConfirmedRevRef.current) return
    appliedConfirmedRevRef.current = entry.revision
    confirmedSettingsRef.current = entry.settings
    const keysToSync = entry.changedKeys ?? CLIENT_SETTING_KEYS
    setSettings(prev => {
      if (!prev) return entry.settings
      let changed = false
      const next: DeviceSettings = { ...prev }
      const syncKey = <K extends keyof DeviceSettings>(k: K) => {
        if ((optimisticPendingKeysRef.current.get(k) || 0) > 0) return
        if (next[k] !== entry.settings[k]) {
          next[k] = entry.settings[k]
          changed = true
        }
      }
      for (const k of keysToSync) {
        syncKey(k)
      }
      return changed ? next : prev
    })
  }, [])

  useEffect(() => {
    const loadGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    sessionGenRef.current = loadGen
    const loadStartRevision = deviceSettingsConfirmedRevision
    async function loadSettings() {
      try {
        const deviceInfo = await getDeviceInfo()
        if (!mountedRef.current) return
        if (typeof getAuthSessionGeneration === 'function' && getAuthSessionGeneration() !== loadGen) return
        const seeded = seedConfirmedDeviceSettings(loadGen, deviceInfo.id, deviceInfo.settings, loadStartRevision)
        appliedConfirmedRevRef.current = seeded.revision
        confirmedSettingsRef.current = seeded.settings
        setDeviceId(deviceInfo.id)
        setSettings(seeded.settings)
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load settings:', err)
      } finally {
        if (mountedRef.current) setLoading(false)
      }
    }
    loadSettings()
  }, [])

  useEffect(() => {
    if (deviceId === null) return
    const sessionGen = sessionGenRef.current
    const unsubscribe = subscribeConfirmedDeviceSettings(sessionGen, deviceId, applyConfirmedUpdate)
    const latest = getConfirmedDeviceSettingsEntry(sessionGen, deviceId)
    if (latest && latest.revision > appliedConfirmedRevRef.current) {
      applyConfirmedUpdate(latest)
    }
    return unsubscribe
  }, [deviceId, applyConfirmedUpdate])

  const saveSettingChange = useCallback((
    key: keyof DeviceSettings,
    value: number,
    options?: {
      applyOptimistic?: (prev: DeviceSettings) => DeviceSettings
      successMessage?: string
      onRollback?: () => void
    }
  ): Promise<boolean> => {
    if (!deviceId) return Promise.resolve(false)
    const capturedGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    const isSameSession = () => (
      typeof getAuthSessionGeneration !== 'function' || getAuthSessionGeneration() === capturedGen
    )
    const seq = (settingSeqRef.current.get(key) || 0) + 1
    settingSeqRef.current.set(key, seq)
    optimisticPendingKeysRef.current.set(key, (optimisticPendingKeysRef.current.get(key) || 0) + 1)
    let optimisticReleased = false
    const releaseOptimistic = () => {
      if (optimisticReleased) return
      optimisticReleased = true
      const current = optimisticPendingKeysRef.current.get(key) || 0
      if (current <= 1) {
        optimisticPendingKeysRef.current.delete(key)
      } else {
        optimisticPendingKeysRef.current.set(key, current - 1)
      }
    }
    const applyField = (target: DeviceSettings): DeviceSettings => {
      if (options?.applyOptimistic) return options.applyOptimistic(target)
      return { ...target, [key]: value }
    }
    setSettings(prev => (prev ? applyField(prev) : prev))
    setStatusMessage(null)
    setStatusIsError(false)
    activeSavesRef.current += 1
    setSaving(true)

    const run = async (): Promise<boolean> => {
      try {
        // Verify active session BEFORE dispatching so queued writes from a logged-out
        // account A never fire with account B's Bearer token (#35/#02).
        if (!isSameSession()) return false
        const invoke = () => updateDeviceSettings(deviceId, { [key]: value })
        await (typeof runWithAuthSessionGeneration === 'function'
          ? runWithAuthSessionGeneration(capturedGen, invoke)
          : invoke())
        if (!isSameSession()) return false
        const baseConfirmed = getConfirmedDeviceSettingsEntry(capturedGen, deviceId)?.settings ?? confirmedSettingsRef.current
        const nextConfirmed = baseConfirmed ? applyField(baseConfirmed) : null
        releaseOptimistic()
        if (nextConfirmed) {
          confirmedSettingsRef.current = nextConfirmed
          const published = publishConfirmedDeviceSettings(capturedGen, deviceId, nextConfirmed, [key])
          if (published && mountedRef.current) {
            appliedConfirmedRevRef.current = published.revision
          }
        }
        // Persist TU7000 HEVC user override strictly from the confirmed server HEVC/HDR
        // pair for this active session, independent of mounted UI and optimistic state (#35/#06).
        if ((key === 'supportHevc' || key === 'supportHdr') && typeof setHevcUserOverride === 'function') {
          const confirmedPair = nextConfirmed ?? confirmedSettingsRef.current
          const confirmedEnabled = confirmedPair
            ? Boolean(confirmedPair.supportHevc || confirmedPair.supportHdr)
            : Boolean(value)
          setHevcUserOverride(confirmedEnabled)
        }
        if (!mountedRef.current) return true
        if (settingSeqRef.current.get(key) === seq) {
          const confirmed = nextConfirmed ?? confirmedSettingsRef.current
          if (confirmed) {
            setSettings(prev => (prev ? { ...prev, [key]: confirmed[key] } : prev))
          }
          if (options?.successMessage) {
            setStatusIsError(false)
            setStatusMessage(options.successMessage)
          }
        }
        return true
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to save setting:', err)
        releaseOptimistic()
        if (!isSameSession()) return false
        if (!mountedRef.current) return false
        const latestConfirmed = getConfirmedDeviceSettingsEntry(capturedGen, deviceId)
        if (latestConfirmed) {
          confirmedSettingsRef.current = latestConfirmed.settings
          appliedConfirmedRevRef.current = Math.max(appliedConfirmedRevRef.current, latestConfirmed.revision)
        }
        if (settingSeqRef.current.get(key) === seq) {
          const confirmed = latestConfirmed?.settings ?? confirmedSettingsRef.current
          if (confirmed) {
            setSettings(prev => (prev ? { ...prev, [key]: confirmed[key] } : prev))
          }
          options?.onRollback?.()
          setStatusIsError(true)
          setStatusMessage(t.settingsSaveFailed)
        }
        return false
      } finally {
        releaseOptimistic()
        activeSavesRef.current = Math.max(0, activeSavesRef.current - 1)
        if (mountedRef.current && activeSavesRef.current === 0) {
          setSaving(false)
        }
      }
    }

    return enqueueDeviceSettingsWrite(capturedGen, deviceId, run)
  }, [deviceId, t.settingsSaveFailed])

  const servers = settings?.serverLocation || []
  const streamingTypes = settings?.streamingType || []
  const fastestResult = useMemo(() => findFastestSpeedtestResult(speedtestResults), [speedtestResults])
  const activeApiBase = typeof getActiveApiBaseUrl === 'function'
    ? getActiveApiBaseUrl()
    : (apiBaseUrl || DEFAULT_API_BASE_URL || 'https://api.service-kp.com')
  const activeApiHost = extractHostLabel(activeApiBase)

  const columns = useMemo(() => {
    const visible = ALL_SETTINGS.filter(item => {
      if ((item.key === 'serverLocation' || item.id === 'speedtest') && servers.length === 0) return false
      if (item.key === 'streamingType' && streamingTypes.length === 0) return false
      return true
    })
    return [
      visible.filter(s => s.section === 'client'),
      visible.filter(s => s.section === 'local'),
    ]
  }, [servers.length, streamingTypes.length])

  const startSpeedtest = useCallback(() => {
    if (!servers.length) return
    abortSpeedtest()
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null
    speedtestAbortRef.current = abort
    setSpeedtestOpen(true)
    setSpeedtestRunning(true)
    setSpeedtestFocusIndex(0)
    setSpeedtestResults(servers.map(server => ({
      serverId: server.id,
      label: server.label,
      region: null,
      status: 'pending',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0
    })))
    void runSpeedtest(servers, {
      signal: abort ? abort.signal : undefined,
      onProgress: (result, index) => {
        if (speedtestAbortRef.current !== abort) return
        setSpeedtestResults(prev => prev.map((entry, idx) => (idx === index ? result : entry)))
      }
    }).finally(() => {
      if (speedtestAbortRef.current === abort) {
        speedtestAbortRef.current = null
        setSpeedtestRunning(false)
      }
    })
  }, [servers, abortSpeedtest])

  const closeSpeedtest = useCallback(() => {
    abortSpeedtest()
    setSpeedtestOpen(false)
  }, [abortSpeedtest])

  const applySpeedtestServer = useCallback((serverIndex: number) => {
    const chosen = servers[serverIndex]
    if (!chosen || !settings) return
    abortSpeedtest()
    setSpeedtestOpen(false)
    void saveSettingChange('serverLocation', chosen.id, {
      applyOptimistic: (prev) => ({
        ...prev,
        serverLocation: prev.serverLocation.map(o => ({
          ...o,
          selected: o.id === chosen.id ? 1 : 0
        }))
      }),
      successMessage: t.speedtestApplied.replace('{server}', chosen.label)
    })
  }, [servers, settings, abortSpeedtest, saveSettingChange, t.speedtestApplied])

  const openMirrorModal = useCallback(() => {
    setMirrorDraft(apiBaseUrl || '')
    setMirrorError(null)
    setMirrorPendingConfirm(null)
    setMirrorFocusIndex(0)
    setMirrorOpen(true)
  }, [apiBaseUrl])

  const closeMirrorModal = useCallback(() => {
    mirrorInputRef.current?.blur()
    setMirrorOpen(false)
    setMirrorError(null)
    setMirrorPendingConfirm(null)
  }, [])

  const handleSaveMirror = useCallback(() => {
    const normalized = typeof normalizeApiBaseUrl === 'function'
      ? normalizeApiBaseUrl(mirrorDraft)
      : undefined
    if (!normalized) {
      if (apiBaseUrl && typeof normalizeApiBaseUrl === 'function' && !normalizeApiBaseUrl(apiBaseUrl)) {
        if (typeof revokeTrustedCustomApiOrigin === 'function') revokeTrustedCustomApiOrigin()
        saveLocalSettings({ apiBaseUrl: undefined })
        if (typeof setLastGoodApiBase === 'function') setLastGoodApiBase(null)
        setApiBaseUrl(undefined)
      }
      setMirrorPendingConfirm(null)
      setMirrorError(t.apiMirrorInvalid)
      return
    }
    const isDefaultTrusted = typeof isTrustedDefaultApiBase === 'function'
      ? isTrustedDefaultApiBase(normalized)
      : normalized === DEFAULT_API_BASE_URL
    if (!isDefaultTrusted && mirrorPendingConfirm?.url !== normalized) {
      let origin = normalized
      try {
        origin = new URL(normalized).origin
      } catch {
        setMirrorError(t.apiMirrorInvalid)
        return
      }
      setMirrorError(null)
      setMirrorPendingConfirm({ url: normalized, origin })
      setMirrorFocusIndex(1)
      return
    }
    if (isDefaultTrusted) {
      if (typeof revokeTrustedCustomApiOrigin === 'function') revokeTrustedCustomApiOrigin()
    } else if (typeof trustCustomApiOrigin === 'function') {
      trustCustomApiOrigin(normalized)
    }
    saveLocalSettings({ apiBaseUrl: normalized })
    // Clear previous last-good pin so the newly configured mirror is tried first
    // and only saved as lastGoodApiBase after a verified JSON API response (#34).
    if (typeof setLastGoodApiBase === 'function') setLastGoodApiBase(null)
    invalidateCache()
    setApiBaseUrl(normalized)
    setStatusIsError(false)
    setStatusMessage(t.apiMirrorSaved)
    closeMirrorModal()
  }, [apiBaseUrl, mirrorDraft, mirrorPendingConfirm, t.apiMirrorInvalid, t.apiMirrorSaved, closeMirrorModal])

  const handleResetMirror = useCallback(() => {
    if (typeof revokeTrustedCustomApiOrigin === 'function') revokeTrustedCustomApiOrigin()
    saveLocalSettings({ apiBaseUrl: undefined })
    if (typeof setLastGoodApiBase === 'function') setLastGoodApiBase(null)
    invalidateCache()
    setApiBaseUrl(undefined)
    setStatusIsError(false)
    setStatusMessage(t.apiMirrorSaved)
    closeMirrorModal()
  }, [t.apiMirrorSaved, closeMirrorModal])

  const confirmHevcEnable = useCallback(() => {
    if (!hevcConfirmKey || !settings) {
      setHevcConfirmKey(null)
      return
    }
    const key = hevcConfirmKey
    setHevcConfirmKey(null)
    void saveSettingChange(key, 1)
  }, [hevcConfirmKey, settings, saveSettingChange])

  const openMenuSectionsModal = useCallback(() => {
    setMenuSectionsFocusIndex(0)
    setMenuSectionsOpen(true)
  }, [])

  const closeMenuSectionsModal = useCallback(() => {
    setMenuSectionsOpen(false)
  }, [])

  const toggleMenuSection = useCallback((id: string) => {
    setHiddenMenuItems(prev => {
      const isHidden = prev.includes(id)
      const next = normalizeHiddenMenuList(isHidden ? prev.filter(entry => entry !== id) : [...prev, id])
      saveLocalSettings({ hiddenMenuItems: next })
      return next
    })
  }, [])

  useEffect(() => {
    if (loading) return
    const screenEl = screenRef.current
    const focusedEl = screenEl?.querySelector('.settings-item.focused') as HTMLElement | null
    if (!screenEl || !focusedEl) return
    if (focusedRow === 0) {
      screenEl.scrollTop = 0
      return
    }
    const padding = 80
    const screenRect = screenEl.getBoundingClientRect()
    const itemRect = focusedEl.getBoundingClientRect()
    let itemTop: number
    let itemHeight: number
    if (screenRect.height > 0 && itemRect.height > 0) {
      itemTop = itemRect.top - screenRect.top + screenEl.scrollTop
      itemHeight = itemRect.height
    } else {
      itemTop = focusedEl.offsetTop
      itemHeight = focusedEl.offsetHeight
    }
    const itemBottom = itemTop + itemHeight
    const viewHeight = screenEl.clientHeight || screenRect.height
    if (viewHeight <= 0) return
    if (itemTop < screenEl.scrollTop + padding) {
      screenEl.scrollTop = Math.max(0, itemTop - padding)
    } else if (itemBottom > screenEl.scrollTop + viewHeight - padding) {
      screenEl.scrollTop = Math.max(0, itemBottom - viewHeight + padding)
    }
  }, [focusedCol, focusedRow, loading])

  const scrollOptionIntoContainer = useCallback((container: HTMLElement | null, focused: HTMLElement | null) => {
    if (!container || !focused) return
    const containerRect = container.getBoundingClientRect()
    const itemRect = focused.getBoundingClientRect()
    if (containerRect.height > 0 && itemRect.height > 0) {
      const itemTop = itemRect.top - containerRect.top + container.scrollTop
      const itemHeight = itemRect.height
      const viewHeight = container.clientHeight || containerRect.height
      if (itemTop < container.scrollTop) {
        container.scrollTop = Math.max(0, itemTop)
      } else if (itemTop + itemHeight > container.scrollTop + viewHeight) {
        container.scrollTop = Math.max(0, itemTop + itemHeight - viewHeight)
      }
      return
    }
    const top = focused.offsetTop
    const height = focused.offsetHeight
    if (top < container.scrollTop) {
      container.scrollTop = Math.max(0, top)
    } else if (container.clientHeight > 0 && top + height > container.scrollTop + container.clientHeight) {
      container.scrollTop = Math.max(0, top + height - container.clientHeight)
    }
  }, [])

  useLayoutEffect(() => {
    if (!expandedSelect) return
    const dropdown = selectDropdownRef.current
    const focused = dropdown?.querySelector('.settings-select-item.focused') as HTMLElement | null
    focusElementSafely(focused || dropdown)
    scrollOptionIntoContainer(dropdown, focused)
  }, [expandedSelect, selectFocusIndex, scrollOptionIntoContainer])

  useLayoutEffect(() => {
    if (!speedtestOpen) return
    const modal = speedtestModalRef.current
    const focused = modal?.querySelector('.settings-speedtest-row.focused, .settings-modal-button.focused') as HTMLElement | null
    focusElementSafely(focused || modal)
    scrollOptionIntoContainer(modal, focused)
  }, [speedtestOpen, speedtestFocusIndex, scrollOptionIntoContainer])

  useLayoutEffect(() => {
    if (!menuSectionsOpen) return
    const list = menuSectionsListRef.current
    const focused = list?.querySelector('.settings-menu-section-row.focused') as HTMLElement | null
    focusElementSafely(focused || list)
    scrollOptionIntoContainer(list, focused)
  }, [menuSectionsOpen, menuSectionsFocusIndex, scrollOptionIntoContainer])

  useLayoutEffect(() => {
    if (!hevcConfirmKey) return
    const modal = hevcModalRef.current
    const focused = modal?.querySelector('.settings-modal-button.focused') as HTMLElement | null
    focusElementSafely(focused || modal)
  }, [hevcConfirmKey, hevcConfirmFocusIndex])

  useLayoutEffect(() => {
    if (!mirrorOpen) return
    if (document.activeElement === mirrorInputRef.current && mirrorFocusIndex === 0) return
    const modal = mirrorModalRef.current
    const focused = modal?.querySelector('.settings-mirror-input-wrap.focused, .settings-modal-button.focused') as HTMLElement | null
    focusElementSafely(focused || modal)
  }, [mirrorOpen, mirrorFocusIndex])

  const anyModalOpen = Boolean(expandedSelect || speedtestOpen || mirrorOpen || hevcConfirmKey || menuSectionsOpen)

  const expandedSelectLabel = useMemo(() => {
    if (!expandedSelect) return undefined
    const setting = ALL_SETTINGS.find(s => s.id === expandedSelect || s.key === expandedSelect)
    return setting ? t[setting.labelKey] : t.settings
  }, [expandedSelect, t])

  useEffect(() => {
    const wasOpen = wasModalOpenRef.current
    wasModalOpenRef.current = anyModalOpen
    if (!wasOpen || anyModalOpen) return
    let rafId = 0
    rafId = window.requestAnimationFrame(() => {
      rafId = 0
      const opener = screenRef.current?.querySelector('.settings-item.focused') as HTMLElement | null
      focusElementSafely(opener)
    })
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [anyModalOpen])

  const getSelectOptions = (key: string): SelectOption[] => {
    if (key === 'serverLocation') return servers
    if (key === 'streamingType') return streamingTypes
    if (key === 'quality') {
      return QUALITY_OPTIONS.map((opt, idx) => ({
        id: idx,
        label: t[opt.labelKey],
        selected: opt.id === quality ? 1 : 0
      }))
    }
    if (key === 'player') {
      return PLAYER_OPTIONS.map((opt, idx) => ({
        id: idx,
        label: t[opt.labelKey],
        selected: opt.id === playerType ? 1 : 0
      }))
    }
    if (key === 'language') {
      return languages.map((lang, index) => ({
        id: index + 1,
        label: lang.label,
        selected: lang.id === language ? 1 : 0
      }))
    }
    return []
  }

  const handleSelectOption = useCallback((index: number = selectFocusIndex) => {
    if (!expandedSelect) return
    const options = getSelectOptions(expandedSelect)
    const selectedOption = options[index]
    if (selectedOption) {
      if (expandedSelect === 'language') {
        const langId = languages[index]?.id
        if (langId) setLanguage(langId as Language)
      } else if (expandedSelect === 'quality') {
        const newQuality = QUALITY_OPTIONS[index]?.id
        if (newQuality) {
          setQuality(newQuality)
          saveLocalSettings({ defaultQuality: newQuality })
        }
      } else if (expandedSelect === 'player') {
        const newPlayer = PLAYER_OPTIONS[index]?.id
        if (newPlayer) {
          setPlayerType(newPlayer)
          saveLocalSettings({ playerType: newPlayer })
        }
      } else if (settings && (expandedSelect === 'serverLocation' || expandedSelect === 'streamingType')) {
        const settingKey = expandedSelect
        void saveSettingChange(settingKey, selectedOption.id, {
          applyOptimistic: (prev) => ({
            ...prev,
            [settingKey]: prev[settingKey].map(o => ({
              ...o,
              selected: o.id === selectedOption.id ? 1 : 0
            }))
          })
        })
      }
    }
    setExpandedSelect(null)
  }, [expandedSelect, selectFocusIndex, languages, settings, saveSettingChange, setLanguage])

  const activateItem = useCallback((item: SettingItem) => {
    if (item.type === 'action' && item.id === 'speedtest') {
      startSpeedtest()
      return
    }
    if (item.type === 'action' && item.id === 'apiMirror') {
      openMirrorModal()
      return
    }
    if (item.type === 'action' && item.id === 'menuSections') {
      openMenuSectionsModal()
      return
    }
    if (item.type === 'action' && item.id === 'disableExternalMetadata') {
      // 1. Cancel in-flight external requests and clear ONLY external metadata caches first
      //    so freed space is available before writing settings and KinoPub progress is never evicted (#80).
      abortActiveIntroDbRequests()
      abortActiveTvMazeRequests()
      clearIntroDbCache()
      clearTvMazeCache()
      setEnableIntroSkip(false)
      setAutoSkipIntro(false)
      setShowEpisodeSchedule(false)
      const saved = saveLocalSettings(
        {
          enableIntroSkip: false,
          autoSkipIntro: false,
          showEpisodeSchedule: false
        },
        { skipCacheEviction: true }
      )
      if (saved === false) {
        setStatusIsError(true)
        setStatusMessage(t.settingsSaveFailed)
      } else {
        setStatusIsError(false)
        setStatusMessage(t.externalMetadataDisabled)
      }
      return
    }
    if (item.type === 'action' && item.id === 'applyRecommended') {
      const capturedGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
      const isSameSession = () => (
        typeof getAuthSessionGeneration !== 'function' || getAuthSessionGeneration() === capturedGen
      )
      const presetSeqs = new Map<keyof DeviceSettings, number>()
      for (const k of CLIENT_SETTING_KEYS) {
        const nextSeq = (settingSeqRef.current.get(k) || 0) + 1
        settingSeqRef.current.set(k, nextSeq)
        presetSeqs.set(k, nextSeq)
      }
      activeSavesRef.current += 1
      setSaving(true)
      setStatusMessage(null)
      setStatusIsError(false)
      const targetDeviceId = deviceId ?? 0
      const runRecommended = async () => {
        try {
          if (!isSameSession()) return
          const invoke = () => applyPreferredDeviceDefaults(true)
          await (typeof runWithAuthSessionGeneration === 'function'
            ? runWithAuthSessionGeneration(capturedGen, invoke)
            : invoke())
          if (!isSameSession()) return
          const deviceInfo = await getDeviceInfo()
          if (!isSameSession()) return
          confirmedSettingsRef.current = deviceInfo.settings
          const published = publishConfirmedDeviceSettings(
            capturedGen,
            deviceInfo.id,
            deviceInfo.settings,
            CLIENT_SETTING_KEYS
          )
          if (published && mountedRef.current) {
            appliedConfirmedRevRef.current = published.revision
          }
          if (!mountedRef.current) return
          setDeviceId(deviceInfo.id)
          setSettings(prev => {
            if (!prev) return deviceInfo.settings
            const next: DeviceSettings = { ...deviceInfo.settings }
            const copyKey = <K extends keyof DeviceSettings>(k: K) => {
              next[k] = prev[k]
            }
            for (const k of CLIENT_SETTING_KEYS) {
              if (settingSeqRef.current.get(k) !== presetSeqs.get(k)) {
                copyKey(k)
              }
            }
            return next
          })
          setStatusIsError(false)
          setStatusMessage(t.recommendedSettingsApplied)
        } catch (err) {
          if (import.meta.env.DEV) console.error('applyPreferredDeviceDefaults failed:', err)
          if (isSameSession() && mountedRef.current) {
            const latestConfirmed = getConfirmedDeviceSettingsEntry(capturedGen, targetDeviceId)
            if (latestConfirmed) {
              confirmedSettingsRef.current = latestConfirmed.settings
              appliedConfirmedRevRef.current = Math.max(appliedConfirmedRevRef.current, latestConfirmed.revision)
            }
            const confirmed = latestConfirmed?.settings ?? confirmedSettingsRef.current
            if (confirmed) {
              setSettings(prev => {
                if (!prev) return prev
                let changed = false
                const next: DeviceSettings = { ...prev }
                const restoreKey = <K extends keyof DeviceSettings>(k: K) => {
                  if (next[k] !== confirmed[k]) {
                    next[k] = confirmed[k]
                    changed = true
                  }
                }
                for (const k of CLIENT_SETTING_KEYS) {
                  if (settingSeqRef.current.get(k) === presetSeqs.get(k)) {
                    restoreKey(k)
                  }
                }
                return changed ? next : prev
              })
            }
            setStatusIsError(true)
            setStatusMessage(t.settingsSaveFailed)
          }
        } finally {
          activeSavesRef.current = Math.max(0, activeSavesRef.current - 1)
          if (mountedRef.current && activeSavesRef.current === 0) {
            setSaving(false)
          }
        }
      }
      void enqueueDeviceSettingsWrite(capturedGen, targetDeviceId, runRecommended)
      return
    }
    if (item.type === 'toggle' && item.id === 'preferAc3') {
      const newValue = !preferAc3
      setPreferAc3(newValue)
      saveLocalSettings({ preferAc3: newValue })
    } else if (item.type === 'toggle' && item.id === 'showContinueWatching') {
      const newValue = !showContinueWatching
      setShowContinueWatching(newValue)
      saveLocalSettings({ showContinueWatching: newValue })
    } else if (item.type === 'toggle' && item.id === 'hideAnime') {
      const newValue = !hideAnime
      setHideAnime(newValue)
      saveLocalSettings({ hideAnime: newValue })
    } else if (item.type === 'toggle' && item.id === 'showActorPortraits') {
      const newValue = !showActorPortraits
      setShowActorPortraits(newValue)
      saveLocalSettings({ showActorPortraits: newValue })
    } else if (item.type === 'toggle' && item.id === 'enableIntroSkip') {
      const newValue = !enableIntroSkip
      setEnableIntroSkip(newValue)
      saveLocalSettings({ enableIntroSkip: newValue })
      if (!newValue) abortActiveIntroDbRequests()
    } else if (item.type === 'toggle' && item.id === 'autoSkipIntro') {
      const newValue = !autoSkipIntro
      setAutoSkipIntro(newValue)
      saveLocalSettings({ autoSkipIntro: newValue })
    } else if (item.type === 'toggle' && item.id === 'showEpisodeSchedule') {
      const newValue = !showEpisodeSchedule
      setShowEpisodeSchedule(newValue)
      saveLocalSettings({ showEpisodeSchedule: newValue })
      if (!newValue) abortActiveTvMazeRequests()
    } else if (item.type === 'toggle' && item.id === 'pinSideMenu') {
      const newValue = !pinSideMenu
      setPinSideMenu(newValue)
      saveLocalSettings({ pinSideMenu: newValue })
    } else if (item.type === 'toggle' && settings && item.key) {
      const currentValue = settings[item.key] as number
      const newValue = currentValue ? 0 : 1
      if (
        newValue === 1 &&
        (item.key === 'supportHevc' || item.key === 'supportHdr') &&
        typeof isHevcMain10UnsafeModel === 'function' &&
        isHevcMain10UnsafeModel()
      ) {
        setHevcConfirmKey(item.key)
        setHevcConfirmFocusIndex(0)
        return
      }
      void saveSettingChange(item.key, newValue)
    } else if (item.type === 'select') {
      const selectKey = item.key || item.id
      const options = getSelectOptions(selectKey)
      const selectedIdx = options.findIndex(o => o.selected === 1)
      setSelectFocusIndex(Math.max(0, selectedIdx))
      setExpandedSelect(selectKey)
    } else if (item.type === 'language') {
      const options = getSelectOptions('language')
      const selectedIdx = options.findIndex(o => o.selected === 1)
      setSelectFocusIndex(Math.max(0, selectedIdx))
      setExpandedSelect('language')
    }
  }, [deviceId, settings, saveSettingChange, preferAc3, showContinueWatching, hideAnime, showActorPortraits, enableIntroSkip, autoSkipIntro, showEpisodeSchedule, pinSideMenu, startSpeedtest, openMirrorModal, openMenuSectionsModal, t.recommendedSettingsApplied, t.settingsSaveFailed, t.externalMetadataDisabled])

  const handleActivateItem = useCallback(() => {
    const currentItem = columns[focusedCol]?.[focusedRow]
    if (!currentItem) return
    activateItem(currentItem)
  }, [columns, focusedCol, focusedRow, activateItem])

  const handlers = useMemo(() => {
    if (hevcConfirmKey) {
      return {
        onUp: () => setHevcConfirmFocusIndex(prev => Math.max(0, prev - 1)),
        onDown: () => setHevcConfirmFocusIndex(prev => Math.min(1, prev + 1)),
        onLeft: () => setHevcConfirmFocusIndex(0),
        onRight: () => setHevcConfirmFocusIndex(1),
        onEnter: () => {
          if (hevcConfirmFocusIndex === 1) {
            confirmHevcEnable()
          } else {
            setHevcConfirmKey(null)
          }
        },
        onBack: () => setHevcConfirmKey(null)
      }
    }
    if (speedtestOpen) {
      const maxIndex = servers.length // 0..servers.length-1 are servers, servers.length is Retest
      return {
        onUp: () => setSpeedtestFocusIndex(prev => Math.max(0, prev - 1)),
        onDown: () => setSpeedtestFocusIndex(prev => Math.min(maxIndex, prev + 1)),
        onEnter: () => {
          if (speedtestRunning) return
          if (speedtestFocusIndex < servers.length) {
            applySpeedtestServer(speedtestFocusIndex)
          } else {
            startSpeedtest()
          }
        },
        onBack: closeSpeedtest
      }
    }
    if (mirrorOpen) {
      return {
        onUp: () => {
          mirrorInputRef.current?.blur()
          setMirrorFocusIndex(prev => Math.max(0, prev - 1))
        },
        onDown: () => {
          mirrorInputRef.current?.blur()
          setMirrorFocusIndex(prev => Math.min(3, prev + 1))
        },
        onEnter: () => {
          if (mirrorFocusIndex === 0) {
            mirrorInputRef.current?.focus()
          } else if (mirrorFocusIndex === 1) {
            handleSaveMirror()
          } else if (mirrorFocusIndex === 2) {
            handleResetMirror()
          } else {
            closeMirrorModal()
          }
        },
        onBack: closeMirrorModal
      }
    }
    if (menuSectionsOpen) {
      return {
        onUp: () => setMenuSectionsFocusIndex(prev => Math.max(0, prev - 1)),
        onDown: () => setMenuSectionsFocusIndex(prev => Math.min(OPTIONAL_MENU_CONFIGS.length - 1, prev + 1)),
        onEnter: () => {
          const entry = OPTIONAL_MENU_CONFIGS[menuSectionsFocusIndex]
          if (entry) toggleMenuSection(entry.id)
        },
        onBack: closeMenuSectionsModal
      }
    }
    if (expandedSelect) {
      const options = getSelectOptions(expandedSelect)
      return {
        onUp: () => setSelectFocusIndex(prev => Math.max(0, prev - 1)),
        onDown: () => setSelectFocusIndex(prev => Math.min(options.length - 1, prev + 1)),
        onEnter: () => handleSelectOption(),
        onBack: () => setExpandedSelect(null)
      }
    }
    const currentColLength = columns[focusedCol]?.length || 0
    return {
      onLeft: () => {
        if (focusedCol > 0) {
          const targetCol = focusedCol - 1
          setFocusedCol(targetCol)
          setFocusedRow(prev => Math.min(prev, (columns[targetCol]?.length || 1) - 1))
        } else {
          onNavigateToMenu()
        }
      },
      onRight: () => {
        if (focusedCol < columns.length - 1 && (columns[focusedCol + 1]?.length || 0) > 0) {
          const targetCol = focusedCol + 1
          setFocusedCol(targetCol)
          setFocusedRow(prev => Math.min(prev, (columns[targetCol]?.length || 1) - 1))
        }
      },
      onUp: () => setFocusedRow(prev => Math.max(0, prev - 1)),
      onDown: () => setFocusedRow(prev => Math.min(currentColLength - 1, prev + 1)),
      onEnter: handleActivateItem,
      onBack: onNavigateToMenu
    }
  }, [
    hevcConfirmKey,
    hevcConfirmFocusIndex,
    confirmHevcEnable,
    speedtestOpen,
    speedtestRunning,
    speedtestFocusIndex,
    servers.length,
    applySpeedtestServer,
    startSpeedtest,
    closeSpeedtest,
    mirrorOpen,
    mirrorFocusIndex,
    handleSaveMirror,
    handleResetMirror,
    closeMirrorModal,
    menuSectionsOpen,
    menuSectionsFocusIndex,
    toggleMenuSection,
    closeMenuSectionsModal,
    expandedSelect,
    focusedCol,
    focusedRow,
    columns,
    onNavigateToMenu,
    handleSelectOption,
    handleActivateItem
  ])

  const loadingHandlers = useMemo(() => ({
    onLeft: onNavigateToMenu,
    onBack: onNavigateToMenu
  }), [onNavigateToMenu])

  useKeyboardNavigation(loading ? loadingHandlers : handlers, isActive)

  const getSelectedOption = (key: string): SelectOption | undefined => {
    const options = getSelectOptions(key)
    return options.find(o => o.selected === 1)
  }

  const getCurrentLanguageLabel = (): string => {
    return languages.find(l => l.id === language)?.label || 'English'
  }

  const renderSettingItem = (item: SettingItem, col: number, row: number) => {
    const isFocused = focusedCol === col && focusedRow === row
    const toggleChecked = item.type === 'toggle'
      ? (item.id === 'preferAc3' ? preferAc3
        : item.id === 'showContinueWatching' ? showContinueWatching
        : item.id === 'hideAnime' ? hideAnime
        : item.id === 'showActorPortraits' ? showActorPortraits
        : item.id === 'enableIntroSkip' ? enableIntroSkip
        : item.id === 'autoSkipIntro' ? autoSkipIntro
        : item.id === 'showEpisodeSchedule' ? showEpisodeSchedule
        : item.id === 'pinSideMenu' ? pinSideMenu
        : (settings && item.key ? Boolean(settings[item.key]) : false))
      : undefined

    return (
      <div
        key={item.id}
        role={item.type === 'toggle' ? 'switch' : 'button'}
        aria-label={t[item.labelKey]}
        aria-checked={toggleChecked !== undefined ? (toggleChecked ? 'true' : 'false') : undefined}
        aria-haspopup={item.type === 'select' || item.type === 'language' ? 'listbox' : undefined}
        tabIndex={!anyModalOpen && isFocused ? 0 : -1}
        class={`settings-item ${isFocused ? 'focused' : ''}`}
        onMouseEnter={() => {
          setFocusedCol(col)
          setFocusedRow(row)
        }}
        onClick={() => {
          setFocusedCol(col)
          setFocusedRow(row)
          activateItem(item)
        }}
      >
        <div class="settings-item-text">
          <span class="settings-item-label">{t[item.labelKey]}</span>
          {item.descriptionKey && (
            <span class="settings-item-desc">{t[item.descriptionKey]}</span>
          )}
        </div>
        {item.type === 'toggle' && item.id === 'preferAc3' && (
          <div class={`settings-toggle ${preferAc3 ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {preferAc3 ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'showContinueWatching' && (
          <div class={`settings-toggle ${showContinueWatching ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {showContinueWatching ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'hideAnime' && (
          <div class={`settings-toggle ${hideAnime ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {hideAnime ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'showActorPortraits' && (
          <div class={`settings-toggle ${showActorPortraits ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {showActorPortraits ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'enableIntroSkip' && (
          <div class={`settings-toggle ${enableIntroSkip ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {enableIntroSkip ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'autoSkipIntro' && (
          <div class={`settings-toggle ${autoSkipIntro ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {autoSkipIntro ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'showEpisodeSchedule' && (
          <div class={`settings-toggle ${showEpisodeSchedule ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {showEpisodeSchedule ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && item.id === 'pinSideMenu' && (
          <div class={`settings-toggle ${pinSideMenu ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {pinSideMenu ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'toggle' && settings && item.key && (
          <div class={`settings-toggle ${settings[item.key] ? 'on' : 'off'}`}>
            <div class="settings-toggle-track">
              <div class="settings-toggle-thumb" />
            </div>
            <span class="settings-toggle-text">
              {settings[item.key] ? t.on : t.off}
            </span>
          </div>
        )}
        {item.type === 'select' && (
          <div class="settings-select">
            <span class="settings-select-value">
              {getSelectedOption(item.key || item.id)?.label || t.notSelected}
            </span>
            <span class="settings-select-arrow">▶</span>
          </div>
        )}
        {item.type === 'language' && (
          <div class="settings-select">
            <span class="settings-select-value">{getCurrentLanguageLabel()}</span>
            <span class="settings-select-arrow">▶</span>
          </div>
        )}
        {item.type === 'action' && (
          <div class="settings-select">
            {item.id === 'apiMirror' && (
              <span class="settings-select-value">{activeApiHost}</span>
            )}
            {item.id === 'menuSections' && (
              <span class="settings-select-value">
                {OPTIONAL_MENU_CONFIGS.length - hiddenMenuItems.length}/{OPTIONAL_MENU_CONFIGS.length}
              </span>
            )}
            <span class="settings-select-arrow">▶</span>
          </div>
        )}
      </div>
    )
  }

  if (loading) {
    return (
      <div class="settings-screen">
        <h1 class="settings-title">{t.settings}</h1>
        <LoadingState />
      </div>
    )
  }

  return (
    <div class="settings-screen" ref={screenRef}>
      <h1 class="settings-title">{t.settings}</h1>
      {saving && <div class="settings-saving">{t.saving}</div>}
      {!saving && statusMessage && (
        <div class={`settings-saving${statusIsError ? ' settings-saving-error' : ''}`} role={statusIsError ? 'alert' : 'status'}>
          {statusMessage}
        </div>
      )}

      <div class="settings-sections" aria-hidden={anyModalOpen ? 'true' : undefined}>
        {columns[0].length > 0 && (
          <div class="settings-section">
            <h2 class="settings-section-title">{t.clientSettings}</h2>
            <div class="settings-list">
              {columns[0].map((item, idx) => renderSettingItem(item, 0, idx))}
            </div>
          </div>
        )}

        {columns[1].length > 0 && (
          <div class="settings-section">
            <h2 class="settings-section-title">{t.localSettings}</h2>
            <div class="settings-list">
              {columns[1].map((item, idx) => renderSettingItem(item, 1, idx))}
            </div>
          </div>
        )}
      </div>

      {expandedSelect && (
        <div class="settings-modal-overlay" onClick={() => setExpandedSelect(null)}>
          <div
            class="settings-select-dropdown"
            ref={selectDropdownRef}
            role="dialog"
            aria-modal="true"
            aria-label={expandedSelectLabel}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div class="settings-select-list" role="listbox" aria-label={expandedSelectLabel}>
              {getSelectOptions(expandedSelect).map((option, index) => (
                <div
                  key={option.id}
                  role="option"
                  aria-selected={option.selected === 1 ? 'true' : 'false'}
                  tabIndex={selectFocusIndex === index ? 0 : -1}
                  class={`settings-select-item ${selectFocusIndex === index ? 'focused' : ''} ${option.selected ? 'selected' : ''}`}
                  onMouseEnter={() => setSelectFocusIndex(index)}
                  onClick={() => handleSelectOption(index)}
                >
                  {option.label}
                  {option.selected === 1 && <span class="settings-select-check" aria-hidden="true">✓</span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {speedtestOpen && (
        <div class="settings-modal-overlay" onClick={closeSpeedtest}>
          <div
            class="settings-modal settings-speedtest-modal"
            ref={speedtestModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={t.speedtestTitle}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 class="settings-modal-title">{t.speedtestTitle}</h3>
            <div class="settings-speedtest-list" role="listbox" aria-label={t.speedtestTitle}>
              {servers.map((server, index) => {
                const result = speedtestResults[index]
                const isFastest = Boolean(fastestResult && fastestResult.serverId === server.id)
                const isFocused = speedtestFocusIndex === index
                return (
                  <div
                    key={server.id}
                    role="option"
                    aria-selected={server.selected === 1 ? 'true' : 'false'}
                    tabIndex={isFocused ? 0 : -1}
                    class={`settings-speedtest-row ${isFocused ? 'focused' : ''} ${server.selected === 1 ? 'selected' : ''}`}
                    onMouseEnter={() => setSpeedtestFocusIndex(index)}
                    onClick={() => {
                      if (!speedtestRunning) applySpeedtestServer(index)
                    }}
                  >
                    <span class="settings-speedtest-name">
                      {server.label}
                      {server.selected === 1 && <span class="settings-speedtest-current" aria-hidden="true"> ✓</span>}
                      {isFastest && <span class="settings-speedtest-badge">{t.speedtestFastest}</span>}
                    </span>
                    <span class="settings-speedtest-metrics">
                      {!result || result.status === 'pending'
                        ? t.speedtestWaiting
                        : result.status === 'running'
                          ? t.speedtestTesting
                          : result.status === 'done'
                            ? `${result.latencyMs ?? 0} ms · ${(result.speedMbps ?? 0).toFixed(1)} Mbps`
                            : t.speedtestError}
                    </span>
                  </div>
                )
              })}
            </div>
            <div class="settings-modal-actions">
              <button
                type="button"
                tabIndex={speedtestFocusIndex === servers.length && !speedtestRunning ? 0 : -1}
                class={`settings-modal-button ${speedtestFocusIndex === servers.length ? 'focused' : ''}`}
                disabled={speedtestRunning}
                onMouseEnter={() => setSpeedtestFocusIndex(servers.length)}
                onClick={startSpeedtest}
              >
                {t.speedtestRetest}
              </button>
            </div>
            <p class="settings-modal-hint">{t.speedtestHint}</p>
          </div>
        </div>
      )}

      {mirrorOpen && (
        <div class="settings-modal-overlay" onClick={closeMirrorModal}>
          <div
            class="settings-modal settings-mirror-modal"
            ref={mirrorModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={t.apiMirror}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 class="settings-modal-title">{t.apiMirror}</h3>
            <p class="settings-mirror-active">{t.apiMirrorActive.replace('{host}', activeApiHost)}</p>
            <div
              tabIndex={mirrorFocusIndex === 0 ? 0 : -1}
              class={`settings-mirror-input-wrap ${mirrorFocusIndex === 0 ? 'focused' : ''}`}
              onMouseEnter={() => setMirrorFocusIndex(0)}
              onClick={() => {
                setMirrorFocusIndex(0)
                mirrorInputRef.current?.focus()
              }}
            >
              <input
                ref={mirrorInputRef}
                type="url"
                tabIndex={-1}
                class="settings-mirror-input"
                value={mirrorDraft}
                placeholder={t.apiMirrorPlaceholder}
                onInput={(e) => {
                  setMirrorDraft((e.target as HTMLInputElement).value)
                  setMirrorError(null)
                  setMirrorPendingConfirm(null)
                }}
                onKeyDown={(e) => {
                  if (e.keyCode === 13) {
                    e.preventDefault()
                    mirrorInputRef.current?.blur()
                    setMirrorFocusIndex(1)
                  }
                }}
              />
            </div>
            {mirrorError && <p class="settings-mirror-error" role="alert">{mirrorError}</p>}
            {mirrorPendingConfirm && (
              <p class="settings-mirror-warning" role="status">
                {t.apiMirrorConfirmWarning.replace('{origin}', mirrorPendingConfirm.origin)}
              </p>
            )}
            <div class="settings-mirror-buttons">
              <button
                type="button"
                tabIndex={mirrorFocusIndex === 1 ? 0 : -1}
                class={`settings-modal-button ${mirrorFocusIndex === 1 ? 'focused' : ''}`}
                onMouseEnter={() => setMirrorFocusIndex(1)}
                onClick={handleSaveMirror}
              >
                {mirrorPendingConfirm ? t.apiMirrorConfirmAction : t.apiMirrorSave}
              </button>
              <button
                type="button"
                tabIndex={mirrorFocusIndex === 2 ? 0 : -1}
                class={`settings-modal-button ${mirrorFocusIndex === 2 ? 'focused' : ''}`}
                onMouseEnter={() => setMirrorFocusIndex(2)}
                onClick={handleResetMirror}
              >
                {t.apiMirrorReset}
              </button>
              <button
                type="button"
                tabIndex={mirrorFocusIndex === 3 ? 0 : -1}
                class={`settings-modal-button ${mirrorFocusIndex === 3 ? 'focused' : ''}`}
                onMouseEnter={() => setMirrorFocusIndex(3)}
                onClick={closeMirrorModal}
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
      {hevcConfirmKey && (
        <div class="settings-modal-overlay" onClick={() => setHevcConfirmKey(null)}>
          <div
            class="settings-modal settings-hevc-modal"
            ref={hevcModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={t.tu7000HevcConfirmTitle}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 class="settings-modal-title">{t.tu7000HevcConfirmTitle}</h3>
            <p class="settings-mirror-warning" role="alert">{t.tu7000HevcConfirmWarning}</p>
            <div class="settings-mirror-buttons">
              <button
                type="button"
                tabIndex={hevcConfirmFocusIndex === 0 ? 0 : -1}
                class={`settings-modal-button ${hevcConfirmFocusIndex === 0 ? 'focused' : ''}`}
                onMouseEnter={() => setHevcConfirmFocusIndex(0)}
                onClick={() => setHevcConfirmKey(null)}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                tabIndex={hevcConfirmFocusIndex === 1 ? 0 : -1}
                class={`settings-modal-button ${hevcConfirmFocusIndex === 1 ? 'focused' : ''}`}
                onMouseEnter={() => setHevcConfirmFocusIndex(1)}
                onClick={confirmHevcEnable}
              >
                {t.tu7000HevcConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}
      {menuSectionsOpen && (
        <div class="settings-modal-overlay" onClick={closeMenuSectionsModal}>
          <div
            class="settings-modal settings-menu-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t.menuSections}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 class="settings-modal-title">{t.menuSections}</h3>
            <div class="settings-menu-sections-list" role="listbox" aria-label={t.menuSections} aria-multiselectable="true" ref={menuSectionsListRef}>
              {OPTIONAL_MENU_CONFIGS.map((entry, index) => {
                const isVisible = !hiddenMenuItems.includes(entry.id)
                const isFocused = menuSectionsFocusIndex === index
                return (
                  <div
                    key={entry.id}
                    role="option"
                    aria-selected={isVisible ? 'true' : 'false'}
                    aria-checked={isVisible ? 'true' : 'false'}
                    tabIndex={isFocused ? 0 : -1}
                    class={`settings-menu-section-row ${isFocused ? 'focused' : ''}`}
                    onMouseEnter={() => setMenuSectionsFocusIndex(index)}
                    onClick={() => {
                      setMenuSectionsFocusIndex(index)
                      toggleMenuSection(entry.id)
                    }}
                  >
                    <span class="settings-menu-section-label">{t[entry.labelKey]}</span>
                    <div class={`settings-toggle ${isVisible ? 'on' : 'off'}`}>
                      <div class="settings-toggle-track">
                        <div class="settings-toggle-thumb" />
                      </div>
                      <span class="settings-toggle-text">{isVisible ? t.on : t.off}</span>
                    </div>
                  </div>
                )
              })}
            </div>
            <p class="settings-modal-hint">{t.menuSectionsHint}</p>
          </div>
        </div>
      )}
    </div>
  )
}
