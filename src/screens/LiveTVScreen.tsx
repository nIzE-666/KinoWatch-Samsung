import { memo } from 'preact/compat'
import { useState, useEffect, useMemo, useCallback, useRef } from 'preact/hooks'
import { getTVChannels, TVChannel } from '../api/kinopub'
import { useKeyboardNavigation, createGridNavigationHandlers } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { PosterImage } from '../components/PosterImage'
import { useI18n } from '../i18n'
import '../styles/livetv.css'

const LIVE_COLUMNS = 4
const DEFAULT_ROW_HEIGHT = 248
const DEFAULT_VIEWPORT_HEIGHT = 960
const BUFFER_ROWS = 2

interface RowBand {
  startRow: number
  endRow: number
  role: 'viewport' | 'focus'
}

function computeRowBands(
  totalRows: number,
  localTop: number,
  viewportHeight: number,
  rowHeight: number,
  focusedRow: number
): RowBand[] {
  if (totalRows <= 0) return []
  const rawStart = Math.floor(localTop / rowHeight) - BUFFER_ROWS
  const rawEnd = Math.ceil((localTop + viewportHeight) / rowHeight) + BUFFER_ROWS
  const visStart = Math.max(0, Math.min(totalRows, rawStart))
  const visEnd = Math.max(visStart, Math.min(totalRows, rawEnd))

  if (focusedRow < 0 || focusedRow >= totalRows) {
    return visEnd > visStart ? [{ startRow: visStart, endRow: visEnd, role: 'viewport' }] : []
  }

  const focusStart = Math.max(0, focusedRow - 1)
  const focusEnd = Math.min(totalRows, focusedRow + 2)

  if (visEnd <= visStart) {
    return [{ startRow: focusStart, endRow: focusEnd, role: 'viewport' }]
  }
  if (focusStart <= visEnd && focusEnd >= visStart) {
    return [{
      startRow: Math.min(visStart, focusStart),
      endRow: Math.max(visEnd, focusEnd),
      role: 'viewport'
    }]
  }
  return [
    { startRow: visStart, endRow: visEnd, role: 'viewport' },
    { startRow: focusStart, endRow: focusEnd, role: 'focus' }
  ]
}

interface LiveTVChannelCardProps {
  channel: TVChannel
  index: number
  focused: boolean
  failedLogoUrlsRef: { current: Map<number, string> }
  onHoverIndex: (index: number) => void
  onSelectIndex: (index: number) => void
}

export const LiveTVChannelCard = memo(function LiveTVChannelCard({
  channel,
  index,
  focused,
  failedLogoUrlsRef,
  onHoverIndex,
  onSelectIndex
}: LiveTVChannelCardProps) {
  const logoUrl = (channel.logo || '').trim()
  const logoKey = logoUrl ? `${channel.id}:${logoUrl}` : ''
  const [failedLogoKey, setFailedLogoKey] = useState<string | null>(() => (
    logoUrl && failedLogoUrlsRef.current.get(channel.id) === logoUrl ? logoKey : null
  ))
  const previouslyFailedSameUrl = Boolean(logoUrl) && failedLogoUrlsRef.current.get(channel.id) === logoUrl
  if (logoUrl && failedLogoUrlsRef.current.has(channel.id) && !previouslyFailedSameUrl) {
    failedLogoUrlsRef.current.delete(channel.id)
  }
  const showLogo = Boolean(logoKey) && failedLogoKey !== logoKey && !previouslyFailedSameUrl

  const handleFailure = useCallback(() => {
    if (logoUrl) {
      failedLogoUrlsRef.current.set(channel.id, logoUrl)
    }
    setFailedLogoKey(logoKey)
  }, [failedLogoUrlsRef, channel.id, logoUrl, logoKey])

  const handleHover = useCallback(() => {
    onHoverIndex(index)
  }, [onHoverIndex, index])

  const handleSelect = useCallback(() => {
    onSelectIndex(index)
  }, [onSelectIndex, index])

  return (
    <div
      data-channel-index={index}
      class={`livetv-card ${focused ? 'focused' : ''}`}
      onMouseEnter={handleHover}
      onClick={handleSelect}
    >
      {showLogo ? (
        <PosterImage
          src={logoUrl}
          alt={channel.title}
          class="livetv-logo"
          maxRetries={0}
          onFailure={handleFailure}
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
  )
})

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
  const [notice, setNotice] = useState<string | null>(null)
  // Pointer hover must not auto-scroll — near the edge it cascades endlessly.
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const [measuredRowHeight, setMeasuredRowHeight] = useState(0)
  const [scrollMetrics, setScrollMetrics] = useState({ localTop: 0, height: DEFAULT_VIEWPORT_HEIGHT })
  const containerRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const failedLogoUrlsRef = useRef<Map<number, string>>(new Map())
  const channelsRef = useRef(channels)
  channelsRef.current = channels
  const requestIdRef = useRef(0)
  const noticeTimerRef = useRef(0)
  const onFocusChangeRef = useRef(onFocusChange)
  onFocusChangeRef.current = onFocusChange

  const rowHeight = measuredRowHeight || DEFAULT_ROW_HEIGHT

  const loadChannels = useCallback(async (refresh = false) => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setLoadError(false)
    try {
      const data = await getTVChannels(refresh ? { refresh: true } : undefined)
      if (requestIdRef.current !== requestId) return
      setChannels(data)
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

  const syncScrollMetrics = useCallback(() => {
    const container = containerRef.current
    const viewport = viewportRef.current
    if (!container) return
    let gridOffsetTop = 0
    if (viewport) {
      const vRect = viewport.getBoundingClientRect()
      const cRect = container.getBoundingClientRect()
      if (vRect.top !== 0 || cRect.top !== 0 || vRect.height > 0 || cRect.height > 0) {
        gridOffsetTop = Math.max(0, vRect.top - cRect.top + container.scrollTop)
      } else {
        gridOffsetTop = viewport.offsetTop || 0
      }
    }
    const localTop = Math.max(0, container.scrollTop - gridOffsetTop)
    const height = container.clientHeight || DEFAULT_VIEWPORT_HEIGHT
    setScrollMetrics(prev => (
      prev.localTop === localTop && prev.height === height ? prev : { localTop, height }
    ))
  }, [])

  useEffect(() => {
    if (loading || loadError) return
    const container = containerRef.current
    if (!container) return

    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        syncScrollMetrics()
      })
    }

    syncScrollMetrics()
    container.addEventListener('scroll', onScroll)
    window.addEventListener('resize', onScroll)
    window.addEventListener('kpuppy-content-resize', onScroll)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      container.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('kpuppy-content-resize', onScroll)
    }
  }, [loading, loadError, channels.length, syncScrollMetrics])

  useEffect(() => {
    if (measuredRowHeight > 0 || loading || channels.length === 0) return
    const viewport = viewportRef.current
    if (!viewport) return
    const firstBand = viewport.querySelector('[data-livetv-band]')
    if (!firstBand) return
    const cards = firstBand.querySelectorAll('[data-channel-index]')
    if (cards.length > LIVE_COLUMNS) {
      const idx0 = Number(cards[0].getAttribute('data-channel-index'))
      const idxNext = Number(cards[LIVE_COLUMNS].getAttribute('data-channel-index'))
      if (idxNext - idx0 === LIVE_COLUMNS) {
        const measured = Math.round(cards[LIVE_COLUMNS].getBoundingClientRect().top - cards[0].getBoundingClientRect().top)
        if (measured > 0 && Math.abs(measured - rowHeight) > 1) {
          setMeasuredRowHeight(measured)
          return
        }
      }
    }
    if (cards.length > 0) {
      const cardHeight = cards[0].getBoundingClientRect().height
      if (cardHeight > 0) {
        const measured = Math.round(cardHeight + 28)
        if (Math.abs(measured - rowHeight) > 1) {
          setMeasuredRowHeight(measured)
        }
      }
    }
  }, [measuredRowHeight, loading, channels.length, rowHeight])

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
    onPlayChannel(channel, channelsRef.current, index)
  }, [onPlayChannel, showNotice, t.liveChannelUnavailable])

  const handleHoverIndex = useCallback((index: number) => {
    setScrollWithFocus(false)
    setFocusedIndex(index)
  }, [])

  const handleSelectIndex = useCallback((index: number) => {
    const channel = channelsRef.current[index]
    if (channel) {
      handlePlayChannel(channel, index)
    }
  }, [handlePlayChannel])

  const handlers = useMemo(() => ({
    ...createGridNavigationHandlers({
      itemCount: channels.length,
      itemsPerRow: LIVE_COLUMNS,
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

  useEffect(() => {
    if (!isActive || loading || loadError || !scrollWithFocus || channels.length === 0) return
    const container = containerRef.current
    const viewport = viewportRef.current
    if (!container || !viewport) return
    const focusedCard = viewport.querySelector(`[data-channel-index="${focusedIndex}"]`) as HTMLElement | null
    if (!focusedCard) return

    const containerRect = container.getBoundingClientRect()
    const cardRect = focusedCard.getBoundingClientRect()
    if (containerRect.height <= 0 && cardRect.height <= 0) return
    const itemTop = cardRect.top - containerRect.top + container.scrollTop
    const nextTop = Math.max(0, itemTop - (container.clientHeight - cardRect.height) / 2)
    if (Math.abs(nextTop - container.scrollTop) > 1) {
      container.scrollTop = nextTop
      syncScrollMetrics()
    }
  }, [isActive, loading, loadError, scrollWithFocus, focusedIndex, channels.length, rowHeight, syncScrollMetrics])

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

  const totalRows = Math.ceil(channels.length / LIVE_COLUMNS)
  const totalHeight = totalRows * rowHeight
  const focusedRow = channels.length > 0 ? Math.floor(Math.min(focusedIndex, channels.length - 1) / LIVE_COLUMNS) : -1
  const bands = computeRowBands(totalRows, scrollMetrics.localTop, scrollMetrics.height, rowHeight, focusedRow)

  return (
    <div class="livetv-screen" ref={containerRef}>
      <h1 class="livetv-title">{t.menuLiveTV}</h1>
      {channels.length > 0 && (
        <div
          class="livetv-grid-viewport"
          ref={viewportRef}
          style={{ height: `${totalHeight}px`, position: 'relative' }}
        >
          {bands.map(band => {
            const startIndex = band.startRow * LIVE_COLUMNS
            const endIndex = Math.min(channels.length, band.endRow * LIVE_COLUMNS)
            return (
              <div
                key={`band-${band.role}`}
                data-livetv-band={band.startRow}
                class="livetv-grid"
                style={{
                  position: 'absolute',
                  top: `${band.startRow * rowHeight}px`,
                  left: 0,
                  right: 0
                }}
              >
                {channels.slice(startIndex, endIndex).map((channel, sliceIndex) => {
                  const index = startIndex + sliceIndex
                  return (
                    <LiveTVChannelCard
                      key={channel.id}
                      channel={channel}
                      index={index}
                      focused={focusedIndex === index}
                      failedLogoUrlsRef={failedLogoUrlsRef}
                      onHoverIndex={handleHoverIndex}
                      onSelectIndex={handleSelectIndex}
                    />
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
      {channels.length === 0 && (
        <div class="livetv-empty">{t.errorNoItems}</div>
      )}
      {notice && (
        <div class="livetv-notice" role="status">{notice}</div>
      )}
    </div>
  )
}
