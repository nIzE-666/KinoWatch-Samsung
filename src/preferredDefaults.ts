import {
  getDeviceInfo,
  updateDeviceSettings,
  runWithAuthSessionGeneration,
  DeviceSettings,
  SelectOption,
  type UpdateSettingsParams
} from './api/kinopub'
import { readStorage, writeStorage, removeStorage, getAuthSessionGeneration } from './storage'
import { isTizen, isHevcMain10UnsafeModel } from './platform/tizen'
import { isUnsafeHevcMain10File } from './platform/media'

export { isHevcMain10UnsafeModel, isUnsafeHevcMain10File }

const DEVICE_DEFAULTS_KEY = 'kpuppy_device_defaults_applied'
const LEGACY_TIZEN_DEFAULTS_KEY = 'kinowatch_tizen_avc_hls4_defaults_applied'
const TIZEN_DEFAULTS_KEY = 'kinowatch_tizen_avc_hls_defaults_applied_v2'
const TIZEN_TU7000_HEVC_GUARD_KEY = 'kinowatch_tizen_tu7000_hevc_guard_v3'
const TIZEN_HEVC_OVERRIDE_KEY = 'kinowatch_tizen_hevc_user_override'
const defaultsKey = () => isTizen() ? TIZEN_DEFAULTS_KEY : DEVICE_DEFAULTS_KEY
let defaultsPending: { generation: number; promise: Promise<void> } | null = null

export function hasHevcUserOverride(): boolean {
  return readStorage(TIZEN_HEVC_OVERRIDE_KEY) === '1'
}

export function setHevcUserOverride(enabled: boolean): void {
  if (enabled) {
    writeStorage(TIZEN_HEVC_OVERRIDE_KEY, '1')
  } else {
    removeStorage(TIZEN_HEVC_OVERRIDE_KEY)
  }
}

function findOptionId(options: SelectOption[], matchers: RegExp[]): number | undefined {
  for (const matcher of matchers) {
    const found = options.find(opt => matcher.test(opt.label.trim()))
    if (found) return found.id
  }
  return undefined
}

/** Preferred Kinopub device settings for a fresh TV install. */
export function buildPreferredDeviceSettings(settings: DeviceSettings): Record<string, number> {
  const samsung = isTizen()
  const preferred: Record<string, number> = {
    support4k: 1,
    // The tested HEVC stream fails AVPlay seek and media-element decoding.
    // Advertise AVC capability for this client, without changing TV settings.
    supportHevc: samsung ? 0 : 1,
    supportHdr: samsung ? 0 : 1,
    supportSsl: 1,
    mixedPlaylist: 0,
  }

  const netherlandsId = findOptionId(settings.serverLocation || [], [
    /^нидерланды$/i,
    /^netherlands$/i,
    /\bnetherlands\b/i,
    /\bнидерланд/i,
  ])
  if (!samsung && netherlandsId !== undefined) {
    preferred.serverLocation = netherlandsId
  }

  // Exact "HLS" first (2x faster AVPlay startup than demuxed HLS4 on Tizen 5.5)
  const hlsId = findOptionId(
    settings.streamingType || [],
    samsung ? [/^hls$/i, /^hls4$/i, /^http$/i, /^mp4$/i] : [/^hls$/i]
  )
  if (hlsId !== undefined) {
    preferred.streamingType = hlsId
  }

  return preferred
}

export function hasAppliedDeviceDefaults(): boolean {
  // If storage is broken, skip re-applying defaults every launch.
  try {
    if (localStorage.getItem(defaultsKey()) !== '1') return false
    if (isTizen() && isHevcMain10UnsafeModel() && !hasHevcUserOverride()) {
      return localStorage.getItem(TIZEN_TU7000_HEVC_GUARD_KEY) === '1'
    }
    return true
  } catch {
    return true
  }
}

export function markDeviceDefaultsApplied(): void {
  writeStorage(defaultsKey(), '1')
  if (isTizen() && isHevcMain10UnsafeModel()) {
    writeStorage(TIZEN_TU7000_HEVC_GUARD_KEY, '1')
  }
}

export function clearDeviceDefaultsApplied(): void {
  defaultsPending = null
  removeStorage(defaultsKey())
  if (isTizen()) {
    removeStorage(LEGACY_TIZEN_DEFAULTS_KEY)
    removeStorage(TIZEN_TU7000_HEVC_GUARD_KEY)
    removeStorage(TIZEN_HEVC_OVERRIDE_KEY)
  }
}

/** Apply preferred device settings. Pass force=true to re-apply from Settings. */
export async function applyPreferredDeviceDefaults(force = false): Promise<void> {
  if (!force && hasAppliedDeviceDefaults()) return

  const generation = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
  const isSameSession = () => (
    typeof getAuthSessionGeneration !== 'function' || getAuthSessionGeneration() === generation
  )
  const applySettings = (deviceId: number, patch: UpdateSettingsParams) => (
    typeof runWithAuthSessionGeneration === 'function'
      ? runWithAuthSessionGeneration(generation, () => updateDeviceSettings(deviceId, patch))
      : updateDeviceSettings(deviceId, patch)
  )

  const deviceInfo = await getDeviceInfo()
  if (!isSameSession()) return

  if (isTizen() && !force && readStorage(TIZEN_DEFAULTS_KEY) === '1') {
    // One-time v3 TU7000 HEVC/HDR guard for installs already marked v2=1:
    // disable only HEVC/HDR unless the user explicitly opted in, preserving 4K, server, and streamingType.
    if (isHevcMain10UnsafeModel() && !hasHevcUserOverride() && readStorage(TIZEN_TU7000_HEVC_GUARD_KEY) !== '1') {
      const patch: UpdateSettingsParams = {}
      if (deviceInfo.settings.supportHevc === 1) patch.supportHevc = 0
      if (deviceInfo.settings.supportHdr === 1) patch.supportHdr = 0
      if (Object.keys(patch).length > 0) {
        await applySettings(deviceInfo.id, patch)
        if (!isSameSession()) return
      }
      writeStorage(TIZEN_TU7000_HEVC_GUARD_KEY, '1')
    }
    return
  }

  if (isTizen() && !force && readStorage(LEGACY_TIZEN_DEFAULTS_KEY) === '1') {
    // Non-destructive v1 -> v2 migration: move streamingType off legacy HLS4
    // to classic HLS, and on known TU7000 hardware enforce AVC profile unless
    // the user explicitly confirmed an override.
    const patch: UpdateSettingsParams = {}
    const streamingOptions = deviceInfo.settings.streamingType || []
    const selected = streamingOptions.find(opt => opt.selected === 1)
    const hlsOption = streamingOptions.find(opt => /^hls$/i.test(opt.label.trim()))
    if (hlsOption && selected && /^hls4$/i.test(selected.label.trim()) && hlsOption.id !== selected.id) {
      patch.streamingType = hlsOption.id
    }
    if (isHevcMain10UnsafeModel() && !hasHevcUserOverride()) {
      if (deviceInfo.settings.supportHevc === 1) patch.supportHevc = 0
      if (deviceInfo.settings.supportHdr === 1) patch.supportHdr = 0
    }
    if (Object.keys(patch).length > 0) {
      await applySettings(deviceInfo.id, patch)
      if (!isSameSession()) return
    }
    markDeviceDefaultsApplied()
    return
  }

  const preferred = buildPreferredDeviceSettings(deviceInfo.settings)
  await applySettings(deviceInfo.id, preferred)
  if (!isSameSession()) return
  if (isTizen()) setHevcUserOverride(false)
  markDeviceDefaultsApplied()
}

/** Apply preferred device settings once per install after login. */
export async function applyPreferredDeviceDefaultsOnce(): Promise<void> {
  const generation = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
  if (!defaultsPending || defaultsPending.generation !== generation) {
    const entry: { generation: number; promise: Promise<void> } = {
      generation,
      promise: Promise.resolve()
    }
    entry.promise = applyPreferredDeviceDefaults(false).finally(() => {
      if (defaultsPending === entry) {
        defaultsPending = null
      }
    })
    defaultsPending = entry
  }
  await defaultsPending.promise
}
