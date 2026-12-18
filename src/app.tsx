import { useState, useEffect, useCallback, useRef } from 'preact/hooks'
import { AuthScreen } from './screens/AuthScreen'
import { MainScreen } from './screens/MainScreen'
import { ItemScreen } from './screens/ItemScreen'
import { SearchScreen, SearchScreenState, DEFAULT_SEARCH_STATE } from './screens/SearchScreen'
import { CategoryScreen, CategoryFilters, DEFAULT_CATEGORY_FILTERS } from './screens/CategoryScreen'
import { BookmarksScreen } from './screens/BookmarksScreen'
import { CollectionsScreen } from './screens/CollectionsScreen'
import { HistoryScreen } from './screens/HistoryScreen'
import { LiveTVScreen } from './screens/LiveTVScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { UserScreen } from './screens/UserScreen'
import { SeasonsScreen } from './screens/SeasonsScreen'
import { NewEpisodesScreen } from './screens/NewEpisodesScreen'
import { PlayerScreen, type PlaybackProgressTarget } from './screens/PlayerScreen'
import { SamsungPlaybackScreen } from './screens/SamsungPlaybackScreen'
import { SamsungLivePlayerScreen } from './screens/SamsungLivePlayerScreen'
import { isTizen } from './platform/tizen'
import { ErrorBoundary } from './components/ErrorBoundary'
import { RemoteDebugOverlay } from './components/RemoteDebugOverlay'
import { LoadingState } from './components/LoadingSpinner'
import { getVisibleMenuCount, getMenuIdByIndex, getMenuIndexById } from './components/SideMenu'
import { KEY_CODES } from './hooks'
import { ScreenManager } from './components/ScreenManager'
import { isAuthenticated, clearTokens, getTokens, getAuthSessionGeneration, getLocalSettings, saveLocalSettings, revokeTrustedCustomApiOrigin, saveReturnTo, getReturnTo, clearReturnTo, getContentTypesCache, saveContentTypesCache, getSavedAudioPreference, findAudioIndex, getLocalPlaybackProgress, getLocalPlaybackProgressEntry, hasDurablePendingMarkTime, clearAllPlaybackProgress, ReturnToState, type PlayerType } from './storage'
import { isAuthFailure, TOKEN_CLOCK_SKEW_MS, forceRefreshTokens, cancelPendingMarkTime, flushPendingMarkTime, getCurrentAuthOwnerTag, getCachedDeviceInfo, resetApiBaseState, getItem, getMediaLinks, setOnAuthError, getDeviceInfo, markTime, invalidatePlaybackLists, getWatchingProgress, getContentTypes, registerDevice, VideoFile, Audio, Subtitle, MovieItem, TVChannel, type ItemDetails } from './api/kinopub'
import { applyPreferredDeviceDefaultsOnce, clearDeviceDefaultsApplied } from './preferredDefaults'
import { invalidateCache } from './api/cache'
import { launchNativePlayer, getStreamUrl, getStreamUrlWithType, withHlsAudioIndex, getAvailableQualities } from './webos/player'
import { platformBack } from './platform/service'
import { mergeResumeTime } from './utils/watching'
import { buildSeasonsSummary, getEpisodeNeighbors, type EpisodeNavigationTarget, type SeasonSummary } from './utils/episodes'
import { buildVideosSummary, findVideoByNumber, findExactVideoByNumber } from './utils/videoVersions'
import { formatImdbId } from './utils/imdb'
import { useI18n } from './i18n'
import { Translations } from './i18n/translations'
import './styles/global.css'
import './styles/sidemenu.css'

type FocusArea = 'menu' | 'content'

interface ScreenFocusState {
  row: number
  col: number
  itemId?: number | null
}

interface PlayerState {
  url: string
  title: string
  poster?: string
  audios: Audio[]
  subtitles: Subtitle[]
  files: VideoFile[]
  streamingType?: string
  initialQuality?: string
  itemId: number
  imdbId?: string | null
  mediaId?: number | string
  nextEpisodeMediaId?: number | string
  /** Episode/video number for Kinopub marktime API */
  video: number
  season?: number
  episode?: number
  previousEpisode?: EpisodeNavigationTarget
  nextEpisode?: EpisodeNavigationTarget
  seasonsSummary?: SeasonSummary[]
  startTime: number
  initialAudioIndex: number
  authGeneration?: number
  isLive?: boolean
  liveChannelId?: number
  liveCurrentTitle?: string
  liveChannels?: TVChannel[]
  liveChannelIndex?: number
}

interface NavHistoryEntry {
  itemId: number | null
  itemPreview: MovieItem | null
  selectedMenuId: string
  searchState: SearchScreenState | null
  searchFocus?: ScreenFocusState
  categoryGenreId: number | null
  categoryFilters: CategoryFilters | null
}

interface AppState {
  authenticated: boolean
  selectedMenuId: string
  menuNavNonce: number
  itemId: number | null
  itemPreview: MovieItem | null
  refreshedItem: {
    nonce: number
    item: ItemDetails
    notice?: string
  } | null
  seriesId: number | null
  focusArea: FocusArea
  menuFocusIndex: number
  returnToItemId: number | null
  returnToSeriesId: number | null
  player: PlayerState | null
  playerPreparing: boolean
  playbackError: string | null
  searchState: SearchScreenState | null
  /**
   * Bumped only when search is opened/replaced from outside typing
   * (actor/director chip, Back through navHistory). Must NOT include the
   * query string — that remounted SearchScreen on every keystroke and killed
   * the webOS system keyboard.
   */
  searchInstance: number
  /** Stack of previous screens for actor/director drill-down; Back pops. */
  navHistory: NavHistoryEntry[]
  categoryGenreId: number | null
  categoryFilters: CategoryFilters | null
  categoryFilterNonce: number
  bookmarksState: {
    folderId: number | null
    folderIndex: number
    itemIndex: number
  } | null
}

const ITEM_TYPE_TO_CATEGORY: Record<string, string> = {
  movie: 'movies',
  serial: 'series',
  concert: 'concerts',
  '3D': '3d',
  documovie: 'docs',
  tvshow: 'tvshows',
}

const CATEGORY_TITLE_KEYS: Record<string, keyof Translations> = {
  home: 'menuHome',
  search: 'menuSearch',
  watching: 'categoryContinueWatching',
  movies: 'categoryMovies',
  series: 'categorySeries',
  concerts: 'categoryConcerts',
  '3d': 'category3D',
  docs: 'categoryDocs',
  tvshows: 'categoryTvShows',
}

function applyReturnTo(state: AppState, saved: ReturnToState): AppState {
  const selectedMenuId = saved.selectedMenuId || state.selectedMenuId
  return {
    ...state,
    selectedMenuId,
    menuFocusIndex: getMenuIndexById(selectedMenuId),
    itemId: saved.itemId,
    seriesId: saved.seriesId,
    returnToItemId: null,
    returnToSeriesId: null
  }
}

const OPTIONAL_PLAYBACK_PREFLIGHT_TIMEOUT_MS = 4000
const TIZEN_DEFAULTS_PREFLIGHT_TIMEOUT_MS = 1500

function clearOwnerSessionData(): void {
  if (typeof cancelPendingMarkTime === 'function') cancelPendingMarkTime()
  clearTokens()
  clearReturnTo()
  if (typeof clearAllPlaybackProgress === 'function') clearAllPlaybackProgress()
  if (typeof clearDeviceDefaultsApplied === 'function') clearDeviceDefaultsApplied()
  invalidateCache()
}

function withOptionalPreflightTimeout<T>(
  factory: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number,
  fallback: T,
  parentSignal?: AbortSignal
): Promise<T> {
  if (parentSignal?.aborted) return Promise.resolve(fallback)
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let onParentAbort: (() => void) | null = null
  if (controller && parentSignal) {
    onParentAbort = () => controller.abort()
    parentSignal.addEventListener('abort', onParentAbort)
  }

  let timer = 0
  const cleanup = () => {
    if (timer) {
      window.clearTimeout(timer)
      timer = 0
    }
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort)
      onParentAbort = null
    }
  }

  const work = Promise.resolve()
    .then(() => factory(controller ? controller.signal : parentSignal))
    .catch(() => fallback)

  const timeoutPromise = new Promise<T>(resolve => {
    timer = window.setTimeout(() => {
      timer = 0
      try { controller?.abort() } catch { /* ignore */ }
      resolve(fallback)
    }, timeoutMs)
  })

  return Promise.race([work, timeoutPromise]).then(
    result => {
      cleanup()
      return result
    },
    () => {
      cleanup()
      return fallback
    }
  )
}

export function App() {
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const screenFocusRef = useRef<Record<string, ScreenFocusState>>({})
  const [state, setState] = useState<AppState>(() => {
    const initial: AppState = {
      authenticated: isAuthenticated(),
      selectedMenuId: 'home',
      menuNavNonce: 0,
      itemId: null,
      itemPreview: null,
      refreshedItem: null,
      seriesId: null,
      focusArea: 'content',
      menuFocusIndex: 0,
      returnToItemId: null,
      returnToSeriesId: null,
      player: null,
      playerPreparing: false,
      playbackError: null,
      searchState: null,
      searchInstance: 0,
      navHistory: [],
      categoryGenreId: null,
      categoryFilters: null,
      categoryFilterNonce: 0,
      bookmarksState: null
    }

    const savedReturnTo = getReturnTo()
    if (savedReturnTo) {
      clearReturnTo()
      if (savedReturnTo.screenFocus) {
        screenFocusRef.current = { ...savedReturnTo.screenFocus }
      }
      return applyReturnTo(initial, savedReturnTo)
    }
    return initial
  })
  const [initializing, setInitializing] = useState(true)
  const [startupNetworkError, setStartupNetworkError] = useState(false)
  const [startupErrorFocus, setStartupErrorFocus] = useState(0)
  const initializingRef = useRef(initializing)
  initializingRef.current = initializing
  const startupNetworkErrorRef = useRef(startupNetworkError)
  startupNetworkErrorRef.current = startupNetworkError
  const startupErrorFocusRef = useRef(startupErrorFocus)
  startupErrorFocusRef.current = startupErrorFocus
  const stateRef = useRef(state)
  stateRef.current = state
  const playInFlightRef = useRef(false)
  const playRequestIdRef = useRef(0)
  const playCancelRef = useRef<(() => void) | null>(null)
  const selectedQualityRef = useRef<string | undefined>(undefined)
  const lastMarkTimeRef = useRef<{ promise: Promise<void>; generation: number; itemId: number } | null>(null)
  const itemRefreshNonceRef = useRef(0)

  const checkAndRefreshToken = useCallback(async () => {
    setInitializing(true)
    setStartupNetworkError(false)
    const generation = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    const tokens = getTokens()
    if (!tokens) {
      if (typeof getAuthSessionGeneration !== 'function' || generation === getAuthSessionGeneration()) {
        setState(prev => ({ ...prev, authenticated: false }))
      }
      setInitializing(false)
      return
    }

    if (Date.now() + TOKEN_CLOCK_SKEW_MS >= tokens.expiresAt) {
      try {
        await forceRefreshTokens(tokens.refresh, generation)
        if (typeof getAuthSessionGeneration !== 'function' || generation === getAuthSessionGeneration()) {
          setState(prev => ({ ...prev, authenticated: true }))
        }
      } catch (err) {
        if (typeof getAuthSessionGeneration !== 'function' || generation === getAuthSessionGeneration()) {
          if (isAuthFailure(err)) {
            clearOwnerSessionData()
            setState(prev => ({ ...prev, authenticated: false }))
          } else {
            setStartupNetworkError(true)
          }
        }
      }
    } else {
      setState(prev => ({ ...prev, authenticated: true }))
    }

    setInitializing(false)
  }, [])

  useEffect(() => {
    void checkAndRefreshToken()
  }, [checkAndRefreshToken])

  const handleResetMirrorOnStartupError = useCallback(() => {
    if (typeof revokeTrustedCustomApiOrigin === 'function') revokeTrustedCustomApiOrigin()
    saveLocalSettings({ apiBaseUrl: undefined })
    if (typeof resetApiBaseState === 'function') resetApiBaseState()
    invalidateCache()
    setStartupErrorFocus(0)
    void checkAndRefreshToken()
  }, [checkAndRefreshToken])

  useEffect(() => {
    if (startupNetworkError) {
      setStartupErrorFocus(0)
    }
  }, [startupNetworkError])

  useEffect(() => {
    const handleStartupErrorKey = (event: KeyboardEvent) => {
      if (!startupNetworkErrorRef.current || initializingRef.current) return
      const key = event.keyCode
      const hasCustomMirror = Boolean(getLocalSettings().apiBaseUrl)
      if (hasCustomMirror && (key === KEY_CODES.UP || key === KEY_CODES.LEFT)) {
        event.preventDefault()
        setStartupErrorFocus(0)
      } else if (hasCustomMirror && (key === KEY_CODES.DOWN || key === KEY_CODES.RIGHT)) {
        event.preventDefault()
        setStartupErrorFocus(1)
      } else if (key === KEY_CODES.ENTER) {
        event.preventDefault()
        if (hasCustomMirror && startupErrorFocusRef.current === 1) {
          handleResetMirrorOnStartupError()
        } else {
          void checkAndRefreshToken()
        }
      } else if (key === KEY_CODES.BACK || key === KEY_CODES.TIZEN_BACK || key === KEY_CODES.BACKSPACE) {
        event.preventDefault()
        platformBack()
      }
    }
    document.addEventListener('keydown', handleStartupErrorKey)
    return () => document.removeEventListener('keydown', handleStartupErrorKey)
  }, [checkAndRefreshToken, handleResetMirrorOnStartupError])

  useEffect(() => {
    if (!state.authenticated) return

    if (typeof flushPendingMarkTime === 'function') {
      void flushPendingMarkTime().catch(() => {})
    }

    registerDevice()
      .catch(err => {
        if (import.meta.env.DEV) console.error('registerDevice failed:', err)
      })
      .then(() => applyPreferredDeviceDefaultsOnce())
      .catch(err => {
        if (import.meta.env.DEV) console.error('applyPreferredDeviceDefaultsOnce failed:', err)
      })
  }, [state.authenticated])

  useEffect(() => {
    if (!state.authenticated) return

    const cached = getContentTypesCache()
    if (cached) return

    getContentTypes()
      .then(types => saveContentTypesCache(types))
      .catch(err => {
        if (import.meta.env.DEV) console.error('getContentTypes failed:', err)
      })
  }, [state.authenticated])

  const handleAuthenticated = useCallback(() => {
    setState(prev => ({ ...prev, authenticated: true }))
  }, [])

  const handleLogout = useCallback(() => {
    playRequestIdRef.current += 1
    playInFlightRef.current = false
    playCancelRef.current?.()
    playCancelRef.current = null
    screenFocusRef.current = {}
    clearOwnerSessionData()
    setState(prev => ({
      ...prev,
      authenticated: false,
      selectedMenuId: 'home',
      menuNavNonce: prev.menuNavNonce + 1,
      itemId: null,
      itemPreview: null,
      refreshedItem: null,
      seriesId: null,
      focusArea: 'content',
      menuFocusIndex: 0,
      returnToItemId: null,
      returnToSeriesId: null,
      player: null,
      playerPreparing: false,
      playbackError: null,
      searchState: null,
      navHistory: [],
      categoryGenreId: null,
      categoryFilters: null,
      categoryFilterNonce: prev.categoryFilterNonce + 1,
      bookmarksState: null
    }))
  }, [])

  useEffect(() => {
    setOnAuthError(handleLogout)
    return () => setOnAuthError(null)
  }, [handleLogout])

  const handleSelectItem = useCallback((itemId: number, preview?: MovieItem) => {
    setState(prev => ({ ...prev, itemId, itemPreview: preview ?? null, refreshedItem: null }))
  }, [])

  const handleBackFromItem = useCallback(() => {
    setState(prev => ({ ...prev, itemId: null, seriesId: null, itemPreview: null, refreshedItem: null }))
  }, [])

  const handleSelectSeries = useCallback((seriesId: number) => {
    setState(prev => ({ ...prev, seriesId, itemId: null, itemPreview: null, refreshedItem: null }))
  }, [])

  const handleBackFromSeries = useCallback(() => {
    setState(prev => ({ ...prev, itemId: prev.seriesId, seriesId: null, itemPreview: null, refreshedItem: null }))
  }, [])

  const handleFocusChange = useCallback((screenId: string, row: number, col: number, itemId?: number | null) => {
    screenFocusRef.current[screenId] = itemId !== undefined
      ? { row, col, itemId }
      : { row, col }
  }, [])

  const handleMenuSelect = useCallback((menuId: string) => {
    if (menuId !== 'search') {
      screenFocusRef.current['search'] = { row: 0, col: 0, itemId: null }
    }
    setState(prev => ({
      ...prev,
      selectedMenuId: menuId,
      menuNavNonce: prev.menuNavNonce + 1,
      menuFocusIndex: getMenuIndexById(menuId),
      focusArea: 'content',
      itemId: null,
      itemPreview: null,
      refreshedItem: null,
      seriesId: null,
      // Drop search/category filters when leaving that section via the menu.
      searchState: menuId === 'search' ? prev.searchState : null,
      navHistory: [],
      bookmarksState: menuId === 'bookmarks' ? prev.bookmarksState : null,
      categoryGenreId: null,
      categoryFilters: null,
      categoryFilterNonce: prev.categoryFilterNonce + 1
    }))
  }, [])

  const handleSelectGenre = useCallback((genreId: number, itemType: string) => {
    const categoryId = ITEM_TYPE_TO_CATEGORY[itemType] || 'movies'
    setState(prev => ({
      ...prev,
      itemId: null,
      itemPreview: null,
      refreshedItem: null,
      seriesId: null,
      selectedMenuId: categoryId,
      menuFocusIndex: getMenuIndexById(categoryId),
      categoryGenreId: genreId,
      categoryFilters: { ...DEFAULT_CATEGORY_FILTERS, genreId },
      categoryFilterNonce: prev.categoryFilterNonce + 1,
      searchState: null,
      navHistory: [],
      focusArea: 'content'
    }))
  }, [])

  const handleCategoryFiltersChange = useCallback((filters: CategoryFilters) => {
    setState(prev => ({
      ...prev,
      categoryFilters: filters,
      categoryGenreId: filters.genreId
    }))
  }, [])

  const handleSearchStateChange = useCallback((searchState: SearchScreenState) => {
    setState(prev => ({ ...prev, searchState }))
  }, [])

  const handleBookmarksStateChange = useCallback((bookmarksState: {
    folderId: number | null
    folderIndex: number
    itemIndex: number
  }) => {
    setState(prev => ({ ...prev, bookmarksState }))
  }, [])

  const pushPersonSearch = useCallback((name: string, field: 'actor' | 'director') => {
    const savedSearchFocus = screenFocusRef.current['search']
      ? { ...screenFocusRef.current['search'] }
      : { row: 0, col: 0, itemId: null }
    screenFocusRef.current['search'] = { row: 0, col: 0, itemId: null }
    setState(prev => {
      const entry: NavHistoryEntry = {
        itemId: prev.itemId,
        itemPreview: prev.itemPreview,
        selectedMenuId: prev.selectedMenuId,
        searchState: prev.searchState,
        searchFocus: prev.selectedMenuId === 'search' ? savedSearchFocus : undefined,
        categoryGenreId: prev.categoryGenreId,
        categoryFilters: prev.categoryFilters
      }
      // Only push when leaving a real screen (item or an earlier search).
      const shouldPush = prev.itemId != null || prev.searchState != null
      return {
        ...prev,
        navHistory: shouldPush ? [...prev.navHistory, entry] : prev.navHistory,
        itemId: null,
        itemPreview: null,
        refreshedItem: null,
        seriesId: null,
        selectedMenuId: 'search',
        menuFocusIndex: getMenuIndexById('search'),
        searchState: { ...DEFAULT_SEARCH_STATE, query: name, field },
        searchInstance: prev.searchInstance + 1,
        categoryGenreId: null,
        categoryFilters: null,
        focusArea: 'content'
      }
    })
  }, [])

  const handleSelectActor = useCallback((name: string) => {
    pushPersonSearch(name, 'actor')
  }, [pushPersonSearch])

  const handleSelectDirector = useCallback((name: string) => {
    pushPersonSearch(name, 'director')
  }, [pushPersonSearch])

  const handleBackFromSearch = useCallback(() => {
    setState(prev => {
      if (prev.navHistory.length === 0) {
        screenFocusRef.current['search'] = { row: 0, col: 0, itemId: null }
        return {
          ...prev,
          selectedMenuId: 'home',
          menuFocusIndex: getMenuIndexById('home'),
          focusArea: 'content',
          itemId: null,
          itemPreview: null,
          refreshedItem: null,
          seriesId: null,
          searchState: null,
          navHistory: [],
          categoryGenreId: null,
          categoryFilters: null
        }
      }

      const navHistory = prev.navHistory.slice(0, -1)
      const target = prev.navHistory[prev.navHistory.length - 1]
      if (target.selectedMenuId === 'search') {
        screenFocusRef.current['search'] = target.searchFocus
          ? { ...target.searchFocus }
          : { row: 0, col: 0, itemId: null }
      }
      return {
        ...prev,
        selectedMenuId: target.selectedMenuId,
        menuFocusIndex: getMenuIndexById(target.selectedMenuId),
        itemId: target.itemId,
        itemPreview: target.itemPreview,
        refreshedItem: null,
        seriesId: null,
        searchState: target.searchState,
        // Remount search when restoring a previous query from the stack.
        searchInstance: target.selectedMenuId === 'search'
          ? prev.searchInstance + 1
          : prev.searchInstance,
        navHistory,
        categoryGenreId: target.categoryGenreId,
        categoryFilters: target.categoryFilters,
        categoryFilterNonce: prev.categoryFilterNonce + 1,
        focusArea: 'content'
      }
    })
  }, [])

  const handleNavigateToMenu = useCallback(() => {
    setState(prev => ({
      ...prev,
      focusArea: 'menu',
      // Land on the current section, not a stale index from an earlier visit.
      menuFocusIndex: getMenuIndexById(prev.selectedMenuId)
    }))
  }, [])

  const handleTimeUpdate = useCallback((time: number, target?: PlaybackProgressTarget) => {
    const floored = Math.floor(time)
    if (!Number.isFinite(floored) || floored <= 0) return
    if (!stateRef.current.authenticated) return
    const currentGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    const player = stateRef.current.player
    if (player?.authGeneration !== undefined && player.authGeneration !== currentGen) return
    const itemId = target ? target.itemId : player?.itemId
    if (!itemId) return
    const authGen = player?.authGeneration ?? currentGen
    const markPromise = markTime({
      id: itemId,
      time: floored,
      video: target ? target.video : (player?.video ?? 1),
      season: target ? target.season : player?.season,
      authGeneration: authGen
    })
    const tracked = { promise: markPromise, generation: authGen, itemId }
    lastMarkTimeRef.current = tracked
    void markPromise.then(
      () => {
        if (lastMarkTimeRef.current === tracked) {
          lastMarkTimeRef.current = null
        }
      },
      err => {
        if (lastMarkTimeRef.current === tracked) {
          lastMarkTimeRef.current = null
        }
        if (import.meta.env.DEV) console.error('markTime failed:', err)
      }
    )
  }, [])

  const handlePlayerQualityChange = useCallback((quality: string) => {
    selectedQualityRef.current = quality
  }, [])

  const handleVodEngineChange = useCallback((engine: PlayerType) => {
    saveLocalSettings({ playerType: engine })
  }, [])

  const handleClosePlayer = useCallback(() => {
    selectedQualityRef.current = undefined
    const closedItemId = stateRef.current.player?.itemId
    const pendingMark = lastMarkTimeRef.current
    const currentGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    if (closedItemId) {
      if (pendingMark && pendingMark.itemId === closedItemId && pendingMark.generation === currentGen) {
        // Invalidate affected watching/history/item caches only after final markTime confirms on the server.
        void pendingMark.promise.then(
          () => {
            if (typeof getAuthSessionGeneration !== 'function' || getAuthSessionGeneration() === currentGen) {
              invalidatePlaybackLists(closedItemId)
            }
          },
          () => {
            // Keep durable pending record queued for retry without overwriting warm cache with stale server data.
          }
        )
      } else {
        invalidatePlaybackLists(closedItemId)
      }
    }
    setState(prev => ({ ...prev, player: null, playerPreparing: false }))
  }, [])

  const handlePlayTrailer = useCallback((
    url: string,
    title: string,
    options?: { files?: VideoFile[]; streamingType?: string }
  ) => {
    const requestId = ++playRequestIdRef.current
    const playAuthGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    // Show the same preparing spinner as VOD so pointer clicks feel acknowledged
    // before the player mounts (trailers have no async prefetch).
    setState(prev => ({ ...prev, playerPreparing: true, playbackError: null, player: null }))
    window.setTimeout(() => {
      if (playRequestIdRef.current !== requestId) return
      if (typeof getAuthSessionGeneration === 'function' && playAuthGen !== getAuthSessionGeneration()) return
      setState(prev => ({
        ...prev,
        playerPreparing: false,
        player: {
          url,
          title,
          audios: [],
          subtitles: [],
          files: options?.files || [],
          ...(options?.streamingType ? { streamingType: options.streamingType } : {}),
          itemId: 0,
          video: 1,
          startTime: 0,
          initialAudioIndex: 0
        }
      }))
    }, 80)
  }, [])

  const handlePlayChannel = useCallback((channel: TVChannel, channels: TVChannel[], index: number) => {
    if (!channel.url) return
    const requestId = ++playRequestIdRef.current
    const playAuthGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    screenFocusRef.current['livetv'] = { row: index, col: 0 }
    setState(prev => ({ ...prev, playerPreparing: true, playbackError: null, player: null }))
    window.setTimeout(() => {
      if (playRequestIdRef.current !== requestId) return
      if (typeof getAuthSessionGeneration === 'function' && playAuthGen !== getAuthSessionGeneration()) return
      setState(prev => ({
        ...prev,
        playerPreparing: false,
        player: {
          url: channel.url!,
          title: channel.title,
          audios: [],
          subtitles: [],
          files: [],
          itemId: 0,
          video: 1,
          startTime: 0,
          initialAudioIndex: 0,
          isLive: true,
          liveChannelId: channel.id,
          liveCurrentTitle: channel.currentTitle,
          liveChannels: channels,
          liveChannelIndex: index
        }
      }))
    }, 80)
  }, [])

  const handleSelectLiveChannel = useCallback((channel: TVChannel, index: number) => {
    screenFocusRef.current['livetv'] = { row: index, col: 0 }
    setState(prev => {
      if (!prev.player || !prev.player.isLive || !channel.url) return prev
      return {
        ...prev,
        player: {
          ...prev.player,
          url: channel.url,
          title: channel.title,
          liveChannelId: channel.id,
          liveCurrentTitle: channel.currentTitle,
          liveChannelIndex: index
        }
      }
    })
  }, [])

  const handleLiveChannelsRefreshed = useCallback((refreshed: TVChannel[]) => {
    if (!refreshed.length) return
    const byId = new Map<number, TVChannel>()
    for (const channel of refreshed) {
      if (channel && typeof channel.id === 'number') {
        byId.set(channel.id, channel)
      }
    }
    if (byId.size === 0) return
    setState(prev => {
      if (!prev.player || !prev.player.isLive || !prev.player.liveChannels) return prev
      let changed = false
      const nextChannels = prev.player.liveChannels.map(existing => {
        const fresh = byId.get(existing.id)
        if (!fresh) return existing
        const nextUrl = fresh.url || existing.url
        const nextTitle = fresh.title || existing.title
        const nextCurrentTitle = fresh.currentTitle !== undefined ? fresh.currentTitle : existing.currentTitle
        const nextLogo = fresh.logo || existing.logo
        if (
          nextUrl === existing.url &&
          nextTitle === existing.title &&
          nextCurrentTitle === existing.currentTitle &&
          nextLogo === existing.logo
        ) {
          return existing
        }
        changed = true
        return {
          ...existing,
          url: nextUrl,
          title: nextTitle,
          currentTitle: nextCurrentTitle,
          logo: nextLogo
        }
      })
      if (!changed) return prev
      const activeFresh = prev.player.liveChannelId !== undefined
        ? byId.get(prev.player.liveChannelId)
        : undefined
      // Update channel list in place WITHOUT mutating prev.player.url so the active stream does not restart (#82).
      return {
        ...prev,
        player: {
          ...prev.player,
          liveChannels: nextChannels,
          ...(activeFresh?.currentTitle !== undefined ? { liveCurrentTitle: activeFresh.currentTitle } : {})
        }
      }
    })
  }, [])

  const handlePlay = useCallback((
    itemId: number,
    season?: number,
    episode?: number,
    options?: { quality?: string; video?: number }
  ): Promise<boolean> => {
    if (playInFlightRef.current) return Promise.resolve(false)
    playInFlightRef.current = true
    const requestId = ++playRequestIdRef.current
    const playAuthGen = typeof getAuthSessionGeneration === 'function' ? getAuthSessionGeneration() : 0
    const localSettings = getLocalSettings()
    setState(prev => ({ ...prev, playerPreparing: true, playbackError: null }))

    let settled = false
    let resolveOutcome!: (started: boolean) => void
    const outcomePromise = new Promise<boolean>(resolve => {
      resolveOutcome = resolve
    })
    const settle = (started: boolean) => {
      if (settled) return
      settled = true
      if (playCancelRef.current === cancel) {
        playCancelRef.current = null
      }
      resolveOutcome(started)
    }
    const playAbort = typeof AbortController !== 'undefined' ? new AbortController() : null
    const cancel = () => {
      try { playAbort?.abort() } catch { /* ignore */ }
      settle(false)
    }
    playCancelRef.current = cancel

    if (localSettings.playerType === 'native' && !isTizen()) {
      const { itemId: currentItemId, seriesId, selectedMenuId } = stateRef.current
      saveReturnTo({ itemId: currentItemId, seriesId, selectedMenuId, screenFocus: { ...screenFocusRef.current } })
      setState(prev => ({
        ...prev,
        returnToItemId: prev.itemId,
        returnToSeriesId: prev.seriesId
      }))
    }

    const isStillCurrent = () => (
      playRequestIdRef.current === requestId &&
      (typeof getAuthSessionGeneration !== 'function' || playAuthGen === getAuthSessionGeneration())
    )

    void (async () => {
      try {
        const preflightDeadline = Date.now() + OPTIONAL_PLAYBACK_PREFLIGHT_TIMEOUT_MS
        // Ensure the service knows this TV client's codec capabilities before
        // requesting playback links, bounded strictly so a hung device-info/POST
        // call never blocks HLS VOD startup (#26).
        if (isTizen()) {
          let defaultsAuthError: unknown = null
          await withOptionalPreflightTimeout(
            () => applyPreferredDeviceDefaultsOnce().catch(err => {
              if (isAuthFailure(err)) {
                defaultsAuthError = err
                return
              }
              if (import.meta.env.DEV) console.warn('applyPreferredDeviceDefaultsOnce preflight failed:', err)
            }),
            TIZEN_DEFAULTS_PREFLIGHT_TIMEOUT_MS,
            undefined,
            playAbort ? playAbort.signal : undefined
          )
          if (defaultsAuthError) throw defaultsAuthError
        }
        if (!isStillCurrent()) { settle(false); return }
        const item = await getItem(itemId)
        if (!isStillCurrent()) { settle(false); return }
        const isSeries = Boolean(item.seasons && item.seasons.length > 0)
        const episodeNeighbors = isSeries
          ? getEpisodeNeighbors(item.seasons, season, episode)
          : { previousEpisode: undefined, nextEpisode: undefined }
        const nextEpisodeMediaId = isSeries && episodeNeighbors.nextEpisode
          ? item.seasons
              ?.find(s => s.number === episodeNeighbors.nextEpisode!.season)
              ?.episodes.find(e => e.number === episodeNeighbors.nextEpisode!.episode)
              ?.id
          : undefined

        let files: VideoFile[] | undefined
        let audios: Audio[] = []
        let subtitles: Subtitle[] = []
        let title = item.title
        let videoNumber = isSeries ? (episode ?? 1) : 1
        let mediaId: number | string | undefined
        let serverWatching: { status?: number; time?: number; updated?: number } | undefined
        let durationForResume: number | undefined

        if (isSeries && season !== undefined && episode !== undefined) {
          const seasonData = item.seasons?.find(s => s.number === season)
          const episodeData = seasonData?.episodes.find(e => e.number === episode)
          if (episodeData) {
            files = episodeData.files
            audios = episodeData.audios || []
            subtitles = episodeData.subtitles || []
            videoNumber = episodeData.number
            mediaId = episodeData.id
            title = `${item.title} - S${season}E${episode}`
            if (episodeData.title) title += ` - ${episodeData.title}`
            serverWatching = episodeData.watching
            durationForResume = episodeData.duration
          }
        } else {
          const requestedVideo = options?.video ?? (!isSeries && episode !== undefined ? episode : undefined)
          const video = requestedVideo !== undefined
            ? findExactVideoByNumber(item.videos, requestedVideo)
            : findVideoByNumber(item.videos, undefined)
          if (requestedVideo !== undefined && !video) {
            // Explicit selected movie version no longer exists after refresh: update the
            // mounted ItemScreen with the fresh item so obsolete version selection resets
            // and the user can explicitly confirm playback of an available version (#29).
            const nextNonce = ++itemRefreshNonceRef.current
            setState(prev => ({
              ...prev,
              itemId,
              refreshedItem: {
                nonce: nextNonce,
                item,
                notice: tRef.current.versionUnavailableNotice
              },
              player: null,
              playerPreparing: false,
              playbackError: null
            }))
            settle(false)
            return
          }
          if (video) {
            files = video.files
            audios = video.audios || []
            subtitles = video.subtitles || []
            videoNumber = video.number || 1
            mediaId = video.id
            serverWatching = video.watching
            durationForResume = video.duration
            const versionName = (video.title || '').trim()
            if (versionName) title = `${item.title} — ${versionName}`
          }
        }

        const cachedDeviceFallback = typeof getCachedDeviceInfo === 'function'
          ? getCachedDeviceInfo()
          : null
        const remainingPreflightMs = Math.max(1000, preflightDeadline - Date.now())

        const [linksResult, progressResult, deviceResult] = await Promise.all([
          mediaId
            ? getMediaLinks(mediaId, playAbort ? { signal: playAbort.signal } : undefined).catch(err => {
                if (import.meta.env.DEV) console.error('getMediaLinks failed:', err)
                return null
              })
            : Promise.resolve(null),
          withOptionalPreflightTimeout(
            signal => getWatchingProgress(
              itemId,
              videoNumber,
              isSeries ? season : undefined,
              { timeoutMs: remainingPreflightMs, signal }
            ),
            remainingPreflightMs,
            null,
            playAbort ? playAbort.signal : undefined
          ),
          withOptionalPreflightTimeout(
            signal => getDeviceInfo({ timeoutMs: remainingPreflightMs, signal }),
            remainingPreflightMs,
            cachedDeviceFallback,
            playAbort ? playAbort.signal : undefined
          )
        ])
        if (!isStillCurrent()) { settle(false); return }

        if (linksResult) {
          if (linksResult.files.length > 0) files = linksResult.files
          if (linksResult.subtitles.length > 0) subtitles = linksResult.subtitles
        }
        const localEntry = typeof getLocalPlaybackProgressEntry === 'function'
          ? getLocalPlaybackProgressEntry(itemId, videoNumber, isSeries ? season : undefined)
          : null
        const localTime = localEntry
          ? localEntry.time
          : getLocalPlaybackProgress(itemId, videoNumber, isSeries ? season : undefined)
        const ownerTag = typeof getCurrentAuthOwnerTag === 'function' ? getCurrentAuthOwnerTag() : ''
        const hasPendingSync = typeof hasDurablePendingMarkTime === 'function'
          ? hasDurablePendingMarkTime(itemId, videoNumber, isSeries ? season : undefined, ownerTag || undefined)
          : false
        const startTime = mergeResumeTime(
          progressResult || serverWatching,
          localTime,
          durationForResume,
          { localUpdatedAt: localEntry?.updatedAt, hasPendingSync }
        )

        const preferredQuality = options?.quality || (localSettings.defaultQuality === 'auto' ? undefined : localSettings.defaultQuality)

        const streamingType: string | undefined = deviceResult?.settings.streamingType
          ?.find(t => t.selected === 1)
          ?.label
          ?.toLowerCase()

        const normalizedStreamingType = streamingType?.trim().toLowerCase()
        const streamSelectionOpts = localSettings.playerType === 'builtin' || isTizen()
          ? {
              preferClassicHls:
                normalizedStreamingType !== 'hls4' &&
                normalizedStreamingType !== 'hls2' &&
                normalizedStreamingType !== 'http'
            }
          : undefined
        const resolvedStream = typeof getStreamUrlWithType === 'function'
          ? getStreamUrlWithType(files || [], preferredQuality, normalizedStreamingType, streamSelectionOpts)
          : (() => {
              const legacyUrl = getStreamUrl(files || [], preferredQuality, normalizedStreamingType, streamSelectionOpts)
              return legacyUrl ? { url: legacyUrl, type: (normalizedStreamingType || 'hls') as 'hls' | 'hls4' | 'hls2' | 'http' } : null
            })()
        let streamUrl = resolvedStream?.url || null
        const resolvedStreamingType = resolvedStream?.type || streamingType
        if (!streamUrl) {
          setState(prev => ({
            ...prev,
            playerPreparing: false,
            playbackError: tRef.current.playerNoStreamUrl
          }))
          settle(false)
          return
        }

        const savedAudio = getSavedAudioPreference(itemId)
        const initialAudioIndex = findAudioIndex(audios, savedAudio)
        if ((__KINOWATCH_TIZEN_BUILD__ || localSettings.playerType === 'builtin' || isTizen()) && initialAudioIndex > 0 && resolvedStreamingType === 'hls') {
          streamUrl = withHlsAudioIndex(streamUrl, initialAudioIndex)
        }

        if (__KINOWATCH_TIZEN_BUILD__ || localSettings.playerType === 'builtin' || isTizen()) {
          const available = getAvailableQualities(files)
          const initialQuality = preferredQuality && available.includes(preferredQuality)
            ? preferredQuality
            : available[0]
          selectedQualityRef.current = initialQuality

          setState(prev => ({
            ...prev,
            refreshedItem: null,
            playerPreparing: false,
            playbackError: null,
            player: {
              url: streamUrl,
              title,
              poster: item.posters?.medium || item.posters?.small || item.posters?.big,
              audios,
              subtitles,
              files: files || [],
              streamingType: resolvedStreamingType,
              initialQuality,
              itemId,
              imdbId: formatImdbId(item.imdb),
              mediaId,
              nextEpisodeMediaId,
              video: videoNumber,
              season: isSeries ? season : undefined,
              episode: isSeries ? episode : videoNumber,
              previousEpisode: episodeNeighbors.previousEpisode,
              nextEpisode: episodeNeighbors.nextEpisode,
              seasonsSummary: isSeries ? buildSeasonsSummary(item.seasons) : buildVideosSummary(item.videos),
              startTime,
              initialAudioIndex,
              authGeneration: playAuthGen
            }
          }))
          settle(true)
        } else {
          setState(prev => (prev.refreshedItem ? { ...prev, refreshedItem: null } : prev))
          await launchNativePlayer({
            fullPath: streamUrl,
            fileName: title,
            thumbnail: item.posters?.wide || item.posters?.medium,
            lastPlayPosition: startTime > 0 ? startTime : -1
          })
          settle(true)
        }
      } catch (err) {
        if (!isStillCurrent()) { settle(false); return }
        const rawMessage = err instanceof Error ? err.message.trim() : ''
        const safeDetail = rawMessage && !/https?:\/\//i.test(rawMessage) ? rawMessage : ''
        const message = safeDetail
          ? `${tRef.current.playbackStartFailed}: ${safeDetail}`
          : tRef.current.playbackStartFailed
        setState(prev => ({
          ...prev,
          playerPreparing: false,
          playbackError: message
        }))
        settle(false)
      } finally {
        if (playRequestIdRef.current === requestId) {
          playInFlightRef.current = false
          setState(prev => (prev.playerPreparing ? { ...prev, playerPreparing: false } : prev))
        }
        settle(false)
      }
    })()

    return outcomePromise
  }, [])

  useEffect(() => {
    if (!state.playbackError) return
    const timer = window.setTimeout(() => {
      setState(prev => (prev.playbackError ? { ...prev, playbackError: null } : prev))
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [state.playbackError])

  useEffect(() => {
    const handleOverlayKey = (event: KeyboardEvent) => {
      const key = event.keyCode
      if (stateRef.current.playerPreparing) {
        if (
          key === KEY_CODES.BACK ||
          key === KEY_CODES.TIZEN_BACK ||
          key === KEY_CODES.BACKSPACE
        ) {
          playRequestIdRef.current += 1
          playInFlightRef.current = false
          playCancelRef.current?.()
          playCancelRef.current = null
          setState(prev => (prev.playerPreparing ? { ...prev, playerPreparing: false } : prev))
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (!stateRef.current.playbackError) return
      if (
        key === KEY_CODES.ENTER ||
        key === KEY_CODES.BACK ||
        key === KEY_CODES.TIZEN_BACK ||
        key === KEY_CODES.BACKSPACE
      ) {
        setState(prev => (prev.playbackError ? { ...prev, playbackError: null } : prev))
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    document.addEventListener('keydown', handleOverlayKey, true)
    return () => document.removeEventListener('keydown', handleOverlayKey, true)
  }, [])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (stateRef.current.authenticated && typeof flushPendingMarkTime === 'function') {
          void flushPendingMarkTime().catch(() => {})
        }
        const savedReturnTo = getReturnTo()
        if (savedReturnTo) {
          clearReturnTo()
          if (savedReturnTo.screenFocus) {
            screenFocusRef.current = { ...savedReturnTo.screenFocus }
          }
        }
        setState(prev => {
          if (savedReturnTo) {
            return applyReturnTo(prev, savedReturnTo)
          }
          if (prev.returnToItemId !== null || prev.returnToSeriesId !== null) {
            return {
              ...prev,
              itemId: prev.returnToItemId,
              seriesId: prev.returnToSeriesId,
              returnToItemId: null,
              returnToSeriesId: null
            }
          }
          return prev
        })
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [])

  useEffect(() => {
    const syncMenuFocus = () => {
      setState(prev => {
        const maxIndex = Math.max(0, getVisibleMenuCount() - 1)
        const nextIndex = prev.focusArea === 'menu'
          ? Math.min(prev.menuFocusIndex, maxIndex)
          : getMenuIndexById(prev.selectedMenuId)
        if (nextIndex === prev.menuFocusIndex) return prev
        return { ...prev, menuFocusIndex: nextIndex }
      })
    }
    window.addEventListener('kpuppy-settings-changed', syncMenuFocus)
    return () => window.removeEventListener('kpuppy-settings-changed', syncMenuFocus)
  }, [])

  useEffect(() => {
    if (!state.authenticated || state.player || state.playerPreparing || state.playbackError) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (state.focusArea === 'menu') {
        switch (event.keyCode) {
          case KEY_CODES.UP:
            setState(prev => ({
              ...prev,
              menuFocusIndex: Math.max(0, prev.menuFocusIndex - 1)
            }))
            event.preventDefault()
            break

          case KEY_CODES.DOWN:
            setState(prev => ({
              ...prev,
              menuFocusIndex: Math.min(Math.max(0, getVisibleMenuCount() - 1), prev.menuFocusIndex + 1)
            }))
            event.preventDefault()
            break

          case KEY_CODES.RIGHT:
            setState(prev => ({ ...prev, focusArea: 'content' }))
            event.preventDefault()
            break

          case KEY_CODES.ENTER: {
            const menuId = getMenuIdByIndex(state.menuFocusIndex)
            if (menuId) {
              handleMenuSelect(menuId)
            }
            event.preventDefault()
            break
          }

          case KEY_CODES.BACK:
          case KEY_CODES.TIZEN_BACK:
            if (state.seriesId) {
              handleBackFromSeries()
            } else if (state.itemId) {
              handleBackFromItem()
            } else {
              platformBack()
            }
            event.preventDefault()
            break
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [state.authenticated, state.player, state.playerPreparing, state.playbackError, state.focusArea, state.menuFocusIndex, state.itemId, state.seriesId, handleMenuSelect, handleBackFromItem, handleBackFromSeries])

  if (initializing) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        background: '#141414'
      }}>
        <div style={{
          width: '48px',
          height: '48px',
          border: '4px solid #333',
          borderTopColor: '#e50914',
          borderRadius: '50%',
          animation: 'spin 1s linear infinite'
        }} />
        <style>{`
          @keyframes spin {
            to { transform: rotate(360deg); }
          }
        `}</style>
      </div>
    )
  }

  if (startupNetworkError) {
    const hasCustomMirror = Boolean(getLocalSettings().apiBaseUrl)
    return (
      <div class="startup-error-screen" role="alert">
        <div class="startup-error-message">{t.startupNetworkError}</div>
        <div class="startup-error-hint">{t.playerRetryOrBack}</div>
        <div class="startup-error-actions">
          <button
            type="button"
            class={`startup-error-retry${startupErrorFocus === 0 ? ' focused' : ''}`}
            onMouseEnter={() => setStartupErrorFocus(0)}
            onClick={() => { void checkAndRefreshToken() }}
          >
            {t.retry}
          </button>
          {hasCustomMirror && (
            <button
              type="button"
              class={`startup-error-reset-mirror${startupErrorFocus === 1 ? ' focused' : ''}`}
              onMouseEnter={() => setStartupErrorFocus(1)}
              onClick={handleResetMirrorOnStartupError}
            >
              {t.apiMirrorReset}
            </button>
          )}
        </div>
      </div>
    )
  }

  if (!state.authenticated) {
    return (
      <ErrorBoundary>
        <AuthScreen onAuthenticated={handleAuthenticated} />
      </ErrorBoundary>
    )
  }

  const PlaybackScreen = (__KINOWATCH_TIZEN_BUILD__ || isTizen()) ? SamsungPlaybackScreen : PlayerScreen

  const playbackErrorToast = state.playbackError ? (
    <div
      class="playback-error-toast"
      role="alert"
      onClick={() => setState(prev => ({ ...prev, playbackError: null }))}
    >
      <div class="playback-error-text">{state.playbackError}</div>
    </div>
  ) : null

  if (state.player) {
    const useTizenLive = (__KINOWATCH_TIZEN_BUILD__ || isTizen()) && Boolean(state.player.isLive)
    return (
      <>
        <ErrorBoundary
          onBack={handleClosePlayer}
          onRetry={handleClosePlayer}
          retryLabel={t.exitPlayer}
          resetKey={`${state.player.url}:${state.player.itemId}:${state.player.season ?? ''}:${state.player.episode ?? ''}`}
        >
          {useTizenLive ? (
            <SamsungLivePlayerScreen
              url={state.player.url}
              title={state.player.title}
              channelId={state.player.liveChannelId}
              currentTitle={state.player.liveCurrentTitle}
              channels={state.player.liveChannels}
              channelIndex={state.player.liveChannelIndex}
              onSelectChannel={handleSelectLiveChannel}
              onChannelsRefreshed={handleLiveChannelsRefreshed}
              onBack={handleClosePlayer}
            />
          ) : (
            <PlaybackScreen
              url={state.player.url}
              title={state.player.title}
              poster={state.player.poster}
              audios={state.player.audios}
              subtitles={state.player.subtitles}
              files={state.player.files}
              streamingType={state.player.streamingType}
              initialQuality={state.player.initialQuality}
              vodEngine={getLocalSettings().playerType}
              onVodEngineChange={handleVodEngineChange}
              onQualityChange={handlePlayerQualityChange}
              startTime={state.player.startTime}
              initialAudioIndex={state.player.initialAudioIndex}
              itemId={state.player.itemId}
              imdbId={state.player.imdbId}
              mediaId={state.player.mediaId}
              nextEpisodeMediaId={state.player.nextEpisodeMediaId}
              isLive={state.player.isLive}
              liveChannelId={state.player.liveChannelId}
              liveCurrentTitle={state.player.liveCurrentTitle}
              liveChannels={state.player.liveChannels}
              liveChannelIndex={state.player.liveChannelIndex}
              onSelectLiveChannel={handleSelectLiveChannel}
              previousEpisode={state.player.previousEpisode}
              nextEpisode={state.player.nextEpisode}
              season={state.player.season}
              episode={state.player.episode}
              seasonsSummary={state.player.seasonsSummary}
              onPlayPreviousEpisode={state.player.previousEpisode ? () => {
                const player = stateRef.current.player
                const target = player?.previousEpisode
                if (player && target) {
                  return handlePlay(player.itemId, target.season, target.episode, { quality: selectedQualityRef.current || player.initialQuality })
                }
                return Promise.resolve(false)
              } : undefined}
              onPlayNextEpisode={state.player.nextEpisode ? () => {
                const player = stateRef.current.player
                const target = player?.nextEpisode
                if (player && target) {
                  return handlePlay(player.itemId, target.season, target.episode, { quality: selectedQualityRef.current || player.initialQuality })
                }
                return Promise.resolve(false)
              } : undefined}
              onPlayEpisode={state.player.seasonsSummary?.length ? (targetSeason, targetEpisode) => {
                const player = stateRef.current.player
                if (player) {
                  return handlePlay(player.itemId, targetSeason, targetEpisode, { quality: selectedQualityRef.current || player.initialQuality })
                }
                return Promise.resolve(false)
              } : undefined}
              onBack={handleClosePlayer}
              onTimeUpdate={handleTimeUpdate}
            />
          )}
        </ErrorBoundary>
        {state.playerPreparing && (
          <div class="player-preparing-overlay" role="status" aria-live="polite">
            <LoadingState size="lg" message={t.loading} className="loading-container-fullheight" />
          </div>
        )}
        {playbackErrorToast}
      </>
    )
  }

  const inputBlocked = state.playerPreparing || Boolean(state.playbackError)
  const isContentActive = state.focusArea === 'content' && !inputBlocked
  const isMenuFocused = state.focusArea === 'menu' && !inputBlocked
  const overlayOpen = Boolean(state.itemId || state.seriesId)
  const baseActive = isContentActive && !overlayOpen

  const renderBaseScreen = () => {
    switch (state.selectedMenuId) {
      case 'home': {
        const homeFocus = screenFocusRef.current['home'] || { row: 0, col: 0 }
        return (
          <MainScreen
            onBack={handleNavigateToMenu}
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
            initialFocusRow={homeFocus.row}
            initialFocusCol={homeFocus.col}
            onFocusChange={(row, col) => handleFocusChange('home', row, col)}
          />
        )
      }
      case 'search': {
        const searchFocus = screenFocusRef.current['search'] || { row: 0, col: 0, itemId: null }
        return (
          <SearchScreen
            key={`search-${state.searchInstance}`}
            onBack={handleBackFromSearch}
            exitDirectlyOnBack={state.navHistory.length > 0}
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
            initialState={state.searchState}
            initialFocusIndex={searchFocus.row}
            initialFocusItemId={searchFocus.itemId ?? null}
            onStateChange={handleSearchStateChange}
            onFocusChange={(index, itemId) => handleFocusChange('search', index, 0, itemId ?? null)}
          />
        )
      }
      case 'settings':
        return (
          <SettingsScreen
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
          />
        )
      case 'user':
        return (
          <UserScreen
            onNavigateToMenu={handleNavigateToMenu}
            onLogout={handleLogout}
            isActive={baseActive}
          />
        )
      case 'bookmarks':
        return (
          <BookmarksScreen
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
            initialFolderId={state.bookmarksState?.folderId ?? null}
            initialFolderIndex={state.bookmarksState?.folderIndex ?? 0}
            initialItemIndex={state.bookmarksState?.itemIndex ?? 0}
            onStateChange={handleBookmarksStateChange}
          />
        )
      case 'collections':
        return (
          <CollectionsScreen
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
          />
        )
      case 'history':
        return (
          <HistoryScreen
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
          />
        )
      case 'watching':
        return (
          <NewEpisodesScreen
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
          />
        )
      case 'livetv': {
        const livetvFocus = screenFocusRef.current['livetv'] || { row: 0, col: 0 }
        return (
          <LiveTVScreen
            onNavigateToMenu={handleNavigateToMenu}
            onPlayChannel={handlePlayChannel}
            isActive={baseActive}
            initialFocusIndex={livetvFocus.row}
            onFocusChange={(index) => handleFocusChange('livetv', index, 0)}
          />
        )
      }
      default: {
        const titleKey = CATEGORY_TITLE_KEYS[state.selectedMenuId]
        const title = titleKey ? t[titleKey] : state.selectedMenuId
        const categoryFocus = screenFocusRef.current[state.selectedMenuId] || { row: 0, col: 0 }
        return (
          <CategoryScreen
            key={state.selectedMenuId}
            categoryId={state.selectedMenuId}
            title={title}
            onSelectItem={handleSelectItem}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={baseActive}
            initialFocusIndex={categoryFocus.row}
            onFocusChange={(index) => handleFocusChange(state.selectedMenuId, index, 0)}
            initialGenreId={state.categoryGenreId}
            initialFilters={state.categoryFilters}
            externalFilterNonce={state.categoryFilterNonce}
            onFiltersChange={handleCategoryFiltersChange}
          />
        )
      }
    }
  }

  const renderOverlay = () => {
    if (state.seriesId) {
      return (
        <div class="screen-overlay">
          <SeasonsScreen
            itemId={state.seriesId}
            onBack={handleBackFromSeries}
            onPlay={handlePlay}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={isContentActive}
          />
        </div>
      )
    }

    if (state.itemId) {
      return (
        <div class="screen-overlay">
          <ItemScreen
            key={state.itemId}
            itemId={state.itemId}
            preview={state.itemPreview}
            refreshedItem={state.refreshedItem}
            onBack={handleBackFromItem}
            onPlay={handlePlay}
            onPlayTrailer={handlePlayTrailer}
            onSelectSeries={handleSelectSeries}
            onSelectItem={handleSelectItem}
            onSelectGenre={handleSelectGenre}
            onSelectActor={handleSelectActor}
            onSelectDirector={handleSelectDirector}
            onNavigateToMenu={handleNavigateToMenu}
            isActive={isContentActive}
          />
        </div>
      )
    }

    return null
  }

  return (
    <>
      <ScreenManager
        selectedMenuId={state.selectedMenuId}
        menuFocusIndex={state.menuFocusIndex}
        isMenuFocused={isMenuFocused}
        onMenuSelect={handleMenuSelect}
        onNavigateToMenu={handleNavigateToMenu}
        resetKey={`${state.selectedMenuId}:${state.menuNavNonce}:${state.itemId ?? ''}:${state.seriesId ?? ''}:${state.searchInstance}:${state.categoryFilterNonce}`}
      >
        <div class="screen-stack">
          <div
            class={`screen-base${overlayOpen ? ' is-hidden' : ''}`}
            aria-hidden={overlayOpen}
          >
            {renderBaseScreen()}
          </div>
          {renderOverlay()}
        </div>
      </ScreenManager>
      {state.playerPreparing && (
        <div class="player-preparing-overlay" role="status" aria-live="polite">
          <LoadingState size="lg" message={t.loading} className="loading-container-fullheight" />
        </div>
      )}
      {playbackErrorToast}
      {import.meta.env.DEV && <RemoteDebugOverlay />}
    </>
  )
}
