#!/usr/bin/env node
/**
 * Hardened temporary local diagnostic receiver for Samsung TV development sessions (#79).
 *
 * Security:
 *  - Strict per-event schema matching src/tizen/diagnostics.ts (preserves live/VOD
 *    switch params: from, to, engine, refresh, stage, code, elapsedMs, etc., while
 *    scrubbing URLs/headers and rejecting unknown events or out-of-range values).
 *  - Rejects wildcard `Access-Control-Allow-Origin: *` in favor of explicit allowlisted origins.
 *  - Requires a per-session one-time token (`X-Kinowatch-Diag-Token` header or `?token=` query).
 *  - Binds strictly to configured local interface (`KINOWATCH_DIAG_HOST`, default `127.0.0.1`),
 *    never silently binding `0.0.0.0`.
 */
import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { isIP } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const AVPLAY_STATES = new Set(['NONE', 'IDLE', 'READY', 'PLAYING', 'PAUSED', 'UNKNOWN'])
const STREAM_KINDS = new Set(['hls', 'mp4', 'other'])
const LIVE_ENGINES = new Set(['mse', 'avplay'])
const ALL_ENGINES = new Set(['mse', 'avplay', 'html'])
const DISPLAY_MODES = new Set(['letterbox', 'fullscreen', 'auto'])
const DISPLAY_METHODS = new Set([
  'PLAYER_DISPLAY_MODE_LETTER_BOX',
  'PLAYER_DISPLAY_MODE_FULL_SCREEN',
  'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO'
])
const STARTUP_STAGES = new Set(['connecting', 'preparing', 'buffering', 'resuming', 'playback'])

const EVENT_SCHEMAS = {
  'display-mode': {
    mode: { kind: 'enum', values: DISPLAY_MODES },
    method: { kind: 'enum', values: DISPLAY_METHODS },
    state: { kind: 'enum', values: AVPLAY_STATES },
    applied: { kind: 'boolean' },
    code: { kind: 'code' }
  },
  load: {
    host: { kind: 'hostname' },
    kind: { kind: 'enum', values: STREAM_KINDS },
    resume: { kind: 'number', min: 0, max: 86400 },
    paused: { kind: 'boolean' },
    live: { kind: 'boolean' }
  },
  opened: { state: { kind: 'enum', values: AVPLAY_STATES } },
  preparing: {},
  prepared: {
    duration: { kind: 'number', min: 0, max: 86400 },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'buffer-start': {},
  buffer: { percent: { kind: 'number', min: 0, max: 100, integer: true } },
  'buffer-done': {},
  'first-time': {
    resume: { kind: 'number', min: 0, max: 86400 },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'http-error': { status: { kind: 'number', min: 0, max: 599, integer: true } },
  'resume-seek': { resume: { kind: 'number', min: 0, max: 86400 } },
  'resume-done': {
    resume: { kind: 'number', min: 0, max: 86400 },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'resume-error': {
    code: { kind: 'code' },
    state: { kind: 'enum', values: AVPLAY_STATES }
  },
  playing: { state: { kind: 'enum', values: AVPLAY_STATES } },
  error: {
    code: { kind: 'code' },
    state: { kind: 'enum', values: AVPLAY_STATES },
    stage: { kind: 'enum', values: STARTUP_STAGES }
  },
  reconnect: {
    attempt: { kind: 'number', min: 0, max: 100, integer: true },
    resume: { kind: 'number', min: 0, max: 86400 },
    engine: { kind: 'enum', values: ALL_ENGINES },
    refresh: { kind: 'boolean' },
    stage: { kind: 'enum', values: STARTUP_STAGES },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'vod-engine-switch': {
    from: { kind: 'enum', values: LIVE_ENGINES },
    to: { kind: 'enum', values: LIVE_ENGINES }
  },
  'vod-mse-load': {
    resume: { kind: 'number', min: 0, max: 86400 },
    paused: { kind: 'boolean' }
  },
  'live-engine-fallback': {
    from: { kind: 'enum', values: LIVE_ENGINES },
    to: { kind: 'enum', values: LIVE_ENGINES }
  },
  'live-reconnect': {
    attempt: { kind: 'number', min: 0, max: 100, integer: true },
    engine: { kind: 'enum', values: LIVE_ENGINES },
    refresh: { kind: 'boolean' }
  },
  'live-level-fallback': {
    from: { kind: 'number', min: 0, max: 64, integer: true },
    to: { kind: 'number', min: 0, max: 64, integer: true },
    status: { kind: 'number', min: 0, max: 599, integer: true }
  },
  manifest: {
    status: { kind: 'number', min: 0, max: 599, integer: true },
    version: { kind: 'string', maxLen: 24 },
    codecs: { kind: 'string', maxLen: 80 },
    master: { kind: 'boolean' },
    encrypted: { kind: 'boolean' },
    valid: { kind: 'boolean' },
    code: { kind: 'code' }
  },
  'html-load': {
    host: { kind: 'hostname' },
    kind: { kind: 'enum', values: STREAM_KINDS },
    resume: { kind: 'number', min: 0, max: 86400 }
  },
  'html-metadata': { duration: { kind: 'number', min: 0, max: 86400 } },
  'html-playing': { resume: { kind: 'number', min: 0, max: 86400 } },
  'html-wait': { resume: { kind: 'number', min: 0, max: 86400 } },
  'html-first-time': { resume: { kind: 'number', min: 0, max: 86400 } },
  'html-error': { code: { kind: 'code' } },
  'html-reconnect': {
    resume: { kind: 'number', min: 0, max: 86400 },
    attempt: { kind: 'number', min: 0, max: 100, integer: true }
  }
}

const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
const URL_IN_TEXT_RE = /\b(?:https?|rtmp|rtsp|ws|wss|file):\/\/\S+/gi
// Redact sensitive headers all the way to the end of the line BEFORE control-char stripping (#79).
const HEADER_SECRET_RE = /\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-kinowatch-diag-token)\s*:[^\r\n]*/gi
const BEARER_OR_QUERY_SECRET_RE = /\b(?:bearer\s+\S+|(?:access_token|refresh_token|token|sig|signature|key|password)=[^&\s]+)/gi
const SAFE_CODE_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const AVPLAY_METHOD_CODE_RE = /^AVPlay\(([A-Za-z0-9_]{1,24})\):\s*([A-Za-z0-9_.:-]{1,40})$/

export const DEFAULT_ALLOWED_ORIGINS = [
  'file://',
  'http://127.0.0.1:4173',
  'http://localhost:4173',
  'http://127.0.0.1:5173',
  'http://localhost:5173'
]

function stripControlChars(text) {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    out += (code < 32 || code === 127) ? ' ' : text[i]
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function scrubText(value, maxLen = 80) {
  // Run header & URL redaction BEFORE stripping CR/LF so multi-value Cookie/Authorization lines redact to EOL.
  const redacted = String(value)
    .replace(HEADER_SECRET_RE, '[redacted-header]')
    .replace(URL_IN_TEXT_RE, '[redacted-url]')
    .replace(BEARER_OR_QUERY_SECRET_RE, '[redacted]')
  return stripControlChars(redacted).slice(0, maxLen)
}

function normalizeSafeErrorCode(raw) {
  const scrubbed = scrubText(raw, 120)
  if (!scrubbed || scrubbed.includes('[redacted')) return undefined
  const avplayMatch = AVPLAY_METHOD_CODE_RE.exec(scrubbed)
  if (avplayMatch) {
    const normalized = `AVPlay.${avplayMatch[1]}:${avplayMatch[2]}`
    return SAFE_CODE_RE.test(normalized) ? normalized : undefined
  }
  return SAFE_CODE_RE.test(scrubbed) ? scrubbed : undefined
}

function validateField(spec, value) {
  if (spec.kind === 'boolean') return typeof value === 'boolean' ? value : undefined
  if (spec.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
    if (value < spec.min || value > spec.max) return undefined
    return spec.integer ? Math.round(value) : Math.round(value * 1000) / 1000
  }
  if (spec.kind === 'enum') {
    return typeof value === 'string' && spec.values.has(value) ? value : undefined
  }
  if (spec.kind === 'hostname') {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim().toLowerCase()
    return trimmed && trimmed.length <= 120 && HOSTNAME_RE.test(trimmed) ? trimmed : undefined
  }
  if (spec.kind === 'code') {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 9999) {
      return Math.round(value)
    }
    if (typeof value === 'string') {
      return normalizeSafeErrorCode(value)
    }
    return undefined
  }
  if (spec.kind === 'string') {
    if (typeof value !== 'string') return undefined
    const cleaned = scrubText(value, spec.maxLen)
    return cleaned || undefined
  }
  return undefined
}

/**
 * Validate incoming JSON diagnostic payload strictly by event type (#79).
 * Returns sanitized entry object or null if invalid.
 */
export function validateDiagnosticEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const event = typeof raw.event === 'string' ? raw.event.trim() : ''
  if (!event || !Object.prototype.hasOwnProperty.call(EVENT_SCHEMAS, event)) return null
  const schema = EVENT_SCHEMAS[event]
  const entry = { event }
  for (const [key, spec] of Object.entries(schema)) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    const validated = validateField(spec, raw[key])
    if (validated !== undefined) {
      entry[key] = validated
    }
  }
  return entry
}

/**
 * Resolve CORS Access-Control-Allow-Origin strictly from an allowlist (never `*`).
 * Returns matched origin string, or null if disallowed.
 */
export function resolveCorsOrigin(originHeader, allowedOrigins = DEFAULT_ALLOWED_ORIGINS) {
  if (!originHeader || typeof originHeader !== 'string') return null
  const trimmed = originHeader.trim()
  if (!trimmed || trimmed === '*') return null
  const allowSet = allowedOrigins instanceof Set ? allowedOrigins : new Set(allowedOrigins)
  return allowSet.has(trimmed) ? trimmed : null
}

function normalizeRemoteIp(addr) {
  if (!addr) return ''
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr
}

function tokensEqual(expected, candidate) {
  if (!expected || !candidate || typeof candidate !== 'string') return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(candidate, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function createDiagnosticsServer({
  tvAddress,
  sessionToken,
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  onEntry
}) {
  const allowedClients = new Set(['127.0.0.1', '::1'])
  if (tvAddress && isIP(tvAddress) === 4) {
    allowedClients.add(tvAddress)
  }
  const allowOriginSet = new Set(allowedOrigins)

  return http.createServer((request, response) => {
    const remoteIp = normalizeRemoteIp(request.socket?.remoteAddress || '')
    if (!allowedClients.has(remoteIp)) {
      response.writeHead(403).end()
      return
    }

    const originHeader = request.headers.origin
    if (originHeader !== undefined) {
      const matchedOrigin = resolveCorsOrigin(String(originHeader), allowOriginSet)
      if (!matchedOrigin) {
        response.writeHead(403).end()
        return
      }
      response.setHeader('Access-Control-Allow-Origin', matchedOrigin)
      response.setHeader('Vary', 'Origin')
      response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Kinowatch-Diag-Token, X-Kinowatch-Diag-Build')
    }

    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }

    let parsedUrl
    try {
      parsedUrl = new URL(request.url || '/', 'http://127.0.0.1')
    } catch {
      response.writeHead(400).end()
      return
    }

    if (parsedUrl.pathname !== '/event' || request.method !== 'POST') {
      response.writeHead(404).end()
      return
    }

    const headerToken = typeof request.headers['x-kinowatch-diag-token'] === 'string'
      ? request.headers['x-kinowatch-diag-token'].trim()
      : ''
    const queryToken = (parsedUrl.searchParams.get('token') || '').trim()
    if (!tokensEqual(sessionToken, headerToken || queryToken)) {
      response.writeHead(401).end()
      return
    }

    let data = ''
    let aborted = false
    request.on('data', chunk => {
      data += chunk
      if (data.length > 4096) {
        aborted = true
        response.writeHead(413).end()
        request.destroy()
      }
    })
    request.on('end', () => {
      if (aborted) return
      try {
        const raw = JSON.parse(data)
        const validated = validateDiagnosticEvent(raw)
        if (!validated) {
          response.writeHead(400).end()
          return
        }
        const entry = { timestamp: new Date().toISOString(), ...validated }
        if (onEntry) {
          onEntry(entry)
        } else {
          mkdirSync('artifacts', { recursive: true })
          const line = JSON.stringify(entry)
          appendFileSync('artifacts/tv-diagnostics.log', line + '\n')
          console.log(line)
        }
        response.writeHead(204).end()
      } catch {
        response.writeHead(400).end()
      }
    })
  })
}

function main() {
  const tvAddress = process.env.KINOWATCH_TV_ADDRESS || ''
  if (isIP(tvAddress) !== 4) {
    throw new Error('Set KINOWATCH_TV_ADDRESS to the TV IPv4 address before starting diagnostics.')
  }
  const bindHost = (process.env.KINOWATCH_DIAG_HOST || '127.0.0.1').trim()
  if (bindHost === '0.0.0.0' || bindHost === '::' || isIP(bindHost) === 0) {
    throw new Error('KINOWATCH_DIAG_HOST must be an explicit local IPv4/IPv6 interface address (never 0.0.0.0).')
  }
  const port = Number(process.env.KINOWATCH_DIAG_PORT || 8767)
  const sessionToken = (process.env.KINOWATCH_DIAGNOSTICS_TOKEN || randomBytes(16).toString('hex')).trim()
  const extraOrigins = (process.env.KINOWATCH_DIAG_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const allowedOrigins = [...DEFAULT_ALLOWED_ORIGINS, ...extraOrigins]

  const server = createDiagnosticsServer({ tvAddress, sessionToken, allowedOrigins })
  server.listen(port, bindHost, () => {
    console.log(`Temporary technical probe listening on http://${bindHost}:${port}/event`)
    console.log(`Session URL (one-time token): http://${bindHost}:${port}/event?token=${sessionToken}`)
  })
  const close = () => server.close(() => process.exit(0))
  process.on('SIGINT', close)
  process.on('SIGTERM', close)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
