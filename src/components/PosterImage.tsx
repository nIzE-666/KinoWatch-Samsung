import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

const MAX_RETRIES = 3
const STALL_MS = 5000
const RETRY_BASE_DELAY_MS = 400
const RETRY_MAX_JITTER_MS = 200
export const MAX_CONCURRENT_RETRIES = 4
const OBSERVER_ROOT_MARGIN = '300px 400px'
let retryRequestId = 0

let activeRetryCount = 0
const retryWaitQueue: Array<() => void> = []

function acquireRetrySlot(run: () => void): () => void {
  let released = false
  let started = false
  const wrapped = () => {
    if (released) return
    started = true
    activeRetryCount += 1
    run()
  }
  if (activeRetryCount < MAX_CONCURRENT_RETRIES) {
    wrapped()
  } else {
    retryWaitQueue.push(wrapped)
  }
  return () => {
    if (released) return
    released = true
    if (started) {
      activeRetryCount = Math.max(0, activeRetryCount - 1)
      const next = retryWaitQueue.shift()
      if (next) next()
    } else {
      const idx = retryWaitQueue.indexOf(wrapped)
      if (idx >= 0) retryWaitQueue.splice(idx, 1)
    }
  }
}

const SIGNED_PARAM_RE = /(?:^|[?&])(token|sig|signature|expires|x-amz-signature|x-amz-credential|policy|key-pair-id|hdnts|hash|auth)=/i

export function isSignedImageUrl(src: string): boolean {
  const qIndex = src.indexOf('?')
  if (qIndex < 0) return false
  return SIGNED_PARAM_RE.test(src.slice(qIndex))
}

let sharedObserver: IntersectionObserver | null = null
let sharedObserverCtor: typeof IntersectionObserver | undefined
const observerCallbacks = new WeakMap<Element, () => void>()

function getSharedObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null
  if (!sharedObserver || sharedObserverCtor !== IntersectionObserver) {
    sharedObserverCtor = IntersectionObserver
    sharedObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const callback = observerCallbacks.get(entry.target)
          if (callback) {
            observerCallbacks.delete(entry.target)
            sharedObserver?.unobserve(entry.target)
            callback()
          }
        }
      },
      { rootMargin: OBSERVER_ROOT_MARGIN }
    )
  }
  return sharedObserver
}

interface PosterImageProps {
  src?: string | null
  /** Used after the primary URL fails (for example, a broken episode thumbnail). */
  fallbackSrc?: string | null
  alt: string
  class?: string
  loading?: 'lazy' | 'eager'
  /** Override maximum retry attempts per source (default 3; pass 0 for immediate fallback). */
  maxRetries?: number
  /** Called only after the primary and fallback sources have both failed. */
  onFailure?: () => void
}

function retrySource(src: string): string {
  if (isSignedImageUrl(src)) return src
  retryRequestId += 1
  const hashIndex = src.indexOf('#')
  const hash = hashIndex >= 0 ? src.slice(hashIndex) : ''
  const url = hashIndex >= 0 ? src.slice(0, hashIndex) : src
  const cleanUrl = url.replace(/([?&])_kpuppy_retry=\d+/g, '$1').replace(/[?&]$/, '').replace(/\?&/, '?')
  const separator = cleanUrl.includes('?') ? '&' : '?'
  return `${cleanUrl}${separator}_kpuppy_retry=${retryRequestId}${hash}`
}

/**
 * Poster image with Chromium 69-safe IntersectionObserver lazy loading and
 * unified, concurrency-limited backoff retries (no synchronous reflows and
 * no query mutation on signed URLs).
 */
export function PosterImage({ src, fallbackSrc, alt, class: className, loading = 'lazy', maxRetries = MAX_RETRIES, onFailure }: PosterImageProps) {
  const baseSrc = (src || '').trim()
  const fallbackBaseSrc = (fallbackSrc || '').trim()
  const retryLimit = Math.max(0, maxRetries)
  const canObserve = loading !== 'eager' && typeof IntersectionObserver !== 'undefined'
  const [shouldLoad, setShouldLoad] = useState(!canObserve)
  const imgRef = useRef<HTMLImageElement>(null)
  const retriesRef = useRef(0)
  const activeSrcRef = useRef(baseSrc)
  const failureNotifiedRef = useRef(false)
  const loadedRef = useRef(false)
  const pendingRetryRef = useRef(false)
  const onFailureRef = useRef(onFailure)
  onFailureRef.current = onFailure
  const handleFailureEventRef = useRef<() => void>(() => {})
  const handleLoadSuccessRef = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    retriesRef.current = 0
    activeSrcRef.current = baseSrc
    failureNotifiedRef.current = false
    loadedRef.current = false
    pendingRetryRef.current = false
  }, [baseSrc, fallbackBaseSrc])

  useEffect(() => {
    if (!baseSrc || shouldLoad) return
    if (loading === 'eager' || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true)
      return
    }
    const img = imgRef.current
    const observer = getSharedObserver()
    if (!img || !observer) {
      setShouldLoad(true)
      return
    }
    observerCallbacks.set(img, () => setShouldLoad(true))
    observer.observe(img)
    return () => {
      observerCallbacks.delete(img)
      observer.unobserve(img)
    }
  }, [baseSrc, loading, shouldLoad])

  useLayoutEffect(() => {
    if (!baseSrc || !shouldLoad) return

    let disposed = false
    let stallTimerId = 0
    let backoffTimerId = 0
    let signedReloadTimerId = 0
    let releaseSlot: (() => void) | null = null

    const releaseCurrentSlot = () => {
      if (releaseSlot) {
        releaseSlot()
        releaseSlot = null
      }
    }

    const clearAllTimers = () => {
      window.clearTimeout(stallTimerId)
      stallTimerId = 0
      window.clearTimeout(backoffTimerId)
      backoffTimerId = 0
      window.clearTimeout(signedReloadTimerId)
      signedReloadTimerId = 0
      pendingRetryRef.current = false
    }

    const notifyFailure = () => {
      clearAllTimers()
      releaseCurrentSlot()
      if (failureNotifiedRef.current) return
      failureNotifiedRef.current = true
      onFailureRef.current?.()
    }

    const applyReload = (img: HTMLImageElement, targetSrc: string, onApplied: () => void) => {
      const nextSrc = retrySource(targetSrc)
      img.removeAttribute('src')
      if (nextSrc === targetSrc) {
        signedReloadTimerId = window.setTimeout(() => {
          signedReloadTimerId = 0
          if (disposed || loadedRef.current) {
            releaseCurrentSlot()
            return
          }
          img.src = nextSrc
          onApplied()
        }, 0)
        return
      }
      img.src = nextSrc
      onApplied()
    }

    const scheduleStallCheck = () => {
      window.clearTimeout(stallTimerId)
      stallTimerId = window.setTimeout(() => {
        stallTimerId = 0
        if (disposed || loadedRef.current) return
        const img = imgRef.current
        if (!img) return
        if (img.complete && img.naturalWidth > 0) {
          loadedRef.current = true
          releaseCurrentSlot()
          return
        }
        handleFailureEvent()
      }, STALL_MS)
    }

    const scheduleQueuedReload = (targetSrc: string, attemptNumber: number) => {
      if (disposed) return
      pendingRetryRef.current = true
      const jitter = Math.floor(Math.random() * RETRY_MAX_JITTER_MS)
      const delayMs = RETRY_BASE_DELAY_MS * Math.pow(2, Math.max(0, attemptNumber - 1)) + jitter
      backoffTimerId = window.setTimeout(() => {
        backoffTimerId = 0
        if (disposed || loadedRef.current) {
          pendingRetryRef.current = false
          return
        }
        releaseCurrentSlot()
        releaseSlot = acquireRetrySlot(() => {
          pendingRetryRef.current = false
          if (disposed || loadedRef.current) {
            releaseCurrentSlot()
            return
          }
          const img = imgRef.current
          if (!img) {
            releaseCurrentSlot()
            return
          }
          applyReload(img, targetSrc, () => {
            scheduleStallCheck()
          })
        })
      }, delayMs)
    }

    const handleFailureEvent = () => {
      if (disposed || loadedRef.current || pendingRetryRef.current) return
      const img = imgRef.current
      if (!img) return
      window.clearTimeout(stallTimerId)
      stallTimerId = 0
      releaseCurrentSlot()

      if (retriesRef.current >= retryLimit) {
        if (activeSrcRef.current === baseSrc && fallbackBaseSrc && fallbackBaseSrc !== baseSrc) {
          activeSrcRef.current = fallbackBaseSrc
          retriesRef.current = 0
          loadedRef.current = false
          if (retryLimit === 0) {
            applyReload(img, fallbackBaseSrc, () => {
              scheduleStallCheck()
            })
          } else {
            scheduleQueuedReload(fallbackBaseSrc, 1)
          }
          return
        }
        notifyFailure()
        return
      }

      retriesRef.current += 1
      scheduleQueuedReload(activeSrcRef.current, retriesRef.current)
    }

    handleFailureEventRef.current = handleFailureEvent
    handleLoadSuccessRef.current = () => {
      loadedRef.current = true
      clearAllTimers()
      releaseCurrentSlot()
    }

    scheduleStallCheck()

    return () => {
      disposed = true
      handleFailureEventRef.current = () => {}
      handleLoadSuccessRef.current = () => {}
      clearAllTimers()
      releaseCurrentSlot()
    }
  }, [baseSrc, fallbackBaseSrc, retryLimit, shouldLoad])

  if (!baseSrc) return null

  return (
    <img
      ref={imgRef}
      src={shouldLoad ? baseSrc : undefined}
      alt={alt}
      class={className}
      loading={loading}
      decoding="async"
      onLoad={() => {
        if (!shouldLoad) return
        handleLoadSuccessRef.current()
      }}
      onError={() => {
        if (!shouldLoad) return
        handleFailureEventRef.current()
      }}
    />
  )
}
