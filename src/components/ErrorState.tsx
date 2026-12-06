import { useI18n } from '../i18n'
import { useKeyboardNavigation } from '../hooks'
import { platformBack } from '../platform/service'
import '../styles/loading.css'

export interface ErrorStateProps {
  message?: string
  onRetry?: () => void
  retryLabel?: string
  onBack?: () => void
  onNavigateToMenu?: () => void
  isActive?: boolean
}

export function ErrorState({
  message,
  onRetry,
  retryLabel,
  onBack,
  onNavigateToMenu,
  isActive = true
}: ErrorStateProps) {
  const { t } = useI18n()

  useKeyboardNavigation({
    onEnter: onRetry,
    onLeft: onNavigateToMenu,
    onBack: onBack || onNavigateToMenu || platformBack
  }, isActive)

  return (
    <div class="error-state">
      <span class="error-message">{message || t.errorLoading}</span>
      {onRetry && (
        <button
          type="button"
          class={`error-retry-button${isActive ? ' focused' : ''}`}
          onClick={onRetry}
        >
          {retryLabel || t.retry}
        </button>
      )}
    </div>
  )
}
