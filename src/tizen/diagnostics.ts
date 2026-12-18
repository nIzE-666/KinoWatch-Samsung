declare const __TV_DIAGNOSTICS_URL__: string

export type DiagnosticPrimitive = string | number | boolean
export type DiagnosticFields = Record<string, DiagnosticPrimitive>

type FieldSpec =
  | { kind: 'enum'; values: ReadonlySet<string> }
  | { kind: 'number'; min: number; max: number; integer?: boolean }
  | { kind: 'boolean' }
  | { kind: 'hostname' }
  | { kind: 'string'; maxLen: number }
  | { kind: 'code' }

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

const EVENT_SCHEMAS: Record<string, Record<string, FieldSpec>> = {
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
  opened: {
    state: { kind: 'enum', values: AVPLAY_STATES }
  },
  preparing: {},
  prepared: {
    duration: { kind: 'number', min: 0, max: 86400 },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'buffer-start': {},
  buffer: {
    percent: { kind: 'number', min: 0, max: 100, integer: true }
  },
  'buffer-done': {},
  'first-time': {
    resume: { kind: 'number', min: 0, max: 86400 },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'http-error': {
    status: { kind: 'number', min: 0, max: 599, integer: true }
  },
  'resume-seek': {
    resume: { kind: 'number', min: 0, max: 86400 }
  },
  'resume-done': {
    resume: { kind: 'number', min: 0, max: 86400 },
    elapsedMs: { kind: 'number', min: 0, max: 600000 }
  },
  'resume-error': {
    code: { kind: 'code' },
    state: { kind: 'enum', values: AVPLAY_STATES }
  },
  playing: {
    state: { kind: 'enum', values: AVPLAY_STATES }
  },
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
  'html-metadata': {
    duration: { kind: 'number', min: 0, max: 86400 }
  },
  'html-playing': {
    resume: { kind: 'number', min: 0, max: 86400 }
  },
  'html-wait': {
    resume: { kind: 'number', min: 0, max: 86400 }
  },
  'html-first-time': {
    resume: { kind: 'number', min: 0, max: 86400 }
  },
  'html-error': {
    code: { kind: 'code' }
  },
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

function stripControlChars(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    out += (code < 32 || code === 127) ? ' ' : text[i]
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Strip URLs, full-line auth/cookie headers, and query secrets from diagnostic strings before transmission (#79). */
export function scrubDiagnosticText(input: string, maxLen = 80): string {
  // Run header & URL redaction BEFORE stripping CR/LF so multi-value Cookie/Authorization lines redact to EOL.
  const redacted = input
    .replace(HEADER_SECRET_RE, '[redacted-header]')
    .replace(URL_IN_TEXT_RE, '[redacted-url]')
    .replace(BEARER_OR_QUERY_SECRET_RE, '[redacted]')
  return stripControlChars(redacted).slice(0, maxLen)
}

function normalizeSafeErrorCode(raw: string): string | undefined {
  const scrubbed = scrubDiagnosticText(raw, 120)
  if (!scrubbed || scrubbed.includes('[redacted')) return undefined
  const avplayMatch = AVPLAY_METHOD_CODE_RE.exec(scrubbed)
  if (avplayMatch) {
    const normalized = `AVPlay.${avplayMatch[1]}:${avplayMatch[2]}`
    return SAFE_CODE_RE.test(normalized) ? normalized : undefined
  }
  return SAFE_CODE_RE.test(scrubbed) ? scrubbed : undefined
}

function validateField(spec: FieldSpec, value: unknown): DiagnosticPrimitive | undefined {
  if (spec.kind === 'boolean') {
    return typeof value === 'boolean' ? value : undefined
  }
  if (spec.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
    const clamped = Math.max(spec.min, Math.min(spec.max, value))
    return spec.integer ? Math.round(clamped) : Math.round(clamped * 1000) / 1000
  }
  if (spec.kind === 'enum') {
    if (typeof value !== 'string') return undefined
    return spec.values.has(value) ? value : undefined
  }
  if (spec.kind === 'hostname') {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim().toLowerCase()
    if (!trimmed || trimmed.length > 120 || !HOSTNAME_RE.test(trimmed)) return undefined
    return trimmed
  }
  if (spec.kind === 'code') {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.max(0, Math.min(9999, Math.round(value)))
    }
    if (typeof value === 'string') {
      return normalizeSafeErrorCode(value)
    }
    return undefined
  }
  if (spec.kind === 'string') {
    if (typeof value !== 'string') return undefined
    const scrubbed = scrubDiagnosticText(value, spec.maxLen)
    return scrubbed || undefined
  }
  return undefined
}

/**
 * Validate and sanitize a diagnostic event payload against the strict per-event schema (#79).
 * Returns null if the event type is not allowlisted.
 */
export function sanitizeDiagnosticPayload(
  event: string,
  fields: Record<string, unknown> = {}
): Record<string, DiagnosticPrimitive> | null {
  const schema = Object.prototype.hasOwnProperty.call(EVENT_SCHEMAS, event)
    ? EVENT_SCHEMAS[event]
    : null
  if (!schema) return null

  const out: Record<string, DiagnosticPrimitive> = { event }
  for (const [key, spec] of Object.entries(schema)) {
    if (!Object.prototype.hasOwnProperty.call(fields, key)) continue
    const validated = validateField(spec, fields[key])
    if (validated !== undefined) {
      out[key] = validated
    }
  }
  return out
}

function parseDiagnosticEndpoint(rawUrl: string): { endpoint: string; token: string | null } {
  try {
    const parsed = new URL(rawUrl)
    const token = parsed.searchParams.get('token')
    if (token) {
      parsed.searchParams.delete('token')
    }
    return { endpoint: parsed.toString(), token: token ? token.trim() : null }
  } catch {
    return { endpoint: rawUrl, token: null }
  }
}

/** Temporary development probe. Release builds compile this to a no-op (zero markers retained). */
export function playerDiagnostic(event: string, fields: DiagnosticFields = {}): void {
  if (!__TV_DIAGNOSTICS_URL__) return
  const payload = sanitizeDiagnosticPayload(event, fields)
  if (!payload) return
  const { endpoint, token } = parseDiagnosticEndpoint(__TV_DIAGNOSTICS_URL__)
  // Port-independent diagnostic-build marker retained ONLY when __TV_DIAGNOSTICS_URL__ is non-empty (#75/#79).
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Kinowatch-Diag-Build': '__KINOWATCH_DIAGNOSTICS_ENABLED__'
  }
  if (token) {
    headers['X-Kinowatch-Diag-Token'] = token
  }
  fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  }).catch(() => {})
}

export async function probeManifest(url: string): Promise<void> {
  if (!__TV_DIAGNOSTICS_URL__ || !/\.m3u8/i.test(url)) return
  const abort = new AbortController()
  const timer = window.setTimeout(() => abort.abort(), 20000)
  try {
    const response = await fetch(url, { signal: abort.signal })
    if (!response.ok) { playerDiagnostic('manifest', { status: response.status }); return }
    const text = await response.text()
    playerDiagnostic('manifest', {
      status: response.status,
      version: text.match(/#EXT-X-VERSION:(\d+)/)?.[1] || 'unknown',
      codecs: text.match(/CODECS="([^"]+)"/)?.[1] || 'unspecified',
      master: text.includes('#EXT-X-STREAM-INF'),
      encrypted: text.includes('#EXT-X-KEY'),
      valid: text.startsWith('#EXTM3U')
    })
  } catch { playerDiagnostic('manifest', { code: 'FetchFailed' }) }
  finally { window.clearTimeout(timer) }
}
