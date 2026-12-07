import type { SelectOption } from './kinopub'

export const SPEEDTEST_DEFAULT_CK_SIZE = 4
export const SPEEDTEST_TIMEOUT_MS = 8000
export const SPEEDTEST_MAX_DURATION_MS = 4500

export type SpeedtestStatus = 'pending' | 'running' | 'done' | 'error' | 'aborted'

export interface SpeedtestServerOption extends SelectOption {
  location?: string
  code?: string
}

export interface SpeedtestResult {
  serverId: number
  label: string
  region: string | null
  status: SpeedtestStatus
  latencyMs: number | null
  speedMbps: number | null
  bytesRead: number
  error?: string
}

export interface SpeedtestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  maxDurationMs?: number
  ckSize?: number
  onProgress?: (result: SpeedtestResult, index: number, total: number) => void
}

const REGION_MATCHERS: Array<{ code: string; patterns: RegExp[] }> = [
  { code: 'nl', patterns: [/\bnetherlands\b/i, /\bholland\b/i, /\bamsterdam\b/i, /нидерланд/i, /нідерланд/i, /niederland/i, /\bnl\b/i] },
  { code: 'de', patterns: [/\bgermany\b/i, /\bfrankfurt\b/i, /\bberlin\b/i, /герман/i, /німеччин/i, /deutschland/i, /\bde\b/i] },
  { code: 'ru2', patterns: [/\brussia\s*2\b/i, /россия\s*2/i, /росія\s*2/i, /\bspb\b/i, /петербург/i, /\bru2\b/i] },
  { code: 'ru', patterns: [/\brussia\b/i, /\bmoscow\b/i, /росси/i, /росі/i, /москв/i, /russland/i, /\bru\b/i] },
  { code: 'fi', patterns: [/\bfinland\b/i, /\bhelsinki\b/i, /финлянд/i, /фінлянд/i, /finnland/i, /\bfi\b/i] },
  { code: 'us', patterns: [/\busa\b/i, /\bunited states\b/i, /\bamerica\b/i, /сша/i, /\bus\b/i] },
  { code: 'uk', patterns: [/\bunited kingdom\b/i, /\blondon\b/i, /\bbritain\b/i, /великобритан/i, /\buk\b/i, /\bgb\b/i] },
  { code: 'il', patterns: [/\bisrael\b/i, /израил/i, /ізраїл/i, /\bil\b/i] },
  { code: 'cz', patterns: [/\bczech/i, /\bprague\b/i, /чехи/i, /чехі/i, /tschech/i, /\bcz\b/i] },
  { code: 'pl', patterns: [/\bpoland\b/i, /\bwarsaw\b/i, /польш/i, /польщ/i, /polen/i, /\bpl\b/i] },
  { code: 'fr', patterns: [/\bfrance\b/i, /\bparis\b/i, /франц/i, /frankreich/i, /\bfr\b/i] },
  { code: 'se', patterns: [/\bsweden\b/i, /\bstockholm\b/i, /швеци/i, /швеці/i, /schweden/i, /\bse\b/i] },
  { code: 'lv', patterns: [/\blatvia\b/i, /\briga\b/i, /латви/i, /латві/i, /lettland/i, /\blv\b/i] },
  { code: 'ee', patterns: [/\bestonia\b/i, /\btallinn\b/i, /эстони/i, /естоні/i, /\bee\b/i] },
  { code: 'kz', patterns: [/\bkazakhstan\b/i, /казахстан/i, /\bkz\b/i] },
  { code: 'ua', patterns: [/\bukraine\b/i, /украин/i, /україн/i, /\bua\b/i] },
  { code: 'sg', patterns: [/\bsingapore\b/i, /сингапур/i, /сінгапур/i, /\bsg\b/i] },
  { code: 'jp', patterns: [/\bjapan\b/i, /япони/i, /японі/i, /\bjp\b/i] },
  { code: 'ca', patterns: [/\bcanada\b/i, /канад/i, /\bca\b/i] },
  { code: 'at', patterns: [/\baustria\b/i, /\bvienna\b/i, /австри/i, /австрі/i, /\bat\b/i] },
  { code: 'ch', patterns: [/\bswitzerland\b/i, /швейцар/i, /schweiz/i, /\bch\b/i] },
  { code: 'es', patterns: [/\bspain\b/i, /испани/i, /іспані/i, /spanien/i, /\bes\b/i] },
  { code: 'it', patterns: [/\bitaly\b/i, /итали/i, /італі/i, /italien/i, /\bit\b/i] }
]

const EXPLICIT_REGION_CODE = /^[a-z]{2,3}(?:[0-9]|-[a-z0-9]{1,8})?$/i

function normalizeRegionCode(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  if (EXPLICIT_REGION_CODE.test(trimmed)) return trimmed
  return null
}

/** Resolve a KinoPub serverLocation entry into a `cdntogo.net` speedtest region slug. */
export function resolveSpeedtestRegion(option: Pick<SpeedtestServerOption, 'label' | 'location' | 'code'>): string | null {
  const fromField = normalizeRegionCode(option.location) || normalizeRegionCode(option.code)
  if (fromField) return fromField

  const label = (option.label || '').trim()
  if (!label) return null

  const exactCode = normalizeRegionCode(label)
  if (exactCode) return exactCode

  const parenMatch = label.match(/\(([a-z]{2,3}(?:[0-9]|-[a-z0-9]{1,8})?)\)/i)
  if (parenMatch) {
    const parenCode = normalizeRegionCode(parenMatch[1])
    if (parenCode) return parenCode
  }

  for (const entry of REGION_MATCHERS) {
    if (entry.patterns.some(pattern => pattern.test(label))) {
      return entry.code
    }
  }
  return null
}

export function buildSpeedtestUrl(
  region: string,
  rand: string | number = Math.random().toFixed(12).slice(2),
  ckSize = SPEEDTEST_DEFAULT_CK_SIZE
): string {
  const safeRegion = region.trim().toLowerCase()
  const safeSize = Math.max(1, Math.min(8, Math.round(ckSize)))
  return `https://speed.${safeRegion}-static-1.cdntogo.net/speedtest/garbage.php?r=${encodeURIComponent(String(rand))}&ckSize=${safeSize}`
}

function getNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

/**
 * Low-memory, Chrome-69-safe speedtest probe for a single KinoPub CDN node.
 * Streams via ReadableStream.getReader() when available and discards chunks
 * immediately so ARMv7 TVs never buffer large payloads in JS heap.
 */
export async function measureServerSpeed(
  server: SpeedtestServerOption,
  options: Omit<SpeedtestOptions, 'onProgress'> = {}
): Promise<SpeedtestResult> {
  const region = resolveSpeedtestRegion(server)
  if (!region) {
    return {
      serverId: server.id,
      label: server.label,
      region: null,
      status: 'error',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0,
      error: 'Unknown server region'
    }
  }

  const externalSignal = options.signal
  if (externalSignal?.aborted) {
    return {
      serverId: server.id,
      label: server.label,
      region,
      status: 'aborted',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0
    }
  }

  const timeoutMs = options.timeoutMs ?? SPEEDTEST_TIMEOUT_MS
  const maxDurationMs = options.maxDurationMs ?? SPEEDTEST_MAX_DURATION_MS
  const ckSize = options.ckSize ?? SPEEDTEST_DEFAULT_CK_SIZE
  const url = buildSpeedtestUrl(region, undefined, ckSize)

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timedOut = false
  let onExternalAbort: (() => void) | null = null

  if (controller && externalSignal) {
    onExternalAbort = () => controller.abort()
    externalSignal.addEventListener('abort', onExternalAbort)
  }

  let timer = 0
  if (controller) {
    timer = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
  }

  const cleanup = () => {
    window.clearTimeout(timer)
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
      onExternalAbort = null
    }
  }

  let latencyMs: number | null = null
  let bytesRead = 0

  try {
    const startedAt = getNowMs()
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller ? controller.signal : externalSignal
    })

    const ttfbAt = getNowMs()
    latencyMs = Math.max(1, Math.round(ttfbAt - startedAt))

    if (!response.ok) {
      try {
        if (response.body && typeof response.body.cancel === 'function') {
          void response.body.cancel().catch(() => {})
        }
      } catch { /* ignore */ }
      return {
        serverId: server.id,
        label: server.label,
        region,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: `HTTP ${response.status}`
      }
    }

    const transferStart = ttfbAt
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader()
      try {
        while (true) {
          if (externalSignal?.aborted || timedOut) {
            await reader.cancel().catch(() => {})
            break
          }
          const chunk = await reader.read()
          if (chunk.done) break
          if (chunk.value && typeof chunk.value.byteLength === 'number') {
            bytesRead += chunk.value.byteLength
          }
          if (getNowMs() - transferStart >= maxDurationMs) {
            await reader.cancel().catch(() => {})
            break
          }
        }
      } finally {
        try { reader.releaseLock() } catch { /* ignore */ }
      }
    } else if (typeof response.arrayBuffer === 'function') {
      const buffer = await response.arrayBuffer()
      bytesRead = buffer.byteLength
    }

    if (externalSignal?.aborted) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        status: 'aborted',
        latencyMs,
        speedMbps: null,
        bytesRead
      }
    }

    if (timedOut && bytesRead <= 0) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: 'Timeout'
      }
    }

    if (bytesRead <= 0) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: 'Empty response'
      }
    }

    const elapsedMs = Math.max(1, getNowMs() - transferStart)
    const speedMbps = Math.round(((bytesRead * 8) / (elapsedMs * 1000)) * 10) / 10

    return {
      serverId: server.id,
      label: server.label,
      region,
      status: 'done',
      latencyMs,
      speedMbps,
      bytesRead
    }
  } catch (err) {
    if (externalSignal?.aborted) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        status: 'aborted',
        latencyMs,
        speedMbps: null,
        bytesRead
      }
    }
    return {
      serverId: server.id,
      label: server.label,
      region,
      status: 'error',
      latencyMs,
      speedMbps: null,
      bytesRead,
      error: timedOut ? 'Timeout' : (err instanceof Error ? err.message : 'Network error')
    }
  } finally {
    cleanup()
  }
}

/** Run speedtest sequentially across all provided servers to avoid saturating bandwidth or RAM. */
export async function runSpeedtest(
  servers: SpeedtestServerOption[],
  options: SpeedtestOptions = {}
): Promise<SpeedtestResult[]> {
  const results: SpeedtestResult[] = []
  const total = servers.length

  for (let i = 0; i < total; i++) {
    const server = servers[i]
    if (options.signal?.aborted) {
      const abortedResult: SpeedtestResult = {
        serverId: server.id,
        label: server.label,
        region: resolveSpeedtestRegion(server),
        status: 'aborted',
        latencyMs: null,
        speedMbps: null,
        bytesRead: 0
      }
      results.push(abortedResult)
      break
    }

    const runningResult: SpeedtestResult = {
      serverId: server.id,
      label: server.label,
      region: resolveSpeedtestRegion(server),
      status: 'running',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0
    }
    options.onProgress?.(runningResult, i, total)

    const measured = await measureServerSpeed(server, {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      maxDurationMs: options.maxDurationMs,
      ckSize: options.ckSize
    })
    results.push(measured)
    options.onProgress?.(measured, i, total)
    if (measured.status === 'aborted') break
  }

  return results
}

export function findFastestSpeedtestResult(results: SpeedtestResult[]): SpeedtestResult | null {
  let best: SpeedtestResult | null = null
  for (const result of results) {
    if (result.status !== 'done' || result.speedMbps === null) continue
    if (!best || result.speedMbps > (best.speedMbps ?? -1)) {
      best = result
    } else if (
      result.speedMbps === best.speedMbps &&
      result.latencyMs !== null &&
      (best.latencyMs === null || result.latencyMs < best.latencyMs)
    ) {
      best = result
    }
  }
  return best
}
