import zlib from 'node:zlib'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { PosterImage } from '../src/components/PosterImage'
import {
  getCached,
  getCacheStats,
  invalidateCache,
  MAX_CACHE_WEIGHT_BYTES,
  setCache
} from '../src/api/cache'
import { getItem, getWatching, type MovieItem } from '../src/api/kinopub'
import { clearTokens, saveTokens } from '../src/storage'
import { MAX_SUBTITLE_CUES, parseSubtitleCues } from '../src/tizen/subtitleCues'
import { convertSrtUrlToVtt, srtToVtt } from '../src/utils/subtitles'
import {
  readBoundedJson,
  readBoundedResponseBytes,
  ResponseTooLargeError
} from '../src/utils/boundedResponse'

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function makeRawItem(id: number, year: number, plot = `Plot ${year}`) {
  return {
    id,
    title: `Item ${id}`,
    type: 'movie',
    year,
    plot,
    posters: {
      small: `https://img.test/${id}-s.jpg`,
      medium: `https://img.test/${id}-m.jpg`,
      big: `https://img.test/${id}-b.jpg`,
      wide: `https://img.test/${id}-w.jpg`
    },
    rating: 8.5,
    imdb_rating: 8.5,
    kinopoisk_rating: 8.4,
    rating_percentage: 92,
    quality: 1080
  }
}

function makeBaseWatchingCard(id: number): MovieItem {
  return {
    id,
    title: `Item ${id}`,
    type: 'movie',
    year: 0,
    plot: '',
    posters: { small: '', medium: '', big: '' },
    rating: 0,
    imdbRating: 0,
    kinopoiskRating: 0,
    ratingPercentage: 0,
    quality: 0
  }
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

describe('Wave 3 Astra Round 2 Regressions — Cache, PosterImage, Subtitles & Bounded Responses (#60, #62, #65, #67)', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    localStorage.clear()
    invalidateCache()
    clearTokens()
    saveTokens({
      accessToken: 'test-access',
      refreshToken: 'test-refresh',
      expiresAt: Date.now() + 3600_000
    })
  })

  afterEach(() => {
    cleanup()
    global.fetch = originalFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('Astra R2 #4 (#60): Stale OLD fetchItemCardMeta never leaks into watching_v2 even when NEW getItem exceeds LRU weight cap', () => {
    it('returns fresher year 2026 in getWatching & watching_v2 when NEW normal getItem wins before OLD meta resolves', async () => {
      setCache('watching_base_v2', [makeBaseWatchingCard(77)])

      let resolveOld!: (res: Response) => void
      let resolveNew!: (res: Response) => void
      let callCount = 0

      global.fetch = vi.fn(() => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>((resolve) => { resolveOld = resolve })
        }
        return new Promise<Response>((resolve) => { resolveNew = resolve })
      }) as typeof global.fetch

      const watchingPromise = getWatching({ concurrency: 1 })
      await waitFor(() => expect(callCount).toBe(1))

      const refreshPromise = getItem(77, { refresh: true })
      await waitFor(() => expect(callCount).toBe(2))

      // NEW full item (2026) finishes first.
      resolveNew(jsonResponse({ item: makeRawItem(77, 2026) }))
      const refreshed = await refreshPromise
      expect(refreshed.year).toBe(2026)

      // Slow OLD meta fetch (2001) resolves second.
      resolveOld(jsonResponse({ item: makeRawItem(77, 2001) }))
      const watchingResult = await watchingPromise

      expect(getCached<{ year: number }>('item:nolinks:77')?.year).toBe(2026)
      expect(getCached<{ year: number }>('item-meta:77')?.year).toBe(2026)
      expect(watchingResult[0].year).toBe(2026)
      expect(getCached<MovieItem[]>('watching_v2')?.[0].year).toBe(2026)
      expect((await getWatching())[0].year).toBe(2026)
    })

    it('bumps item-meta:77 revision and publishes 2026 even when NEW getItem has a 1.1M-char plot exceeding LRU weight limit', async () => {
      setCache('watching_base_v2', [makeBaseWatchingCard(77)])

      let resolveOld!: (res: Response) => void
      let resolveNew!: (res: Response) => void
      let callCount = 0

      global.fetch = vi.fn(() => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>((resolve) => { resolveOld = resolve })
        }
        return new Promise<Response>((resolve) => { resolveNew = resolve })
      }) as typeof global.fetch

      const watchingPromise = getWatching({ concurrency: 1 })
      await waitFor(() => expect(callCount).toBe(1))

      const refreshPromise = getItem(77, { refresh: true })
      await waitFor(() => expect(callCount).toBe(2))

      // NEW oversized full item (~2.2 MB plot > 2 MiB LRU budget) finishes first.
      const hugePlot = 'A'.repeat(1_100_000)
      resolveNew(jsonResponse({ item: makeRawItem(77, 2026, hugePlot) }))
      const refreshed = await refreshPromise
      expect(refreshed.year).toBe(2026)
      expect(refreshed.plot.length).toBe(1_100_000)

      // Oversized full item is NOT cached in LRU (weight stays bounded), yet item-meta:77 IS updated to 2026!
      expect(getCached('item:nolinks:77')).toBeNull()
      expect(getCacheStats().totalWeight).toBeLessThanOrEqual(MAX_CACHE_WEIGHT_BYTES)
      expect(getCached<{ year: number }>('item-meta:77')?.year).toBe(2026)

      // Slow OLD meta fetch (2001) resolves second -> MUST lose revision race and return 2026!
      resolveOld(jsonResponse({ item: makeRawItem(77, 2001) }))
      const watchingResult = await watchingPromise

      expect(getCached<{ year: number }>('item-meta:77')?.year).toBe(2026)
      expect(watchingResult[0].year).toBe(2026)
      expect(getCached<MovieItem[]>('watching_v2')?.[0].year).toBe(2026)
      expect((await getWatching())[0].year).toBe(2026)
    })

    it.each([
      { label: 'normal NEW', plot: 'Fresh plot 2026', expectFullCached: true },
      { label: 'oversized NEW (1.1M-char plot skipped by LRU cap)', plot: 'B'.repeat(1_100_000), expectFullCached: false }
    ])('prefers updated item-meta:77 (2026) over earlier metas[0] snapshot (2001) while sibling item 78 is held ($label)', async ({ plot, expectFullCached }) => {
      setCache('watching_base_v2', [makeBaseWatchingCard(77), makeBaseWatchingCard(78)])

      let resolve78!: (res: Response) => void
      let fetch77Count = 0

      global.fetch = vi.fn((input) => {
        const url = String(input)
        if (url.includes('/items/77')) {
          fetch77Count += 1
          // First fetch (background enrichment) returns OLD 2001; second (refresh) returns NEW 2026.
          return Promise.resolve(jsonResponse({
            item: fetch77Count === 1 ? makeRawItem(77, 2001) : makeRawItem(77, 2026, plot)
          }))
        }
        if (url.includes('/items/78')) {
          return new Promise<Response>((resolve) => { resolve78 = resolve })
        }
        return Promise.resolve(jsonResponse({ item: makeRawItem(99, 2020) }))
      }) as typeof global.fetch

      const watchingPromise = getWatching({ concurrency: 3 })

      // Wait until item 77 resolved OLD (2001) into item-meta:77 while sibling item 78 is still held.
      await waitFor(() => {
        expect(getCached<{ year: number }>('item-meta:77')?.year).toBe(2001)
        expect(typeof resolve78).toBe('function')
      })
      expect(getCached('watching_v2')).toBeNull()

      // Complete getItem(77, { refresh: true }) with NEW 2026 while item 78 is still pending.
      const refreshed = await getItem(77, { refresh: true })
      expect(refreshed.year).toBe(2026)
      expect(getCached<{ year: number }>('item-meta:77')?.year).toBe(2026)
      if (expectFullCached) {
        expect(getCached<{ year: number }>('item:nolinks:77')?.year).toBe(2026)
      } else {
        expect(getCached('item:nolinks:77')).toBeNull()
        expect(getCacheStats().totalWeight).toBeLessThanOrEqual(MAX_CACHE_WEIGHT_BYTES)
      }

      // Now release sibling item 78 -> getWatching, watching_v2, and subsequent reads MUST all report 2026!
      resolve78(jsonResponse({ item: makeRawItem(78, 2024) }))
      const watchingResult = await watchingPromise

      expect(watchingResult.find(i => i.id === 77)?.year).toBe(2026)
      expect(watchingResult.find(i => i.id === 78)?.year).toBe(2024)
      expect(getCached<MovieItem[]>('watching_v2')?.find(i => i.id === 77)?.year).toBe(2026)
      expect((await getWatching()).find(i => i.id === 77)?.year).toBe(2026)
    })
  })

  describe('Astra R2 #5 & #6 (#67): PosterImage A->B update never blanks B, fallback-only update preserves A, and stall hand-off defers wake', () => {
    it('preserves src=B when updating hung src=A -> src=B on same component with loading="eager" & maxRetries={0}', () => {
      vi.useFakeTimers()
      const origIO = globalThis.IntersectionObserver
      ;(globalThis as unknown as { IntersectionObserver: undefined }).IntersectionObserver = undefined

      try {
        const { container, rerender } = render(
          <PosterImage
            src="https://cdn.example/hung-a.jpg"
            alt="Channel"
            loading="eager"
            maxRetries={0}
          />
        )

        const imgA = container.querySelector('img') as HTMLImageElement
        expect(imgA.getAttribute('src')).toBe('https://cdn.example/hung-a.jpg')

        // Update same component instance & outer key from hung A to healthy B.
        rerender(
          <PosterImage
            src="https://cdn.example/healthy-b.jpg"
            alt="Channel"
            loading="eager"
            maxRetries={0}
          />
        )

        const imgB = container.querySelector('img') as HTMLImageElement
        expect(imgB).not.toBeNull()
        // New image B MUST keep its src untouched while old image A was aborted!
        expect(imgB.getAttribute('src')).toBe('https://cdn.example/healthy-b.jpg')
        expect(imgA.getAttribute('src')).toBeNull()
      } finally {
        ;(globalThis as unknown as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver = origIO
      }
    })

    it('keeps active src=A intact when only fallbackSrc changes, and uses the new fallback if A fails', () => {
      vi.useFakeTimers()
      const origIO = globalThis.IntersectionObserver
      ;(globalThis as unknown as { IntersectionObserver: undefined }).IntersectionObserver = undefined

      try {
        const { container, rerender } = render(
          <PosterImage
            src="https://cdn.example/primary-a.jpg"
            fallbackSrc="https://cdn.example/fallback-1.jpg"
            alt="Episode"
            loading="eager"
            maxRetries={0}
          />
        )

        const img = container.querySelector('img') as HTMLImageElement
        expect(img.getAttribute('src')).toBe('https://cdn.example/primary-a.jpg')

        // Update only fallbackSrc while primary A is still loading -> A MUST NOT be aborted/blanked!
        rerender(
          <PosterImage
            src="https://cdn.example/primary-a.jpg"
            fallbackSrc="https://cdn.example/fallback-2.jpg"
            alt="Episode"
            loading="eager"
            maxRetries={0}
          />
        )
        expect(img.getAttribute('src')).toBe('https://cdn.example/primary-a.jpg')

        // If A fails, it switches to the updated fallback-2.jpg (not stale fallback-1.jpg).
        act(() => {
          fireEvent.error(img)
          vi.advanceTimersByTime(50)
        })
        expect(img.getAttribute('src')).toBe('https://cdn.example/fallback-2.jpg')
      } finally {
        ;(globalThis as unknown as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver = origIO
      }
    })

    it('defers waking queued retries after stall abort so active retry count drops BEFORE next attempt starts (peak strictly <= 4)', () => {
      vi.useFakeTimers()
      const origIO = globalThis.IntersectionObserver
      ;(globalThis as unknown as { IntersectionObserver: undefined }).IntersectionObserver = undefined
      vi.spyOn(Math, 'random').mockReturnValue(0) // deterministic 400ms backoff for all 8

      const activeRetries = new Set<HTMLImageElement>()
      let peakActive = 0
      let tracking = false
      const events: Array<{ type: 'start' | 'abort'; active: number }> = []
      const origSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
      const origRemoveAttr = Element.prototype.removeAttribute

      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get() { return origSrcDesc.get!.call(this) },
        set(val: string) {
          origSrcDesc.set!.call(this, val)
          if (tracking && val) {
            activeRetries.add(this as HTMLImageElement)
            if (activeRetries.size > peakActive) peakActive = activeRetries.size
            events.push({ type: 'start', active: activeRetries.size })
          }
        }
      })
      const removeSpy = vi.spyOn(Element.prototype, 'removeAttribute').mockImplementation(function (this: Element, name: string) {
        if (tracking && name === 'src' && this instanceof HTMLImageElement && activeRetries.has(this)) {
          activeRetries.delete(this)
          events.push({ type: 'abort', active: activeRetries.size })
        }
        return origRemoveAttr.call(this, name)
      })

      try {
        const { container, unmount } = render(
          <div>
            {Array.from({ length: 8 }, (_, i) => (
              <PosterImage
                key={i}
                src={`https://cdn.example/hung-${i}.jpg`}
                alt={`Hung ${i}`}
                loading="eager"
                maxRetries={2}
              />
            ))}
          </div>
        )

        const imgs = Array.from(container.querySelectorAll('img')) as HTMLImageElement[]
        tracking = true
        act(() => {
          imgs.forEach(img => fireEvent.error(img))
        })

        // At 400ms + 0ms defer -> first 4 retries start.
        act(() => {
          vi.advanceTimersByTime(450)
        })
        expect(activeRetries.size).toBe(4)
        expect(peakActive).toBe(4)

        // Advance right to the 5000ms stall timeout (400 + 5000 = 5400ms total; we are at 450ms -> +4955ms = 5405ms).
        // Immediately after stall abort (before rAF+16ms settle), all 4 hung retries MUST be aborted and activeRetries === 0!
        act(() => {
          vi.advanceTimersByTime(4955)
        })
        expect(activeRetries.size).toBe(0)
        expect(peakActive).toBe(4)

        // Now advance past deferred settle (rAF 16ms + setTimeout 16ms + applyReload 0ms -> 60ms):
        // Next 4 queued retries start cleanly AFTER all 4 previous aborts settled!
        act(() => {
          vi.advanceTimersByTime(60)
        })
        expect(activeRetries.size).toBe(4)
        expect(peakActive).toBe(4)

        // Verify no event ever saw active > 4!
        expect(Math.max(...events.map(e => e.active))).toBe(4)

        unmount()
        act(() => {
          vi.advanceTimersByTime(100)
        })
        expect(activeRetries.size).toBe(0)
      } finally {
        removeSpy.mockRestore()
        Object.defineProperty(HTMLImageElement.prototype, 'src', origSrcDesc)
        ;(globalThis as unknown as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver = origIO
      }
    })
  })

  describe('Astra R2 #7 & #8 (#62): Unseparated WebVTT cues capped strictly at 10,000 + standalone CR and tight --> supported', () => {
    it('splits 10,001 unseparated WebVTT cues and caps output Blob strictly at 10,000 cues with zero leaked --> lines', async () => {
      const unseparated = `WEBVTT\n\n${'00:00:00.000 --> 00:00:01.000\nX\n'.repeat(MAX_SUBTITLE_CUES + 1)}`

      expect(parseSubtitleCues(unseparated)).toHaveLength(MAX_SUBTITLE_CUES)

      const normalized = srtToVtt(unseparated, MAX_SUBTITLE_CUES)
      expect((normalized.match(/-->/g) || []).length).toBe(MAX_SUBTITLE_CUES)

      const capturedBlobs: Blob[] = []
      const origCreate = URL.createObjectURL
      URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
        if (blob instanceof Blob) capturedBlobs.push(blob)
        return `blob:unseparated-${capturedBlobs.length}`
      })

      try {
        global.fetch = vi.fn(async () => new Response(unseparated, {
          status: 200,
          headers: { 'content-type': 'text/vtt; charset=utf-8' }
        })) as typeof global.fetch

        const url = await convertSrtUrlToVtt('https://cdn.example/unseparated.vtt')
        expect(url).toBe('blob:unseparated-1')
        const vttText = await readBlobText(capturedBlobs[0])
        expect((vttText.match(/-->/g) || []).length).toBe(MAX_SUBTITLE_CUES)
      } finally {
        URL.createObjectURL = origCreate
      }
    })

    it('preserves playable WebVTT cues with standalone CR (\\r) line endings and tight --> without spaces', async () => {
      const crVtt = 'WEBVTT\r\r00:00:00.000 --> 00:00:01.000\rStandalone CR Cue\r\r'
      const tightVtt = 'WEBVTT\n\n00:00:00.000-->00:00:01.000 align:start\nTight Arrow Cue\n'

      expect(parseSubtitleCues(crVtt)).toEqual([
        { start: 0, end: 1, text: 'Standalone CR Cue' }
      ])
      expect(parseSubtitleCues(tightVtt)).toEqual([
        { start: 0, end: 1, text: 'Tight Arrow Cue' }
      ])

      const capturedBlobs: Blob[] = []
      const origCreate = URL.createObjectURL
      URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
        if (blob instanceof Blob) capturedBlobs.push(blob)
        return `blob:compat-${capturedBlobs.length}`
      })

      try {
        global.fetch = vi.fn(async (input) => new Response(
          String(input).includes('cr.vtt') ? crVtt : tightVtt,
          { status: 200, headers: { 'content-type': 'text/vtt' } }
        )) as typeof global.fetch

        await convertSrtUrlToVtt('https://cdn.example/cr.vtt')
        await convertSrtUrlToVtt('https://cdn.example/tight.vtt')

        const crOut = await readBlobText(capturedBlobs[0])
        expect(crOut).toContain('00:00:00.000 --> 00:00:01.000\nStandalone CR Cue')
        expect((crOut.match(/-->/g) || []).length).toBe(1)

        const tightOut = await readBlobText(capturedBlobs[1])
        expect(tightOut).toContain('00:00:00.000 --> 00:00:01.000 align:start\nTight Arrow Cue')
        expect((tightOut.match(/-->/g) || []).length).toBe(1)
      } finally {
        URL.createObjectURL = origCreate
      }
    })
  })

  describe('Astra R2 #9 (#62, #65): Refuses compressed gzip & unexposed CORS responses without getReader before arrayBuffer/text', () => {
    it('rejects gzip response with small Content-Length (5 MiB uncompressed) without calling arrayBuffer() or text()', async () => {
      const fiveMiB = Buffer.alloc(5 * 1024 * 1024, 65)
      const gzipped = zlib.gzipSync(fiveMiB)
      expect(gzipped.byteLength).toBeLessThan(20_000)

      const arrayBufferSpy = vi.fn(async () => fiveMiB.buffer.slice(fiveMiB.byteOffset, fiveMiB.byteOffset + fiveMiB.byteLength))
      const textSpy = vi.fn(async () => fiveMiB.toString('utf8'))
      const jsonSpy = vi.fn(async () => ({}))

      const compressedNoStream = {
        ok: true,
        status: 200,
        type: 'basic',
        body: null,
        headers: new Headers({
          'content-encoding': 'gzip',
          'content-length': String(gzipped.byteLength)
        }),
        arrayBuffer: arrayBufferSpy,
        text: textSpy,
        json: jsonSpy
      } as unknown as Response

      await expect(readBoundedResponseBytes(compressedNoStream, 4 * 1024 * 1024)).rejects.toBeInstanceOf(ResponseTooLargeError)
      await expect(readBoundedJson(compressedNoStream, 4 * 1024 * 1024)).rejects.toBeInstanceOf(ResponseTooLargeError)
      expect(arrayBufferSpy).not.toHaveBeenCalled()
      expect(textSpy).not.toHaveBeenCalled()
      expect(jsonSpy).not.toHaveBeenCalled()

      // Cross-origin CORS response with Content-Length but no exposed Content-Encoding: identity is also refused!
      const corsHiddenEncoding = {
        ok: true,
        status: 200,
        type: 'cors',
        body: null,
        headers: new Headers({
          'content-length': String(gzipped.byteLength)
        }),
        arrayBuffer: arrayBufferSpy,
        text: textSpy
      } as unknown as Response

      await expect(readBoundedResponseBytes(corsHiddenEncoding, 4 * 1024 * 1024)).rejects.toBeInstanceOf(ResponseTooLargeError)
      expect(arrayBufferSpy).not.toHaveBeenCalled()
      expect(textSpy).not.toHaveBeenCalled()

      // Same-origin proven uncompressed response without stream still works cleanly.
      const plainBytes = new TextEncoder().encode('{"ok":true}')
      const plainNoStream = {
        ok: true,
        status: 200,
        type: 'basic',
        body: null,
        headers: new Headers({
          'content-length': String(plainBytes.byteLength)
        }),
        arrayBuffer: vi.fn(async () => plainBytes.buffer.slice(plainBytes.byteOffset, plainBytes.byteOffset + plainBytes.byteLength))
      } as unknown as Response

      expect(await readBoundedJson<{ ok: boolean }>(plainNoStream, 1024)).toEqual({ ok: true })
    })
  })
})
