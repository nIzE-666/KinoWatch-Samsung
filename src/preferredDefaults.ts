import { getDeviceInfo, updateDeviceSettings, DeviceSettings, SelectOption } from './api/kinopub'
import { readStorage, writeStorage, removeStorage } from './storage'
import { isTizen } from './platform/tizen'

const DEVICE_DEFAULTS_KEY = 'kpuppy_device_defaults_applied'
const LEGACY_TIZEN_DEFAULTS_KEY = 'kinowatch_tizen_avc_hls4_defaults_applied'
const TIZEN_DEFAULTS_KEY = 'kinowatch_tizen_avc_hls_defaults_applied_v2'
const defaultsKey = () => isTizen() ? TIZEN_DEFAULTS_KEY : DEVICE_DEFAULTS_KEY
let defaultsPending: Promise<void> | null = null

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
  }
}

/** Apply preferred device settings. Pass force=true to re-apply from Settings. */
export async function applyPreferredDeviceDefaults(force = false): Promise<void> {
  if (!force && hasAppliedDeviceDefaults()) return

  const deviceInfo = await getDeviceInfo()
  if (isTizen() && !force && readStorage(LEGACY_TIZEN_DEFAULTS_KEY) === '1') {
    // Non-destructive v1 -> v2 migration: only move streamingType off legacy HLS4
    // to classic HLS without touching user serverLocation, 4K, HEVC, or HDR choices.
    const streamingOptions = deviceInfo.settings.streamingType || []
    const selected = streamingOptions.find(opt => opt.selected === 1)
    const hlsOption = streamingOptions.find(opt => /^hls$/i.test(opt.label.trim()))
    if (hlsOption && selected && /^hls4$/i.test(selected.label.trim()) && hlsOption.id !== selected.id) {
      await updateDeviceSettings(deviceInfo.id, { streamingType: hlsOption.id })
    }
    markDeviceDefaultsApplied()
    return
  }

  const preferred = buildPreferredDeviceSettings(deviceInfo.settings)
  await updateDeviceSettings(deviceInfo.id, preferred)
  markDeviceDefaultsApplied()
}

/** Apply preferred device settings once per install after login. */
export async function applyPreferredDeviceDefaultsOnce(): Promise<void> {
  if (!defaultsPending) {
    defaultsPending = applyPreferredDeviceDefaults(false).finally(() => { defaultsPending = null })
  }
  await defaultsPending
}
