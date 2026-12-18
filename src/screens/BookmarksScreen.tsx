import { useState, useEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { getBookmarkFolders, getBookmarkItems, createBookmarkFolder, deleteBookmarkFolder, removeFromBookmark, BookmarkFolder, MovieItem } from '../api/kinopub'
import { MovieCard } from '../components/MovieCard'
import { GridScreen } from '../components/GridScreen'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers, useScrollToFocused } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import '../styles/category.css'
import '../styles/bookmarks.css'

const BOOKMARKS_PER_PAGE = 50

interface BookmarksScreenProps {
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
  initialFolderId?: number | null
  initialFolderIndex?: number
  initialItemIndex?: number
  onStateChange?: (state: {
    folderId: number | null
    folderIndex: number
    itemIndex: number
  }) => void
}

type ViewMode = 'folders' | 'items'

export function BookmarksScreen({
  onSelectItem,
  onNavigateToMenu,
  isActive,
  initialFolderId = null,
  initialFolderIndex = 0,
  initialItemIndex = 0,
  onStateChange
}: BookmarksScreenProps) {
  const { t } = useI18n()
  const [folders, setFolders] = useState<BookmarkFolder[]>([])
  const [items, setItems] = useState<MovieItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [foldersError, setFoldersError] = useState<string | null>(null)
  const [itemsError, setItemsError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [loadMoreRetryFocused, setLoadMoreRetryFocused] = useState(false)
  const [foldersRetryToken, setFoldersRetryToken] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [viewMode, setViewMode] = useState<ViewMode>(initialFolderId != null ? 'items' : 'folders')
  const [selectedFolder, setSelectedFolder] = useState<BookmarkFolder | null>(null)
  const [focusedIndex, setFocusedIndex] = useState(
    initialFolderId != null ? initialItemIndex : initialFolderIndex
  )
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const [savedFolderIndex, setSavedFolderIndex] = useState(initialFolderIndex)
  const [showCreateDialog, setShowCreateDialog] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [actionLoading, setActionLoading] = useState(false)
  const [dialogFocusIndex, setDialogFocusIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const itemsRef = useRef(items)
  itemsRef.current = items
  const viewModeRef = useRef<ViewMode>(viewMode)
  viewModeRef.current = viewMode
  const activeFolderIdRef = useRef<number | null>(selectedFolder?.id ?? null)
  activeFolderIdRef.current = selectedFolder?.id ?? null
  const folderInputRef = useRef<HTMLInputElement>(null)
  const requestIdRef = useRef(0)
  const removeSeqRef = useRef(0)
  const loadingMoreRef = useRef(false)
  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange
  const restoredFolderRef = useRef(false)
  const initialItemIndexRef = useRef(initialItemIndex)
  const { itemsPerRow, cardWidth } = useGridLayout('.category-grid', 240, [items.length, viewMode])

  const emitState = useCallback((folderId: number | null, folderIndex: number, itemIndex: number) => {
    onStateChangeRef.current?.({ folderId, folderIndex, itemIndex })
  }, [])

  const loadFolderItemsPage = useCallback(async (
    folder: BookmarkFolder,
    folderIndex: number,
    page: number,
    append: boolean,
    focusIndex?: number
  ) => {
    const requestId = ++requestIdRef.current
    activeFolderIdRef.current = folder.id
    viewModeRef.current = 'items'
    if (append) {
      loadingMoreRef.current = true
      setLoadingMore(true)
      setLoadMoreError(null)
      setLoadMoreRetryFocused(false)
    } else {
      loadingMoreRef.current = false
      setActionLoading(false)
      setSelectedFolder(folder)
      setViewMode('items')
      setLoading(true)
      setItemsError(null)
      setLoadMoreError(null)
      setLoadMoreRetryFocused(false)
    }
    setSavedFolderIndex(folderIndex)
    try {
      const response = await getBookmarkItems(folder.id, page, BOOKMARKS_PER_PAGE)
      if (!mountedRef.current || requestIdRef.current !== requestId) return
      setItems(prev => {
        if (!append) return response.items
        const seen = new Set(prev.map(i => i.id))
        return [...prev, ...response.items.filter(i => !seen.has(i.id))]
      })
      setHasMore(page < response.pagination.total)
      setCurrentPage(page)
      setSelectedFolder(folder)
      setViewMode('items')
      setItemsError(null)
      setLoadMoreError(null)
      if (!append) {
        const safeFocus = Math.min(
          Math.max(0, focusIndex ?? 0),
          Math.max(0, response.items.length - 1)
        )
        setFocusedIndex(safeFocus)
        emitState(folder.id, folderIndex, safeFocus)
      }
    } catch (err) {
      if (!mountedRef.current || requestIdRef.current !== requestId) return
      if (import.meta.env.DEV) console.error('Failed to load bookmark items:', err)
      if (append) {
        setLoadMoreError(t.errorLoading)
      } else {
        setItems([])
        setHasMore(false)
        setItemsError(t.errorLoading)
      }
    } finally {
      if (mountedRef.current && requestIdRef.current === requestId) {
        loadingMoreRef.current = false
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [emitState, t.errorLoading])

  const retryFolders = useCallback(() => {
    setFoldersError(null)
    setFoldersRetryToken(prev => prev + 1)
  }, [])

  // Load folders on mount (or explicit retry). Do NOT re-run when parent echoes focus via
  // onStateChange — that was causing a full-page spinner from ~row 3.
  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    async function loadFolders() {
      setLoading(true)
      setFoldersError(null)
      try {
        const data = await getBookmarkFolders()
        if (cancelled) return
        setFolders(data)
        setFoldersError(null)

        if (!restoredFolderRef.current && initialFolderId != null) {
          restoredFolderRef.current = true
          const folder = data.find(f => f.id === initialFolderId) || null
          const folderIndex = folder
            ? Math.max(0, data.findIndex(f => f.id === initialFolderId))
            : initialFolderIndex
          if (folder) {
            await loadFolderItemsPage(
              folder,
              folderIndex,
              1,
              false,
              initialItemIndexRef.current
            )
            return
          }
          setViewMode('folders')
          setFocusedIndex(folderIndex)
          emitState(null, folderIndex, 0)
        }
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load bookmarks:', err)
        if (!cancelled) {
          setFolders([])
          setFoldersError(t.errorLoading)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void loadFolders()
    return () => {
      mountedRef.current = false
      cancelled = true
      requestIdRef.current += 1
    }
    // intentionally mount-or-retry only
  }, [foldersRetryToken])

  useEffect(() => {
    if (viewMode === 'folders') {
      emitState(null, focusedIndex, 0)
    } else if (selectedFolder) {
      emitState(selectedFolder.id, savedFolderIndex, focusedIndex)
    }
  }, [viewMode, focusedIndex, selectedFolder, savedFolderIndex, emitState])

  const loadFolderItems = useCallback((folder: BookmarkFolder, folderIndex: number) => {
    return loadFolderItemsPage(folder, folderIndex, 1, false, 0)
  }, [loadFolderItemsPage])

  const loadMore = useCallback(() => {
    if (!selectedFolder || loadingMore || loadingMoreRef.current || !hasMore) return
    void loadFolderItemsPage(selectedFolder, savedFolderIndex, currentPage + 1, true)
  }, [selectedFolder, loadingMore, hasMore, savedFolderIndex, currentPage, loadFolderItemsPage])

  const goBackToFolders = useCallback(() => {
    requestIdRef.current += 1
    loadingMoreRef.current = false
    activeFolderIdRef.current = null
    viewModeRef.current = 'folders'
    setActionLoading(false)
    setLoading(false)
    setLoadingMore(false)
    setItemsError(null)
    setLoadMoreError(null)
    setLoadMoreRetryFocused(false)
    setViewMode('folders')
    setSelectedFolder(null)
    setItems([])
    setHasMore(false)
    setCurrentPage(1)
    setFocusedIndex(savedFolderIndex)
    emitState(null, savedFolderIndex, 0)
  }, [savedFolderIndex, emitState])

  const handleCreateFolder = useCallback(async () => {
    if (!newFolderName.trim() || actionLoading) return
    setActionLoading(true)
    try {
      const folder = await createBookmarkFolder(newFolderName.trim())
      setFolders(prev => [...prev, folder])
      setNewFolderName('')
      setShowCreateDialog(false)
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to create folder:', err)
    } finally {
      setActionLoading(false)
    }
  }, [newFolderName, actionLoading])

  const handleDeleteFolder = useCallback(async () => {
    const folder = folders[focusedIndex]
    if (!folder || actionLoading) return
    setActionLoading(true)
    try {
      await deleteBookmarkFolder(folder.id)
      setFolders(prev => prev.filter(f => f.id !== folder.id))
      setShowDeleteConfirm(false)
      setFocusedIndex(prev => Math.max(0, Math.min(prev, folders.length - 2)))
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to delete folder:', err)
    } finally {
      setActionLoading(false)
    }
  }, [folders, focusedIndex, actionLoading])

  const handleRemoveItem = useCallback(async () => {
    if (!selectedFolder || actionLoading) return
    const item = items[focusedIndex]
    if (!item) return
    const targetFolderId = selectedFolder.id
    const capturedRequestId = requestIdRef.current
    const targetPage = currentPage
    const hadMore = hasMore
    const removeSeq = ++removeSeqRef.current
    setActionLoading(true)
    try {
      await removeFromBookmark(item.id, targetFolderId)
      if (!mountedRef.current) return
      // Always update the target folder's cached item count even if user navigated away.
      setFolders(prev => prev.map(f => (
        f.id === targetFolderId ? { ...f, count: Math.max(0, f.count - 1) } : f
      )))
      // Only mutate the currently displayed items if we are still in the same folder & generation.
      if (
        viewModeRef.current !== 'items' ||
        activeFolderIdRef.current !== targetFolderId ||
        requestIdRef.current !== capturedRequestId
      ) {
        return
      }
      const nextItems = itemsRef.current.filter(i => i.id !== item.id)
      setItems(nextItems)
      setFocusedIndex(prev => Math.max(0, Math.min(prev, Math.max(0, nextItems.length - 1))))

      // When deleting from a multi-page folder, refresh the affected page boundary so
      // an item shifted up from page + 1 by the server is not skipped by subsequent loadMore.
      if (hadMore || targetPage > 1) {
        try {
          const refreshed = await getBookmarkItems(targetFolderId, targetPage, BOOKMARKS_PER_PAGE)
          if (
            !mountedRef.current ||
            viewModeRef.current !== 'items' ||
            activeFolderIdRef.current !== targetFolderId ||
            requestIdRef.current !== capturedRequestId
          ) {
            return
          }
          setItems(prev => {
            const seen = new Set(prev.map(i => i.id))
            const shifted = refreshed.items.filter(i => i.id !== item.id && !seen.has(i.id))
            return shifted.length > 0 ? [...prev, ...shifted] : prev
          })
          setHasMore(targetPage < refreshed.pagination.total)
        } catch (refreshErr) {
          if (import.meta.env.DEV) console.error('Failed to refresh bookmark page boundary:', refreshErr)
        }
      }
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to remove bookmark item:', err)
    } finally {
      if (mountedRef.current && removeSeqRef.current === removeSeq) {
        setActionLoading(false)
      }
    }
  }, [selectedFolder, items, focusedIndex, actionLoading, currentPage, hasMore])

  useEffect(() => {
    if (showCreateDialog && dialogFocusIndex !== 0) {
      folderInputRef.current?.blur()
    }
  }, [showCreateDialog, dialogFocusIndex])

  const foldersHandlers = useMemo(() => {
    if (showCreateDialog) {
      return {
        onLeft: () => {
          if (document.activeElement === folderInputRef.current) return
          setDialogFocusIndex(prev => Math.max(0, prev - 1))
        },
        onRight: () => {
          if (document.activeElement === folderInputRef.current) return
          setDialogFocusIndex(prev => Math.min(2, prev + 1))
        },
        onUp: () => setDialogFocusIndex(0),
        onDown: () => setDialogFocusIndex(prev => (prev === 0 ? 2 : prev)),
        onEnter: () => {
          if (dialogFocusIndex === 0) {
            folderInputRef.current?.focus()
          } else if (dialogFocusIndex === 1) {
            setShowCreateDialog(false)
          } else {
            handleCreateFolder()
          }
        },
        onBack: () => {
          if (document.activeElement === folderInputRef.current) {
            folderInputRef.current?.blur()
            return
          }
          setShowCreateDialog(false)
        }
      }
    }

    if (showDeleteConfirm) {
      return {
        onLeft: () => setDialogFocusIndex(prev => Math.max(0, prev - 1)),
        onRight: () => setDialogFocusIndex(prev => Math.min(1, prev + 1)),
        onEnter: () => {
          if (dialogFocusIndex === 0) setShowDeleteConfirm(false)
          else handleDeleteFolder()
        },
        onBack: () => setShowDeleteConfirm(false)
      }
    }

    return {
      onLeft: onNavigateToMenu,
      onBack: onNavigateToMenu,
      onUp: () => {
        setScrollWithFocus(true)
        setFocusedIndex(prev => Math.max(0, prev - 1))
      },
      onDown: () => {
        setScrollWithFocus(true)
        setFocusedIndex(prev => Math.min(folders.length, prev + 1))
      },
      onEnter: () => {
        if (focusedIndex === folders.length) {
          setShowCreateDialog(true)
          setNewFolderName(t.newFolderName)
          setDialogFocusIndex(0)
        } else {
          const folder = folders[focusedIndex]
          if (folder) {
            loadFolderItems(folder, focusedIndex)
          }
        }
      },
      onRed: () => {
        if (folders[focusedIndex]) {
          setShowDeleteConfirm(true)
          setDialogFocusIndex(0)
        }
      }
    }
  }, [folders, focusedIndex, onNavigateToMenu, loadFolderItems, showCreateDialog, showDeleteConfirm, handleCreateFolder, handleDeleteFolder, t, dialogFocusIndex])

  const itemsHandlers = useMemo(() => {
    if (loadMoreRetryFocused) {
      return {
        onUp: () => setLoadMoreRetryFocused(false),
        onLeft: onNavigateToMenu,
        onBack: goBackToFolders,
        onEnter: loadMore
      }
    }
    const currentRow = Math.floor(focusedIndex / itemsPerRow)
    const totalRows = Math.ceil(items.length / itemsPerRow)
    const gridHandlers = createGridNavigationHandlers({
      itemCount: items.length,
      itemsPerRow,
      focusedIndex,
      setFocusedIndex: (index) => {
        setScrollWithFocus(true)
        setFocusedIndex(index)
      },
      onSelect: (index) => {
        const item = items[index]
        if (item) {
          onSelectItem(item.id, item)
        }
      },
      onLeftEdge: onNavigateToMenu
    })

    return {
      ...gridHandlers,
      onDown: () => {
        if (currentRow >= totalRows - 1 && loadMoreError && !loadingMore) {
          setLoadMoreRetryFocused(true)
          return
        }
        gridHandlers.onDown?.()
        if (!loadMoreError && currentRow >= totalRows - 2 && hasMore) {
          loadMore()
        }
      },
      onBack: goBackToFolders,
      onRed: handleRemoveItem
    }
  }, [loadMoreRetryFocused, loadMoreError, loadingMore, items, focusedIndex, onNavigateToMenu, onSelectItem, itemsPerRow, goBackToFolders, handleRemoveItem, hasMore, loadMore])

  const loadingHandlers = useMemo(() => ({
    onBack: viewMode === 'items' ? goBackToFolders : onNavigateToMenu,
    onLeft: onNavigateToMenu
  }), [viewMode, goBackToFolders, onNavigateToMenu])

  const showFoldersError = viewMode === 'folders' && Boolean(foldersError) && folders.length === 0 && !loading
  const showItemsError = viewMode === 'items' && Boolean(itemsError) && items.length === 0 && !loading

  useKeyboardNavigation(
    loading ? loadingHandlers : (viewMode === 'folders' ? foldersHandlers : itemsHandlers),
    isActive && !showFoldersError && !showItemsError
  )

  useScrollToFocused({
    containerRef,
    focusedIndex,
    itemSelector: '.bookmarks-folder',
    direction: 'vertical',
    center: false,
    itemCount: folders.length + 1,
    enabled: isActive && !loading && viewMode === 'folders' && scrollWithFocus
  })

  const handleHoverItem = useCallback((index: number) => {
    setScrollWithFocus(false)
    setFocusedIndex(index)
  }, [])

  const handleSelectItemIndex = useCallback((index: number) => {
    const item = itemsRef.current[index]
    if (item) onSelectItem(item.id, item)
  }, [onSelectItem])

  const renderItem = useCallback((item: MovieItem, index: number, focused: boolean) => (
    <MovieCard
      movie={item}
      index={index}
      focused={focused}
      onHoverIndex={handleHoverItem}
      onSelectIndex={handleSelectItemIndex}
    />
  ), [handleHoverItem, handleSelectItemIndex])

  if (loading && viewMode === 'folders') {
    return (
      <div class="category-screen">
        <h1 class="category-title">{t.menuBookmarks}</h1>
        <LoadingState />
      </div>
    )
  }

  if (loading && viewMode === 'items') {
    return (
      <div class="category-screen">
        <h1 class="category-title">{selectedFolder?.title || t.menuBookmarks}</h1>
        <LoadingState />
      </div>
    )
  }

  if (viewMode === 'items' && selectedFolder) {
    return (
      <GridScreen
        title={selectedFolder.title}
        loading={false}
        items={items}
        focusedIndex={loadMoreRetryFocused ? -1 : focusedIndex}
        itemsPerRow={itemsPerRow}
        scrollToFocused={scrollWithFocus && !loadMoreRetryFocused}
        renderItem={renderItem}
        getItemKey={(item) => item.id}
        emptyMessage={t.errorNoItems}
        error={itemsError}
        onRetry={() => { void loadFolderItems(selectedFolder, savedFolderIndex) }}
        onErrorBack={goBackToFolders}
        onNavigateToMenu={onNavigateToMenu}
        errorActive={isActive && showItemsError}
        containerRef={containerRef}
        cardWidth={cardWidth}
        footer={loadingMore ? (
          <div class="category-loading-more">
            <LoadingState />
          </div>
        ) : loadMoreError ? (
          <div class="category-load-more-error" role="alert">
            <span class="error-message">{loadMoreError}</span>
            <button
              type="button"
              class={`error-retry-button ${loadMoreRetryFocused ? 'focused' : ''}`}
              onMouseEnter={() => setLoadMoreRetryFocused(true)}
              onClick={loadMore}
            >
              {t.retry}
            </button>
          </div>
        ) : null}
      />
    )
  }

  if (showFoldersError) {
    return (
      <div class="category-screen" ref={containerRef}>
        <h1 class="category-title">{t.menuBookmarks}</h1>
        <ErrorState
          message={foldersError || t.errorLoading}
          onRetry={retryFolders}
          onBack={onNavigateToMenu}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  return (
    <div class="category-screen" ref={containerRef}>
      <h1 class="category-title">{t.menuBookmarks}</h1>
      <div class="bookmarks-folders">
        {folders.map((folder, index) => (
          <div
            key={folder.id}
            class={`bookmarks-folder ${focusedIndex === index ? 'focused' : ''}`}
            onMouseEnter={() => {
              setScrollWithFocus(false)
              setFocusedIndex(index)
            }}
            onClick={() => loadFolderItems(folder, index)}
          >
            <div class="bookmarks-folder-title">{folder.title}</div>
            <div class="bookmarks-folder-count">{folder.count}</div>
          </div>
        ))}
        <div
          class={`bookmarks-folder bookmarks-folder-create ${focusedIndex === folders.length ? 'focused' : ''}`}
          onMouseEnter={() => {
            setScrollWithFocus(false)
            setFocusedIndex(folders.length)
          }}
          onClick={() => {
            setShowCreateDialog(true)
            setNewFolderName(t.newFolderName)
            setDialogFocusIndex(0)
          }}
        >
          <div class="bookmarks-folder-title">+ {t.createFolder}</div>
        </div>
      </div>
      {folders.length > 0 && (
        <div class="bookmarks-hint">{t.deleteFolderHint}</div>
      )}

      {showCreateDialog && (
        <div class="bookmarks-dialog-overlay">
          <div class="bookmarks-dialog">
            <h2>{t.createFolder}</h2>
            <input
              ref={folderInputRef}
              type="text"
              class={`bookmarks-dialog-input ${dialogFocusIndex === 0 ? 'focused' : ''}`}
              value={newFolderName}
              onInput={(e) => setNewFolderName((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' || e.keyCode === 13) {
                  e.preventDefault()
                  e.stopPropagation()
                  folderInputRef.current?.blur()
                  void handleCreateFolder()
                }
              }}
            />
            <div class="bookmarks-dialog-buttons">
              <button
                class={`bookmarks-dialog-button ${dialogFocusIndex === 1 ? 'focused' : ''}`}
                onClick={() => setShowCreateDialog(false)}
                disabled={actionLoading}
              >
                {t.cancel}
              </button>
              <button
                class={`bookmarks-dialog-button bookmarks-dialog-button-primary ${dialogFocusIndex === 2 ? 'focused' : ''}`}
                onClick={handleCreateFolder}
                disabled={actionLoading || !newFolderName.trim()}
              >
                {actionLoading ? '...' : 'OK'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteConfirm && (
        <div class="bookmarks-dialog-overlay">
          <div class="bookmarks-dialog">
            <h2>{t.deleteFolder}</h2>
            <p>{t.confirmDelete}</p>
            <p class="bookmarks-dialog-folder-name">{folders[focusedIndex]?.title}</p>
            <div class="bookmarks-dialog-buttons">
              <button
                class={`bookmarks-dialog-button ${dialogFocusIndex === 0 ? 'focused' : ''}`}
                onClick={() => setShowDeleteConfirm(false)}
                disabled={actionLoading}
              >
                {t.cancel}
              </button>
              <button
                class={`bookmarks-dialog-button bookmarks-dialog-button-danger ${dialogFocusIndex === 1 ? 'focused' : ''}`}
                onClick={handleDeleteFolder}
                disabled={actionLoading}
              >
                {actionLoading ? '...' : t.deleteFolder}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
