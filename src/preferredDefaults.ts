import { getDeviceInfo, updateDeviceSettings, DeviceSettings, SelectOption, type UpdateSettingsParams } from './api/kinopub'
import { readStorage, writeStorage, removeStorage } from './storage'
import { isTizen, isHevcMain10UnsafeModel } from './platform/tizen'
import { isUnsafeHevcMain10File } from './platform/media'

export { isHevcMain10UnsafeModel, isUnsafeHevcMain10File }

const DEVICE_DEFAULTS_KEY = 'kpuppy_device_defaults_applied'
const LEGACY_TIZEN_DEFAULTS_KEY = 'kinowatch_tizen_avc_hls4_defaults_applied'
const TIZEN_DEFAULTS_KEY = 'kinowatch_tizen_avc_hls_defaults_applied_v2'
const TIZEN_HEVC_OVERRIDE_KEY = 'kinowatch_tizen_hevc_user_override'
const defaultsKey = () => isTizen() ? TIZEN_DEFAULTS_KEY : DEVICE_DEFAULTS_KEY
let defaultsPending: Promise<void> | null = null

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
    return localStorage.getItem(defaultsKey()) === '1'
  } catch {
    return true
  }
}

export function markDeviceDefaultsApplied(): void {
  writeStorage(defaultsKey(), '1')
}

export function clearDeviceDefaultsApplied(): void {
  removeStorage(defaultsKey())
  if (isTizen()) {
    removeStorage(LEGACY_TIZEN_DEFAULTS_KEY)
    removeStorage(TIZEN_HEVC_OVERRIDE_KEY)
  }
}

/** Apply preferred device settings. Pass force=true to re-apply from Settings. */
export async function applyPreferredDeviceDefaults(force = false): Promise<void> {
  if (!force && hasAppliedDeviceDefaults()) return

  const deviceInfo = await getDeviceInfo()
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
      await updateDeviceSettings(deviceInfo.id, patch)
    }
    markDeviceDefaultsApplied()
    return
  }

  const preferred = buildPreferredDeviceSettings(deviceInfo.settings)
  await updateDeviceSettings(deviceInfo.id, preferred)
  if (isTizen()) setHevcUserOverride(false)
  markDeviceDefaultsApplied()
}

/** Apply preferred device settings once per install after login. */
export async function applyPreferredDeviceDefaultsOnce(): Promise<void> {
  if (!defaultsPending) {
    defaultsPending = applyPreferredDeviceDefaults(false).finally(() => { defaultsPending = null })
  }
  await defaultsPending
}
