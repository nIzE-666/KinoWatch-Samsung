import { useState, useEffect, useMemo } from 'preact/hooks'
import { getUser, User } from '../api/kinopub'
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

  useEffect(() => {
    async function loadUser() {
      try {
        const userData = await getUser()
        setUser(userData)
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load user:', err)
      } finally {
        setLoading(false)
      }
    }
    loadUser()
  }, [])

  const openLogoutConfirm = () => {
    setConfirmFocusIndex(0)
    setShowLogoutConfirm(true)
  }

  const handlers = useMemo(() => {
    if (loading) {
      return {
        onLeft: onNavigateToMenu,
        onBack: onNavigateToMenu
      }
    }

    if (showLogoutConfirm) {
      return {
        onLeft: () => setConfirmFocusIndex(0),
        onRight: () => setConfirmFocusIndex(1),
        onBack: () => setShowLogoutConfirm(false),
        onEnter: () => {
          if (confirmFocusIndex === 0) {
            setShowLogoutConfirm(false)
          } else {
            setShowLogoutConfirm(false)
            onLogout()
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
          setConfirmFocusIndex(0)
          setShowLogoutConfirm(true)
        }
      }
    }
  }, [loading, showLogoutConfirm, confirmFocusIndex, focusedIndex, onNavigateToMenu, onLogout])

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
            <h2 class="user-dialog-title">{t.logout}</h2>
            <p class="user-dialog-message">{t.confirmLogout}</p>
            <div class="user-dialog-buttons">
              <button
                type="button"
                class={`user-dialog-button ${confirmFocusIndex === 0 ? 'focused' : ''}`}
                onMouseEnter={() => setConfirmFocusIndex(0)}
                onClick={() => setShowLogoutConfirm(false)}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                class={`user-dialog-button user-dialog-button-danger ${confirmFocusIndex === 1 ? 'focused' : ''}`}
                onMouseEnter={() => setConfirmFocusIndex(1)}
                onClick={() => {
                  setShowLogoutConfirm(false)
                  onLogout()
                }}
              >
                {t.logout}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
