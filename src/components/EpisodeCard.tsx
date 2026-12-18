import { memo } from 'preact/compat'
import { useEffect, useState } from 'preact/hooks'
import { Episode } from '../api/kinopub'
import { useI18n } from '../i18n'
import { PosterImage } from './PosterImage'

interface EpisodeCardProps {
  episode: Episode
  seriesPoster?: string
  focused: boolean
  index?: number
  onSelect?: () => void
  onHover?: () => void
  onSelectIndex?: (index: number) => void
  onHoverIndex?: (index: number) => void
  isLast?: boolean
}

export const EpisodeCard = memo(function EpisodeCard({
  episode,
  seriesPoster,
  focused,
  index,
  onSelect,
  onHover,
  onSelectIndex,
  onHoverIndex,
  isLast
}: EpisodeCardProps) {
  const { t } = useI18n()
  const episodeThumbnail = episode.thumbnail?.trim() || ''
  const fallbackPoster = seriesPoster?.trim() || ''
  const primaryImage = episodeThumbnail || fallbackPoster
  const [imageFailed, setImageFailed] = useState(false)

  useEffect(() => {
    setImageFailed(false)
  }, [episodeThumbnail, fallbackPoster])

  const formatDuration = (seconds?: number): string | null => {
    if (!seconds) return null
    const mins = Math.floor(seconds / 60)
    return `${mins} ${t.minuteShort}`
  }

  const duration = formatDuration(episode.duration)

  const isWatched = episode.watched === 1 || episode.watching?.status === 1
  const watchedTime = episode.watching?.time ?? 0
  const progressPercent = !isWatched && watchedTime > 0 && episode.duration && episode.duration > 0
    ? Math.min(100, Math.max(0, (watchedTime / episode.duration) * 100))
    : 0
  const handleHover = onHover ?? (onHoverIndex && index !== undefined ? () => onHoverIndex(index) : undefined)
  const handleSelect = onSelect ?? (onSelectIndex && index !== undefined ? () => onSelectIndex(index) : undefined)

  return (
    <div
      class={`episode-card ${focused ? 'focused' : ''} ${isWatched ? 'watched' : ''}`}
      data-card-index={index}
      data-last-card={isLast ? 'true' : undefined}
      onMouseEnter={handleHover}
      onClick={handleSelect}
    >
      <div class="episode-thumbnail">
        {primaryImage && !imageFailed ? (
          <PosterImage
            src={primaryImage}
            fallbackSrc={episodeThumbnail ? fallbackPoster : undefined}
            alt={episode.title}
            onFailure={() => setImageFailed(true)}
          />
        ) : (
          <div class="episode-placeholder">
            <span class="episode-placeholder-number">{episode.number}</span>
          </div>
        )}
        {duration && <span class="episode-duration">{duration}</span>}
        {isWatched && <span class="episode-watched-badge">✓</span>}
        {progressPercent > 0 && (
          <div class="episode-progress-bar">
            <div class="episode-progress-fill" style={{ width: `${progressPercent}%` }} />
          </div>
        )}
      </div>
      <div class="episode-info">
        <span class="episode-number">{t.episode} {episode.number}</span>
        <span class="episode-title">{episode.title || `${t.episode} ${episode.number}`}</span>
      </div>
    </div>
  )
})
