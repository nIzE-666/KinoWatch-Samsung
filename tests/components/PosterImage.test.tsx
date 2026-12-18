import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, act } from '@testing-library/preact'
import { PosterImage } from '../../src/components/PosterImage'

describe('PosterImage', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders nothing without src', () => {
    const { container } = render(<PosterImage src="" alt="x" />)
    expect(container.querySelector('img')).toBeNull()
  })

  it('keeps the clean URL on first paint', () => {
    const { container } = render(<PosterImage src="https://example.com/p.jpg" alt="Poster" />)
    const img = container.querySelector('img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('https://example.com/p.jpg')
  })

  it('retries after onError preserving original URL by default, and appends retry query only when opted in', () => {
    const { container } = render(<PosterImage src="https://example.com/p.jpg" alt="Poster" />)
    const img = container.querySelector('img') as HTMLImageElement
    const removeSpy = vi.spyOn(img, 'removeAttribute')

    fireEvent.error(img)
    act(() => {
      vi.advanceTimersByTime(700)
    })

    expect(removeSpy).toHaveBeenCalledWith('src')
    expect(img.getAttribute('src')).toBe('https://example.com/p.jpg')

    const { container: optInContainer } = render(
      <PosterImage src="https://example.com/p2.jpg" alt="Poster2" allowRetryQuery />
    )
    const img2 = optInContainer.querySelector('img') as HTMLImageElement
    fireEvent.error(img2)
    act(() => {
      vi.advanceTimersByTime(700)
    })
    expect(img2.getAttribute('src')).toContain('https://example.com/p2.jpg?_kpuppy_retry=')
  })

  it('switches a broken primary image to its fallback after bounded retries', () => {
    const { container } = render(
      <PosterImage
        src="https://example.com/broken.jpg"
        fallbackSrc="https://example.com/series.jpg"
        alt="Episode"
      />
    )
    const img = container.querySelector('img') as HTMLImageElement

    for (let attempt = 0; attempt < 4; attempt += 1) {
      fireEvent.error(img)
      act(() => {
        vi.advanceTimersByTime(2500)
      })
    }

    expect(img.getAttribute('src')).toBe('https://example.com/series.jpg')
  })

  it('reports failure after the fallback also exhausts its retries', () => {
    const onFailure = vi.fn()
    const { container } = render(
      <PosterImage src="broken.jpg" fallbackSrc="series.jpg" alt="Episode" onFailure={onFailure} />
    )
    const img = container.querySelector('img') as HTMLImageElement

    for (let attempt = 0; attempt < 7; attempt += 1) {
      fireEvent.error(img)
      act(() => {
        vi.advanceTimersByTime(2500)
      })
    }
    expect(onFailure).not.toHaveBeenCalled()

    fireEvent.error(img)
    expect(onFailure).toHaveBeenCalledTimes(1)
  })

  it('does not stall-retry a successfully loaded image', () => {
    const { container } = render(<PosterImage src="https://example.com/ok.jpg" alt="Poster" />)
    const img = container.querySelector('img') as HTMLImageElement
    Object.defineProperty(img, 'complete', { configurable: true, get: () => true })
    Object.defineProperty(img, 'naturalWidth', { configurable: true, get: () => 200 })

    const removeSpy = vi.spyOn(img, 'removeAttribute')
    act(() => {
      vi.advanceTimersByTime(6000)
    })

    expect(removeSpy).not.toHaveBeenCalled()
    expect(img.getAttribute('src')).toBe('https://example.com/ok.jpg')
  })

  it('retries a stalled empty load up to the retry limit', () => {
    const { container } = render(<PosterImage src="https://example.com/slow.jpg" alt="Poster" />)
    const img = container.querySelector('img') as HTMLImageElement
    Object.defineProperty(img, 'complete', { configurable: true, get: () => false })
    Object.defineProperty(img, 'naturalWidth', { configurable: true, get: () => 0 })

    const removeSpy = vi.spyOn(img, 'removeAttribute')
    act(() => {
      vi.advanceTimersByTime(10000)
    })

    expect(removeSpy).toHaveBeenCalled()
    expect(img.getAttribute('src')).toBe('https://example.com/slow.jpg')
  })

  it('defers src assignment and stall timer until IntersectionObserver reports visibility', () => {
    let observerCallback: IntersectionObserverCallback | null = null
    const observe = vi.fn()
    const unobserve = vi.fn()
    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb
      }
      observe = observe
      unobserve = unobserve
      disconnect = vi.fn()
      takeRecords = vi.fn(() => [])
      root = null
      rootMargin = '300px 400px'
      thresholds = [0]
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)

    try {
      const { container } = render(<PosterImage src="https://example.com/lazy.jpg" alt="Lazy" />)
      const img = container.querySelector('img') as HTMLImageElement
      expect(img.getAttribute('src')).toBeNull()
      expect(observe).toHaveBeenCalledWith(img)

      // Advancing timers before visibility must not trigger stall retries.
      act(() => {
        vi.advanceTimersByTime(10000)
      })
      expect(img.getAttribute('src')).toBeNull()

      // Once intersecting, src is set cleanly without a retry query.
      act(() => {
        observerCallback?.(
          [{ isIntersecting: true, target: img } as IntersectionObserverEntry],
          {} as IntersectionObserver
        )
      })
      expect(img.getAttribute('src')).toBe('https://example.com/lazy.jpg')
      expect(unobserve).toHaveBeenCalledWith(img)
    } finally {
      vi.unstubAllGlobals()
    }
  })

})
