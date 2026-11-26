import { memo } from 'preact/compat'
import { useCallback, useRef } from 'preact/hooks'
import { Episode } from '../api/kinopub'
import { EpisodeCard } from './EpisodeCard'
import { useScrollToFocused } from '../hooks'

interface EpisodeRowProps {
  title: string
  episodes: Episode[]
  seriesPoster?: string
  focusedIndex: number | null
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
  rowIndex,
  scrollToFocused = true,
  onSelect,
  onActivate,
  onSelectRow,
  onActivateRow
}: EpisodeRowProps) {
  const gridRef = useRef<HTMLDivElement>(null)

  useScrollToFocused({
    containerRef: gridRef,
    focusedIndex,
    itemSelector: ':scope > *',
    direction: 'horizontal',
    itemCount: episodes.length,
    enabled: scrollToFocused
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

  return (
    <div class="episode-row">
      <h2 class="row-title">{title}</h2>
      <div class="episode-grid" ref={gridRef}>
        {episodes.map((episode, index) => (
          <EpisodeCard
            key={episode.id}
            episode={episode}
            seriesPoster={seriesPoster}
            index={index}
            focused={index === focusedIndex}
            onHoverIndex={handleHoverIndex}
            onSelectIndex={handleSelectIndex}
          />
        ))}
      </div>
    </div>
  )
})
