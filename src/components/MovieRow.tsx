import { memo } from 'preact/compat'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { MovieItem } from '../api/kinopub'
import { MovieCard } from './MovieCard'
import { useScrollToFocused, useWheelScroll } from '../hooks'

const DEFAULT_CARD_WIDTH = 240
const DEFAULT_CARD_GAP = 22
const DEFAULT_CARD_STEP = DEFAULT_CARD_WIDTH + DEFAULT_CARD_GAP
const DEFAULT_VIEWPORT_WIDTH = 1740
const HORIZONTAL_BUFFER = 2

interface EpisodeInfo {
  season: number
  episode: number
  title: string
  thumbnail?: string
}

interface MovieWithEpisode extends MovieItem {
  episodeInfo?: EpisodeInfo
}

interface MovieRowProps {
  title: string
  movies: MovieWithEpisode[]
  loading?: boolean
  focusedIndex: number | null
  /** Last remembered focused column for this row (used when remounted unfocused). */
  rememberedCol?: number
  rowIndex?: number
  /** Auto-scroll row to focused card (keyboard/D-pad only; not pointer hover). */
  scrollToFocused?: boolean
  onSelect?: (index: number) => void
  onActivate?: (index: number) => void
  onSelectRow?: (rowIndex: number, colIndex: number) => void
  onActivateRow?: (rowIndex: number, colIndex: number) => void
}

export const MovieRow = memo(function MovieRow({
  title,
  movies,
  loading,
  focusedIndex,
  rememberedCol = 0,
  rowIndex,
  scrollToFocused = true,
  onSelect,
  onActivate,
  onSelectRow,
  onActivateRow
}: MovieRowProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const [scrollMetrics, setScrollMetrics] = useState({ left: 0, width: DEFAULT_VIEWPORT_WIDTH })
  const [cardStep, setCardStep] = useState(DEFAULT_CARD_STEP)
  const [cardGap, setCardGap] = useState(DEFAULT_CARD_GAP)
  const restoredScrollRef = useRef(false)

  useEffect(() => {
    const el = gridRef.current
    if (!el) return

    let frame = 0
    const sync = () => {
      frame = 0
      const left = el.scrollLeft
      const width = el.clientWidth || DEFAULT_VIEWPORT_WIDTH
      setScrollMetrics(prev => (prev.left === left && prev.width === width ? prev : { left, width }))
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
  }, [loading, movies.length])

  useEffect(() => {
    const el = gridRef.current
    if (!el || movies.length === 0) return
    const first = el.querySelector('.movie-card') as HTMLElement | null
    if (!first) return
    const rect = first.getBoundingClientRect()
    if (rect.width <= 0) return
    const style = window.getComputedStyle(first)
    const gap = parseFloat(style.marginRight) || DEFAULT_CARD_GAP
    const step = Math.round(rect.width + gap)
    if (step > 0 && Math.abs(step - cardStep) > 1) {
      setCardStep(step)
      setCardGap(Math.round(gap))
    }
  }, [movies.length, cardStep])

  useLayoutEffect(() => {
    if (restoredScrollRef.current || loading || movies.length === 0) return
    const el = gridRef.current
    if (!el) return
    restoredScrollRef.current = true
    if (focusedIndex === null && rememberedCol > 0 && el.clientWidth > 0) {
      const clampedCol = Math.min(rememberedCol, movies.length - 1)
      const cardWidth = Math.max(1, cardStep - cardGap)
      const targetLeft = Math.max(0, clampedCol * cardStep - (el.clientWidth - cardWidth) / 2)
      el.scrollLeft = targetLeft
      setScrollMetrics({ left: el.scrollLeft, width: el.clientWidth })
    }
  }, [loading, movies.length, focusedIndex, rememberedCol, cardStep, cardGap])

  useScrollToFocused({
    containerRef: gridRef,
    focusedIndex,
    itemSelector: ':scope > *',
    indexAttribute: 'data-card-index',
    direction: 'horizontal',
    itemCount: movies.length,
    enabled: scrollToFocused
  })

  useWheelScroll({
    containerRef: gridRef,
    direction: 'horizontal'
  })

  const handleHoverIndex = useCallback((index: number) => {
    if (onSelectRow && rowIndex !== undefined) {
      onSelectRow(rowIndex, index)
    } else {
      onSelect?.(index)
    }
  }, [onSelectRow, rowIndex, onSelect])

  const handleSelectIndex = useCallback((index: number) => {
    if (onActivateRow && rowIndex !== undefined) {
      onActivateRow(rowIndex, index)
    } else {
      (onActivate || onSelect)?.(index)
    }
  }, [onActivateRow, rowIndex, onActivate, onSelect])

  if (loading) {
    return (
      <div class="movie-row">
        <h2 class="row-title">{title}</h2>
        <div class="row-loading">
          <div class="row-spinner" />
        </div>
      </div>
    )
  }

  if (movies.length === 0) {
    return null
  }

  const visibleCount = Math.max(1, Math.ceil(scrollMetrics.width / cardStep))
  const windowSize = visibleCount + HORIZONTAL_BUFFER * 2
  let startIndex = 0
  let endIndex = movies.length

  if (movies.length > windowSize) {
    startIndex = Math.max(0, Math.floor(scrollMetrics.left / cardStep) - HORIZONTAL_BUFFER)
    endIndex = Math.min(movies.length, startIndex + windowSize)
    startIndex = Math.max(0, endIndex - windowSize)

    const anchorIndex = focusedIndex !== null
      ? Math.max(0, Math.min(focusedIndex, movies.length - 1))
      : (scrollMetrics.left === 0 && rememberedCol > 0 ? Math.min(rememberedCol, movies.length - 1) : null)

    if (anchorIndex !== null && (anchorIndex < startIndex || anchorIndex >= endIndex)) {
      const half = Math.floor(windowSize / 2)
      startIndex = Math.max(0, anchorIndex - half)
      endIndex = Math.min(movies.length, startIndex + windowSize)
      startIndex = Math.max(0, endIndex - windowSize)
    }
  }

  const leftSpacerWidth = startIndex > 0 ? startIndex * cardStep : 0
  const rightSpacerWidth = endIndex < movies.length
    ? Math.max(0, (movies.length - endIndex) * cardStep - cardGap)
    : 0
  const visibleMovies = movies.slice(startIndex, endIndex)

  return (
    <div class="movie-row">
      <h2 class="row-title">{title}</h2>
      <div class="movie-grid" ref={gridRef}>
        {leftSpacerWidth > 0 && (
          <div
            key="row-spacer-left"
            class="row-spacer"
            aria-hidden="true"
            style={{ width: `${leftSpacerWidth}px`, flexShrink: 0 }}
          />
        )}
        {visibleMovies.map((movie, sliceIndex) => {
          const index = startIndex + sliceIndex
          return (
            <MovieCard
              key={movie.id}
              movie={movie}
              index={index}
              focused={index === focusedIndex}
              onHoverIndex={handleHoverIndex}
              onSelectIndex={handleSelectIndex}
              episodeInfo={movie.episodeInfo}
            />
          )
        })}
        {rightSpacerWidth > 0 && (
          <div
            key="row-spacer-right"
            class="row-spacer"
            aria-hidden="true"
            style={{ width: `${rightSpacerWidth}px`, flexShrink: 0 }}
          />
        )}
      </div>
    </div>
  )
})
