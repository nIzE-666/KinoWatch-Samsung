import { useLayoutEffect, useRef } from 'preact/hooks'
import { BookmarkFolder } from '../api/kinopub'
import { useI18n } from '../i18n'

interface FolderDialogProps {
  folders: BookmarkFolder[]
  bookmarkedFolderIds: number[]
  focusedIndex: number
  error?: string | null
  onRetry?: () => void
  onSelect: (index: number) => void
  onConfirm: (index?: number) => void
}

function scrollOptionIntoContainer(container: HTMLElement, focused: HTMLElement): void {
  const containerRect = container.getBoundingClientRect()
  const itemRect = focused.getBoundingClientRect()
  if (containerRect.height > 0 && itemRect.height > 0) {
    const itemTop = itemRect.top - containerRect.top + container.scrollTop
    const itemHeight = itemRect.height
    const viewHeight = container.clientHeight || containerRect.height
    if (itemTop < container.scrollTop) {
      container.scrollTop = Math.max(0, itemTop)
    } else if (itemTop + itemHeight > container.scrollTop + viewHeight) {
      container.scrollTop = Math.max(0, itemTop + itemHeight - viewHeight)
    }
    return
  }
  const top = focused.offsetTop
  const height = focused.offsetHeight
  if (top < container.scrollTop) {
    container.scrollTop = Math.max(0, top)
  } else if (container.clientHeight > 0 && top + height > container.scrollTop + container.clientHeight) {
    container.scrollTop = Math.max(0, top + height - container.clientHeight)
  }
}

function focusElementSafely(el: HTMLElement | null): void {
  if (!el || !el.isConnected) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    el.focus()
  }
}

export function FolderDialog({ folders, bookmarkedFolderIds, focusedIndex, error = null, onRetry, onSelect, onConfirm }: FolderDialogProps) {
  const { t } = useI18n()
  const dialogRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const container = dialogRef.current
    if (!container) return
    if (error) {
      const retryBtn = container.querySelector('.item-folder-error button') as HTMLElement | null
      focusElementSafely(retryBtn || container)
      return
    }
    const focused = container.querySelector('.item-folder-option.focused') as HTMLElement | null
    if (!focused) {
      focusElementSafely(container)
      return
    }
    focusElementSafely(focused)
    scrollOptionIntoContainer(container, focused)
  }, [focusedIndex, folders.length, error])

  return (
    <div class="item-folder-dialog-overlay">
      <div
        class="item-folder-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-dialog-title"
        tabIndex={-1}
      >
        <h2 id="folder-dialog-title">{t.addToBookmarks}</h2>
        {error ? (
          <div class="item-folder-error" role="alert">
            <p class="item-folder-error-message">{error}</p>
            {onRetry && (
              <button
                type="button"
                tabIndex={0}
                class="item-button item-button-secondary focused"
                onClick={onRetry}
              >
                {t.retry}
              </button>
            )}
          </div>
        ) : (
          <>
            <div
              class="item-folder-list"
              role="listbox"
              aria-label={t.addToBookmarks}
              aria-multiselectable="true"
            >
              {folders.map((folder, idx) => {
                const isBookmarked = bookmarkedFolderIds.includes(folder.id)
                const isFocused = focusedIndex === idx
                return (
                  <div
                    key={folder.id}
                    id={`folder-option-${folder.id}`}
                    role="option"
                    aria-selected={isBookmarked ? 'true' : 'false'}
                    aria-checked={isBookmarked ? 'true' : 'false'}
                    tabIndex={isFocused ? 0 : -1}
                    class={`item-folder-option ${isFocused ? 'focused' : ''}`}
                    onMouseEnter={() => onSelect(idx)}
                    onClick={() => onConfirm(idx)}
                  >
                    <span class="item-folder-name">{folder.title}</span>
                    {isBookmarked && (
                      <span class="item-folder-added" aria-hidden="true">✓</span>
                    )}
                    <span class="item-folder-count">{folder.count}</span>
                  </div>
                )
              })}
            </div>
            {folders.length === 0 && (
              <p class="item-folder-empty">{t.errorNoItems}</p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
