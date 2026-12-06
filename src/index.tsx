import { render } from 'preact'
import { App } from './app'
import { ErrorBoundary } from './components/ErrorBoundary'
import { I18nProvider } from './i18n'
import { initializeTizen } from './platform/tizen'

initializeTizen()
render(<I18nProvider><ErrorBoundary><App /></ErrorBoundary></I18nProvider>, document.getElementById('app')!)
