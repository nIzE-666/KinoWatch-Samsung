import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { getCollections, getCollectionItems, Collection, MovieItem } from '../api/kinopub'
import { MovieCard } from '../components/MovieCard'
import { GridScreen, scrollElementIntoContainer } from '../components/GridScreen'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers, useScrollToFocused } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import { MovieSortMode, sortMovieItems } from '../utils/sortMovies'
import '../styles/category.css'
import '../styles/collections.css'

const COLLECTIONS_PER_PAGE = 40
const COLLECTIONS_COLUMNS = 2
/** Fallback when row height is not measurable yet (~13 visible rows). */
const DEFAULT_VISIBLE_ROWS = 13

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
  const ensureAllInflightRef = useRef<Promise<Collection[]> | null>(null)
  const viewModeRef = useRef<ViewMode>(viewMode)
  viewModeRef.current = viewMode
  const collectionsRef = useRef(collections)
  collectionsRef.current = collections
  const hasMoreRef = useRef(hasMore)
  hasMoreRef.current = hasMore
  const currentPageRef = useRef(currentPage)
  currentPageRef.current = currentPage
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
          return [...prev, ...response.items.filter(c => !seen.has(c.id))]
        })
      } else {
        setCollections(response.items)
      }
      setHasMore(page < response.pagination.total)
      setCurrentPage(page)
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

  useEffect(() => {
    mountedRef.current = true
    void loadCollectionsPage(1, false)
    return () => {
      mountedRef.current = false
      itemsRequestIdRef.current += 1
    }
  }, [loadCollectionsPage])

  const loadMore = useCallback(() => {
    if (!loadingMore && !loadingMoreRef.current && hasMoreRef.current) {
      void loadCollectionsPage(currentPageRef.current + 1, true)
    }
  }, [loadingMore, loadCollectionsPage])

  /** Fetch every remaining page so shuffle / A–Z operate on the full catalog. */
  const ensureAllLoaded = useCallback(async (): Promise<Collection[]> => {
    if (ensureAllInflightRef.current) return ensureAllInflightRef.current
    const all = collectionsRef.current.slice()
    if (!hasMoreRef.current) return all

    const promise = (async (): Promise<Collection[]> => {
      setLoadingMore(true)
      try {
        let page = currentPageRef.current
        let more = true
        const seen = new Set(all.map(c => c.id))
        while (more) {
          if (!mountedRef.current || viewModeRef.current !== 'collections') {
            return all
          }
          page += 1
          const response = await getCollections(page, COLLECTIONS_PER_PAGE)
          if (!mountedRef.current || viewModeRef.current !== 'collections') {
            return all
          }
          for (const item of response.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id)
              all.push(item)
            }
          }
          more = page < response.pagination.total
        }
        if (mountedRef.current) {
          setCollections(all)
          setCurrentPage(page)
          setHasMore(false)
        }
        return all
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load all collections:', err)
        return all
      } finally {
        ensureAllInflightRef.current = null
        if (mountedRef.current) {
          setLoadingMore(false)
        }
      }
    })()

    ensureAllInflightRef.current = promise
    return promise
  }, [])

  const getPageJumpSize = useCallback(() => {
    const container = containerRef.current
    const item = container?.querySelector('.collections-item') as HTMLElement | null
    if (!container || !item) {
      return COLLECTIONS_COLUMNS * DEFAULT_VISIBLE_ROWS
    }
    const style = window.getComputedStyle(item)
    const marginY = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
    const rowHeight = item.offsetHeight + marginY
    const available = Math.max(rowHeight, container.clientHeight - 16)
    const rows = Math.max(1, Math.floor(available / rowHeight))
    return rows * COLLECTIONS_COLUMNS
  }, [])

  const loadCollectionItems = useCallback(async (collection: Collection, collectionIndex: number) => {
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
  }, [t.errorLoading])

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

  const shuffleCollections = useCallback(async () => {
    const all = await ensureAllLoaded()
    if (!mountedRef.current || viewModeRef.current !== 'collections') return
    setCollections(shuffleInPlace(all))
    setFocusedIndex(0)
  }, [ensureAllLoaded])

  const sortCollectionsAz = useCallback(async () => {
    const all = await ensureAllLoaded()
    if (!mountedRef.current || viewModeRef.current !== 'collections') return
    const locale = language === 'en' ? 'en' : language
    setCollections(
      [...all].sort((a, b) => a.title.localeCompare(b.title, locale, { sensitivity: 'base' }))
    )
    setFocusedIndex(0)
  }, [ensureAllLoaded, language])

  const collectionsHandlers = useMemo(() => {
    if (loadMoreRetryFocused) {
      return {
        onUp: () => setLoadMoreRetryFocused(false),
        onLeft: onNavigateToMenu,
        onBack: onNavigateToMenu,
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
      onBack: onNavigateToMenu
    }
  }, [
    loadMoreRetryFocused,
    loadMoreError,
    loadingMore,
    collections,
    focusedIndex,
    onNavigateToMenu,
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

  useScrollToFocused({
    containerRef,
    focusedIndex,
    itemSelector: '.collections-item',
    direction: 'vertical',
    center: false,
    itemCount: collections.length,
    enabled: isActive && !loading && viewMode === 'collections'
  })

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

  useLayoutEffect(() => {
    if (loadMoreRetryFocused && loadMoreRetryRef.current) {
      scrollElementIntoContainer(containerRef.current, loadMoreRetryRef.current, 24)
    }
  }, [loadMoreRetryFocused, loadMoreError])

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
      </div>
      <div class="collections-scroll" ref={containerRef}>
        <div class="collections-list">
          {collections.map((collection, index) => (
            <div
              key={collection.id}
              class={`collections-item ${!loadMoreRetryFocused && focusedIndex === index ? 'focused' : ''}`}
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
          ))}
        </div>
        {loadingMore && (
          <div class="category-loading-more">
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
