import { useCallback, useEffect, useState } from 'preact/hooks'

const SAFETY_TIMEOUT_MS = 15000
const RETRY_DELAY_MS = 1500
const MAX_RETRIES = 2

export interface DecodedImageState {
  /** The fully loaded image element, or null if failed / timed out / released. */
  image: HTMLImageElement | null
  /** True once the spinner can be dropped (loaded, failed, or timed out). */
  ready: boolean
  /** True when the preload succeeded with a bitmap (stays true after releaseImage). */
  hasImage: boolean
  /** Drop the source HTMLImageElement reference after drawing it to a canvas. */
  releaseImage: () => void
}

/**
 * Preload an image off-DOM and report when it is safe to show.
 *
 * The webOS compositor cannot rasterize very large source bitmaps: the frame
 * containing them never activates and the screen freezes on the previous
 * frame until real input forces a redraw. So the banner never mounts the raw
 * <img> — the caller draws the loaded image downscaled onto a screen-sized
 * canvas instead, which the TV composites without trouble.
 *
 * Where img.decode() exists (Chrome 64+) the bitmap is also decoded off the
 * main thread here, so the later canvas draw is cheap.
 */
export function useDecodedImage(url: string | null): DecodedImageState {
  const [state, setState] = useState<{ image: HTMLImageElement | null; ready: boolean; hasImage: boolean }>({
    image: null,
    ready: false,
    hasImage: false
  })

  const releaseImage = useCallback(() => {
    setState(prev => {
      if (!prev.image) return prev
      prev.image.onload = null
      prev.image.onerror = null
      return { ...prev, image: null }
    })
  }, [])

  useEffect(() => {
    setState({ image: null, ready: false, hasImage: false })
    if (!url) return

    let disposed = false
    let retries = 0
    let img: HTMLImageElement | null = null
    let retryTimer = 0

    const detachCurrent = () => {
      if (img) {
        img.onload = null
        img.onerror = null
        img = null
      }
    }

    const finish = (image: HTMLImageElement | null) => {
      if (disposed) return
      disposed = true
      window.clearTimeout(safetyTimer)
      window.clearTimeout(retryTimer)
      detachCurrent()
      setState({ image, ready: true, hasImage: Boolean(image) })
    }

    const start = () => {
      detachCurrent()
      const currentImg = new Image()
      img = currentImg
      currentImg.onload = () => {
        if (disposed || img !== currentImg) return
        if (typeof currentImg.decode === 'function') {
          currentImg.decode().then(() => finish(currentImg)).catch(() => finish(currentImg))
        } else {
          finish(currentImg)
        }
      }
      currentImg.onerror = () => {
        if (disposed || img !== currentImg) return
        detachCurrent()
        if (retries >= MAX_RETRIES) {
          finish(null)
          return
        }
        retries += 1
        retryTimer = window.setTimeout(start, RETRY_DELAY_MS)
      }
      currentImg.src = url
    }

    start()
    // Never hold the spinner forever on very slow networks.
    const safetyTimer = window.setTimeout(() => finish(null), SAFETY_TIMEOUT_MS)

    return () => {
      disposed = true
      window.clearTimeout(safetyTimer)
      window.clearTimeout(retryTimer)
      detachCurrent()
    }
  }, [url])

  return { ...state, releaseImage }
}
