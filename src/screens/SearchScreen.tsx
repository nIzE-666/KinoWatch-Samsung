import { useState, useEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { searchItems, getContentTypes, MovieItem, ContentType } from '../api/kinopub'
import { getContentTypesCache, saveContentTypesCache } from '../storage'
import { MovieCard } from '../components/MovieCard'
import { VirtualGrid } from '../components/VirtualGrid'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { LoadingState, LoadingSpinner } from '../components/LoadingSpinner'
import { useI18n } from '../i18n'
import { MovieSortMode, sortMovieItems } from '../utils/sortMovies'
import '../styles/search.css'
import '../styles/category.css'
import '../styles/collections.css'

/** LG Magic Remote: yellow=3, blue=4 dots (same language as collections/player). */
function RemoteKeyDots({ count }: { count: 3 | 4 }) {
  return (
    <span class={`collections-hint-key-dots dots-${count}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} class="collections-hint-key-dot" />
      ))}
    </span>
  )
}

export type SearchField = 'title' | 'director' | 'actor' | undefined

export interface SearchScreenState {
  query: string
  field: SearchField
  type: string | null
  sortMode?: MovieSortMode
  reachedPage?: number
}

export const DEFAULT_SEARCH_STATE: SearchScreenState = {
  query: '',
  field: undefined,
  type: null
}

interface SearchScreenProps {
  onBack: () => void
  exitDirectlyOnBack?: boolean
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
  initialQuery?: string
  initialField?: 'title' | 'director' | 'actor'
  initialState?: SearchScreenState | null
  initialFocusIndex?: number
  initialFocusItemId?: number | null
  onStateChange?: (state: SearchScreenState) => void
  onFocusChange?: (index: number, itemId?: number | null) => void
}

type FocusArea = 'query' | 'filter' | 'field' | 'results' | 'retry' | 'loadMoreRetry'
type FilterTarget = 'type' | 'field'

const SEARCH_FIELDS: { id: SearchField; labelKey: 'searchFieldAny' | 'searchFieldTitle' | 'searchFieldActor' | 'searchFieldDirector' }[] = [
  { id: undefined, labelKey: 'searchFieldAny' },
  { id: 'title', labelKey: 'searchFieldTitle' },
  { id: 'actor', labelKey: 'searchFieldActor' },
  { id: 'director', labelKey: 'searchFieldDirector' },
]

const MAX_EMPTY_FILTERED_SCAN_PAGES = 4
const MAX_ITEM_ID_RESTORE_PAGES = 10
const RESTORE_AUTO_PAGE_CAP = 20

function buildSearchQueryKey(query: string, type: string | null, field: SearchField): string {
  return `${query.trim()}\u0000${type || ''}\u0000${field || ''}`
}

function resolveInitialState(
  initialState?: SearchScreenState | null,
  initialQuery?: string,
  initialField?: 'title' | 'director' | 'actor'
): SearchScreenState {
  if (initialState) {
    return {
      ...DEFAULT_SEARCH_STATE,
      ...initialState,
      query: initialState.query || initialQuery || '',
      field: initialState.field ?? initialField
    }
  }
  return {
    ...DEFAULT_SEARCH_STATE,
    query: initialQuery || '',
    field: initialField
  }
}

export function SearchScreen({
  onBack,
  exitDirectlyOnBack = false,
  onSelectItem,
  onNavigateToMenu,
  isActive,
  initialQuery = '',
  initialField,
  initialState = null,
  initialFocusIndex = 0,
  initialFocusItemId = null,
  onStateChange,
  onFocusChange
}: SearchScreenProps) {
  const { t } = useI18n()
  const resolved = resolveInitialState(initialState, initialQuery, initialField)
  const initialSortMode: MovieSortMode = resolved.sortMode || 'default'
  const [query, setQuery] = useState(resolved.query)
  const [searchField, setSearchField] = useState<SearchField>(resolved.field)
  const [results, setResults] = useState<MovieItem[]>([])
  const [resultsQueryKey, setResultsQueryKey] = useState<string | null>(null)
  const [sortMode, setSortMode] = useState<MovieSortMode>(initialSortMode)
  const [loading, setLoading] = useState(false)
  const [searchFailed, setSearchFailed] = useState(false)
  const [currentPage, setCurrentPage] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState(false)
  const [autoLoadPaused, setAutoLoadPaused] = useState(false)
  const [focusArea, setFocusArea] = useState<FocusArea>(resolved.query.trim().length >= 2 ? 'results' : 'query')
  const initialReachedPage = resolved.reachedPage && resolved.reachedPage > 1
    ? Math.floor(resolved.reachedPage)
    : 0
  const hasPendingRestoreOnMount = (
    initialFocusIndex > 0 ||
    initialFocusItemId != null ||
    initialReachedPage > 1
  ) && resolved.query.trim().length >= 2
  const [resultIndex, setResultIndex] = useState(hasPendingRestoreOnMount ? 0 : initialFocusIndex)
  const [restorePending, setRestorePending] = useState(hasPendingRestoreOnMount)
  const [hasSearched, setHasSearched] = useState(false)
  /** Pointer hover must not auto-scroll — near the edge it cascades endlessly. */
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const searchTimeoutRef = useRef<number | null>(null)
  const requestIdRef = useRef(0)
  const loadingRef = useRef(false)
  const loadingMoreRef = useRef(false)
  const currentPageRef = useRef(0)
  const totalPagesRef = useRef(1)
  const hasMoreRef = useRef(false)
  const resultsRef = useRef<MovieItem[]>([])
  resultsRef.current = results
  const sortModeRef = useRef<MovieSortMode>(sortMode)
  sortModeRef.current = sortMode
  const focusedItemIdRef = useRef<number | null>(null)
  const initialQueryKey = buildSearchQueryKey(resolved.query, resolved.type, resolved.field)
  const pendingRestoreRef = useRef<{
    index: number
    itemId: number | null
    queryKey: string
    sortMode: MovieSortMode
    targetPage: number
    autoLimitPage: number
  } | null>(
    hasPendingRestoreOnMount
      ? {
          index: Math.max(0, initialFocusIndex),
          itemId: initialFocusItemId ?? null,
          queryKey: initialQueryKey,
          sortMode: initialSortMode,
          targetPage: initialReachedPage,
          autoLimitPage: initialReachedPage > 1
            ? Math.min(initialReachedPage, RESTORE_AUTO_PAGE_CAP)
            : MAX_ITEM_ID_RESTORE_PAGES
        }
      : null
  )
  const cancelPendingRestore = useCallback(() => {
    pendingRestoreRef.current = null
    setRestorePending(false)
  }, [])
  const skipDebounceRef = useRef(resolved.query.trim().length >= 2)
  const resultsContainerRef = useRef<HTMLDivElement>(null)
  const loadMoreRetryRef = useRef<HTMLButtonElement>(null)
  const queryInputRef = useRef<HTMLInputElement>(null)
  const filterDropdownRef = useRef<HTMLDivElement>(null)
  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange
  const onFocusChangeRef = useRef(onFocusChange)
  onFocusChangeRef.current = onFocusChange
  const [contentTypes, setContentTypes] = useState<ContentType[]>([])
  const [selectedType, setSelectedType] = useState<string | null>(resolved.type)
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false)
  const [filterDropdownIndex, setFilterDropdownIndex] = useState(0)
  const [activeFilter, setActiveFilter] = useState<FilterTarget>('type')
  const currentQueryKey = buildSearchQueryKey(query, selectedType, searchField)
  const currentQueryKeyRef = useRef(currentQueryKey)
  currentQueryKeyRef.current = currentQueryKey
  const resultsQueryKeyRef = useRef(resultsQueryKey)
  resultsQueryKeyRef.current = resultsQueryKey
  const resultsMatchCurrentQuery = resultsQueryKey !== null && resultsQueryKey === currentQueryKey
  const hasMore = currentPage > 0 && currentPage < totalPages
  hasMoreRef.current = hasMore
  const displayedResults = useMemo(
    () => sortMovieItems(results, sortMode),
    [results, sortMode]
  )
  const displayedResultsRef = useRef(displayedResults)
  displayedResultsRef.current = displayedResults
  const focusAreaRef = useRef(focusArea)
  focusAreaRef.current = focusArea

  useEffect(() => {
    if (focusArea === 'results' && !pendingRestoreRef.current) {
      const focusedItem = displayedResults[resultIndex]
      if (focusedItem) {
        focusedItemIdRef.current = focusedItem.id
      }
    }
  }, [focusArea, resultIndex, displayedResults])

  const handleHoverResult = useCallback((index: number) => {
    setScrollWithFocus(false)
    // Keep IME open while typing — cards often appear under the pointer.
    if (focusAreaRef.current === 'query' || document.activeElement === queryInputRef.current) {
      return
    }
    cancelPendingRestore()
    setFocusArea('results')
    setResultIndex(index)
  }, [cancelPendingRestore])

  const handleSelectResult = useCallback((index: number) => {
    if (resultsQueryKeyRef.current !== currentQueryKeyRef.current) return
    cancelPendingRestore()
    const item = displayedResultsRef.current[index]
    if (item) onSelectItem(item.id, item)
  }, [onSelectItem, cancelPendingRestore])
  const { itemsPerRow: resultsPerRow, cardWidth } = useGridLayout(
    '.search-results-grid',
    240,
    [displayedResults.length, loading, hasSearched],
    resultsContainerRef
  )

  const setResultsSort = useCallback((mode: MovieSortMode) => {
    cancelPendingRestore()
    setSortMode(prev => (prev === mode ? 'default' : mode))
    setResultIndex(0)
  }, [cancelPendingRestore])

  const effectiveReachedPage = Math.max(currentPage, pendingRestoreRef.current?.targetPage ?? 0)
  useEffect(() => {
    const nextState: SearchScreenState = {
      query,
      field: searchField,
      type: selectedType
    }
    if (sortMode !== 'default') {
      nextState.sortMode = sortMode
    }
    if (effectiveReachedPage > 1) {
      nextState.reachedPage = effectiveReachedPage
    }
    onStateChangeRef.current?.(nextState)
  }, [query, searchField, selectedType, sortMode, effectiveReachedPage])

  useEffect(() => {
    if (pendingRestoreRef.current) return
    const item = displayedResults[resultIndex]
    onFocusChangeRef.current?.(resultIndex, item ? item.id : null)
  }, [resultIndex, displayedResults])

  useEffect(() => {
    const cached = getContentTypesCache()
    if (cached) {
      setContentTypes(cached)
      return
    }

    getContentTypes()
      .then(types => {
        setContentTypes(types)
        saveContentTypesCache(types)
      })
      .catch(err => {
        if (import.meta.env.DEV) console.error('getContentTypes failed:', err)
      })
  }, [])

  // Blur input when screen loses active focus. Focus input on initial empty-query
  // mount only; navigating back to the query row via D-pad enters navigation mode
  // (press OK/Enter or click to re-enter text editing).
  const autoFocusedInitialRef = useRef(false)
  useEffect(() => {
    if (!isActive) {
      queryInputRef.current?.blur()
      return
    }
    if (!autoFocusedInitialRef.current) {
      autoFocusedInitialRef.current = true
      if (focusAreaRef.current === 'query' && !resolved.query.trim()) {
        queryInputRef.current?.focus()
      }
    }
  }, [isActive, resolved.query])

  const leaveQueryForNavigation = useCallback((next: FocusArea) => {
    queryInputRef.current?.blur()
    setFocusArea(next)
  }, [])

  const resetPaginationState = useCallback(() => {
    currentPageRef.current = 0
    totalPagesRef.current = 1
    hasMoreRef.current = false
    loadingMoreRef.current = false
    setCurrentPage(0)
    setTotalPages(1)
    setLoadingMore(false)
    setLoadMoreError(false)
    setAutoLoadPaused(false)
  }, [])

  const performSearch = useCallback(async (searchQuery: string, type: string | null, field: SearchField) => {
    const requestId = ++requestIdRef.current
    const queryKey = buildSearchQueryKey(searchQuery, type, field)
    resetPaginationState()
    if (!searchQuery.trim()) {
      cancelPendingRestore()
      loadingRef.current = false
      setResults([])
      setResultsQueryKey(null)
      setHasSearched(false)
      setSearchFailed(false)
      setLoading(false)
      return
    }

    loadingRef.current = true
    setLoading(true)
    setHasSearched(true)
    setSearchFailed(false)
    let lastConfirmedPage = 0
    let lastConfirmedTotal = 1
    try {
      let nextPage = 1
      let scanned = 0
      let foundItems: MovieItem[] = []
      let pageNum = 1
      let pagesTotal = 1
      let more = false

      // Sequentially scan empty filtered pages (e.g. hideAnime filtering all 48 items on page 1)
      // up to a bounded batch cap so later pages remain reachable (#81).
      while (scanned < MAX_EMPTY_FILTERED_SCAN_PAGES) {
        const response = await searchItems({
          q: searchQuery,
          page: nextPage,
          perpage: 48,
          type: type || undefined,
          field
        })
        if (requestIdRef.current !== requestId || currentQueryKeyRef.current !== queryKey) return
        scanned += 1
        pageNum = Math.max(nextPage, response.pagination?.current || nextPage)
        pagesTotal = Math.max(pageNum, response.pagination?.total || pageNum)
        lastConfirmedPage = pageNum
        lastConfirmedTotal = pagesTotal
        more = pageNum < pagesTotal
        if (response.items.length > 0) {
          foundItems = response.items
          break
        }
        if (!more) break
        nextPage = pageNum + 1
      }

      currentPageRef.current = pageNum
      totalPagesRef.current = pagesTotal
      hasMoreRef.current = more
      setCurrentPage(pageNum)
      setTotalPages(pagesTotal)
      setLoadMoreError(false)
      setAutoLoadPaused(foundItems.length === 0 && more)
      setResults(foundItems)
      setResultsQueryKey(queryKey)
      setSearchFailed(false)

      const pendingRestore = pendingRestoreRef.current
      const matchesRestore = Boolean(
        pendingRestore &&
        pendingRestore.queryKey === queryKey &&
        pendingRestore.sortMode === sortModeRef.current
      )
      if (matchesRestore && pendingRestore) {
        const sortedFound = sortMovieItems(foundItems, sortModeRef.current)
        const needSortedPages = pendingRestore.sortMode !== 'default'
          && pendingRestore.targetPage > 1
          && pageNum < pendingRestore.targetPage
          && more
        if (pendingRestore.itemId != null) {
          const itemIdx = sortedFound.findIndex(item => item.id === pendingRestore.itemId)
          if (itemIdx >= 0 && !needSortedPages) {
            cancelPendingRestore()
            setResultIndex(itemIdx)
            focusedItemIdRef.current = sortedFound[itemIdx]?.id ?? null
            setFocusArea('results')
          } else if (more && pageNum < pendingRestore.autoLimitPage) {
            // Keep pendingRestore target intact until target itemId / targetPage is fetched (#81).
            if (foundItems.length > 0) {
              setFocusArea('results')
            }
          } else if (more && pendingRestore.targetPage > pageNum) {
            // Auto-fetch batch limit reached while saved targetPage is still ahead: pause & focus Load more (#81).
            setAutoLoadPaused(true)
            setFocusArea('loadMoreRetry')
          } else {
            cancelPendingRestore()
            const fallbackIdx = itemIdx >= 0
              ? itemIdx
              : (sortedFound.length === 0 ? 0 : Math.min(pendingRestore.index, sortedFound.length - 1))
            setResultIndex(fallbackIdx)
            focusedItemIdRef.current = sortedFound[fallbackIdx]?.id ?? null
            setFocusArea(sortedFound.length > 0 ? 'results' : 'query')
          }
        } else if (sortedFound.length > pendingRestore.index && !needSortedPages) {
          cancelPendingRestore()
          setResultIndex(pendingRestore.index)
          focusedItemIdRef.current = sortedFound[pendingRestore.index]?.id ?? null
          setFocusArea('results')
        } else if (more && (pendingRestore.targetPage === 0 || pageNum < pendingRestore.autoLimitPage)) {
          // Keep pendingRestore target intact until subsequent pages are fetched without setting an out-of-bounds index (#81).
          if (foundItems.length > 0) {
            setFocusArea('results')
          }
        } else if (more && pendingRestore.targetPage > pageNum) {
          setAutoLoadPaused(true)
          setFocusArea('loadMoreRetry')
        } else {
          cancelPendingRestore()
          const clamped = sortedFound.length === 0 ? 0 : Math.min(pendingRestore.index, sortedFound.length - 1)
          setResultIndex(clamped)
          focusedItemIdRef.current = sortedFound[clamped]?.id ?? null
          setFocusArea(sortedFound.length > 0 ? 'results' : 'query')
        }
      } else {
        cancelPendingRestore()
        setResultIndex(prev => {
          if (foundItems.length === 0) return 0
          return Math.min(prev, foundItems.length - 1)
        })
        if (foundItems.length > 0) {
          if (focusAreaRef.current === 'retry' || focusAreaRef.current === 'loadMoreRetry') {
            setFocusArea('results')
          }
        } else if (more) {
          if (focusAreaRef.current === 'results' || focusAreaRef.current === 'retry') {
            setFocusArea('loadMoreRetry')
          }
        } else if (focusAreaRef.current === 'results' || focusAreaRef.current === 'retry' || focusAreaRef.current === 'loadMoreRetry') {
          setFocusArea('query')
        }
      }
    } catch (err) {
      if (requestIdRef.current !== requestId || currentQueryKeyRef.current !== queryKey) return
      if (import.meta.env.DEV) console.error('Search failed:', err)
      if (lastConfirmedPage > 0 && lastConfirmedPage < lastConfirmedTotal) {
        // Earlier page(s) succeeded with 0 filtered items; preserve cursor and offer Retry for next page (#81).
        currentPageRef.current = lastConfirmedPage
        totalPagesRef.current = lastConfirmedTotal
        hasMoreRef.current = true
        setCurrentPage(lastConfirmedPage)
        setTotalPages(lastConfirmedTotal)
        setResults([])
        setResultsQueryKey(queryKey)
        setSearchFailed(false)
        setLoadMoreError(true)
        if (focusAreaRef.current === 'results' || focusAreaRef.current === 'retry') {
          setFocusArea('loadMoreRetry')
        }
      } else {
        setResults([])
        setResultsQueryKey(null)
        setSearchFailed(true)
        if (focusAreaRef.current === 'results' || focusAreaRef.current === 'loadMoreRetry') {
          setFocusArea('retry')
        }
      }
    } finally {
      if (requestIdRef.current === requestId) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }, [resetPaginationState, cancelPendingRestore])

  const loadMoreSearch = useCallback(async () => {
    if (loadingRef.current || loadingMoreRef.current || !hasMoreRef.current) return
    if (currentPageRef.current < 1) return
    const queryKey = currentQueryKeyRef.current
    if (resultsQueryKeyRef.current !== queryKey) return
    const trimmed = query.trim()
    if (trimmed.length < 2) return

    const requestId = requestIdRef.current
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(false)
    setAutoLoadPaused(false)
    try {
      let existing = resultsRef.current
      const seenIds = new Set(existing.map(item => item.id))
      let scanned = 0
      let addedAny = false
      let pageNum = currentPageRef.current
      let pagesTotal = totalPagesRef.current
      let more = pageNum < pagesTotal

      const pendingForCap = pendingRestoreRef.current
      const activeRestoreCap = pendingForCap && (pendingForCap.itemId != null || pendingForCap.targetPage > 0)
        ? pendingForCap.autoLimitPage
        : Number.POSITIVE_INFINITY
      while (scanned < MAX_EMPTY_FILTERED_SCAN_PAGES && more && pageNum < activeRestoreCap) {
        const nextPage = pageNum + 1
        const response = await searchItems({
          q: query,
          page: nextPage,
          perpage: 48,
          type: selectedType || undefined,
          field: searchField
        })
        if (requestIdRef.current !== requestId || currentQueryKeyRef.current !== queryKey) return
        scanned += 1
        const freshItems = response.items.filter(item => {
          if (seenIds.has(item.id)) return false
          seenIds.add(item.id)
          return true
        })
        pageNum = Math.max(nextPage, response.pagination?.current || nextPage)
        pagesTotal = Math.max(pageNum, response.pagination?.total || pageNum)
        more = pageNum < pagesTotal
        currentPageRef.current = pageNum
        totalPagesRef.current = pagesTotal
        hasMoreRef.current = more
        if (freshItems.length > 0) {
          existing = [...existing, ...freshItems]
          addedAny = true
          break
        }
      }

      setCurrentPage(pageNum)
      setTotalPages(pagesTotal)
      if (addedAny) {
        setResults(existing)
      }
      setLoadMoreError(false)
      // Pause bottom-row auto-load when the bounded empty-filtered scan finishes with 0 new cards
      // so hideAnime never auto-fetches every remaining page without explicit user action (#81).
      setAutoLoadPaused(!addedAny && more)

      const sortedMerged = sortMovieItems(existing, sortModeRef.current)
      const pendingRestore = pendingRestoreRef.current
      const matchesRestore = Boolean(
        pendingRestore &&
        pendingRestore.queryKey === queryKey &&
        pendingRestore.sortMode === sortModeRef.current
      )
      if (matchesRestore && pendingRestore) {
        const needSortedPages = pendingRestore.sortMode !== 'default'
          && pendingRestore.targetPage > 1
          && pageNum < pendingRestore.targetPage
          && more
        if (pendingRestore.itemId != null) {
          const itemIdx = sortedMerged.findIndex(item => item.id === pendingRestore.itemId)
          if (itemIdx >= 0 && !needSortedPages) {
            cancelPendingRestore()
            setAutoLoadPaused(false)
            setResultIndex(itemIdx)
            focusedItemIdRef.current = sortedMerged[itemIdx]?.id ?? null
            setScrollWithFocus(true)
            setFocusArea('results')
          } else if (more && pageNum < pendingRestore.autoLimitPage) {
            // Continue bounded automatic restore toward autoLimitPage (#81).
          } else if (more && pendingRestore.targetPage > pageNum) {
            // Reached the 20-page auto-fetch cap while saved targetPage is still ahead:
            // keep pendingRestore intact, pause auto-load, and focus Load more (NEVER fall back to film 1!).
            setAutoLoadPaused(true)
            setFocusArea('loadMoreRetry')
          } else {
            cancelPendingRestore()
            const fallbackIdx = itemIdx >= 0
              ? itemIdx
              : (sortedMerged.length === 0 ? 0 : Math.min(pendingRestore.index, sortedMerged.length - 1))
            setResultIndex(fallbackIdx)
            focusedItemIdRef.current = sortedMerged[fallbackIdx]?.id ?? null
            setScrollWithFocus(true)
            setFocusArea(sortedMerged.length > 0 ? 'results' : 'query')
          }
        } else if (sortedMerged.length > pendingRestore.index && !needSortedPages) {
          cancelPendingRestore()
          setAutoLoadPaused(false)
          setResultIndex(pendingRestore.index)
          focusedItemIdRef.current = sortedMerged[pendingRestore.index]?.id ?? null
          setScrollWithFocus(true)
          setFocusArea('results')
        } else if (more && (pendingRestore.targetPage === 0 || pageNum < pendingRestore.autoLimitPage)) {
          // Continue automatic index restore.
        } else if (more && pendingRestore.targetPage > pageNum) {
          setAutoLoadPaused(true)
          setFocusArea('loadMoreRetry')
        } else {
          cancelPendingRestore()
          const clamped = sortedMerged.length === 0 ? 0 : Math.min(pendingRestore.index, sortedMerged.length - 1)
          setResultIndex(clamped)
          focusedItemIdRef.current = sortedMerged[clamped]?.id ?? null
          setFocusArea(sortedMerged.length > 0 ? 'results' : 'query')
        }
      } else {
        const targetId = focusedItemIdRef.current
        const restoredIdx = targetId !== null
          ? sortedMerged.findIndex(item => item.id === targetId)
          : -1
        if (restoredIdx >= 0) {
          setResultIndex(restoredIdx)
        }
        if (focusAreaRef.current === 'loadMoreRetry') {
          if (sortedMerged.length > 0 && (addedAny || !more)) {
            if (restoredIdx < 0) {
              setResultIndex(prev => Math.max(0, Math.min(prev, sortedMerged.length - 1)))
            }
            setScrollWithFocus(true)
            setFocusArea('results')
          } else if (!more && sortedMerged.length === 0) {
            setFocusArea('query')
          }
        }
      }
    } catch (err) {
      if (requestIdRef.current !== requestId || currentQueryKeyRef.current !== queryKey) return
      if (import.meta.env.DEV) console.error('Search loadMore failed:', err)
      setLoadMoreError(true)
      if (pendingRestoreRef.current) {
        setFocusArea('loadMoreRetry')
      }
    } finally {
      if (requestIdRef.current === requestId) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [query, selectedType, searchField, cancelPendingRestore])

  const continueLoadMore = useCallback(() => {
    const pending = pendingRestoreRef.current
    if (pending && currentPageRef.current >= pending.autoLimitPage) {
      pending.autoLimitPage = pending.targetPage > currentPageRef.current
        ? Math.min(pending.targetPage, currentPageRef.current + RESTORE_AUTO_PAGE_CAP)
        : currentPageRef.current + MAX_ITEM_ID_RESTORE_PAGES
    }
    void loadMoreSearch()
  }, [loadMoreSearch])

  const retrySearch = useCallback(() => {
    if (query.trim().length >= 2) {
      void performSearch(query, selectedType, searchField)
    }
  }, [query, selectedType, searchField, performSearch])

  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current)
    }
    // Invalidate any in-flight search immediately whenever query or filters change,
    // before the 500ms debounce timer fires, so slow responses for a superseded query are discarded.
    requestIdRef.current += 1
    if (pendingRestoreRef.current && pendingRestoreRef.current.queryKey !== currentQueryKey) {
      cancelPendingRestore()
    }
    resetPaginationState()

    if (query.trim().length >= 2) {
      const delay = skipDebounceRef.current ? 0 : 500
      skipDebounceRef.current = false
      searchTimeoutRef.current = window.setTimeout(() => {
        void performSearch(query, selectedType, searchField)
      }, delay)
    } else {
      cancelPendingRestore()
      loadingRef.current = false
      setLoading(false)
      setSearchFailed(false)
      setResults([])
      setResultsQueryKey(null)
      setHasSearched(false)
    }

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current)
      }
    }
  }, [query, selectedType, searchField, currentQueryKey, performSearch, resetPaginationState, cancelPendingRestore])

  // Auto-load next page when restoring a deep focus target beyond page 1 OR when user reaches the bottom row (#81).
  useEffect(() => {
    if (!resultsMatchCurrentQuery) return
    if (loading || loadingMore || !hasMore || loadMoreError) return
    const pendingRestore = pendingRestoreRef.current
    if (
      pendingRestore &&
      pendingRestore.queryKey === currentQueryKey &&
      pendingRestore.sortMode === sortMode
    ) {
      const needSortedPages = pendingRestore.sortMode !== 'default'
        && pendingRestore.targetPage > 1
        && currentPage < pendingRestore.targetPage
      const needItemById = pendingRestore.itemId != null
        && (!displayedResults.some(item => item.id === pendingRestore.itemId) || needSortedPages)
        && currentPage < pendingRestore.autoLimitPage
      const needByIndex = pendingRestore.itemId == null
        && (displayedResults.length <= pendingRestore.index || needSortedPages)
        && (pendingRestore.targetPage === 0 || currentPage < pendingRestore.autoLimitPage)
      if (needItemById || needByIndex) {
        void loadMoreSearch()
        return
      }
    }
    if (autoLoadPaused) return
    if (focusArea !== 'results') return
    if (displayedResults.length === 0) return
    const safePerRow = Math.max(1, resultsPerRow)
    const totalRows = Math.ceil(displayedResults.length / safePerRow)
    const focusedRow = Math.floor(resultIndex / safePerRow)
    if (focusedRow >= totalRows - 1) {
      void loadMoreSearch()
    }
  }, [focusArea, resultsMatchCurrentQuery, currentQueryKey, sortMode, currentPage, loading, loadingMore, hasMore, loadMoreError, autoLoadPaused, displayedResults, resultsPerRow, resultIndex, loadMoreSearch])

  const isRestorePaused = restorePending && (loadMoreError || (autoLoadPaused && hasMore))

  // Run scroll-to-focused for Load more / Retry ONLY when the screen is active and not loading
  // so remounting hidden under ItemScreen (display: none) scrolls reliably once visible (#81).
  useEffect(() => {
    if (!isActive || loadingMore || focusArea !== 'loadMoreRetry') return
    const btn = loadMoreRetryRef.current
    if (!btn) return
    if (isRestorePaused && resultsContainerRef.current) {
      resultsContainerRef.current.scrollTop = 0
    }
    if (typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'nearest' })
    }
  }, [focusArea, isActive, loadingMore, autoLoadPaused, loadMoreError, isRestorePaused])

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

  const isQueryInputFocused = useCallback(() => {
    return document.activeElement === queryInputRef.current
  }, [])

  const typeOptions = useMemo(() => {
    return [{ id: '', title: '' }, ...contentTypes]
  }, [contentTypes])

  const currentDropdownOptions = activeFilter === 'type' ? typeOptions : SEARCH_FIELDS

  const sortColorHandlers = useMemo(() => {
    if (displayedResults.length === 0) return {}
    return {
      onYellow: () => setResultsSort('year'),
      onBlue: () => setResultsSort('rating')
    }
  }, [displayedResults.length, setResultsSort])

  const hasTypeFilter = contentTypes.length > 0

  useEffect(() => {
    if (!hasTypeFilter && focusArea === 'filter') {
      setFocusArea('field')
      setActiveFilter('field')
    }
  }, [hasTypeFilter, focusArea])

  const handlers = useMemo(() => {
    const inFilterBar = focusArea === 'filter' || focusArea === 'field'

    if (inFilterBar) {
      if (filterDropdownOpen) {
        return {
          onBack: () => setFilterDropdownOpen(false),
          onLeft: () => {},
          onRight: () => {},
          onUp: () => setFilterDropdownIndex(prev => (prev > 0 ? prev - 1 : prev)),
          onDown: () => setFilterDropdownIndex(prev => (prev < currentDropdownOptions.length - 1 ? prev + 1 : prev)),
          onEnter: () => {
            if (activeFilter === 'type') {
              const nextType = typeOptions[filterDropdownIndex]?.id || null
              if (nextType !== selectedType) {
                requestIdRef.current += 1
                setSelectedType(nextType)
              }
            } else {
              const nextField = SEARCH_FIELDS[filterDropdownIndex]?.id
              if (nextField !== searchField) {
                requestIdRef.current += 1
                setSearchField(nextField)
              }
            }
            setFilterDropdownOpen(false)
          }
        }
      }
      return {
        onBack: onBack,
        onLeft: () => {
          if (focusArea === 'field' && hasTypeFilter) {
            setFocusArea('filter')
            setActiveFilter('type')
          } else {
            onNavigateToMenu()
          }
        },
        onRight: () => {
          if (focusArea === 'filter') {
            setFocusArea('field')
            setActiveFilter('field')
          }
        },
        onUp: () => {},
        onDown: () => {
          setFocusArea('query')
        },
        onEnter: () => {
          setFilterDropdownIndex(0)
          setFilterDropdownOpen(true)
        },
        ...sortColorHandlers
      }
    }

    if (focusArea === 'retry') {
      return {
        onLeft: onNavigateToMenu,
        onUp: () => setFocusArea('query'),
        onEnter: retrySearch,
        onBack: exitDirectlyOnBack ? onBack : () => setFocusArea('query')
      }
    }

    if (focusArea === 'loadMoreRetry') {
      const returnToResults = (forceTop = false) => {
        cancelPendingRestore()
        const list = displayedResultsRef.current
        if (list.length === 0) {
          setFocusArea('query')
          return
        }
        if (forceTop) {
          setResultIndex(0)
        } else {
          const targetId = focusedItemIdRef.current
          if (targetId !== null) {
            const idx = list.findIndex(item => item.id === targetId)
            if (idx >= 0) {
              setResultIndex(idx)
            } else {
              setResultIndex(Math.min(resultIndex, list.length - 1))
            }
          } else {
            setResultIndex(Math.min(resultIndex, list.length - 1))
          }
        }
        setScrollWithFocus(true)
        setFocusArea('results')
      }
      if (isRestorePaused && displayedResults.length > 0) {
        return {
          onLeft: onNavigateToMenu,
          onUp: () => {
            cancelPendingRestore()
            setFocusArea('query')
          },
          onDown: () => returnToResults(true),
          onEnter: continueLoadMore,
          onBack: exitDirectlyOnBack ? onBack : () => returnToResults(true)
        }
      }
      return {
        onLeft: onNavigateToMenu,
        onUp: () => returnToResults(false),
        onEnter: continueLoadMore,
        onBack: exitDirectlyOnBack ? onBack : () => returnToResults(false)
      }
    }

    if (focusArea === 'query') {
      const moveToFirstFilter = () => {
        if (hasTypeFilter) {
          leaveQueryForNavigation('filter')
          setActiveFilter('type')
        } else {
          leaveQueryForNavigation('field')
          setActiveFilter('field')
        }
      }
      return {
        onBack: () => {
          // Remote Back / Escape while editing text: exit text editing first, then leave search.
          if (isQueryInputFocused()) {
            queryInputRef.current?.blur()
            return
          }
          onBack()
        },
        onLeft: onNavigateToMenu,
        onRight: moveToFirstFilter,
        onUp: moveToFirstFilter,
        onDown: () => {
          cancelPendingRestore()
          if (searchFailed && !loading) {
            leaveQueryForNavigation('retry')
          } else if (displayedResults.length > 0 && resultsMatchCurrentQuery) {
            leaveQueryForNavigation('results')
            setResultIndex(0)
          } else if (displayedResults.length === 0 && resultsMatchCurrentQuery && !loading && (hasMore || loadMoreError)) {
            leaveQueryForNavigation('loadMoreRetry')
          } else if (isQueryInputFocused()) {
            queryInputRef.current?.blur()
          }
        },
        onEnter: () => {
          queryInputRef.current?.focus()
        },
        ...sortColorHandlers
      }
    }

    const safeGridFocusIndex = displayedResults.length > 0
      ? Math.max(0, Math.min(resultIndex, displayedResults.length - 1))
      : 0
    return {
      ...createGridNavigationHandlers({
        itemCount: displayedResults.length,
        itemsPerRow: resultsPerRow,
        focusedIndex: safeGridFocusIndex,
        setFocusedIndex: (index) => {
          cancelPendingRestore()
          setScrollWithFocus(true)
          setResultIndex(index)
        },
        onSelect: (index) => {
          if (!resultsMatchCurrentQuery) return
          if (pendingRestoreRef.current) return
          const item = displayedResults[index]
          if (item) {
            onSelectItem(item.id, item)
          }
        },
        onLeftEdge: () => {
          cancelPendingRestore()
          onNavigateToMenu()
        },
        onTopEdge: () => {
          cancelPendingRestore()
          setFocusArea('query')
        },
        onBottomEdge: () => {
          cancelPendingRestore()
          if (loadMoreError || (autoLoadPaused && hasMore)) {
            setFocusArea('loadMoreRetry')
          } else if (hasMore && !loadingMore && !loading && resultsMatchCurrentQuery) {
            void loadMoreSearch()
          }
        }
      }),
      onBack: exitDirectlyOnBack ? onBack : () => { cancelPendingRestore(); setFocusArea('query') },
      ...sortColorHandlers
    }
  }, [focusArea, hasTypeFilter, searchFailed, loading, loadingMore, hasMore, loadMoreError, autoLoadPaused, isRestorePaused, retrySearch, loadMoreSearch, continueLoadMore, cancelPendingRestore, displayedResults, resultsMatchCurrentQuery, resultIndex, resultsPerRow, onBack, onSelectItem, onNavigateToMenu, filterDropdownOpen, filterDropdownIndex, currentDropdownOptions.length, activeFilter, typeOptions, isQueryInputFocused, exitDirectlyOnBack, leaveQueryForNavigation, sortColorHandlers])

  useKeyboardNavigation(handlers, isActive)

  useEffect(() => {
    if (!filterDropdownOpen) return
    const dropdown = filterDropdownRef.current
    const focused = dropdown?.querySelector('.search-filter-option.focused') as HTMLElement | null
    if (!dropdown || !focused) return
    const top = focused.offsetTop
    const height = focused.offsetHeight
    if (top < dropdown.scrollTop) {
      dropdown.scrollTop = top
    } else if (top + height > dropdown.scrollTop + dropdown.clientHeight) {
      dropdown.scrollTop = top + height - dropdown.clientHeight
    }
  }, [filterDropdownOpen, filterDropdownIndex, activeFilter])

  const getSearchItemKey = useCallback((item: MovieItem) => item.id, [])
  const renderSearchItem = useCallback((item: MovieItem, index: number, focused: boolean) => (
    <MovieCard
      movie={item}
      index={index}
      focused={focused}
      onHoverIndex={handleHoverResult}
      onSelectIndex={handleSelectResult}
    />
  ), [handleHoverResult, handleSelectResult])

  const selectedTypeName = useMemo(() => {
    if (!selectedType) return t.allTypes
    const type = contentTypes.find(ct => ct.id === selectedType)
    return type?.title || t.allTypes
  }, [selectedType, contentTypes, t.allTypes])

  const selectedFieldName = useMemo(() => {
    const found = SEARCH_FIELDS.find(f => f.id === searchField)
    return t[found?.labelKey || 'searchFieldAny']
  }, [searchField, t])

  const openFilter = (target: FilterTarget) => {
    setActiveFilter(target)
    leaveQueryForNavigation(target === 'type' ? 'filter' : 'field')
    let initial = 0
    if (target === 'type') {
      initial = selectedType ? typeOptions.findIndex(o => o.id === selectedType) : 0
    } else {
      initial = Math.max(0, SEARCH_FIELDS.findIndex(f => f.id === searchField))
    }
    setFilterDropdownIndex(Math.max(0, initial))
    setFilterDropdownOpen(true)
  }

  return (
    <div class="search-screen">
      <div class="search-header">
        <div class="search-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
            <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
          </svg>
        </div>
        <div
          class={`search-input-container ${focusArea === 'query' ? 'focused' : ''}`}
          onClick={() => {
            setFocusArea('query')
            queryInputRef.current?.focus()
          }}
        >
          {searchField === 'actor' && <span class="search-field-badge">A</span>}
          {searchField === 'director' && <span class="search-field-badge">D</span>}
          {searchField === 'title' && <span class="search-field-badge">Aa</span>}
          <input
            ref={queryInputRef}
            class="search-query-input"
            type="text"
            value={query}
            placeholder={t.searchPlaceholder}
            autocomplete="off"
            autocorrect="off"
            spellcheck={false}
            onInput={(e) => {
              const value = (e.currentTarget as HTMLInputElement).value
              if (value !== query) {
                requestIdRef.current += 1
                setQuery(value)
                if (!value) {
                  setResults([])
                  setResultsQueryKey(null)
                  setHasSearched(false)
                  setSearchFailed(false)
                }
              }
            }}
            onKeyDown={(e) => {
              if (e.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' || e.keyCode === 13) {
                e.preventDefault()
                e.stopPropagation()
                queryInputRef.current?.blur()
              }
            }}
            onFocus={() => setFocusArea('query')}
          />
          {loading && (
            <div class="search-loading-indicator" role="status" aria-label={t.loading}>
              <LoadingSpinner size="sm" />
            </div>
          )}
        </div>
        <div class="search-filters">
          {contentTypes.length > 0 && (
            <div class="search-filter">
              <button
                class={`search-filter-button ${focusArea === 'filter' ? 'focused' : ''}`}
                onClick={() => openFilter('type')}
              >
                <span class="search-filter-label">{t.type}:</span>
                <span class="search-filter-value">{selectedTypeName}</span>
                <span class="search-filter-arrow">{filterDropdownOpen && activeFilter === 'type' ? '▲' : '▼'}</span>
              </button>
              {filterDropdownOpen && activeFilter === 'type' && (
                <div class="search-filter-dropdown" ref={filterDropdownRef}>
                  {typeOptions.map((option, index) => (
                    <button
                      key={option.id || 'all'}
                      class={`search-filter-option ${filterDropdownIndex === index ? 'focused' : ''} ${selectedType === (option.id || null) ? 'selected' : ''}`}
                      onClick={() => {
                        const nextType = option.id || null
                        if (nextType !== selectedType) {
                          requestIdRef.current += 1
                          setSelectedType(nextType)
                        }
                        setFilterDropdownOpen(false)
                      }}
                    >
                      {option.title || t.allTypes}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div class="search-filter">
            <button
              class={`search-filter-button ${focusArea === 'field' ? 'focused' : ''}`}
              onClick={() => openFilter('field')}
            >
              <span class="search-filter-label">{t.searchField}:</span>
              <span class="search-filter-value">{selectedFieldName}</span>
              <span class="search-filter-arrow">{filterDropdownOpen && activeFilter === 'field' ? '▲' : '▼'}</span>
            </button>
            {filterDropdownOpen && activeFilter === 'field' && (
              <div class="search-filter-dropdown" ref={filterDropdownRef}>
                {SEARCH_FIELDS.map((option, index) => (
                  <button
                    key={option.labelKey}
                    class={`search-filter-option ${filterDropdownIndex === index ? 'focused' : ''} ${searchField === option.id ? 'selected' : ''}`}
                    onClick={() => {
                      if (option.id !== searchField) {
                        requestIdRef.current += 1
                        setSearchField(option.id)
                      }
                      setFilterDropdownOpen(false)
                    }}
                  >
                    {t[option.labelKey]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {displayedResults.length > 0 && (
          <div class="collections-toolbar collections-toolbar--inline search-sort">
            <span class="collections-sort-label">{t.sort}</span>
            <button
              type="button"
              class={`collections-hint collections-hint-page ${sortMode === 'year' ? 'selected' : ''}`}
              onClick={() => setResultsSort('year')}
            >
              <RemoteKeyDots count={3} />
              <span class="collections-hint-label">{t.sortYear}</span>
            </button>
            <button
              type="button"
              class={`collections-hint collections-hint-top ${sortMode === 'rating' ? 'selected' : ''}`}
              onClick={() => setResultsSort('rating')}
            >
              <RemoteKeyDots count={4} />
              <span class="collections-hint-label">{t.sortRating}</span>
            </button>
          </div>
        )}
      </div>

      <div class="search-results" ref={resultsContainerRef}>
        {loading && displayedResults.length === 0 && (
          <LoadingState />
        )}

        {!loading && searchFailed && (
          <div class="search-error" role="alert">
            <span class="error-message">{t.errorLoading}</span>
            <button
              type="button"
              class={`error-retry-button ${focusArea === 'retry' ? 'focused' : ''}`}
              onMouseEnter={() => setFocusArea('retry')}
              onClick={retrySearch}
            >
              {t.retry}
            </button>
          </div>
        )}

        {!loading && !searchFailed && hasSearched && results.length === 0 && !hasMore && !loadMoreError && (
          <div class="search-empty">
            <span>{t.searchNoResults}</span>
          </div>
        )}

        {!loading && !searchFailed && hasSearched && results.length === 0 && (hasMore || loadMoreError) && (
          <div class="search-error search-empty-more" role={loadMoreError ? 'alert' : 'status'}>
            {loadingMore ? (
              <div class="category-loading-more search-loading-more">
                <div class="category-spinner-small" />
                <span>{t.loadingMore}</span>
              </div>
            ) : (
              <>
                {loadMoreError && <span class="error-message">{t.errorLoading}</span>}
                <button
                  ref={loadMoreRetryRef}
                  type="button"
                  class={`error-retry-button ${focusArea === 'loadMoreRetry' ? 'focused' : ''}`}
                  onMouseEnter={() => setFocusArea('loadMoreRetry')}
                  onClick={continueLoadMore}
                >
                  {loadMoreError ? t.retry : t.loadMore}
                </button>
              </>
            )}
          </div>
        )}

        {displayedResults.length > 0 && (
          <>
            {!loadingMore && isRestorePaused && (
              <div class="category-load-more-error search-load-more-error search-restore-banner" role={loadMoreError ? 'alert' : 'status'}>
                {loadMoreError && <span class="error-message">{t.errorLoading}</span>}
                <button
                  ref={loadMoreRetryRef}
                  type="button"
                  class={`error-retry-button ${focusArea === 'loadMoreRetry' ? 'focused' : ''}`}
                  onMouseEnter={() => setFocusArea('loadMoreRetry')}
                  onClick={continueLoadMore}
                >
                  {loadMoreError ? t.retry : t.loadMore}
                </button>
              </div>
            )}
            <VirtualGrid
              items={displayedResults}
              focusedIndex={
                focusArea === 'results' && !restorePending
                  ? resultIndex
                  : -1
              }
              itemsPerRow={resultsPerRow}
              cardWidth={cardWidth > 0 ? cardWidth : 240}
              containerClass="search-results-grid"
              scrollContainerRef={resultsContainerRef}
              scrollToFocused={focusArea === 'results' && scrollWithFocus}
              getItemKey={getSearchItemKey}
              renderItem={renderSearchItem}
            />
            {loadingMore && (
              <div class="category-loading-more search-loading-more" role="status">
                <div class="category-spinner-small" />
                <span>{t.loadingMore}</span>
              </div>
            )}
            {!loadingMore && !isRestorePaused && (loadMoreError || (autoLoadPaused && hasMore)) && (
              <div class="category-load-more-error search-load-more-error" role={loadMoreError ? 'alert' : 'status'}>
                {loadMoreError && <span class="error-message">{t.errorLoading}</span>}
                <button
                  ref={loadMoreRetryRef}
                  type="button"
                  class={`error-retry-button ${focusArea === 'loadMoreRetry' ? 'focused' : ''}`}
                  onMouseEnter={() => setFocusArea('loadMoreRetry')}
                  onClick={continueLoadMore}
                >
                  {loadMoreError ? t.retry : t.loadMore}
                </button>
              </div>
            )}
          </>
        )}

        {!loading && !searchFailed && !hasSearched && (
          <div class="search-hint">
            <span>{t.searchHint}</span>
          </div>
        )}
      </div>
    </div>
  )
}
