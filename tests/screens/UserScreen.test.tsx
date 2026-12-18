import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/preact'
import { h } from 'preact'
import { UserScreen } from '../../src/screens/UserScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'

vi.mock('../../src/api/kinopub', () => ({
  getUser: vi.fn(),
  unlinkDevice: vi.fn(),
}))

function renderWithI18n(component: preact.ComponentChild) {
  return render(
    <I18nProvider>
      {component}
    </I18nProvider>
  )
}

const mockUser = {
  username: 'testuser',
  avatar: 'https://example.com/avatar.jpg',
  subscription: {
    active: true,
    endTime: Math.floor(Date.now() / 1000) + 86400 * 30,
    days: 30,
  },
}

const mockInactiveUser = {
  username: 'inactiveuser',
  avatar: '',
  subscription: {
    active: false,
    endTime: 0,
    days: 0,
  },
}

describe('UserScreen', () => {
  const mockProps = {
    onNavigateToMenu: vi.fn(),
    onLogout: vi.fn(),
    isActive: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(kinopub.getUser).mockResolvedValue(mockUser)
    vi.mocked(kinopub.unlinkDevice).mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
  })

  describe('loading state', () => {
    it('shows loading spinner initially', () => {
      vi.mocked(kinopub.getUser).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<UserScreen {...mockProps} />)

      expect(document.querySelector('.spinner')).not.toBeNull()
    })

    it('shows title during loading', () => {
      vi.mocked(kinopub.getUser).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<UserScreen {...mockProps} />)

      expect(screen.getByText('Profile')).toBeDefined()
    })
  })

  describe('user info display', () => {
    it('fetches user on mount', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getUser).toHaveBeenCalled()
      })
    })

    it('renders user screen container after loading', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.user-screen')).toBeDefined()
      })
    })

    it('renders username', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('testuser')).toBeDefined()
      })
    })

    it('renders user card', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.user-card')).toBeDefined()
      })
    })

    it('renders avatar when available', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        const avatar = document.querySelector('.user-avatar-image') as HTMLImageElement
        expect(avatar).toBeDefined()
        expect(avatar.src).toBe('https://example.com/avatar.jpg')
      })
    })

    it('renders avatar placeholder when no avatar', async () => {
      vi.mocked(kinopub.getUser).mockResolvedValue(mockInactiveUser)

      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.user-avatar-placeholder')).toBeDefined()
      })
    })
  })

  describe('subscription info', () => {
    it('shows active subscription badge', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Active')).toBeDefined()
      })
    })

    it('shows inactive subscription badge when inactive', async () => {
      vi.mocked(kinopub.getUser).mockResolvedValue(mockInactiveUser)

      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Inactive')).toBeDefined()
      })
    })

    it('shows days left for active subscription', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('30')).toBeDefined()
      })
    })

    it('shows subscription status label', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Subscription')).toBeDefined()
      })
    })
  })

  describe('logout button', () => {
    it('renders logout button', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Logout')).toBeDefined()
      })
    })

    it('shows focused state on logout button', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        const button = document.querySelector('.user-logout-button.focused')
        expect(button).toBeDefined()
      })
    })

    it('blocks Enter while loading and confirms logout with default focus on Cancel', async () => {
      let resolveUser!: (u: typeof mockUser) => void
      vi.mocked(kinopub.getUser).mockImplementationOnce(() => new Promise(r => { resolveUser = r }))

      renderWithI18n(<UserScreen {...mockProps} />)

      // Enter while loading must not log out or open confirm dialog.
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(mockProps.onLogout).not.toHaveBeenCalled()
      expect(document.querySelector('.user-dialog')).toBeNull()

      resolveUser(mockUser)
      await waitFor(() => {
        expect(document.querySelector('.user-logout-button')).not.toBeNull()
      })

      // Enter opens confirmation modal focused on Cancel (index 0).
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(document.querySelector('.user-dialog')).not.toBeNull()
      })
      const buttons = document.querySelectorAll('.user-dialog-button')
      expect(buttons[0].classList.contains('focused')).toBe(true)

      // Pressing Enter immediately cancels without logging out.
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(mockProps.onLogout).not.toHaveBeenCalled()
      expect(document.querySelector('.user-dialog')).toBeNull()

      // Open again, move Right to Logout, press Enter -> calls onLogout.
      fireEvent.keyDown(document, { keyCode: 13 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(mockProps.onLogout).toHaveBeenCalledTimes(1)
    })

    it('offers Unlink device & logout as 3rd option and still logs out locally if unlink fails', async () => {
      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.user-logout-button')).not.toBeNull()
      })

      // Open dialog -> Right twice -> focus index 2 (Unlink device & logout).
      fireEvent.keyDown(document, { keyCode: 13 })
      const buttons = document.querySelectorAll('.user-dialog-button')
      expect(buttons).toHaveLength(3)
      expect(buttons[0].classList.contains('focused')).toBe(true)

      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 39 })
      expect(document.querySelectorAll('.user-dialog-button')[2].classList.contains('focused')).toBe(true)

      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(kinopub.unlinkDevice).toHaveBeenCalledTimes(1)
        expect(mockProps.onLogout).toHaveBeenCalledTimes(1)
      })

      // Honest unlink failure (#36): shows Retry unlink + Sign out locally only without silent logout.
      vi.mocked(kinopub.unlinkDevice).mockRejectedValueOnce(new Error('Network offline'))
      fireEvent.keyDown(document, { keyCode: 13 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeDefined()
        expect(screen.getByText('Retry unlink')).toBeDefined()
        expect(screen.getByText('Sign out locally only')).toBeDefined()
      })
      expect(mockProps.onLogout).toHaveBeenCalledTimes(1)

      // Choosing "Sign out locally only" (index 1) lets the user sign out locally.
      fireEvent.keyDown(document, { keyCode: 39 })
      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(mockProps.onLogout).toHaveBeenCalledTimes(2)
      })
    })
  })

  describe('error handling', () => {
    it('handles API error gracefully', async () => {
      vi.mocked(kinopub.getUser).mockRejectedValue(new Error('API Error'))

      renderWithI18n(<UserScreen {...mockProps} />)

      await waitFor(() => {
        const screen = document.querySelector('.user-screen')
        expect(screen).toBeDefined()
      })
    })
  })
})
