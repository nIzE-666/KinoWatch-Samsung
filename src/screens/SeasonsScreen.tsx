import { useState, useEffect, useMemo, useCallback, useRef } from 'preact/hooks'
import { getItem, toggleWatched, clearHistoryForSeason, Episode, ItemDetails } from '../api/kinopub'
import { fetchTvMazeSchedule, getMsUntilNextLocalMidnight, getUpcomingEpisodesForSeason, type TvMazeEpisode, type UpcomingEpisodeInfo } from '../api/tvmaze'
import { EpisodeRow } from '../components/EpisodeRow'
import { EpisodeCard } from '../components/EpisodeCard'
import { VirtualGrid } from '../components/VirtualGrid'
import { useKeyboardNavigation, useScrollToFocused, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { LoadingState } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import { getLocalSettings } from '../storage'
import { getContinueAction } from '../utils/episodes'
import { formatShortIsoDate } from '../utils/formatDate'
import { formatImdbId } from '../utils/imdb'
import '../styles/seasons.css'
import '../styles/category.css'

const DEFAULT_SEASON_ROW_HEIGHT = 355

function getUpcomingDisplayDate(episode: Pick<UpcomingEpisodeInfo, 'airdate' | 'displayDate'>): string {
  return episode.displayDate || episode.airdate
}

/** LG Magic Remote: red=1, green=2, yellow=3, blue=4 dots. */
function RemoteKeyDots({ count }: { count: 1 | 2 | 3 | 4 }) {
  return (
    <span class={`seasons-hint-key-dots dots-${count}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} class="seasons-hint-key-dot" />
      ))}
    </span>
  )
}

interface SeasonsScreenProps {
  itemId: number
  onBack: () => void
  onPlay: (itemId: number, season: number, episode: number) => void
  onNavigateToMenu: () => void
  isActive: boolean
}

export function SeasonsScreen({ itemId, onBack, onPlay, onNavigateToMenu, isActive }: SeasonsScreenProps) {
  const { t, language } = useI18n()
  const [item, setItem] = useState<ItemDetails | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const [focusedRow, setFocusedRow] = useState(0)
  const [focusedCol, setFocusedCol] = useState(0)
  const [upcomingFocusIndex, setUpcomingFocusIndex] = useState<number | null>(null)
  const upcomingEntryEdgeRef = useRef<'top' | 'bottom' | 'right'>('bottom')
  const upcomingListRef = useRef<HTMLDivElement>(null)
  const [confirmClearSeasonRow, setConfirmClearSeasonRow] = useState<number | null>(null)
  const [confirmFocusIndex, setConfirmFocusIndex] = useState(0)
  const [clearingSeason, setClearingSeason] = useState(false)
  const [scheduleEpisodes, setScheduleEpisodes] = useState<TvMazeEpisode[]>([])
  const [showEpisodeSchedule, setShowEpisodeSchedule] = useState<boolean>(() => getLocalSettings().showEpisodeSchedule !== false)
  const [dayTick, setDayTick] = useState(0)
  const [unairedNotice, setUnairedNotice] = useState<string | null>(null)
  const noticeTimerRef = useRef(0)
  /** Pointer hover must not auto-scroll (webOS edge cascade); keyboard/D-pad may. */
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const containerRef = useRef<HTMLDivElement>(null)
  const seasonRowHeightsRef = useRef<Record<number, number>>({})
  const [measuredRowFallbackHeight, setMeasuredRowFallbackHeight] = useState(DEFAULT_SEASON_ROW_HEIGHT)
  const [verticalScroll, setVerticalScroll] = useState({ top: 0, height: 960, hasLayout: false })
  /** Last focused episode per season row — same as home shelves. */
  const rowColMemory = useRef<Record<number, number>>({ 0: 0 })

  const handleRetryLoad = useCallback(() => {
    setLoadError(null)
    setRetryToken(prev => prev + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    async function loadItem() {
      try {
        setLoading(true)
        setLoadError(null)
        const data = await getItem(itemId)
        if (cancelled) return
        setItem(data)
        setLoadError(null)
        setUpcomingFocusIndex(null)
        const action = getContinueAction(data.seasons)
        let targetRow = 0
        let targetCol = 0
        if (data.seasons && action && (action.kind === 'start' || action.kind === 'continue')) {
          const sIdx = data.seasons.findIndex(s => s.number === action.season)
          if (sIdx >= 0) {
            const eIdx = data.seasons[sIdx].episodes.findIndex(e => e.number === action.episode)
            if (eIdx >= 0) {
              targetRow = sIdx
              targetCol = eIdx
            }
          }
        }
        setFocusedRow(targetRow)
        setFocusedCol(targetCol)
        rowColMemory.current = { [targetRow]: targetCol }
      } catch (err) {
        if (import.meta.env.DEV) console.error('Failed to load item:', err)
        if (!cancelled) {
          setItem(null)
          setLoadError(t.errorLoading)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    loadItem()
    return () => {
      cancelled = true
    }
  }, [itemId, retryToken, t.errorLoading])

  useEffect(() => {
    const syncSettings = () => {
      setShowEpisodeSchedule(getLocalSettings().showEpisodeSchedule !== false)
    }
    window.addEventListener('kpuppy-settings-changed', syncSettings)
    return () => window.removeEventListener('kpuppy-settings-changed', syncSettings)
  }, [])

  const loadedItemId = item?.id ?? null
  const loadedImdbId = formatImdbId(item?.imdb)

  useEffect(() => {
    setScheduleEpisodes([])
    if (!loadedItemId || !loadedImdbId || !showEpisodeSchedule) return

    let cancelled = false
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null

    void fetchTvMazeSchedule(loadedImdbId, { signal: abort ? abort.signal : undefined }).then(schedule => {
      if (cancelled || !schedule) return
      setScheduleEpisodes(schedule.episodes)
    }).catch(() => {})

    return () => {
      cancelled = true
      abort?.abort()
    }
  }, [loadedItemId, loadedImdbId, showEpisodeSchedule])

  useEffect(() => {
    if (scheduleEpisodes.length === 0) return
    let midnightTimer = 0
    const armMidnightTimer = () => {
      window.clearTimeout(midnightTimer)
      midnightTimer = 0
      if (document.hidden || document.visibilityState === 'hidden') return
      midnightTimer = window.setTimeout(() => {
        midnightTimer = 0
        setDayTick(prev => prev + 1)
        armMidnightTimer()
      }, getMsUntilNextLocalMidnight())
    }
    const onVisibilityChange = () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        window.clearTimeout(midnightTimer)
        midnightTimer = 0
        return
      }
      setDayTick(prev => prev + 1)
      armMidnightTimer()
    }
    armMidnightTimer()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearTimeout(midnightTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [scheduleEpisodes.length])

  useEffect(() => {
    return () => {
      window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const showUnairedEpisodeNotice = useCallback((airdate: string) => {
    window.clearTimeout(noticeTimerRef.current)
    const formatted = formatShortIsoDate(airdate, language)
    setUnairedNotice(t.episodeNotAiredYet.replace('{date}', formatted))
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = 0
      setUnairedNotice(null)
    }, 3000)
  }, [language, t.episodeNotAiredYet])

  const seasons = item?.seasons || []
  const seasonsRef = useRef(seasons)
  seasonsRef.current = seasons
  const seriesPoster = item?.posters?.medium || item?.posters?.small
  const isGridMode = seasons.length > 0 && seasons.length <= 2
  const { itemsPerRow: episodesPerRow, cardWidth: episodeCardWidth } = useGridLayout('.seasons-episode-grid', 240, [isGridMode, seasons.length])

  useEffect(() => {
    rowColMemory.current[focusedRow] = focusedCol
  }, [focusedRow, focusedCol])

  const focusByKeyboard = useCallback((update: () => void) => {
    setScrollWithFocus(true)
    update()
  }, [])

  const hoverEpisode = useCallback((seasonIndex: number, episodeIndex: number) => {
    setScrollWithFocus(false)
    setUpcomingFocusIndex(null)
    setFocusedRow(seasonIndex)
    setFocusedCol(episodeIndex)
  }, [])

  const activateEpisode = useCallback((seasonIndex: number, episodeIndex: number) => {
    setScrollWithFocus(false)
    setUpcomingFocusIndex(null)
    setFocusedRow(seasonIndex)
    setFocusedCol(episodeIndex)
    const season = seasonsRef.current[seasonIndex]
    const episode = season?.episodes[episodeIndex]
    if (season && episode) {
      onPlay(itemId, season.number, episode.number)
    }
  }, [itemId, onPlay])

  const hoverSeason0 = useCallback((episodeIndex: number) => hoverEpisode(0, episodeIndex), [hoverEpisode])
  const selectSeason0 = useCallback((episodeIndex: number) => activateEpisode(0, episodeIndex), [activateEpisode])
  const hoverSeason1 = useCallback((episodeIndex: number) => hoverEpisode(1, episodeIndex), [hoverEpisode])
  const selectSeason1 = useCallback((episodeIndex: number) => activateEpisode(1, episodeIndex), [activateEpisode])

  const renderSeason0Episode = useCallback((episode: Episode, index: number, focused: boolean) => (
    <EpisodeCard
      episode={episode}
      seriesPoster={seriesPoster}
      index={index}
      focused={focused}
      onHoverIndex={hoverSeason0}
      onSelectIndex={selectSeason0}
    />
  ), [seriesPoster, hoverSeason0, selectSeason0])

  const renderSeason1Episode = useCallback((episode: Episode, index: number, focused: boolean) => (
    <EpisodeCard
      episode={episode}
      seriesPoster={seriesPoster}
      index={index}
      focused={focused}
      onHoverIndex={hoverSeason1}
      onSelectIndex={selectSeason1}
    />
  ), [seriesPoster, hoverSeason1, selectSeason1])

  const getEpisodeKey = useCallback((episode: Episode) => episode.id, [])

  const focusSeasonRow = useCallback((newRow: number) => {
    const newRowEpisodeCount = seasons[newRow]?.episodes?.length || 0
    const rememberedCol = rowColMemory.current[newRow] ?? 0
    setFocusedRow(newRow)
    setFocusedCol(Math.min(rememberedCol, Math.max(0, newRowEpisodeCount - 1)))
  }, [seasons])

  const applyWatchedToggle = useCallback((row: number, col: number, markWatched: boolean) => {
    setItem(prev => {
      if (!prev || !prev.seasons) return prev
      return {
        ...prev,
        seasons: prev.seasons.map((s, sIdx) => {
          if (sIdx !== row) return s
          return {
            ...s,
            episodes: s.episodes.map((ep, eIdx) => {
              if (eIdx !== col) return ep
              return {
                ...ep,
                watched: markWatched ? 1 : 0,
                watching: {
                  ...ep.watching,
                  status: markWatched ? 1 : -1,
                  time: markWatched ? ep.watching?.time : 0
                }
              }
            })
          }
        })
      }
    })
  }, [])

  const handleToggleWatched = useCallback(() => {
    const currentSeason = seasons[focusedRow]
    const episode = currentSeason?.episodes?.[focusedCol]
    if (!episode || !item) return

    const row = focusedRow
    const col = focusedCol
    const wasWatched = episode.watched === 1 || episode.watching?.status === 1
    // Optimistic UI — don't wait for the API round-trip on a TV remote press.
    applyWatchedToggle(row, col, !wasWatched)

    void toggleWatched({ id: item.id, season: currentSeason.number, video: episode.number })
      .catch(err => {
        applyWatchedToggle(row, col, wasWatched)
        if (import.meta.env.DEV) console.error('Failed to toggle watched:', err)
      })
  }, [seasons, focusedRow, focusedCol, item, applyWatchedToggle])

  const openClearSeasonConfirm = useCallback(() => {
    const currentSeason = seasons[focusedRow]
    if (!currentSeason?.id || clearingSeason) return
    setConfirmFocusIndex(0)
    setConfirmClearSeasonRow(focusedRow)
  }, [seasons, focusedRow, clearingSeason])

  const closeClearSeasonConfirm = useCallback(() => {
    if (clearingSeason) return
    setConfirmClearSeasonRow(null)
    setConfirmFocusIndex(0)
  }, [clearingSeason])

  const executeClearSeasonHistory = useCallback(async () => {
    if (confirmClearSeasonRow === null || clearingSeason) return
    const targetSeason = seasons[confirmClearSeasonRow]
    if (!targetSeason?.id || typeof clearHistoryForSeason !== 'function') {
      setConfirmClearSeasonRow(null)
      return
    }
    const targetRow = confirmClearSeasonRow
    setClearingSeason(true)
    try {
      await clearHistoryForSeason(
        targetSeason.id,
        { itemId: item?.id ?? itemId, season: targetSeason.number }
      )
      setItem(prev => {
        if (!prev || !prev.seasons) return prev
        return {
          ...prev,
          seasons: prev.seasons.map((s, sIdx) => {
            if (sIdx !== targetRow) return s
            return {
              ...s,
              episodes: s.episodes.map(ep => ({
                ...ep,
                watched: 0,
                watching: {
                  ...ep.watching,
                  status: -1,
                  time: 0
                }
              }))
            }
          })
        }
      })
      setConfirmClearSeasonRow(null)
      setConfirmFocusIndex(0)
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to clear season history:', err)
    } finally {
      setClearingSeason(false)
    }
  }, [confirmClearSeasonRow, clearingSeason, seasons, item, itemId])

  const focusedSeason = seasons[focusedRow]
  const focusedEpisode = focusedSeason?.episodes?.[focusedCol]
  const focusedWatched = Boolean(
    focusedEpisode && (focusedEpisode.watched === 1 || focusedEpisode.watching?.status === 1)
  )
  const confirmTargetSeason = confirmClearSeasonRow !== null ? seasons[confirmClearSeasonRow] : null
  const upcomingForSelectedSeason = useMemo(() => {
    void dayTick
    if (!focusedSeason || scheduleEpisodes.length === 0) return []
    return getUpcomingEpisodesForSeason(
      scheduleEpisodes,
      focusedSeason.number,
      focusedSeason.episodes.map(ep => ep.number)
    )
  }, [focusedSeason, scheduleEpisodes, dayTick])

  useEffect(() => {
    if (upcomingFocusIndex === null) return
    if (upcomingForSelectedSeason.length === 0) {
      setUpcomingFocusIndex(null)
    } else if (upcomingFocusIndex >= upcomingForSelectedSeason.length) {
      setUpcomingFocusIndex(upcomingForSelectedSeason.length - 1)
    }
  }, [upcomingFocusIndex, upcomingForSelectedSeason.length])

  useEffect(() => {
    if (upcomingFocusIndex === null) return
    const list = upcomingListRef.current
    const row = list?.querySelector(`[data-upcoming-index="${upcomingFocusIndex}"]`) as HTMLElement | null
    if (!list || !row) return
    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    if (rowRect.top < listRect.top) {
      list.scrollTop += rowRect.top - listRect.top
    } else if (rowRect.bottom > listRect.bottom) {
      list.scrollTop += rowRect.bottom - listRect.bottom
    }
  }, [upcomingFocusIndex])

  const handlers = useMemo(() => {
    if (confirmClearSeasonRow !== null) {
      return {
        onLeft: () => setConfirmFocusIndex(0),
        onUp: () => setConfirmFocusIndex(0),
        onRight: () => setConfirmFocusIndex(1),
        onDown: () => setConfirmFocusIndex(1),
        onBack: closeClearSeasonConfirm,
        onEnter: () => {
          if (confirmFocusIndex === 0) {
            closeClearSeasonConfirm()
          } else {
            void executeClearSeasonHistory()
          }
        }
      }
    }

    if (upcomingFocusIndex !== null && upcomingForSelectedSeason.length > 0) {
      return {
        onLeft: () => {
          if (upcomingEntryEdgeRef.current === 'right') {
            setUpcomingFocusIndex(null)
          } else {
            onNavigateToMenu()
          }
        },
        onUp: () => {
          if (upcomingFocusIndex > 0) {
            setUpcomingFocusIndex(upcomingFocusIndex - 1)
          } else if (upcomingEntryEdgeRef.current === 'bottom' || upcomingEntryEdgeRef.current === 'right') {
            setUpcomingFocusIndex(null)
          }
        },
        onDown: () => {
          if (upcomingFocusIndex < upcomingForSelectedSeason.length - 1) {
            setUpcomingFocusIndex(upcomingFocusIndex + 1)
          } else if (upcomingEntryEdgeRef.current === 'top') {
            setUpcomingFocusIndex(null)
          }
        },
        onEnter: () => {
          const ep = upcomingForSelectedSeason[upcomingFocusIndex]
          if (ep) showUnairedEpisodeNotice(getUpcomingDisplayDate(ep))
        },
        onBack: () => setUpcomingFocusIndex(null)
      }
    }

    const currentSeason = seasons[focusedRow]
    const episodeCount = currentSeason?.episodes?.length || 0
    const hasUpcoming = upcomingForSelectedSeason.length > 0

    if (isGridMode) {
      const gridHandlers = createGridNavigationHandlers({
        itemCount: episodeCount,
        itemsPerRow: episodesPerRow,
        focusedIndex: focusedCol,
        setFocusedIndex: (index) => focusByKeyboard(() => setFocusedCol(index)),
        onSelect: (index) => {
          const episode = currentSeason?.episodes?.[index]
          if (episode) {
            onPlay(itemId, currentSeason.number, episode.number)
          }
        },
        onLeftEdge: onNavigateToMenu,
        onTopEdge: focusedRow > 0
          ? () => {
              focusByKeyboard(() => {
                const prevCount = seasons[focusedRow - 1]?.episodes?.length || 0
                const col = focusedCol % episodesPerRow
                const lastRowStart = Math.floor(Math.max(0, prevCount - 1) / episodesPerRow) * episodesPerRow
                setFocusedRow(focusedRow - 1)
                setFocusedCol(Math.min(lastRowStart + col, Math.max(0, prevCount - 1)))
              })
            }
          : hasUpcoming
            ? () => {
                upcomingEntryEdgeRef.current = 'top'
                setUpcomingFocusIndex(0)
              }
            : undefined,
        onBottomEdge: focusedRow < seasons.length - 1
          ? () => {
              focusByKeyboard(() => {
                const nextCount = seasons[focusedRow + 1]?.episodes?.length || 0
                const col = focusedCol % episodesPerRow
                setFocusedRow(focusedRow + 1)
                setFocusedCol(Math.min(col, Math.max(0, nextCount - 1)))
              })
            }
          : hasUpcoming
            ? () => {
                upcomingEntryEdgeRef.current = 'bottom'
                setUpcomingFocusIndex(0)
              }
            : undefined
      })

      return {
        ...gridHandlers,
        onRight: () => {
          if (focusedCol >= episodeCount - 1 && hasUpcoming) {
            upcomingEntryEdgeRef.current = 'right'
            setUpcomingFocusIndex(0)
            return
          }
          gridHandlers.onRight?.()
        },
        onBack,
        onGreen: handleToggleWatched,
        onRed: openClearSeasonConfirm
      }
    }

    return {
      onBack,
      onLeft: () => {
        if (focusedCol > 0) {
          focusByKeyboard(() => setFocusedCol(prev => prev - 1))
        } else {
          onNavigateToMenu()
        }
      },
      onRight: () => {
        if (focusedCol < episodeCount - 1) {
          focusByKeyboard(() => setFocusedCol(prev => prev + 1))
        } else if (hasUpcoming) {
          upcomingEntryEdgeRef.current = 'right'
          setUpcomingFocusIndex(0)
        }
      },
      onUp: () => {
        if (focusedRow > 0) {
          focusByKeyboard(() => focusSeasonRow(focusedRow - 1))
        } else if (hasUpcoming) {
          upcomingEntryEdgeRef.current = 'top'
          setUpcomingFocusIndex(0)
        }
      },
      onDown: () => {
        if (focusedRow < seasons.length - 1) {
          focusByKeyboard(() => focusSeasonRow(focusedRow + 1))
        } else if (hasUpcoming) {
          upcomingEntryEdgeRef.current = 'bottom'
          setUpcomingFocusIndex(0)
        }
      },
      onEnter: () => {
        const episode = currentSeason?.episodes?.[focusedCol]
        if (episode) {
          onPlay(itemId, currentSeason.number, episode.number)
        }
      },
      onGreen: handleToggleWatched,
      onRed: openClearSeasonConfirm
    }
  }, [
    confirmClearSeasonRow,
    confirmFocusIndex,
    closeClearSeasonConfirm,
    executeClearSeasonHistory,
    upcomingFocusIndex,
    upcomingForSelectedSeason,
    showUnairedEpisodeNotice,
    seasons,
    focusedRow,
    focusedCol,
    itemId,
    onBack,
    onPlay,
    onNavigateToMenu,
    handleToggleWatched,
    openClearSeasonConfirm,
    isGridMode,
    episodesPerRow,
    focusByKeyboard,
    focusSeasonRow
  ])

  const showFullError = Boolean(loadError) && !item && !loading
  useKeyboardNavigation(handlers, isActive && !showFullError)

  useScrollToFocused({
    containerRef,
    focusedIndex: focusedRow,
    itemSelector: '[data-season-row]',
    itemCount: seasons.length,
    enabled: scrollWithFocus && upcomingFocusIndex === null
  })

  useEffect(() => {
    if (isGridMode || loading || seasons.length === 0) return
    const el = containerRef.current
    if (!el) return

    let frame = 0
    const sync = () => {
      frame = 0
      const top = el.scrollTop
      const height = el.clientHeight || 960
      const hasLayout = el.clientHeight > 0 && el.scrollHeight > el.clientHeight
      setVerticalScroll(prev => (
        prev.top === top && prev.height === height && prev.hasLayout === hasLayout
          ? prev
          : { top, height, hasLayout }
      ))
    }

    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(sync)
    }

    sync()
    el.addEventListener('scroll', onScroll)
    window.addEventListener('resize', onScroll)
    window.addEventListener('kpuppy-content-resize', onScroll)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('kpuppy-content-resize', onScroll)
    }
  }, [isGridMode, loading, seasons.length])

  const mountedSeasonIndices = useMemo(() => {
    const mounted = new Set<number>()
    if (isGridMode || seasons.length === 0) return mounted
    const safeFocus = Math.max(0, Math.min(focusedRow, seasons.length - 1))
    const start = Math.max(0, safeFocus === seasons.length - 1 ? safeFocus - 2 : safeFocus - 1)
    const end = Math.min(seasons.length - 1, safeFocus === 0 ? safeFocus + 2 : safeFocus + 1)
    for (let i = start; i <= end; i += 1) {
      mounted.add(i)
    }
    if (verticalScroll.hasLayout) {
      const viewTop = verticalScroll.top - measuredRowFallbackHeight
      const viewBottom = verticalScroll.top + verticalScroll.height + measuredRowFallbackHeight
      let y = 0
      for (let i = 0; i < seasons.length; i += 1) {
        const h = seasonRowHeightsRef.current[i] || measuredRowFallbackHeight
        if (y + h >= viewTop && y <= viewBottom) {
          mounted.add(i)
        }
        y += h
      }
    }
    return mounted
  }, [isGridMode, seasons.length, focusedRow, verticalScroll, measuredRowFallbackHeight])

  useEffect(() => {
    if (isGridMode || loading || seasons.length === 0) return
    const container = containerRef.current
    if (!container) return
    const nodes = container.querySelectorAll('[data-season-row]')
    let sampleHeight = 0
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i] as HTMLElement
      if (node.classList.contains('episode-row-placeholder')) continue
      const idx = Number(node.getAttribute('data-season-row'))
      if (!Number.isFinite(idx)) continue
      const style = window.getComputedStyle(node)
      const nodeTotal = node.getBoundingClientRect().height
        + (parseFloat(style.marginTop) || 0)
        + (parseFloat(style.marginBottom) || 0)
      const innerRow = node.firstElementChild as HTMLElement | null
      let innerTotal = 0
      if (innerRow) {
        const innerStyle = window.getComputedStyle(innerRow)
        innerTotal = innerRow.getBoundingClientRect().height
          + (parseFloat(innerStyle.marginTop) || 0)
          + (parseFloat(innerStyle.marginBottom) || 0)
      }
      const h = Math.round(Math.max(nodeTotal, innerTotal))
      if (h > 0) {
        seasonRowHeightsRef.current[idx] = h
        if (!sampleHeight) sampleHeight = h
      }
    }
    if (sampleHeight > 0 && Math.abs(sampleHeight - measuredRowFallbackHeight) > 1) {
      setMeasuredRowFallbackHeight(sampleHeight)
    }
  }, [isGridMode, loading, seasons.length, mountedSeasonIndices, measuredRowFallbackHeight])

  if (loading) {
    return (
      <div class="seasons-screen">
        <LoadingState />
      </div>
    )
  }

  if (showFullError) {
    return (
      <div class="seasons-screen">
        <ErrorState
          message={loadError || t.errorLoading}
          onRetry={handleRetryLoad}
          onBack={onBack}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  if (!item || seasons.length === 0) {
    return (
      <div class="seasons-screen">
        <div class="seasons-empty">{t.noSeasonsAvailable}</div>
      </div>
    )
  }

  const upcomingSection = upcomingForSelectedSeason.length > 0 && focusedSeason ? (
    <div class="seasons-upcoming-section" aria-label={t.upcomingInSeason.replace('{season}', String(focusedSeason.number))}>
      <h3 class="seasons-upcoming-title">
        {t.upcomingInSeason.replace('{season}', String(focusedSeason.number))}
      </h3>
      <div class="seasons-upcoming-list" ref={upcomingListRef}>
        {upcomingForSelectedSeason.map((ep, idx) => {
          const displayAirDate = getUpcomingDisplayDate(ep)
          const formattedDate = formatShortIsoDate(displayAirDate, language)
          const whenText = ep.daysUntil <= 0
            ? t.scheduleToday
            : ep.daysUntil === 1
              ? t.scheduleTomorrow
              : t.scheduleInDays.replace('{days}', String(ep.daysUntil))
          return (
            <button
              key={`upcoming-${ep.season}-${ep.number}`}
              type="button"
              data-upcoming-index={idx}
              class={`seasons-upcoming-row ${upcomingFocusIndex === idx ? 'focused' : ''}`}
              onMouseEnter={() => setUpcomingFocusIndex(idx)}
              onClick={() => showUnairedEpisodeNotice(displayAirDate)}
            >
              <span class="seasons-upcoming-code">S{ep.season}E{ep.number}</span>
              <span class="seasons-upcoming-name">{ep.name || `${t.episode} ${ep.number}`}</span>
              <span class="seasons-upcoming-date">{formattedDate} · {whenText}</span>
            </button>
          )
        })}
      </div>
    </div>
  ) : null

  const clearSeasonDialog = confirmTargetSeason ? (
    <div class="history-dialog-overlay" role="dialog" aria-modal="true" aria-label={t.clearSeasonHistory}>
      <div class="history-dialog">
        <h2 class="history-dialog-title">{t.clearSeasonHistory}</h2>
        <p class="history-dialog-message">
          {t.clearSeasonHistoryConfirm.replace('{season}', String(confirmTargetSeason.number))}
        </p>
        <div class="history-dialog-buttons">
          <button
            type="button"
            class={`history-dialog-button ${confirmFocusIndex === 0 ? 'focused' : ''}`}
            disabled={clearingSeason}
            onMouseEnter={() => setConfirmFocusIndex(0)}
            onClick={closeClearSeasonConfirm}
          >
            {t.cancel}
          </button>
          <button
            type="button"
            class={`history-dialog-button history-dialog-button-danger ${confirmFocusIndex === 1 ? 'focused' : ''}`}
            disabled={clearingSeason}
            onMouseEnter={() => setConfirmFocusIndex(1)}
            onClick={() => { void executeClearSeasonHistory() }}
          >
            {t.clearSeasonHistory}
          </button>
        </div>
      </div>
    </div>
  ) : null

  const seasonsHeader = (
    <div class="seasons-header">
      <div class="seasons-header-main">
        <h1 class="seasons-title">{item!.title}</h1>
        <span class="seasons-subtitle">
          {isGridMode
            ? (seasons.length === 1
              ? `${t.season} ${seasons[0].number}`
              : `${seasons.length} ${t.seasons}`)
            : `${seasons.length} ${seasons.length > 1 ? t.seasons : t.season}`}
        </span>
      </div>
      <div class="seasons-header-actions">
        {focusedSeason?.id && (
          <button
            type="button"
            class="seasons-watched-action seasons-clear-action"
            onClick={openClearSeasonConfirm}
            aria-label={t.clearSeasonHistory}
          >
            <RemoteKeyDots count={1} />
            <span class="seasons-watched-action-label">
              {t.clearSeasonHistory}
            </span>
          </button>
        )}
        <button
          type="button"
          class="seasons-watched-action"
          onClick={handleToggleWatched}
          aria-label={focusedWatched ? t.markUnwatched : t.markWatched}
        >
          <RemoteKeyDots count={2} />
          <span class="seasons-watched-action-label">
            {focusedWatched ? t.markUnwatched : t.markWatched}
          </span>
        </button>
      </div>
    </div>
  )

  if (isGridMode) {
    return (
      <div class="category-screen">
        {seasonsHeader}
        {unairedNotice && <div class="seasons-notice" role="status">{unairedNotice}</div>}
        {upcomingSection}
        {seasons.map((season, seasonIndex) => (
          <div key={season.number}>
            {seasons.length > 1 && (
              <h2 class="history-section-title">{t.season} {season.number}</h2>
            )}
            <VirtualGrid
              items={season.episodes}
              focusedIndex={upcomingFocusIndex === null && focusedRow === seasonIndex ? focusedCol : -1}
              itemsPerRow={episodesPerRow}
              renderBuffer={focusedRow === seasonIndex ? 24 : Math.max(episodesPerRow, 6)}
              scrollToFocused={scrollWithFocus && upcomingFocusIndex === null && focusedRow === seasonIndex}
              compensateScroll={seasons.length === 1 || focusedRow === seasonIndex}
              renderItem={seasonIndex === 0 ? renderSeason0Episode : renderSeason1Episode}
              getItemKey={getEpisodeKey}
              containerClass="category-grid seasons-episode-grid"
              cardWidth={episodeCardWidth}
            />
          </div>
        ))}
        {clearSeasonDialog}
      </div>
    )
  }

  return (
    <div class="seasons-screen">
      {seasonsHeader}
      {unairedNotice && <div class="seasons-notice" role="status">{unairedNotice}</div>}
      {upcomingSection}

      <div class="seasons-container" ref={containerRef}>
        {seasons.map((season, rowIndex) => {
          if (!mountedSeasonIndices.has(rowIndex)) {
            const placeholderHeight = seasonRowHeightsRef.current[rowIndex] || measuredRowFallbackHeight
            return (
              <div
                key={season.number}
                data-season-row={rowIndex}
                class="episode-row-placeholder"
                style={{ height: `${placeholderHeight}px`, flex: '0 0 auto' }}
                aria-hidden="true"
              />
            )
          }
          return (
            <div key={season.number} data-season-row={rowIndex} style={{ flex: '0 0 auto' }}>
              <EpisodeRow
                title={`${t.season} ${season.number}`}
                episodes={season.episodes}
                seriesPoster={seriesPoster}
                rowIndex={rowIndex}
                focusedIndex={upcomingFocusIndex === null && rowIndex === focusedRow ? focusedCol : null}
                rememberedCol={rowColMemory.current[rowIndex] ?? 0}
                scrollToFocused={scrollWithFocus && upcomingFocusIndex === null && rowIndex === focusedRow}
                onSelectRow={hoverEpisode}
                onActivateRow={activateEpisode}
              />
            </div>
          )
        })}
      </div>
      {clearSeasonDialog}
    </div>
  )
}
