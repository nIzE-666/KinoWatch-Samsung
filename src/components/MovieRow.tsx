import { memo } from 'preact/compat'
import type { ComponentChild } from 'preact'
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

export interface HorizontalBand {
  start: number
  end: number
}

/**
 * Compute the exact trailing spacer width needed so the final card of an
 * overflowing shelf can scroll into the horizontal center focus slot (#71).
 * Returns 0 when all cards already fit inside the viewport (short shelf).
 */
export function computeTrailingCenterSpacer(params: {
  total: number
  viewportWidth: number
  cardStep: number
  cardGap: number
  paddingLeft?: number
}): number {
  const { total, viewportWidth, cardStep, cardGap, paddingLeft = 0 } = params
  if (total <= 0 || viewportWidth <= 0 || cardStep <= 0) return 0
  const cardWidth = Math.max(1, cardStep - cardGap)
  const cardsSpan = total * cardStep - cardGap
  const totalTrackWidth = paddingLeft + cardsSpan
  if (totalTrackWidth <= viewportWidth) return 0
  const lastCardLeft = paddingLeft + (total - 1) * cardStep
  const desiredCenterScrollLeft = Math.max(0, lastCardLeft - (viewportWidth - cardWidth) / 2)
  const naturalMaxScrollLeft = Math.max(0, totalTrackWidth - viewportWidth)
  return Math.max(0, Math.ceil(desiredCenterScrollLeft - naturalMaxScrollLeft))
}

export function computeHorizontalBands(
  total: number,
  scrollLeft: number,
  viewportWidth: number,
  cardStep: number,
  buffer: number,
  focusedIndex: number | null,
  restoreAnchor: number | null
): HorizontalBand[] {
  if (total <= 0) return []
  const safeStep = Math.max(1, cardStep)
  const visibleCount = Math.max(1, Math.ceil(viewportWidth / safeStep))
  const windowSize = visibleCount + buffer * 2
  if (total <= windowSize) {
    return [{ start: 0, end: total }]
  }

  let visStart = Math.max(0, Math.floor(Math.max(0, scrollLeft) / safeStep) - buffer)
  let visEnd = Math.min(total, visStart + windowSize)
  visStart = Math.max(0, visEnd - windowSize)

  if (restoreAnchor !== null && scrollLeft === 0) {
    const safeAnchor = Math.max(0, Math.min(restoreAnchor, total - 1))
    const half = Math.floor(windowSize / 2)
    visStart = Math.max(0, safeAnchor - half)
    visEnd = Math.min(total, visStart + windowSize)
    visStart = Math.max(0, visEnd - windowSize)
  }

  if (focusedIndex === null) {
    return [{ start: visStart, end: visEnd }]
  }

  const safeFocus = Math.max(0, Math.min(focusedIndex, total - 1))
  if (safeFocus >= visStart && safeFocus < visEnd) {
    return [{ start: visStart, end: visEnd }]
  }

  const focusBand: HorizontalBand = { start: safeFocus, end: safeFocus + 1 }
  if (focusBand.end === visStart) {
    return [{ start: focusBand.start, end: visEnd }]
  }
  if (focusBand.start === visEnd) {
    return [{ start: visStart, end: focusBand.end }]
  }
  return focusBand.start < visStart
    ? [focusBand, { start: visStart, end: visEnd }]
    : [{ start: visStart, end: visEnd }, focusBand]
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
  const [scrollMetrics, setScrollMetrics] = useState({ left: 0, width: DEFAULT_VIEWPORT_WIDTH, paddingLeft: 0 })
  const [cardStep, setCardStep] = useState(DEFAULT_CARD_STEP)
  const [cardGap, setCardGap] = useState(DEFAULT_CARD_GAP)
  const restoredScrollRef = useRef(false)

  useLayoutEffect(() => {
    const el = gridRef.current
    if (!el) return

    let frame = 0
    const sync = () => {
      frame = 0
      const left = el.scrollLeft
      const width = el.clientWidth || DEFAULT_VIEWPORT_WIDTH
      const style = window.getComputedStyle(el)
      const paddingLeft = parseFloat(style.paddingLeft) || 0
      setScrollMetrics(prev => (
        prev.left === left && prev.width === width && prev.paddingLeft === paddingLeft
          ? prev
          : { left, width, paddingLeft }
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
  }, [loading, movies.length])

  useEffect(() => {
    const el = gridRef.current
    if (!el || movies.length === 0) return
    const first = (el.querySelector('.movie-card:not([data-last-card="true"])') || el.querySelector('.movie-card')) as HTMLElement | null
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
      const paddingLeft = parseFloat(window.getComputedStyle(el).paddingLeft) || 0
      const targetLeft = Math.max(0, paddingLeft + clampedCol * cardStep - (el.clientWidth - cardWidth) / 2)
      el.scrollLeft = targetLeft
      setScrollMetrics({ left: el.scrollLeft, width: el.clientWidth, paddingLeft })
    }
  }, [loading, movies.length, focusedIndex, rememberedCol, cardStep, cardGap])

  useScrollToFocused({
    containerRef: gridRef,
    focusedIndex,
    itemSelector: ':scope > *',
    indexAttribute: 'data-card-index',
    direction: 'horizontal',
    itemCount: movies.length,
    viewportSize: scrollMetrics.width,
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

  const restoreAnchor = !restoredScrollRef.current && focusedIndex === null && rememberedCol > 0
    ? rememberedCol
    : null
  const bands = computeHorizontalBands(
    movies.length,
    scrollMetrics.left,
    scrollMetrics.width,
    cardStep,
    HORIZONTAL_BUFFER,
    focusedIndex,
    restoreAnchor
  )

  const children: ComponentChild[] = []
  let cursor = 0
  for (let b = 0; b < bands.length; b += 1) {
    const band = bands[b]
    if (band.start > cursor) {
      const gapWidth = (band.start - cursor) * cardStep
      children.push(
        <div
          key={cursor === 0 ? 'row-spacer-left' : `row-spacer-gap-${b}`}
          class="row-spacer"
          aria-hidden="true"
          style={{ width: `${gapWidth}px`, flexShrink: 0 }}
        />
      )
    }
    for (let index = band.start; index < band.end; index += 1) {
      const movie = movies[index]
      children.push(
        <MovieCard
          key={movie.id}
          movie={movie}
          index={index}
          focused={index === focusedIndex}
          onHoverIndex={handleHoverIndex}
          onSelectIndex={handleSelectIndex}
          episodeInfo={movie.episodeInfo}
          isLast={index === movies.length - 1}
        />
      )
    }
    cursor = band.end
  }
  if (cursor < movies.length) {
    const rightSpacerWidth = Math.max(0, (movies.length - cursor) * cardStep - cardGap)
    if (rightSpacerWidth > 0) {
      children.push(
        <div
          key="row-spacer-right"
          class="row-spacer"
          aria-hidden="true"
          style={{ width: `${rightSpacerWidth}px`, flexShrink: 0 }}
        />
      )
    }
  }
  const trailingCenterSpacer = computeTrailingCenterSpacer({
    total: movies.length,
    viewportWidth: scrollMetrics.width,
    cardStep,
    cardGap,
    paddingLeft: scrollMetrics.paddingLeft
  })
  if (trailingCenterSpacer > 0) {
    children.push(
      <div
        key="row-spacer-end"
        class="row-spacer row-spacer-end"
        data-row-end-spacer="true"
        aria-hidden="true"
        style={{ width: `${trailingCenterSpacer}px`, flexShrink: 0 }}
      />
    )
  }

  return (
    <div class="movie-row">
      <h2 class="row-title">{title}</h2>
      <div class="movie-grid" ref={gridRef}>
        {children}
      </div>
    </div>
  )
})
