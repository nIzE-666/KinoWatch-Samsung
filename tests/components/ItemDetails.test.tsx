import { describe, expect, it } from 'vitest'
import { fireEvent, render } from '@testing-library/preact'
import { ItemDetails } from '../../src/components/ItemDetails'
import { I18nProvider } from '../../src/i18n/context'

describe('ItemDetails', () => {
  it('keeps country and director together and attaches the extra audio count inline', () => {
    const { container } = render(
      <I18nProvider>
        <ItemDetails
          countries="USA"
          directors={[{ id: 1, name: 'Test Director' }]}
          audios={Array.from({ length: 8 }, (_, index) => ({
            id: index + 1,
            index,
            lang: `en${index}`,
            codec: 'aac',
            channels: 2,
            type: {
              id: index + 1,
              title: `Track ${index + 1}`,
              short_title: `Track ${index + 1}`,
            },
            author: null,
          }))}
        />
      </I18nProvider>
    )

    const topline = container.querySelector('.item-detail-topline')
    expect(topline?.textContent).toContain('USA')
    expect(topline?.textContent).toContain('Test Director')

    const extraCount = container.querySelector('.item-detail-more')
    expect(extraCount?.textContent).toBe('+2')
    expect(extraCount?.parentElement?.classList.contains('item-detail-list-item')).toBe(true)
  })

  it('shows every actor in full details and respects an explicit summary limit', () => {
    const actors = Array.from({ length: 9 }, (_, index) => ({
      id: index + 1,
      name: `Actor ${index + 1}`
    }))

    const { container, rerender } = render(
      <I18nProvider>
        <ItemDetails actors={actors} />
      </I18nProvider>
    )

    expect(container.querySelectorAll('.item-person-chip')).toHaveLength(9)

    rerender(
      <I18nProvider>
        <ItemDetails actors={actors} maxActors={6} />
      </I18nProvider>
    )

    expect(container.querySelectorAll('.item-person-chip')).toHaveLength(6)
  })

  it('summarizes duplicate subtitle languages without repeating codes', () => {
    const subtitles = [
      { lang: 'rus', shift: 0, embed: false, forced: false, file: 'a.srt', url: 'a' },
      { lang: 'rus', shift: 0, embed: false, forced: false, file: 'b.srt', url: 'b' },
      { lang: 'rus', shift: 0, embed: false, forced: false, file: 'c.srt', url: 'c' },
      { lang: 'eng', shift: 0, embed: false, forced: false, file: 'd.srt', url: 'd' },
      { lang: 'eng', shift: 0, embed: false, forced: true, file: 'e.srt', url: 'e' },
    ]

    const { container } = render(
      <I18nProvider>
        <ItemDetails subtitles={subtitles} />
      </I18nProvider>
    )

    expect(container.querySelector('.item-detail-value')?.textContent).toBe(
      'Русский ×3 · English · English Forced'
    )
  })

  it('renders capped lazy actor portraits with case-sensitive MD5 URLs and initials fallback on error', () => {
    const actors = [
      { id: 1, name: 'Том Хэнкс' },
      ...Array.from({ length: 14 }, (_, idx) => ({ id: idx + 2, name: `Actor ${idx + 2}` }))
    ]

    const { container } = render(
      <I18nProvider>
        <ItemDetails
          actors={actors}
          showActorPortraits={true}
          maxActorPortraits={6}
        />
      </I18nProvider>
    )

    const imgs = container.querySelectorAll('.item-actor-avatar-img')
    expect(imgs).toHaveLength(6)
    expect((imgs[0] as HTMLImageElement).getAttribute('src')).toBe(
      'https://media.srvkp.com/actors/29b1d4187dab8b3cd430d82d35ca81bd.jpg'
    )
    expect((imgs[0] as HTMLImageElement).getAttribute('loading')).toBe('lazy')

    fireEvent.error(imgs[0])
    expect(container.querySelectorAll('.item-actor-avatar-img')).toHaveLength(5)
    expect(container.querySelector('.item-actor-initials')?.textContent).toBe('ТХ')
  })
})
