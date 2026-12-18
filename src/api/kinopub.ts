import { isTizen } from '../platform/tizen'
import {
  DEFAULT_API_BASES,
  getApiBaseUrl,
  isTrustedApiBaseUrl,
  isTrustedDefaultApiBase,
  getAuthSessionGeneration,
  bumpAuthSessionGeneration,
  getTokens,
  saveTokens,
  saveLocalPlaybackProgress,
  getLocalSettings,
  normalizeApiBaseUrl,
  readStorage,
  writeStorage,
  removeStorage,
  Tokens
} from '../storage'
import { getTranslations, isLanguage } from '../i18n/translations'
import { detectSystemLanguage } from '../i18n/systemLanguage'
import { getCached, setCache, createCacheKey, invalidateCache, cachedFetch, withInflight } from './cache'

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
    writeStorage(LAST_GOOD_API_BASE_KEY, normalized)
    cachedLastGoodRaw = normalized
    cachedLastGoodVal = normalized
  } else {
    removeStorage(LAST_GOOD_API_BASE_KEY)
    cachedLastGoodRaw = null
    cachedLastGoodVal = null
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
}

/**
 * Kinopub returns progress either as nested `watching: { time, status }`
 * or as flat `time` / `status` on the video/episode (see /v1/watching docs).
 */
export function normalizeWatchingProgress(
  source: Record<string, unknown> | null | undefined
): WatchingProgress | undefined {
  if (!source || typeof source !== 'object') return undefined

  const nested = source.watching
  if (nested && typeof nested === 'object') {
    const watching = nested as Record<string, unknown>
    const time = typeof watching.time === 'number' ? watching.time : undefined
    const status = typeof watching.status === 'number' ? watching.status : undefined
    if (time !== undefined || status !== undefined) return { time, status }
  }

  const time = typeof source.time === 'number' ? source.time : undefined
  const status = typeof source.status === 'number' ? source.status : undefined
  if (time !== undefined || status !== undefined) return { time, status }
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
    public isBlockPage = false
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export function isAuthFailure(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 400 || err.status === 401)
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError')
  }
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(createAbortError())
  }

  let onAbort: (() => void) | null = null
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      promise.catch(() => {})
      reject(createAbortError())
    }
    signal.addEventListener('abort', onAbort)
  })

  const cleanup = () => {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
      onAbort = null
    }
  }

  return Promise.race([promise, abortPromise]).then(
    value => {
      cleanup()
      return value
    },
    err => {
      cleanup()
      throw err
    }
  )
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 15000
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const externalSignal = options.signal
  let onExternalAbort: (() => void) | null = null
  if (controller && externalSignal) {
    if (externalSignal.aborted) {
      controller.abort()
    } else {
      onExternalAbort = () => controller.abort()
      externalSignal.addEventListener('abort', onExternalAbort)
    }
  }

  const cleanupExternalSignal = () => {
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }

  const fetchOptions: RequestInit = controller
    ? { ...options, signal: controller.signal }
    : options

  let timedOut = false
  return new Promise<Response>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      timedOut = true
      controller?.abort()
      cleanupExternalSignal()
      reject(new ApiError('Request timeout', 408))
    }, timeoutMs)

    fetch(url, fetchOptions).then(
      (res) => {
        window.clearTimeout(timer)
        cleanupExternalSignal()
        resolve(res)
      },
      (err) => {
        window.clearTimeout(timer)
        cleanupExternalSignal()
        if (timedOut) {
          reject(new ApiError('Request timeout', 408))
        } else {
          reject(err)
        }
      }
    )
  })
}

function buildApiUrl(base: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalizedPath}`
}

function cancelResponseBody(response: Response): void {
  try {
    if (response.body && typeof response.body.cancel === 'function') {
      void response.body.cancel().catch(() => {})
    }
  } catch { /* ignore */ }
}

export interface ApiFetchOptions extends RequestInit {
  /** Whether a request may failover/retry to a backup API mirror on error/5xx/timeout. */
  allowFailoverRetry?: boolean
  /** Alias for allowFailoverRetry. */
  idempotent?: boolean
  /** Enforce same-origin non-redirecting HTTPS transport for OAuth token exchanges. */
  isOAuth?: boolean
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
      cancelResponseBody(response)
      throw new ApiError('Untrusted OAuth response origin', 502)
    }
  } catch (err) {
    if (err instanceof ApiError) throw err
    cancelResponseBody(response)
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
      response = await fetchWithTimeout(url, fetchOptions, attemptTimeout)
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
      cancelResponseBody(response)
      if (hasAllowedFallbackAfter(i)) {
        continue
      }
      throw new ApiError(getNonJson403Message(), 403, true)
    }

    if (response.status >= 500 && hasAllowedFallbackAfter(i)) {
      cancelResponseBody(response)
      continue
    }

    const activeCandidates = getApiBaseCandidates()
    if (
      activeCandidates.length > 1 &&
      response.ok &&
      isTrustedApiBaseUrl(base) &&
      activeCandidates.includes(base)
    ) {
      setLastGoodApiBase(base)
    }
    return response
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
    throw new ApiError(`Failed to request device code: ${response.status}`, response.status)
  }

  const data = await response.json()
  return {
    code: data.code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in,
    interval: data.interval
  }
}

export async function pollForToken(deviceCode: string): Promise<TokenResponse | null> {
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

  if (response.status >= 500 || response.status === 429) {
    return null
  }

  let data: Record<string, unknown> | null = null
  try {
    data = await response.json()
  } catch {
    if (!response.ok) {
      throw new ApiError(`Failed to get token: ${response.status}`, response.status)
    }
    return null
  }

  if (data?.error === 'authorization_pending' || data?.error === 'slow_down') {
    return null
  }

  if (!response.ok || !data || data.error) {
    throw new ApiError(String(data?.error || 'Failed to get token'), response.status)
  }

  return {
    accessToken: data.access_token as string,
    refreshToken: data.refresh_token as string,
    expiresIn: data.expires_in as number
  }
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
    throw new ApiError('Failed to refresh token', response.status)
  }

  const data = await response.json()
  const accessToken = typeof data?.access_token === 'string' ? data.access_token.trim() : ''
  if (!accessToken) {
    throw new ApiError('Malformed token refresh response', 502)
  }
  const rawExpiresIn = Number(data?.expires_in)
  const expiresIn = Number.isFinite(rawExpiresIn) && rawExpiresIn > 0 ? rawExpiresIn : 3600
  const nextRefreshToken = typeof data?.refresh_token === 'string' && data.refresh_token.trim()
    ? data.refresh_token.trim()
    : refreshToken
  return {
    accessToken,
    refreshToken: nextRefreshToken,
    expiresIn
  }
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
        if (!newTokens?.accessToken) {
          throw new ApiError('Malformed token refresh response', 502)
        }
        const rawExpiresIn = Number(newTokens.expiresIn)
        const expiresIn = Number.isFinite(rawExpiresIn) && rawExpiresIn > 0 ? rawExpiresIn : 3600
        const updatedTokens: Tokens = {
          access: newTokens.accessToken,
          refresh: newTokens.refreshToken || refreshToken,
          expiresAt: Date.now() + expiresIn * 1000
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

  const response = await fetchApiPath(path, { ...options, headers }, timeoutMs)

  if (response.status === 401) {
    cancelResponseBody(response)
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

type ItemCardMeta = Pick<MovieItem, 'imdbRating' | 'kinopoiskRating' | 'ratingPercentage' | 'quality' | 'year'>

function itemDetailsToMeta(item: Pick<MovieItem, 'imdbRating' | 'kinopoiskRating' | 'ratingPercentage' | 'quality' | 'year'>): ItemCardMeta {
  return {
    imdbRating: item.imdbRating,
    kinopoiskRating: item.kinopoiskRating,
    ratingPercentage: item.ratingPercentage,
    quality: item.quality,
    year: item.year
  }
}

export async function fetchItemCardMeta(id: number): Promise<ItemCardMeta | null> {
  const metaKey = createCacheKey('item-meta', id)
  const cachedMeta = getCached<ItemCardMeta>(metaKey)
  if (cachedMeta) return cachedMeta

  const cachedItem = getCached<ItemDetails>(createCacheKey('item', 'nolinks', id))
  if (cachedItem) {
    const meta = itemDetailsToMeta(cachedItem)
    setCache(metaKey, meta)
    return meta
  }

  try {
    const details = await getItem(id)
    const meta = itemDetailsToMeta(details)
    setCache(metaKey, meta)
    return meta
  } catch {
    return null
  }
}

export async function enrichMovieItemsMeta(items: MovieItem[], concurrency = 3): Promise<MovieItem[]> {
  const missing = items.filter(item =>
    item.quality <= 0 || item.year <= 0 || (item.imdbRating <= 0 && item.kinopoiskRating <= 0 && item.ratingPercentage <= 0)
  )
  if (missing.length === 0) return items

  const metas: Array<ItemCardMeta | null> = new Array(missing.length)
  const workerCount = Math.min(missing.length, Math.max(1, Math.floor(concurrency)))
  let nextIndex = 0

  async function worker(): Promise<void> {
    while (nextIndex < missing.length) {
      const index = nextIndex
      nextIndex += 1
      metas[index] = await fetchItemCardMeta(missing[index].id)
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  const byId = new Map<number, ItemCardMeta>()
  missing.forEach((item, index) => {
    const meta = metas[index]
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
}

export async function getWatching(options: GetWatchingOptions = {}): Promise<MovieItem[]> {
  const enrichedKey = 'watching_v2'
  const cachedEnriched = getCached<MovieItem[]>(enrichedKey)
  if (cachedEnriched) return filterHiddenAnime(cachedEnriched)

  const baseKey = 'watching_base_v2'
  let baseItems = getCached<MovieItem[]>(baseKey)
  let baseComplete = baseItems !== null
  if (!baseItems) {
    baseItems = await withInflight(baseKey, async (isCurrent) => {
      const [moviesRes, serialsRes] = await Promise.all([
        authFetch(`/v1/watching/movies?subscribed=1`),
        authFetch(`/v1/watching/serials?subscribed=1`)
      ])

      if (!moviesRes.ok && !serialsRes.ok) {
        throw new ApiError('Failed to fetch watching list', moviesRes.status || serialsRes.status || 500)
      }

      const moviesData = moviesRes.ok ? await moviesRes.json() : { items: [] }
      const serialsData = serialsRes.ok ? await serialsRes.json() : { items: [] }
      const allItems = [...(moviesData.items || []), ...(serialsData.items || [])]
      const result = allItems.map(mapToMovieItem)
      if (moviesRes.ok && serialsRes.ok && isCurrent()) {
        setCache(baseKey, result)
      }
      return result
    })
    baseComplete = getCached<MovieItem[]>(baseKey) !== null
  }

  if (options.enrich === false || baseItems.length === 0) return filterHiddenAnime(baseItems)

  const enriched = await withInflight(enrichedKey, async (isCurrent) => {
    const result = await enrichMovieItemsMeta(baseItems!, options.concurrency)
    if (baseComplete && isCurrent()) {
      setCache(enrichedKey, result)
    }
    return result
  })
  return filterHiddenAnime(enriched)
}

export async function getWatchingSerials(): Promise<WatchingItem[]> {
  const cacheKey = 'watching_serials'
  const cached = getCached<WatchingItem[]>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const response = await authFetch(`/v1/watching/serials?subscribed=1`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch watching serials', response.status)
    }

    const data = await response.json()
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

export async function getItems(params: ItemsParams = {}): Promise<ItemsResponse> {
  const cacheKey = createCacheKey(
    'items',
    params.type,
    params.sort,
    params.page,
    params.perpage,
    params.genre,
    params.country,
    params.year,
    params.quality,
    params.subtitles,
    params.finished,
    ...(params.conditions || [])
  )
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const query = buildItemsQuery(params)
    const response = await authFetch(`/v1/items?${query}`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch items', response.status)
    }

    const data = await response.json()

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
  const cacheKey = createCacheKey('items', path, type, page, perpage)
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    if (type) searchParams.set('type', type)
    searchParams.set('page', page.toString())
    searchParams.set('perpage', perpage.toString())

    const response = await authFetch(`/v1/items/${path}?${searchParams}`)

    if (!response.ok) {
      throw new ApiError(`Failed to fetch ${path} items`, response.status)
    }

    const data = await response.json()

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
  const cacheKey = createCacheKey('search', params.q, params.field, params.type, params.page, params.perpage)
  const cached = getCached<ItemsResponse>(cacheKey)
  if (cached) return applyHideAnimeToResponse(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const searchParams = new URLSearchParams()
    searchParams.set('q', params.q)
    if (params.field) searchParams.set('field', params.field)
    if (params.type) searchParams.set('type', params.type)
    if (params.page) searchParams.set('page', params.page.toString())
    if (params.perpage) searchParams.set('perpage', params.perpage.toString())

    const response = await authFetch(`/v1/items/search?${searchParams}`)

    if (!response.ok) {
      throw new ApiError('Failed to search items', response.status)
    }

    const data = await response.json()

    const parsed: ItemsResponse = {
      items: (data.items || []).map(mapToMovieItem),
      pagination: data.pagination ? {
        current: data.pagination.current,
        total: data.pagination.total,
        totalItems: data.pagination.total_items,
        perpage: data.pagination.perpage
      } : {
        current: 1,
        total: 1,
        totalItems: data.items?.length || 0,
        perpage: 20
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

export async function getDeviceInfo(): Promise<DeviceInfo> {
  const cacheKey = createCacheKey('device', 'info')
  const cached = getCached<DeviceInfo>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const response = await authFetch(`/v1/device/info`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch device info', response.status)
    }

    const data = await response.json()
    const device = data.device

    const result: DeviceInfo = {
      id: device.id,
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
    }
    return result
  })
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

export async function updateDeviceSettings(deviceId: number, settings: UpdateSettingsParams): Promise<void> {
  const response = await authFetch(`/v1/device/${deviceId}/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to update settings', response.status)
  }

  await response.json()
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
  })
}

export async function unlinkDevice(): Promise<void> {
  const response = await authFetch('/v1/device/unlink', {
    method: 'POST',
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to unlink device', response.status)
  }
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

  const response = await authFetch(`/v1/user`)

  if (!response.ok) {
    throw new ApiError('Failed to fetch user', response.status)
  }

  const data = await response.json()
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
  const signal = options?.signal
  if (signal?.aborted) {
    throw createAbortError()
  }
  const cacheKey = createCacheKey('media-links', mediaId)
  const fetchLinks = async (): Promise<MediaLinks> => {
    const response = await authFetch(`/v1/items/media-links?mid=${mediaId}`)
    if (!response.ok) {
      throw new ApiError('Failed to fetch media links', response.status)
    }
    const data = await response.json()
    return {
      files: Array.isArray(data.files) ? data.files.map((f: Record<string, unknown>) => normalizeVideoFile(f)) : [],
      subtitles: normalizeSubtitles(data.subtitles)
    }
  }
  const sharedPromise = options?.refresh
    ? withInflight(`${cacheKey}:refresh`, async (isCurrent) => {
        // Refresh only this video's links after a connection failure. Keep the
        // catalogue and progress caches warm, and share concurrent refreshes.
        const result = await fetchLinks()
        if (isCurrent()) {
          setCache(cacheKey, result)
        }
        return result
      })
    : cachedFetch(cacheKey, fetchLinks)
  return raceWithAbortSignal(sharedPromise, signal)
}

export async function getItem(id: number): Promise<ItemDetails> {
  const cacheKey = createCacheKey('item', 'nolinks', id)
  const cached = getCached<ItemDetails>(cacheKey)
  if (cached) return cached

  return withInflight(cacheKey, async (isCurrent) => {
    const response = await authFetch(`/v1/items/${id}?nolinks=1`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch item', response.status)
    }

    const data = await response.json()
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
      id: item.id,
      ...(typeof item.sid === 'string' && item.sid.trim() ? { sid: item.sid.trim() } : {}),
      ...(item.imdb !== undefined ? { imdb: item.imdb as number | string | null } : {}),
      title: item.title,
      type: item.type,
      ...(typeof item.subtype === 'string' && item.subtype ? { subtype: item.subtype } : {}),
      year: item.year,
      plot: item.plot,
      posters: item.posters,
      rating: item.rating,
      imdbRating: item.imdb_rating,
      kinopoiskRating: item.kinopoisk_rating,
      ratingPercentage: item.rating_percentage || 0,
      quality: Number(item.quality) || 0,
      views: item.views,
      directors,
      actors,
      countries: parseCountries(item.countries),
      genres: parseGenres(item.genres),
      videos: Array.isArray(item.videos)
        ? (item.videos as Record<string, unknown>[]).map(normalizeVideoEntry)
        : item.videos,
      seasons: Array.isArray(item.seasons)
        ? (item.seasons as Record<string, unknown>[]).map(normalizeSeasonEntry)
        : item.seasons,
      duration: item.duration,
      trailer: item.trailer ? (extractTrailerFromRecord({ trailer: item.trailer }) || undefined) : undefined
    }

    if (isCurrent()) {
      setCache(cacheKey, result)
      setCache(createCacheKey('item-meta', id), itemDetailsToMeta(result))
    }
    return result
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
export function invalidatePlaybackLists(): void {
  invalidateCache('watching')
  invalidateCache('history')
}

interface PendingMarkTimeEntry {
  params: MarkTimeParams
  generation: number
  resolvers: Array<{ resolve: () => void; reject: (err: unknown) => void }>
}

interface ActiveMarkTimeOp {
  generation: number
  controller: AbortController | null
  settleWaiters: () => void
}

const pendingMarkTime = new Map<string, PendingMarkTimeEntry>()
const activeMarkTimeOps = new Set<ActiveMarkTimeOp>()
let activeMarkTimeDrainGeneration: number | null = null

/**
 * Invalidate pending and in-flight markTime operations on logout/account switch.
 * Resolves both queued and active in-flight subscribers immediately and releases
 * the queue processor so a subsequent account's markTime starts without blocking.
 */
export function cancelPendingMarkTime(): void {
  bumpAuthSessionGeneration()
  activeMarkTimeDrainGeneration = null
  for (const op of Array.from(activeMarkTimeOps)) {
    activeMarkTimeOps.delete(op)
    try { op.controller?.abort() } catch { /* ignore */ }
    op.settleWaiters()
  }
  for (const entry of pendingMarkTime.values()) {
    for (const waiter of entry.resolvers) {
      waiter.resolve()
    }
  }
  pendingMarkTime.clear()
}

export const resetMarkTimeQueue = cancelPendingMarkTime

async function sendMarkTime(
  params: MarkTimeParams,
  generation: number,
  controller: AbortController | null
): Promise<void> {
  if (generation !== getAuthSessionGeneration()) return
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
  if (generation !== getAuthSessionGeneration()) return
  if (!response.ok) {
    throw new ApiError('Failed to mark playback time', response.status)
  }
}

function nextPendingMarkTimeForGeneration(generation: number): [string, PendingMarkTimeEntry] | null {
  for (const pair of pendingMarkTime.entries()) {
    if (pair[1].generation === generation) return pair
  }
  return null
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

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const op: ActiveMarkTimeOp = {
        generation: drainGeneration,
        controller,
        settleWaiters: resolveAll
      }
      activeMarkTimeOps.add(op)
      try {
        await sendMarkTime(entry.params, entry.generation, controller)
        resolveAll()
      } catch (err) {
        if (entry.generation !== getAuthSessionGeneration()) {
          resolveAll()
        } else {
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

  // Serialize and coalesce per (generation, id, season, video) so rapid seeks
  // dispatch only the latest timestamp and sessions never cross-contaminate.
  const key = `${generation}:${params.id}:${params.season ?? ''}:${params.video ?? ''}`
  return new Promise<void>((resolve, reject) => {
    const existing = pendingMarkTime.get(key)
    if (existing) {
      existing.params = params
      existing.resolvers.push({ resolve, reject })
    } else {
      pendingMarkTime.set(key, { params, generation, resolvers: [{ resolve, reject }] })
    }
    void drainMarkTimeQueue(generation)
  })
}

export async function getWatchingProgress(
  id: number,
  video?: number,
  season?: number
): Promise<WatchingProgress | null> {
  const searchParams = new URLSearchParams()
  searchParams.set('id', id.toString())
  if (video !== undefined) searchParams.set('video', video.toString())
  if (season !== undefined) searchParams.set('season', season.toString())

  const response = await authFetch(`/v1/watching?${searchParams}`)
  if (!response.ok) return null

  const data = await response.json()
  const item = data?.item ?? data
  if (!item || typeof item !== 'object') return null
  const record = item as Record<string, unknown>

  if (season !== undefined && Array.isArray(record.seasons)) {
    const seasons = record.seasons as Record<string, unknown>[]
    const matchedSeason = seasons.find(s => Number(s.number) === season) || seasons[0]
    if (matchedSeason && Array.isArray(matchedSeason.episodes)) {
      const episodes = matchedSeason.episodes as Record<string, unknown>[]
      const matchedEpisode = video !== undefined
        ? episodes.find(e => Number(e.number) === video)
        : episodes[0]
      const fromEpisode = normalizeWatchingProgress(matchedEpisode)
      if (fromEpisode) return fromEpisode
    }
  }

  if (Array.isArray(record.videos)) {
    const videos = record.videos as Record<string, unknown>[]
    const matchedVideo = video !== undefined
      ? videos.find(v => Number(v.number) === video)
      : videos[0]
    const fromVideo = normalizeWatchingProgress(matchedVideo || videos[0])
    if (fromVideo) return fromVideo
  }

  const topLevel = normalizeWatchingProgress(record)
  return topLevel || null
}

export interface ToggleWatchedParams {
  id: number
  video?: number
  season?: number
}

export async function toggleWatched(params: ToggleWatchedParams): Promise<void> {
  const searchParams = new URLSearchParams()
  searchParams.set('id', params.id.toString())
  if (params.video !== undefined) searchParams.set('video', params.video.toString())
  if (params.season !== undefined) searchParams.set('season', params.season.toString())

  const response = await authFetch(`/v1/watching/toggle?${searchParams}`, { allowFailoverRetry: false })
  if (!response.ok) {
    throw new ApiError('Failed to toggle watched status', response.status)
  }
  invalidateCache('watching'); invalidateCache('watching_v2')
  invalidateCache('watching_serials')
  invalidateCache('history')
  invalidateCache(createCacheKey('item', 'nolinks', params.id))
  invalidateCache(createCacheKey('item-meta', params.id))
  invalidateCache(createCacheKey('item', params.id))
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
    const response = await authFetch(`/v1/bookmarks`)

    if (!response.ok) {
      if (import.meta.env.DEV) console.error('Bookmarks API error:', response.status)
      throw new ApiError('Failed to fetch bookmarks', response.status)
    }

    const data = await response.json()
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

    const response = await authFetch(`/v1/bookmarks/${folderId}?${searchParams}`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch bookmark items', response.status)
    }

    const data = await response.json()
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
  const response = await authFetch(`/v1/bookmarks/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to create bookmark folder', response.status)
  }

  const data = await response.json()
  invalidateCache('bookmarks')

  return {
    id: data.folder?.id ?? data.id,
    title: data.folder?.title ?? title,
    count: 0,
    created: Date.now() / 1000,
    updated: Date.now() / 1000
  }
}

export async function getItemFolders(itemId: number): Promise<BookmarkFolder[]> {
  const response = await authFetch(`/v1/bookmarks/get-item-folders?item=${itemId}`)

  if (!response.ok) {
    throw new ApiError('Failed to fetch item folders', response.status)
  }

  const data = await response.json()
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
    throw new ApiError('Failed to add to bookmark', response.status)
  }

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
    throw new ApiError('Failed to remove from bookmark', response.status)
  }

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
    throw new ApiError('Failed to delete bookmark folder', response.status)
  }

  invalidateCache('bookmarks')
  invalidateCache(createCacheKey('bookmark', folderId))
}

export async function getSimilarItems(id: number): Promise<MovieItem[]> {
  const cacheKey = createCacheKey('similar', id)
  const cached = getCached<MovieItem[]>(cacheKey)
  if (cached) return filterHiddenAnime(cached)

  const result = await withInflight(cacheKey, async (isCurrent) => {
    const response = await authFetch(`/v1/items/similar?id=${id}`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch similar items', response.status)
    }

    const data = await response.json()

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

    const response = await authFetch(`/v1/collections?${searchParams}`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch collections', response.status)
    }

    const data = await response.json()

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
    const response = await authFetch(`/v1/collections/view?id=${id}`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch collection items', response.status)
    }

    const data = await response.json()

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

    const response = await authFetch(`/v1/history?${searchParams}`)

    if (!response.ok) {
      if (import.meta.env.DEV) console.error('History API error:', response.status)
      throw new ApiError('Failed to fetch history', response.status)
    }

    const data = await response.json()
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

export async function clearHistoryForItem(itemId: number): Promise<void> {
  const response = await authFetch(`/v1/history/clear-for-item`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: itemId }),
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to clear history for item', response.status)
  }

  invalidateCache('history')
}

export async function clearHistoryForSeason(seasonId: number): Promise<void> {
  const response = await authFetch(`/v1/history/clear-for-season?id=${encodeURIComponent(String(seasonId))}`, {
    method: 'POST',
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to clear history for season', response.status)
  }

  invalidateCache('history')
  invalidateCache('watching')
  invalidateCache('watching_v2')
  invalidateCache('watching_serials')
  invalidateCache('item:')
}

export async function clearHistoryForMedia(mediaId: number): Promise<void> {
  const response = await authFetch(`/v1/history/clear-for-media?id=${encodeURIComponent(String(mediaId))}`, {
    method: 'POST',
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to clear history for media', response.status)
  }

  invalidateCache('history')
  invalidateCache('watching')
  invalidateCache('watching_v2')
  invalidateCache('watching_serials')
  invalidateCache('item:')
}

export async function toggleWatchlist(itemId: number): Promise<void> {
  const response = await authFetch(`/v1/watching/togglewatchlist?id=${itemId}`, {
    method: 'POST',
    allowFailoverRetry: false
  })

  if (!response.ok) {
    throw new ApiError('Failed to toggle watchlist', response.status)
  }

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
    const response = await authFetch(`/v1/genres`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch genres', response.status)
    }

    const data = await response.json()

    return (data.items || []).map((item: Record<string, unknown>) => ({
      id: item.id as number,
      title: (item.title || item.name || '') as string,
      type: (item.type || '') as string
    }))
  })
}

export async function getCountries(): Promise<Country[]> {
  return cachedFetch('countries', async () => {
    const response = await authFetch(`/v1/countries`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch countries', response.status)
    }

    const data = await response.json()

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
    const response = await authFetch(`/v1/types`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch content types', response.status)
    }

    const data = await response.json()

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
  const signal = options?.signal
  if (signal?.aborted) {
    throw createAbortError()
  }

  const fetchChannels = async (): Promise<TVChannel[]> => {
    const response = await authFetch(`/v1/tv`)

    if (!response.ok) {
      throw new ApiError('Failed to fetch TV channels', response.status)
    }

    const data = await response.json()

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

  const sharedPromise = options?.refresh
    ? withInflight('tv:refresh', async (isCurrent) => {
        const result = await fetchChannels()
        if (isCurrent()) {
          setCache('tv', result)
        }
        return result
      })
    : cachedFetch('tv', fetchChannels)

  return raceWithAbortSignal(sharedPromise, signal)
}

export async function refreshTVChannelUrl(channelId: number, signal?: AbortSignal): Promise<string | null> {
  const channels = await getTVChannels({ refresh: true, signal })
  const found = channels.find(channel => channel.id === channelId)
  return found?.url || null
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
    const response = await authFetch(`/v1/items/comments?id=${itemId}`)
    if (!response.ok) {
      throw new ApiError('Failed to fetch comments', response.status)
    }
    const data = await response.json()
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data?.comments)
        ? data.comments
        : Array.isArray(data?.items)
          ? data.items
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
    throw new ApiError('Failed to vote', response.status)
  }

  let data: Record<string, unknown> = {}
  try {
    data = (await response.json()) as Record<string, unknown>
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

export async function getItemTrailer(itemId: number, sid?: string): Promise<ItemTrailer | null> {
  const cleanSid = typeof sid === 'string' && sid.trim() ? sid.trim() : undefined
  const cacheKey = createCacheKey('trailer', itemId, cleanSid)
  return cachedFetch(cacheKey, async () => {
    const query = cleanSid ? `sid=${encodeURIComponent(cleanSid)}` : `id=${itemId}`
    const response = await authFetch(`/v1/items/trailer?${query}`)
    if (response.status === 404) return null
    if (!response.ok) {
      throw new ApiError('Failed to fetch trailer', response.status)
    }
    const data = await response.json()
    if (Array.isArray(data)) {
      for (const entry of data) {
        const parsed = extractTrailerFromRecord(entry)
        if (parsed) return parsed
      }
      return null
    }
    return extractTrailerFromRecord(data)
  })
}

export interface SubtitleLanguageOption {
  id: string
  title: string
}

export async function getSubtitleLanguages(): Promise<SubtitleLanguageOption[]> {
  return cachedFetch('subtitles', async () => {
    const response = await authFetch('/v1/subtitles')
    if (!response.ok) {
      throw new ApiError('Failed to fetch subtitle languages', response.status)
    }
    const data = await response.json()
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.subtitles)
          ? data.subtitles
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
