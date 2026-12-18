import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { getCollections, getCollectionItems, Collection, MovieItem } from '../api/kinopub'
import { MovieCard } from '../components/MovieCard'
import { GridScreen, scrollElementIntoContainer } from '../components/GridScreen'
import { VirtualGrid } from '../components/VirtualGrid'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import { MovieSortMode, sortMovieItems } from '../utils/sortMovies'
import '../styles/category.css'
import '../styles/collections.css'

const COLLECTIONS_PER_PAGE = 40
const COLLECTIONS_COLUMNS = 2
/** Cap multi-page A–Z / shuffle scans per invocation so large catalogs stay responsive and bounded. */
const MAX_SCAN_PAGES_PER_BATCH = 5
/** Fallback when row height is not measurable yet (~13 visible rows). */
const DEFAULT_VISIBLE_ROWS = 13

interface ScanBatchResult {
  items: Collection[]
  complete: boolean
  cancelled: boolean
  failed: boolean
}

type PendingScanOp = 'az' | 'shuffle'

interface CollectionsScreenProps {
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
}

type ViewMode = 'collections' | 'items'

function shuffleInPlace<T>(items: T[]): T[] {
  const next = items.slice()
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = next[i]
    next[i] = next[j]
    next[j] = tmp
  }
  return next
}

/** LG Magic Remote: red=1, green=2, yellow=3, blue=4 dots (same language as player). */
function RemoteKeyDots({ count }: { count: 1 | 2 | 3 | 4 }) {
  return (
    <span class={`collections-hint-key-dots dots-${count}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} class="collections-hint-key-dot" />
      ))}
    </span>
  )
}

export function CollectionsScreen({ onSelectItem, onNavigateToMenu, isActive }: CollectionsScreenProps) {
  const { t, language } = useI18n()
  const [collections, setCollections] = useState<Collection[]>([])
  const [items, setItems] = useState<MovieItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [collectionsError, setCollectionsError] = useState<string | null>(null)
  const [itemsError, setItemsError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [loadMoreRetryFocused, setLoadMoreRetryFocused] = useState(false)
  const [scanProgress, setScanProgress] = useState<{ fetched: number; total: number } | null>(null)
  const [pendingScanOp, setPendingScanOp] = useState<PendingScanOp | null>(null)
  const [totalKnownPages, setTotalKnownPages] = useState(1)
  const [currentPage, setCurrentPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [viewMode, setViewMode] = useState<ViewMode>('collections')
  const [selectedCollection, setSelectedCollection] = useState<Collection | null>(null)
  const [itemSortMode, setItemSortMode] = useState<MovieSortMode>('default')
  const [focusedIndex, setFocusedIndex] = useState(0)
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const [savedCollectionIndex, setSavedCollectionIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const loadMoreRetryRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  const loadingMoreRef = useRef(false)
  const itemsRequestIdRef = useRef(0)
  const scanSeqRef = useRef(0)
  const scanActiveRef = useRef(false)
  const ensureAllInflightRef = useRef<Promise<ScanBatchResult> | null>(null)
  const viewModeRef = useRef<ViewMode>(viewMode)
  viewModeRef.current = viewMode
  const collectionsRef = useRef(collections)
  collectionsRef.current = collections
  const hasMoreRef = useRef(hasMore)
  hasMoreRef.current = hasMore
  const currentPageRef = useRef(currentPage)
  currentPageRef.current = currentPage
  const pendingScanOpRef = useRef<PendingScanOp | null>(pendingScanOp)
  pendingScanOpRef.current = pendingScanOp
  const runScanOperationRef = useRef<(op: PendingScanOp) => Promise<void>>(async () => {})
  const { itemsPerRow, cardWidth } = useGridLayout('.category-grid', 240, [items.length, viewMode])

  const loadCollectionsPage = useCallback(async (page: number, append: boolean) => {
    if (append) {
      loadingMoreRef.current = true
      setLoadingMore(true)
      setLoadMoreError(null)
      setLoadMoreRetryFocused(false)
    } else {
      setLoading(true)
      setCollectionsError(null)
      setLoadMoreError(null)
      setLoadMoreRetryFocused(false)
    }

    try {
      const response = await getCollections(page, COLLECTIONS_PER_PAGE)
      if (!mountedRef.current) return
      if (append) {
        setCollections(prev => {
          const seen = new Set(prev.map(c => c.id))
          const next = [...prev, ...response.items.filter(c => !seen.has(c.id))]
          collectionsRef.current = next
          return next
        })
      } else {
        collectionsRef.current = response.items
        setCollections(response.items)
      }
      const more = page < response.pagination.total
      hasMoreRef.current = more
      currentPageRef.current = page
      setHasMore(more)
      setCurrentPage(page)
      setTotalKnownPages(Math.max(page, response.pagination.total || page))
      setCollectionsError(null)
      setLoadMoreError(null)
    } catch (err) {
      if (!mountedRef.current) return
      if (import.meta.env.DEV) console.error('Failed to load collections:', err)
      if (append) {
        setLoadMoreError(t.errorLoading)
      } else {
        setCollections([])
        setHasMore(false)
        setCollectionsError(t.errorLoading)
      }
    } finally {
      if (mountedRef.current) {
        loadingMoreRef.current = false
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [t.errorLoading])

  const cancelScan = useCallback(() => {
    scanSeqRef.current += 1
    scanActiveRef.current = false
    ensureAllInflightRef.current = null
    pendingScanOpRef.current = null
    setScanProgress(null)
    setPendingScanOp(null)
    if (!loadingMoreRef.current) {
      setLoadingMore(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void loadCollectionsPage(1, false)
    return () => {
      mountedRef.current = false
      itemsRequestIdRef.current += 1
      scanSeqRef.current += 1
      scanActiveRef.current = false
      ensureAllInflightRef.current = null
    }
  }, [loadCollectionsPage])

  const loadMore = useCallback(() => {
    if (loadingMore || loadingMoreRef.current || scanActiveRef.current || !hasMoreRef.current) return
    // While an A–Z or shuffle scan is paused mid-catalog, route normal Down,
    // yellow page-jump, and retry continuations through the same scan operation
    // so loading the final page completes and applies the pending order (#64).
    const pendingOp = pendingScanOpRef.current
    if (pendingOp) {
      void runScanOperationRef.current(pendingOp)
      return
    }
    void loadCollectionsPage(currentPageRef.current + 1, true)
  }, [loadingMore, loadCollectionsPage])

  /**
   * Fetch remaining collection pages in bounded batches (up to MAX_SCAN_PAGES_PER_BATCH)
   * with live progress and cancellation. Advances `currentPage` strictly on successful
   * responses and never marks an errored or capped scan as complete.
   */
  const ensureAllLoaded = useCallback(async (): Promise<ScanBatchResult> => {
    if (ensureAllInflightRef.current) return ensureAllInflightRef.current
    const all = collectionsRef.current.slice()
    if (!hasMoreRef.current) {
      return { items: all, complete: true, cancelled: false, failed: false }
    }

    const seq = ++scanSeqRef.current
    scanActiveRef.current = true

    const promise = (async (): Promise<ScanBatchResult> => {
      setLoadingMore(true)
      setLoadMoreError(null)
      setLoadMoreRetryFocused(false)
      let lastSuccessfulPage = currentPageRef.current
      let totalPages = Math.max(totalKnownPages, lastSuccessfulPage + 1)
      let more = hasMoreRef.current
      let pagesFetchedInBatch = 0
      const seen = new Set(all.map(c => c.id))

      try {
        while (more && pagesFetchedInBatch < MAX_SCAN_PAGES_PER_BATCH) {
          if (!mountedRef.current || viewModeRef.current !== 'collections' || scanSeqRef.current !== seq) {
            return { items: all, complete: false, cancelled: true, failed: false }
          }
          const nextPage = lastSuccessfulPage + 1
          setScanProgress({ fetched: lastSuccessfulPage, total: Math.max(totalPages, nextPage) })
          const response = await getCollections(nextPage, COLLECTIONS_PER_PAGE)
          if (!mountedRef.current || viewModeRef.current !== 'collections' || scanSeqRef.current !== seq) {
            return { items: all, complete: false, cancelled: true, failed: false }
          }
          lastSuccessfulPage = nextPage
          pagesFetchedInBatch += 1
          totalPages = Math.max(nextPage, response.pagination.total)
          for (const item of response.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id)
              all.push(item)
            }
          }
          more = nextPage < response.pagination.total
          // Persist every confirmed page immediately in original order so Back
          // cancellation or a later page failure never discards confirmed pages (#64).
          const snapshot = all.slice()
          collectionsRef.current = snapshot
          currentPageRef.current = lastSuccessfulPage
          hasMoreRef.current = more
          setCollections(snapshot)
          setCurrentPage(lastSuccessfulPage)
          setHasMore(more)
          setTotalKnownPages(totalPages)
          setScanProgress({ fetched: lastSuccessfulPage, total: totalPages })
        }

        if (!mountedRef.current || viewModeRef.current !== 'collections' || scanSeqRef.current !== seq) {
          return { items: all, complete: false, cancelled: true, failed: false }
        }
        setLoadMoreError(null)
        return { items: all, complete: !more, cancelled: false, failed: false }
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load collections batch:', err)
        if (!mountedRef.current || scanSeqRef.current !== seq) {
          return { items: all, complete: false, cancelled: true, failed: false }
        }
        setLoadMoreError(t.errorLoading)
        return { items: all, complete: false, cancelled: false, failed: true }
      } finally {
        if (scanSeqRef.current === seq) {
          ensureAllInflightRef.current = null
          scanActiveRef.current = false
          if (mountedRef.current) {
            setScanProgress(null)
            setLoadingMore(false)
          }
        }
      }
    })()

    ensureAllInflightRef.current = promise
    return promise
  }, [t.errorLoading, totalKnownPages])

  const getPageJumpSize = useCallback(() => {
    const container = containerRef.current
    const item = container?.querySelector('.collections-item') as HTMLElement | null
    if (!container || !item) {
      return COLLECTIONS_COLUMNS * DEFAULT_VISIBLE_ROWS
    }
    const wrapper = item.parentElement?.hasAttribute('data-category-index') ? item.parentElement : item
    const style = window.getComputedStyle(wrapper)
    const marginY = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
    const rowHeight = wrapper.offsetHeight + marginY
    if (rowHeight <= 0) {
      return COLLECTIONS_COLUMNS * DEFAULT_VISIBLE_ROWS
    }
    const available = Math.max(rowHeight, container.clientHeight - 16)
    const rows = Math.max(1, Math.floor(available / rowHeight))
    return rows * COLLECTIONS_COLUMNS
  }, [])

  const loadCollectionItems = useCallback(async (collection: Collection, collectionIndex: number) => {
    cancelScan()
    const requestId = ++itemsRequestIdRef.current
    // Flip to items view immediately so large collections show a spinner instead of a dead list.
    setSavedCollectionIndex(collectionIndex)
    setSelectedCollection(collection)
    setItems([])
    setItemsError(null)
    setItemSortMode('default')
    setViewMode('items')
    setFocusedIndex(0)
    setLoading(true)
    try {
      const data = await getCollectionItems(collection.id)
      if (itemsRequestIdRef.current !== requestId) return
      setItems(data)
      setItemsError(null)
    } catch (err) {
      if (itemsRequestIdRef.current !== requestId) return
      if (import.meta.env.DEV) console.error('Failed to load collection items:', err)
      setItems([])
      setItemsError(t.errorLoading)
    } finally {
      if (itemsRequestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [t.errorLoading, cancelScan])

  const goBackToCollections = useCallback(() => {
    itemsRequestIdRef.current += 1
    setLoading(false)
    setItemsError(null)
    setViewMode('collections')
    setSelectedCollection(null)
    setItems([])
    setItemSortMode('default')
    setFocusedIndex(savedCollectionIndex)
  }, [savedCollectionIndex])

  const displayedItems = useMemo(
    () => sortMovieItems(items, itemSortMode),
    [items, itemSortMode]
  )
  const displayedItemsRef = useRef(displayedItems)
  displayedItemsRef.current = displayedItems

  const setItemsSort = useCallback((mode: MovieSortMode) => {
    setItemSortMode(prev => (prev === mode ? 'default' : mode))
    setFocusedIndex(0)
  }, [])

  const jumpByPage = useCallback(() => {
    const delta = getPageJumpSize()
    setFocusedIndex(prev => {
      const next = Math.max(0, Math.min(collectionsRef.current.length - 1, prev + delta))
      if (next >= collectionsRef.current.length - delta && hasMoreRef.current) {
        loadMore()
      }
      return next
    })
  }, [getPageJumpSize, loadMore])

  const jumpToTop = useCallback(() => {
    setFocusedIndex(0)
  }, [])

  const runScanOperation = useCallback(async (op: PendingScanOp) => {
    pendingScanOpRef.current = op
    setPendingScanOp(op)
    const result = await ensureAllLoaded()
    if (result.cancelled || result.failed || !mountedRef.current || viewModeRef.current !== 'collections') return
    // Keep original catalog order until every page has been fetched; apply A–Z or
    // shuffle exactly once when `result.complete === true` (#64).
    if (!result.complete) return
    pendingScanOpRef.current = null
    setPendingScanOp(null)
    const ordered = op === 'shuffle'
      ? shuffleInPlace(result.items)
      : [...result.items].sort((a, b) => a.title.localeCompare(b.title, language === 'en' ? 'en' : language, { sensitivity: 'base' }))
    collectionsRef.current = ordered
    setCollections(ordered)
    setFocusedIndex(0)
  }, [ensureAllLoaded, language])
  runScanOperationRef.current = runScanOperation

  const shuffleCollections = useCallback(() => runScanOperation('shuffle'), [runScanOperation])

  const sortCollectionsAz = useCallback(() => runScanOperation('az'), [runScanOperation])

  const collectionsHandlers = useMemo(() => {
    if (loadMoreRetryFocused) {
      return {
        onUp: () => setLoadMoreRetryFocused(false),
        onLeft: onNavigateToMenu,
        onBack: () => {
          if (scanActiveRef.current || pendingScanOp !== null) {
            cancelScan()
            setLoadMoreRetryFocused(false)
            return
          }
          onNavigateToMenu()
        },
        onEnter: loadMore
      }
    }
    const currentRow = Math.floor(focusedIndex / COLLECTIONS_COLUMNS)
    const totalRows = Math.ceil(collections.length / COLLECTIONS_COLUMNS)
    const gridHandlers = createGridNavigationHandlers({
      itemCount: collections.length,
      itemsPerRow: COLLECTIONS_COLUMNS,
      focusedIndex,
      setFocusedIndex,
      onSelect: (index) => {
        const collection = collections[index]
        if (collection) void loadCollectionItems(collection, index)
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
        const nextRowStart = focusedIndex + COLLECTIONS_COLUMNS
        if (!loadMoreError && nextRowStart >= collections.length - getPageJumpSize() && hasMore) {
          loadMore()
        }
      },
      onRed: () => { void sortCollectionsAz() },
      onGreen: () => { void shuffleCollections() },
      onYellow: jumpByPage,
      onBlue: jumpToTop,
      onBack: () => {
        if (scanActiveRef.current || pendingScanOp !== null) {
          cancelScan()
          return
        }
        onNavigateToMenu()
      }
    }
  }, [
    loadMoreRetryFocused,
    loadMoreError,
    loadingMore,
    collections,
    focusedIndex,
    onNavigateToMenu,
    cancelScan,
    pendingScanOp,
    loadCollectionItems,
    hasMore,
    loadMore,
    getPageJumpSize,
    sortCollectionsAz,
    shuffleCollections,
    jumpByPage,
    jumpToTop
  ])

  const itemsHandlers = useMemo(() => ({
    ...createGridNavigationHandlers({
      itemCount: displayedItems.length,
      itemsPerRow,
      focusedIndex,
      setFocusedIndex: (index) => {
        setScrollWithFocus(true)
        setFocusedIndex(index)
      },
      onSelect: (index) => {
        const item = displayedItems[index]
        if (item) {
          onSelectItem(item.id, item)
        }
      },
      onLeftEdge: onNavigateToMenu
    }),
    onBack: goBackToCollections,
    onYellow: () => setItemsSort('year'),
    onBlue: () => setItemsSort('rating')
  }), [displayedItems, focusedIndex, onNavigateToMenu, onSelectItem, itemsPerRow, goBackToCollections, setItemsSort])

  const loadingHandlers = useMemo(() => ({
    onBack: viewMode === 'items' ? goBackToCollections : onNavigateToMenu,
    onLeft: onNavigateToMenu
  }), [viewMode, goBackToCollections, onNavigateToMenu])

  const showCollectionsError = viewMode === 'collections' && Boolean(collectionsError) && collections.length === 0 && !loading
  const showItemsError = viewMode === 'items' && Boolean(itemsError) && items.length === 0 && !loading

  useKeyboardNavigation(
    loading ? loadingHandlers : (viewMode === 'collections' ? collectionsHandlers : itemsHandlers),
    isActive && !showCollectionsError && !showItemsError
  )

  const renderCollectionItem = useCallback((collection: Collection, index: number, focused: boolean) => (
    <div
      class={`collections-item ${focused ? 'focused' : ''}`}
      role="button"
      aria-label={collection.title}
      aria-current={focused ? 'true' : undefined}
      tabIndex={focused ? 0 : -1}
      onClick={() => { void loadCollectionItems(collection, index) }}
      onMouseEnter={() => {
        setLoadMoreRetryFocused(false)
        setFocusedIndex(index)
      }}
    >
      <div class="collections-item-title">{collection.title}</div>
      {collection.count > 0 && (
        <div class="collections-item-count">{collection.count}</div>
      )}
    </div>
  ), [loadCollectionItems])

  const getCollectionKey = useCallback((collection: Collection) => collection.id, [])

  const handleHoverItem = useCallback((index: number) => {
    setScrollWithFocus(false)
    setFocusedIndex(index)
  }, [])

  const handleSelectItemIndex = useCallback((index: number) => {
    const item = displayedItemsRef.current[index]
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

  useLayoutEffect(() => {
    if (viewMode === 'collections' && loadMoreRetryFocused && loadMoreRetryRef.current) {
      scrollElementIntoContainer(containerRef.current, loadMoreRetryRef.current, 24)
    }
  }, [viewMode, loadMoreRetryFocused, loadMoreError])

  if (loading && collections.length === 0 && viewMode === 'collections') {
    return (
      <div class="category-screen">
        <h1 class="category-title">{t.menuCollections}</h1>
        <LoadingState />
      </div>
    )
  }

  if (viewMode === 'items' && selectedCollection) {
    if (loading) {
      return (
        <div class="category-screen">
          <h1 class="category-title">{selectedCollection.title}</h1>
          <LoadingState />
        </div>
      )
    }

    const itemsSortTrailing = (
      <div class="collections-toolbar collections-toolbar--inline">
        <span class="collections-sort-label">{t.sort}</span>
        <button
          type="button"
          class={`collections-hint collections-hint-page ${itemSortMode === 'year' ? 'selected' : ''}`}
          onClick={() => setItemsSort('year')}
        >
          <RemoteKeyDots count={3} />
          <span class="collections-hint-label">{t.sortYear}</span>
        </button>
        <button
          type="button"
          class={`collections-hint collections-hint-top ${itemSortMode === 'rating' ? 'selected' : ''}`}
          onClick={() => setItemsSort('rating')}
        >
          <RemoteKeyDots count={4} />
          <span class="collections-hint-label">{t.sortRating}</span>
        </button>
      </div>
    )

    return (
      <GridScreen
        title={selectedCollection.title}
        loading={false}
        items={displayedItems}
        focusedIndex={focusedIndex}
        itemsPerRow={itemsPerRow}
        renderItem={renderItem}
        getItemKey={(item) => item.id}
        emptyMessage={t.errorNoItems}
        error={itemsError}
        onRetry={() => { void loadCollectionItems(selectedCollection, savedCollectionIndex) }}
        onErrorBack={goBackToCollections}
        onNavigateToMenu={onNavigateToMenu}
        errorActive={isActive && showItemsError}
        containerRef={containerRef}
        cardWidth={cardWidth}
        trailing={itemsSortTrailing}
        scrollToFocused={scrollWithFocus}
      />
    )
  }

  if (showCollectionsError) {
    return (
      <div class="category-screen">
        <h1 class="category-title">{t.menuCollections}</h1>
        <ErrorState
          message={collectionsError || t.errorLoading}
          onRetry={() => { void loadCollectionsPage(1, false) }}
          onBack={onNavigateToMenu}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  return (
    <div class="collections-screen">
      <div class="collections-chrome">
        <h1 class="category-title">{t.menuCollections}</h1>
        {collections.length > 0 && (
          <div class="collections-toolbar">
            <button
              type="button"
              class="collections-hint collections-hint-sort"
              onClick={() => { void sortCollectionsAz() }}
            >
              <RemoteKeyDots count={1} />
              <span class="collections-hint-label">{t.collectionsSortAz}</span>
            </button>
            <button
              type="button"
              class="collections-hint collections-hint-shuffle"
              onClick={() => { void shuffleCollections() }}
            >
              <RemoteKeyDots count={2} />
              <span class="collections-hint-label">{t.collectionsShuffle}</span>
            </button>
            <button
              type="button"
              class="collections-hint collections-hint-page"
              onClick={jumpByPage}
            >
              <RemoteKeyDots count={3} />
              <span class="collections-hint-label">{t.collectionsPageDown}</span>
            </button>
            <button
              type="button"
              class="collections-hint collections-hint-top"
              onClick={jumpToTop}
            >
              <RemoteKeyDots count={4} />
              <span class="collections-hint-label">{t.collectionsJumpTop}</span>
            </button>
          </div>
        )}
        {(scanProgress || (pendingScanOp && hasMore)) && (
          <div class="collections-scan-bar" role="status">
            <span class="collections-scan-status">
              {pendingScanOp === 'shuffle' ? t.collectionsShuffle : t.collectionsSortAz}
              {' · '}
              {scanProgress
                ? `${t.loadingMore} (${scanProgress.fetched}/${scanProgress.total})`
                : `${currentPage}/${totalKnownPages}`}
            </span>
            <div class="collections-scan-actions">
              {!scanProgress && pendingScanOp && hasMore && (
                <button
                  type="button"
                  class="collections-scan-btn collections-scan-btn-continue"
                  onClick={() => { void runScanOperation(pendingScanOp) }}
                >
                  {t.loadMore}
                </button>
              )}
              <button
                type="button"
                class="collections-scan-btn collections-scan-btn-cancel"
                onClick={cancelScan}
              >
                {t.cancel}
              </button>
            </div>
          </div>
        )}
      </div>
      <div class="collections-scroll" ref={containerRef}>
        {collections.length > 0 && (
          <VirtualGrid
            items={collections}
            focusedIndex={loadMoreRetryFocused ? -1 : focusedIndex}
            itemsPerRow={COLLECTIONS_COLUMNS}
            itemHeight={104}
            renderBuffer={12}
            renderItem={renderCollectionItem}
            getItemKey={getCollectionKey}
            containerClass="collections-list"
            scrollContainerRef={containerRef}
            scrollToFocused={isActive && !loading && !loadMoreRetryFocused}
          />
        )}
        {loadingMore && !scanProgress && (
          <div class="category-loading-more" role="status">
            <LoadingState />
          </div>
        )}
        {loadMoreError && !loadingMore && (
          <div class="category-load-more-error" role="alert">
            <span class="error-message">{loadMoreError}</span>
            <button
              ref={loadMoreRetryRef}
              type="button"
              class={`error-retry-button ${loadMoreRetryFocused ? 'focused' : ''}`}
              onMouseEnter={() => setLoadMoreRetryFocused(true)}
              onClick={loadMore}
            >
              {t.retry}
            </button>
          </div>
        )}
        {collections.length === 0 && (
          <div class="category-empty">{t.errorNoItems}</div>
        )}
      </div>
    </div>
  )
}
