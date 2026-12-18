import { useState, useEffect, useMemo, useCallback, useRef } from 'preact/hooks'
import { getUser, unlinkDevice, User } from '../api/kinopub'
import { useKeyboardNavigation } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { useI18n } from '../i18n'
import { formatUnixDate } from '../utils/formatDate'
import '../styles/user.css'

interface UserScreenProps {
  onNavigateToMenu: () => void
  onLogout: () => void
  isActive: boolean
}

export function UserScreen({ onNavigateToMenu, onLogout, isActive }: UserScreenProps) {
  const { t, language } = useI18n()
  const [loading, setLoading] = useState(true)
  const [user, setUser] = useState<User | null>(null)
  const [focusedIndex, setFocusedIndex] = useState(0)
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false)
  const [confirmFocusIndex, setConfirmFocusIndex] = useState(0)
  const [unlinking, setUnlinking] = useState(false)
  const [unlinkFailed, setUnlinkFailed] = useState(false)
  const unlinkingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    async function loadUser() {
      try {
        const userData = await getUser()
        if (mountedRef.current) setUser(userData)
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load user:', err)
      } finally {
        if (mountedRef.current) setLoading(false)
      }
    }
    loadUser()
  }, [])

  const openLogoutConfirm = () => {
    setUnlinkFailed(false)
    setConfirmFocusIndex(0)
    setShowLogoutConfirm(true)
  }

  const closeLogoutConfirm = useCallback(() => {
    if (unlinkingRef.current) return
    setUnlinkFailed(false)
    setShowLogoutConfirm(false)
  }, [])

  const handleLocalLogoutOnly = useCallback(() => {
    if (unlinkingRef.current) return
    setUnlinkFailed(false)
    setShowLogoutConfirm(false)
    onLogout()
  }, [onLogout])

  const handleUnlinkAndLogout = useCallback(async () => {
    if (unlinkingRef.current) return
    unlinkingRef.current = true
    setUnlinking(true)
    try {
      if (typeof unlinkDevice === 'function') {
        await unlinkDevice()
      }
      if (!mountedRef.current) return
      unlinkingRef.current = false
      setUnlinking(false)
      setUnlinkFailed(false)
      setShowLogoutConfirm(false)
      onLogout()
    } catch (err) {
      if (import.meta.env.DEV) console.error('unlinkDevice failed:', err)
      if (!mountedRef.current) return
      unlinkingRef.current = false
      setUnlinking(false)
      setUnlinkFailed(true)
      setConfirmFocusIndex(0)
    }
  }, [onLogout])

  const handlers = useMemo(() => {
    if (loading) {
      return {
        onLeft: onNavigateToMenu,
        onBack: onNavigateToMenu
      }
    }

    if (showLogoutConfirm) {
      if (unlinkFailed) {
        return {
          onLeft: () => { if (!unlinking) setConfirmFocusIndex(0) },
          onUp: () => { if (!unlinking) setConfirmFocusIndex(0) },
          onRight: () => { if (!unlinking) setConfirmFocusIndex(1) },
          onDown: () => { if (!unlinking) setConfirmFocusIndex(1) },
          onBack: closeLogoutConfirm,
          onEnter: () => {
            if (unlinking) return
            if (confirmFocusIndex === 0) {
              void handleUnlinkAndLogout()
            } else {
              handleLocalLogoutOnly()
            }
          }
        }
      }

      return {
        onLeft: () => { if (!unlinking) setConfirmFocusIndex(prev => Math.max(0, prev - 1)) },
        onUp: () => { if (!unlinking) setConfirmFocusIndex(prev => Math.max(0, prev - 1)) },
        onRight: () => { if (!unlinking) setConfirmFocusIndex(prev => Math.min(2, prev + 1)) },
        onDown: () => { if (!unlinking) setConfirmFocusIndex(prev => Math.min(2, prev + 1)) },
        onBack: closeLogoutConfirm,
        onEnter: () => {
          if (unlinking) return
          if (confirmFocusIndex === 0) {
            closeLogoutConfirm()
          } else if (confirmFocusIndex === 1) {
            handleLocalLogoutOnly()
          } else {
            void handleUnlinkAndLogout()
          }
        }
      }
    }

    return {
      onLeft: onNavigateToMenu,
      onBack: onNavigateToMenu,
      onUp: () => setFocusedIndex(0),
      onDown: () => setFocusedIndex(0),
      onEnter: () => {
        if (focusedIndex === 0) {
          setUnlinkFailed(false)
          setConfirmFocusIndex(0)
          setShowLogoutConfirm(true)
        }
      }
    }
  }, [
    loading,
    showLogoutConfirm,
    unlinkFailed,
    confirmFocusIndex,
    unlinking,
    focusedIndex,
    onNavigateToMenu,
    closeLogoutConfirm,
    handleLocalLogoutOnly,
    handleUnlinkAndLogout
  ])

  useKeyboardNavigation(handlers, isActive)

  if (loading) {
    return (
      <div class="user-screen">
        <h1 class="user-title">{t.profile}</h1>
        <LoadingState />
      </div>
    )
  }

  return (
    <div class="user-screen">
      <h1 class="user-title">{t.profile}</h1>

      <div class="user-card">
        <div class="user-avatar">
          {user?.avatar ? (
            <img src={user.avatar} alt={user.username} class="user-avatar-image" />
          ) : (
            <div class="user-avatar-placeholder">
              {user?.username?.charAt(0).toUpperCase() || '?'}
            </div>
          )}
        </div>

        <div class="user-info">
          <h2 class="user-username">{user?.username || 'Unknown'}</h2>

          <div class="user-subscription">
            <div class="user-subscription-status">
              <span class="user-subscription-label">{t.subscription}</span>
              <span class={`user-subscription-badge ${user?.subscription?.active ? 'active' : 'inactive'}`}>
                {user?.subscription?.active ? t.subscriptionActive : t.subscriptionInactive}
              </span>
            </div>

            {user?.subscription?.active && (
              <>
                <div class="user-subscription-row">
                  <span class="user-subscription-label">{t.expires}</span>
                  <span class="user-subscription-value">
                    {formatUnixDate(user.subscription.endTime, language)}
                  </span>
                </div>
                <div class="user-subscription-row">
                  <span class="user-subscription-label">{t.daysLeft}</span>
                  <span class="user-subscription-value">
                    {user.subscription.days}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div class="user-actions">
        <button
          type="button"
          class={`user-logout-button ${focusedIndex === 0 && !showLogoutConfirm ? 'focused' : ''}`}
          onClick={openLogoutConfirm}
        >
          {t.logout}
        </button>
      </div>

      {showLogoutConfirm && (
        <div class="user-dialog-overlay" role="dialog" aria-modal="true">
          <div class="user-dialog">
            <h2 class="user-dialog-title">{unlinkFailed ? t.unlinkAndLogout : t.logout}</h2>
            {unlinkFailed ? (
              <>
                <p class="user-dialog-message user-dialog-error" role="alert">{t.unlinkFailedMessage}</p>
                <div class="user-dialog-buttons">
                  <button
                    type="button"
                    class={`user-dialog-button ${confirmFocusIndex === 0 ? 'focused' : ''}`}
                    disabled={unlinking}
                    onMouseEnter={() => { if (!unlinking) setConfirmFocusIndex(0) }}
                    onClick={() => { void handleUnlinkAndLogout() }}
                  >
                    {t.retryUnlink}
                  </button>
                  <button
                    type="button"
                    class={`user-dialog-button user-dialog-button-danger ${confirmFocusIndex === 1 ? 'focused' : ''}`}
                    disabled={unlinking}
                    onMouseEnter={() => { if (!unlinking) setConfirmFocusIndex(1) }}
                    onClick={handleLocalLogoutOnly}
                  >
                    {t.signOutLocallyOnly}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p class="user-dialog-message">{t.confirmLogout}</p>
                <div class="user-dialog-buttons">
                  <button
                    type="button"
                    class={`user-dialog-button ${confirmFocusIndex === 0 ? 'focused' : ''}`}
                    disabled={unlinking}
                    onMouseEnter={() => { if (!unlinking) setConfirmFocusIndex(0) }}
                    onClick={closeLogoutConfirm}
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    class={`user-dialog-button user-dialog-button-danger ${confirmFocusIndex === 1 ? 'focused' : ''}`}
                    disabled={unlinking}
                    onMouseEnter={() => { if (!unlinking) setConfirmFocusIndex(1) }}
                    onClick={handleLocalLogoutOnly}
                  >
                    {t.logout}
                  </button>
                  <button
                    type="button"
                    class={`user-dialog-button user-dialog-button-danger ${confirmFocusIndex === 2 ? 'focused' : ''}`}
                    disabled={unlinking}
                    onMouseEnter={() => { if (!unlinking) setConfirmFocusIndex(2) }}
                    onClick={() => { void handleUnlinkAndLogout() }}
                  >
                    {t.unlinkAndLogout}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
