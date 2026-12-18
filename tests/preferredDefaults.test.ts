import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { buildPreferredDeviceSettings, hasAppliedDeviceDefaults, markDeviceDefaultsApplied, applyPreferredDeviceDefaultsOnce, applyPreferredDeviceDefaults } from '../src/preferredDefaults'
import type { DeviceSettings } from '../src/api/kinopub'

vi.mock('../src/api/kinopub', () => ({
  getDeviceInfo: vi.fn(),
  updateDeviceSettings: vi.fn(),
  runWithAuthSessionGeneration: vi.fn((_gen: number, fn: () => unknown) => fn()),
}))

import { getDeviceInfo, updateDeviceSettings } from '../src/api/kinopub'

const baseSettings = (): DeviceSettings => ({
  support4k: 0,
  supportHevc: 0,
  supportHdr: 0,
  supportSsl: 0,
  mixedPlaylist: 1,
  serverLocation: [
    { id: 1, label: 'Germany', selected: 1 },
    { id: 2, label: 'Нидерланды', selected: 0 },
  ],
  streamingType: [
    { id: 10, label: 'HTTP', selected: 1 },
    { id: 11, label: 'HLS', selected: 0 },
    { id: 12, label: 'HLS4', selected: 0 },
  ],
})

describe('preferredDefaults', () => {
  beforeEach(() => {
    localStorage.removeItem('kpuppy_device_defaults_applied')
    localStorage.removeItem('kinowatch_tizen_avc_hls4_defaults_applied')
    localStorage.removeItem('kinowatch_tizen_avc_hls_defaults_applied_v2')
    vi.clearAllMocks()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('requests AVC and classic HLS for Samsung without changing the selected server', () => {
    vi.stubGlobal('tizen', {})
    expect(buildPreferredDeviceSettings(baseSettings())).toEqual({
      support4k: 1, supportHevc: 0, supportHdr: 0, supportSsl: 1,
      mixedPlaylist: 0, streamingType: 11
    })
  })
  it('migrates an earlier Samsung install once and shares simultaneous callers', async () => {
    vi.stubGlobal('tizen', {})
    localStorage.setItem('kpuppy_device_defaults_applied', '1')
    vi.mocked(getDeviceInfo).mockResolvedValue({ id: 42, settings: baseSettings() })
    vi.mocked(updateDeviceSettings).mockResolvedValue()
    await Promise.all([applyPreferredDeviceDefaultsOnce(), applyPreferredDeviceDefaultsOnce()])
    await applyPreferredDeviceDefaultsOnce()
    expect(updateDeviceSettings).toHaveBeenCalledOnce()
    expect(updateDeviceSettings).toHaveBeenCalledWith(42, expect.objectContaining({ supportHevc: 0, supportHdr: 0, streamingType: 11 }))
    expect(localStorage.getItem('kinowatch_tizen_avc_hls_defaults_applied_v2')).toBe('1')
  })

  it('performs non-destructive v1 -> v2 Samsung migration from HLS4 to HLS without changing server/HEVC/HDR', async () => {
    vi.stubGlobal('tizen', {})
    localStorage.setItem('kpuppy_device_defaults_applied', '1')
    localStorage.setItem('kinowatch_tizen_avc_hls4_defaults_applied', '1')
    const customSettings: DeviceSettings = {
      support4k: 1,
      supportHevc: 1,
      supportHdr: 1,
      supportSsl: 1,
      mixedPlaylist: 0,
      serverLocation: [
        { id: 1, label: 'Germany', selected: 1 },
        { id: 2, label: 'Нидерланды', selected: 0 },
      ],
      streamingType: [
        { id: 10, label: 'HTTP', selected: 0 },
        { id: 11, label: 'HLS', selected: 0 },
        { id: 12, label: 'HLS4', selected: 1 },
      ],
    }
    vi.mocked(getDeviceInfo).mockResolvedValue({ id: 99, settings: customSettings })
    vi.mocked(updateDeviceSettings).mockResolvedValue()

    await applyPreferredDeviceDefaultsOnce()

    expect(updateDeviceSettings).toHaveBeenCalledTimes(1)
    expect(updateDeviceSettings).toHaveBeenCalledWith(99, { streamingType: 11 })
    expect(localStorage.getItem('kinowatch_tizen_avc_hls_defaults_applied_v2')).toBe('1')
  })

  it('skips server update during v1 -> v2 migration if user manually chose HTTP', async () => {
    vi.stubGlobal('tizen', {})
    localStorage.setItem('kpuppy_device_defaults_applied', '1')
    localStorage.setItem('kinowatch_tizen_avc_hls4_defaults_applied', '1')
    vi.mocked(getDeviceInfo).mockResolvedValue({ id: 99, settings: baseSettings() })
    vi.mocked(updateDeviceSettings).mockResolvedValue()

    await applyPreferredDeviceDefaultsOnce()

    expect(updateDeviceSettings).not.toHaveBeenCalled()
    expect(localStorage.getItem('kinowatch_tizen_avc_hls_defaults_applied_v2')).toBe('1')
  })

  it('builds toggles and picks Netherlands + classic HLS', () => {
    expect(buildPreferredDeviceSettings(baseSettings())).toEqual({
      support4k: 1,
      supportHevc: 1,
      supportHdr: 1,
      supportSsl: 1,
      mixedPlaylist: 0,
      serverLocation: 2,
      streamingType: 11,
    })
  })

  it('matches English Netherlands label', () => {
    const settings = baseSettings()
    settings.serverLocation = [{ id: 9, label: 'Netherlands', selected: 0 }]
    expect(buildPreferredDeviceSettings(settings).serverLocation).toBe(9)
  })

  it('skips server/stream when options missing', () => {
    expect(buildPreferredDeviceSettings({
      ...baseSettings(),
      serverLocation: [],
      streamingType: [],
    })).toEqual({
      support4k: 1,
      supportHevc: 1,
      supportHdr: 1,
      supportSsl: 1,
      mixedPlaylist: 0,
    })
  })

  it('applies once then skips', async () => {
    vi.mocked(getDeviceInfo).mockResolvedValue({ id: 42, settings: baseSettings() })
    vi.mocked(updateDeviceSettings).mockResolvedValue()

    await applyPreferredDeviceDefaultsOnce()
    await applyPreferredDeviceDefaultsOnce()

    expect(updateDeviceSettings).toHaveBeenCalledTimes(1)
    expect(updateDeviceSettings).toHaveBeenCalledWith(42, expect.objectContaining({
      support4k: 1,
      streamingType: 11,
      serverLocation: 2,
    }))
    expect(hasAppliedDeviceDefaults()).toBe(true)
  })

  it('respects already-applied marker', async () => {
    markDeviceDefaultsApplied()
    await applyPreferredDeviceDefaultsOnce()
    expect(getDeviceInfo).not.toHaveBeenCalled()
  })

  it('re-applies when force is true', async () => {
    markDeviceDefaultsApplied()
    vi.mocked(getDeviceInfo).mockResolvedValue({ id: 42, settings: baseSettings() })
    vi.mocked(updateDeviceSettings).mockResolvedValue()

    await applyPreferredDeviceDefaults(true)

    expect(getDeviceInfo).toHaveBeenCalled()
    expect(updateDeviceSettings).toHaveBeenCalledTimes(1)
  })
})
