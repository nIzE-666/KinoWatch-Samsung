import { useState, useEffect, useMemo, useCallback, useRef } from 'preact/hooks'
import { getTVChannels, TVChannel } from '../api/kinopub'
import { useKeyboardNavigation, useScrollToFocused, createGridNavigationHandlers } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import '../styles/livetv.css'

interface LiveTVScreenProps {
  onNavigateToMenu: () => void
  onPlayChannel: (channel: TVChannel, channels: TVChannel[], index: number) => void
  isActive: boolean
  initialFocusIndex?: number
  onFocusChange?: (index: number) => void
}

export function LiveTVScreen({ onNavigateToMenu, onPlayChannel, isActive, initialFocusIndex = 0, onFocusChange }: LiveTVScreenProps) {
  const { t } = useI18n()
  const [channels, setChannels] = useState<TVChannel[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [focusedIndex, setFocusedIndex] = useState(Math.max(0, initialFocusIndex))
  const [failedLogos, setFailedLogos] = useState<Record<number, boolean>>({})
  const [notice, setNotice] = useState<string | null>(null)
  // Pointer hover must not auto-scroll — near the edge it cascades endlessly.
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const containerRef = useRef<HTMLDivElement>(null)
  const requestIdRef = useRef(0)
  const noticeTimerRef = useRef(0)
  const onFocusChangeRef = useRef(onFocusChange)
  onFocusChangeRef.current = onFocusChange

  const loadChannels = useCallback(async (refresh = false) => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setLoadError(false)
    try {
      const data = await getTVChannels(refresh ? { refresh: true } : undefined)
      if (requestIdRef.current !== requestId) return
      setChannels(data)
      setFailedLogos({})
      setFocusedIndex(prev => Math.max(0, Math.min(prev, Math.max(0, data.length - 1))))
    } catch (err) {
      if (requestIdRef.current !== requestId) return
      if (import.meta.env.DEV) console.error('Failed to load TV channels:', err)
      setChannels([])
      setLoadError(true)
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadChannels(false)
    return () => {
      requestIdRef.current += 1
      window.clearTimeout(noticeTimerRef.current)
    }
  }, [loadChannels])

  useEffect(() => {
    onFocusChangeRef.current?.(focusedIndex)
  }, [focusedIndex])

  const showNotice = useCallback((message: string) => {
    window.clearTimeout(noticeTimerRef.current)
    setNotice(message)
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null)
    }, 3500)
  }, [])

  const setFocusedIndexFromKeys = useCallback((index: number) => {
    setScrollWithFocus(true)
    setFocusedIndex(index)
  }, [])

  const handlePlayChannel = useCallback((channel: TVChannel, index: number) => {
    if (!channel.url) {
      showNotice(t.liveChannelUnavailable)
      return
    }
    setScrollWithFocus(false)
    setFocusedIndex(index)
    onPlayChannel(channel, channels, index)
  }, [channels, onPlayChannel, showNotice, t.liveChannelUnavailable])

  const handlers = useMemo(() => ({
    ...createGridNavigationHandlers({
      itemCount: channels.length,
      itemsPerRow: 4,
      focusedIndex,
      setFocusedIndex: setFocusedIndexFromKeys,
      onSelect: (index) => {
        const channel = channels[index]
        if (channel) {
          handlePlayChannel(channel, index)
        }
      },
      onLeftEdge: onNavigateToMenu
    }),
    onBack: onNavigateToMenu
  }), [channels, focusedIndex, onNavigateToMenu, handlePlayChannel, setFocusedIndexFromKeys])

  const loadingHandlers = useMemo(() => ({
    onLeft: onNavigateToMenu,
    onBack: onNavigateToMenu
  }), [onNavigateToMenu])

  useKeyboardNavigation(loading ? loadingHandlers : handlers, isActive && !loadError)

  useScrollToFocused({
    containerRef,
    focusedIndex,
    itemSelector: '[data-channel-index]',
    itemCount: channels.length,
    enabled: isActive && !loading && !loadError && scrollWithFocus
  })

  if (loading) {
    return (
      <div class="livetv-screen">
        <h1 class="livetv-title">{t.menuLiveTV}</h1>
        <LoadingState />
      </div>
    )
  }

  if (loadError) {
    return (
      <div class="livetv-screen">
        <h1 class="livetv-title">{t.menuLiveTV}</h1>
        <ErrorState
          message={t.errorLoading}
          onRetry={() => { void loadChannels(true) }}
          onBack={onNavigateToMenu}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  return (
    <div class="livetv-screen" ref={containerRef}>
      <h1 class="livetv-title">{t.menuLiveTV}</h1>
      <div class="livetv-grid">
        {channels.map((channel, index) => (
          <div
            key={channel.id}
            data-channel-index={index}
            class={`livetv-card ${focusedIndex === index ? 'focused' : ''}`}
            onMouseEnter={() => {
              setScrollWithFocus(false)
              setFocusedIndex(index)
            }}
            onClick={() => handlePlayChannel(channel, index)}
          >
            {channel.logo && !failedLogos[channel.id] ? (
              <img
                src={channel.logo}
                alt={channel.title}
                class="livetv-logo"
                onError={() => setFailedLogos(prev => (prev[channel.id] ? prev : { ...prev, [channel.id]: true }))}
              />
            ) : (
              <div class="livetv-logo-placeholder">
                <span>{(channel.title || '?').charAt(0)}</span>
              </div>
            )}
            <span class="livetv-name">{channel.title}</span>
            {channel.currentTitle && (
              <span class="livetv-current">{channel.currentTitle}</span>
            )}
          </div>
        ))}
      </div>
      {channels.length === 0 && (
        <div class="livetv-empty">{t.errorNoItems}</div>
      )}
      {notice && (
        <div class="livetv-notice" role="status">{notice}</div>
      )}
    </div>
  )
}
