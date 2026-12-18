import type { AVPlayApi } from '../tizen/avplay'

declare global {
  interface Window {
    tizen?: {
      application: { getCurrentApplication: () => { exit: () => void } }
      tvinputdevice?: {
        getSupportedKeys: () => Array<{ name: string; code: number }>
        registerKey: (name: string) => void
      }
    }
    webapis?: {
      avplay?: AVPlayApi
      appcommon?: { setScreenSaver: (state: 'SCREEN_SAVER_ON' | 'SCREEN_SAVER_OFF') => void }
      productinfo?: { getModel: () => string; getFirmware: () => string }
    }
  }
}

export function isTizen(): boolean {
  return typeof window !== 'undefined' && !!window.tizen
}

const TU7000_MODEL_RE = /TU7\d{3}|20_KANT_S2|KANT_S2/i

/** Best-effort Samsung TV model code from webapis.productinfo or userAgent. */
export function getSamsungModelCode(): string {
  try {
    const model = window.webapis?.productinfo?.getModel?.()
    if (typeof model === 'string' && model.trim()) return model.trim()
  } catch { /* optional firmware API */ }
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
    const match = ua.match(/\b(?:U[ENQ]|Q[EN]|L[HS]|HG)\d{2}[A-Z]{1,3}\d{3,4}[A-Z0-9]*\b/i)
    if (match) return match[0]
  } catch { /* ignore */ }
  return ''
}

/**
 * Identify Samsung TU7000 / Tizen 5.5 hardware known to hang AVPlay on HEVC Main10.
 * Never blanket-bans newer Samsung models or 4K H.264/AVC streams.
 */
export function isHevcMain10UnsafeModel(modelOverride?: string): boolean {
  const model = typeof modelOverride === 'string' ? modelOverride.trim() : getSamsungModelCode()
  if (model) {
    return TU7000_MODEL_RE.test(model)
  }
  if (!isTizen()) return false
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
    return /Tizen\s*5\.5/i.test(ua)
  } catch {
    return false
  }
}

export function initializeTizen(): void {
  if (!isTizen()) return
  const input = window.tizen?.tvinputdevice
  if (!input) return
  const wanted = new Set([
    'MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop',
    'MediaRewind', 'MediaFastForward', 'MediaTrackPrevious', 'MediaTrackNext',
    'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue',
    'ChannelUp', 'ChannelDown', 'PreviousChannel',
    'Info', '0', '1', '2', '3', '4', '5'
  ])
  try {
    input.getSupportedKeys().forEach(key => {
      if (!wanted.has(key.name)) return
      try { input.registerKey(key.name) } catch { /* optional key */ }
    })
  } catch { /* arrows, Enter and Back need no registration */ }
}

export function setScreensaver(enabled: boolean): void {
  try {
    window.webapis?.appcommon?.setScreenSaver(enabled ? 'SCREEN_SAVER_ON' : 'SCREEN_SAVER_OFF')
  } catch { /* optional firmware API */ }
}
