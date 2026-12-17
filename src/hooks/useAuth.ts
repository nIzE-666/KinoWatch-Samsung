import { useState, useEffect, useCallback, useRef } from 'preact/hooks'
import { requestDeviceCode, pollForToken, cancelPendingMarkTime, DeviceCodeResponse } from '../api/kinopub'
import { saveTokens, clearTokens, getAuthSessionGeneration, isAuthenticated as checkAuth, readStorage } from '../storage'
import { getTranslations, isLanguage } from '../i18n/translations'
import { detectSystemLanguage } from '../i18n/systemLanguage'

function getAuthTranslations() {
  const saved = readStorage('kpuppy_language')
  const lang = isLanguage(saved) ? saved : detectSystemLanguage()
  return getTranslations(lang)
}

export interface AuthState {
  isAuthenticated: boolean
  isLoading: boolean
  userCode: string | null
  verificationUri: string | null
  error: string | null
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
    error: null
  })

  const [deviceCode, setDeviceCode] = useState<DeviceCodeResponse | null>(null)
  const [pollInterval, setPollInterval] = useState<number | null>(null)

  const startAuth = useCallback(async () => {
    setState(prev => ({ ...prev, isLoading: true, error: null }))

    try {
      const response = await requestDeviceCode()
      expiresAt.current = Date.now() + response.expiresIn * 1000
      setDeviceCode(response)
      setPollInterval(response.interval * 1000)
      setState(prev => ({
        ...prev,
        isLoading: false,
        userCode: response.userCode,
        verificationUri: response.verificationUri
      }))
    } catch (err) {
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
      error: null
    })
  }, [])

  useEffect(() => {
    if (!deviceCode || !pollInterval || state.isAuthenticated) {
      return
    }

    let cancelled = false
    let busy = false
    const intervalId = setInterval(async () => {
      if (cancelled || busy) return
      if (Date.now() >= expiresAt.current) {
        setDeviceCode(null)
        setPollInterval(null)
        setState(prev => ({ ...prev, userCode: null, verificationUri: null, error: getAuthTranslations().authCodeExpired }))
        return
      }
      busy = true
      const pollGeneration = getAuthSessionGeneration()
      try {
        const result = await pollForToken(deviceCode.code)
        if (cancelled || pollGeneration !== getAuthSessionGeneration()) return
        if (result) {
          saveTokens({
            access: result.accessToken,
            refresh: result.refreshToken,
            expiresAt: Date.now() + result.expiresIn * 1000
          }, { newSession: true })
          setDeviceCode(null)
          setPollInterval(null)
          setState(prev => ({
            ...prev,
            isAuthenticated: true,
            userCode: null,
            verificationUri: null
          }))
        }
      } catch (err) {
        if (cancelled) return
        setState(prev => ({
          ...prev,
          error: err instanceof Error ? err.message : getAuthTranslations().authFailed
        }))
        setDeviceCode(null)
        setPollInterval(null)
      } finally {
        busy = false
      }
    }, pollInterval)

    return () => { cancelled = true; clearInterval(intervalId) }
  }, [deviceCode, pollInterval, state.isAuthenticated])

  return {
    ...state,
    startAuth,
    logout
  }
}
