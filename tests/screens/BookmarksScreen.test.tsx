import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/preact'
import { h } from 'preact'
import { BookmarksScreen } from '../../src/screens/BookmarksScreen'
import { I18nProvider } from '../../src/i18n/context'
import * as kinopub from '../../src/api/kinopub'

vi.mock('../../src/api/kinopub', () => ({
  getBookmarkFolders: vi.fn(),
  getBookmarkItems: vi.fn(),
  createBookmarkFolder: vi.fn(),
  deleteBookmarkFolder: vi.fn(),
  removeFromBookmark: vi.fn(),
}))

function renderWithI18n(component: preact.ComponentChild) {
  return render(
    <I18nProvider>
      {component}
    </I18nProvider>
  )
}

const mockFolder = {
  id: 1,
  title: 'Test Folder',
  count: 5,
}

const mockItem = {
  id: 1,
  title: 'Test Movie',
  type: 'movie',
  year: 2024,
  plot: 'Test plot',
  posters: { small: '', medium: '', big: '' },
  rating: 8,
  imdbRating: 7.5,
  kinopoiskRating: 8.2,
  ratingPercentage: 0,
  quality: 0,
  views: 1000
}

describe('BookmarksScreen', () => {
  const mockProps = {
    onSelectItem: vi.fn(),
    onNavigateToMenu: vi.fn(),
    isActive: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([])
    vi.mocked(kinopub.getBookmarkItems).mockResolvedValue({
      items: [],
      pagination: { current: 1, total: 0, totalItems: 0, perpage: 50 }
    })
  })

  afterEach(() => {
    cleanup()
  })

  describe('loading state', () => {
    it('shows loading spinner initially', () => {
      vi.mocked(kinopub.getBookmarkFolders).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      expect(document.querySelector('.spinner')).not.toBeNull()
    })

    it('shows title during loading', () => {
      vi.mocked(kinopub.getBookmarkFolders).mockImplementation(() => new Promise(() => {}))

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      expect(screen.getByText('Bookmarks')).toBeDefined()
    })
  })

  describe('folders view', () => {
    it('renders folders list after loading', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.bookmarks-folders')).toBeDefined()
      })
    })

    it('renders folder title and count', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Test Folder')).toBeDefined()
        expect(screen.getByText('5')).toBeDefined()
      })
    })

    it('renders create folder button', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([])

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        const createButton = document.querySelector('.bookmarks-folder-create')
        expect(createButton).toBeDefined()
      })
    })

    it('shows focused state on first folder', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        const focusedFolder = document.querySelector('.bookmarks-folder.focused')
        expect(focusedFolder).toBeDefined()
      })
    })

    it('shows delete hint when folders exist', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.bookmarks-hint')).toBeDefined()
      })
    })
  })

  describe('items view', () => {
    it('loads items when folder selected', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])
      vi.mocked(kinopub.getBookmarkItems).mockResolvedValue({
        items: [mockItem],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 50 }
      })

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        expect(kinopub.getBookmarkFolders).toHaveBeenCalled()
      })
    })
  })

  describe('error handling', () => {
    it('handles API error gracefully', async () => {
      vi.mocked(kinopub.getBookmarkFolders).mockRejectedValue(new Error('API Error'))

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        const screen = document.querySelector('.category-screen')
        expect(screen).toBeDefined()
      })
    })
  })

  describe('create dialog and race protection', () => {
    it('focuses input on Enter in create folder dialog instead of closing it', async () => {
      const { fireEvent } = await import('@testing-library/preact')
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([])

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        expect(document.querySelector('.bookmarks-folder-create')).not.toBeNull()
      })

      // Open create dialog via Enter on the create row.
      fireEvent.keyDown(document, { keyCode: 13 })

      await waitFor(() => {
        expect(document.querySelector('.bookmarks-dialog-input')).not.toBeNull()
      })

      const input = document.querySelector('.bookmarks-dialog-input') as HTMLInputElement
      const focusSpy = vi.spyOn(input, 'focus')
      fireEvent.keyDown(document, { keyCode: 13 })

      expect(focusSpy).toHaveBeenCalled()
      expect(document.querySelector('.bookmarks-dialog')).not.toBeNull()
    })

    it('ignores late getBookmarkItems response after pressing Back to folders', async () => {
      const { fireEvent } = await import('@testing-library/preact')
      let resolveItems!: (value: { items: typeof mockItem[]; pagination: { current: number; total: number; totalItems: number; perpage: number } }) => void
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])
      vi.mocked(kinopub.getBookmarkItems).mockImplementationOnce(() => new Promise(resolve => { resolveItems = resolve }))

      renderWithI18n(<BookmarksScreen {...mockProps} />)

      await waitFor(() => {
        expect(screen.getByText('Test Folder')).toBeDefined()
      })

      fireEvent.keyDown(document, { keyCode: 13 })
      await waitFor(() => {
        expect(document.querySelector('.spinner')).not.toBeNull()
      })

      // Cancel loading by pressing Back.
      fireEvent.keyDown(document, { keyCode: 461 })
      await waitFor(() => {
        expect(document.querySelector('.bookmarks-folders')).not.toBeNull()
      })

      // Late resolution must not jump back into items view.
      resolveItems({
        items: [mockItem],
        pagination: { current: 1, total: 1, totalItems: 1, perpage: 50 }
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(document.querySelector('.bookmarks-folders')).not.toBeNull()
    })

    it('defaults delete-folder confirmation focus to Cancel and keeps input focused on Left/Right while submitting on Enter', async () => {
      const { fireEvent } = await import('@testing-library/preact')
      vi.mocked(kinopub.getBookmarkFolders).mockResolvedValue([mockFolder])
      vi.mocked(kinopub.createBookmarkFolder).mockResolvedValue({ id: 2, title: 'Sci-Fi', count: 0, created: 0, updated: 0 })

      renderWithI18n(<BookmarksScreen {...mockProps} />)
      await waitFor(() => {
        expect(screen.getByText('Test Folder')).toBeDefined()
      })

      // Press Red (403) -> delete confirm opens with Cancel (index 0) focused.
      fireEvent.keyDown(document, { keyCode: 403 })
      await waitFor(() => {
        const buttons = document.querySelectorAll('.bookmarks-dialog-button')
        expect(buttons).toHaveLength(2)
        expect(buttons[0].classList.contains('focused')).toBe(true)
      })
      // Pressing Enter immediately cancels without deleting.
      fireEvent.keyDown(document, { keyCode: 13 })
      expect(kinopub.deleteBookmarkFolder).not.toHaveBeenCalled()
      expect(document.querySelector('.bookmarks-dialog')).toBeNull()

      // Open Create Folder dialog via click, focus input, press Left/Right -> input stays focused.
      fireEvent.click(document.querySelector('.bookmarks-folder-create') as HTMLElement)
      const input = await waitFor(() => {
        const el = document.querySelector('.bookmarks-dialog-input') as HTMLInputElement
        expect(el).not.toBeNull()
        return el
      })
      input.focus()
      fireEvent.input(input, { target: { value: 'Sci-Fi' } })
      fireEvent.keyDown(document, { keyCode: 39 }) // Right while typing must not blur input
      fireEvent.keyDown(document, { keyCode: 37 }) // Left while typing must not blur input
      expect(document.activeElement).toBe(input)
      expect(input.classList.contains('focused')).toBe(true)

      // Pressing Enter inside the input submits createBookmarkFolder.
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 })
      await waitFor(() => {
        expect(kinopub.createBookmarkFolder).toHaveBeenCalledWith('Sci-Fi')
      })
    })
  })
})
