import { useEffect, useState } from 'preact/hooks'
import { Audio, Subtitle, Person } from '../api/kinopub'
import { getAudioTrackName } from '../storage'
import { useI18n } from '../i18n'
import { summarizeSubtitleTracks } from '../utils/subtitles'
import { actorPortraitUrl } from '../utils/md5'

function actorInitials(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toUpperCase()
}

interface ItemDetailsProps {
  className?: string
  maxActors?: number
  showActorPortraits?: boolean
  maxActorPortraits?: number
  countries?: string
  directors?: Person[]
  actors?: Person[]
  audios?: Audio[]
  subtitles?: Subtitle[]
  focusedDirectorIndex?: number | null
  focusedActorIndex?: number | null
  onHoverDirector?: (index: number) => void
  onHoverActor?: (index: number) => void
  onSelectActor?: (name: string) => void
  onSelectDirector?: (name: string) => void
}

export function ItemDetails({
  className,
  maxActors,
  showActorPortraits = false,
  maxActorPortraits,
  countries,
  directors,
  actors,
  audios = [],
  subtitles = [],
  focusedDirectorIndex = null,
  focusedActorIndex = null,
  onHoverDirector,
  onHoverActor,
  onSelectActor,
  onSelectDirector
}: ItemDetailsProps) {
  const { t } = useI18n()
  const [failedPortraits, setFailedPortraits] = useState<Record<string, true>>({})

  useEffect(() => {
    setFailedPortraits({})
  }, [actors])
  const visibleActors = maxActors === undefined ? (actors || []) : (actors?.slice(0, maxActors) || [])
  const portraitLimit = maxActorPortraits ?? (maxActors ?? 12)
  const visibleDirectors = directors?.slice(0, 3) || []
  const visibleAudios = audios.slice(0, 6)

  const markPortraitFailed = (url: string) => {
    setFailedPortraits(prev => (prev[url] ? prev : { ...prev, [url]: true }))
  }

  return (
    <div class={`item-details-content ${className || ''}`}>
      {(countries || visibleDirectors.length > 0) && (
        <div class="item-detail-topline">
          {countries && (
            <p class="item-detail item-detail-country">
              <span class="item-detail-label">{t.country}:</span>
              <span class="item-detail-value">{countries}</span>
            </p>
          )}
          {visibleDirectors.length > 0 && (
            <div class="item-detail item-detail-inline item-detail-director">
              <span class="item-detail-label">{t.director}:</span>
              <div class="item-cast-list">
                {visibleDirectors.map((director, index) => (
                  <button
                    key={`dir-${director.id}-${director.name}`}
                    type="button"
                    data-director-index={index}
                    class={`item-person-chip ${focusedDirectorIndex === index ? 'focused' : ''}`}
                    onMouseEnter={() => onHoverDirector?.(index)}
                    onClick={() => onSelectDirector?.(director.name)}
                  >
                    {director.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {visibleActors.length > 0 && (
        <div class="item-detail item-detail-inline">
          <span class="item-detail-label">{t.cast}:</span>
          <div class="item-cast-list">
            {visibleActors.map((actor, index) => {
              const portraitUrl = showActorPortraits && index < portraitLimit
                ? actorPortraitUrl(actor.name)
                : null
              const portraitFailed = portraitUrl ? Boolean(failedPortraits[portraitUrl]) : false
              return (
                <button
                  key={`${actor.id}-${actor.name}`}
                  type="button"
                  data-actor-index={index}
                  class={`item-person-chip ${portraitUrl ? 'item-person-chip-with-portrait' : ''} ${focusedActorIndex === index ? 'focused' : ''}`}
                  onMouseEnter={() => onHoverActor?.(index)}
                  onClick={() => onSelectActor?.(actor.name)}
                >
                  {portraitUrl && (
                    <span class="item-actor-avatar">
                      {!portraitFailed ? (
                        <img
                          src={portraitUrl}
                          alt=""
                          class="item-actor-avatar-img"
                          loading="lazy"
                          onError={() => markPortraitFailed(portraitUrl)}
                        />
                      ) : (
                        <span class="item-actor-initials" aria-hidden="true">
                          {actorInitials(actor.name)}
                        </span>
                      )}
                    </span>
                  )}
                  <span class="item-actor-name">{actor.name}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {visibleAudios.length > 0 && (
        <div class="item-detail item-detail-block">
          <span class="item-detail-label">{t.audio}:</span>
          <div class="item-detail-list">
            {visibleAudios.map((audio, index) => (
              <span key={audio.id} class="item-detail-list-item">
                {getAudioTrackName(audio)}
                {index === visibleAudios.length - 1 && audios.length > visibleAudios.length && (
                  <span class="item-detail-more">+{audios.length - visibleAudios.length}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
      {subtitles.length > 0 && (
        <p class="item-detail">
          <span class="item-detail-label">{t.subtitles}:</span>
          <span class="item-detail-value">{summarizeSubtitleTracks(subtitles)}</span>
        </p>
      )}
    </div>
  )
}
