import { useState, useEffect, useRef, useMemo, useCallback } from 'preact/hooks'
import { getItems, getFreshItems, getWatching, monthAgoUnix, MovieItem, ItemsParams } from '../api/kinopub'
import { getLocalSettings } from '../storage'
import { MovieRow } from '../components/MovieRow'
import { useKeyboardNavigation, useScrollToFocused, useWheelScroll } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import { Translations } from '../i18n/translations'
import '../styles/main.css'

interface MainScreenProps {
  onBack: () => void
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
  initialFocusRow?: number
  initialFocusCol?: number
  onFocusChange?: (row: number, col: number) => void
}

type FeedSource = 'items' | 'fresh'

interface ContentRow {
  id: string
  titleKey: keyof Translations
  params?: ItemsParams
  feed?: FeedSource
  isWatching?: boolean
  items: MovieItem[]
  loading: boolean
  loadingMore: boolean
  failed?: boolean
  page: number
  hasMore: boolean
}

interface RowConfig {
  id: string
  titleKey: keyof Translations
  params?: ItemsParams
  feed?: FeedSource
  isWatching?: boolean
}

const HOME_PER_PAGE = 20
const PRIORITY_ROW_COUNT = 4
const DEFAULT_ROW_HEIGHT = 445

function isRenderableRow(row: ContentRow): boolean {
  return row.loading || row.items.length > 0
}

function computeMountedRowIndices(
  rows: ContentRow[],
  focusedRow: number,
  rowHeights: Record<number, number>,
  verticalScroll: { top: number; height: number; hasLayout: boolean }
): Set<number> {
  const mounted = new Set<number>()
  if (rows.length === 0) return mounted

  const safeFocus = Math.max(0, Math.min(focusedRow, rows.length - 1))
  mounted.add(safeFocus)

  const prevNonEmpty: number[] = []
  for (let i = safeFocus - 1; i >= 0; i -= 1) {
    if (isRenderableRow(rows[i])) {
      prevNonEmpty.push(i)
      if (prevNonEmpty.length >= 2) break
    }
  }
  const nextNonEmpty: number[] = []
  for (let i = safeFocus + 1; i < rows.length; i += 1) {
    if (isRenderableRow(rows[i])) {
      nextNonEmpty.push(i)
      if (nextNonEmpty.length >= 2) break
    }
  }

  const aboveQuota = nextNonEmpty.length === 0 ? 2 : 1
  const belowQuota = prevNonEmpty.length === 0 ? 2 : 1
  for (let i = 0; i < Math.min(aboveQuota, prevNonEmpty.length); i += 1) {
    mounted.add(prevNonEmpty[i])
  }
  for (let i = 0; i < Math.min(belowQuota, nextNonEmpty.length); i += 1) {
    mounted.add(nextNonEmpty[i])
  }

  if (verticalScroll.hasLayout) {
    const viewTop = verticalScroll.top - DEFAULT_ROW_HEIGHT
    const viewBottom = verticalScroll.top + verticalScroll.height + DEFAULT_ROW_HEIGHT
    let y = 0
    for (let i = 0; i < rows.length; i += 1) {
      const h = isRenderableRow(rows[i]) ? (rowHeights[i] || DEFAULT_ROW_HEIGHT) : 0
      if (h > 0 && y + h >= viewTop && y <= viewBottom) {
        mounted.add(i)
      }
      y += h
    }
  }

  return mounted
}

function createHomeRowConfigs(): RowConfig[] {
  const lastMonth = monthAgoUnix()

  return [
    { id: 'watching', titleKey: 'categoryContinueWatching', isWatching: true },
    {
      id: 'popular-movies',
      titleKey: 'popularMovies',
      params: {
        type: 'movie',
        sort: 'views-',
        page: 0,
        perpage: HOME_PER_PAGE,
        conditions: [`created>=${lastMonth}`]
      }
    },
    {
      id: 'fresh-movies',
      titleKey: 'freshMovies',
      feed: 'fresh',
      params: { type: 'movie', page: 0, perpage: HOME_PER_PAGE }
    },
    {
      id: 'popular-series',
      titleKey: 'popularSeries',
      params: { type: 'serial', sort: 'watchers-', page: 0, perpage: HOME_PER_PAGE }
    },
    {
      id: 'fresh-series',
      titleKey: 'freshSeries',
      feed: 'fresh',
      params: { type: 'serial', page: 0, perpage: HOME_PER_PAGE }
    },
    {
      id: 'new-concerts',
      titleKey: 'newConcerts',
      params: { type: 'concert', sort: 'created-', page: 0, perpage: HOME_PER_PAGE }
    },
    {
      id: 'new-docs',
      titleKey: 'newDocs',
      params: { type: 'documovie', sort: 'created-', page: 0, perpage: HOME_PER_PAGE }
    },
    {
      id: 'new-docuseries',
      titleKey: 'newDocuseries',
      params: { type: 'docuserial', sort: 'created-', page: 0, perpage: HOME_PER_PAGE }
    },
    {
      id: 'new-tvshows',
      titleKey: 'newTvShows',
      params: { type: 'tvshow', sort: 'created-', page: 0, perpage: HOME_PER_PAGE }
    },
  ]
}

export function MainScreen({
  onBack,
  onSelectItem,
  onNavigateToMenu,
  isActive,
  initialFocusRow = 0,
  initialFocusCol = 0,
  onFocusChange
}: MainScreenProps) {
  const { t } = useI18n()
  const [rowConfigs] = useState<RowConfig[]>(() => {
    const configs = createHomeRowConfigs()
    return getLocalSettings().showContinueWatching
      ? configs
      : configs.filter(config => !config.isWatching)
  })
  const [rows, setRows] = useState<ContentRow[]>(() =>
    rowConfigs.map(config => ({
      ...config,
      items: [],
      loading: true,
      loadingMore: false,
      failed: false,
      page: config.params?.page ?? 0,
      hasMore: !config.isWatching
    }))
  )
  const clampedInitialRow = Math.min(Math.max(0, initialFocusRow), Math.max(0, rowConfigs.length - 1))
  const clampedInitialCol = Math.max(0, initialFocusCol)
  const [retryToken, setRetryToken] = useState(0)
  const [focusedRow, setFocusedRow] = useState(clampedInitialRow)
  const [focusedCol, setFocusedCol] = useState(clampedInitialCol)
  /** Pointer hover must not auto-scroll (webOS edge cascade); keyboard/D-pad may. */
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const rowsContainerRef = useRef<HTMLDivElement>(null)
  const rowHeightsRef = useRef<Record<number, number>>({})
  const [verticalScroll, setVerticalScroll] = useState({ top: 0, height: 1080, hasLayout: false })
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const focusedRowRef = useRef(clampedInitialRow)
  focusedRowRef.current = focusedRow
  /** Last focused column per row, so Up/Down returns to where the user was in that row. */
  const rowColMemory = useRef<Record<number, number>>({ [clampedInitialRow]: clampedInitialCol })
  const onFocusChangeRef = useRef(onFocusChange)
  onFocusChangeRef.current = onFocusChange
  const loadingMoreRef = useRef<Record<string, boolean>>({})
  const loadGenRef = useRef(0)

  useEffect(() => {
    rowColMemory.current[focusedRow] = focusedCol
  }, [focusedRow, focusedCol])

  useEffect(() => {
    onFocusChangeRef.current?.(focusedRow, focusedCol)
  }, [focusedRow, focusedCol])

  useEffect(() => {
    const gen = ++loadGenRef.current
    loadingMoreRef.current = {}
    let cancelled = false
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null

    async function loadRow(index: number) {
      const config = rowConfigs[index]
      try {
        let items: MovieItem[]
        let hasMore = false
        let watchingEnrichment: Promise<MovieItem[]> | null = null
        if (config.isWatching) {
          // Paint the row after the two lightweight watching requests. Missing
          // ratings/quality are filled in the background with bounded fan-out.
          const signalOpt = abortController ? { signal: abortController.signal } : {}
          items = await getWatching({ enrich: false, ...signalOpt })
          if (cancelled || abortController?.signal.aborted) return
          watchingEnrichment = getWatching({ concurrency: 3, ...signalOpt })
          hasMore = false
        } else if (config.feed === 'fresh') {
          const page = config.params?.page ?? 0
          const response = await getFreshItems(config.params?.type, config.params?.perpage ?? HOME_PER_PAGE, page)
          items = response.items
          hasMore = page + 1 < response.pagination.total
        } else {
          const response = await getItems(config.params!)
          items = response.items
          const page = config.params?.page ?? 0
          hasMore = page + 1 < response.pagination.total
        }
        if (cancelled) return
        setRows(prev => prev.map((row, i) =>
          i === index ? { ...row, items, loading: false, failed: false, hasMore, page: config.params?.page ?? 0 } : row
        ))

        if (watchingEnrichment) {
          void watchingEnrichment.then(enrichedItems => {
            if (cancelled || abortController?.signal.aborted) return
            setRows(prev => prev.map((row, i) =>
              i === index ? { ...row, items: enrichedItems } : row
            ))
          }).catch(err => {
            if (cancelled || abortController?.signal.aborted) return
            if (import.meta.env.DEV) console.error('Failed to enrich continue watching:', err)
          })
        }
      } catch (err) {
        if (import.meta.env.DEV) console.error(`Failed to load ${config.titleKey}:`, err)
        if (cancelled) return
        setRows(prev => prev.map((row, i) =>
          i === index ? { ...row, loading: false, failed: true, hasMore: false } : row
        ))
      }
    }

    async function loadQueue(indices: number[], limit: number) {
      const pending = [...indices]
      async function worker() {
        while (!cancelled && pending.length > 0) {
          // Pick the remaining shelf closest to current focus when user scrolls down early.
          let bestPos = 0
          let bestDist = Math.abs(pending[0] - focusedRowRef.current)
          for (let i = 1; i < pending.length; i += 1) {
            const dist = Math.abs(pending[i] - focusedRowRef.current)
            if (dist < bestDist) {
              bestDist = dist
              bestPos = i
            }
          }
          const [index] = pending.splice(bestPos, 1)
          await loadRow(index)
        }
      }
      const workers = Array.from({ length: Math.min(limit, pending.length) }, () => worker())
      await Promise.all(workers)
    }

    async function loadPrioritizedRows() {
      const priorityCount = Math.min(PRIORITY_ROW_COUNT, rowConfigs.length)
      const priorityIndices = Array.from({ length: priorityCount }, (_, i) => i)
      const deferredIndices = Array.from({ length: rowConfigs.length - priorityCount }, (_, i) => i + priorityCount)
      await loadQueue(priorityIndices, 2)
      if (!cancelled && deferredIndices.length > 0) {
        await loadQueue(deferredIndices, 2)
      }
    }

    void loadPrioritizedRows()
    return () => {
      cancelled = true
      abortController?.abort()
      if (loadGenRef.current === gen) {
        loadGenRef.current += 1
      }
    }
  }, [rowConfigs, retryToken])

  const handleRetry = useCallback(() => {
    setRows(rowConfigs.map(config => ({
      ...config,
      items: [],
      loading: true,
      loadingMore: false,
      failed: false,
      page: config.params?.page ?? 0,
      hasMore: !config.isWatching
    })))
    setFocusedRow(0)
    setFocusedCol(0)
    setRetryToken(prev => prev + 1)
  }, [rowConfigs])

  useEffect(() => {
    if (rows.length > 0 && focusedRow >= rows.length) {
      const clampedRow = rows.length - 1
      const targetLen = rows[clampedRow]?.items.length || 0
      setFocusedRow(clampedRow)
      setFocusedCol(Math.min(rowColMemory.current[clampedRow] ?? 0, Math.max(0, targetLen - 1)))
      return
    }
    const current = rows[focusedRow]
    if (!current || current.loading) return
    if (current.items.length > 0) {
      if (focusedCol >= current.items.length) {
        setFocusedCol(current.items.length - 1)
      }
      return
    }

    let targetRow = -1
    for (let i = focusedRow + 1; i < rows.length; i += 1) {
      if (rows[i].loading || rows[i].items.length > 0) {
        targetRow = i
        break
      }
    }
    if (targetRow < 0) {
      for (let i = focusedRow - 1; i >= 0; i -= 1) {
        if (rows[i].loading || rows[i].items.length > 0) {
          targetRow = i
          break
        }
      }
    }
    if (targetRow >= 0 && targetRow !== focusedRow) {
      const targetLen = rows[targetRow].items.length
      const rememberedCol = rowColMemory.current[targetRow] ?? 0
      setFocusedRow(targetRow)
      setFocusedCol(Math.min(rememberedCol, Math.max(0, targetLen - 1)))
    }
  }, [rows, focusedRow, focusedCol])

  const loadMoreForRow = useCallback(async (rowIndex: number) => {
    const row = rows[rowIndex]
    if (!row || row.isWatching || row.loading || row.items.length === 0 || !row.hasMore || row.loadingMore) return
    if (loadingMoreRef.current[row.id]) return
    const gen = loadGenRef.current
    loadingMoreRef.current[row.id] = true

    const nextPage = row.page + 1
    setRows(prev => prev.map((r, i) => i === rowIndex ? { ...r, loadingMore: true } : r))

    try {
      let response
      if (row.feed === 'fresh') {
        response = await getFreshItems(row.params?.type, row.params?.perpage ?? HOME_PER_PAGE, nextPage)
      } else {
        response = await getItems({ ...row.params!, page: nextPage })
      }
      if (loadGenRef.current !== gen) return
      setRows(prev => prev.map((r, i) => {
        if (i !== rowIndex) return r
        const seen = new Set(r.items.map(item => item.id))
        const appended = response.items.filter(item => !seen.has(item.id))
        return {
          ...r,
          items: [...r.items, ...appended],
          page: nextPage,
          hasMore: nextPage + 1 < response.pagination.total,
          loadingMore: false
        }
      }))
    } catch (err) {
      if (loadGenRef.current !== gen) return
      if (import.meta.env.DEV) console.error(`Failed to load more ${row.titleKey}:`, err)
      setRows(prev => prev.map((r, i) => i === rowIndex ? { ...r, loadingMore: false, hasMore: false } : r))
    } finally {
      if (loadGenRef.current === gen) {
        loadingMoreRef.current[row.id] = false
      }
    }
  }, [rows])

  const focusByKeyboard = useCallback((update: () => void) => {
    setScrollWithFocus(true)
    update()
  }, [])

  const handleSelectRow = useCallback((rowIndex: number, colIndex: number) => {
    setScrollWithFocus(false)
    setFocusedRow(rowIndex)
    setFocusedCol(colIndex)
  }, [])

  const handleActivateRow = useCallback((rowIndex: number, colIndex: number) => {
    setScrollWithFocus(false)
    setFocusedRow(rowIndex)
    setFocusedCol(colIndex)
    const movie = rowsRef.current[rowIndex]?.items[colIndex]
    if (movie) onSelectItem(movie.id, movie)
  }, [onSelectItem])

  const handlers = useMemo(() => {
    const currentRow = rows[focusedRow]
    const itemCount = currentRow?.items.length || 0
    const maxCol = Math.max(0, itemCount - 1)

    return {
      onLeft: () => {
        if (focusedCol > 0) {
          focusByKeyboard(() => setFocusedCol(prev => prev - 1))
        } else {
          onNavigateToMenu()
        }
      },
      onRight: () => {
        if (!currentRow || currentRow.loading || itemCount === 0) return
        if (focusedCol < maxCol) {
          focusByKeyboard(() => setFocusedCol(prev => prev + 1))
          if (currentRow.hasMore && focusedCol >= itemCount - 3) {
            loadMoreForRow(focusedRow)
          }
        } else if (currentRow.hasMore) {
          loadMoreForRow(focusedRow)
        }
      },
      onUp: () => {
        for (let newRow = focusedRow - 1; newRow >= 0; newRow -= 1) {
          if (rows[newRow].loading || rows[newRow].items.length > 0) {
            focusByKeyboard(() => {
              const newRowItemCount = rows[newRow]?.items.length || 0
              const rememberedCol = rowColMemory.current[newRow] ?? 0
              setFocusedRow(newRow)
              setFocusedCol(Math.min(rememberedCol, Math.max(0, newRowItemCount - 1)))
            })
            break
          }
        }
      },
      onDown: () => {
        for (let newRow = focusedRow + 1; newRow < rows.length; newRow += 1) {
          if (rows[newRow].loading || rows[newRow].items.length > 0) {
            focusByKeyboard(() => {
              const newRowItemCount = rows[newRow]?.items.length || 0
              const rememberedCol = rowColMemory.current[newRow] ?? 0
              setFocusedRow(newRow)
              setFocusedCol(Math.min(rememberedCol, Math.max(0, newRowItemCount - 1)))
            })
            break
          }
        }
      },
      onEnter: () => {
        const movie = currentRow?.items[focusedCol]
        if (movie) {
          onSelectItem(movie.id, movie)
        }
      },
      onBack
    }
  }, [focusedRow, focusedCol, rows, onBack, onSelectItem, onNavigateToMenu, focusByKeyboard, loadMoreForRow])

  const anyReady = rows.some(row => !row.loading)
  const allDone = rows.every(row => !row.loading)
  const allEmpty = allDone && rows.every(row => row.items.length === 0)
  const anyFailed = rows.some(row => row.failed)

  useEffect(() => {
    const el = rowsContainerRef.current
    if (!el || !anyReady || allEmpty) return

    let frame = 0
    const sync = () => {
      frame = 0
      const top = el.scrollTop
      const height = el.clientHeight || 1080
      const hasLayout = el.clientHeight > 0 && el.scrollHeight > el.clientHeight
      setVerticalScroll(prev => (
        prev.top === top && prev.height === height && prev.hasLayout === hasLayout
          ? prev
          : { top, height, hasLayout }
      ))
    }

    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(sync)
    }

    sync()
    el.addEventListener('scroll', onScroll)
    window.addEventListener('resize', onScroll)
    window.addEventListener('kpuppy-content-resize', onScroll)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('kpuppy-content-resize', onScroll)
    }
  }, [anyReady, allEmpty, rows.length])

  const mountedRowIndices = useMemo(
    () => computeMountedRowIndices(rows, focusedRow, rowHeightsRef.current, verticalScroll),
    [rows, focusedRow, verticalScroll]
  )

  useEffect(() => {
    const container = rowsContainerRef.current
    if (!container || !anyReady || allEmpty) return
    const nodes = container.querySelectorAll('[data-row]')
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i] as HTMLElement
      if (node.classList.contains('movie-row-placeholder')) continue
      const idx = Number(node.getAttribute('data-row'))
      if (!Number.isFinite(idx)) continue
      const h = node.getBoundingClientRect().height
      if (h > 0) {
        rowHeightsRef.current[idx] = Math.round(h)
      }
    }
  }, [rows, mountedRowIndices, anyReady, allEmpty])

  useKeyboardNavigation(handlers, isActive && !allEmpty)

  useScrollToFocused({
    containerRef: rowsContainerRef,
    focusedIndex: focusedRow,
    itemSelector: '[data-row]',
    itemCount: anyReady && !allEmpty ? rows.length : 0,
    enabled: scrollWithFocus && anyReady && !allEmpty
  })

  useWheelScroll({
    containerRef: rowsContainerRef,
    direction: 'vertical',
    enabled: anyReady && !allEmpty
  })

  if (!anyReady) {
    return (
      <div class="main-screen">
        <LoadingState message={t.loadingContent} />
      </div>
    )
  }

  if (allEmpty) {
    return (
      <div class="main-screen">
        <ErrorState
          message={anyFailed ? t.errorLoading : t.errorNoItems}
          onRetry={handleRetry}
          onBack={onBack}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  return (
    <div class="main-screen">
      <div class="rows-container" ref={rowsContainerRef}>
        {rows.map((row, rowIndex) => {
          const mounted = mountedRowIndices.has(rowIndex)
          if (!mounted) {
            if (!row.loading && row.items.length === 0) {
              return <div key={row.id} data-row={rowIndex} />
            }
            const placeholderHeight = rowHeightsRef.current[rowIndex] || DEFAULT_ROW_HEIGHT
            return (
              <div
                key={row.id}
                data-row={rowIndex}
                class="movie-row-placeholder"
                style={{ height: `${placeholderHeight}px` }}
                aria-hidden="true"
              />
            )
          }
          return (
            <div key={row.id} data-row={rowIndex}>
              <MovieRow
                title={t[row.titleKey]}
                movies={row.items}
                loading={row.loading}
                rowIndex={rowIndex}
                focusedIndex={rowIndex === focusedRow ? focusedCol : null}
                rememberedCol={rowColMemory.current[rowIndex] ?? 0}
                scrollToFocused={scrollWithFocus && rowIndex === focusedRow}
                onSelectRow={handleSelectRow}
                onActivateRow={handleActivateRow}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
