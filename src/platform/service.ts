import { platformBack as webosBack } from '../webos/service'
import { isTizen } from './tizen'

export function platformBack(): void {
  if (__KINOWATCH_TIZEN_BUILD__ || isTizen()) {
    try { window.tizen?.application.getCurrentApplication().exit() } catch { /* preview */ }
  } else {
    webosBack()
  }
}
