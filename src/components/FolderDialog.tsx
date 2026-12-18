import { useEffect, useRef } from 'preact/hooks'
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

export function FolderDialog({ folders, bookmarkedFolderIds, focusedIndex, error = null, onRetry, onSelect, onConfirm }: FolderDialogProps) {
  const { t } = useI18n()
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = dialogRef.current
    const focused = container?.querySelector('.item-folder-option.focused') as HTMLElement | null
    if (!container || !focused) return
    const top = focused.offsetTop
    const height = focused.offsetHeight
    if (top < container.scrollTop) {
      container.scrollTop = top
    } else if (top + height > container.scrollTop + container.clientHeight) {
      container.scrollTop = top + height - container.clientHeight
    }
  }, [focusedIndex, folders.length])

  return (
    <div class="item-folder-dialog-overlay">
      <div class="item-folder-dialog" ref={dialogRef}>
        <h2>{t.addToBookmarks}</h2>
        {error ? (
          <div class="item-folder-error" role="alert">
            <p class="item-folder-error-message">{error}</p>
            {onRetry && (
              <button
                type="button"
                class="item-button item-button-secondary focused"
                onClick={onRetry}
              >
                {t.retry}
              </button>
            )}
          </div>
        ) : (
          <>
            <div class="item-folder-list">
              {folders.map((folder, idx) => (
                <div
                  key={folder.id}
                  class={`item-folder-option ${focusedIndex === idx ? 'focused' : ''}`}
                  onMouseEnter={() => onSelect(idx)}
                  onClick={() => onConfirm(idx)}
                >
                  <span class="item-folder-name">{folder.title}</span>
                  {bookmarkedFolderIds.includes(folder.id) && (
                    <span class="item-folder-added">✓</span>
                  )}
                  <span class="item-folder-count">{folder.count}</span>
                </div>
              ))}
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
