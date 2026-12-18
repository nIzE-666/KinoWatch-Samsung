import { useState, useEffect, useLayoutEffect, useCallback, useMemo } from 'preact/hooks'
import { useAuth } from '../hooks/useAuth'
import { LoadingState } from '../components/LoadingSpinner'
import { useI18n } from '../i18n'
import { useKeyboardNavigation } from '../hooks'
import { platformBack } from '../platform/service'
import { getLocalSettings, revokeTrustedCustomApiOrigin, saveLocalSettings } from '../storage'
import { resetApiBaseState } from '../api/kinopub'
import { invalidateCache } from '../api/cache'
import '../styles/auth.css'

interface AuthScreenProps {
  onAuthenticated: () => void
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const { t } = useI18n()
  const { isAuthenticated, isLoading, userCode, verificationUri, error, startAuth } = useAuth()
  const [hasCustomMirror, setHasCustomMirror] = useState<boolean>(() => Boolean(getLocalSettings().apiBaseUrl))
  const [errorFocusIndex, setErrorFocusIndex] = useState(0)

  useLayoutEffect(() => {
    setHasCustomMirror(Boolean(getLocalSettings().apiBaseUrl))
    if (error) {
      setErrorFocusIndex(0)
    }
  }, [error])

  const handleResetMirror = useCallback(() => {
    if (typeof revokeTrustedCustomApiOrigin === 'function') revokeTrustedCustomApiOrigin()
    saveLocalSettings({ apiBaseUrl: undefined })
    if (typeof resetApiBaseState === 'function') resetApiBaseState()
    invalidateCache()
    setHasCustomMirror(false)
    setErrorFocusIndex(0)
    startAuth()
  }, [startAuth])

  const errorActionCount = error ? (hasCustomMirror ? 2 : 1) : 0

  const handlers = useMemo(() => ({
    onUp: () => {
      if (errorActionCount > 1) setErrorFocusIndex(prev => Math.max(0, prev - 1))
    },
    onLeft: () => {
      if (errorActionCount > 1) setErrorFocusIndex(prev => Math.max(0, prev - 1))
    },
    onDown: () => {
      if (errorActionCount > 1) setErrorFocusIndex(prev => Math.min(errorActionCount - 1, prev + 1))
    },
    onRight: () => {
      if (errorActionCount > 1) setErrorFocusIndex(prev => Math.min(errorActionCount - 1, prev + 1))
    },
    onEnter: () => {
      if (!error || isLoading) return
      if (hasCustomMirror && errorFocusIndex === 1) {
        handleResetMirror()
      } else {
        startAuth()
      }
    },
    onBack: platformBack
  }), [error, isLoading, errorActionCount, hasCustomMirror, errorFocusIndex, handleResetMirror, startAuth])

  useKeyboardNavigation(handlers)

  useEffect(() => {
    if (!userCode && !isLoading && !isAuthenticated && !error) {
      startAuth()
    }
  }, [userCode, isLoading, isAuthenticated, error, startAuth])

  useEffect(() => {
    if (isAuthenticated) {
      onAuthenticated()
    }
  }, [isAuthenticated, onAuthenticated])

  if (isLoading && !userCode) {
    return (
      <div class="auth-screen">
        <LoadingState message={t.loading} />
      </div>
    )
  }

  return (
    <div class="auth-screen">
      <div class="auth-card">
        <h1 class="auth-title">{t.authTitle}</h1>

        {userCode && (
          <>
            <p class="auth-instruction">{t.authInstructions}</p>
            <p class="auth-url">{verificationUri || t.authVisit}</p>
            <p class="auth-instruction" style={{ marginTop: '32px' }}>
              {t.authEnterCode}
            </p>
            <div class="auth-code">{userCode}</div>
            <div class="auth-code-underline" />

            <div class="auth-polling">
              <div class="auth-polling-dot" />
              <span>{t.authWaiting}</span>
            </div>
          </>
        )}

        {error && (
          <>
            <p class="auth-error">{error}</p>
            <div class="auth-error-actions">
              <button
                type="button"
                class={`error-retry-button auth-action-button${errorFocusIndex === 0 ? ' focused' : ''}`}
                onMouseEnter={() => setErrorFocusIndex(0)}
                onClick={startAuth}
              >
                {t.retry} (OK)
              </button>
              {hasCustomMirror && (
                <button
                  type="button"
                  class={`auth-reset-mirror-button auth-action-button${errorFocusIndex === 1 ? ' focused' : ''}`}
                  onMouseEnter={() => setErrorFocusIndex(1)}
                  onClick={handleResetMirror}
                >
                  {t.apiMirrorReset}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
