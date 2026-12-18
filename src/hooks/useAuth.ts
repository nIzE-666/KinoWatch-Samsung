import { useState, useEffect, useCallback, useRef } from 'preact/hooks'
import {
  ApiError,
  requestDeviceCode,
  pollForToken,
  cancelPendingMarkTime,
  type DeviceCodeResponse,
  type PollTokenDirective
} from '../api/kinopub'
import {
  saveTokens,
  clearTokens,
  getAuthSessionGeneration,
  isAuthenticated as checkAuth,
  isTokenStorageFallbackActive,
  readStorage
} from '../storage'
import { getTranslations, isLanguage } from '../i18n/translations'
import { detectSystemLanguage } from '../i18n/systemLanguage'

const MIN_POLL_INTERVAL_MS = 1000
const MAX_POLL_INTERVAL_MS = 30_000
const SLOW_DOWN_STEP_MS = 5000
const MAX_RATE_LIMIT_DELAY_MS = 60_000

function getAuthTranslations() {
  const saved = readStorage('kpuppy_language')
  const lang = isLanguage(saved) ? saved : detectSystemLanguage()
  return getTranslations(lang)
}

function isTransientPollError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true
  if (err.isBlockPage) return true
  if (err.status === 408 || err.status === 429) return true
  if (err.status >= 500 && !/malformed/i.test(err.message)) return true
  return false
}

export interface AuthState {
  isAuthenticated: boolean
  isLoading: boolean
  userCode: string | null
  verificationUri: string | null
  error: string | null
  storageWarning: boolean
}

export interface UseAuthResult extends AuthState {
  startAuth: () => void
  logout: () => void
}

export function useAuth(): UseAuthResult {
  const expiresAt = useRef(0)
  const [state, setState] = useState<AuthState>({
    isAuthenticated: checkAuth(),
    isLoading: false,
    userCode: null,
    verificationUri: null,
    error: null,
    storageWarning: typeof isTokenStorageFallbackActive === 'function' ? isTokenStorageFallbackActive() : false
  })

  const [deviceCode, setDeviceCode] = useState<DeviceCodeResponse | null>(null)
  const [pollInterval, setPollInterval] = useState<number | null>(null)

  const startAuth = useCallback(async () => {
    setState(prev => ({ ...prev, isLoading: true, error: null }))

    try {
      const response = await requestDeviceCode()
      const code = typeof response?.code === 'string' ? response.code.trim() : ''
      const userCode = typeof response?.userCode === 'string' ? response.userCode.trim() : ''
      const verificationUri = typeof response?.verificationUri === 'string' ? response.verificationUri.trim() : ''
      const intervalSec = Number(response?.interval)
      const expiresInSec = Number(response?.expiresIn)
      if (
        !code ||
        !userCode ||
        !verificationUri ||
        !Number.isFinite(intervalSec) ||
        intervalSec < 1 ||
        !Number.isFinite(expiresInSec) ||
        expiresInSec <= 0
      ) {
        throw new ApiError('Malformed device code response', 502)
      }
      expiresAt.current = Date.now() + expiresInSec * 1000
      setDeviceCode({
        code,
        userCode,
        verificationUri,
        interval: intervalSec,
        expiresIn: expiresInSec
      })
      setPollInterval(Math.max(MIN_POLL_INTERVAL_MS, Math.round(intervalSec * 1000)))
      setState(prev => ({
        ...prev,
        isLoading: false,
        userCode,
        verificationUri
      }))
    } catch (err) {
      setDeviceCode(null)
      setPollInterval(null)
      setState(prev => ({
        ...prev,
        isLoading: false,
        error: err instanceof Error ? err.message : getAuthTranslations().authStartFailed
      }))
    }
  }, [])

  const logout = useCallback(() => {
    if (typeof cancelPendingMarkTime === 'function') cancelPendingMarkTime()
    clearTokens()
    setDeviceCode(null)
    setPollInterval(null)
    setState({
      isAuthenticated: false,
      isLoading: false,
      userCode: null,
      verificationUri: null,
      error: null,
      storageWarning: false
    })
  }, [])

  useEffect(() => {
    if (!deviceCode || !pollInterval || state.isAuthenticated) {
      return
    }

    let cancelled = false
    let timerId = 0
    let currentIntervalMs = Math.max(MIN_POLL_INTERVAL_MS, pollInterval)

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return
      const safeDelay = Math.max(MIN_POLL_INTERVAL_MS, Math.round(delayMs))
      timerId = window.setTimeout(() => {
        void runPoll()
      }, safeDelay)
    }

    const expireCode = () => {
      setDeviceCode(null)
      setPollInterval(null)
      setState(prev => ({
        ...prev,
        userCode: null,
        verificationUri: null,
        error: getAuthTranslations().authCodeExpired
      }))
    }

    const runPoll = async () => {
      if (cancelled) return
      if (Date.now() >= expiresAt.current) {
        expireCode()
        return
      }

      const pollGeneration = getAuthSessionGeneration()
      let directive: PollTokenDirective | null = null
      let nextDelayMs = currentIntervalMs

      try {
        const result = await pollForToken(deviceCode.code, (nextDirective) => {
          directive = nextDirective
        })
        if (cancelled || pollGeneration !== getAuthSessionGeneration()) return

        if (result) {
          const accessToken = typeof result.accessToken === 'string' ? result.accessToken.trim() : ''
          const refreshToken = typeof result.refreshToken === 'string' ? result.refreshToken.trim() : ''
          const expiresIn = Number(result.expiresIn)
          if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
            throw new ApiError('Malformed token response', 502)
          }
          const persisted = saveTokens({
            access: accessToken,
            refresh: refreshToken,
            expiresAt: Date.now() + expiresIn * 1000
          }, { newSession: true })
          setDeviceCode(null)
          setPollInterval(null)
          setState(prev => ({
            ...prev,
            isAuthenticated: true,
            userCode: null,
            verificationUri: null,
            storageWarning: persisted === false
          }))
          return
        }

        const receivedDirective = directive as PollTokenDirective | null
        if (receivedDirective?.kind === 'slow_down') {
          currentIntervalMs = Math.min(MAX_POLL_INTERVAL_MS, currentIntervalMs + SLOW_DOWN_STEP_MS)
          nextDelayMs = currentIntervalMs
        } else if (receivedDirective?.kind === 'rate_limited') {
          const requestedDelay = receivedDirective.retryAfterMs ?? Math.min(MAX_POLL_INTERVAL_MS, currentIntervalMs * 2)
          currentIntervalMs = Math.min(
            MAX_POLL_INTERVAL_MS,
            Math.max(currentIntervalMs, Math.min(MAX_POLL_INTERVAL_MS, requestedDelay))
          )
          nextDelayMs = Math.min(MAX_RATE_LIMIT_DELAY_MS, Math.max(currentIntervalMs, requestedDelay))
        } else if (receivedDirective?.kind === 'transient') {
          nextDelayMs = Math.min(MAX_POLL_INTERVAL_MS, currentIntervalMs + SLOW_DOWN_STEP_MS)
        }
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && err.message === 'slow_down') {
          currentIntervalMs = Math.min(MAX_POLL_INTERVAL_MS, currentIntervalMs + SLOW_DOWN_STEP_MS)
          nextDelayMs = currentIntervalMs
        } else if (isTransientPollError(err)) {
          if (Date.now() >= expiresAt.current) {
            expireCode()
            return
          }
          nextDelayMs = Math.min(MAX_POLL_INTERVAL_MS, currentIntervalMs + SLOW_DOWN_STEP_MS)
        } else {
          setState(prev => ({
            ...prev,
            error: err instanceof Error ? err.message : getAuthTranslations().authFailed
          }))
          setDeviceCode(null)
          setPollInterval(null)
          return
        }
      }

      if (Date.now() >= expiresAt.current) {
        expireCode()
        return
      }
      scheduleNext(nextDelayMs)
    }

    scheduleNext(currentIntervalMs)

    return () => {
      cancelled = true
      if (timerId) window.clearTimeout(timerId)
    }
  }, [deviceCode, pollInterval, state.isAuthenticated])

  return {
    ...state,
    startAuth,
    logout
  }
}
