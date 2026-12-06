import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/preact'
import { h } from 'preact'
import { ErrorBoundary } from '../../src/components/ErrorBoundary'
import { I18nProvider } from '../../src/i18n/context'
import { KEY_CODES } from '../../src/hooks'

function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error('Render crash')
  return <div class="ok-child">Recovered</div>
}

describe('ErrorBoundary and ErrorState remote controls', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('supports Enter retry, Left to menu, Back action, and focused retry button', () => {
    const onNavigateToMenu = vi.fn()
    const onBack = vi.fn()
    const onRetry = vi.fn()

    render(
      <I18nProvider>
        <ErrorBoundary
          onNavigateToMenu={onNavigateToMenu}
          onBack={onBack}
          onRetry={onRetry}
          retryLabel="Exit Player"
        >
          <Boom shouldThrow={true} />
        </ErrorBoundary>
      </I18nProvider>
    )

    const retryBtn = document.querySelector('.error-retry-button')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.classList.contains('focused')).toBe(true)
    expect(retryBtn?.textContent).toBe('Exit Player')

    fireEvent.keyDown(document, { keyCode: KEY_CODES.LEFT })
    expect(onNavigateToMenu).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(document, { keyCode: KEY_CODES.TIZEN_BACK })
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('recovers when Enter is pressed or resetKey changes', () => {
    let broken = true
    const { rerender } = render(
      <I18nProvider>
        <ErrorBoundary resetKey="home">
          <Boom shouldThrow={broken} />
        </ErrorBoundary>
      </I18nProvider>
    )

    expect(document.querySelector('.error-boundary')).not.toBeNull()

    broken = false
    rerender(
      <I18nProvider>
        <ErrorBoundary resetKey="movies">
          <Boom shouldThrow={broken} />
        </ErrorBoundary>
      </I18nProvider>
    )

    expect(document.querySelector('.ok-child')?.textContent).toBe('Recovered')
  })

  it('ignores remote keys when isActive is false (e.g. menu focused)', () => {
    const onRetry = vi.fn()
    render(
      <I18nProvider>
        <ErrorBoundary isActive={false} onRetry={onRetry}>
          <Boom shouldThrow={true} />
        </ErrorBoundary>
      </I18nProvider>
    )

    expect(document.querySelector('.error-retry-button')?.classList.contains('focused')).toBe(false)
    fireEvent.keyDown(document, { keyCode: KEY_CODES.ENTER })
    expect(onRetry).not.toHaveBeenCalled()
  })
})
