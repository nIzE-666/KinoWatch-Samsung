import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, cleanup, act } from '@testing-library/preact'
import { h } from 'preact'
import { I18nProvider } from '../src/i18n/context'
import { MainScreen } from '../src/screens/MainScreen'
import { CategoryScreen } from '../src/screens/CategoryScreen'
import { PlayerScreen } from '../src/screens/PlayerScreen'
import { PosterImage } from '../src/components/PosterImage'
import {
  invalidateCache,
  getCached,
  getCacheStats,
  MAX_CACHE_WEIGHT_BYTES,
  setCache,
  withInflight
} from '../src/api/cache'
import { fetchItemCardMeta, getItem } from '../src/api/kinopub'
import { saveTokens, clearTokens } from '../src/storage'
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

function makeRawMovie(id: number, title = `Item ${id}`) {
  return {
    id,
    title,
    type: 'movie',
    year: 2024,
    plot: `Full plot for ${title}`,
    posters: {
      small: `https://img.test/${id}-s.jpg`,
      medium: `https://img.test/${id}-m.jpg`,
      big: `https://img.test/${id}-b.jpg`,
      wide: `https://img.test/${id}-w.jpg`
    },
    rating: 8.1,
    imdb_rating: 8.2,
    kinopoisk_rating: 8.0,
    rating_percentage: 90,
    quality: 1080,
    cast: 'Actor One, Actor Two',
    director: 'Director One',
    genres: [{ id: 1, title: 'Drama' }],
    countries: [{ id: 1, title: 'USA' }],
    seasons: [{ number: 1, title: 'Season 1', episodes: [{ id: 1001, number: 1, title: 'Ep 1', duration: 3000, watched: 0, files: [] }] }]
  }
}

describe('Wave 3 Astra Round 1 Regressions — API, Cache, Media & PosterImage (#59-#67)', () => {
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

  describe('Astra #5 (#60): MainScreen & CategoryScreen abort watching enrichment on unmount + withInflight isolation', () => {
    it('stops remaining watching enrichment requests when MainScreen unmounts and never caches watching_v2', async () => {
      const watchingMovies = Array.from({ length: 15 }, (_, i) => ({
        id: 200 + i,
        title: `Watching ${i + 1}`,
        type: 'movie',
        posters: { small: '', medium: '', big: '' },
        time: 120,
        duration: 3600
      }))
      const heldItemResolvers: Array<() => void> = []
      const requestedItemIds: number[] = []

      global.fetch = vi.fn((input) => {
        const url = String(input)
        if (url.includes('/watching/movies')) {
          return Promise.resolve(jsonResponse({ items: watchingMovies }))
        }
        if (url.includes('/watching/serials')) {
          return Promise.resolve(jsonResponse({ items: [] }))
        }
        if (url.includes('/items/fresh') || url.includes('/items/popular') || url.includes('/items?')) {
          return Promise.resolve(jsonResponse({ items: [], pagination: { current: 1, total: 1, perpage: 20, total_items: 0 } }))
        }
        const itemMatch = url.match(/\/items\/(\d+)/)
        if (itemMatch) {
          const id = Number(itemMatch[1])
          requestedItemIds.push(id)
          return new Promise<Response>((resolve) => {
            heldItemResolvers.push(() => resolve(jsonResponse({ item: makeRawMovie(id) })))
          })
        }
        return Promise.resolve(jsonResponse({ items: [] }))
      }) as typeof global.fetch

      const { unmount } = render(
        <I18nProvider>
          <MainScreen
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )

      // Concurrency 3 -> first 3 enrichment item requests start and stay held.
      await waitFor(() => {
        expect(requestedItemIds.length).toBe(3)
      })

      unmount()

      // Resolve the 3 already-started requests -> worker pool must NOT pull items 4..15.
      heldItemResolvers.forEach(resolve => resolve())
      await new Promise(resolve => setTimeout(resolve, 40))

      expect(requestedItemIds.length).toBe(3)
      expect(getCached('watching_v2')).toBeNull()
    })

    it('stops remaining watching enrichment requests when CategoryScreen(watching) unmounts', async () => {
      const watchingMovies = Array.from({ length: 15 }, (_, i) => ({
        id: 300 + i,
        title: `Cat Watching ${i + 1}`,
        type: 'movie',
        posters: { small: '', medium: '', big: '' },
        time: 120,
        duration: 3600
      }))
      const heldResolvers: Array<() => void> = []
      const requestedItemIds: number[] = []

      global.fetch = vi.fn((input) => {
        const url = String(input)
        if (url.includes('/watching/movies')) {
          return Promise.resolve(jsonResponse({ items: watchingMovies }))
        }
        if (url.includes('/watching/serials')) {
          return Promise.resolve(jsonResponse({ items: [] }))
        }
        const itemMatch = url.match(/\/items\/(\d+)/)
        if (itemMatch) {
          const id = Number(itemMatch[1])
          requestedItemIds.push(id)
          return new Promise<Response>((resolve) => {
            heldResolvers.push(() => resolve(jsonResponse({ item: makeRawMovie(id) })))
          })
        }
        return Promise.resolve(jsonResponse({ items: [] }))
      }) as typeof global.fetch

      const { unmount } = render(
        <I18nProvider>
          <CategoryScreen
            categoryId="watching"
            title="Watching"
            onSelectItem={vi.fn()}
            onNavigateToMenu={vi.fn()}
            isActive={true}
          />
        </I18nProvider>
      )

      await waitFor(() => {
        expect(requestedItemIds.length).toBe(3)
      })

      unmount()
      heldResolvers.forEach(resolve => resolve())
      await new Promise(resolve => setTimeout(resolve, 40))

      expect(requestedItemIds.length).toBe(3)
      expect(getCached('watching_v2')).toBeNull()
    })

    it('preserves shared withInflight result for second subscriber when first aborts', async () => {
      let resolveShared!: (val: string) => void
      const sharedFactory = vi.fn(() => new Promise<string>((resolve) => { resolveShared = resolve }))

      const ac1 = new AbortController()
      const ac2 = new AbortController()
      const p1 = withInflight('shared:key', sharedFactory, { signal: ac1.signal })
      const p2 = withInflight('shared:key', sharedFactory, { signal: ac2.signal })

      ac1.abort()
      await expect(p1).rejects.toThrow()

      resolveShared('delivered-to-sub-2')
      expect(await p2).toBe('delivered-to-sub-2')
      expect(sharedFactory).toHaveBeenCalledTimes(1)
    })
  })

  describe('Astra #6 (#60): Stale fetchItemCardMeta OLD cannot overwrite fresh getItem(refresh:true) NEW', () => {
    it('Order A: slow OLD fetchItemCardMeta resolving after NEW getItem(refresh:true) does not clobber item-meta', async () => {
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

      const oldPromise = fetchItemCardMeta(77)
      const newPromise = getItem(77, { refresh: true })
      await waitFor(() => expect(callCount).toBe(2))

      resolveNew(jsonResponse({ item: makeRawMovie(77, 'NEW Title') }))
      const fullNew = await newPromise
      expect(fullNew.title).toBe('NEW Title')
      expect(fullNew.plot).toBe('Full plot for NEW Title')

      resolveOld(jsonResponse({ item: makeRawMovie(77, 'OLD Stale Title') }))
      await oldPromise

      const cachedMeta = getCached<Record<string, unknown>>('item-meta:77')
      expect(cachedMeta).not.toBeNull()
      expect(cachedMeta?.title).toBe('NEW Title')
      // Compact cold meta must NOT store heavy fields like plot/seasons/cast.
      expect('plot' in (cachedMeta || {})).toBe(false)
      expect('seasons' in (cachedMeta || {})).toBe(false)
      // Full item cache keeps complete data untouched.
      const cachedFull = getCached<Record<string, unknown>>('item:nolinks:77')
      expect(cachedFull?.title).toBe('NEW Title')
      expect(cachedFull?.plot).toBe('Full plot for NEW Title')
    })

    it('Order B: NEW getItem(refresh:true) resolving after OLD fetchItemCardMeta overwrites with NEW compact meta', async () => {
      let resolveNew!: (res: Response) => void
      let resolveOld!: (res: Response) => void
      let callCount = 0

      global.fetch = vi.fn(() => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>((resolve) => { resolveNew = resolve })
        }
        return new Promise<Response>((resolve) => { resolveOld = resolve })
      }) as typeof global.fetch

      const newPromise = getItem(77, { refresh: true })
      const oldPromise = fetchItemCardMeta(77)
      await waitFor(() => expect(callCount).toBe(2))

      resolveOld(jsonResponse({ item: makeRawMovie(77, 'OLD Title') }))
      await oldPromise

      resolveNew(jsonResponse({ item: makeRawMovie(77, 'NEW Title') }))
      await newPromise

      const cachedMeta = getCached<Record<string, unknown>>('item-meta:77')
      expect(cachedMeta?.title).toBe('NEW Title')
      expect('plot' in (cachedMeta || {})).toBe(false)
      const cachedFull = getCached<Record<string, unknown>>('item:nolinks:77')
      expect(cachedFull?.title).toBe('NEW Title')
      expect(cachedFull?.plot).toBe('Full plot for NEW Title')
    })
  })

  describe('Astra #8 & #9 (#67): PosterImage aborts hung loads before releasing slots & preserves unknown signed URLs', () => {
    it('aborts hung retry <img> loads before releasing slots so active retries never exceed 4 across stall intervals', () => {
      vi.useFakeTimers()
      const origIO = globalThis.IntersectionObserver
      ;(globalThis as unknown as { IntersectionObserver: undefined }).IntersectionObserver = undefined
      const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
      const offsetWidthReads = vi.fn(() => 240)
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        configurable: true,
        get: offsetWidthReads
      })

      const activeRetryElements = new Set<HTMLImageElement>()
      let peakActiveRetries = 0
      let trackingRetries = false
      const origSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
      const origRemoveAttr = Element.prototype.removeAttribute

      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get() {
          return origSrcDesc.get!.call(this)
        },
        set(val: string) {
          origSrcDesc.set!.call(this, val)
          if (trackingRetries && val) {
            activeRetryElements.add(this as HTMLImageElement)
            if (activeRetryElements.size > peakActiveRetries) {
              peakActiveRetries = activeRetryElements.size
            }
          }
        }
      })
      const removeSpy = vi.spyOn(Element.prototype, 'removeAttribute').mockImplementation(function (this: Element, name: string) {
        if (name === 'src' && this instanceof HTMLImageElement) {
          activeRetryElements.delete(this)
        }
        return origRemoveAttr.call(this, name)
      })

      try {
        const { container, unmount } = render(
          <div>
            {Array.from({ length: 8 }, (_, i) => (
              <PosterImage
                key={i}
                src={`https://cdn.example/poster-${i}.jpg`}
                alt={`Poster ${i}`}
                loading="eager"
                maxRetries={2}
              />
            ))}
          </div>
        )

        const imgs = Array.from(container.querySelectorAll('img')) as HTMLImageElement[]
        expect(imgs).toHaveLength(8)

        // All 8 fail initial 404 -> start tracking retry attempts strictly (max 4 concurrent).
        trackingRetries = true
        act(() => {
          imgs.forEach(img => fireEvent.error(img))
        })

        // Advance past initial backoff (400-600ms) so first 4 slots activate.
        act(() => {
          vi.advanceTimersByTime(800)
        })
        expect(activeRetryElements.size).toBe(4)
        expect(peakActiveRetries).toBe(4)

        // Advance past first 5s stall timeout -> hung first 4 abort BEFORE deferred wake starts next 4.
        act(() => {
          vi.advanceTimersByTime(5200)
        })
        expect(activeRetryElements.size).toBeLessThanOrEqual(4)
        expect(peakActiveRetries).toBe(4)

        // Advance through a second 5s stall cycle -> peak NEVER exceeds 4!
        act(() => {
          vi.advanceTimersByTime(5200)
        })
        expect(activeRetryElements.size).toBeLessThanOrEqual(4)
        expect(peakActiveRetries).toBe(4)

        // Unmount releases all active retries cleanly.
        unmount()
        act(() => {
          vi.advanceTimersByTime(100)
        })
        expect(activeRetryElements.size).toBe(0)

        // Zero synchronous offsetWidth layout reflow reads!
        expect(offsetWidthReads).not.toHaveBeenCalled()
      } finally {
        removeSpy.mockRestore()
        Object.defineProperty(HTMLImageElement.prototype, 'src', origSrcDesc)
        if (origOffsetWidth) {
          Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth)
        }
        ;(globalThis as unknown as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver = origIO
      }
    })

    it('preserves unknown signed query URLs (e.g. X-Goog-Signature) untouched on retry by default', () => {
      vi.useFakeTimers()
      const origIO = globalThis.IntersectionObserver
      ;(globalThis as unknown as { IntersectionObserver: undefined }).IntersectionObserver = undefined

      try {
        const signedUrl = 'https://storage.googleapis.com/bucket/poster.jpg?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Signature=abcdef1234&caption=hello%20world'
        const { container } = render(
          <PosterImage
            src={signedUrl}
            alt="Signed"
            loading="eager"
            maxRetries={1}
          />
        )

        const img = container.querySelector('img') as HTMLImageElement
        expect(img.getAttribute('src')).toBe(signedUrl)

        act(() => {
          fireEvent.error(img)
        })
        act(() => {
          vi.advanceTimersByTime(1000)
        })

        expect(img.getAttribute('src')).toBe(signedUrl)
        expect(img.getAttribute('src')).not.toContain('_kpuppy_retry')
      } finally {
        ;(globalThis as unknown as { IntersectionObserver: typeof IntersectionObserver }).IntersectionObserver = origIO
      }
    })
  })

  describe('Astra #10 (#62): 10,000-cue sequential cap across SRT, SRT->VTT, and direct WebVTT on PlayerScreen', () => {
    function buildManyCues(count: number, asVtt: boolean): string {
      const parts: string[] = asVtt ? ['WEBVTT\n\n'] : []
      for (let i = 0; i < count; i += 1) {
        const startSec = i
        const endSec = i + 1
        const hh = String(Math.floor(startSec / 3600)).padStart(2, '0')
        const mm = String(Math.floor((startSec % 3600) / 60)).padStart(2, '0')
        const ss = String(startSec % 60).padStart(2, '0')
        const ehh = String(Math.floor(endSec / 3600)).padStart(2, '0')
        const emm = String(Math.floor((endSec % 3600) / 60)).padStart(2, '0')
        const ess = String(endSec % 60).padStart(2, '0')
        if (asVtt) {
          parts.push(`${hh}:${mm}:${ss}.000 --> ${ehh}:${emm}:${ess}.000 align:middle line:90%\nCue ${i + 1}\n\n`)
        } else {
          parts.push(`${i + 1}\n${hh}:${mm}:${ss},000 --> ${ehh}:${emm}:${ess},000\nCue ${i + 1}\n\n`)
        }
      }
      return parts.join('')
    }

    it('caps parseSubtitleCues, srtToVtt, and convertSrtUrlToVtt (direct .vtt) at MAX_SUBTITLE_CUES (10,000) and preserves cue settings', async () => {
      const bigSrt = buildManyCues(MAX_SUBTITLE_CUES + 5, false)
      const parsed = parseSubtitleCues(bigSrt)
      expect(parsed).toHaveLength(MAX_SUBTITLE_CUES)

      const convertedSrt = srtToVtt(bigSrt)
      expect((convertedSrt.match(/-->/g) || []).length).toBe(MAX_SUBTITLE_CUES)

      const bigVtt = buildManyCues(MAX_SUBTITLE_CUES + 5, true)
      const capturedBlobs: Blob[] = []
      const origCreate = URL.createObjectURL
      const origRevoke = URL.revokeObjectURL
      URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
        if (blob instanceof Blob) capturedBlobs.push(blob)
        return `blob:test-vtt-${capturedBlobs.length}`
      })
      URL.revokeObjectURL = vi.fn()

      try {
        global.fetch = vi.fn(async () => new Response(bigVtt, {
          status: 200,
          headers: { 'content-type': 'text/vtt; charset=utf-8' }
        })) as typeof global.fetch

        const blobUrl = await convertSrtUrlToVtt('https://cdn.example/sub.vtt')
        expect(blobUrl).toBe('blob:test-vtt-1')
        expect(capturedBlobs).toHaveLength(1)
        const vttText = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result || ''))
          reader.onerror = () => reject(reader.error)
          reader.readAsText(capturedBlobs[0])
        })
        expect(vttText.startsWith('WEBVTT')).toBe(true)
        expect((vttText.match(/-->/g) || []).length).toBe(MAX_SUBTITLE_CUES)
        expect(vttText).toContain('align:middle line:90%')
        expect(vttText).not.toContain(`Cue ${MAX_SUBTITLE_CUES + 1}`)
      } finally {
        URL.createObjectURL = origCreate
        URL.revokeObjectURL = origRevoke
      }
    })

    it('routes direct .vtt subtitle tracks in PlayerScreen through bounded Blob conversion and revokes on unmount', async () => {
      const sampleVtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000 line:85%\nDirect VTT Cue\n'
      const origCreate = URL.createObjectURL
      const origRevoke = URL.revokeObjectURL
      URL.createObjectURL = vi.fn(() => 'blob:direct-vtt-bounded')
      URL.revokeObjectURL = vi.fn()

      try {
        global.fetch = vi.fn(async () => new Response(sampleVtt, {
          status: 200,
          headers: { 'content-type': 'text/vtt; charset=utf-8' }
        })) as typeof global.fetch

        const { container, unmount } = render(
          <I18nProvider>
            <PlayerScreen
              url="https://cdn.example/video.mp4"
              title="Direct VTT Movie"
              subtitles={[
                { lang: 'eng', shift: 0, embed: false, forced: false, file: 'en.vtt', url: 'https://cdn.example/en.vtt' }
              ]}
              onBack={vi.fn()}
            />
          </I18nProvider>
        )

        // Open subtitles panel via Subtitles button click and select the direct .vtt track.
        const subButton = container.querySelector('.player-hint-subtitles') as HTMLButtonElement
        expect(subButton).not.toBeNull()
        fireEvent.click(subButton)
        await waitFor(() => {
          expect(container.querySelectorAll('.player-panel-item').length).toBeGreaterThan(1)
        })
        const items = container.querySelectorAll('.player-panel-item')
        fireEvent.click(items[1])

        await waitFor(() => {
          const track = container.querySelector('track') as HTMLTrackElement | null
          expect(track?.getAttribute('src')).toBe('blob:direct-vtt-bounded')
        })
        expect(global.fetch).toHaveBeenCalledWith('https://cdn.example/en.vtt', expect.anything())

        unmount()
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:direct-vtt-bounded')
      } finally {
        URL.createObjectURL = origCreate
        URL.revokeObjectURL = origRevoke
      }
    })
  })

  describe('Astra #11 (#62, #65): Refuses unknown-size non-stream responses without calling arrayBuffer/text/json', () => {
    it('throws ResponseTooLargeError without invoking arrayBuffer, text, or json when body is absent and Content-Length is missing', async () => {
      const arrayBufferSpy = vi.fn(async () => new ArrayBuffer(5 * 1024 * 1024))
      const textSpy = vi.fn(async () => 'x'.repeat(5 * 1024 * 1024))
      const jsonSpy = vi.fn(async () => ({ huge: true }))

      const opaqueResponse = {
        ok: true,
        status: 200,
        body: null,
        headers: new Headers(),
        arrayBuffer: arrayBufferSpy,
        text: textSpy,
        json: jsonSpy
      } as unknown as Response

      await expect(readBoundedResponseBytes(opaqueResponse, 1024)).rejects.toBeInstanceOf(ResponseTooLargeError)
      await expect(readBoundedJson(opaqueResponse, 1024)).rejects.toBeInstanceOf(ResponseTooLargeError)

      expect(arrayBufferSpy).not.toHaveBeenCalled()
      expect(textSpy).not.toHaveBeenCalled()
      expect(jsonSpy).not.toHaveBeenCalled()
    })
  })

  describe('Astra #14 (#59): Oversized single cache entry does not evict existing LRU entries or exceed budget', () => {
    it('skips caching an entry heavier than MAX_CACHE_WEIGHT_BYTES while keeping prior LRU keys intact', () => {
      invalidateCache()
      setCache('useful-small', { title: 'Keep Me' }, 60_000)
      const before = getCacheStats()
      expect(before.size).toBe(1)

      // 2,097,152 chars ~= 4.19 MB UTF-16 weight > 2 MiB budget.
      setCache('giant-entry', 'x'.repeat(2_097_152), 60_000)

      expect(getCached('useful-small')).toEqual({ title: 'Keep Me' })
      expect(getCached('giant-entry')).toBeNull()
      const after = getCacheStats()
      expect(after.size).toBe(1)
      expect(after.totalWeight).toBeLessThanOrEqual(MAX_CACHE_WEIGHT_BYTES)
    })
  })

  describe('Astra #16 (#61): docs/PERFORMANCE.md buffer table, backlog & arithmetic match src/player/mseHls.ts', () => {
    it('documents 10/18/6 s (10 MB) VOD and 6/12/4 s (8 MB) Live with corrected 30 -> 16 MB (~-47%) math and pending TV note', () => {
      const perfDoc = fs.readFileSync(path.resolve(__dirname, '../docs/PERFORMANCE.md'), 'utf8')
      expect(perfDoc).toContain('maxBufferLength: 10')
      expect(perfDoc).toContain('maxMaxBufferLength: 18')
      expect(perfDoc).toContain('backBufferLength: 6')
      expect(perfDoc).toContain('maxBufferSize: 10 MB')
      expect(perfDoc).toContain('maxBufferLength: 6')
      expect(perfDoc).toContain('maxMaxBufferLength: 12')
      expect(perfDoc).toContain('backBufferLength: 4')
      expect(perfDoc).toContain('maxBufferSize: 8 MB')
      expect(perfDoc).toContain('30 MB')
      expect(perfDoc).toContain('16 MB')
      expect(perfDoc).toContain('47%')
      expect(perfDoc).toContain('nominal media-buffer estimates')
      expect(perfDoc).not.toContain('vs `35 MB`')
    })
  })
})
