import { memo } from 'preact/compat'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Episode } from '../api/kinopub'
import { EpisodeCard } from './EpisodeCard'
import { useScrollToFocused, useWheelScroll } from '../hooks'

const DEFAULT_EPISODE_WIDTH = 280
const DEFAULT_EPISODE_GAP = 32
const DEFAULT_EPISODE_STEP = DEFAULT_EPISODE_WIDTH + DEFAULT_EPISODE_GAP
const DEFAULT_VIEWPORT_WIDTH = 1780
const HORIZONTAL_BUFFER = 2

interface EpisodeRowProps {
  title: string
  episodes: Episode[]
  seriesPoster?: string
  focusedIndex: number | null
  /** Last remembered focused column for this row (used when remounted unfocused). */
  rememberedCol?: number
  rowIndex?: number
  /** Auto-scroll row to focused card (keyboard/D-pad only; not pointer hover). */
  scrollToFocused?: boolean
  /** Focus only (mouse hover / d-pad position). */
  onSelect?: (index: number) => void
  /** Open/play episode (click / Enter). Defaults to onSelect. */
  onActivate?: (index: number) => void
  onSelectRow?: (rowIndex: number, colIndex: number) => void
  onActivateRow?: (rowIndex: number, colIndex: number) => void
}

export const EpisodeRow = memo(function EpisodeRow({
  title,
  episodes,
  seriesPoster,
  focusedIndex,
  rememberedCol = 0,
  rowIndex,
  scrollToFocused = true,
  onSelect,
  onActivate,
  onSelectRow,
  onActivateRow
}: EpisodeRowProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const [scrollMetrics, setScrollMetrics] = useState({ left: 0, width: DEFAULT_VIEWPORT_WIDTH })
  const [cardStep, setCardStep] = useState(DEFAULT_EPISODE_STEP)
  const [cardGap, setCardGap] = useState(DEFAULT_EPISODE_GAP)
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
  }, [episodes.length])

  useEffect(() => {
    const el = gridRef.current
    if (!el || episodes.length === 0) return
    const first = el.querySelector('.episode-card') as HTMLElement | null
    if (!first) return
    const rect = first.getBoundingClientRect()
    if (rect.width <= 0) return
    const style = window.getComputedStyle(first)
    const gap = parseFloat(style.marginRight) || DEFAULT_EPISODE_GAP
    const step = Math.round(rect.width + gap)
    if (step > 0 && Math.abs(step - cardStep) > 1) {
      setCardStep(step)
      setCardGap(Math.round(gap))
    }
  }, [episodes.length, cardStep])

  useLayoutEffect(() => {
    if (restoredScrollRef.current || episodes.length === 0) return
    const el = gridRef.current
    if (!el) return
    restoredScrollRef.current = true
    if (focusedIndex === null && rememberedCol > 0 && el.clientWidth > 0) {
      const clampedCol = Math.min(rememberedCol, episodes.length - 1)
      const cardWidth = Math.max(1, cardStep - cardGap)
      const targetLeft = Math.max(0, clampedCol * cardStep - (el.clientWidth - cardWidth) / 2)
      el.scrollLeft = targetLeft
      setScrollMetrics({ left: el.scrollLeft, width: el.clientWidth })
    }
  }, [episodes.length, focusedIndex, rememberedCol, cardStep, cardGap])

  useScrollToFocused({
    containerRef: gridRef,
    focusedIndex,
    itemSelector: ':scope > *',
    indexAttribute: 'data-card-index',
    direction: 'horizontal',
    itemCount: episodes.length,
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

  if (episodes.length === 0) {
    return null
  }

  const visibleCount = Math.max(1, Math.ceil(scrollMetrics.width / cardStep))
  const windowSize = visibleCount + HORIZONTAL_BUFFER * 2
  let startIndex = 0
  let endIndex = episodes.length

  if (episodes.length > windowSize) {
    startIndex = Math.max(0, Math.floor(scrollMetrics.left / cardStep) - HORIZONTAL_BUFFER)
    endIndex = Math.min(episodes.length, startIndex + windowSize)
    startIndex = Math.max(0, endIndex - windowSize)

    const anchorIndex = focusedIndex !== null
      ? Math.max(0, Math.min(focusedIndex, episodes.length - 1))
      : (scrollMetrics.left === 0 && rememberedCol > 0 ? Math.min(rememberedCol, episodes.length - 1) : null)

    if (anchorIndex !== null && (anchorIndex < startIndex || anchorIndex >= endIndex)) {
      const half = Math.floor(windowSize / 2)
      startIndex = Math.max(0, anchorIndex - half)
      endIndex = Math.min(episodes.length, startIndex + windowSize)
      startIndex = Math.max(0, endIndex - windowSize)
    }
  }

  const leftSpacerWidth = startIndex > 0 ? startIndex * cardStep : 0
  const rightSpacerWidth = endIndex < episodes.length
    ? Math.max(0, (episodes.length - endIndex) * cardStep - cardGap)
    : 0
  const visibleEpisodes = episodes.slice(startIndex, endIndex)

  return (
    <div class="episode-row">
      <h2 class="row-title">{title}</h2>
      <div class="episode-grid" ref={gridRef}>
        {leftSpacerWidth > 0 && (
          <div
            key="episode-spacer-left"
            class="row-spacer"
            aria-hidden="true"
            style={{ width: `${leftSpacerWidth}px`, flexShrink: 0 }}
          />
        )}
        {visibleEpisodes.map((episode, sliceIndex) => {
          const index = startIndex + sliceIndex
          return (
            <EpisodeCard
              key={episode.id}
              episode={episode}
              seriesPoster={seriesPoster}
              index={index}
              focused={index === focusedIndex}
              onHoverIndex={handleHoverIndex}
              onSelectIndex={handleSelectIndex}
            />
          )
        })}
        {rightSpacerWidth > 0 && (
          <div
            key="episode-spacer-right"
            class="row-spacer"
            aria-hidden="true"
            style={{ width: `${rightSpacerWidth}px`, flexShrink: 0 }}
          />
        )}
      </div>
    </div>
  )
})
