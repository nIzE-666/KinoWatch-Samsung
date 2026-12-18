import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { getHistory, clearHistoryForItem, clearHistoryForMedia, HistoryItem, MovieItem } from '../api/kinopub'
import { MovieCard } from '../components/MovieCard'
import { scrollElementIntoContainer } from '../components/GridScreen'
import { VirtualGrid } from '../components/VirtualGrid'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { useI18n } from '../i18n'
import { isHistorySeriesType, splitHistoryItems, filterAndDedupeHistory } from '../utils/history'
import '../styles/category.css'

interface HistoryScreenProps {
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
}

type ViewMode = 'hub' | 'series' | 'movies'
type HubFocus = 'series' | 'series-all' | 'movies' | 'movies-all'

const HISTORY_PER_PAGE = 50
const HUB_MAX_PAGES = 4
/** Hard total-page budget per user action so sparse histories never scan the whole catalog (#64). */
const MAX_SCAN_PAGES_PER_ACTION = 5
const PREVIEW_ROWS = 2
/** Wide enough for TV layouts so hub fetch does not restart after measure. */
const HUB_FETCH_TARGET = PREVIEW_ROWS * 8

export function HistoryScreen({ onSelectItem, onNavigateToMenu, isActive }: HistoryScreenProps) {
  const { t } = useI18n()
  const [viewMode, setViewMode] = useState<ViewMode>('hub')
  const [hubItems, setHubItems] = useState<HistoryItem[]>([])
  const [hubApiHasMore, setHubApiHasMore] = useState(false)
  const [listItems, setListItems] = useState<HistoryItem[]>([])
  const [listPage, setListPage] = useState(0)
  const [listHasMore, setListHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hubError, setHubError] = useState<string | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [loadMorePaused, setLoadMorePaused] = useState(false)
  const [loadMoreRetryFocused, setLoadMoreRetryFocused] = useState(false)
  const [scanProgress, setScanProgress] = useState<{ fetched: number; total: number } | null>(null)
  const [hubRetryToken, setHubRetryToken] = useState(0)
  const [hubFocus, setHubFocus] = useState<HubFocus>('series')
  const [focusedIndex, setFocusedIndex] = useState(0)
  const [actionLoading, setActionLoading] = useState(false)
  const [clearTarget, setClearTarget] = useState<HistoryItem | null>(null)
  const [clearFocusIndex, setClearFocusIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const seriesAllRef = useRef<HTMLButtonElement>(null)
  const moviesAllRef = useRef<HTMLButtonElement>(null)
  const loadMoreRetryRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  const listRequestIdRef = useRef(0)
  const loadingMoreRef = useRef(false)
  const historyRecoveringRef = useRef(false)
  const listRawItemsRef = useRef<HistoryItem[]>([])
  const pendingHistoryRecoveryRef = useRef<{
    pagesToRefresh: number
    minDesired: number
    targetId: number
    fallbackFocusId: number | null
    prevFocusedIndex: number
  } | null>(null)
  const seenIdsRef = useRef<Set<number>>(new Set())
  const listPageRef = useRef(listPage)
  listPageRef.current = listPage
  const focusedIndexRef = useRef(focusedIndex)
  focusedIndexRef.current = focusedIndex
  /** Prevent immediate auto-prefetch chaining after a completed scan until focus moves (#64). */
  const autoPrefetchSettledFocusRef = useRef<number | null>(null)
  const hubApiHasMoreRef = useRef(hubApiHasMore)
  hubApiHasMoreRef.current = hubApiHasMore

  const { series: hubSeriesAll, movies: hubMoviesAll } = useMemo(
    () => splitHistoryItems(hubItems),
    [hubItems]
  )

  const { itemsPerRow: seriesPerRow, cardWidth: seriesCardWidth } = useGridLayout(
    '.history-series-grid',
    240,
    [hubSeriesAll.length, viewMode]
  )
  const { itemsPerRow: moviesPerRow, cardWidth: moviesCardWidth } = useGridLayout(
    '.history-movies-grid',
    240,
    [hubMoviesAll.length, viewMode]
  )
  const { itemsPerRow: listPerRow, cardWidth: listCardWidth } = useGridLayout(
    viewMode === 'series' ? '.history-series-grid' : '.history-movies-grid',
    240,
    [listItems.length, viewMode]
  )

  const seriesPreviewCap = Math.max(seriesPerRow, 1) * PREVIEW_ROWS
  const moviesPreviewCap = Math.max(moviesPerRow, 1) * PREVIEW_ROWS
  const seriesPreview = hubSeriesAll.slice(0, seriesPreviewCap)
  const moviesPreview = hubMoviesAll.slice(0, moviesPreviewCap)
  const seriesShowAll = hubSeriesAll.length > seriesPreviewCap || hubApiHasMore
  const moviesShowAll = hubMoviesAll.length > moviesPreviewCap || hubApiHasMore
  const showSeriesSection = seriesPreview.length > 0 || seriesShowAll
  const showMoviesSection = moviesPreview.length > 0 || moviesShowAll
  const hubStops = useMemo<HubFocus[]>(() => {
    const stops: HubFocus[] = []
    if (seriesShowAll) stops.push('series-all')
    if (seriesPreview.length > 0) stops.push('series')
    if (moviesShowAll) stops.push('movies-all')
    if (moviesPreview.length > 0) stops.push('movies')
    return stops
  }, [seriesShowAll, seriesPreview.length, moviesShowAll, moviesPreview.length])

  const retryHub = useCallback(() => {
    setHubError(null)
    setHubRetryToken(prev => prev + 1)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false

    async function loadHub() {
      setLoading(true)
      setHubError(null)
      try {
        let page = 1
        let raw: HistoryItem[] = []
        let apiHasMore = false

        while (page <= HUB_MAX_PAGES) {
          const response = await getHistory(page, HISTORY_PER_PAGE)
          if (cancelled) return
          raw = raw.concat(response.items)
          apiHasMore = page < response.pagination.total
          const { series, movies } = splitHistoryItems(raw)
          const seriesEnough = series.length >= HUB_FETCH_TARGET || !apiHasMore
          const moviesEnough = movies.length >= HUB_FETCH_TARGET || !apiHasMore
          if ((seriesEnough && moviesEnough) || !apiHasMore) break
          page += 1
        }

        if (cancelled) return
        setHubItems(raw)
        setHubApiHasMore(apiHasMore)
        setHubError(null)
        const { series, movies } = splitHistoryItems(raw)
        setHubFocus(
          series.length > 0
            ? 'series'
            : movies.length > 0
              ? 'movies'
              : apiHasMore
                ? 'series-all'
                : 'series'
        )
        setFocusedIndex(0)
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load history:', err)
        if (!cancelled) {
          setHubItems([])
          setHubApiHasMore(false)
          setHubError(t.errorLoading)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadHub()
    return () => {
      mountedRef.current = false
      cancelled = true
      listRequestIdRef.current += 1
    }
  }, [hubRetryToken, t.errorLoading])

  const openFullList = useCallback(async (mode: 'series' | 'movies') => {
    const requestId = ++listRequestIdRef.current
    setViewMode(mode)
    setLoading(true)
    setListError(null)
    setLoadMoreError(null)
    setLoadMorePaused(false)
    setLoadMoreRetryFocused(false)
    setScanProgress(null)
    setListItems([])
    setListPage(0)
    setListHasMore(false)
    setFocusedIndex(0)
    seenIdsRef.current = new Set()
    listRawItemsRef.current = []
    listPageRef.current = 0
    autoPrefetchSettledFocusRef.current = 0
    historyRecoveringRef.current = false
    pendingHistoryRecoveryRef.current = null
    loadingMoreRef.current = false

    let page = 1
    let lastSuccessfulPage = 0
    let totalPages = 1
    let pagesFetched = 0
    let paused = false
    const rawFetched: HistoryItem[] = []
    const collected: HistoryItem[] = []
    let hasMore = true
    const target = Math.max(listPerRow, 1) * 4

    try {
      while (hasMore && collected.length < target && pagesFetched < MAX_SCAN_PAGES_PER_ACTION) {
        setScanProgress({ fetched: lastSuccessfulPage, total: Math.max(totalPages, page) })
        const response = await getHistory(page, HISTORY_PER_PAGE)
        if (listRequestIdRef.current !== requestId) return
        lastSuccessfulPage = page
        pagesFetched += 1
        totalPages = Math.max(page, response.pagination.total)
        hasMore = page < response.pagination.total
        rawFetched.push(...response.items)
        for (const item of response.items) {
          if (mode === 'series' ? !isHistorySeriesType(item.type) : isHistorySeriesType(item.type)) continue
          if (seenIdsRef.current.has(item.id)) continue
          seenIdsRef.current.add(item.id)
          collected.push(item)
        }
        setScanProgress({ fetched: lastSuccessfulPage, total: totalPages })
        page += 1
        if (!hasMore) break
      }

      if (listRequestIdRef.current !== requestId) return
      if (hasMore && pagesFetched >= MAX_SCAN_PAGES_PER_ACTION) {
        paused = true
      }
      listRawItemsRef.current = rawFetched
      listPageRef.current = lastSuccessfulPage
      autoPrefetchSettledFocusRef.current = 0
      setListItems(collected)
      setListPage(lastSuccessfulPage)
      setListHasMore(hasMore)
      setLoadMorePaused(paused)
      setLoadMoreRetryFocused(collected.length === 0 && hasMore && paused)
      setListError(null)
    } catch (err) {
      if (listRequestIdRef.current !== requestId) return
      if (import.meta.env.DEV) console.error('Failed to open history list:', err)
      if (lastSuccessfulPage > 0) {
        // Preserve already-confirmed pages, cursor, and seenIds atomically on mid-scan error (#64).
        listRawItemsRef.current = rawFetched
        listPageRef.current = lastSuccessfulPage
        autoPrefetchSettledFocusRef.current = 0
        setListItems(collected)
        setListPage(lastSuccessfulPage)
        setListHasMore(true)
        setLoadMorePaused(true)
        setLoadMoreError(t.errorLoading)
        setLoadMoreRetryFocused(collected.length === 0)
        setListError(null)
      } else {
        listRawItemsRef.current = []
        seenIdsRef.current = new Set()
        setListItems([])
        setListHasMore(false)
        setListError(t.errorLoading)
      }
    } finally {
      if (listRequestIdRef.current === requestId) {
        setScanProgress(null)
        setLoading(false)
      }
    }
  }, [listPerRow, t.errorLoading])

  const runSeriesHistoryRecovery = useCallback(async (recovery: {
    pagesToRefresh: number
    minDesired: number
    targetId: number
    fallbackFocusId: number | null
    prevFocusedIndex: number
  }) => {
    const refreshId = ++listRequestIdRef.current
    historyRecoveringRef.current = true
    loadingMoreRef.current = false
    setLoadingMore(true)
    setLoadMoreError(null)
    setLoadMoreRetryFocused(false)
    try {
      let page = 1
      let raw: HistoryItem[] = []
      let hasMore = true
      let lastFetched = 0
      while (hasMore && (page <= recovery.pagesToRefresh || (filterAndDedupeHistory(raw, 'series').length < recovery.minDesired && page <= recovery.pagesToRefresh + 1))) {
        const response = await getHistory(page, HISTORY_PER_PAGE)
        if (!mountedRef.current || listRequestIdRef.current !== refreshId || viewModeRef.current !== 'series') return
        raw = raw.concat(response.items)
        lastFetched = page
        hasMore = page < response.pagination.total
        page += 1
      }
      if (!mountedRef.current || listRequestIdRef.current !== refreshId || viewModeRef.current !== 'series') return
      const deduped = filterAndDedupeHistory(raw, 'series')
      listRawItemsRef.current = raw
      seenIdsRef.current = new Set(deduped.map(i => i.id))
      pendingHistoryRecoveryRef.current = null
      setListItems(deduped)
      setListPage(lastFetched)
      setListHasMore(hasMore)
      setLoadMoreError(null)
      setLoadMoreRetryFocused(false)
      if (raw.length > 0) {
        setHubItems(raw)
        setHubApiHasMore(hasMore)
      }
      const sameSeriesIdx = deduped.findIndex(i => i.id === recovery.targetId)
      if (sameSeriesIdx >= 0) {
        setFocusedIndex(sameSeriesIdx)
      } else if (recovery.fallbackFocusId !== null) {
        const fallbackIdx = deduped.findIndex(i => i.id === recovery.fallbackFocusId)
        setFocusedIndex(fallbackIdx >= 0 ? fallbackIdx : Math.min(recovery.prevFocusedIndex, Math.max(0, deduped.length - 1)))
      } else {
        setFocusedIndex(prev => Math.min(prev, Math.max(0, deduped.length - 1)))
      }
    } catch (refreshErr) {
      if (!mountedRef.current || listRequestIdRef.current !== refreshId || viewModeRef.current !== 'series') return
      if (import.meta.env.DEV) console.error('Failed to refresh series history after episode clear:', refreshErr)
      pendingHistoryRecoveryRef.current = recovery
      setLoadMoreError(t.errorLoading)
    } finally {
      if (listRequestIdRef.current === refreshId) {
        historyRecoveringRef.current = false
        setLoadingMore(false)
      }
    }
  }, [t.errorLoading])

  const loadMoreList = useCallback(async () => {
    if (viewMode === 'hub' || historyRecoveringRef.current || loadingMoreRef.current) return
    if (pendingHistoryRecoveryRef.current) {
      await runSeriesHistoryRecovery(pendingHistoryRecoveryRef.current)
      return
    }
    if (!listHasMore) return
    const requestId = listRequestIdRef.current
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(null)
    setLoadMorePaused(false)
    setLoadMoreRetryFocused(false)
    let page = listPageRef.current + 1
    let lastSuccessfulPage = listPageRef.current
    let totalPages = Math.max(page, listPageRef.current + 1)
    let pagesFetched = 0
    let paused = false
    const initialListCount = listItemsRef.current.length
    const appended: HistoryItem[] = []
    let hasMore = true
    const batchTarget = Math.max(listPerRow, 1) * 2
    try {
      while (hasMore && appended.length < batchTarget && pagesFetched < MAX_SCAN_PAGES_PER_ACTION) {
        setScanProgress({ fetched: lastSuccessfulPage, total: Math.max(totalPages, page) })
        const response = await getHistory(page, HISTORY_PER_PAGE)
        if (listRequestIdRef.current !== requestId) return
        lastSuccessfulPage = page
        pagesFetched += 1
        totalPages = Math.max(page, response.pagination.total)
        hasMore = page < response.pagination.total
        const pageAdded: HistoryItem[] = []
        for (const item of response.items) {
          if (viewMode === 'series' ? !isHistorySeriesType(item.type) : isHistorySeriesType(item.type)) continue
          if (seenIdsRef.current.has(item.id)) continue
          seenIdsRef.current.add(item.id)
          appended.push(item)
          pageAdded.push(item)
        }
        // Commit each confirmed page atomically so Back cancel or a later page
        // failure preserves every confirmed page, cursor, and seenIds entry (#64).
        if (response.items.length > 0) {
          listRawItemsRef.current = [...listRawItemsRef.current, ...response.items]
        }
        if (pageAdded.length > 0) {
          setListItems(prev => [...prev, ...pageAdded])
        }
        listPageRef.current = lastSuccessfulPage
        setListPage(lastSuccessfulPage)
        setListHasMore(hasMore)
        setScanProgress({ fetched: lastSuccessfulPage, total: totalPages })
        page += 1
        if (!hasMore) break
      }
      if (listRequestIdRef.current !== requestId) return
      if (hasMore && (pagesFetched >= MAX_SCAN_PAGES_PER_ACTION || appended.length < batchTarget)) {
        paused = true
      }
      // Latch the current focusedIndex so a single "Load more" click or focus step
      // cannot immediately chain a second 5-page auto-prefetch batch (#64).
      autoPrefetchSettledFocusRef.current = focusedIndexRef.current
      setLoadMorePaused(paused)
      setLoadMoreRetryFocused(initialListCount + appended.length === 0 && hasMore && paused)
      setLoadMoreError(null)
    } catch (err) {
      if (listRequestIdRef.current !== requestId) return
      if (import.meta.env.DEV) console.error('Failed to load more history:', err)
      autoPrefetchSettledFocusRef.current = focusedIndexRef.current
      setLoadMorePaused(true)
      setLoadMoreError(t.errorLoading)
    } finally {
      if (listRequestIdRef.current === requestId) {
        loadingMoreRef.current = false
        setScanProgress(null)
        setLoadingMore(false)
      }
    }
  }, [viewMode, listHasMore, listPerRow, t.errorLoading, runSeriesHistoryRecovery])

  const cancelLoadMoreScan = useCallback(() => {
    listRequestIdRef.current += 1
    loadingMoreRef.current = false
    autoPrefetchSettledFocusRef.current = focusedIndexRef.current
    setScanProgress(null)
    setLoadingMore(false)
    setLoadMorePaused(true)
    if (listItemsRef.current.length === 0) {
      setLoadMoreRetryFocused(true)
    }
  }, [])

  const backToHub = useCallback(() => {
    listRequestIdRef.current += 1
    loadingMoreRef.current = false
    historyRecoveringRef.current = false
    pendingHistoryRecoveryRef.current = null
    listRawItemsRef.current = []
    listPageRef.current = 0
    autoPrefetchSettledFocusRef.current = null
    setLoading(false)
    setLoadingMore(false)
    setListError(null)
    setLoadMoreError(null)
    setLoadMorePaused(false)
    setLoadMoreRetryFocused(false)
    setScanProgress(null)
    const returnFocus: HubFocus = viewMode === 'movies'
      ? (moviesPreview.length > 0 ? 'movies' : (moviesShowAll ? 'movies-all' : (seriesPreview.length > 0 ? 'series' : 'series-all')))
      : (seriesPreview.length > 0 ? 'series' : (seriesShowAll ? 'series-all' : (moviesPreview.length > 0 ? 'movies' : 'movies-all')))
    setViewMode('hub')
    setListItems([])
    setFocusedIndex(0)
    setHubFocus(returnFocus)
  }, [viewMode, moviesPreview.length, moviesShowAll, seriesPreview.length, seriesShowAll])

  const openClearDialog = useCallback(() => {
    if (actionLoading) return
    if (viewMode === 'hub' && (hubFocus === 'series-all' || hubFocus === 'movies-all')) return

    const item = viewMode === 'hub'
      ? (hubFocus === 'series' ? seriesPreview[focusedIndex] : moviesPreview[focusedIndex])
      : listItems[focusedIndex]
    if (!item) return

    setClearFocusIndex(0)
    setClearTarget(item)
  }, [
    actionLoading,
    viewMode,
    hubFocus,
    focusedIndex,
    seriesPreview,
    moviesPreview,
    listItems
  ])

  const closeClearDialog = useCallback(() => {
    if (actionLoading) return
    setClearTarget(null)
    setClearFocusIndex(0)
  }, [actionLoading])

  const executeClearHistory = useCallback(async (mode: 'media' | 'item') => {
    if (actionLoading || !clearTarget) return
    const target = clearTarget
    const currentView = viewModeRef.current
    const previousList = listItemsRef.current
    const fallbackFocusId = previousList[focusedIndex + 1]?.id ?? previousList[focusedIndex - 1]?.id ?? null

    setActionLoading(true)
    try {
      if (mode === 'media' && target.mediaId && typeof clearHistoryForMedia === 'function') {
        await clearHistoryForMedia(target.mediaId, {
          itemId: target.id,
          season: target.episodeInfo?.season,
          video: target.episodeInfo?.episode
        })
        if (!mountedRef.current) return
        setClearTarget(null)
        setClearFocusIndex(0)

        setHubItems(prev => prev.filter(i => i.mediaId !== target.mediaId))
        // Immediately drop only the deleted mediaId from raw pre-dedup entries so an earlier
        // already-fetched episode (e.g. E9 after deleting E10) surfaces right away and survives a 503 re-fetch (#49/#50).
        listRawItemsRef.current = listRawItemsRef.current.filter(i => i.mediaId !== target.mediaId)

        if (currentView === 'series' && isHistorySeriesType(target.type)) {
          const fallbackDeduped = filterAndDedupeHistory(listRawItemsRef.current, 'series')
          seenIdsRef.current = new Set(fallbackDeduped.map(i => i.id))
          setListItems(fallbackDeduped)
          const sameIdx = fallbackDeduped.findIndex(i => i.id === target.id)
          if (sameIdx >= 0) {
            setFocusedIndex(sameIdx)
          } else if (fallbackFocusId !== null) {
            const fbIdx = fallbackDeduped.findIndex(i => i.id === fallbackFocusId)
            setFocusedIndex(fbIdx >= 0 ? fbIdx : Math.min(focusedIndex, Math.max(0, fallbackDeduped.length - 1)))
          } else {
            setFocusedIndex(prev => Math.min(prev, Math.max(0, fallbackDeduped.length - 1)))
          }

          await runSeriesHistoryRecovery({
            pagesToRefresh: Math.max(1, listPageRef.current),
            minDesired: Math.max(previousList.length, Math.max(listPerRow, 1) * 4),
            targetId: target.id,
            fallbackFocusId,
            prevFocusedIndex: focusedIndex
          })
          return
        }

        setListItems(prev => {
          const next = prev.filter(i => i.mediaId !== target.mediaId)
          if (!next.some(i => i.id === target.id)) {
            seenIdsRef.current.delete(target.id)
          }
          return next
        })
      } else {
        await clearHistoryForItem(target.id)
        if (!mountedRef.current) return
        listRawItemsRef.current = listRawItemsRef.current.filter(i => i.id !== target.id)
        setHubItems(prev => prev.filter(i => i.id !== target.id))
        setListItems(prev => prev.filter(i => i.id !== target.id))
        seenIdsRef.current.delete(target.id)
        setClearTarget(null)
        setClearFocusIndex(0)
      }
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to clear history item:', err)
    } finally {
      if (mountedRef.current) {
        setActionLoading(false)
      }
    }
  }, [actionLoading, clearTarget, focusedIndex, listPerRow, runSeriesHistoryRecovery])

  useEffect(() => {
    if (loading) return
    if (viewMode === 'hub') {
      if (hubStops.length > 0 && !hubStops.includes(hubFocus)) {
        const preferred: HubFocus = seriesPreview.length > 0
          ? 'series'
          : moviesPreview.length > 0
            ? 'movies'
            : hubStops[0]
        setHubFocus(preferred)
        setFocusedIndex(0)
        return
      }
      const activeLen = hubFocus === 'series'
        ? seriesPreview.length
        : hubFocus === 'movies'
          ? moviesPreview.length
          : 0
      if (activeLen > 0) {
        setFocusedIndex(prev => Math.min(prev, activeLen - 1))
      } else if (focusedIndex !== 0) {
        setFocusedIndex(0)
      }
    } else {
      const maxIdx = Math.max(0, listItems.length - 1)
      setFocusedIndex(prev => (prev > maxIdx ? maxIdx : prev))
    }
  }, [loading, viewMode, hubFocus, hubStops, seriesPreview.length, moviesPreview.length, listItems.length, focusedIndex])

  useEffect(() => {
    if (viewMode !== 'hub') return
    const target = hubFocus === 'series-all'
      ? seriesAllRef.current
      : hubFocus === 'movies-all'
        ? moviesAllRef.current
        : null
    const container = containerRef.current
    if (!target || !container) return
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' })
    }
    const containerRect = container.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const pad = 24
    if (targetRect.top < containerRect.top + pad) {
      container.scrollTop += targetRect.top - containerRect.top - pad
    } else if (targetRect.bottom > containerRect.bottom - pad) {
      container.scrollTop += targetRect.bottom - containerRect.bottom + pad
    }
  }, [viewMode, hubFocus])

  const hubHandlers = useMemo(() => {
    if (hubFocus === 'series-all') {
      return {
        onLeft: onNavigateToMenu,
        onDown: () => {
          if (seriesPreview.length > 0) {
            setHubFocus('series')
            setFocusedIndex(0)
          } else if (moviesShowAll) {
            setHubFocus('movies-all')
          } else if (moviesPreview.length > 0) {
            setHubFocus('movies')
            setFocusedIndex(0)
          }
        },
        onEnter: () => { void openFullList('series') },
        onBack: onNavigateToMenu,
      }
    }

    if (hubFocus === 'movies-all') {
      return {
        onLeft: onNavigateToMenu,
        onUp: () => {
          if (seriesPreview.length > 0) {
            const col = 0
            const lastRowStart = Math.floor((seriesPreview.length - 1) / seriesPerRow) * seriesPerRow
            setHubFocus('series')
            setFocusedIndex(Math.min(lastRowStart + col, seriesPreview.length - 1))
          } else if (seriesShowAll) {
            setHubFocus('series-all')
          }
        },
        onDown: () => {
          if (moviesPreview.length > 0) {
            setHubFocus('movies')
            setFocusedIndex(0)
          }
        },
        onEnter: () => { void openFullList('movies') },
        onBack: onNavigateToMenu,
      }
    }

    const items = hubFocus === 'series' ? seriesPreview : moviesPreview
    const perRow = hubFocus === 'series' ? seriesPerRow : moviesPerRow

    return {
      ...createGridNavigationHandlers({
        itemCount: items.length,
        itemsPerRow: perRow,
        focusedIndex,
        setFocusedIndex,
        onSelect: (index) => {
          const item = items[index]
          if (item) onSelectItem(item.id, item)
        },
        onLeftEdge: onNavigateToMenu,
        onTopEdge: () => {
          if (hubFocus === 'series') {
            if (seriesShowAll) setHubFocus('series-all')
            return
          }
          if (moviesShowAll) {
            setHubFocus('movies-all')
            return
          }
          if (seriesPreview.length > 0) {
            const col = focusedIndex % moviesPerRow
            const lastRowStart = Math.floor((seriesPreview.length - 1) / seriesPerRow) * seriesPerRow
            setHubFocus('series')
            setFocusedIndex(Math.min(lastRowStart + col, seriesPreview.length - 1))
            return
          }
          if (seriesShowAll) {
            setHubFocus('series-all')
          }
        },
        onBottomEdge: () => {
          if (hubFocus !== 'series') return
          if (moviesShowAll && moviesPreview.length === 0) {
            setHubFocus('movies-all')
            return
          }
          if (moviesPreview.length > 0) {
            const col = focusedIndex % seriesPerRow
            setHubFocus('movies')
            setFocusedIndex(Math.min(col, moviesPreview.length - 1))
          }
        }
      }),
      onRed: openClearDialog,
      onBack: onNavigateToMenu,
    }
  }, [
    hubFocus,
    seriesPreview,
    moviesPreview,
    seriesPerRow,
    moviesPerRow,
    focusedIndex,
    seriesShowAll,
    moviesShowAll,
    onNavigateToMenu,
    onSelectItem,
    openFullList,
    openClearDialog
  ])

  const listHandlers = useMemo(() => {
    if (loadMoreRetryFocused) {
      return {
        onUp: () => {
          if (listItems.length > 0) setLoadMoreRetryFocused(false)
        },
        onLeft: backToHub,
        onBack: backToHub,
        onEnter: () => { void loadMoreList() }
      }
    }
    return {
      ...createGridNavigationHandlers({
        itemCount: listItems.length,
        itemsPerRow: listPerRow,
        focusedIndex,
        setFocusedIndex,
        onSelect: (index) => {
          const item = listItems[index]
          if (item) onSelectItem(item.id, item)
        },
        onLeftEdge: backToHub,
        onBottomEdge: () => {
          if ((loadMoreError || (loadMorePaused && listHasMore)) && !loadingMore) {
            setLoadMoreRetryFocused(true)
          } else if (listHasMore) {
            void loadMoreList()
          }
        }
      }),
      onRed: openClearDialog,
      onBack: () => {
        if (loadingMoreRef.current) {
          cancelLoadMoreScan()
          return
        }
        backToHub()
      },
    }
  }, [
    loadMoreRetryFocused,
    loadMoreError,
    loadMorePaused,
    loadingMore,
    listItems,
    listPerRow,
    focusedIndex,
    onSelectItem,
    backToHub,
    cancelLoadMoreScan,
    listHasMore,
    loadMoreList,
    openClearDialog
  ])

  const canClearSingleEpisode = Boolean(clearTarget?.mediaId && clearTarget?.episodeInfo)
  const clearDialogOptionCount = canClearSingleEpisode ? 3 : 2

  const clearDialogHandlers = useMemo(() => ({
    onLeft: () => setClearFocusIndex(prev => Math.max(0, prev - 1)),
    onUp: () => setClearFocusIndex(prev => Math.max(0, prev - 1)),
    onRight: () => setClearFocusIndex(prev => Math.min(clearDialogOptionCount - 1, prev + 1)),
    onDown: () => setClearFocusIndex(prev => Math.min(clearDialogOptionCount - 1, prev + 1)),
    onBack: closeClearDialog,
    onEnter: () => {
      if (clearFocusIndex === 0) {
        closeClearDialog()
      } else if (canClearSingleEpisode && clearFocusIndex === 1) {
        void executeClearHistory('media')
      } else {
        void executeClearHistory('item')
      }
    }
  }), [clearDialogOptionCount, clearFocusIndex, canClearSingleEpisode, closeClearDialog, executeClearHistory])

  const loadingHandlers = useMemo(() => ({
    onBack: () => {
      if (viewMode === 'hub') {
        onNavigateToMenu()
        return
      }
      if (loadingMoreRef.current) {
        cancelLoadMoreScan()
        return
      }
      backToHub()
    },
    onLeft: onNavigateToMenu
  }), [viewMode, onNavigateToMenu, backToHub, cancelLoadMoreScan])

  const showFullHubError = viewMode === 'hub' && Boolean(hubError) && hubItems.length === 0 && !loading
  const showFullListError = viewMode !== 'hub' && Boolean(listError) && listItems.length === 0 && !loading
  const showEmptyRecoveryError = viewMode !== 'hub' && Boolean(loadMoreError) && listItems.length === 0 && !loading && !loadingMore
  const showEmptyRecoveryLoading = viewMode !== 'hub' && listItems.length === 0 && !loading && loadingMore

  useKeyboardNavigation(
    clearTarget
      ? clearDialogHandlers
      : ((loading || showEmptyRecoveryLoading) ? loadingHandlers : (viewMode === 'hub' ? hubHandlers : listHandlers)),
    isActive && !showFullHubError && !showFullListError && !showEmptyRecoveryError
  )

  useEffect(() => {
    if (viewMode === 'hub' || !listHasMore || loadingMore || loadMoreError || loadMorePaused) return
    if (historyRecoveringRef.current || pendingHistoryRecoveryRef.current) return
    if (autoPrefetchSettledFocusRef.current !== null) {
      if (autoPrefetchSettledFocusRef.current === focusedIndex) return
      autoPrefetchSettledFocusRef.current = null
    }
    const remaining = listItems.length - 1 - focusedIndex
    if (remaining <= listPerRow * 2) void loadMoreList()
  }, [viewMode, listHasMore, loadingMore, loadMoreError, loadMorePaused, listItems.length, focusedIndex, listPerRow, loadMoreList])

  useLayoutEffect(() => {
    if (loadMoreRetryFocused && loadMoreRetryRef.current) {
      scrollElementIntoContainer(containerRef.current, loadMoreRetryRef.current, 24)
    }
  }, [loadMoreRetryFocused, loadMoreError, loadMorePaused])

  const seriesPreviewRef = useRef(seriesPreview)
  seriesPreviewRef.current = seriesPreview
  const moviesPreviewRef = useRef(moviesPreview)
  moviesPreviewRef.current = moviesPreview
  const listItemsRef = useRef(listItems)
  listItemsRef.current = listItems
  const viewModeRef = useRef(viewMode)
  viewModeRef.current = viewMode

  const handleHoverSeries = useCallback((index: number) => {
    if (viewModeRef.current === 'hub') setHubFocus('series')
    setFocusedIndex(index)
  }, [])

  const handleSelectSeries = useCallback((index: number) => {
    const list = viewModeRef.current === 'hub' ? seriesPreviewRef.current : listItemsRef.current
    const item = list[index]
    if (item) onSelectItem(item.id, item)
  }, [onSelectItem])

  const handleHoverMovie = useCallback((index: number) => {
    if (viewModeRef.current === 'hub') setHubFocus('movies')
    setFocusedIndex(index)
  }, [])

  const handleSelectMovie = useCallback((index: number) => {
    const list = viewModeRef.current === 'hub' ? moviesPreviewRef.current : listItemsRef.current
    const item = list[index]
    if (item) onSelectItem(item.id, item)
  }, [onSelectItem])

  const renderSeriesItem = useCallback((item: HistoryItem, index: number, focused: boolean) => (
    <MovieCard
      movie={item}
      index={index}
      focused={focused}
      onHoverIndex={handleHoverSeries}
      onSelectIndex={handleSelectSeries}
      episodeInfo={item.episodeInfo}
    />
  ), [handleHoverSeries, handleSelectSeries])

  const renderMovieItem = useCallback((item: HistoryItem, index: number, focused: boolean) => (
    <MovieCard
      movie={item}
      index={index}
      focused={focused}
      onHoverIndex={handleHoverMovie}
      onSelectIndex={handleSelectMovie}
    />
  ), [handleHoverMovie, handleSelectMovie])

  if (loading) {
    return (
      <div class="category-screen">
        <h1 class="category-title">
          {viewMode === 'hub'
            ? t.menuHistory
            : `${t.menuHistory} · ${viewMode === 'series' ? t.categorySeries : t.categoryMovies}`}
        </h1>
        {viewMode !== 'hub' && scanProgress && (
          <div class="category-loading-more" role="status">
            {t.loadingMore} ({scanProgress.fetched}/{scanProgress.total})
          </div>
        )}
        <LoadingState />
      </div>
    )
  }

  const clearDialog = clearTarget ? (
    <div class="history-dialog-overlay" role="dialog" aria-modal="true" aria-label={t.clearHistory}>
      <div class="history-dialog">
        <h2 class="history-dialog-title">{t.clearHistory}</h2>
        <p class="history-dialog-message">
          {t.clearHistoryConfirm.replace('{title}', clearTarget.title)}
        </p>
        <div class="history-dialog-buttons">
          <button
            type="button"
            class={`history-dialog-button ${clearFocusIndex === 0 ? 'focused' : ''}`}
            disabled={actionLoading}
            onMouseEnter={() => setClearFocusIndex(0)}
            onClick={closeClearDialog}
          >
            {t.cancel}
          </button>
          {canClearSingleEpisode && (
            <button
              type="button"
              class={`history-dialog-button history-dialog-button-danger ${clearFocusIndex === 1 ? 'focused' : ''}`}
              disabled={actionLoading}
              onMouseEnter={() => setClearFocusIndex(1)}
              onClick={() => { void executeClearHistory('media') }}
            >
              {t.clearHistoryMedia}
            </button>
          )}
          <button
            type="button"
            class={`history-dialog-button history-dialog-button-danger ${clearFocusIndex === (canClearSingleEpisode ? 2 : 1) ? 'focused' : ''}`}
            disabled={actionLoading}
            onMouseEnter={() => setClearFocusIndex(canClearSingleEpisode ? 2 : 1)}
            onClick={() => { void executeClearHistory('item') }}
          >
            {canClearSingleEpisode ? t.clearHistoryAll : t.clearHistory}
          </button>
        </div>
      </div>
    </div>
  ) : null

  if (viewMode !== 'hub') {
    if (showFullListError || showEmptyRecoveryError) {
      return (
        <div class="category-screen" ref={containerRef}>
          <h1 class="category-title">
            {t.menuHistory} · {viewMode === 'series' ? t.categorySeries : t.categoryMovies}
          </h1>
          <ErrorState
            message={(showFullListError ? listError : loadMoreError) || t.errorLoading}
            onRetry={() => {
              if (showFullListError) {
                void openFullList(viewMode)
              } else {
                void loadMoreList()
              }
            }}
            onBack={backToHub}
            onNavigateToMenu={onNavigateToMenu}
            isActive={isActive}
          />
          {clearDialog}
        </div>
      )
    }

    if (showEmptyRecoveryLoading) {
      return (
        <div class="category-screen" ref={containerRef}>
          <h1 class="category-title">
            {t.menuHistory} · {viewMode === 'series' ? t.categorySeries : t.categoryMovies}
          </h1>
          {scanProgress && (
            <div class="category-loading-more" role="status">
              {t.loadingMore} ({scanProgress.fetched}/{scanProgress.total})
            </div>
          )}
          <LoadingState />
          {clearDialog}
        </div>
      )
    }

    return (
      <div class="category-screen" ref={containerRef}>
        <h1 class="category-title">
          {t.menuHistory} · {viewMode === 'series' ? t.categorySeries : t.categoryMovies}
        </h1>
        {loadingMore && scanProgress && (
          <div class="category-loading-more" role="status">
            {t.loadingMore} ({scanProgress.fetched}/{scanProgress.total})
          </div>
        )}
        <VirtualGrid
          items={listItems}
          focusedIndex={loadMoreRetryFocused ? -1 : focusedIndex}
          itemsPerRow={listPerRow}
          renderItem={viewMode === 'series' ? renderSeriesItem : renderMovieItem}
          getItemKey={(item) => item.id}
          containerClass={`category-grid ${viewMode === 'series' ? 'history-series-grid' : 'history-movies-grid'}`}
          cardWidth={listCardWidth}
          emptyMessage={listHasMore && loadMorePaused ? undefined : t.errorNoItems}
          scrollContainerRef={containerRef}
          scrollToFocused={!loadMoreRetryFocused}
        />
        {loadingMore && <div class="category-loading-more">{t.loadingMore}</div>}
        {loadMoreError && !loadingMore && (
          <div class="category-load-more-error" role="alert">
            <span class="error-message">{loadMoreError}</span>
            <button
              ref={loadMoreRetryRef}
              type="button"
              class={`error-retry-button ${loadMoreRetryFocused ? 'focused' : ''}`}
              onMouseEnter={() => setLoadMoreRetryFocused(true)}
              onClick={() => { void loadMoreList() }}
            >
              {t.retry}
            </button>
          </div>
        )}
        {!loadMoreError && loadMorePaused && listHasMore && !loadingMore && (
          <div class="category-load-more-error">
            <button
              ref={loadMoreRetryRef}
              type="button"
              class={`error-retry-button ${loadMoreRetryFocused ? 'focused' : ''}`}
              onMouseEnter={() => setLoadMoreRetryFocused(true)}
              onClick={() => { void loadMoreList() }}
            >
              {t.loadMore}
            </button>
          </div>
        )}
        {clearDialog}
      </div>
    )
  }

  if (showFullHubError) {
    return (
      <div class="category-screen" ref={containerRef}>
        <h1 class="category-title">{t.menuHistory}</h1>
        <ErrorState
          message={hubError || t.errorLoading}
          onRetry={retryHub}
          onBack={onNavigateToMenu}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  return (
    <div class="category-screen" ref={containerRef}>
      <h1 class="category-title">{t.menuHistory}</h1>

      {showSeriesSection && (
        <section class="history-section">
          <div class="history-section-header">
            <h2 class="history-section-title">{t.categorySeries}</h2>
            {seriesShowAll && (
              <button
                ref={seriesAllRef}
                type="button"
                class={`history-see-all ${hubFocus === 'series-all' ? 'focused' : ''}`}
                onMouseEnter={() => setHubFocus('series-all')}
                onClick={() => { void openFullList('series') }}
              >
                {t.seeAll}
              </button>
            )}
          </div>
          {seriesPreview.length > 0 && (
            <VirtualGrid
              items={seriesPreview}
              focusedIndex={hubFocus === 'series' ? focusedIndex : -1}
              itemsPerRow={seriesPerRow}
              renderItem={renderSeriesItem}
              getItemKey={(item) => item.id}
              containerClass="category-grid history-series-grid"
              cardWidth={seriesCardWidth}
              scrollContainerRef={containerRef}
              scrollToFocused={hubFocus === 'series'}
              compensateScroll={hubFocus === 'series' || (hubFocus !== 'movies' && moviesPreview.length === 0)}
            />
          )}
        </section>
      )}

      {showMoviesSection && (
        <section class="history-section">
          <div class="history-section-header">
            <h2 class="history-section-title">{t.categoryMovies}</h2>
            {moviesShowAll && (
              <button
                ref={moviesAllRef}
                type="button"
                class={`history-see-all ${hubFocus === 'movies-all' ? 'focused' : ''}`}
                onMouseEnter={() => setHubFocus('movies-all')}
                onClick={() => { void openFullList('movies') }}
              >
                {t.seeAll}
              </button>
            )}
          </div>
          {moviesPreview.length > 0 && (
            <VirtualGrid
              items={moviesPreview}
              focusedIndex={hubFocus === 'movies' ? focusedIndex : -1}
              itemsPerRow={moviesPerRow}
              renderItem={renderMovieItem}
              getItemKey={(item) => item.id}
              containerClass="category-grid history-movies-grid"
              cardWidth={moviesCardWidth}
              scrollContainerRef={containerRef}
              scrollToFocused={hubFocus === 'movies'}
              compensateScroll={hubFocus === 'movies'}
            />
          )}
        </section>
      )}

      {hubStops.length === 0 && (
        <div class="category-empty">{t.errorNoItems}</div>
      )}
      {clearDialog}
    </div>
  )
}
