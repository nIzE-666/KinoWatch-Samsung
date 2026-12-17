import { safeHostname } from './avplay'

export const CDN_PROBE_TIMEOUT_MS = 8000
export const CDN_PROBE_FAST_FAIL_MS = 3500
export const CDN_PROBE_RETRY_DELAY_MS = 300
const MAX_PLAYLIST_BYTES = 128 * 1024

export type CdnProbeResult =
  | { status: 'ok'; host: string; elapsedMs: number; httpStatus?: number }
  | { status: 'auth-expired'; host: string; elapsedMs: number; httpStatus: number }
  | { status: 'dead'; host: string; elapsedMs: number; reason: 'network' | 'http'; httpStatus?: number }
  | { status: 'slow'; host: string; elapsedMs: number }
  | { status: 'aborted' }

export interface CdnProbeOptions {
  timeoutMs?: number
  fastFailThresholdMs?: number
  retryDelayMs?: number
}

function getNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

function isPlaylistUrl(url: string): boolean {
  return /\.m3u8(?:\?|$|#)/i.test(url)
}

function isDeadHttpStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504
}

function isAuthExpiredHttpStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 410
}

function cancelBody(response: Response): void {
  try {
    if (response.body && typeof response.body.cancel === 'function') {
      void response.body.cancel().catch(() => {})
    }
  } catch { /* ignore */ }
}

async function readPlaylistTextBounded(response: Response): Promise<string> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        if (part.value && part.value.byteLength > 0) {
          const remaining = MAX_PLAYLIST_BYTES - total
          if (remaining <= 0) {
            await reader.cancel().catch(() => {})
            break
          }
          if (part.value.byteLength > remaining) {
            chunks.push(part.value.subarray(0, remaining))
            total += remaining
            await reader.cancel().catch(() => {})
            break
          }
          chunks.push(part.value)
          total += part.value.byteLength
        }
      }
    } finally {
      try { reader.releaseLock() } catch { /* ignore */ }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8').decode(merged)
  }
  if (typeof response.text === 'function') {
    const text = await response.text()
    return text.length > MAX_PLAYLIST_BYTES ? text.slice(0, MAX_PLAYLIST_BYTES) : text
  }
  return ''
}

function extractFirstPlaylistUri(playlistText: string, baseUrl: string): string | null {
  const lines = playlistText.replace(/\r/g, '').split('\n')
  let expectStreamUri = false
  let firstGenericUri: string | null = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        expectStreamUri = true
      }
      continue
    }
    try {
      const resolved = new URL(line, baseUrl).toString()
      if (!/^https?:\/\//i.test(resolved)) continue
      if (expectStreamUri) return resolved
      if (!firstGenericUri) firstGenericUri = resolved
    } catch {
      expectStreamUri = false
    }
  }
  return firstGenericUri
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    const onAbort = () => {
      window.clearTimeout(timer)
      resolve(false)
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, Math.max(1, ms))
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

interface SingleProbeAttempt {
  kind: 'ok' | 'auth_expired' | 'dead_http' | 'dead_network' | 'slow_network' | 'aborted'
  response?: Response
  effectiveUrl: string
  host: string
  httpStatus?: number
  attemptMs: number
}

async function fetchPlainOnce(
  url: string,
  signal: AbortSignal,
  externalSignal: AbortSignal | undefined,
  timedOutRef: { value: boolean },
  fastFailThresholdMs: number
): Promise<SingleProbeAttempt> {
  const host = safeHostname(url)
  const startedAt = getNowMs()
  try {
    // Plain CORS GET with no custom headers (e.g. no Range) avoids OPTIONS preflight on Chromium 69.
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      signal
    })
    const attemptMs = Math.max(1, Math.round(getNowMs() - startedAt))
    const effectiveUrl = response.url || url
    const effectiveHost = safeHostname(effectiveUrl) || host
    if (isAuthExpiredHttpStatus(response.status)) {
      cancelBody(response)
      return {
        kind: 'auth_expired',
        effectiveUrl,
        host: effectiveHost,
        httpStatus: response.status,
        attemptMs
      }
    }
    if (isDeadHttpStatus(response.status)) {
      cancelBody(response)
      return {
        kind: 'dead_http',
        effectiveUrl,
        host: effectiveHost,
        httpStatus: response.status,
        attemptMs
      }
    }
    return {
      kind: 'ok',
      response,
      effectiveUrl,
      host: effectiveHost,
      httpStatus: response.status,
      attemptMs
    }
  } catch {
    const attemptMs = Math.max(1, Math.round(getNowMs() - startedAt))
    if (externalSignal?.aborted) {
      return { kind: 'aborted', effectiveUrl: url, host, attemptMs }
    }
    if (timedOutRef.value || attemptMs >= fastFailThresholdMs) {
      return { kind: 'slow_network', effectiveUrl: url, host, attemptMs }
    }
    return { kind: 'dead_network', effectiveUrl: url, host, attemptMs }
  }
}

async function probeWithSingleRetry(
  url: string,
  signal: AbortSignal,
  externalSignal: AbortSignal | undefined,
  timedOutRef: { value: boolean },
  startedAt: number,
  fastFailThresholdMs: number,
  retryDelayMs: number,
  cancelOkBody: boolean
): Promise<{ result?: CdnProbeResult; okResponse?: Response; effectiveUrl?: string; host: string }> {
  const first = await fetchPlainOnce(url, signal, externalSignal, timedOutRef, fastFailThresholdMs)
  if (first.kind === 'aborted') return { result: { status: 'aborted' }, host: first.host }
  if (first.kind === 'auth_expired') {
    return {
      result: {
        status: 'auth-expired',
        host: first.host,
        elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)),
        httpStatus: first.httpStatus || 403
      },
      host: first.host
    }
  }
  if (first.kind === 'slow_network') {
    return {
      result: { status: 'slow', host: first.host, elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)) },
      host: first.host
    }
  }
  if (first.kind === 'ok' && first.response) {
    if (cancelOkBody || first.response.status >= 400) {
      cancelBody(first.response)
      return {
        result: {
          status: 'ok',
          host: first.host,
          elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)),
          httpStatus: first.httpStatus
        },
        host: first.host
      }
    }
    return { okResponse: first.response, effectiveUrl: first.effectiveUrl, host: first.host }
  }

  // Fast failure (ECONNRESET / TypeError in < fastFailThresholdMs or HTTP 502/503/504):
  // wait retryDelayMs and retry once to eliminate transient Wi-Fi glitches.
  const waited = await sleepAbortable(retryDelayMs, signal)
  if (!waited) {
    if (externalSignal?.aborted) return { result: { status: 'aborted' }, host: first.host }
    return {
      result: { status: 'slow', host: first.host, elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)) },
      host: first.host
    }
  }

  const second = await fetchPlainOnce(url, signal, externalSignal, timedOutRef, fastFailThresholdMs)
  const elapsedMs = Math.max(1, Math.round(getNowMs() - startedAt))
  if (second.kind === 'aborted') return { result: { status: 'aborted' }, host: second.host }
  if (second.kind === 'auth_expired') {
    return {
      result: {
        status: 'auth-expired',
        host: second.host,
        elapsedMs,
        httpStatus: second.httpStatus || 403
      },
      host: second.host
    }
  }
  if (second.kind === 'ok' && second.response) {
    if (cancelOkBody || second.response.status >= 400) {
      cancelBody(second.response)
      return {
        result: { status: 'ok', host: second.host, elapsedMs, httpStatus: second.httpStatus },
        host: second.host
      }
    }
    return { okResponse: second.response, effectiveUrl: second.effectiveUrl, host: second.host }
  }
  if (second.kind === 'dead_http') {
    return {
      result: { status: 'dead', host: second.host, elapsedMs, reason: 'http', httpStatus: second.httpStatus },
      host: second.host
    }
  }
  if (second.kind === 'dead_network') {
    return {
      result: { status: 'dead', host: second.host, elapsedMs, reason: 'network' },
      host: second.host
    }
  }
  // Timed out during retry after an initial fast failure -> treat as slow rather than false dead.
  return {
    result: { status: 'slow', host: second.host, elapsedMs },
    host: second.host
  }
}

/**
 * Advisory dead-CDN detector run in parallel while playback prepares at 0%.
 * Uses plain CORS GET (no Range header -> no OPTIONS preflight), cancels media
 * response bodies immediately on headers (0 media bytes buffered in JS heap),
 * and requires two fast failures before reporting `dead` so slow cold TLS (up
 * to 5.3s on healthy CDN nodes) never false-positives.
 */
export async function probeStreamCdn(
  streamUrl: string,
  signal?: AbortSignal,
  options: CdnProbeOptions = {}
): Promise<CdnProbeResult> {
  if (signal?.aborted) return { status: 'aborted' }
  const initialHost = safeHostname(streamUrl)
  if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) {
    return { status: 'ok', host: initialHost, elapsedMs: 0 }
  }

  const timeoutMs = options.timeoutMs ?? CDN_PROBE_TIMEOUT_MS
  const fastFailThresholdMs = options.fastFailThresholdMs ?? CDN_PROBE_FAST_FAIL_MS
  const retryDelayMs = options.retryDelayMs ?? CDN_PROBE_RETRY_DELAY_MS
  const startedAt = getNowMs()

  const controller = new AbortController()
  const timedOutRef = { value: false }
  const onExternalAbort = () => controller.abort()
  if (signal) {
    signal.addEventListener('abort', onExternalAbort)
  }
  const timer = window.setTimeout(() => {
    timedOutRef.value = true
    controller.abort()
  }, Math.max(1, timeoutMs))

  try {
    const initialIsPlaylist = isPlaylistUrl(streamUrl)
    const step1 = await probeWithSingleRetry(
      streamUrl,
      controller.signal,
      signal,
      timedOutRef,
      startedAt,
      fastFailThresholdMs,
      retryDelayMs,
      !initialIsPlaylist
    )
    if (step1.result) return step1.result
    if (!step1.okResponse) {
      return { status: 'ok', host: step1.host, elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)) }
    }

    const effective1 = step1.effectiveUrl || streamUrl
    const contentType1 = (step1.okResponse.headers?.get?.('content-type') || '').toLowerCase()
    const isM3u8Step1 = isPlaylistUrl(effective1) || contentType1.includes('mpegurl')
    if (!isM3u8Step1) {
      cancelBody(step1.okResponse)
      return {
        status: 'ok',
        host: step1.host,
        elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)),
        httpStatus: step1.okResponse.status
      }
    }

    const text1 = await readPlaylistTextBounded(step1.okResponse)
    if (signal?.aborted) return { status: 'aborted' }
    if (timedOutRef.value) {
      return { status: 'slow', host: step1.host, elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)) }
    }

    let targetUrl = extractFirstPlaylistUri(text1, effective1)
    if (!targetUrl) {
      return {
        status: 'ok',
        host: step1.host,
        elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)),
        httpStatus: step1.okResponse.status
      }
    }

    let currentHost = step1.host

    // Follow 1 bounded hop if a master playlist points to a variant .m3u8 on the same OR another host.
    if (isPlaylistUrl(targetUrl)) {
      const hop = await probeWithSingleRetry(
        targetUrl,
        controller.signal,
        signal,
        timedOutRef,
        startedAt,
        fastFailThresholdMs,
        retryDelayMs,
        false
      )
      if (hop.result) return hop.result
      if (hop.okResponse) {
        const effectiveHop = hop.effectiveUrl || targetUrl
        currentHost = hop.host
        const hopContentType = (hop.okResponse.headers?.get?.('content-type') || '').toLowerCase()
        if (isPlaylistUrl(effectiveHop) || hopContentType.includes('mpegurl')) {
          const hopText = await readPlaylistTextBounded(hop.okResponse)
          if (signal?.aborted) return { status: 'aborted' }
          if (timedOutRef.value) {
            return { status: 'slow', host: currentHost, elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)) }
          }
          const nextUri = extractFirstPlaylistUri(hopText, effectiveHop)
          if (nextUri) {
            targetUrl = nextUri
          } else {
            return {
              status: 'ok',
              host: currentHost,
              elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)),
              httpStatus: hop.okResponse.status
            }
          }
        } else {
          cancelBody(hop.okResponse)
          return {
            status: 'ok',
            host: currentHost,
            elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt)),
            httpStatus: hop.okResponse.status
          }
        }
      }
    }

    // Probe the actual media segment URL regardless of whether it shares the playlist host or
    // resides on a separate CDN host, cancelling response body immediately on headers.
    const step2 = await probeWithSingleRetry(
      targetUrl,
      controller.signal,
      signal,
      timedOutRef,
      startedAt,
      fastFailThresholdMs,
      retryDelayMs,
      true
    )
    return step2.result || {
      status: 'ok',
      host: step2.host,
      elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt))
    }
  } catch {
    if (signal?.aborted) return { status: 'aborted' }
    return {
      status: 'slow',
      host: initialHost,
      elapsedMs: Math.max(1, Math.round(getNowMs() - startedAt))
    }
  } finally {
    window.clearTimeout(timer)
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort)
    }
  }
}
