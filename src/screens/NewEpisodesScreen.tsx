import { useState, useEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { getWatchingSerials, enrichMovieItemsMeta, WatchingItem, MovieItem } from '../api/kinopub'
import { MovieCard } from '../components/MovieCard'
import { GridScreen } from '../components/GridScreen'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { useI18n } from '../i18n'
import '../styles/category.css'

interface NewEpisodesScreenProps {
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
}

function watchingToMovieItem(item: WatchingItem): MovieItem {
  return {
    id: item.id,
    title: item.title,
    type: item.type,
    posters: item.posters,
    year: item.year,
    plot: '',
    rating: 0,
    imdbRating: 0,
    kinopoiskRating: 0,
    ratingPercentage: 0,
    quality: 0,
    views: 0
  }
}

/** «Я смотрю» — serials with new/unwatched episodes from /v1/watching/serials */
export function NewEpisodesScreen({ onSelectItem, onNavigateToMenu, isActive }: NewEpisodesScreenProps) {
  const { t } = useI18n()
  const [items, setItems] = useState<WatchingItem[]>([])
  const [cardMeta, setCardMeta] = useState<Map<number, MovieItem>>(new Map())
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const [focusedIndex, setFocusedIndex] = useState(0)
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const containerRef = useRef<HTMLDivElement>(null)
  const { itemsPerRow, cardWidth } = useGridLayout('.category-grid', 240, [items.length])

  const handleRetry = useCallback(() => {
    setLoadError(null)
    setRetryToken(prev => prev + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    const enrichAbort = typeof AbortController !== 'undefined' ? new AbortController() : null
    async function loadWatching() {
      setLoading(true)
      setLoadError(null)
      try {
        const data = await getWatchingSerials()
        if (cancelled) return
        const list = data.filter(item => item.new > 0)
        setItems(list)
        setLoadError(null)
        void enrichMovieItemsMeta(list.map(watchingToMovieItem), 3, {
          signal: enrichAbort ? enrichAbort.signal : undefined,
          isActive: () => !cancelled
        })
          .then(enriched => {
            if (!cancelled) setCardMeta(new Map(enriched.map(item => [item.id, item])))
          })
          .catch(err => {
            if (import.meta.env.DEV) console.error('Failed to enrich watching list:', err)
          })
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load watching list:', err)
        if (!cancelled) {
          setItems([])
          setLoadError(t.errorLoading)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    loadWatching()
    return () => {
      cancelled = true
      enrichAbort?.abort()
    }
  }, [retryToken, t.errorLoading])

  const handlers = useMemo(() => ({
    ...createGridNavigationHandlers({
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
          onSelectItem(item.id, cardMeta.get(item.id) || watchingToMovieItem(item))
        }
      },
      onLeftEdge: onNavigateToMenu
    }),
    onBack: onNavigateToMenu
  }), [items, focusedIndex, onNavigateToMenu, onSelectItem, itemsPerRow, cardMeta])

  const loadingHandlers = useMemo(() => ({
    onLeft: onNavigateToMenu,
    onBack: onNavigateToMenu
  }), [onNavigateToMenu])

  const showFullError = Boolean(loadError) && items.length === 0 && !loading

  useKeyboardNavigation(loading ? loadingHandlers : handlers, isActive && !showFullError)

  const baseMoviesById = useMemo(() => {
    const map = new Map<number, MovieItem>()
    for (const item of items) {
      map.set(item.id, watchingToMovieItem(item))
    }
    return map
  }, [items])

  const baseMoviesByIdRef = useRef(baseMoviesById)
  baseMoviesByIdRef.current = baseMoviesById
  const itemsRef = useRef(items)
  itemsRef.current = items
  const cardMetaRef = useRef(cardMeta)
  cardMetaRef.current = cardMeta

  const handleHoverIndex = useCallback((index: number) => {
    setScrollWithFocus(false)
    setFocusedIndex(index)
  }, [])

  const handleSelectIndex = useCallback((index: number) => {
    const item = itemsRef.current[index]
    if (!item) return
    const movie = cardMetaRef.current.get(item.id) || baseMoviesByIdRef.current.get(item.id) || watchingToMovieItem(item)
    onSelectItem(item.id, movie)
  }, [onSelectItem])

  const getItemKey = useCallback((item: WatchingItem) => item.id, [])

  const renderItem = useCallback((item: WatchingItem, index: number, focused: boolean) => {
    const newEpisodes = item.new || 0
    const badge = newEpisodes > 0
      ? `${newEpisodes} ${t.newEpisodesCount}`
      : undefined
    const movie = cardMeta.get(item.id) || baseMoviesById.get(item.id) || watchingToMovieItem(item)
    return (
      <MovieCard
        movie={movie}
        index={index}
        focused={focused}
        onHoverIndex={handleHoverIndex}
        onSelectIndex={handleSelectIndex}
        badge={badge}
      />
    )
  }, [handleHoverIndex, handleSelectIndex, t.newEpisodesCount, cardMeta, baseMoviesById])

  return (
    <GridScreen
      title={t.menuWatching}
      loading={loading}
      items={items}
      focusedIndex={focusedIndex}
      itemsPerRow={itemsPerRow}
      scrollToFocused={scrollWithFocus}
      renderItem={renderItem}
      getItemKey={getItemKey}
      emptyMessage={t.errorNoItems}
      error={loadError}
      onRetry={handleRetry}
      onErrorBack={onNavigateToMenu}
      onNavigateToMenu={onNavigateToMenu}
      errorActive={isActive && showFullError}
      containerRef={containerRef}
      cardWidth={cardWidth}
    />
  )
}
