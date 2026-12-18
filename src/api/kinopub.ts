import { isTizen } from '../platform/tizen'
import {
  DEFAULT_API_BASES,
  getApiBaseUrl,
  isTrustedApiBaseUrl,
  isTrustedDefaultApiBase,
  getAuthSessionGeneration,
  bumpAuthSessionGeneration,
  getAuthOwnerId,
  getTokens,
  saveTokens,
  playbackProgressKey,
  saveLocalPlaybackProgress,
  clearPlaybackProgressForVideo,
  clearPlaybackProgressForSeason,
  clearPlaybackProgressForItem,
  clearPlaybackProgressByScope,
  saveDurablePendingMarkTime,
  getDurablePendingMarkTimes,
  getDurablePendingMarkTime,
  getMaxDurablePendingRevision,
  clearDurablePendingMarkTime,
  clearDurablePendingMarkTimeByScope,
  clearAllDurablePendingMarkTimes,
  getLocalSettings,
  normalizeApiBaseUrl,
  readStorage,
  writeStorage,
  removeStorage,
  Tokens
} from '../storage'
import { normalizeTimestampMs, shouldPreferServerProgress, WatchingStatus } from '../utils/watching'
import { getTranslations, isLanguage } from '../i18n/translations'
import { detectSystemLanguage } from '../i18n/systemLanguage'
import {
  getCached,
  setCache,
  createCacheKey,
  invalidateCache,
  cachedFetch,
  withInflight,
  fetchWithRefresh,
  getCachedEntriesByPrefix,
  getInvalidationVersion,
  beginCacheWrite,
  setCacheIfCurrent
} from './cache'

export const DEFAULT_API_BASE_URL = DEFAULT_API_BASES[0]
export const FAILOVER_PROBE_TIMEOUT_MS = 7000
const LAST_GOOD_API_BASE_KEY = 'kpuppy_last_good_api_base'
const CLIENT_ID = 'xbmc'
const CLIENT_SECRET = import.meta.env.VITE_CLIENT_SECRET || 'cgg3gtifu46urtfp2zp1nqtba0k2ezxh'

export {
  DEFAULT_API_BASES,
  getApiBaseUrl,
  isTrustedDefaultApiBase,
  normalizeApiBaseUrl,
  getAuthSessionGeneration,
  bumpAuthSessionGeneration
}

let cachedLastGoodRaw: string | null | undefined = undefined
let cachedLastGoodVal: string | null = null

export function getLastGoodApiBase(): string | null {
  const raw = readStorage(LAST_GOOD_API_BASE_KEY)
  if (raw === cachedLastGoodRaw) {
    if (cachedLastGoodVal && !isTrustedApiBaseUrl(cachedLastGoodVal)) {
      removeStorage(LAST_GOOD_API_BASE_KEY)
      cachedLastGoodRaw = null
      cachedLastGoodVal = null
      return null
    }
    return cachedLastGoodVal
  }
  const normalized = normalizeApiBaseUrl(raw) || null
  if (raw && (!normalized || !isTrustedApiBaseUrl(normalized))) {
    removeStorage(LAST_GOOD_API_BASE_KEY)
    cachedLastGoodRaw = null
    cachedLastGoodVal = null
    return null
  }
  cachedLastGoodRaw = raw
  cachedLastGoodVal = normalized
  return cachedLastGoodVal
}

export function setLastGoodApiBase(base: string | null): void {
  const normalized = base ? (normalizeApiBaseUrl(base) || null) : null
  if (normalized && isTrustedApiBaseUrl(normalized)) {
    if (getLastGoodApiBase() === normalized) {
      return
    }
    writeStorage(LAST_GOOD_API_BASE_KEY, normalized)
    cachedLastGoodRaw = normalized
    cachedLastGoodVal = normalized
  } else {
    if (getLastGoodApiBase() === null && readStorage(LAST_GOOD_API_BASE_KEY) === null) {
      return
    }
    removeStorage(LAST_GOOD_API_BASE_KEY)
    cachedLastGoodRaw = null
    cachedLastGoodVal = null
  }
}

function markVerifiedApiBase(base: string): void {
  const activeCandidates = getApiBaseCandidates()
  if (
    activeCandidates.length > 1 &&
    isTrustedApiBaseUrl(base) &&
    activeCandidates.includes(base)
  ) {
    setLastGoodApiBase(base)
  }
}

export function resetApiBaseState(): void {
  removeStorage(LAST_GOOD_API_BASE_KEY)
  cachedLastGoodRaw = undefined
  cachedLastGoodVal = null
}

export function getApiBaseCandidates(): string[] {
  const configured = normalizeApiBaseUrl(getLocalSettings().apiBaseUrl)
  if (!configured || configured === DEFAULT_API_BASE_URL || !isTrustedApiBaseUrl(configured)) {
    return [DEFAULT_API_BASE_URL]
  }
  const lastGood = getLastGoodApiBase()
  if (lastGood === DEFAULT_API_BASE_URL) {
    return [DEFAULT_API_BASE_URL, configured]
  }
  if (lastGood === configured) {
    return [configured, DEFAULT_API_BASE_URL]
  }
  return [configured, DEFAULT_API_BASE_URL]
}

export function getActiveApiBaseUrl(): string {
  return getApiBaseCandidates()[0]
}

function getNonJson403Message(): string {
  const stored = readStorage('kpuppy_language')
  const lang = isLanguage(stored) ? stored : detectSystemLanguage()
  return getTranslations(lang).apiBlocked403
}

/** Detect ISP/WAF HTML or plain-text HTTP 403 block stubs vs JSON API errors. */
export function isNonJsonForbiddenResponse(response: Pick<Response, 'status' | 'headers'>): boolean {
  if (response.status !== 403) return false
  const headers = response.headers
  if (!headers || typeof headers.get !== 'function') return false
  const contentType = headers.get('content-type') || ''
  return !contentType.toLowerCase().includes('json')
}

let onAuthErrorCallback: (() => void) | null = null

export function setOnAuthError(callback: (() => void) | null): void {
  onAuthErrorCallback = callback
}

function handleAuthError(expectedGeneration?: number): void {
  if (expectedGeneration !== undefined && expectedGeneration !== getAuthSessionGeneration()) {
    return
  }
  if (onAuthErrorCallback) {
    onAuthErrorCallback()
  }
}

export interface DeviceCodeResponse {
  code: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface TokenResponse {
  accessToken: string
  refreshToken: string
  expiresIn: number
}

export interface Poster {
  small: string
  medium: string
  big: string
  /** Landscape banner when Kinopub provides one (ValeraGin: posters.wide). */
  wide?: string
}

export interface MovieItem {
  id: number
  title: string
  type: string
  subtype?: string
  year: number
  plot: string
  posters: Poster
  rating: number
  imdbRating: number
  kinopoiskRating: number
  ratingPercentage: number
  /** Max available height, e.g. 2160 / 1080 / 720 (Kinopub API). */
  quality: number
  views: number
  genres?: Genre[]
}

export interface Person {
  id: number
  name: string
}

export interface Genre {
  id: number
  title: string
  type: string
}

export interface Country {
  id: number
  title: string
}

export interface VideoFile {
  quality: string
  codec?: string
  h265?: boolean
  hevc?: boolean
  hdr?: boolean
  profile?: string
  bitDepth?: number
  url: {
    http?: string
    hls?: string
    hls2?: string
    hls4?: string
  }
}

export interface AudioType {
  id: number
  title: string
  short_title: string
}

export interface AudioAuthor {
  id: number
  title: string
  short_title: string
}

export interface Audio {
  id: number
  index: number
  codec: string
  channels: number
  lang: string
  type: AudioType
  author: AudioAuthor | null
}

export interface Subtitle {
  lang: string
  shift: number
  embed: boolean
  forced: boolean
  file: string
  url: string
}

export interface WatchingProgress {
  status?: number
  time?: number
  updated?: number
}

/**
 * Kinopub returns progress either as nested `watching: { time, status, updated }`
 * or as flat `time` / `status` / `updated` on the video/episode (see /v1/watching docs).
 */
export function normalizeWatchingProgress(
  source: Record<string, unknown> | null | undefined
): WatchingProgress | undefined {
  if (!source || typeof source !== 'object') return undefined

  const extractUpdated = (primary: Record<string, unknown>, fallback?: Record<string, unknown>): number | undefined => {
    const raw =
      primary.updated ??
      primary.updated_at ??
      primary.updatedAt ??
      fallback?.updated ??
      fallback?.updated_at ??
      fallback?.updatedAt
    const ms = normalizeTimestampMs(raw as number | string | null | undefined)
    return ms ?? undefined
  }

  const nested = source.watching
  if (nested && typeof nested === 'object') {
    const watching = nested as Record<string, unknown>
    const time = typeof watching.time === 'number' ? watching.time : undefined
    const status = typeof watching.status === 'number' ? watching.status : undefined
    const updated = extractUpdated(watching, source)
    if (time !== undefined || status !== undefined) {
      return updated !== undefined ? { time, status, updated } : { time, status }
    }
  }

  const time = typeof source.time === 'number' ? source.time : undefined
  const status = typeof source.status === 'number' ? source.status : undefined
  const updated = extractUpdated(source)
  if (time !== undefined || status !== undefined) {
    return updated !== undefined ? { time, status, updated } : { time, status }
  }
  return undefined
}

function normalizeVideoEntry(raw: Record<string, unknown>): Video {
  const watching = normalizeWatchingProgress(raw)
  return {
    id: raw.id as number | string | undefined,
    number: Number(raw.number) || 0,
    title: (raw.title || '') as string,
    files: Array.isArray(raw.files) ? (raw.files as Record<string, unknown>[]).map(normalizeVideoFile) : [],
    audios: Array.isArray(raw.audios) ? raw.audios as Audio[] : [],
    subtitles: Array.isArray(raw.subtitles) ? raw.subtitles as Subtitle[] : undefined,
    duration: typeof raw.duration === 'number' ? raw.duration : undefined,
    watched: typeof raw.watched === 'number' ? raw.watched : undefined,
    watching
  }
}

function normalizeEpisodeEntry(raw: Record<string, unknown>): Episode {
  const watching = normalizeWatchingProgress(raw)
  return {
    id: Number(raw.id) || 0,
    number: Number(raw.number) || 0,
    title: (raw.title || '') as string,
    thumbnail: (raw.thumbnail as string) || undefined,
    duration: typeof raw.duration === 'number' ? raw.duration : undefined,
    files: Array.isArray(raw.files) ? (raw.files as Record<string, unknown>[]).map(normalizeVideoFile) : [],
    audios: Array.isArray(raw.audios) ? raw.audios as Audio[] : [],
    subtitles: Array.isArray(raw.subtitles) ? raw.subtitles as Subtitle[] : undefined,
    watched: typeof raw.watched === 'number' ? raw.watched : (watching?.status === 1 ? 1 : 0),
    watching
  }
}

function normalizeSeasonEntry(raw: Record<string, unknown>): Season {
  const episodes = Array.isArray(raw.episodes)
    ? (raw.episodes as Record<string, unknown>[]).map(normalizeEpisodeEntry)
    : []
  const rawId = Number(raw.id)
  return {
    ...(Number.isFinite(rawId) && rawId > 0 ? { id: rawId } : {}),
    number: Number(raw.number) || 0,
    title: (raw.title as string) || undefined,
    episodes,
    watching: normalizeWatchingProgress(raw)
  }
}

export interface Video {
  id?: number | string
  number: number
  title: string
  files: VideoFile[]
  audios: Audio[]
  subtitles?: Subtitle[]
  duration?: number
  watched?: number
  watching?: WatchingProgress
}

export interface Episode {
  id: number
  number: number
  title: string
  thumbnail?: string
  duration?: number
  files: VideoFile[]
  audios: Audio[]
  subtitles?: Subtitle[]
  watched: number
  watching?: WatchingProgress
}

export interface Season {
  id?: number
  number: number
  episodes: Episode[]
  watching?: WatchingProgress
  title?: string
}

export interface ItemDetails extends MovieItem {
  sid?: string
  imdb?: number | string | null
  directors: Person[]
  actors: Person[]
  countries: Country[]
  genres: Genre[]
  videos?: Video[]
  seasons?: Season[]
  /** 1 = series finished airing (Kinopub). */
  finished?: number | boolean
  duration?: {
    average: number
    total: number
  }
  trailer?: ItemTrailer
}

export interface Pagination {
  current: number
  total: number
  totalItems: number
  perpage: number
}

export interface ItemsResponse {
  items: MovieItem[]
  pagination: Pagination
}

export interface ItemsParams {
  type?: 'movie' | 'serial' | 'documovie' | 'docuserial' | 'tvshow' | 'concert' | '3D'
  sort?:
    | 'created-'
    | 'created'
    | 'rating'
    | 'rating-'
    | 'views'
    | 'views-'
    | 'watchers'
    | 'watchers-'
    | 'year'
    | 'year-'
    | 'title'
    | 'title-'
  page?: number
  perpage?: number
  genre?: number
  country?: number
  year?: string
  quality?: '4k'
  subtitles?: string | number
  /** Finished series only (Kinopub top-level flag). */
  finished?: 1
  /** e.g. ["created>=1710000000"] — same fields as sort */
  conditions?: string[]
}

/** Calendar month ago as unix seconds, floored to local midnight for stable cache keys. */
export function monthAgoUnix(now = Date.now()): number {
  const d = new Date(now)
  d.setMonth(d.getMonth() - 1)
  d.setHours(0, 0, 0, 0)
  return Math.floor(d.getTime() / 1000)
}

function encodeQueryValue(value: string | number): string {
  return encodeURIComponent(String(value))
}

/** Build /v1/items query like ValeraGin (encode conditions[0] brackets). */
export function buildItemsQuery(params: ItemsParams): string {
  const parts: string[] = []
  if (params.type) parts.push(`type=${encodeQueryValue(params.type)}`)
  if (params.sort) parts.push(`sort=${encodeQueryValue(params.sort)}`)
  if (params.page !== undefined) parts.push(`page=${encodeQueryValue(params.page)}`)
  if (params.perpage) parts.push(`perpage=${encodeQueryValue(params.perpage)}`)
  if (params.genre) parts.push(`genre=${encodeQueryValue(params.genre)}`)
  if (params.country) parts.push(`country=${encodeQueryValue(params.country)}`)
  if (params.year) parts.push(`year=${encodeQueryValue(params.year)}`)
  if (params.quality) parts.push(`quality=${encodeQueryValue(params.quality)}`)
  if (params.subtitles !== undefined && String(params.subtitles).trim() !== '') {
    parts.push(`subtitles=${encodeQueryValue(params.subtitles)}`)
  }
  if (params.finished === 1) parts.push(`finished=${encodeQueryValue(1)}`)
  if (params.conditions) {
    params.conditions.forEach((condition, index) => {
      // PHP array keys must be encoded the same way as ValeraGin normalizeArrayParams
      parts.push(`${encodeQueryValue(`conditions[${index}]`)}=${encodeQueryValue(condition)}`)
    })
  }
  return parts.join('&')
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public isBlockPage = false,
    public isAuthRevoked?: boolean
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export function isAuthFailure(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false
  if (err.isBlockPage) return false
  if (typeof err.isAuthRevoked === 'boolean') return err.isAuthRevoked
  return err.status === 400 || err.status === 401
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError')
  }
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

interface ResponseLifecycle {
  isTimedOut: () => boolean
  isExternalAborted: () => boolean
  abortPromise: Promise<never>
  cleanup: () => void
  base?: string
}

const responseLifecycles = new WeakMap<Response, ResponseLifecycle>()

function cancelResponseBody(response: Response): void {
  try {
    if (response.body && typeof response.body.cancel === 'function') {
      void response.body.cancel().catch(() => {})
    }
  } catch { /* ignore */ }
}

function discardResponse(response: Response): void {
  cancelResponseBody(response)
  const lifecycle = responseLifecycles.get(response)
  lifecycle?.cleanup()
}

function decodeUtf8Chunks(chunks: Uint8Array[]): string {
  if (chunks.length === 0) return ''
  let totalLength = 0
  for (const chunk of chunks) {
    totalLength += chunk.byteLength
  }
  const merged = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(merged)
  }
  let out = ''
  for (let i = 0; i < merged.length; i += 0x8000) {
    out += String.fromCharCode.apply(null, Array.from(merged.subarray(i, i + 0x8000)))
  }
  return out
}

function canReadViaStreamReader(response: Response): boolean {
  return Boolean(
    response &&
    response.body &&
    typeof response.body.getReader === 'function' &&
    !response.bodyUsed
  )
}

async function readStreamBodyText(response: Response, lifecycle?: ResponseLifecycle): Promise<string> {
  const reader = response.body!.getReader()
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
      if (lifecycle?.isExternalAborted()) throw createAbortError()
      const readPromise = reader.read()
      if (lifecycle) {
        readPromise.catch(() => {})
      }
      const result = lifecycle
        ? await Promise.race([readPromise, lifecycle.abortPromise])
        : await readPromise
      if (result.done) break
      if (result.value && result.value.byteLength > 0) {
        chunks.push(result.value)
      }
    }
    if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
    if (lifecycle?.isExternalAborted()) throw createAbortError()
    return decodeUtf8Chunks(chunks)
  } catch (err) {
    try {
      const cancelPromise = reader.cancel().catch(() => {})
      await Promise.race([cancelPromise, Promise.resolve()])
    } catch { /* ignore */ }
    if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
    if (lifecycle?.isExternalAborted()) throw createAbortError()
    throw err
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
    lifecycle?.cleanup()
  }
}

async function readResponseJson<T = unknown>(response: Response): Promise<T> {
  const lifecycle = responseLifecycles.get(response)
  if (canReadViaStreamReader(response)) {
    const rawText = await readStreamBodyText(response, lifecycle)
    return JSON.parse(rawText) as T
  }
  try {
    if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
    if (lifecycle?.isExternalAborted()) throw createAbortError()
    const jsonPromise = response.json() as Promise<T>
    if (!lifecycle) return await jsonPromise
    jsonPromise.catch(() => {})
    return await Promise.race([jsonPromise, lifecycle.abortPromise])
  } catch (err) {
    cancelResponseBody(response)
    if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
    if (lifecycle?.isExternalAborted()) throw createAbortError()
    throw err
  } finally {
    lifecycle?.cleanup()
  }
}

async function readResponseText(response: Response): Promise<string> {
  const lifecycle = responseLifecycles.get(response)
  if (canReadViaStreamReader(response)) {
    return await readStreamBodyText(response, lifecycle)
  }
  try {
    if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
    if (lifecycle?.isExternalAborted()) throw createAbortError()
    const textPromise = response.text()
    if (!lifecycle) return await textPromise
    textPromise.catch(() => {})
    return await Promise.race([textPromise, lifecycle.abortPromise])
  } catch (err) {
    cancelResponseBody(response)
    if (lifecycle?.isTimedOut()) throw new ApiError('Request timeout', 408)
    if (lifecycle?.isExternalAborted()) throw createAbortError()
    throw err
  } finally {
    lifecycle?.cleanup()
  }
}

function isExplicitNonJsonResponse(response: Pick<Response, 'headers'>): boolean {
  const headers = response.headers
  if (!headers || typeof headers.get !== 'function') return false
  const contentType = (headers.get('content-type') || '').trim().toLowerCase()
  if (!contentType) return false
  return !contentType.includes('json')
}

function isExplicitHtmlResponse(response: Pick<Response, 'headers'>): boolean {
  const headers = response.headers
  if (!headers || typeof headers.get !== 'function') return false
  const contentType = (headers.get('content-type') || '').trim().toLowerCase()
  if (!contentType) return false
  return contentType.includes('text/html') || contentType.includes('application/xhtml+xml')
}

function getJsonApiErrorMessage(parsed: unknown): { message: string; status: number } | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.error === 'string' && record.error.trim().length > 0) {
    const status = typeof record.status === 'number' && record.status >= 400 ? record.status : 502
    return { message: record.error.trim(), status }
  }
  if (record.error === true || (record.error && typeof record.error === 'object')) {
    const status = typeof record.status === 'number' && record.status >= 400 ? record.status : 502
    return { message: typeof record.message === 'string' && record.message.trim() ? record.message.trim() : 'API error response', status }
  }
  if (record.ok === false || record.success === false) {
    const status = typeof record.status === 'number' && record.status >= 400 ? record.status : 502
    return { message: typeof record.message === 'string' && record.message.trim() ? record.message.trim() : 'API error response', status }
  }
  if (typeof record.status === 'number' && record.status >= 400) {
    return { message: typeof record.message === 'string' && record.message.trim() ? record.message.trim() : `API status ${record.status}`, status: record.status }
  }
  return null
}

/**
 * Validate a mutating endpoint response:
 * - Reject non-OK HTTP statuses.
 * - Accept 204 No Content immediately.
 * - Reject explicit HTML proxy stubs immediately.
 * - Read text under timeout FIRST so empty 200 bodies (including fetch default
 *   `text/plain;charset=UTF-8` from `new Response('', { status: 200 })`) succeed,
 *   while non-empty bodies must be valid JSON without API-level error fields.
 */
async function assertMutationResponseOk(response: Response, errorMessage: string): Promise<void> {
  if (!response.ok) {
    discardResponse(response)
    throw new ApiError(errorMessage, response.status)
  }

  if (response.status === 204) {
    discardResponse(response)
    return
  }

  if (isExplicitHtmlResponse(response)) {
    discardResponse(response)
    throw new ApiError(errorMessage, 502, true)
  }

  if (canReadViaStreamReader(response) || typeof response.text === 'function') {
    const rawText = await readResponseText(response)
    const trimmed = rawText.trim()
    if (!trimmed) {
      return
    }
    if (isExplicitNonJsonResponse(response) || trimmed.startsWith('<')) {
      throw new ApiError(errorMessage, 502, true)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new ApiError(errorMessage, 502, true)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ApiError(errorMessage, 502)
    }
    const apiErr = getJsonApiErrorMessage(parsed)
    if (apiErr) {
      throw new ApiError(apiErr.message || errorMessage, apiErr.status)
    }
    return
  }

  if (typeof response.json === 'function') {
    if (isExplicitNonJsonResponse(response)) {
      discardResponse(response)
      throw new ApiError(errorMessage, 502, true)
    }
    const parsed = await readResponseJson(response)
    if (parsed !== undefined && parsed !== null) {
      if (typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ApiError(errorMessage, 502)
      }
      const apiErr = getJsonApiErrorMessage(parsed)
      if (apiErr) {
        throw new ApiError(apiErr.message || errorMessage, apiErr.status)
      }
    }
    return
  }

  discardResponse(response)
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 15000,
  base?: string
): Promise<Response> {
  const externalSignal = options.signal
  if (externalSignal?.aborted) {
    throw createAbortError()
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timedOut = false
  let externalAborted = false
  let cleanedUp = false
  let rejectAbort!: (err: Error) => void

  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  // Prevent unhandled rejection when timeout/abort fires outside an active body read.
  abortPromise.catch(() => {})

  let onExternalAbort: (() => void) | null = null
  let timer = 0

  const cleanup = () => {
    if (cleanedUp) return
    cleanedUp = true
    if (timer) {
      window.clearTimeout(timer)
      timer = 0
    }
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
      onExternalAbort = null
    }
  }

  if (externalSignal) {
    onExternalAbort = () => {
      if (externalAborted || timedOut) return
      externalAborted = true
      try { controller?.abort() } catch { /* ignore */ }
      cleanup()
      rejectAbort(createAbortError())
    }
    externalSignal.addEventListener('abort', onExternalAbort)
  }

  timer = window.setTimeout(() => {
    if (timedOut || externalAborted) return
    timedOut = true
    try { controller?.abort() } catch { /* ignore */ }
    cleanup()
    rejectAbort(new ApiError('Request timeout', 408))
  }, timeoutMs)

  const fetchOptions: RequestInit = controller
    ? { ...options, signal: controller.signal }
    : options

  const fetchPromise = fetch(url, fetchOptions)
  fetchPromise.catch(() => {})

  try {
    const res = await Promise.race([fetchPromise, abortPromise])
    if (res && typeof res === 'object') {
      responseLifecycles.set(res, {
        isTimedOut: () => timedOut,
        isExternalAborted: () => externalAborted,
        abortPromise,
        cleanup: () => {
          cleanup()
          responseLifecycles.delete(res)
        },
        base
      })
    } else {
      cleanup()
    }
    return res
  } catch (err) {
    cleanup()
    if (timedOut) {
      throw new ApiError('Request timeout', 408)
    }
    if (externalAborted || externalSignal?.aborted) {
      throw createAbortError()
    }
    throw err
  }
}

function buildApiUrl(base: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalizedPath}`
}

export interface ApiFetchOptions extends RequestInit {
  /** Whether a request may failover/retry to a backup API mirror on error/5xx/timeout. */
  allowFailoverRetry?: boolean
  /** Alias for allowFailoverRetry. */
  idempotent?: boolean
  /** Enforce same-origin non-redirecting HTTPS transport for OAuth token exchanges. */
  isOAuth?: boolean
  /** Optional response-shape validator checked before pinning lastGoodApiBase (#34). */
  validateJson?: (data: unknown) => boolean
}

const NON_IDEMPOTENT_PATH_PATTERNS: RegExp[] = [
  /^\/?oauth2\/(?:device|token)(?:[/?#]|$)/i,
  /^\/?v1\/watching\/(?:toggle|togglewatchlist|marktime)(?:[/?#]|$)/i,
  /^\/?v1\/items\/vote(?:[/?#]|$)/i,
  /^\/?v1\/bookmarks\/(?:create|add|remove-item|remove-folder)(?:[/?#]|$)/i,
  /^\/?v1\/history\/clear-/i,
  /^\/?v1\/device\/(?:unlink|notify|\d+\/settings)(?:[/?#]|$)/i
]

export function isFailoverSafeRequest(path: string, options: ApiFetchOptions = {}): boolean {
  if (typeof options.allowFailoverRetry === 'boolean') return options.allowFailoverRetry
  if (typeof options.idempotent === 'boolean') return options.idempotent
  const method = (options.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  return !NON_IDEMPOTENT_PATH_PATTERNS.some(pattern => pattern.test(path))
}

function assertTrustedOAuthResponseOrigin(response: Response, expectedBase: string): void {
  const responseUrl = typeof response.url === 'string' ? response.url.trim() : ''
  if (!responseUrl) return
  try {
    const actual = new URL(responseUrl)
    const expected = new URL(expectedBase)
    if (actual.protocol !== 'https:' || actual.origin !== expected.origin) {
      discardResponse(response)
      throw new ApiError('Untrusted OAuth response origin', 502)
    }
  } catch (err) {
    if (err instanceof ApiError) throw err
    discardResponse(response)
    throw new ApiError('Untrusted OAuth response origin', 502)
  }
}

async function fetchApiPath(
  path: string,
  options: ApiFetchOptions = {},
  timeoutMs = 15000
): Promise<Response> {
  const allowFailover = isFailoverSafeRequest(path, options)
  const isOAuth = Boolean(options.isOAuth)
  const restOptions: ApiFetchOptions = { ...options }
  delete restOptions.allowFailoverRetry
  delete restOptions.idempotent
  delete restOptions.isOAuth
  delete restOptions.validateJson
  const fetchOptions: RequestInit = isOAuth ? { ...restOptions, redirect: 'error' } : restOptions
  const initialCandidates = getApiBaseCandidates()
  const candidates = allowFailover ? initialCandidates : [initialCandidates[0]]

  const resolveCurrentlyAllowedCandidate = (candidate: string | undefined): string | null => {
    const normalized = normalizeApiBaseUrl(candidate)
    if (!normalized) return null
    if (!isTrustedApiBaseUrl(normalized)) return null
    if (!getApiBaseCandidates().includes(normalized)) return null
    return normalized
  }

  const hasAllowedFallbackAfter = (index: number): boolean => {
    for (let next = index + 1; next < candidates.length; next++) {
      if (resolveCurrentlyAllowedCandidate(candidates[next])) return true
    }
    return false
  }

  for (let i = 0; i < candidates.length; i++) {
    const base = resolveCurrentlyAllowedCandidate(candidates[i])
    if (!base) continue
    const attemptTimeout = hasAllowedFallbackAfter(i)
      ? Math.min(timeoutMs, FAILOVER_PROBE_TIMEOUT_MS)
      : timeoutMs
    const url = buildApiUrl(base, path)

    let response: Response
    try {
      response = await fetchWithTimeout(url, fetchOptions, attemptTimeout, base)
    } catch (err) {
      if (fetchOptions.signal?.aborted) throw err
      const isFailoverError = !(err instanceof ApiError) || err.status === 408
      if (hasAllowedFallbackAfter(i) && isFailoverError) {
        continue
      }
      throw err
    }

    if (isOAuth) {
      assertTrustedOAuthResponseOrigin(response, base)
    }

    if (isNonJsonForbiddenResponse(response)) {
      discardResponse(response)
      if (hasAllowedFallbackAfter(i)) {
        continue
      }
      throw new ApiError(getNonJson403Message(), 403, true)
    }

    if (response.status >= 500 && hasAllowedFallbackAfter(i)) {
      discardResponse(response)
      continue
    }

    return response
  }

  throw new ApiError('All API hosts failed', 503)
}

interface ApiJsonResult<T> {
  response: Response
  data: T | null
}

async function fetchApiJson<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
  timeoutMs = 15000
): Promise<ApiJsonResult<T>> {
  const allowFailover = isFailoverSafeRequest(path, options)
  const isOAuth = Boolean(options.isOAuth)
  const restOptions: ApiFetchOptions = { ...options }
  delete restOptions.allowFailoverRetry
  delete restOptions.idempotent
  delete restOptions.isOAuth
  delete restOptions.validateJson
  const fetchOptions: RequestInit = isOAuth ? { ...restOptions, redirect: 'error' } : restOptions
  const initialCandidates = getApiBaseCandidates()
  const candidates = allowFailover ? initialCandidates : [initialCandidates[0]]

  const resolveCurrentlyAllowedCandidate = (candidate: string | undefined): string | null => {
    const normalized = normalizeApiBaseUrl(candidate)
    if (!normalized) return null
    if (!isTrustedApiBaseUrl(normalized)) return null
    if (!getApiBaseCandidates().includes(normalized)) return null
    return normalized
  }

  const hasAllowedFallbackAfter = (index: number): boolean => {
    for (let next = index + 1; next < candidates.length; next++) {
      if (resolveCurrentlyAllowedCandidate(candidates[next])) return true
    }
    return false
  }

  for (let i = 0; i < candidates.length; i++) {
    const base = resolveCurrentlyAllowedCandidate(candidates[i])
    if (!base) continue
    const attemptTimeout = hasAllowedFallbackAfter(i)
      ? Math.min(timeoutMs, FAILOVER_PROBE_TIMEOUT_MS)
      : timeoutMs
    const url = buildApiUrl(base, path)

    let response: Response
    try {
      response = await fetchWithTimeout(url, fetchOptions, attemptTimeout, base)
    } catch (err) {
      if (fetchOptions.signal?.aborted) throw err
      const isFailoverError = !(err instanceof ApiError) || err.status === 408
      if (hasAllowedFallbackAfter(i) && isFailoverError) {
        continue
      }
      throw err
    }

    if (isOAuth) {
      assertTrustedOAuthResponseOrigin(response, base)
    }

    if (isNonJsonForbiddenResponse(response)) {
      discardResponse(response)
      if (hasAllowedFallbackAfter(i)) {
        continue
      }
      throw new ApiError(getNonJson403Message(), 403, true)
    }

    if (response.status >= 500 && hasAllowedFallbackAfter(i)) {
      discardResponse(response)
      continue
    }

    if (!response.ok) {
      // Non-OK response (e.g. 401/404/400/500 on last host): release timeout/body cleanly.
      discardResponse(response)
      return { response, data: null }
    }

    if (isExplicitNonJsonResponse(response)) {
      discardResponse(response)
      if (allowFailover && hasAllowedFallbackAfter(i)) {
        continue
      }
      throw new ApiError('Unexpected non-JSON API response', 502, true)
    }

    let parsed: T
    try {
      parsed = await readResponseJson<T>(response)
    } catch (err) {
      if (fetchOptions.signal?.aborted) throw err
      const isTimeoutOrFormat =
        (err instanceof ApiError && err.status === 408) ||
        err instanceof SyntaxError ||
        !(err instanceof ApiError)
      if (allowFailover && hasAllowedFallbackAfter(i) && isTimeoutOrFormat) {
        continue
      }
      if (err instanceof ApiError) throw err
      if (err instanceof SyntaxError) {
        throw new ApiError('Invalid JSON API response', 502, true)
      }
      throw err
    }

    const isBadPayload =
      parsed === null ||
      typeof parsed !== 'object' ||
      Boolean(getJsonApiErrorMessage(parsed)) ||
      (typeof options.validateJson === 'function' && !options.validateJson(parsed))

    if (isBadPayload) {
      if (allowFailover && hasAllowedFallbackAfter(i)) {
        continue
      }
      throw new ApiError('Invalid JSON API response', 502, true)
    }

    markVerifiedApiBase(base)
    return { response, data: parsed }
  }

  throw new ApiError('All API hosts failed', 503)
}

const ANIME_GENRE_ID = 25
const ANIME_PATTERN = /anime|аниме|аніме/i

/** Detect anime items from type, subtype, or genres without sending unsupported query parameters. */
export function isAnimeItem(item: Pick<MovieItem, 'type' | 'subtype' | 'genres'>): boolean {
  if (ANIME_PATTERN.test(item.type || '')) return true
  if (ANIME_PATTERN.test(item.subtype || '')) return true
  if (Array.isArray(item.genres)) {
    return item.genres.some(g => g.id === ANIME_GENRE_ID || ANIME_PATTERN.test(g.title || ''))
  }
  return false
}

export function filterHiddenAnime<T extends Pick<MovieItem, 'type' | 'subtype' | 'genres'>>(items: T[]): T[] {
  if (!getLocalSettings().hideAnime) return items
  return items.filter(item => !isAnimeItem(item))
}

function applyHideAnimeToResponse(response: ItemsResponse): ItemsResponse {
  if (!getLocalSettings().hideAnime) return response
  const filtered = response.items.filter(item => !isAnimeItem(item))
  if (filtered.length === response.items.length) return response
  return { ...response, items: filtered }
}

function mapToMovieItem(item: Record<string, unknown>): MovieItem {
  const mapped: MovieItem = {
    id: item.id as number,
    title: (item.title || '') as string,
    type: (item.type || '') as string,
    year: (item.year || 0) as number,
    plot: (item.plot || '') as string,
    posters: (item.posters || { small: '', medium: '', big: '' }) as Poster,
    rating: Number(item.rating) || 0,
    imdbRating: Number(item.imdb_rating) || 0,
    kinopoiskRating: Number(item.kinopoisk_rating) || 0,
    ratingPercentage: Number(item.rating_percentage) || 0,
    quality: Number(item.quality) || 0,
    views: Number(item.views) || 0
  }
  if (typeof item.subtype === 'string' && item.subtype) {
    mapped.subtype = item.subtype
  }
  if (Array.isArray(item.genres) && item.genres.length > 0) {
    const parsedGenres = (item.genres as Record<string, unknown>[]).map(g => ({
      id: Number(g.id) || 0,
      title: String(g.title || g.name || ''),
      type: String(g.type || '')
    })).filter(g => g.id > 0 || Boolean(g.title))
    if (parsedGenres.length > 0) mapped.genres = parsedGenres
  }
  return mapped
}

function mapToBookmarkFolder(folder: Record<string, unknown>): BookmarkFolder {
  return {
    id: folder.id as number,
    title: (folder.title || '') as string,
    count: (folder.count || 0) as number,
    created: (folder.created || 0) as number,
    updated: (folder.updated || 0) as number
  }
}

const OAUTH_REVOCATION_ERRORS = new Set([
  'invalid_grant',
  'invalid_token',
  'unauthorized_client',
  'access_denied',
  'expired_token',
  'invalid_client'
])

export interface PollTokenDirective {
  kind: 'pending' | 'slow_down' | 'rate_limited' | 'transient'
  retryAfterMs?: number
}

function parseRetryAfterMs(rawHeader: string | null | undefined): number | undefined {
  if (!rawHeader) return undefined
  const trimmed = rawHeader.trim()
  if (!trimmed) return undefined
  const numericSeconds = Number(trimmed)
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return Math.min(60_000, Math.max(1000, Math.round(numericSeconds * 1000)))
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now()
    return Math.min(60_000, Math.max(1000, delta))
  }
  return undefined
}

/**
 * Strictly parse a positive finite number without accepting booleans, arrays,
 * objects, null, or malformed strings via loose `Number(...)` coercion (#32).
 */
function parseStrictPositiveNumber(raw: unknown, min = 0, inclusiveMin = false): number | null {
  let num: number
  if (typeof raw === 'number') {
    num = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null
    num = Number(trimmed)
  } else {
    return null
  }
  if (!Number.isFinite(num)) return null
  return inclusiveMin ? (num >= min ? num : null) : (num > min ? num : null)
}

function normalizeTokenResponse(
  data: unknown,
  options?: { fallbackRefreshToken?: string }
): TokenResponse {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError('Malformed token response', 502)
  }
  const record = data as Record<string, unknown>
  const accessToken = typeof record.access_token === 'string' ? record.access_token.trim() : ''
  const rawExpiresIn = parseStrictPositiveNumber(record.expires_in, 0, false)
  if (!accessToken || rawExpiresIn === null) {
    throw new ApiError('Malformed token response', 502)
  }
  const rawRefreshToken = typeof record.refresh_token === 'string' ? record.refresh_token.trim() : ''
  const refreshToken = rawRefreshToken || options?.fallbackRefreshToken || ''
  if (!refreshToken) {
    throw new ApiError('Malformed token response', 502)
  }
  return {
    accessToken,
    refreshToken,
    expiresIn: rawExpiresIn
  }
}

export async function requestDeviceCode(): Promise<DeviceCodeResponse> {
  const body = `grant_type=device_code&client_id=${CLIENT_ID}&client_secret=${CLIENT_SECRET}`

  const response = await fetchApiPath('/oauth2/device', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    allowFailoverRetry: false,
    isOAuth: true
  })

  if (!response.ok) {
    discardResponse(response)
    throw new ApiError(`Failed to request device code: ${response.status}`, response.status)
  }

  if (isExplicitNonJsonResponse(response)) {
    discardResponse(response)
    throw new ApiError('Malformed device code response', 502, true)
  }

  const verifiedBase = responseLifecycles.get(response)?.base
  let data: Record<string, unknown>
  try {
    data = await readResponseJson<Record<string, unknown>>(response)
  } catch (err) {
    if (err instanceof ApiError) throw err
    throw new ApiError('Malformed device code response', 502, true)
  }

  const code = typeof data?.code === 'string' ? data.code.trim() : ''
  const userCode = typeof data?.user_code === 'string' ? data.user_code.trim() : ''
  const verificationUri = typeof data?.verification_uri === 'string' ? data.verification_uri.trim() : ''
  const expiresIn = parseStrictPositiveNumber(data?.expires_in, 0, false)
  const interval = parseStrictPositiveNumber(data?.interval, 1, true)

  if (
    !code ||
    !userCode ||
    !verificationUri ||
    expiresIn === null ||
    interval === null
  ) {
    throw new ApiError('Malformed device code response', 502)
  }

  if (verifiedBase) markVerifiedApiBase(verifiedBase)
  return {
    code,
    userCode,
    verificationUri,
    expiresIn,
    interval
  }
}

export async function pollForToken(
  deviceCode: string,
  onDirective?: (directive: PollTokenDirective) => void
): Promise<TokenResponse | null> {
  const body = `grant_type=device_token&client_id=${CLIENT_ID}&client_secret=${CLIENT_SECRET}&code=${encodeURIComponent(deviceCode)}`
  const response = await fetchApiPath('/oauth2/device', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body,
    allowFailoverRetry: false,
    isOAuth: true
  })

  if (response.status === 429) {
    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'))
    discardResponse(response)
    onDirective?.({ kind: 'rate_limited', retryAfterMs })
    return null
  }

  if (response.status >= 500) {
    discardResponse(response)
    onDirective?.({ kind: 'transient' })
    return null
  }

  if (response.ok && isExplicitNonJsonResponse(response)) {
    discardResponse(response)
    throw new ApiError('Malformed token response', 502, true)
  }

  const verifiedBase = responseLifecycles.get(response)?.base
  let data: Record<string, unknown> | null = null
  try {
    data = await readResponseJson<Record<string, unknown>>(response)
  } catch (err) {
    if (err instanceof ApiError && err.status === 408) throw err
    if (!response.ok) {
      throw new ApiError(`Failed to get token: ${response.status}`, response.status)
    }
    throw new ApiError('Malformed token response', 502, true)
  }

  if (data?.error === 'authorization_pending') {
    onDirective?.({ kind: 'pending' })
    return null
  }

  if (data?.error === 'slow_down') {
    onDirective?.({ kind: 'slow_down' })
    return null
  }

  if (!response.ok || !data || data.error) {
    throw new ApiError(String(data?.error || 'Failed to get token'), response.status)
  }

  const normalized = normalizeTokenResponse(data)
  if (verifiedBase) markVerifiedApiBase(verifiedBase)
  return normalized
}

export async function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  const body = `grant_type=refresh_token&client_id=${CLIENT_ID}&client_secret=${CLIENT_SECRET}&refresh_token=${encodeURIComponent(refreshToken)}`
  const response = await fetchApiPath('/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body,
    allowFailoverRetry: false,
    isOAuth: true
  })

  if (!response.ok) {
    if (response.status === 400) {
      if (isExplicitNonJsonResponse(response)) {
        discardResponse(response)
        throw new ApiError('Non-JSON HTTP 400 during token refresh', 400, true, false)
      }
      let errBody: Record<string, unknown> | null = null
      try {
        errBody = await readResponseJson<Record<string, unknown>>(response)
      } catch (err) {
        if (err instanceof ApiError && err.status === 408) throw err
        throw new ApiError('Non-JSON HTTP 400 during token refresh', 400, true, false)
      }
      if (!errBody || typeof errBody !== 'object' || Array.isArray(errBody)) {
        throw new ApiError('Malformed HTTP 400 during token refresh', 400, true, false)
      }
      const oauthError = typeof errBody.error === 'string' ? errBody.error.trim().toLowerCase() : ''
      const errDesc = typeof errBody.error_description === 'string'
        ? errBody.error_description
        : (typeof errBody.message === 'string' ? errBody.message : '')
      // Prioritize machine-readable OAuth error code; only inspect description
      // when no explicit error code is provided (avoid wiping tokens on e.g. invalid_request).
      const isRevoked = oauthError
        ? OAUTH_REVOCATION_ERRORS.has(oauthError)
        : /\b(?:invalid[_\s-]?grant|invalid[_\s-]?token|token[_\s-]?revoked|token[_\s-]?expired)\b/i.test(errDesc)
      if (isRevoked) {
        throw new ApiError(oauthError || 'Failed to refresh token', 400, false, true)
      }
      throw new ApiError(oauthError || 'HTTP 400 during token refresh', 400, false, false)
    }

    if (response.status === 401) {
      const nonJson = isExplicitNonJsonResponse(response)
      discardResponse(response)
      if (nonJson) {
        throw new ApiError('Non-JSON HTTP 401 during token refresh', 401, true, false)
      }
      throw new ApiError('Failed to refresh token', 401, false, true)
    }

    discardResponse(response)
    throw new ApiError('Failed to refresh token', response.status, false, false)
  }

  if (isExplicitNonJsonResponse(response)) {
    discardResponse(response)
    throw new ApiError('Malformed token refresh response', 502, true, false)
  }

  const verifiedBase = responseLifecycles.get(response)?.base
  let data: unknown
  try {
    data = await readResponseJson(response)
  } catch (err) {
    if (err instanceof ApiError) throw err
    throw new ApiError('Malformed token refresh response', 502, true, false)
  }

  const normalized = normalizeTokenResponse(data, { fallbackRefreshToken: refreshToken })
  if (verifiedBase) markVerifiedApiBase(verifiedBase)
  return normalized
}

export const TOKEN_CLOCK_SKEW_MS = 60_000

interface ActiveRefresh {
  generation: number
  refreshToken: string
  promise: Promise<Tokens>
}

let activeRefresh: ActiveRefresh | null = null

export async function forceRefreshTokens(
  refreshToken: string,
  expectedGeneration = getAuthSessionGeneration()
): Promise<Tokens> {
  const initialTokens = getTokens()
  if (
    expectedGeneration !== getAuthSessionGeneration() ||
    !initialTokens ||
    initialTokens.refresh !== refreshToken
  ) {
    throw new ApiError('Auth session invalidated', 401)
  }

  if (
    !activeRefresh ||
    activeRefresh.generation !== expectedGeneration ||
    activeRefresh.refreshToken !== refreshToken
  ) {
    const entry: ActiveRefresh = {
      generation: expectedGeneration,
      refreshToken,
      promise: Promise.resolve(initialTokens)
    }
    entry.promise = (async () => {
      try {
        const newTokens = await refreshAccessToken(refreshToken)
        const rawExpiresIn = parseStrictPositiveNumber(newTokens?.expiresIn, 0, false)
        if (!newTokens?.accessToken || rawExpiresIn === null) {
          throw new ApiError('Malformed token refresh response', 502)
        }
        const updatedTokens: Tokens = {
          access: newTokens.accessToken,
          refresh: newTokens.refreshToken || refreshToken,
          expiresAt: Date.now() + rawExpiresIn * 1000
        }
        const currentTokens = getTokens()
        if (
          expectedGeneration !== getAuthSessionGeneration() ||
          !currentTokens ||
          currentTokens.refresh !== refreshToken
        ) {
          throw new ApiError('Auth session invalidated', 401)
        }
        saveTokens(updatedTokens)
        return updatedTokens
      } finally {
        if (activeRefresh === entry) {
          activeRefresh = null
        }
      }
    })()
    activeRefresh = entry
  }

  return await activeRefresh.promise
}

async function ensureFreshTokens(expectedGeneration?: number): Promise<Tokens> {
  const generation = expectedGeneration ?? getAuthSessionGeneration()
  if (generation !== getAuthSessionGeneration()) {
    throw new ApiError('Auth session invalidated', 401)
  }
  const tokens = getTokens()
  if (!tokens) {
    handleAuthError(generation)
    throw new ApiError('Not authenticated', 401)
  }

  if (Date.now() + TOKEN_CLOCK_SKEW_MS < tokens.expiresAt) {
    return tokens
  }

  try {
    return await forceRefreshTokens(tokens.refresh, generation)
  } catch (err) {
    if (generation !== getAuthSessionGeneration()) {
      throw new ApiError('Auth session invalidated', 401)
    }
    if (isAuthFailure(err)) {
      handleAuthError(generation)
      throw new ApiError('Token refresh failed', 401)
    }
    throw err
  }
}

function buildAuthHeaders(options: ApiFetchOptions, accessToken: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (options.headers) {
    if (options.headers instanceof Headers) {
      options.headers.forEach((value, key) => {
        headers[key] = value
      })
    } else if (typeof options.headers === 'object') {
      Object.assign(headers, options.headers)
    }
  }
  headers['Authorization'] = `Bearer ${accessToken}`
  return headers
}

async function authFetch(
  path: string,
  options: ApiFetchOptions = {},
  timeoutMs = 20000,
  isRetry = false,
  capturedGeneration?: number
): Promise<Response> {
  const generation = capturedGeneration ?? getAuthSessionGeneration()
  if (generation !== getAuthSessionGeneration()) {
    throw new ApiError('Auth session invalidated', 401)
  }
  const freshTokens = await ensureFreshTokens(generation)
  if (generation !== getAuthSessionGeneration()) {
    throw new ApiError('Auth session invalidated', 401)
  }
  const accessToken = freshTokens.access
  const headers = buildAuthHeaders(options, accessToken)

  const response = await fetchApiPath(path, { ...options, headers }, timeoutMs)

  if (response.status === 401) {
    discardResponse(response)
    if (generation !== getAuthSessionGeneration()) {
      throw new ApiError('Auth session invalidated', 401)
    }
    if (!isRetry && freshTokens.refresh) {
      const latest = getTokens()
      if (generation !== getAuthSessionGeneration() || !latest) {
        throw new ApiError('Auth session invalidated', 401)
      }
      if (latest.access && latest.access !== accessToken) {
        return authFetch(path, options, timeoutMs, true, generation)
      }
      try {
        await forceRefreshTokens(latest.refresh || freshTokens.refresh, generation)
      } catch (err) {
        if (generation !== getAuthSessionGeneration()) {
          throw new ApiError('Auth session invalidated', 401)
        }
        if (isAuthFailure(err)) {
          handleAuthError(generation)
          throw new ApiError('Not authenticated', 401)
        }
        throw err
      }
      if (generation !== getAuthSessionGeneration()) {
        throw new ApiError('Auth session invalidated', 401)
      }
      return authFetch(path, options, timeoutMs, true, generation)
    }
    handleAuthError(generation)
    throw new ApiError('Not authenticated', 401)
  }

  return response
}

async function authFetchJson<T = Record<string, unknown>>(
  path: string,
  options: ApiFetchOptions = {},
  timeoutMs = 20000,
  isRetry = false,
  capturedGeneration?: number
): Promise<ApiJsonResult<T>> {
  const generation = capturedGeneration ?? getAuthSessionGeneration()
  if (generation !== getAuthSessionGeneration()) {
    throw new ApiError('Auth session invalidated', 401)
  }
  const freshTokens = await ensureFreshTokens(generation)
  if (generation !== getAuthSessionGeneration()) {
    throw new ApiError('Auth session invalidated', 401)
  }
  const accessToken = freshTokens.access
  const headers = buildAuthHeaders(options, accessToken)

  const result = await fetchApiJson<T>(path, { ...options, headers }, timeoutMs)

  if (result.response.status === 401) {
    if (generation !== getAuthSessionGeneration()) {
      throw new ApiError('Auth session invalidated', 401)
    }
    if (!isRetry && freshTokens.refresh) {
      const latest = getTokens()
      if (generation !== getAuthSessionGeneration() || !latest) {
        throw new ApiError('Auth session invalidated', 401)
      }
      if (latest.access && latest.access !== accessToken) {
        return authFetchJson<T>(path, options, timeoutMs, true, generation)
      }
      try {
        await forceRefreshTokens(latest.refresh || freshTokens.refresh, generation)
      } catch (err) {
        if (generation !== getAuthSessionGeneration()) {
          throw new ApiError('Auth session invalidated', 401)
        }
        if (isAuthFailure(err)) {
          handleAuthError(generation)
          throw new ApiError('Not authenticated', 401)
        }
        throw err
      }
      if (generation !== getAuthSessionGeneration()) {
        throw new ApiError('Auth session invalidated', 401)
      }
      return authFetchJson<T>(path, options, timeoutMs, true, generation)
    }
    handleAuthError(generation)
    throw new ApiError('Not authenticated', 401)
  }

  return result
}

export interface WatchingItem {
  id: number
  title: string
  type: string
  subtype: string
  posters: Poster
  year: number,
  total: number
  watched: number
  new: number
}

export interface WatchingResponse {
  items: WatchingItem[]
}

type ItemCardMeta = Pick<
  MovieItem,
  'imdbRating' | 'kinopoiskRating' | 'ratingPercentage' | 'quality' | 'year'
> & Partial<Pick<MovieItem, 'title' | 'type' | 'posters' | 'rating'>> & {
  imdb?: number | string | null
}

function itemDetailsToMeta(
  item: Pick<MovieItem, 'imdbRating' | 'kinopoiskRating' | 'ratingPercentage' | 'quality' | 'year'> &
    Partial<Pick<MovieItem, 'title' | 'type' | 'posters' | 'rating'>> & { imdb?: number | string | null }
): ItemCardMeta {
  return {
    ...(item.title ? { title: item.title } : {}),
    ...(item.type ? { type: item.type } : {}),
    ...(item.posters ? { posters: item.posters } : {}),
    ...(typeof item.rating === 'number' ? { rating: item.rating } : {}),
    ...(item.imdb !== undefined ? { imdb: item.imdb } : {}),
    imdbRating: item.imdbRating,
    kinopoiskRating: item.kinopoiskRating,
    ratingPercentage: item.ratingPercentage,
    quality: item.quality,
    year: item.year
  }
}

function rawItemRecordToMeta(raw: Record<string, unknown>): ItemCardMeta {
  const posters = raw.posters && typeof raw.posters === 'object'
    ? (raw.posters as Poster)
    : undefined
  return {
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title } : {}),
    ...(typeof raw.type === 'string' && raw.type ? { type: raw.type } : {}),
    ...(posters ? { posters } : {}),
    ...(typeof raw.rating === 'number' ? { rating: raw.rating } : {}),
    ...(raw.imdb !== undefined ? { imdb: raw.imdb as number | string | null } : {}),
    imdbRating: Number(raw.imdb_rating) || 0,
    kinopoiskRating: Number(raw.kinopoisk_rating) || 0,
    ratingPercentage: Number(raw.rating_percentage) || 0,
    quality: Number(raw.quality) || 0,
    year: Number(raw.year) || 0
  }
}

export async function fetchItemCardMeta(
  id: number,
  options?: { signal?: AbortSignal }
): Promise<ItemCardMeta | null> {
  if (options?.signal?.aborted) return null
  const metaKey = createCacheKey('item-meta', id)
  const cachedMeta = getCached<ItemCardMeta>(metaKey)
  if (cachedMeta) return cachedMeta

  const cachedItem = getCached<ItemDetails>(createCacheKey('item', 'nolinks', id))
  if (cachedItem) {
    const meta = itemDetailsToMeta(cachedItem)
    const rev = beginCacheWrite(metaKey)
    setCacheIfCurrent(metaKey, rev, meta)
    return meta
  }

  try {
    const startVersion = getInvalidationVersion()
    return await withInflight<ItemCardMeta | null>(metaKey, async (isCurrent, transportSignal) => {
      const rev = beginCacheWrite(metaKey)
      const { response, data } = await authFetchJson<{ item: Record<string, unknown> }>(
        `/v1/items/${id}?nolinks=1`,
        {
          ...(transportSignal ? { signal: transportSignal } : {}),
          validateJson: (raw) => isPlainRecord(raw) && isPlainRecord(raw.item)
        }
      )
      if (!response.ok || !data || !data.item || typeof data.item !== 'object') {
        return null
      }
      // Keep only compact card metadata on the cold background path — never cache full
      // multi-season ItemDetails trees until the user actually opens ItemScreen (#60).
      const meta = rawItemRecordToMeta(data.item)
      if (!isCurrent() || getInvalidationVersion() !== startVersion) {
        return getCached<ItemCardMeta>(metaKey)
      }
      if (!setCacheIfCurrent(metaKey, rev, meta)) {
        // Another fresher write (such as `getItem(id, { refresh: true })`) already
        // advanced `metaKey`'s revision — return its newer cached metadata (or null)
        // instead of leaking stale fields into derived lists like `watching_v2` (#60).
        return getCached<ItemCardMeta>(metaKey)
      }
      return meta
    }, options?.signal ? { signal: options.signal } : undefined)
  } catch {
    return null
  }
}

export interface EnrichMetaOptions {
  signal?: AbortSignal
  isActive?: () => boolean
}

export async function enrichMovieItemsMeta(
  items: MovieItem[],
  concurrency = 3,
  options?: EnrichMetaOptions
): Promise<MovieItem[]> {
  const missing = items.filter(item =>
    item.quality <= 0 || item.year <= 0 || (item.imdbRating <= 0 && item.kinopoiskRating <= 0 && item.ratingPercentage <= 0)
  )
  if (missing.length === 0) return items

  const shouldStop = () => Boolean(options?.signal?.aborted || (options?.isActive && !options.isActive()))
  if (shouldStop()) return items

  const metas: Array<ItemCardMeta | null> = new Array(missing.length)
  const workerCount = Math.min(missing.length, Math.max(1, Math.floor(concurrency)))
  let nextIndex = 0

  async function worker(): Promise<void> {
    while (!shouldStop() && nextIndex < missing.length) {
      const index = nextIndex
      nextIndex += 1
      const meta = await fetchItemCardMeta(
        missing[index].id,
        options?.signal ? { signal: options.signal } : undefined
      )
      if (shouldStop()) return
      metas[index] = meta
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  if (shouldStop()) return items

  const byId = new Map<number, ItemCardMeta>()
  missing.forEach((item, index) => {
    // Prefer the freshest cached compact metadata in case a concurrent
    // `getItem(id, { refresh: true })` updated `item-meta:{id}` while another
    // sibling card in this enrichment batch was still in flight (#60).
    const meta = getCached<ItemCardMeta>(createCacheKey('item-meta', item.id)) ?? metas[index]
    if (meta) byId.set(item.id, meta)
  })
  if (byId.size === 0) return items

  return items.map(item => {
    const meta = byId.get(item.id)
    if (!meta) return item
    return {
      ...item,
      imdbRating: item.imdbRating > 0 ? item.imdbRating : meta.imdbRating,
      kinopoiskRating: item.kinopoiskRating > 0 ? item.kinopoiskRating : meta.kinopoiskRating,
      ratingPercentage: item.ratingPercentage > 0 ? item.ratingPercentage : meta.ratingPercentage,
      quality: item.quality > 0 ? item.quality : meta.quality,
      year: item.year > 0 ? item.year : meta.year
    }
  })
}

export interface GetWatchingOptions {
  /** Return the two watching lists immediately; fill ratings/quality later. */
  enrich?: boolean
  /** Maximum parallel item-detail requests used for missing card metadata. */
  concurrency?: number
  signal?: AbortSignal
}

export async function getWatching(options: GetWatchingOptions = {}): Promise<MovieItem[]> {
  if (options.signal?.aborted) {
    throw createAbortError()
  }
  const enrichedKey = 'watching_v2'
  const cachedEnriched = getCached<MovieItem[]>(enrichedKey)
  if (cachedEnriched) return filterHiddenAnime(cachedEnriched)

  const baseKey = 'watching_base_v2'
  let baseItems = getCached<MovieItem[]>(baseKey)
  let baseComplete = baseItems !== null
  if (!baseItems) {
    baseItems = await withInflight(baseKey, async (isCurrent, transportSignal) => {
      const [moviesResult, serialsResult] = await Promise.all([
        authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/watching/movies?subscribed=1`, {
          ...(transportSignal ? { signal: transportSignal } : {}),
          validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
        }),
        authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/watching/serials?subscribed=1`, {
          ...(transportSignal ? { signal: transportSignal } : {}),
          validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
        })
      ])

      if (!moviesResult.response.ok && !serialsResult.response.ok) {
        throw new ApiError(
          'Failed to fetch watching list',
          moviesResult.response.status || serialsResult.response.status || 500
        )
      }

      const moviesData = moviesResult.response.ok && moviesResult.data ? moviesResult.data : { items: [] }
      const serialsData = serialsResult.response.ok && serialsResult.data ? serialsResult.data : { items: [] }
      const allItems = [...(moviesData.items || []), ...(serialsData.items || [])]
      const result = allItems.map(mapToMovieItem)
      if (moviesResult.response.ok && serialsResult.response.ok && isCurrent() && !transportSignal?.aborted) {
        setCache(baseKey, result)
      }
      return result
    }, options.signal ? { signal: options.signal } : undefined)
    baseComplete = getCached<MovieItem[]>(baseKey) !== null
  }

  if (options.signal?.aborted) {
    throw createAbortError()
  }

  if (options.enrich === false || baseItems.length === 0) return filterHiddenAnime(baseItems)

  const enriched = await withInflight(enrichedKey, async (isCurrent, transportSignal) => {
    const result = await enrichMovieItemsMeta(baseItems!, options.concurrency, {
      signal: transportSignal,
      isActive: () => isCurrent() && !transportSignal?.aborted
    })
    if (baseComplete && isCurrent() && !transportSignal?.aborted) {
      setCache(enrichedKey, result)
    }
    return result
  }, options.signal ? { signal: options.signal } : undefined)
  return filterHiddenAnime(enriched)
}

export async function getWatchingSerials(): Promise<WatchingItem[]> {
  const cacheKey = 'watching_serials'
  const cached = getCached<WatchingItem[]>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/watching/serials?subscribed=1`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch watching serials', response.status)
    }

    const items = data.items || []

    const result: WatchingItem[] = items.map((item: Record<string, unknown>) => ({
      id: item.id as number,
      title: item.title as string,
      type: item.type as string,
      subtype: (item.subtype || '') as string,
      year: (item.year || 0) as number,
      posters: item.posters as Poster,
      total: (item.total || 0) as number,
      watched: (item.watched || 0) as number,
      new: (item.new || 0) as number
    }))

    if (isCurrent()) {
      setCache(cacheKey, result)
    }
    return result
  })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function hasValidEntityId(raw: unknown): boolean {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || !/^\d+$/.test(trimmed)) return false
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed > 0
  }
  return false
}

let scopedAuthGeneration: number | null = null
let scopedRequestSignal: AbortSignal | undefined = undefined

export function runWithAuthSessionGeneration<T>(generation: number, fn: () => T): T {
  const prev = scopedAuthGeneration
  scopedAuthGeneration = generation
  try {
    return fn()
  } finally {
    scopedAuthGeneration = prev
  }
}

export function runWithRequestSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  const prev = scopedRequestSignal
  scopedRequestSignal = signal
  try {
    return fn()
  } finally {
    scopedRequestSignal = prev
  }
}

export async function getItems(params: ItemsParams = {}): Promise<ItemsResponse> {
  const query = buildItemsQuery(params)
  const cacheKey = query ? `items:${query}` : 'items'
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const { response, data } = await authFetchJson<{
      items: Record<string, unknown>[]
      pagination: { current: number; total: number; total_items: number; perpage: number }
    }>(`/v1/items?${query}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items) && isPlainRecord(raw.pagination)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch items', response.status)
    }

    const parsed: ItemsResponse = {
      items: data.items.map(mapToMovieItem),
      pagination: {
        current: data.pagination.current,
        total: data.pagination.total,
        totalItems: data.pagination.total_items,
        perpage: data.pagination.perpage
      }
    }

    if (isCurrent()) {
      setCache(cacheKey, parsed)
    }
    return parsed
  })
  return applyHideAnimeToResponse(result)
}

async function getItemsShortcut(
  path: 'popular' | 'fresh' | 'hot',
  type?: ItemsParams['type'],
  page: number = 0,
  perpage: number = 20
): Promise<ItemsResponse> {
  const cacheKey = `items:${path}:type=${encodeQueryValue(type || '')}&page=${encodeQueryValue(page)}&perpage=${encodeQueryValue(perpage)}`
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    if (type) searchParams.set('type', type)
    searchParams.set('page', page.toString())
    searchParams.set('perpage', perpage.toString())

    const { response, data } = await authFetchJson<{
      items?: Record<string, unknown>[]
      pagination?: { current?: number; total?: number; total_items?: number; perpage?: number }
    }>(`/v1/items/${path}?${searchParams}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError(`Failed to fetch ${path} items`, response.status)
    }

    const parsed: ItemsResponse = {
      items: (data.items || []).map(mapToMovieItem),
      pagination: {
        current: data.pagination?.current || page,
        total: data.pagination?.total || 1,
        totalItems: data.pagination?.total_items || 0,
        perpage: data.pagination?.perpage || perpage
      }
    }

    if (isCurrent()) {
      setCache(cacheKey, parsed)
    }
    return parsed
  })
  return applyHideAnimeToResponse(result)
}

/** Shortcut used by Kinopub web for "Популярные ..." */
export function getPopularItems(type?: ItemsParams['type'], perpage = 20): Promise<ItemsResponse> {
  return getItemsShortcut('popular', type, 0, perpage)
}

/** Shortcut used by Kinopub web for "Новые/свежие ..." */
export function getFreshItems(
  type?: ItemsParams['type'],
  perpage = 20,
  page = 0
): Promise<ItemsResponse> {
  return getItemsShortcut('fresh', type, page, perpage)
}

export function getHotItems(type?: ItemsParams['type'], perpage = 20): Promise<ItemsResponse> {
  return getItemsShortcut('hot', type, 0, perpage)
}

export interface SearchParams {
  q: string
  field?: 'title' | 'director' | 'actor'
  type?: string
  page?: number
  perpage?: number
}

export async function searchItems(params: SearchParams): Promise<ItemsResponse> {
  const page = typeof params.page === 'number' && Number.isFinite(params.page) && params.page > 0
    ? Math.floor(params.page)
    : undefined
  const keyParts: string[] = [`q=${encodeQueryValue(params.q)}`]
  if (params.field) keyParts.push(`field=${encodeQueryValue(params.field)}`)
  if (params.type) keyParts.push(`type=${encodeQueryValue(params.type)}`)
  if (page && page > 1) keyParts.push(`page=${encodeQueryValue(page)}`)
  if (params.perpage) keyParts.push(`perpage=${encodeQueryValue(params.perpage)}`)
  const cacheKey = `search:${keyParts.join('&')}`
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    searchParams.set('q', params.q)
    if (params.field) searchParams.set('field', params.field)
    if (params.type) searchParams.set('type', params.type)
    if (page) searchParams.set('page', page.toString())
    if (params.perpage) searchParams.set('perpage', params.perpage.toString())

    const { response, data } = await authFetchJson<{
      items?: Record<string, unknown>[]
      pagination?: { current: number; total: number; total_items: number; perpage: number }
    }>(`/v1/items/search?${searchParams}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to search items', response.status)
    }

    const fallbackPage = page || 1
    const parsed: ItemsResponse = {
      items: (data.items || []).map(mapToMovieItem),
      pagination: data.pagination ? {
        current: data.pagination.current,
        total: data.pagination.total,
        totalItems: data.pagination.total_items,
        perpage: data.pagination.perpage
      } : {
        current: fallbackPage,
        total: fallbackPage,
        totalItems: data.items?.length || 0,
        perpage: params.perpage || 20
      }
    }

    if (isCurrent()) {
      setCache(cacheKey, parsed)
    }
    return parsed
  })

  return applyHideAnimeToResponse(result)
}

export interface SelectOption {
  id: number
  label: string
  selected: number
  location?: string
}

export interface DeviceSettings {
  support4k: number
  supportHevc: number
  supportHdr: number
  supportSsl: number
  mixedPlaylist: number
  serverLocation: SelectOption[]
  streamingType: SelectOption[]
}

export interface DeviceInfo {
  id: number
  settings: DeviceSettings
}

let lastKnownDeviceInfo: { generation: number; info: DeviceInfo } | null = null

export function getCachedDeviceInfo(): DeviceInfo | null {
  const cached = getCached<DeviceInfo>(createCacheKey('device', 'info'))
  if (cached) return cached
  if (lastKnownDeviceInfo && lastKnownDeviceInfo.generation === getAuthSessionGeneration()) {
    return lastKnownDeviceInfo.info
  }
  return null
}

export async function getDeviceInfo(options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<DeviceInfo> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw createAbortError()
  }
  const cacheKey = createCacheKey('device', 'info')
  const cached = getCached<DeviceInfo>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent, transportSignal) => {
    const captureGen = getAuthSessionGeneration()
    const { response, data } = await authFetchJson<{
      device: {
        id: number
        settings?: {
          support4k?: { value?: number }
          supportHevc?: { value?: number }
          supportHdr?: { value?: number }
          supportSsl?: { value?: number }
          mixedPlaylist?: { value?: number }
          serverLocation?: { value?: SelectOption[] }
          streamingType?: { value?: SelectOption[] }
        }
      }
    }>(`/v1/device/info`, {
      ...(transportSignal ? { signal: transportSignal } : {}),
      validateJson: (raw) => isPlainRecord(raw) && isPlainRecord(raw.device) && hasValidEntityId(raw.device.id)
    }, options?.timeoutMs ?? 20000)

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch device info', response.status)
    }

    const device = data.device

    const result: DeviceInfo = {
      id: Number(device.id),
      settings: {
        support4k: device.settings?.support4k?.value ?? 0,
        supportHevc: device.settings?.supportHevc?.value ?? 0,
        supportHdr: device.settings?.supportHdr?.value ?? 0,
        supportSsl: device.settings?.supportSsl?.value ?? 0,
        mixedPlaylist: device.settings?.mixedPlaylist?.value ?? 0,
        serverLocation: device.settings?.serverLocation?.value || [],
        streamingType: device.settings?.streamingType?.value || []
      }
    }
    if (isCurrent()) {
      setCache(cacheKey, result)
      if (captureGen === getAuthSessionGeneration()) {
        lastKnownDeviceInfo = { generation: captureGen, info: result }
      }
    }
    return result
  }, { signal })
}

export interface UpdateSettingsParams {
  support4k?: number
  supportHevc?: number
  supportHdr?: number
  supportSsl?: number
  mixedPlaylist?: number
  serverLocation?: number
  streamingType?: number
}

export async function updateDeviceSettings(
  deviceId: number,
  settings: UpdateSettingsParams,
  options?: { authGeneration?: number }
): Promise<void> {
  const generation = options?.authGeneration ?? scopedAuthGeneration ?? getAuthSessionGeneration()
  if (generation !== getAuthSessionGeneration()) {
    throw new ApiError('Auth session invalidated', 401)
  }

  const response = await authFetch(
    `/v1/device/${deviceId}/settings`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
      allowFailoverRetry: false
    },
    20000,
    false,
    generation
  )

  await assertMutationResponseOk(response, 'Failed to update settings')

  if (generation !== getAuthSessionGeneration()) {
    return
  }

  lastKnownDeviceInfo = null
  invalidateCache('device:info')
  invalidateCache('media-links:')
  invalidateCache('tv')
}

/** Chrome build from UA — matches official Kinopub TV device cards. */
function getChromeHardwareLabel(): string {
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
    const match = ua.match(/Chrome\/[\d.]+/)
    if (match) return match[0].replace('/', ' ')
  } catch {
    // ignore
  }
  return 'Chrome'
}

export async function registerDevice(): Promise<void> {
  return withInflight('device:register', async () => {
    const response = await authFetch(`/v1/device/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: isTizen() ? 'KinoWatch Samsung' : 'Kinopub TV',
        hardware: getChromeHardwareLabel(),
        software: isTizen() ? 'Tizen TV (KinoWatch)' : 'Web OS TV (Kinopub TV)'
      }),
      allowFailoverRetry: false
    })

    if (!response.ok && import.meta.env.DEV) {
      console.warn('Failed to register device:', response.status)
    }
    discardResponse(response)
  })
}

export async function unlinkDevice(): Promise<void> {
  const generation = getAuthSessionGeneration()
  const response = await authFetch(
    '/v1/device/unlink',
    {
      method: 'POST',
      allowFailoverRetry: false
    },
    20000,
    false,
    generation
  )

  await assertMutationResponseOk(response, 'Failed to unlink device')
}

export interface UserSubscription {
  active: boolean
  endTime: number
  days: number
}

export interface User {
  username: string
  avatar: string
  subscription: UserSubscription
}

export async function getUser(): Promise<User> {
  const { response, data } = await authFetchJson<{
    user: {
      username?: string
      avatar?: string
      subscription?: { active?: boolean; end_time?: number; days?: number }
    }
  }>(`/v1/user`, {
    validateJson: (raw) => isPlainRecord(raw) && isPlainRecord(raw.user)
  })

  if (!response.ok || !data) {
    throw new ApiError('Failed to fetch user', response.status)
  }

  const user = data.user

  const result: User = {
    username: user.username || '',
    avatar: user.avatar || '',
    subscription: {
      active: user.subscription?.active ?? false,
      endTime: user.subscription?.end_time ?? 0,
      days: user.subscription?.days ?? 0
    }
  }

  return result
}


function normalizeVideoFile(raw: Record<string, unknown>): VideoFile {
  const urls = (raw.urls || raw.url || {}) as Record<string, string | undefined>
  const url: VideoFile['url'] = {}
  if (urls.http !== undefined) url.http = urls.http
  if (urls.hls !== undefined) url.hls = urls.hls
  if (urls.hls2 !== undefined) url.hls2 = urls.hls2
  if (urls.hls4 !== undefined) url.hls4 = urls.hls4
  const file: VideoFile = {
    quality: String(raw.quality || ''),
    url
  }
  const rawCodec = typeof raw.codec === 'string'
    ? raw.codec.trim()
    : (typeof raw.vcodec === 'string' ? raw.vcodec.trim() : '')
  if (rawCodec) file.codec = rawCodec
  if (typeof raw.profile === 'string' && raw.profile.trim()) file.profile = raw.profile.trim()
  if (raw.h265 !== undefined) file.h265 = Boolean(raw.h265)
  if (raw.hevc !== undefined) file.hevc = Boolean(raw.hevc)
  if (raw.hdr !== undefined) file.hdr = Boolean(raw.hdr)
  const rawBitDepth = Number(raw.bitDepth ?? raw.bit_depth)
  if (Number.isFinite(rawBitDepth) && rawBitDepth > 0) file.bitDepth = Math.trunc(rawBitDepth)
  return file
}

function normalizeSubtitles(raw: unknown): Subtitle[] {
  if (!Array.isArray(raw)) return []
  return raw.map((entry, index) => {
    const s = (entry || {}) as Record<string, unknown>
    const lang = s.lang ?? s.language ?? s.title
    return {
      lang: String(lang || `sub${index + 1}`),
      shift: Number(s.shift) || 0,
      embed: Boolean(s.embed),
      forced: Boolean(s.forced),
      file: String(s.file || ''),
      url: String(s.url || '')
    }
  }).filter(sub => Boolean(sub.url || sub.lang))
}

export interface MediaLinks {
  files: VideoFile[]
  subtitles: Subtitle[]
}

/** Full files + subtitles for a media/video id (Kinopub media-links). */
export async function getMediaLinks(mediaId: number | string, options?: { refresh?: boolean; signal?: AbortSignal }): Promise<MediaLinks> {
  const cacheKey = createCacheKey('media-links', mediaId)
  const fetchLinks = async (transportSignal?: AbortSignal): Promise<MediaLinks> => {
    const { response, data } = await authFetchJson<{
      files?: Record<string, unknown>[]
      subtitles?: unknown
    }>(`/v1/items/media-links?mid=${mediaId}`, {
      ...(transportSignal ? { signal: transportSignal } : {}),
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.files)
    })
    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch media links', response.status)
    }
    return {
      files: Array.isArray(data.files) ? data.files.map((f: Record<string, unknown>) => normalizeVideoFile(f)) : [],
      subtitles: normalizeSubtitles(data.subtitles)
    }
  }
  return fetchWithRefresh(cacheKey, fetchLinks, {
    refresh: options?.refresh,
    signal: options?.signal
  })
}

export async function getItem(
  id: number,
  options?: { refresh?: boolean; bypassInflight?: boolean; signal?: AbortSignal }
): Promise<ItemDetails> {
  const cacheKey = createCacheKey('item', 'nolinks', id)
  const effectiveSignal = options?.signal ?? scopedRequestSignal
  const fetchItem = async (transportSignal?: AbortSignal): Promise<ItemDetails> => {
    const { response, data } = await authFetchJson<{ item: Record<string, unknown> }>(
      `/v1/items/${id}?nolinks=1`,
      {
        ...(transportSignal ? { signal: transportSignal } : {}),
        validateJson: (raw) => isPlainRecord(raw) && isPlainRecord(raw.item)
      }
    )

    if (!response.ok || !data || !data.item || typeof data.item !== 'object') {
      throw new ApiError('Failed to fetch item', response.status)
    }

    const item = data.item

    const parsePersonsFromString = (str: unknown): Person[] => {
      if (typeof str !== 'string' || !str) return []
      return str.split(',').map((name, i) => ({
        id: i,
        name: name.trim()
      })).filter(p => p.name)
    }

    const parsePersonsFromArray = (arr: unknown): Person[] => {
      if (!Array.isArray(arr)) return []
      return arr.map((p: Record<string, unknown>) => ({
        id: p.id as number,
        name: (p.name || p.title || '') as string
      })).filter(p => p.name)
    }

    const parseGenres = (arr: unknown): Genre[] => {
      if (!Array.isArray(arr)) return []
      return arr.map((g: Record<string, unknown>) => ({
        id: g.id as number,
        title: (g.title || g.name || '') as string,
        type: (g.type || '') as string
      })).filter(g => g.title)
    }

    const parseCountries = (arr: unknown): Country[] => {
      if (!Array.isArray(arr)) return []
      return arr.map((c: Record<string, unknown>) => ({
        id: c.id as number,
        title: (c.title || c.name || '') as string
      })).filter(c => c.title)
    }

    const directors = typeof item.director === 'string'
      ? parsePersonsFromString(item.director)
      : parsePersonsFromArray(item.directors)

    const actors = typeof item.cast === 'string'
      ? parsePersonsFromString(item.cast)
      : parsePersonsFromArray(item.actors)

    const result: ItemDetails = {
      id: item.id as number,
      ...(typeof item.sid === 'string' && item.sid.trim() ? { sid: item.sid.trim() } : {}),
      ...(item.imdb !== undefined ? { imdb: item.imdb as number | string | null } : {}),
      title: (item.title || '') as string,
      type: (item.type || '') as string,
      ...(typeof item.subtype === 'string' && item.subtype ? { subtype: item.subtype } : {}),
      year: (item.year || 0) as number,
      plot: (item.plot || '') as string,
      posters: (item.posters || { small: '', medium: '', big: '' }) as Poster,
      rating: (item.rating || 0) as number,
      imdbRating: (item.imdb_rating || 0) as number,
      kinopoiskRating: (item.kinopoisk_rating || 0) as number,
      ratingPercentage: (item.rating_percentage as number) || 0,
      quality: Number(item.quality) || 0,
      views: (item.views || 0) as number,
      directors,
      actors,
      countries: parseCountries(item.countries),
      genres: parseGenres(item.genres),
      videos: Array.isArray(item.videos)
        ? (item.videos as Record<string, unknown>[]).map(normalizeVideoEntry)
        : (item.videos as Video[] | undefined),
      seasons: Array.isArray(item.seasons)
        ? (item.seasons as Record<string, unknown>[]).map(normalizeSeasonEntry)
        : (item.seasons as Season[] | undefined),
      duration: item.duration as ItemDetails['duration'],
      trailer: item.trailer ? (extractTrailerFromRecord({ trailer: item.trailer }) || undefined) : undefined
    }

    return result
  }

  const startVersion = getInvalidationVersion()
  const startAuthGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
  return fetchWithRefresh<ItemDetails>(cacheKey, fetchItem, {
    refresh: options?.refresh,
    bypassInflight: options?.bypassInflight,
    signal: effectiveSignal,
    onCommit: (committed) => {
      if (getInvalidationVersion() !== startVersion) return
      if (typeof getAuthSessionGeneration === 'function' && getAuthSessionGeneration() !== startAuthGen) return
      // Always publish compact `item-meta:{id}` and advance its write revision for
      // every winning full `getItem` — even when the full ItemDetails exceeds the
      // LRU weight cap and is skipped from `item:nolinks:{id}` (#60).
      const metaKey = createCacheKey('item-meta', id)
      const metaRev = beginCacheWrite(metaKey)
      setCacheIfCurrent(metaKey, metaRev, itemDetailsToMeta(committed))
    }
  })
}

export interface MarkTimeParams {
  id: number
  time: number
  video?: number
  season?: number
  completed?: boolean
  authGeneration?: number
}

const COMPLETED_PROGRESS_THRESHOLD_SEC = 30

function patchCachedPlaybackProgress(params: MarkTimeParams): void {
  const cacheKey = createCacheKey('item', 'nolinks', params.id)
  const item = getCached<ItemDetails>(cacheKey)
  if (!item) return

  let updated: ItemDetails = item

  if (params.season !== undefined && item.seasons) {
    updated = {
      ...item,
      seasons: item.seasons.map(season => season.number !== params.season
        ? season
        : {
            ...season,
            episodes: season.episodes.map(episode => {
              if (params.video !== undefined && episode.number !== params.video) return episode
              const isCompleted = Boolean(
                params.completed ||
                (episode.duration && episode.duration > 0 && params.time >= episode.duration - COMPLETED_PROGRESS_THRESHOLD_SEC)
              )
              const progress: WatchingProgress = { time: params.time, status: isCompleted ? 1 : 0 }
              return {
                ...episode,
                ...(isCompleted ? { watched: 1 } : {}),
                watching: { ...episode.watching, ...progress }
              }
            })
          })
    }
  } else if (item.videos?.length) {
    const matchIndex = params.video !== undefined
      ? item.videos.findIndex(video => video.number === params.video)
      : 0
    const targetIndex = matchIndex >= 0 ? matchIndex : 0
    updated = {
      ...item,
      videos: item.videos.map((video, index) => {
        if (index !== targetIndex) return video
        const isCompleted = Boolean(
          params.completed ||
          (video.duration && video.duration > 0 && params.time >= video.duration - COMPLETED_PROGRESS_THRESHOLD_SEC)
        )
        const progress: WatchingProgress = { time: params.time, status: isCompleted ? 1 : 0 }
        return {
          ...video,
          ...(isCompleted ? { watched: 1 } : {}),
          watching: { ...video.watching, ...progress }
        }
      })
    }
  }

  setCache(cacheKey, updated)
}

/** Refresh user-specific lists once when playback closes, not on every progress ping. */
export function invalidatePlaybackLists(itemId?: number): void {
  invalidateCache('watching')
  invalidateCache('watching_v2')
  invalidateCache('watching_serials')
  invalidateCache('history')
  if (typeof itemId === 'number' && itemId > 0) {
    invalidateCache(createCacheKey('item', 'nolinks', itemId))
    invalidateCache(createCacheKey('item-meta', itemId))
  }
}

export function getCurrentAuthOwnerTag(): string {
  return getAuthOwnerId()
}

interface PendingMarkTimeEntry {
  kind: 'live' | 'retry'
  params: MarkTimeParams
  generation: number
  ownerTag: string
  revision: number
  writeId?: string
  updatedAt: number
  resolvers: Array<{ resolve: () => void; reject: (err: unknown) => void }>
}

interface ActiveMarkTimeOp {
  generation: number
  ownerTag: string
  targetKey: string
  kind: 'live' | 'retry'
  params: MarkTimeParams
  revision: number
  writeId?: string
  controller: AbortController | null
  abortedByScopeCancel: boolean
  cancelSignalPromise: Promise<void>
  triggerCancelSignal: () => void
  settleWaiters: () => void
}

interface SuspendedMarkTimeScope {
  id: number
  generation: number
  ownerTag: string
  scope: { itemId: number; season?: number; video?: number }
}

const pendingMarkTime = new Map<string, PendingMarkTimeEntry>()
const deferredMarkTime = new Map<string, PendingMarkTimeEntry>()
const activeMarkTimeOps = new Set<ActiveMarkTimeOp>()
const activeScopeSuspensions = new Map<number, SuspendedMarkTimeScope>()
let activeMarkTimeDrainGeneration: number | null = null
let markTimeRevisionCounter = 0
let markTimeWriteSeq = 0
let scopeSuspensionSeq = 0
let flushPendingInFlight: { generation: number; promise: Promise<void> } | null = null

function allocateMarkTimeRevision(): number {
  const persistedMax = getMaxDurablePendingRevision()
  markTimeRevisionCounter = Math.max(markTimeRevisionCounter, persistedMax) + 1
  return markTimeRevisionCounter
}

function createMarkTimeWriteId(revision: number): string {
  markTimeWriteSeq += 1
  return `mt_${Date.now().toString(36)}_${revision}_${markTimeWriteSeq}_${Math.random().toString(36).slice(2, 7)}`
}

function markTimeQueueKey(
  generation: number,
  ownerTag: string,
  params: { id: number; video?: number; season?: number }
): string {
  return `${generation}:${ownerTag}:${playbackProgressKey(params.id, params.video, params.season)}`
}

function markTimeMatchesScope(
  params: { id: number; season?: number; video?: number },
  scope: { itemId: number; season?: number; video?: number }
): boolean {
  if (params.id !== scope.itemId) return false
  if (scope.season !== undefined && params.season !== scope.season) return false
  if (scope.video !== undefined) {
    const paramVideo = params.video ?? 1
    if (paramVideo !== scope.video) return false
  }
  return true
}

function isTargetSuspended(
  generation: number,
  params: { id: number; season?: number; video?: number }
): boolean {
  for (const suspended of activeScopeSuspensions.values()) {
    if (suspended.generation === generation && markTimeMatchesScope(params, suspended.scope)) {
      return true
    }
  }
  return false
}

function abortActiveMarkTimeOp(op: ActiveMarkTimeOp): void {
  op.abortedByScopeCancel = true
  activeMarkTimeOps.delete(op)
  try { op.controller?.abort() } catch { /* ignore */ }
  op.triggerCancelSignal()
  op.settleWaiters()
}

function abortActiveAndQueuedForScope(
  scope: { itemId: number; season?: number; video?: number },
  generation?: number
): void {
  for (const op of Array.from(activeMarkTimeOps)) {
    if (generation !== undefined && op.generation !== generation) continue
    if (!markTimeMatchesScope(op.params, scope)) continue
    abortActiveMarkTimeOp(op)
  }
  for (const [key, entry] of Array.from(pendingMarkTime.entries())) {
    if (generation !== undefined && entry.generation !== generation) continue
    if (!markTimeMatchesScope(entry.params, scope)) continue
    pendingMarkTime.delete(key)
    for (const waiter of entry.resolvers) {
      waiter.resolve()
    }
  }
  for (const [key, entry] of Array.from(deferredMarkTime.entries())) {
    if (generation !== undefined && entry.generation !== generation) continue
    if (!markTimeMatchesScope(entry.params, scope)) continue
    deferredMarkTime.delete(key)
    for (const waiter of entry.resolvers) {
      waiter.resolve()
    }
  }
}

function enqueueMarkTimeIntoMap(
  targetMap: Map<string, PendingMarkTimeEntry>,
  key: string,
  incoming: PendingMarkTimeEntry
): void {
  const existing = targetMap.get(key)
  if (!existing) {
    targetMap.set(key, incoming)
    return
  }
  if (incoming.kind === 'live' && existing.kind === 'retry') {
    for (const waiter of existing.resolvers) waiter.resolve()
    targetMap.set(key, incoming)
    return
  }
  if (incoming.kind === 'retry' && existing.kind === 'live') {
    for (const waiter of incoming.resolvers) waiter.resolve()
    return
  }
  if (incoming.revision >= existing.revision) {
    existing.params = incoming.params
    existing.revision = incoming.revision
    existing.writeId = incoming.writeId
    existing.updatedAt = incoming.updatedAt
    existing.resolvers.push(...incoming.resolvers)
  } else if (incoming.kind === 'live') {
    existing.resolvers.push(...incoming.resolvers)
  } else {
    for (const waiter of incoming.resolvers) waiter.resolve()
  }
}

function suspendPendingMarkTimeForScope(
  scope: { itemId: number; season?: number; video?: number },
  generation: number,
  ownerTag: string
): number {
  const id = ++scopeSuspensionSeq
  activeScopeSuspensions.set(id, { id, generation, ownerTag, scope })
  abortActiveAndQueuedForScope(scope, generation)
  return id
}

function releaseScopeSuspension(id: number): void {
  activeScopeSuspensions.delete(id)
  const generationsToDrain = new Set<number>()
  const currentGen = getAuthSessionGeneration()
  for (const [key, entry] of Array.from(deferredMarkTime.entries())) {
    if (entry.generation !== currentGen) {
      deferredMarkTime.delete(key)
      for (const waiter of entry.resolvers) waiter.resolve()
      continue
    }
    if (isTargetSuspended(entry.generation, entry.params)) {
      continue
    }
    deferredMarkTime.delete(key)
    enqueueMarkTimeIntoMap(pendingMarkTime, key, entry)
    generationsToDrain.add(entry.generation)
  }
  for (const gen of generationsToDrain) {
    void drainMarkTimeQueue(gen)
  }
}

function commitScopeResetCleanup(
  scope: { itemId: number; season?: number; video?: number },
  generation: number,
  ownerTag: string,
  resetMaxRev: number
): void {
  clearDurablePendingMarkTimeByScope({
    ...scope,
    ...(ownerTag ? { ownerTag } : {}),
    maxRevision: resetMaxRev
  })

  const preserveKeys = new Set<string>()
  if (ownerTag) {
    const durable = getDurablePendingMarkTimes(ownerTag)
    for (const entry of durable) {
      if (entry.revision > resetMaxRev && markTimeMatchesScope(entry, scope)) {
        preserveKeys.add(playbackProgressKey(entry.id, entry.video, entry.season))
      }
    }
  }
  for (const entry of deferredMarkTime.values()) {
    if (
      entry.generation === generation &&
      entry.revision > resetMaxRev &&
      entry.params.time > 0 &&
      markTimeMatchesScope(entry.params, scope)
    ) {
      preserveKeys.add(playbackProgressKey(entry.params.id, entry.params.video, entry.params.season))
    }
  }

  if (typeof clearPlaybackProgressByScope === 'function') {
    clearPlaybackProgressByScope(scope, preserveKeys.size > 0 ? { preserveKeys } : undefined)
  } else if (preserveKeys.size === 0) {
    if (scope.video !== undefined) {
      clearPlaybackProgressForVideo(scope.itemId, scope.video, scope.season)
    } else if (scope.season !== undefined) {
      clearPlaybackProgressForSeason(scope.itemId, scope.season)
    } else {
      clearPlaybackProgressForItem(scope.itemId)
    }
  }
}

export function cancelPendingMarkTimeForTarget(scope: {
  itemId: number
  season?: number
  video?: number
}): void {
  const ownerTag = getCurrentAuthOwnerTag()
  clearDurablePendingMarkTimeByScope({
    ...scope,
    ...(ownerTag ? { ownerTag } : {})
  })
  abortActiveAndQueuedForScope(scope)
}

/**
 * Invalidate pending and in-flight markTime operations on logout/account switch.
 * Resolves both queued and active in-flight subscribers immediately and releases
 * the queue processor so a subsequent account's markTime starts without blocking.
 */
export function cancelPendingMarkTime(): void {
  bumpAuthSessionGeneration()
  lastKnownDeviceInfo = null
  activeMarkTimeDrainGeneration = null
  flushPendingInFlight = null
  activeScopeSuspensions.clear()
  clearAllDurablePendingMarkTimes()
  for (const op of Array.from(activeMarkTimeOps)) {
    abortActiveMarkTimeOp(op)
  }
  for (const entry of pendingMarkTime.values()) {
    for (const waiter of entry.resolvers) {
      waiter.resolve()
    }
  }
  pendingMarkTime.clear()
  for (const entry of deferredMarkTime.values()) {
    for (const waiter of entry.resolvers) {
      waiter.resolve()
    }
  }
  deferredMarkTime.clear()
}

export const resetMarkTimeQueue = cancelPendingMarkTime

async function sendMarkTime(
  params: MarkTimeParams,
  generation: number,
  controller: AbortController | null
): Promise<boolean> {
  if (generation !== getAuthSessionGeneration()) return false
  if (controller?.signal.aborted) return false
  const searchParams = new URLSearchParams()
  searchParams.set('id', params.id.toString())
  searchParams.set('time', params.time.toString())
  if (params.video !== undefined) searchParams.set('video', params.video.toString())
  if (params.season !== undefined) searchParams.set('season', params.season.toString())

  const response = await authFetch(
    `/v1/watching/marktime?${searchParams}`,
    {
      ...(controller ? { signal: controller.signal } : {}),
      allowFailoverRetry: false
    },
    20000,
    false,
    generation
  )
  if (generation !== getAuthSessionGeneration() || controller?.signal.aborted) {
    discardResponse(response)
    return false
  }
  await assertMutationResponseOk(response, 'Failed to mark playback time')
  if (generation !== getAuthSessionGeneration() || controller?.signal.aborted) {
    return false
  }
  return true
}

function nextPendingMarkTimeForGeneration(generation: number): [string, PendingMarkTimeEntry] | null {
  for (const pair of pendingMarkTime.entries()) {
    if (pair[1].generation === generation) return pair
  }
  return null
}

function isDurableEntryStillCurrent(entry: {
  params: MarkTimeParams
  generation: number
  ownerTag: string
  revision: number
  writeId?: string
}): boolean {
  if (entry.generation !== getAuthSessionGeneration()) return false
  if (!entry.ownerTag || entry.ownerTag !== getCurrentAuthOwnerTag()) return false
  if (isTargetSuspended(entry.generation, entry.params)) return false
  const current = getDurablePendingMarkTime(entry.params, entry.ownerTag)
  if (!current) return false
  if (current.revision !== entry.revision) return false
  if (entry.writeId !== undefined) {
    return current.writeId === entry.writeId
  }
  return current.writeId === undefined
}

async function drainMarkTimeQueue(drainGeneration: number): Promise<void> {
  if (activeMarkTimeDrainGeneration === drainGeneration) return
  if (drainGeneration !== getAuthSessionGeneration()) return
  activeMarkTimeDrainGeneration = drainGeneration
  try {
    while (drainGeneration === getAuthSessionGeneration()) {
      const next = nextPendingMarkTimeForGeneration(drainGeneration)
      if (!next) break
      const [key, entry] = next
      pendingMarkTime.delete(key)

      let settled = false
      const resolveAll = () => {
        if (settled) return
        settled = true
        for (const waiter of entry.resolvers) waiter.resolve()
      }
      const rejectAll = (err: unknown) => {
        if (settled) return
        settled = true
        for (const waiter of entry.resolvers) waiter.reject(err)
      }

      if (entry.generation !== getAuthSessionGeneration()) {
        resolveAll()
        continue
      }

      if (isTargetSuspended(entry.generation, entry.params)) {
        if (entry.kind === 'live') {
          enqueueMarkTimeIntoMap(deferredMarkTime, key, entry)
        } else {
          resolveAll()
        }
        continue
      }

      if (entry.kind === 'retry' && !isDurableEntryStillCurrent(entry)) {
        resolveAll()
        continue
      }

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      let triggerCancelSignal!: () => void
      const cancelSignalPromise = new Promise<void>(resolve => {
        triggerCancelSignal = resolve
      })
      const targetKey = playbackProgressKey(entry.params.id, entry.params.video, entry.params.season)
      const op: ActiveMarkTimeOp = {
        generation: drainGeneration,
        ownerTag: entry.ownerTag,
        targetKey,
        kind: entry.kind,
        params: entry.params,
        revision: entry.revision,
        writeId: entry.writeId,
        controller,
        abortedByScopeCancel: false,
        cancelSignalPromise,
        triggerCancelSignal,
        settleWaiters: resolveAll
      }
      activeMarkTimeOps.add(op)

      const isOpCancelled = () => (
        op.abortedByScopeCancel ||
        Boolean(controller?.signal.aborted) ||
        entry.generation !== getAuthSessionGeneration() ||
        isTargetSuspended(entry.generation, entry.params)
      )

      try {
        if (entry.kind === 'retry') {
          if (isOpCancelled() || !isDurableEntryStillCurrent(entry)) {
            resolveAll()
            continue
          }

          const checkPromise = getWatchingProgress(
            entry.params.id,
            entry.params.video,
            entry.params.season,
            { timeoutMs: 4000, signal: controller?.signal }
          ).catch(() => null)

          const serverProgress = await Promise.race([
            checkPromise,
            cancelSignalPromise.then(() => null)
          ])

          // Re-verify AFTER awaiting GET watching: a reset, clear, newer write, or logout
          // during the server check MUST stop this retry immediately.
          if (isOpCancelled() || !isDurableEntryStillCurrent(entry)) {
            resolveAll()
            continue
          }

          if (shouldPreferServerProgress(serverProgress, entry.params.time, {
            localUpdatedAt: entry.updatedAt,
            hasPendingSync: true
          })) {
            clearDurablePendingMarkTime(entry.params, {
              ownerTag: entry.ownerTag,
              revision: entry.revision,
              writeId: entry.writeId
            })
            if (serverProgress?.status === WatchingStatus.Watched || (typeof serverProgress?.time === 'number' && serverProgress.time <= 0)) {
              clearPlaybackProgressForVideo(entry.params.id, entry.params.video, entry.params.season)
            } else if (typeof serverProgress?.time === 'number' && serverProgress.time > 0) {
              saveLocalPlaybackProgress(entry.params.id, serverProgress.time, entry.params.video, entry.params.season)
            }
            resolveAll()
            continue
          }

          // Final guard immediately before sending the HTTP marktime request.
          if (isOpCancelled() || !isDurableEntryStillCurrent(entry)) {
            resolveAll()
            continue
          }

          const confirmed = await Promise.race([
            sendMarkTime(entry.params, entry.generation, controller),
            cancelSignalPromise.then(() => false)
          ])
          if (confirmed && !isOpCancelled() && isDurableEntryStillCurrent(entry)) {
            clearDurablePendingMarkTime(entry.params, {
              ownerTag: entry.ownerTag,
              revision: entry.revision,
              writeId: entry.writeId
            })
            invalidatePlaybackLists(entry.params.id)
          }
          resolveAll()
          continue
        }

        // Regular live markTime delivery.
        if (isOpCancelled()) {
          resolveAll()
          continue
        }
        const confirmed = await Promise.race([
          sendMarkTime(entry.params, entry.generation, controller),
          cancelSignalPromise.then(() => false)
        ])
        if (confirmed && !isOpCancelled()) {
          clearDurablePendingMarkTime(entry.params, {
            ownerTag: entry.ownerTag,
            revision: entry.revision,
            writeId: entry.writeId
          })
        }
        resolveAll()
      } catch (err) {
        if (entry.kind === 'retry' || op.abortedByScopeCancel || entry.generation !== getAuthSessionGeneration()) {
          // Retry errors leave the durable record on disk without throwing unhandled errors to callers.
          resolveAll()
        } else {
          // Leave durable pending record in storage for retry on resume/next boot.
          rejectAll(err)
        }
      } finally {
        activeMarkTimeOps.delete(op)
      }
    }
  } finally {
    // Never let a superseded generation's late completion clear the new session's drain flag.
    if (activeMarkTimeDrainGeneration === drainGeneration) {
      activeMarkTimeDrainGeneration = null
    }
  }
}

export function markTime(params: MarkTimeParams): Promise<void> {
  const generation = params.authGeneration ?? getAuthSessionGeneration()
  if (generation !== getAuthSessionGeneration()) {
    return Promise.resolve()
  }
  // Keep the detail card warm for Back while updating its resume position.
  patchCachedPlaybackProgress(params)
  // Survive a TV power-off: localStorage is sync, the API call may never finish.
  saveLocalPlaybackProgress(params.id, params.time, params.video, params.season)

  const revision = allocateMarkTimeRevision()
  const writeId = createMarkTimeWriteId(revision)
  const updatedAt = Date.now()
  const ownerTag = getCurrentAuthOwnerTag()
  if (ownerTag) {
    saveDurablePendingMarkTime({
      id: params.id,
      time: params.time,
      video: params.video,
      season: params.season,
      revision,
      writeId,
      updatedAt,
      ownerTag
    })
  }

  // Abort any in-flight retry for the same (generation, target) so an older retry
  // can never finish and send a stale position after this newer write.
  const targetKey = playbackProgressKey(params.id, params.video, params.season)
  for (const op of Array.from(activeMarkTimeOps)) {
    if (op.generation === generation && op.targetKey === targetKey && op.kind === 'retry') {
      abortActiveMarkTimeOp(op)
    }
  }

  // Serialize and coalesce per (generation, ownerTag, target) so rapid seeks
  // dispatch only the latest timestamp and sessions never cross-contaminate.
  // If this target is currently suspended by an in-flight reset/clear, defer it
  // instead of dropping it so it dispatches right after the clear confirms (#30/#31).
  const key = markTimeQueueKey(generation, ownerTag, params)
  return new Promise<void>((resolve, reject) => {
    const incoming: PendingMarkTimeEntry = {
      kind: 'live',
      params,
      generation,
      ownerTag,
      revision,
      writeId,
      updatedAt,
      resolvers: [{ resolve, reject }]
    }
    if (isTargetSuspended(generation, params)) {
      enqueueMarkTimeIntoMap(deferredMarkTime, key, incoming)
      return
    }
    enqueueMarkTimeIntoMap(pendingMarkTime, key, incoming)
    void drainMarkTimeQueue(generation)
  })
}

/**
 * Retry any unconfirmed durable markTime records from a previous interrupted flush
 * or app hide/close, routed through the SAME cancellable queue per (owner, target).
 */
export async function flushPendingMarkTime(): Promise<void> {
  const generation = getAuthSessionGeneration()
  const ownerTag = getCurrentAuthOwnerTag()
  if (!ownerTag) return

  if (flushPendingInFlight && flushPendingInFlight.generation === generation) {
    return flushPendingInFlight.promise
  }

  const run = (async () => {
    const pendingList = getDurablePendingMarkTimes(ownerTag)
    if (pendingList.length === 0) return

    const waits: Promise<void>[] = []
    for (const entry of pendingList) {
      if (generation !== getAuthSessionGeneration()) return
      if (ownerTag !== getCurrentAuthOwnerTag()) return
      if (isTargetSuspended(generation, entry)) continue

      const params: MarkTimeParams = {
        id: entry.id,
        time: entry.time,
        video: entry.video,
        season: entry.season,
        authGeneration: generation
      }
      const targetKey = playbackProgressKey(entry.id, entry.video, entry.season)
      const queueKey = markTimeQueueKey(generation, ownerTag, params)
      if (pendingMarkTime.has(queueKey)) continue
      const isActive = Array.from(activeMarkTimeOps).some(op =>
        op.generation === generation && op.targetKey === targetKey
      )
      if (isActive) continue

      const wait = new Promise<void>((resolve, reject) => {
        pendingMarkTime.set(queueKey, {
          kind: 'retry',
          params,
          generation,
          ownerTag,
          revision: entry.revision,
          writeId: entry.writeId,
          updatedAt: entry.updatedAt,
          resolvers: [{ resolve, reject }]
        })
        void drainMarkTimeQueue(generation)
      }).catch(() => {})
      waits.push(wait)
    }

    if (waits.length > 0) {
      await Promise.all(waits)
    }
  })()

  const tracked = { generation, promise: run }
  flushPendingInFlight = tracked
  try {
    await run
  } finally {
    if (flushPendingInFlight === tracked) {
      flushPendingInFlight = null
    }
  }
}

function hasNumericMatch(raw: unknown, expected: number): boolean {
  if (raw === undefined || raw === null || raw === '') return false
  const num = Number(raw)
  return Number.isFinite(num) && num === expected
}

function matchesExplicitFlatTarget(
  record: Record<string, unknown>,
  video?: number,
  season?: number
): boolean {
  const rawSeason = record.season ?? record.season_number
  if (season !== undefined && rawSeason !== undefined && rawSeason !== null && rawSeason !== '') {
    if (!hasNumericMatch(rawSeason, season)) return false
  }
  const rawVideo = record.video ?? record.episode ?? record.number
  if (video !== undefined && rawVideo !== undefined && rawVideo !== null && rawVideo !== '') {
    if (!hasNumericMatch(rawVideo, video)) return false
  }
  return true
}

export async function getWatchingProgress(
  id: number,
  video?: number,
  season?: number,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<WatchingProgress | null> {
  const searchParams = new URLSearchParams()
  searchParams.set('id', id.toString())
  if (video !== undefined) searchParams.set('video', video.toString())
  if (season !== undefined) searchParams.set('season', season.toString())

  const { response, data } = await authFetchJson<Record<string, unknown>>(
    `/v1/watching?${searchParams}`,
    { ...(options?.signal ? { signal: options.signal } : {}) },
    options?.timeoutMs ?? 20000
  )
  if (!response.ok || !data) return null

  const item = (data.item ?? data) as Record<string, unknown> | null | undefined
  if (!item || typeof item !== 'object') return null
  const record = item

  if (Array.isArray(record.seasons)) {
    if (season === undefined) {
      return normalizeWatchingProgress(record) || null
    }
    const seasons = record.seasons as Record<string, unknown>[]
    const matchedSeason = seasons.find(s => hasNumericMatch(s.number, season))
    if (!matchedSeason || !Array.isArray(matchedSeason.episodes)) {
      return null
    }
    const episodes = matchedSeason.episodes as Record<string, unknown>[]
    const matchedEpisode = video !== undefined
      ? episodes.find(e => hasNumericMatch(e.number, video))
      : episodes[0]
    if (!matchedEpisode) return null
    return normalizeWatchingProgress(matchedEpisode) || null
  }

  if (season !== undefined) {
    if (Array.isArray(record.videos)) {
      return null
    }
    if (!matchesExplicitFlatTarget(record, video, season)) {
      return null
    }
    const topLevel = normalizeWatchingProgress(record)
    return topLevel || null
  }

  if (Array.isArray(record.videos)) {
    const videos = record.videos as Record<string, unknown>[]
    if (video !== undefined) {
      const matchedVideo = videos.find(v => hasNumericMatch(v.number, video))
      if (!matchedVideo) return null
      return normalizeWatchingProgress(matchedVideo) || null
    }
    const firstVideo = videos[0]
    return (firstVideo ? normalizeWatchingProgress(firstVideo) : undefined) || null
  }

  if (!matchesExplicitFlatTarget(record, video, season)) {
    return null
  }
  const topLevel = normalizeWatchingProgress(record)
  return topLevel || null
}

export interface ToggleWatchedParams {
  id: number
  video?: number
  season?: number
  status?: number
}

export async function toggleWatched(params: ToggleWatchedParams): Promise<void> {
  const generation = getAuthSessionGeneration()
  const ownerTag = getCurrentAuthOwnerTag()
  const scope = {
    itemId: params.id,
    season: params.season,
    video: params.video
  }
  const resetMaxRev = Math.max(markTimeRevisionCounter, getMaxDurablePendingRevision())

  const searchParams = new URLSearchParams()
  searchParams.set('id', params.id.toString())
  if (params.video !== undefined) searchParams.set('video', params.video.toString())
  if (params.season !== undefined) searchParams.set('season', params.season.toString())
  if (params.status !== undefined) searchParams.set('status', params.status.toString())

  // Pause active/queued markTime sends while preserving the durable record until server confirms (#30/#31).
  const suspensionId = suspendPendingMarkTimeForScope(scope, generation, ownerTag)
  try {
    const response = await authFetch(
      `/v1/watching/toggle?${searchParams}`,
      { allowFailoverRetry: false },
      20000,
      false,
      generation
    )
    await assertMutationResponseOk(response, 'Failed to toggle watched status')

    if (generation !== getAuthSessionGeneration()) {
      return
    }

    commitScopeResetCleanup(scope, generation, ownerTag, resetMaxRev)

    invalidateCache('watching'); invalidateCache('watching_v2')
    invalidateCache('watching_serials')
    invalidateCache('history')
    invalidateCache(createCacheKey('item', 'nolinks', params.id))
    invalidateCache(createCacheKey('item-meta', params.id))
    invalidateCache(createCacheKey('item', params.id))
  } finally {
    releaseScopeSuspension(suspensionId)
  }
}

export interface BookmarkFolder {
  id: number
  title: string
  count: number
  created: number
  updated: number
}

export async function getBookmarkFolders(): Promise<BookmarkFolder[]> {
  const cacheKey = 'bookmarks'
  const cached = getCached<BookmarkFolder[]>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/bookmarks`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      if (import.meta.env.DEV) console.error('Bookmarks API error:', response.status)
      throw new ApiError('Failed to fetch bookmarks', response.status)
    }

    if (import.meta.env.DEV) console.log('Bookmarks API response:', data)

    const items = data.items || []
    if (!Array.isArray(items)) {
      if (import.meta.env.DEV) console.error('Bookmark items not an array:', items)
      return []
    }

    const result: BookmarkFolder[] = items.map(mapToBookmarkFolder)

    if (isCurrent()) {
      setCache(cacheKey, result)
    }
    return result
  })
}

export async function getBookmarkItems(
  folderId: number,
  page = 1,
  perpage = 50
): Promise<ItemsResponse> {
  const cacheKey = createCacheKey('bookmark', folderId, page, perpage)
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    searchParams.set('page', page.toString())
    searchParams.set('perpage', perpage.toString())

    const { response, data } = await authFetchJson<{
      items?: Record<string, unknown>[]
      pagination?: { current?: number; total?: number; total_items?: number; perpage?: number }
    }>(`/v1/bookmarks/${folderId}?${searchParams}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch bookmark items', response.status)
    }

    const items: MovieItem[] = (data.items || []).map(mapToMovieItem)
    const parsed: ItemsResponse = {
      items,
      pagination: {
        current: data.pagination?.current ?? page,
        total: data.pagination?.total ?? 1,
        totalItems: data.pagination?.total_items ?? items.length,
        perpage: data.pagination?.perpage ?? perpage
      }
    }

    if (isCurrent()) {
      setCache(cacheKey, parsed)
    }
    return parsed
  })
  return applyHideAnimeToResponse(result)
}

export async function createBookmarkFolder(title: string): Promise<BookmarkFolder> {
  const { response, data } = await authFetchJson<{
    folder?: { id?: number; title?: string }
    id?: number
  }>(`/v1/bookmarks/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
    allowFailoverRetry: false
  })

  if (!response.ok || !data) {
    throw new ApiError('Failed to create bookmark folder', response.status)
  }

  invalidateCache('bookmarks')

  return {
    id: (data.folder?.id ?? data.id) as number,
    title: data.folder?.title ?? title,
    count: 0,
    created: Date.now() / 1000,
    updated: Date.now() / 1000
  }
}

export async function getItemFolders(itemId: number): Promise<BookmarkFolder[]> {
  const { response, data } = await authFetchJson<{ folders?: Record<string, unknown>[] }>(
    `/v1/bookmarks/get-item-folders?item=${itemId}`,
    {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.folders)
    }
  )

  if (!response.ok || !data) {
    throw new ApiError('Failed to fetch item folders', response.status)
  }

  const folders = data.folders || []
  if (!Array.isArray(folders)) {
    return []
  }

  return folders.map(mapToBookmarkFolder)
}

export async function addToBookmark(itemId: number, folderId: number): Promise<void> {
  const response = await authFetch(`/v1/bookmarks/add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item: itemId, folder: folderId }),
    allowFailoverRetry: false
  })

  if (!response.ok) {
    discardResponse(response)
    throw new ApiError('Failed to add to bookmark', response.status)
  }
  discardResponse(response)

  invalidateCache('bookmarks')
  invalidateCache(createCacheKey('bookmark', folderId))
}

export async function removeFromBookmark(itemId: number, folderId: number): Promise<void> {
  const response = await authFetch(`/v1/bookmarks/remove-item`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item: itemId, folder: folderId }),
    allowFailoverRetry: false
  })

  if (!response.ok) {
    discardResponse(response)
    throw new ApiError('Failed to remove from bookmark', response.status)
  }
  discardResponse(response)

  invalidateCache('bookmarks')
  invalidateCache(createCacheKey('bookmark', folderId))
}

export async function deleteBookmarkFolder(folderId: number): Promise<void> {
  const response = await authFetch(`/v1/bookmarks/remove-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: folderId }),
    allowFailoverRetry: false
  })

  if (!response.ok) {
    discardResponse(response)
    throw new ApiError('Failed to delete bookmark folder', response.status)
  }
  discardResponse(response)

  invalidateCache('bookmarks')
  invalidateCache(createCacheKey('bookmark', folderId))
}

export async function getSimilarItems(id: number): Promise<MovieItem[]> {
  const cacheKey = createCacheKey('similar', id)
  const cached = getCached<MovieItem[]>(cacheKey)
  if (cached) return filterHiddenAnime(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/items/similar?id=${id}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch similar items', response.status)
    }

    const parsed: MovieItem[] = (data.items || []).map(mapToMovieItem)

    if (isCurrent()) {
      setCache(cacheKey, parsed)
    }
    return parsed
  })
  return filterHiddenAnime(result)
}

export interface Collection {
  id: number
  title: string
  count: number
  posters: Poster
}

export interface CollectionsResponse {
  items: Collection[]
  pagination: Pagination
}

/** Kinopub collections list — website uses ~40 per page across many pages. */
export async function getCollections(page = 1, perpage = 40): Promise<CollectionsResponse> {
  const cacheKey = createCacheKey('collections', page, perpage)
  const cached = getCached<CollectionsResponse>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    searchParams.set('page', page.toString())
    searchParams.set('perpage', perpage.toString())

    const { response, data } = await authFetchJson<{
      items?: Record<string, unknown>[]
      pagination?: { current?: number; total?: number; total_items?: number; perpage?: number }
    }>(`/v1/collections?${searchParams}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch collections', response.status)
    }

    const result: CollectionsResponse = {
      items: (data.items || []).map((item: Record<string, unknown>) => ({
        id: item.id as number,
        title: item.title as string,
        count: (item.count || item.total || item.items_count || 0) as number,
        posters: item.posters as Poster
      })),
      pagination: {
        current: data.pagination?.current ?? page,
        total: data.pagination?.total ?? 0,
        totalItems: data.pagination?.total_items ?? 0,
        perpage: data.pagination?.perpage ?? perpage
      }
    }

    if (isCurrent()) {
      setCache(cacheKey, result)
    }
    return result
  })
}

export async function getCollectionItems(id: number): Promise<MovieItem[]> {
  const cacheKey = createCacheKey('collection', id)
  const cached = getCached<MovieItem[]>(cacheKey)
  if (cached) return filterHiddenAnime(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/collections/view?id=${id}`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch collection items', response.status)
    }

    const parsed: MovieItem[] = (data.items || []).map(mapToMovieItem)

    if (isCurrent()) {
      setCache(cacheKey, parsed)
    }
    return parsed
  })

  return filterHiddenAnime(result)
}

export interface HistoryItem extends MovieItem {
  watchedAt: number
  mediaId?: number
  episodeInfo?: {
    season: number
    episode: number
    title: string
    thumbnail?: string
  }
}

export interface HistoryResponse {
  items: HistoryItem[]
  pagination: Pagination
}

/** Kinopub history page — default 20, max 50 per docs. */
export async function getHistory(page = 1, perpage = 50): Promise<HistoryResponse> {
  const cacheKey = createCacheKey('history', page, perpage)
  const cached = getCached<HistoryResponse>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    searchParams.set('page', page.toString())
    searchParams.set('perpage', Math.min(50, Math.max(1, perpage)).toString())

    const { response, data } = await authFetchJson<{
      items?: Record<string, unknown>[]
      history?: Record<string, unknown>[]
      pagination?: { current?: number; total?: number; total_items?: number; perpage?: number }
    }>(`/v1/history?${searchParams}`, {
      validateJson: (raw) => isPlainRecord(raw) && (Array.isArray(raw.items) || Array.isArray(raw.history))
    })

    if (!response.ok || !data) {
      if (import.meta.env.DEV) console.error('History API error:', response.status)
      throw new ApiError('Failed to fetch history', response.status)
    }

    if (import.meta.env.DEV) console.log('History API response:', data)

    const items = data.items || data.history || []
    if (!Array.isArray(items)) {
      if (import.meta.env.DEV) console.error('History items not an array:', items)
      return {
        items: [],
        pagination: { current: page, total: 0, totalItems: 0, perpage }
      }
    }

    const mapped: HistoryItem[] = items.map((entry: Record<string, unknown>) => {
      const item = (entry.item || entry) as Record<string, unknown>
      const media = entry.media as Record<string, unknown> | undefined

      const historyItem: HistoryItem = {
        ...mapToMovieItem(item),
        watchedAt: (entry.last_seen || entry.time || entry.watched_at || item.watched_at || 0) as number
      }

      const rawMediaId = Number(media?.id)
      if (Number.isFinite(rawMediaId) && rawMediaId > 0) {
        historyItem.mediaId = rawMediaId
      }

      if (media && media.snumber !== undefined) {
        historyItem.episodeInfo = {
          season: media.snumber as number,
          episode: media.number as number,
          title: (media.title || '') as string,
          thumbnail: media.thumbnail as string | undefined
        }
      }

      return historyItem
    })

    const result: HistoryResponse = {
      items: mapped,
      pagination: {
        current: data.pagination?.current ?? page,
        total: data.pagination?.total ?? 1,
        totalItems: data.pagination?.total_items ?? mapped.length,
        perpage: data.pagination?.perpage ?? perpage
      }
    }

    if (isCurrent()) {
      setCache(cacheKey, result)
    }
    return result
  })
}

function findCachedSeasonScopeById(seasonId: number): { itemId: number; season: number } | null {
  for (const [, item] of getCachedEntriesByPrefix<ItemDetails>('item:nolinks:')) {
    const matched = item.seasons?.find(s => s.id === seasonId)
    if (matched) return { itemId: item.id, season: matched.number }
  }
  return null
}

function findCachedMediaScopeById(mediaId: number): { itemId: number; video?: number; season?: number } | null {
  for (const [, item] of getCachedEntriesByPrefix<ItemDetails>('item:nolinks:')) {
    if (item.seasons) {
      for (const s of item.seasons) {
        const ep = s.episodes.find(e => e.id === mediaId)
        if (ep) return { itemId: item.id, season: s.number, video: ep.number }
      }
    }
    if (item.videos) {
      const vid = item.videos.find(v => Number(v.id) === mediaId)
      if (vid) return { itemId: item.id, video: vid.number || 1 }
    }
  }
  return null
}

export async function clearHistoryForItem(itemId: number): Promise<void> {
  const generation = getAuthSessionGeneration()
  const ownerTag = getCurrentAuthOwnerTag()
  const scope = { itemId }
  const resetMaxRev = Math.max(markTimeRevisionCounter, getMaxDurablePendingRevision())
  const suspensionId = suspendPendingMarkTimeForScope(scope, generation, ownerTag)
  try {
    const response = await authFetch(
      `/v1/history/clear-for-item`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: itemId }),
        allowFailoverRetry: false
      },
      20000,
      false,
      generation
    )
    await assertMutationResponseOk(response, 'Failed to clear history for item')

    if (generation !== getAuthSessionGeneration()) {
      return
    }

    commitScopeResetCleanup(scope, generation, ownerTag, resetMaxRev)
    invalidateCache('history')
    invalidateCache('watching')
    invalidateCache('watching_v2')
    invalidateCache('watching_serials')
    invalidateCache(createCacheKey('item', 'nolinks', itemId))
    invalidateCache(createCacheKey('item-meta', itemId))
    invalidateCache(createCacheKey('item', itemId))
  } finally {
    releaseScopeSuspension(suspensionId)
  }
}

export async function clearHistoryForSeason(
  seasonId: number,
  target?: { itemId: number; season: number }
): Promise<void> {
  const generation = getAuthSessionGeneration()
  const ownerTag = getCurrentAuthOwnerTag()
  const scope = target ?? findCachedSeasonScopeById(seasonId)
  const resetMaxRev = Math.max(markTimeRevisionCounter, getMaxDurablePendingRevision())
  const suspensionId = scope
    ? suspendPendingMarkTimeForScope({ itemId: scope.itemId, season: scope.season }, generation, ownerTag)
    : null

  try {
    const response = await authFetch(
      `/v1/history/clear-for-season?id=${encodeURIComponent(String(seasonId))}`,
      {
        method: 'POST',
        allowFailoverRetry: false
      },
      20000,
      false,
      generation
    )
    await assertMutationResponseOk(response, 'Failed to clear history for season')

    if (generation !== getAuthSessionGeneration()) {
      return
    }

    if (scope) {
      commitScopeResetCleanup(
        { itemId: scope.itemId, season: scope.season },
        generation,
        ownerTag,
        resetMaxRev
      )
    }
    invalidateCache('history')
    invalidateCache('watching')
    invalidateCache('watching_v2')
    invalidateCache('watching_serials')
    invalidateCache('item:')
    invalidateCache('item-meta:')
  } finally {
    if (suspensionId !== null) releaseScopeSuspension(suspensionId)
  }
}

export async function clearHistoryForMedia(
  mediaId: number,
  target?: { itemId: number; video?: number; season?: number }
): Promise<void> {
  const generation = getAuthSessionGeneration()
  const ownerTag = getCurrentAuthOwnerTag()
  const scope = target ?? findCachedMediaScopeById(mediaId)
  const resetMaxRev = Math.max(markTimeRevisionCounter, getMaxDurablePendingRevision())
  const suspensionId = scope
    ? suspendPendingMarkTimeForScope({ itemId: scope.itemId, season: scope.season, video: scope.video }, generation, ownerTag)
    : null

  try {
    const response = await authFetch(
      `/v1/history/clear-for-media?id=${encodeURIComponent(String(mediaId))}`,
      {
        method: 'POST',
        allowFailoverRetry: false
      },
      20000,
      false,
      generation
    )
    await assertMutationResponseOk(response, 'Failed to clear history for media')

    if (generation !== getAuthSessionGeneration()) {
      return
    }

    if (scope) {
      commitScopeResetCleanup(
        { itemId: scope.itemId, season: scope.season, video: scope.video },
        generation,
        ownerTag,
        resetMaxRev
      )
    }
    invalidateCache('history')
    invalidateCache('watching')
    invalidateCache('watching_v2')
    invalidateCache('watching_serials')
    invalidateCache('item:')
    invalidateCache('item-meta:')
  } finally {
    if (suspensionId !== null) releaseScopeSuspension(suspensionId)
  }
}

export async function toggleWatchlist(itemId: number): Promise<void> {
  const response = await authFetch(`/v1/watching/togglewatchlist?id=${itemId}`, {
    method: 'POST',
    allowFailoverRetry: false
  })

  if (!response.ok) {
    discardResponse(response)
    throw new ApiError('Failed to toggle watchlist', response.status)
  }
  discardResponse(response)

  invalidateCache('watching'); invalidateCache('watching_v2')
  invalidateCache('watching_serials')
}

export async function isItemInWatchlist(itemId: number): Promise<boolean> {
  try {
    // ItemScreen calls this only for series, so one cached serials request is enough.
    const serials = await getWatchingSerials()
    return serials.some(item => item.id === itemId)
  } catch (err) {
    if (import.meta.env.DEV) console.error('isItemInWatchlist failed:', err)
    return false
  }
}

export async function getGenres(): Promise<Genre[]> {
  return cachedFetch('genres', async () => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/genres`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch genres', response.status)
    }

    return (data.items || []).map((item: Record<string, unknown>) => ({
      id: item.id as number,
      title: (item.title || item.name || '') as string,
      type: (item.type || '') as string
    }))
  })
}

export async function getCountries(): Promise<Country[]> {
  return cachedFetch('countries', async () => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/countries`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch countries', response.status)
    }

    return (data.items || []).map((item: Record<string, unknown>) => ({
      id: item.id as number,
      title: (item.title || item.name || '') as string
    }))
  })
}

export interface ContentType {
  id: string
  title: string
}

export async function getContentTypes(): Promise<ContentType[]> {
  return cachedFetch('types', async () => {
    const { response, data } = await authFetchJson<{ items?: Record<string, unknown>[] }>(`/v1/types`, {
      validateJson: (raw) => isPlainRecord(raw) && Array.isArray(raw.items)
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch content types', response.status)
    }

    return (data.items || []).map((item: Record<string, unknown>) => ({
      id: (item.id || '') as string,
      title: (item.title || item.name || '') as string
    }))
  })
}

export interface TVChannel {
  id: number
  title: string
  name?: string
  currentTitle?: string
  url?: string
  logo?: string
}

function normalizeChannelUrl(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
    return /^https?:\/\//i.test(normalized) ? normalized : undefined
  }
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    return (
      normalizeChannelUrl(record.hls4) ||
      normalizeChannelUrl(record.hls2) ||
      normalizeChannelUrl(record.hls) ||
      normalizeChannelUrl(record.stream) ||
      normalizeChannelUrl(record.url) ||
      normalizeChannelUrl(record.http)
    )
  }
  return undefined
}

function extractCurrentTitle(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed || undefined
  }
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    const value = record.title ?? record.name
    if (typeof value === 'string') {
      const trimmed = value.trim()
      return trimmed || undefined
    }
  }
  return undefined
}

export async function getTVChannels(options?: { refresh?: boolean; signal?: AbortSignal }): Promise<TVChannel[]> {
  const fetchChannels = async (transportSignal?: AbortSignal): Promise<TVChannel[]> => {
    const { response, data } = await authFetchJson<{
      items?: Record<string, unknown>[]
      channels?: Record<string, unknown>[]
    }>(`/v1/tv`, {
      ...(transportSignal ? { signal: transportSignal } : {}),
      validateJson: (raw) => isPlainRecord(raw) && (Array.isArray(raw.items) || Array.isArray(raw.channels))
    })

    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch TV channels', response.status)
    }

    return (data.items || data.channels || []).map((item: Record<string, unknown>) => {
      const logos = item.logos as Record<string, unknown> | undefined
      const rawTitle = typeof item.title === 'string' ? item.title.trim() : ''
      const rawName = typeof item.name === 'string' ? item.name.trim() : ''
      const channel: TVChannel = {
        id: Number(item.id) || 0,
        title: rawTitle || rawName,
        url: normalizeChannelUrl(item.stream) || normalizeChannelUrl(item.url),
        logo: normalizeChannelUrl(logos?.m) || normalizeChannelUrl(logos?.s) || normalizeChannelUrl(item.logo)
      }
      if (rawName) channel.name = rawName
      const currentTitle = extractCurrentTitle(item.current)
      if (currentTitle) channel.currentTitle = currentTitle
      return channel
    })
  }

  return fetchWithRefresh('tv', fetchChannels, {
    refresh: options?.refresh,
    signal: options?.signal
  })
}

export async function refreshTVChannelUrl(channelId: number, signal?: AbortSignal): Promise<string | null> {
  const channels = await getTVChannels({ refresh: true, signal })
  const found = channels.find(channel => channel.id === channelId)
  return found?.url || null
}

/** Return the latest in-memory cached TV channels snapshot (populated by getTVChannels / refreshTVChannelUrl). */
export function getCachedTVChannels(): TVChannel[] | null {
  const cached = getCached<TVChannel[]>('tv')
  return cached ? cached.slice() : null
}

export interface ItemCommentUser {
  id?: number
  name: string
  avatar?: string
}

export interface ItemComment {
  id: number
  message: string
  created: number
  rating?: number
  user: ItemCommentUser
}

function sanitizeCommentText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\r/g, '')
    .trim()
}

export async function getItemComments(itemId: number): Promise<ItemComment[]> {
  const cacheKey = createCacheKey('comments', itemId)
  return cachedFetch(cacheKey, async () => {
    const { response, data } = await authFetchJson<Record<string, unknown> | unknown[]>(
      `/v1/items/comments?id=${itemId}`
    )
    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch comments', response.status)
    }
    const record = !Array.isArray(data) ? data : null
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(record?.comments)
        ? record.comments
        : Array.isArray(record?.items)
          ? record.items
          : []

    return (rawList as Record<string, unknown>[]).reduce<ItemComment[]>((acc, entry, index) => {
      if (!entry || typeof entry !== 'object') return acc
      const message = sanitizeCommentText(entry.message ?? entry.text ?? entry.comment)
      if (!message) return acc
      const rawUser = (entry.user && typeof entry.user === 'object' ? entry.user : {}) as Record<string, unknown>
      const userName = String(rawUser.name || rawUser.username || rawUser.title || '').trim() || 'User'
      const rawUserId = Number(rawUser.id)
      const user: ItemCommentUser = {
        ...(Number.isFinite(rawUserId) && rawUserId > 0 ? { id: rawUserId } : {}),
        name: userName,
        ...(typeof rawUser.avatar === 'string' && rawUser.avatar.trim() ? { avatar: rawUser.avatar.trim() } : {})
      }
      const rawId = Number(entry.id)
      const rawRating = entry.rating !== undefined && entry.rating !== null ? Number(entry.rating) : NaN
      acc.push({
        id: Number.isFinite(rawId) && rawId > 0 ? rawId : index + 1,
        message,
        created: Number(entry.created) || 0,
        ...(Number.isFinite(rawRating) ? { rating: rawRating } : {}),
        user
      })
      return acc
    }, [])
  })
}

export interface VoteResult {
  voted: boolean
  alreadyVoted?: boolean
  likes?: number
  dislikes?: number
}

export async function voteItem(itemId: number, like: boolean): Promise<VoteResult> {
  const response = await authFetch(`/v1/items/vote?id=${itemId}&like=${like ? 1 : 0}`, {
    cache: 'no-store',
    headers: { 'Cache-Control': 'no-store' },
    allowFailoverRetry: false
  })

  if (!response.ok) {
    discardResponse(response)
    throw new ApiError('Failed to vote', response.status)
  }

  let data: Record<string, unknown> = {}
  try {
    data = await readResponseJson<Record<string, unknown>>(response)
  } catch {
    data = {}
  }

  invalidateCache(createCacheKey('item', 'nolinks', itemId))
  invalidateCache(createCacheKey('item-meta', itemId))

  const total = (data.total && typeof data.total === 'object' ? data.total : null) as Record<string, unknown> | null
  const rawVoted = data.voted
  const voted = rawVoted !== undefined ? Boolean(rawVoted) : true
  const alreadyVoted = rawVoted === false || rawVoted === 0
  const likes = typeof data.likes === 'number'
    ? data.likes
    : (typeof total?.positive === 'number' ? total.positive : undefined)
  const dislikes = typeof data.dislikes === 'number'
    ? data.dislikes
    : (typeof total?.negative === 'number' ? total.negative : undefined)

  return {
    voted,
    ...(alreadyVoted ? { alreadyVoted: true } : {}),
    ...(likes !== undefined ? { likes } : {}),
    ...(dislikes !== undefined ? { dislikes } : {})
  }
}

export type TrailerStreamType = 'hls' | 'hls4' | 'hls2' | 'http'

export interface ItemTrailer {
  id?: number
  url: string
  streamType?: TrailerStreamType
  files?: VideoFile[]
}

function pickUrlWithType(urls: VideoFile['url']): { url: string; streamType: TrailerStreamType } | null {
  const hls = normalizeChannelUrl(urls.hls)
  if (hls) return { url: hls, streamType: 'hls' }
  const hls4 = normalizeChannelUrl(urls.hls4)
  if (hls4) return { url: hls4, streamType: 'hls4' }
  const hls2 = normalizeChannelUrl(urls.hls2)
  if (hls2) return { url: hls2, streamType: 'hls2' }
  const http = normalizeChannelUrl(urls.http)
  if (http) return { url: http, streamType: 'http' }
  return null
}

function matchUrlTypeInFiles(url: string, files: VideoFile[]): TrailerStreamType | undefined {
  for (const file of files) {
    if (normalizeChannelUrl(file.url.hls) === url) return 'hls'
    if (normalizeChannelUrl(file.url.hls4) === url) return 'hls4'
    if (normalizeChannelUrl(file.url.hls2) === url) return 'hls2'
    if (normalizeChannelUrl(file.url.http) === url) return 'http'
  }
  return undefined
}

function extractTrailerFromRecord(raw: unknown): ItemTrailer | null {
  if (!raw || typeof raw !== 'object') return null
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const parsed = extractTrailerFromRecord(entry)
      if (parsed) return parsed
    }
    return null
  }
  const record = raw as Record<string, unknown>
  if (Array.isArray(record.trailer)) {
    return extractTrailerFromRecord(record.trailer)
  }
  const nested = record.trailer && typeof record.trailer === 'object'
    ? (record.trailer as Record<string, unknown>)
    : record
  const rawFiles = Array.isArray(nested.files)
    ? (nested.files as Record<string, unknown>[]).map(normalizeVideoFile)
    : []

  let url: string | undefined
  let streamType: TrailerStreamType | undefined
  let files = rawFiles

  if (nested.url && typeof nested.url === 'object' && !Array.isArray(nested.url)) {
    const urlObj = normalizeVideoFile({ quality: 'trailer', url: nested.url })
    const picked = pickUrlWithType(urlObj.url)
    if (picked) {
      url = picked.url
      streamType = picked.streamType
      if (files.length === 0) files = [urlObj]
    }
  } else {
    url = normalizeChannelUrl(nested.url) || normalizeChannelUrl(nested.file)
    if (url) {
      streamType = matchUrlTypeInFiles(url, files)
      if (!streamType && !/\.m3u8(?:\?|$|#)/i.test(url)) {
        streamType = 'http'
      }
    }
  }

  if (!url && files.length > 0) {
    for (const file of files) {
      const picked = pickUrlWithType(file.url)
      if (picked) {
        url = picked.url
        streamType = picked.streamType
        break
      }
    }
  }
  if (!url) return null
  if (files.length === 0 && streamType) {
    files = [{ quality: 'trailer', url: { [streamType]: url } }]
  }
  const rawId = Number(nested.id)
  return {
    ...(Number.isFinite(rawId) && rawId > 0 ? { id: rawId } : {}),
    url,
    ...(streamType ? { streamType } : {}),
    ...(files.length > 0 ? { files } : {})
  }
}

export const TRAILER_NEGATIVE_CACHE_TTL_MS = 60 * 1000

export async function getItemTrailer(itemId: number, sid?: string): Promise<ItemTrailer | null> {
  const cleanSid = typeof sid === 'string' && sid.trim() ? sid.trim() : undefined
  const cacheKey = createCacheKey('trailer', itemId, cleanSid)
  return cachedFetch(cacheKey, async () => {
    const query = cleanSid ? `sid=${encodeURIComponent(cleanSid)}` : `id=${itemId}`
    const { response, data } = await authFetchJson<unknown>(`/v1/items/trailer?${query}`)
    if (response.status === 404) return null
    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch trailer', response.status)
    }
    if (Array.isArray(data)) {
      for (const entry of data) {
        const parsed = extractTrailerFromRecord(entry)
        if (parsed) return parsed
      }
      return null
    }
    return extractTrailerFromRecord(data)
  }, undefined, { negativeTtl: TRAILER_NEGATIVE_CACHE_TTL_MS })
}

export interface SubtitleLanguageOption {
  id: string
  title: string
}

export async function getSubtitleLanguages(): Promise<SubtitleLanguageOption[]> {
  return cachedFetch('subtitles', async () => {
    const { response, data } = await authFetchJson<Record<string, unknown> | unknown[]>('/v1/subtitles')
    if (!response.ok || !data) {
      throw new ApiError('Failed to fetch subtitle languages', response.status)
    }
    const record = !Array.isArray(data) ? data : null
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(record?.items)
        ? record.items
        : Array.isArray(record?.subtitles)
          ? record.subtitles
          : []
    return (rawList as Record<string, unknown>[]).reduce<SubtitleLanguageOption[]>((acc, entry) => {
      if (!entry || typeof entry !== 'object') return acc
      const rawId = entry.id ?? entry.code ?? entry.lang
      const id = rawId !== undefined && rawId !== null ? String(rawId).trim() : ''
      const title = String(entry.title || entry.name || entry.label || id).trim()
      if (id && title) {
        acc.push({ id, title })
      }
      return acc
    }, [])
  })
}
