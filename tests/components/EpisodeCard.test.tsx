import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/preact'
import { EpisodeCard } from '../../src/components/EpisodeCard'
import { I18nProvider } from '../../src/i18n/context'
import { Episode } from '../../src/api/kinopub'

const episode: Episode = {
  id: 1,
  number: 1,
  title: 'The One with a Broken Thumbnail',
  thumbnail: 'broken.jpg',
  files: [],
  audios: [],
  watched: 0
}

function renderCard(ui: preact.VNode) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

describe('EpisodeCard', () => {
  beforeEach(() => {
    localStorage.setItem('kpuppy_language', 'en')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('falls back to the series poster when an episode thumbnail is broken', () => {
    vi.useFakeTimers()
    const { container } = renderCard(
      <EpisodeCard episode={episode} seriesPoster="friends.jpg" focused={false} />
    )
    const img = container.querySelector('img') as HTMLImageElement

    for (let attempt = 0; attempt < 4; attempt += 1) {
      fireEvent.error(img)
      act(() => {
        vi.advanceTimersByTime(2500)
      })
    }

    expect(img.getAttribute('src')).toContain('friends.jpg')
    expect(container.querySelector('.episode-placeholder')).toBeNull()
  })

  it('shows a clean placeholder if the fallback poster also fails', () => {
    vi.useFakeTimers()
    const { container } = renderCard(
      <EpisodeCard episode={episode} seriesPoster="friends.jpg" focused={false} />
    )
    const img = container.querySelector('img') as HTMLImageElement

    for (let attempt = 0; attempt < 7; attempt += 1) {
      fireEvent.error(img)
      act(() => {
        vi.advanceTimersByTime(2500)
      })
    }
    fireEvent.error(img)

    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.episode-placeholder-number')?.textContent).toBe('1')
  })

  it('localizes episode number and duration via i18n', () => {
    localStorage.setItem('kpuppy_language', 'ru')
    const { container } = renderCard(
      <EpisodeCard
        episode={{ ...episode, number: 3, duration: 2700 }}
        seriesPoster="friends.jpg"
        focused={false}
      />
    )

    expect(container.querySelector('.episode-number')?.textContent).toBe('Серия 3')
    expect(container.querySelector('.episode-duration')?.textContent).toBe('45 мин')
  })

  it('renders a progress bar for partially watched unwatched episodes', () => {
    const { container } = renderCard(
      <EpisodeCard
        episode={{ ...episode, duration: 2000, watched: 0, watching: { status: 0, time: 500 } }}
        seriesPoster="friends.jpg"
        focused={false}
      />
    )

    const fill = container.querySelector('.episode-progress-fill') as HTMLElement | null
    expect(fill).not.toBeNull()
    expect(fill?.style.width).toBe('25%')
  })

  it('does not render a progress bar for watched episodes', () => {
    const { container } = renderCard(
      <EpisodeCard
        episode={{ ...episode, duration: 2000, watched: 1, watching: { status: 1, time: 1800 } }}
        seriesPoster="friends.jpg"
        focused={false}
      />
    )

    expect(container.querySelector('.episode-progress-bar')).toBeNull()
  })
})
