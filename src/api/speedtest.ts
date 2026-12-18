import type { SelectOption } from './kinopub'

export const SPEEDTEST_DEFAULT_CK_SIZE = 2
export const SPEEDTEST_TIMEOUT_MS = 18000
export const SPEEDTEST_CONNECT_TIMEOUT_MS = 6500
export const SPEEDTEST_MAX_DURATION_MS = 4500
export const SPEEDTEST_MIN_PARTIAL_BYTES = 65536
export const SPEEDTEST_MIN_BYTES = SPEEDTEST_MIN_PARTIAL_BYTES

const INVALID_SPEEDTEST_CONTENT_TYPE = /^(?:text\/|application\/(?:xhtml\+xml|xml|json)\b)/i

function isInvalidSpeedtestContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false
  return INVALID_SPEEDTEST_CONTENT_TYPE.test(contentType.trim())
}

const SPEEDTEST_PREFIX_INSPECT_BYTES = 256

function looksLikeHtmlOrTextError(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, SPEEDTEST_PREFIX_INSPECT_BYTES)
  let start = 0
  if (limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3
  }
  while (start < limit && (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)) {
    start += 1
  }
  if (start >= limit) return false
  // Check for '<' (HTML/XML document) prefix.
  if (bytes[start] !== 0x3c) return false
  let prefix = ''
  for (let i = start; i < Math.min(start + 16, limit); i += 1) {
    prefix += String.fromCharCode(bytes[i])
  }
  return /^<(?:!doctype|html|head|body|title|xml|\?xml)/i.test(prefix)
}

export type SpeedtestStatus = 'pending' | 'running' | 'done' | 'error' | 'aborted'

export interface SpeedtestServerOption extends SelectOption {
  location?: string
  code?: string
}

export interface SpeedtestResult {
  serverId: number
  label: string
  region: string | null
  host?: string | null
  status: SpeedtestStatus
  latencyMs: number | null
  speedMbps: number | null
  bytesRead: number
  error?: string
}

export interface SpeedtestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  connectTimeoutMs?: number
  maxDurationMs?: number
  ckSize?: number
  activeStreamUrl?: string
  onProgress?: (result: SpeedtestResult, index: number, total: number) => void
}

/**
 * Verified active `cdntogo.net` speedtest hosts per region (zero-padded city
 * prefixes that return HTTP 200 with `Access-Control-Allow-Origin: *`).
 */
export const REGION_SPEEDTEST_HOSTS: Record<string, string[]> = {
  nl: [
    'speed.ams-static-01.cdntogo.net',
    'speed.ams-static-02.cdntogo.net',
    'speed.ams-static-03.cdntogo.net'
  ],
  ams: [
    'speed.ams-static-01.cdntogo.net',
    'speed.ams-static-02.cdntogo.net',
    'speed.ams-static-03.cdntogo.net'
  ],
  ru: [
    'speed.msk-static-06.cdntogo.net',
    'speed.msk-static-07.cdntogo.net',
    'speed.msk-static-05.cdntogo.net'
  ],
  msk: [
    'speed.msk-static-06.cdntogo.net',
    'speed.msk-static-07.cdntogo.net',
    'speed.msk-static-05.cdntogo.net'
  ],
  ru2: [
    'speed.spb-static-01.cdntogo.net',
    'speed.msk-static-06.cdntogo.net',
    'speed.msk-static-07.cdntogo.net'
  ],
  de: [
    'speed.fra-static-01.cdntogo.net',
    'speed.ger-static-01.cdntogo.net',
    'speed.de-static-01.cdntogo.net'
  ],
  fra: [
    'speed.fra-static-01.cdntogo.net',
    'speed.ger-static-01.cdntogo.net',
    'speed.de-static-01.cdntogo.net'
  ],
  ger: [
    'speed.fra-static-01.cdntogo.net',
    'speed.ger-static-01.cdntogo.net',
    'speed.de-static-01.cdntogo.net'
  ]
}

const REGION_MATCHERS: Array<{ code: string; patterns: RegExp[] }> = [
  { code: 'nl', patterns: [/\bnetherlands\b/i, /\bholland\b/i, /\bamsterdam\b/i, /\bams\b/i, /нидерланд/i, /нідерланд/i, /niederland/i, /\bnl\b/i] },
  { code: 'de', patterns: [/\bgermany\b/i, /\bfrankfurt\b/i, /\bberlin\b/i, /\bfra\b/i, /\bger\b/i, /герман/i, /німеччин/i, /deutschland/i, /\bde\b/i] },
  { code: 'ru2', patterns: [/\brussia\s*2\b/i, /россия\s*2/i, /росія\s*2/i, /\bspb\b/i, /петербург/i, /\bru2\b/i] },
  { code: 'ru', patterns: [/\brussia\b/i, /\bmoscow\b/i, /\bmsk\b/i, /росси/i, /росі/i, /москв/i, /russland/i, /\bru\b/i] },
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

const REGION_HOST_PREFIXES: Record<string, string[]> = {
  nl: ['ams', 'nl'],
  ams: ['ams', 'nl'],
  ru: ['msk', 'ru'],
  ru2: ['spb', 'msk', 'ru'],
  msk: ['msk', 'ru'],
  de: ['fra', 'ger', 'de'],
  fra: ['fra', 'ger', 'de'],
  ger: ['fra', 'ger', 'de']
}

const EXPLICIT_REGION_CODE = /^[a-z]{2,3}(?:[0-9]|-[a-z0-9]{1,8})?$/i
const STATIC_NODE_PATTERN = /([a-z]+-static-\d+)/i

function normalizeRegionCode(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  if (STATIC_NODE_PATTERN.test(trimmed)) {
    const match = trimmed.match(STATIC_NODE_PATTERN)
    if (match) return match[1].toLowerCase()
  }
  if (EXPLICIT_REGION_CODE.test(trimmed)) return trimmed
  return null
}

/** Extract an active `cdntogo.net` speedtest host from a stream URL or hostname containing `<prefix>-static-<num>`. */
export function extractSpeedtestHostFromUrl(urlOrHost?: string | null): string | null {
  if (typeof urlOrHost !== 'string') return null
  const trimmed = urlOrHost.trim()
  if (!trimmed) return null
  let host = trimmed
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    try {
      host = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed).hostname
    } catch {
      return null
    }
  }
  const match = host.match(STATIC_NODE_PATTERN)
  if (!match) return null
  return `speed.${match[1].toLowerCase()}.cdntogo.net`
}

/** Resolve a KinoPub serverLocation entry into a region slug or explicit static node slug. */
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

/** Return ordered candidate speedtest hosts for a resolved region, optionally prioritizing a matching stream host. */
export function getSpeedtestCandidateHosts(region: string, activeStreamUrl?: string): string[] {
  const safeRegion = region.trim().toLowerCase()
  const hosts: string[] = []

  const streamHost = extractSpeedtestHostFromUrl(activeStreamUrl)
  if (streamHost) {
    const streamPrefixMatch = streamHost.match(/^speed\.([a-z]+)-static-\d+\.cdntogo\.net$/)
    const streamPrefix = streamPrefixMatch ? streamPrefixMatch[1] : ''
    const allowedPrefixes = REGION_HOST_PREFIXES[safeRegion] || [safeRegion]
    if (allowedPrefixes.includes(streamPrefix) || safeRegion === `${streamPrefix}-static-${streamHost.match(/-(\d+)\./)?.[1] || ''}`) {
      hosts.push(streamHost)
    }
  }

  if (STATIC_NODE_PATTERN.test(safeRegion)) {
    const match = safeRegion.match(STATIC_NODE_PATTERN)
    if (match) {
      hosts.push(`speed.${match[1].toLowerCase()}.cdntogo.net`)
    }
  } else if (REGION_SPEEDTEST_HOSTS[safeRegion]) {
    hosts.push(...REGION_SPEEDTEST_HOSTS[safeRegion])
  } else if (safeRegion) {
    hosts.push(
      `speed.${safeRegion}-static-01.cdntogo.net`,
      `speed.${safeRegion}-static-1.cdntogo.net`
    )
  }

  return Array.from(new Set(hosts))
}

export function buildSpeedtestUrlForHost(
  host: string,
  rand: string | number = Math.random().toFixed(12).slice(2),
  ckSize = SPEEDTEST_DEFAULT_CK_SIZE
): string {
  const safeHost = host.trim().toLowerCase()
  const safeSize = Math.max(1, Math.min(8, Math.round(ckSize)))
  return `https://${safeHost}/speedtest/garbage.php?r=${encodeURIComponent(String(rand))}&ckSize=${safeSize}`
}

export function buildSpeedtestUrl(
  region: string,
  rand: string | number = Math.random().toFixed(12).slice(2),
  ckSize = SPEEDTEST_DEFAULT_CK_SIZE,
  activeStreamUrl?: string
): string {
  const host = getSpeedtestCandidateHosts(region, activeStreamUrl)[0] || `speed.${region.trim().toLowerCase()}-static-01.cdntogo.net`
  return buildSpeedtestUrlForHost(host, rand, ckSize)
}

function getNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

async function probeSpeedtestHost(
  server: SpeedtestServerOption,
  region: string,
  host: string,
  options: Omit<SpeedtestOptions, 'onProgress' | 'activeStreamUrl'>
): Promise<SpeedtestResult> {
  const externalSignal = options.signal
  if (externalSignal?.aborted) {
    return {
      serverId: server.id,
      label: server.label,
      region,
      host,
      status: 'aborted',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0
    }
  }

  const timeoutMs = options.timeoutMs ?? SPEEDTEST_TIMEOUT_MS
  const connectTimeoutMs = Math.min(timeoutMs, options.connectTimeoutMs ?? SPEEDTEST_CONNECT_TIMEOUT_MS)
  const maxDurationMs = options.maxDurationMs ?? SPEEDTEST_MAX_DURATION_MS
  const ckSize = options.ckSize ?? SPEEDTEST_DEFAULT_CK_SIZE
  const url = buildSpeedtestUrlForHost(host, undefined, ckSize)

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timedOut = false
  let onExternalAbort: (() => void) | null = null

  if (controller && externalSignal) {
    onExternalAbort = () => controller.abort()
    externalSignal.addEventListener('abort', onExternalAbort)
  }

  let timer = 0
  const armTimer = (durationMs: number) => {
    window.clearTimeout(timer)
    if (!controller) return
    timer = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, Math.max(1, durationMs))
  }
  armTimer(connectTimeoutMs)

  const cleanup = () => {
    window.clearTimeout(timer)
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
      onExternalAbort = null
    }
  }

  let latencyMs: number | null = null
  let bytesRead = 0
  let transferStart = 0
  let transferStartWall = 0

  const buildCompletedResult = (): SpeedtestResult => {
    const perfElapsed = getNowMs() - transferStart
    const wallElapsed = Date.now() - transferStartWall
    const elapsedMs = Math.max(1, perfElapsed, wallElapsed)
    const speedMbps = Math.round(((bytesRead * 8) / (elapsedMs * 1000)) * 10) / 10
    return {
      serverId: server.id,
      label: server.label,
      region,
      host,
      status: 'done',
      latencyMs,
      speedMbps,
      bytesRead
    }
  }

  try {
    const startedAt = getNowMs()
    const startedWallAt = Date.now()
    const response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller ? controller.signal : externalSignal
    })

    const ttfbAt = getNowMs()
    const ttfbWallAt = Date.now()
    const ttfbPerfDelta = ttfbAt - startedAt
    const ttfbWallDelta = ttfbWallAt - startedWallAt
    latencyMs = Math.max(1, Math.round(Math.max(ttfbPerfDelta, ttfbWallDelta)))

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
        host,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: `HTTP ${response.status}`
      }
    }

    const contentType = response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('content-type')
      : null
    if (isInvalidSpeedtestContentType(contentType)) {
      try {
        if (response.body && typeof response.body.cancel === 'function') {
          void response.body.cancel().catch(() => {})
        }
      } catch { /* ignore */ }
      return {
        serverId: server.id,
        label: server.label,
        region,
        host,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: `Invalid content type (${contentType})`
      }
    }

    transferStart = ttfbAt
    transferStartWall = ttfbWallAt
    const spentBeforeTransfer = Math.max(0, ttfbPerfDelta, ttfbWallDelta)
    const transferBudgetMs = Math.min(Math.max(100, timeoutMs - spentBeforeTransfer), maxDurationMs)
    armTimer(transferBudgetMs)

    const prefixBuf = new Uint8Array(SPEEDTEST_PREFIX_INSPECT_BYTES)
    let prefixLen = 0
    let prefixCheckedComplete = false
    let detectedHtmlPayload = false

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
            if (!prefixCheckedComplete && chunk.value.byteLength > 0) {
              const remaining = SPEEDTEST_PREFIX_INSPECT_BYTES - prefixLen
              const copyLen = Math.min(chunk.value.byteLength, remaining)
              prefixBuf.set(chunk.value.subarray(0, copyLen), prefixLen)
              prefixLen += copyLen
              if (looksLikeHtmlOrTextError(prefixBuf.subarray(0, prefixLen))) {
                detectedHtmlPayload = true
                await reader.cancel().catch(() => {})
                break
              }
              if (prefixLen >= SPEEDTEST_PREFIX_INSPECT_BYTES) {
                prefixCheckedComplete = true
              }
            }
            bytesRead += chunk.value.byteLength
          }
          if (getNowMs() - transferStart >= maxDurationMs) {
            await reader.cancel().catch(() => {})
            controller?.abort()
            break
          }
        }
        if (!detectedHtmlPayload && !prefixCheckedComplete && prefixLen > 0) {
          if (looksLikeHtmlOrTextError(prefixBuf.subarray(0, prefixLen))) {
            detectedHtmlPayload = true
          }
        }
      } finally {
        try { reader.releaseLock() } catch { /* ignore */ }
      }
    } else if (typeof response.arrayBuffer === 'function') {
      const buffer = await response.arrayBuffer()
      bytesRead = buffer.byteLength
      if (bytesRead > 0 && looksLikeHtmlOrTextError(new Uint8Array(buffer))) {
        detectedHtmlPayload = true
      }
    }

    if (externalSignal?.aborted) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        host,
        status: 'aborted',
        latencyMs,
        speedMbps: null,
        bytesRead
      }
    }

    if (detectedHtmlPayload) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        host,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: 'Invalid HTML response'
      }
    }

    if (bytesRead <= 0) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        host,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead: 0,
        error: timedOut ? 'Timeout' : 'Empty response'
      }
    }

    if (bytesRead < SPEEDTEST_MIN_BYTES) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        host,
        status: 'error',
        latencyMs,
        speedMbps: null,
        bytesRead,
        error: timedOut ? 'Timeout' : 'Response too small'
      }
    }

    return buildCompletedResult()
  } catch (err) {
    if (externalSignal?.aborted) {
      return {
        serverId: server.id,
        label: server.label,
        region,
        host,
        status: 'aborted',
        latencyMs,
        speedMbps: null,
        bytesRead
      }
    }
    if (timedOut && latencyMs !== null && bytesRead >= SPEEDTEST_MIN_PARTIAL_BYTES) {
      return buildCompletedResult()
    }
    return {
      serverId: server.id,
      label: server.label,
      region,
      host,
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

/**
 * Low-memory, Chrome-69-safe speedtest probe for a single KinoPub CDN region.
 * Tries verified candidate hosts sequentially and falls back to the next host
 * in the region if a node fails or times out.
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
      host: null,
      status: 'error',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0,
      error: 'Unknown server region'
    }
  }

  const hosts = getSpeedtestCandidateHosts(region, options.activeStreamUrl)
  let lastResult: SpeedtestResult = {
    serverId: server.id,
    label: server.label,
    region,
    host: null,
    status: 'error',
    latencyMs: null,
    speedMbps: null,
    bytesRead: 0,
    error: 'No candidate hosts'
  }

  const totalBudgetMs = options.timeoutMs ?? SPEEDTEST_TIMEOUT_MS
  const baseConnectTimeoutMs = options.connectTimeoutMs ?? SPEEDTEST_CONNECT_TIMEOUT_MS
  const startedWallAt = Date.now()
  const startedPerfAt = getNowMs()

  for (let i = 0; i < hosts.length; i++) {
    const elapsedMs = Math.max(0, Date.now() - startedWallAt, getNowMs() - startedPerfAt)
    const remainingMs = totalBudgetMs - elapsedMs
    if (remainingMs <= 0) {
      break
    }
    const candidateConnectTimeoutMs = Math.min(baseConnectTimeoutMs, remainingMs)

    const result = await probeSpeedtestHost(server, region, hosts[i], {
      ...options,
      timeoutMs: remainingMs,
      connectTimeoutMs: candidateConnectTimeoutMs
    })
    lastResult = result
    if (result.status === 'done' || result.status === 'aborted') {
      return result
    }
  }

  return lastResult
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
        host: null,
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
      host: null,
      status: 'running',
      latencyMs: null,
      speedMbps: null,
      bytesRead: 0
    }
    options.onProgress?.(runningResult, i, total)

    const measured = await measureServerSpeed(server, {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      connectTimeoutMs: options.connectTimeoutMs,
      maxDurationMs: options.maxDurationMs,
      ckSize: options.ckSize,
      activeStreamUrl: options.activeStreamUrl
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
