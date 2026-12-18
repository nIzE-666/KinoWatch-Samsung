import { useEffect, useLayoutEffect, useCallback, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import {
  getItem,
  runWithRequestSignal,
  getMediaLinks,
  getSimilarItems,
  getBookmarkFolders,
  getItemFolders,
  addToBookmark,
  removeFromBookmark,
  toggleWatchlist,
  isItemInWatchlist,
  getItemComments,
  voteItem,
  getItemTrailer,
  ItemDetails as ItemDetailsType,
  ItemTrailer,
  ItemComment,
  MovieItem,
  BookmarkFolder,
  VideoFile,
  Subtitle
} from '../api/kinopub'
import { getLocalSettings } from '../storage'
import { useDecodedImage, useEventListener, useKeyboardNavigation, useWheelScroll, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { LoadingState, LoadingSpinner } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import { ItemDetails } from '../components/ItemDetails'
import { SimilarItems } from '../components/SimilarItems'
import { FolderDialog } from '../components/FolderDialog'
import { countPlayableEpisodes, getContinueAction, pickRandomEpisode, type EpisodeNavigationTarget } from '../utils/episodes'
import { formatShortIsoDate, formatUnixDate } from '../utils/formatDate'
import { formatImdbId } from '../utils/imdb'
import { fetchTvMazeSchedule, findNextUpcomingEpisode, getMsUntilNextLocalMidnight, type TvMazeEpisode } from '../api/tvmaze'
import { findVideoByNumber, hasVideoVersions, pickDefaultVideo, videoVersionLabel } from '../utils/videoVersions'
import { getAvailableQualities } from '../webos/player'
import thumbUpIcon from '../assets/thumb-up.svg'
import '../styles/item.css'

interface PlayOptions {
  quality?: string
  video?: number
}

interface ItemScreenProps {
  itemId: number
  preview?: MovieItem | null
  refreshedItem?: {
    nonce: number
    item: ItemDetailsType
    notice?: string
  } | null
  onBack: () => void
  onPlay: (itemId: number, season?: number, episode?: number, options?: PlayOptions) => void
  onPlayTrailer: (url: string, title: string, options?: { files?: VideoFile[]; streamingType?: string }) => void
  onSelectSeries: (seriesId: number) => void
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onSelectGenre?: (genreId: number, itemType: string) => void
  onSelectActor?: (name: string) => void
  onSelectDirector?: (name: string) => void
  onNavigateToMenu: () => void
  isActive: boolean
}

type FocusArea =
  | 'retry'
  | 'play'
  | 'version'
  | 'versionSelect'
  | 'seasons'
  | 'randomEpisode'
  | 'watching'
  | 'watchlist'
  | 'trailer'
  | 'comments'
  | 'voteUp'
  | 'voteDown'
  | 'qualitySelect'
  | 'genres'
  | 'directors'
  | 'details'
  | 'cast'
  | 'similar'

/** Draw the poster cover-cropped onto a screen-sized canvas (replaces
 * `object-fit: cover; object-position: center 18%` on the old <img>). */
function drawBannerCover(canvas: HTMLCanvasElement, image: HTMLImageElement): void {
  const width = canvas.clientWidth || 1920
  const height = canvas.clientHeight || 1080
  canvas.width = width
  canvas.height = height
  const iw = image.naturalWidth
  const ih = image.naturalHeight
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = canvas.getContext('2d')
  } catch {
    return
  }
  if (!ctx || !iw || !ih) return
  const scale = Math.max(width / iw, height / ih)
  const sourceWidth = width / scale
  const sourceHeight = height / scale
  const sourceX = (iw - sourceWidth) / 2
  const sourceY = (ih - sourceHeight) * 0.18
  ctx.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height)
}

interface ItemScreenState {
  item: ItemDetailsType | null
  loading: boolean
  error: string | null
  focusArea: FocusArea
  selectedQuality: string | null
  selectedVideoNumber: number
  dropdownFocusIndex: number
  similarItems: MovieItem[]
  similarFocusIndex: number
  metaFocusIndex: number
  watchlistLoading: boolean
  showFolderDialog: boolean
  folderDialogError: string | null
  folders: BookmarkFolder[]
  itemFolderIds: number[]
  folderFocusIndex: number
  isWatching: boolean
  watchingToggleLoading: boolean
  detailsExpanded: boolean
}

type ItemScreenAction =
  | { type: 'LOAD_START' }
  | { type: 'LOAD_SUCCESS'; item: ItemDetailsType; focusArea: FocusArea; selectedQuality: string | null; selectedVideoNumber: number }
  | { type: 'REFRESH_ITEM'; item: ItemDetailsType; preferredQuality: string }
  | { type: 'UPDATE_MEDIA'; itemId: number; mediaId: number | string; files: VideoFile[]; subtitles: Subtitle[]; preferredQuality: string }
  | { type: 'LOAD_ERROR'; error: string }
  | { type: 'SET_SIMILAR_ITEMS'; items: MovieItem[] }
  | { type: 'SET_IS_WATCHING'; value: boolean }
  | { type: 'SET_FOCUS_AREA'; area: FocusArea }
  | { type: 'SET_SELECTED_QUALITY'; quality: string }
  | { type: 'SET_SELECTED_VIDEO'; videoNumber: number; quality: string | null }
  | { type: 'SET_DROPDOWN_FOCUS_INDEX'; index: number }
  | { type: 'SET_SIMILAR_FOCUS_INDEX'; index: number }
  | { type: 'SET_META_FOCUS_INDEX'; index: number }
  | { type: 'SET_FOLDER_FOCUS_INDEX'; index: number }
  | { type: 'OPEN_FOLDER_DIALOG'; folders: BookmarkFolder[]; itemFolderIds: number[]; error?: string | null }
  | { type: 'TOGGLE_FOLDER_RESULT'; folderId: number; added: boolean }
  | { type: 'CLOSE_FOLDER_DIALOG' }
  | { type: 'SET_WATCHLIST_LOADING'; value: boolean }
  | { type: 'SET_WATCHING_TOGGLE_LOADING'; value: boolean }
  | { type: 'TOGGLE_WATCHING' }
  | { type: 'OPEN_DETAILS'; focusArea: FocusArea }
  | { type: 'CLOSE_DETAILS'; focusArea: FocusArea }

const initialState: ItemScreenState = {
  item: null,
  loading: true,
  error: null,
  focusArea: 'play',
  selectedQuality: null,
  selectedVideoNumber: 1,
  dropdownFocusIndex: 0,
  similarItems: [],
  similarFocusIndex: 0,
  metaFocusIndex: 0,
  watchlistLoading: false,
  showFolderDialog: false,
  folderDialogError: null,
  folders: [],
  itemFolderIds: [],
  folderFocusIndex: 0,
  isWatching: false,
  watchingToggleLoading: false,
  detailsExpanded: false,
}

function patchItemMediaById(
  item: ItemDetailsType,
  mediaId: number | string,
  files: VideoFile[],
  subtitles: Subtitle[]
): { item: ItemDetailsType; patchedFiles: VideoFile[] | undefined } {
  let patchedFiles: VideoFile[] | undefined
  if (item.videos?.length) {
    let matched = false
    const nextVideos = item.videos.map(video => {
      if (video.id !== mediaId) return video
      matched = true
      const nextFiles = files.length > 0 ? files : video.files
      patchedFiles = nextFiles
      return {
        ...video,
        files: nextFiles,
        subtitles: subtitles.length > 0 ? subtitles : video.subtitles
      }
    })
    if (matched) {
      return { item: { ...item, videos: nextVideos }, patchedFiles }
    }
  }
  if (item.seasons?.length) {
    let matched = false
    const nextSeasons = item.seasons.map(season => {
      let seasonMatched = false
      const nextEpisodes = season.episodes.map(ep => {
        if (ep.id !== mediaId) return ep
        matched = true
        seasonMatched = true
        const nextFiles = files.length > 0 ? files : ep.files
        patchedFiles = nextFiles
        return {
          ...ep,
          files: nextFiles,
          subtitles: subtitles.length > 0 ? subtitles : ep.subtitles
        }
      })
      return seasonMatched ? { ...season, episodes: nextEpisodes } : season
    })
    if (matched) {
      return { item: { ...item, seasons: nextSeasons }, patchedFiles }
    }
  }
  return { item, patchedFiles: undefined }
}

function isMediaIdCurrentlySelected(item: ItemDetailsType, selectedVideoNumber: number, mediaId: number | string): boolean {
  if (item.seasons && item.seasons.length > 0) {
    const cont = getContinueAction(item.seasons)
    const activeEp = cont && (cont.kind === 'start' || cont.kind === 'continue')
      ? item.seasons.find(s => s.number === cont.season)?.episodes.find(e => e.number === cont.episode)
      : item.seasons[0]?.episodes?.[0]
    return activeEp?.id === mediaId
  }
  const activeVideo = findVideoByNumber(item.videos, selectedVideoNumber) || item.videos?.[0]
  return activeVideo?.id === mediaId
}

function itemScreenReducer(state: ItemScreenState, action: ItemScreenAction): ItemScreenState {
  switch (action.type) {
    case 'LOAD_START':
      return { ...initialState, loading: true }
    case 'LOAD_SUCCESS':
      return {
        ...state,
        loading: false,
        error: null,
        item: action.item,
        focusArea: action.focusArea,
        selectedQuality: action.selectedQuality,
        selectedVideoNumber: action.selectedVideoNumber
      }
    case 'REFRESH_ITEM': {
      const prevVideosById = new Map<number | string, NonNullable<ItemDetailsType['videos']>[number]>()
      if (state.item?.id === action.item.id && state.item.videos?.length) {
        for (const v of state.item.videos) {
          if (v.id !== undefined) prevVideosById.set(v.id, v)
        }
      }
      const mergedVideos = action.item.videos?.map(v => {
        const prev = v.id !== undefined ? prevVideosById.get(v.id) : undefined
        if (!prev) return v
        return {
          ...v,
          files: (v.files?.length ?? 0) > 0 ? v.files : prev.files,
          subtitles: (v.subtitles?.length ?? 0) > 0 ? v.subtitles : prev.subtitles
        }
      })
      const mergedItem: ItemDetailsType = mergedVideos
        ? { ...action.item, videos: mergedVideos }
        : action.item
      const hasSeries = Boolean(mergedItem.seasons && mergedItem.seasons.length > 0)
      const defaultVideo = hasSeries ? undefined : (pickDefaultVideo(mergedItem.videos) || mergedItem.videos?.[0])
      const available = getAvailableQualities(defaultVideo?.files)
      let nextQuality: string | null = null
      if (action.preferredQuality !== 'auto' && available.includes(action.preferredQuality)) {
        nextQuality = action.preferredQuality
      } else if (available.length > 0) {
        nextQuality = available[0]
      }
      return {
        ...state,
        loading: false,
        error: null,
        item: mergedItem,
        focusArea: 'play',
        selectedVideoNumber: defaultVideo?.number || 1,
        selectedQuality: nextQuality,
        dropdownFocusIndex: 0
      }
    }
    case 'UPDATE_MEDIA': {
      if (!state.item || state.item.id !== action.itemId) return state
      const { item: nextItem, patchedFiles } = patchItemMediaById(
        state.item,
        action.mediaId,
        action.files,
        action.subtitles
      )
      if (!patchedFiles) return state
      let nextQuality = state.selectedQuality
      if (isMediaIdCurrentlySelected(nextItem, state.selectedVideoNumber, action.mediaId)) {
        const available = getAvailableQualities(patchedFiles)
        if (nextQuality && available.includes(nextQuality)) {
          // Keep verified existing selection.
        } else if (action.preferredQuality !== 'auto' && available.includes(action.preferredQuality)) {
          nextQuality = action.preferredQuality
        } else if (available.length > 0) {
          nextQuality = available[0]
        } else {
          nextQuality = null
        }
      }
      return {
        ...state,
        item: nextItem,
        selectedQuality: nextQuality
      }
    }
    case 'LOAD_ERROR':
      return {
        ...state,
        loading: false,
        error: action.error,
        focusArea: state.item ? state.focusArea : 'retry'
      }
    case 'SET_SIMILAR_ITEMS':
      return { ...state, similarItems: action.items }
    case 'SET_IS_WATCHING':
      return { ...state, isWatching: action.value }
    case 'SET_FOCUS_AREA':
      return { ...state, focusArea: action.area }
    case 'SET_SELECTED_QUALITY':
      return { ...state, selectedQuality: action.quality }
    case 'SET_SELECTED_VIDEO':
      return { ...state, selectedVideoNumber: action.videoNumber, selectedQuality: action.quality }
    case 'SET_DROPDOWN_FOCUS_INDEX':
      return { ...state, dropdownFocusIndex: action.index }
    case 'SET_SIMILAR_FOCUS_INDEX':
      return { ...state, similarFocusIndex: action.index }
    case 'SET_META_FOCUS_INDEX':
      return { ...state, metaFocusIndex: action.index }
    case 'SET_FOLDER_FOCUS_INDEX':
      return { ...state, folderFocusIndex: action.index }
    case 'OPEN_FOLDER_DIALOG':
      return {
        ...state,
        showFolderDialog: true,
        folderDialogError: action.error ?? null,
        folders: action.folders,
        itemFolderIds: action.itemFolderIds,
        folderFocusIndex: 0,
        watchlistLoading: false
      }
    case 'TOGGLE_FOLDER_RESULT':
      return {
        ...state,
        folders: state.folders.map(f => (
          f.id === action.folderId
            ? { ...f, count: action.added ? f.count + 1 : Math.max(0, f.count - 1) }
            : f
        )),
        itemFolderIds: action.added
          ? (state.itemFolderIds.includes(action.folderId) ? state.itemFolderIds : [...state.itemFolderIds, action.folderId])
          : state.itemFolderIds.filter(id => id !== action.folderId),
        watchlistLoading: false
      }
    case 'CLOSE_FOLDER_DIALOG':
      return { ...state, showFolderDialog: false, folderDialogError: null, watchlistLoading: false }
    case 'SET_WATCHLIST_LOADING':
      return { ...state, watchlistLoading: action.value }
    case 'SET_WATCHING_TOGGLE_LOADING':
      return { ...state, watchingToggleLoading: action.value }
    case 'TOGGLE_WATCHING':
      return { ...state, isWatching: !state.isWatching, watchingToggleLoading: false }
    case 'OPEN_DETAILS':
      return { ...state, detailsExpanded: true, focusArea: action.focusArea }
    case 'CLOSE_DETAILS':
      return { ...state, detailsExpanded: false, focusArea: action.focusArea }
    default:
      return state
  }
}

export function ItemScreen({ itemId, preview = null, refreshedItem = null, onBack, onPlay, onPlayTrailer, onSelectSeries, onSelectItem, onSelectGenre, onSelectActor, onSelectDirector, onNavigateToMenu, isActive }: ItemScreenProps) {
  const { t, language } = useI18n()
  const [state, dispatch] = useReducer(itemScreenReducer, initialState)
  const { item, loading, error, focusArea, selectedQuality, selectedVideoNumber, dropdownFocusIndex, similarItems, similarFocusIndex, metaFocusIndex, watchlistLoading, showFolderDialog, folderDialogError, folders, itemFolderIds, folderFocusIndex, isWatching, watchingToggleLoading, detailsExpanded } = state
  const [loadRetryToken, setLoadRetryToken] = useState(0)
  const [showActorPortraits, setShowActorPortraits] = useState<boolean>(() => getLocalSettings().showActorPortraits !== false)
  const [showEpisodeSchedule, setShowEpisodeSchedule] = useState<boolean>(() => getLocalSettings().showEpisodeSchedule !== false)
  const [scheduleEpisodes, setScheduleEpisodes] = useState<TvMazeEpisode[]>([])
  const [scheduleDayTick, setScheduleDayTick] = useState(0)
  const nextUpcomingEpisode = useMemo(() => {
    void scheduleDayTick
    return scheduleEpisodes.length > 0 ? findNextUpcomingEpisode(scheduleEpisodes) : null
  }, [scheduleEpisodes, scheduleDayTick])
  const [fallbackTrailer, setFallbackTrailer] = useState<ItemTrailer | null>(null)
  const [showCommentsModal, setShowCommentsModal] = useState(false)
  const [comments, setComments] = useState<ItemComment[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [commentsError, setCommentsError] = useState<string | null>(null)
  const [voteLoading, setVoteLoading] = useState(false)
  const [userVote, setUserVote] = useState<'up' | 'down' | null>(null)
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null)
  const screenRootRef = useRef<HTMLDivElement>(null)
  const summarySectionRef = useRef<HTMLElement>(null)
  const detailsPageRef = useRef<HTMLElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const commentsModalRef = useRef<HTMLDivElement>(null)
  const commentsListRef = useRef<HTMLDivElement>(null)
  const bannerCanvasRef = useRef<HTMLCanvasElement>(null)
  const similarFetchedForRef = useRef<number | null>(null)
  const lastRandomEpisodeRef = useRef<EpisodeNavigationTarget | null>(null)
  const commentsRequestSeqRef = useRef(0)
  const loadSeqRef = useRef(0)
  const lastAppliedRefreshNonceRef = useRef(0)
  const actionGenRef = useRef(0)
  const folderDialogOpenGenRef = useRef(0)
  const wasFolderDialogOpenRef = useRef(false)
  const activeItemIdRef = useRef(itemId)
  activeItemIdRef.current = itemId
  const mountedRef = useRef(true)
  const feedbackTimerRef = useRef(0)

  useEffect(() => {
    const syncSettings = () => {
      const next = getLocalSettings()
      setShowActorPortraits(next.showActorPortraits !== false)
      setShowEpisodeSchedule(next.showEpisodeSchedule !== false)
    }
    window.addEventListener('kpuppy-settings-changed', syncSettings)
    return () => window.removeEventListener('kpuppy-settings-changed', syncSettings)
  }, [])

  const showFeedback = useCallback((message: string) => {
    window.clearTimeout(feedbackTimerRef.current)
    setFeedbackNotice(message)
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = 0
      setFeedbackNotice(null)
    }, 3500)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      window.clearTimeout(feedbackTimerRef.current)
      commentsRequestSeqRef.current += 1
      actionGenRef.current += 1
      folderDialogOpenGenRef.current += 1
      loadSeqRef.current += 1
    }
  }, [])

  const handleRetryLoad = useCallback(() => {
    setLoadRetryToken(prev => prev + 1)
  }, [])
  const similarCount = similarItems.length
  const { itemsPerRow: similarPerRow, cardWidth: similarCardWidth } = useGridLayout(
    '.item-similar-grid',
    200,
    [similarCount, detailsExpanded]
  )
  // Landscape banner only — never use list medium/big (portrait) as full-bleed art.
  const posterUrl = (item?.posters?.wide || '').trim() || null
  const { image: bannerImage, ready: bannerReady, hasImage: bannerHasImage, releaseImage: releaseBannerImage } = useDecodedImage(posterUrl)

  // Downscale the poster to screen size: the webOS compositor stalls forever
  // (frozen frame until a key press) when asked to rasterize huge bitmaps.
  useEffect(() => {
    const canvas = bannerCanvasRef.current
    if (!canvas || !bannerImage) return
    drawBannerCover(canvas, bannerImage)
    // Free the decoded full-resolution HTMLImageElement once painted to canvas;
    // keep bannerReady & bannerHasImage intact so the <canvas> stays mounted.
    releaseBannerImage()
  }, [bannerImage, releaseBannerImage])

  // Release canvas GPU backing store when the banner unmounts or poster changes.
  useLayoutEffect(() => {
    const canvas = bannerCanvasRef.current
    if (!canvas) return
    return () => {
      canvas.width = 0
      canvas.height = 0
    }
  }, [posterUrl, bannerReady, bannerHasImage])

  useEffect(() => {
    let cancelled = false
    let safetyTimer = 0
    const loadSeq = ++loadSeqRef.current
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null
    const isExplicitRetry = loadRetryToken > 0

    async function loadItem() {
      try {
        dispatch({ type: 'LOAD_START' })
        // If getItem hangs without rejecting, abort this screen's subscriber cleanly
        // (leaving other active subscribers undisturbed) and unblock the spinner (#42).
        safetyTimer = window.setTimeout(() => {
          if (!cancelled && loadSeqRef.current === loadSeq) {
            cancelled = true
            loadSeqRef.current += 1
            try { abortController?.abort() } catch { /* ignore */ }
            dispatch({ type: 'LOAD_ERROR', error: t.errorLoading })
          }
        }, 25000)

        const data = isExplicitRetry
          ? await getItem(itemId, {
              refresh: true,
              bypassInflight: true,
              ...(abortController ? { signal: abortController.signal } : {})
            })
          : await (typeof runWithRequestSignal === 'function'
              ? runWithRequestSignal(abortController?.signal, () => getItem(itemId))
              : getItem(itemId))
        if (cancelled || loadSeqRef.current !== loadSeq) return
        window.clearTimeout(safetyTimer)

        const hasSeries = Boolean(data.seasons && data.seasons.length > 0)
        const newFocusArea: FocusArea = 'play'
        const defaultVideo = hasSeries ? undefined : (pickDefaultVideo(data.videos) || data.videos?.[0])
        const seriesContinue = hasSeries ? getContinueAction(data.seasons) : null
        const targetEpisodeRef = hasSeries && seriesContinue && (seriesContinue.kind === 'start' || seriesContinue.kind === 'continue')
          ? { season: seriesContinue.season, episode: seriesContinue.episode }
          : (data.seasons?.[0]?.episodes?.[0]
              ? { season: data.seasons[0].number, episode: data.seasons[0].episodes[0].number }
              : null)
        const targetEpisode = targetEpisodeRef
          ? data.seasons
              ?.find(s => s.number === targetEpisodeRef.season)
              ?.episodes.find(e => e.number === targetEpisodeRef.episode)
            || data.seasons?.[0]?.episodes?.[0]
          : undefined
        const files = defaultVideo?.files || targetEpisode?.files
        const available = getAvailableQualities(files)
        const { defaultQuality } = getLocalSettings()

        let quality: string | null = null
        if (defaultQuality !== 'auto' && available.includes(defaultQuality)) {
          quality = defaultQuality
        } else if (available.length > 0) {
          quality = available[0]
        }

        // The item payload is enough to render the card. Do not keep the whole
        // screen behind a spinner while the supplemental media request is slow.
        dispatch({
          type: 'LOAD_SUCCESS',
          item: data,
          focusArea: newFocusArea,
          selectedQuality: quality,
          selectedVideoNumber: defaultVideo?.number || 1
        })

        // media-links returns the full subtitle/file set (item payload can be incomplete).
        // Patch ONLY the matching mediaId onto the latest item state so a late response
        // for version A can never wipe out version B's enriched files.
        const mediaId = defaultVideo?.id || targetEpisode?.id
        if (mediaId) {
          getMediaLinks(mediaId).then(links => {
            if (cancelled || loadSeqRef.current !== loadSeq || activeItemIdRef.current !== itemId) return
            dispatch({
              type: 'UPDATE_MEDIA',
              itemId: data.id,
              mediaId,
              files: links.files,
              subtitles: links.subtitles,
              preferredQuality: defaultQuality
            })
          }).catch(err => {
            if (import.meta.env.DEV) console.error('getMediaLinks failed:', err)
          })
        }

        if (hasSeries) {
          isItemInWatchlist(itemId).then(value => {
            if (!cancelled && loadSeqRef.current === loadSeq) dispatch({ type: 'SET_IS_WATCHING', value })
          }).catch(err => {
            if (import.meta.env.DEV) console.error('isItemInWatchlist failed:', err)
          })
        }

        if (!data.trailer?.url && typeof getItemTrailer === 'function') {
          getItemTrailer(itemId, data.sid).then(trailer => {
            if (!cancelled && loadSeqRef.current === loadSeq && trailer?.url) {
              setFallbackTrailer(trailer)
            }
          }).catch(() => {
            // Optional fallback endpoint; keep card clean when unavailable.
          })
        }
      } catch (err) {
        if (!cancelled && loadSeqRef.current === loadSeq) {
          dispatch({ type: 'LOAD_ERROR', error: err instanceof Error ? err.message : 'Failed to load' })
        }
      } finally {
        window.clearTimeout(safetyTimer)
      }
    }
    loadItem()
    return () => {
      cancelled = true
      window.clearTimeout(safetyTimer)
      try { abortController?.abort() } catch { /* ignore */ }
    }
  }, [itemId, loadRetryToken, t.errorLoading])

  useEffect(() => {
    if (!refreshedItem || refreshedItem.nonce === lastAppliedRefreshNonceRef.current) return
    if (refreshedItem.item.id !== itemId) return
    lastAppliedRefreshNonceRef.current = refreshedItem.nonce
    const { defaultQuality } = getLocalSettings()
    dispatch({
      type: 'REFRESH_ITEM',
      item: refreshedItem.item,
      preferredQuality: defaultQuality
    })
    if (refreshedItem.notice) {
      showFeedback(refreshedItem.notice)
    }
  }, [refreshedItem, itemId, showFeedback])

  const continueAction = useMemo(
    () => (item?.seasons?.length ? getContinueAction(item.seasons) : null),
    [item?.seasons]
  )

  const selectedVideo = item?.seasons?.length
    ? undefined
    : (findVideoByNumber(item?.videos, selectedVideoNumber) || item?.videos?.[0])
  const activeSeriesEpisode = continueAction && (continueAction.kind === 'start' || continueAction.kind === 'continue')
    ? item?.seasons?.find(s => s.number === continueAction.season)?.episodes.find(e => e.number === continueAction.episode)
    : undefined
  const videoData = selectedVideo || activeSeriesEpisode || item?.seasons?.[0]?.episodes?.[0]
  const files = videoData?.files
  const audios = videoData?.audios || []
  const subtitles = videoData?.subtitles || []
  const availableQualities = getAvailableQualities(files)
  const movieVersions = hasVideoVersions(item?.videos) ? (item?.videos || []) : []

  const handleContinuePlay = useCallback(() => {
    if (!item) {
      if (!preview) return
      const seriesLike = preview.type === 'serial' || preview.type === 'docuserial' || preview.type === 'tvshow'
      if (seriesLike) onSelectSeries(itemId)
      else onPlay(itemId)
      return
    }
    if (continueAction?.kind === 'completed') {
      onSelectSeries(itemId)
      return
    }
    const options: PlayOptions = {
      quality: selectedQuality || undefined,
      video: movieVersions.length > 1 ? selectedVideoNumber : undefined
    }
    if (continueAction && (continueAction.kind === 'start' || continueAction.kind === 'continue')) {
      onPlay(itemId, continueAction.season, continueAction.episode, options)
    } else {
      onPlay(itemId, undefined, undefined, options)
    }
  }, [item, preview, itemId, onPlay, onSelectSeries, selectedQuality, selectedVideoNumber, movieVersions, continueAction])

  const selectMovieVersion = useCallback((videoNumber: number) => {
    const video = findVideoByNumber(item?.videos, videoNumber)
    if (!video || !item) return
    const versionFiles = video.files
    const available = getAvailableQualities(versionFiles)
    const { defaultQuality } = getLocalSettings()
    let quality: string | null = selectedQuality
    if (quality && !available.includes(quality)) quality = null
    if (!quality) {
      if (defaultQuality !== 'auto' && available.includes(defaultQuality)) quality = defaultQuality
      else quality = available[0] || null
    }
    dispatch({ type: 'SET_SELECTED_VIDEO', videoNumber: video.number, quality })
    dispatch({ type: 'SET_FOCUS_AREA', area: 'version' })
    if (!video.id || versionFiles.length > 0) return
    const capturedItemId = item.id
    const capturedGen = actionGenRef.current
    const mediaId = video.id
    getMediaLinks(mediaId).then(links => {
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      dispatch({
        type: 'UPDATE_MEDIA',
        itemId: capturedItemId,
        mediaId,
        files: links.files,
        subtitles: links.subtitles,
        preferredQuality: defaultQuality
      })
    }).catch(err => {
      if (import.meta.env.DEV) console.error('getMediaLinks failed:', err)
    })
  }, [item, selectedQuality])

  const handlePlayOrSelect = useCallback(() => {
    if (focusArea === 'seasons') {
      onSelectSeries(itemId)
      return
    }
    if (focusArea === 'version') {
      const idx = Math.max(0, movieVersions.findIndex(video => video.number === selectedVideoNumber))
      dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: idx })
      dispatch({ type: 'SET_FOCUS_AREA', area: 'versionSelect' })
      return
    }
    handleContinuePlay()
  }, [focusArea, itemId, onSelectSeries, handleContinuePlay, movieVersions, selectedVideoNumber])

  const closeFolderDialog = useCallback(() => {
    folderDialogOpenGenRef.current += 1
    dispatch({ type: 'CLOSE_FOLDER_DIALOG' })
    dispatch({ type: 'SET_WATCHLIST_LOADING', value: false })
  }, [])

  const anyModalOpen = showFolderDialog || showCommentsModal

  useLayoutEffect(() => {
    const root = screenRootRef.current
    if (!anyModalOpen || !root) return
    const disabled: Array<{ el: HTMLElement; prev: string | null }> = []
    const candidates = root.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')
    candidates.forEach((node) => {
      const el = node as HTMLElement
      const current = el.getAttribute('tabindex')
      if (current === '-1') return
      disabled.push({ el, prev: current })
      el.setAttribute('tabindex', '-1')
    })
    return () => {
      for (let i = 0; i < disabled.length; i++) {
        const entry = disabled[i]
        if (!entry.el.isConnected) continue
        if (entry.prev === null) {
          entry.el.removeAttribute('tabindex')
        } else {
          entry.el.setAttribute('tabindex', entry.prev)
        }
      }
    }
  }, [anyModalOpen])

  useEffect(() => {
    if (!showCommentsModal) return
    const modal = commentsModalRef.current
    if (!modal) return
    const target = (modal.querySelector('button.focused') as HTMLElement | null) || modal
    try {
      target.focus({ preventScroll: true })
    } catch {
      target.focus()
    }
  }, [showCommentsModal, commentsError, commentsLoading])

  useEffect(() => {
    const wasOpen = wasFolderDialogOpenRef.current
    wasFolderDialogOpenRef.current = anyModalOpen
    if (!wasOpen || anyModalOpen) return
    let rafId = 0
    rafId = window.requestAnimationFrame(() => {
      rafId = 0
      const opener = (screenRootRef.current || document).querySelector('.item-button.focused') as HTMLElement | null
      if (opener && opener.isConnected) {
        try {
          opener.focus({ preventScroll: true })
        } catch {
          opener.focus()
        }
      }
    })
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [anyModalOpen])

  const handleOpenFolderDialog = useCallback(async () => {
    if (watchlistLoading) return
    const capturedItemId = itemId
    const capturedGen = actionGenRef.current
    const dialogGen = ++folderDialogOpenGenRef.current
    dispatch({ type: 'SET_WATCHLIST_LOADING', value: true })
    try {
      const [folderList, itemFolders] = await Promise.all([
        getBookmarkFolders(),
        getItemFolders(capturedItemId)
      ])
      if (
        !mountedRef.current ||
        activeItemIdRef.current !== capturedItemId ||
        actionGenRef.current !== capturedGen ||
        folderDialogOpenGenRef.current !== dialogGen
      ) {
        return
      }
      dispatch({
        type: 'OPEN_FOLDER_DIALOG',
        folders: folderList,
        itemFolderIds: itemFolders.map(folder => folder.id),
        error: null
      })
    } catch (err) {
      if (
        !mountedRef.current ||
        activeItemIdRef.current !== capturedItemId ||
        actionGenRef.current !== capturedGen ||
        folderDialogOpenGenRef.current !== dialogGen
      ) {
        return
      }
      if (import.meta.env.DEV) console.error('Failed to load folders:', err)
      dispatch({
        type: 'OPEN_FOLDER_DIALOG',
        folders: [],
        itemFolderIds: [],
        error: t.errorLoading
      })
    }
  }, [watchlistLoading, itemId, t.errorLoading])

  const handleToggleWatching = useCallback(async () => {
    if (watchingToggleLoading) return
    const capturedItemId = itemId
    const capturedGen = actionGenRef.current
    dispatch({ type: 'SET_WATCHING_TOGGLE_LOADING', value: true })
    try {
      await toggleWatchlist(capturedItemId)
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      dispatch({ type: 'TOGGLE_WATCHING' })
    } catch (err) {
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      if (import.meta.env.DEV) console.error('Failed to toggle watching:', err)
      dispatch({ type: 'SET_WATCHING_TOGGLE_LOADING', value: false })
    }
  }, [itemId, watchingToggleLoading])

  const handleToggleFolder = useCallback(async (index: number = folderFocusIndex) => {
    const folder = folders[index]
    if (!folder || watchlistLoading || folderDialogError) return
    const capturedItemId = itemId
    const capturedGen = actionGenRef.current
    const isInFolder = itemFolderIds.includes(folder.id)
    dispatch({ type: 'SET_FOLDER_FOCUS_INDEX', index })
    dispatch({ type: 'SET_WATCHLIST_LOADING', value: true })
    try {
      if (isInFolder) {
        await removeFromBookmark(capturedItemId, folder.id)
      } else {
        await addToBookmark(capturedItemId, folder.id)
      }
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      dispatch({ type: 'TOGGLE_FOLDER_RESULT', folderId: folder.id, added: !isInFolder })
    } catch (err) {
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      if (import.meta.env.DEV) console.error('Failed to toggle folder:', err)
      dispatch({ type: 'SET_WATCHLIST_LOADING', value: false })
    }
  }, [folders, folderFocusIndex, itemFolderIds, itemId, watchlistLoading, folderDialogError])

  const genres = item?.genres?.slice(0, 8) || []
  const directors = item?.directors?.slice(0, 3) || []
  const cast = item?.actors || []
  const summaryCast = cast.slice(0, 6)
  const activeCast = detailsExpanded ? cast : summaryCast

  const scrollDetailsToTop = useCallback(() => {
    if (detailsPageRef.current) detailsPageRef.current.scrollTop = 0
  }, [])

  const scrollDetailsBy = useCallback((delta: number) => {
    const page = detailsPageRef.current
    if (page) page.scrollTop = Math.max(0, page.scrollTop + delta)
  }, [])

  const openDetails = useCallback(() => {
    const nextFocus: FocusArea = directors.length > 0
      ? 'directors'
      : cast.length > 0
        ? 'cast'
        : 'details'

    dispatch({ type: 'OPEN_DETAILS', focusArea: nextFocus })
    if (nextFocus === 'directors' || nextFocus === 'cast') {
      dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
    }
  }, [directors.length, cast.length])

  const closeDetails = useCallback(() => {
    dispatch({ type: 'CLOSE_DETAILS', focusArea: 'play' })
  }, [])

  useEffect(() => {
    if (detailsExpanded) scrollDetailsToTop()
  }, [detailsExpanded, scrollDetailsToTop])

  // Similar list is only needed on the details page — fetch once per title when expanded.
  useEffect(() => {
    if (!detailsExpanded) return
    if (similarFetchedForRef.current === itemId) return

    let cancelled = false
    const capturedItemId = itemId
    getSimilarItems(capturedItemId)
      .then(items => {
        if (cancelled || activeItemIdRef.current !== capturedItemId) return
        similarFetchedForRef.current = capturedItemId
        dispatch({ type: 'SET_SIMILAR_ITEMS', items })
      })
      .catch(err => {
        if (import.meta.env.DEV) console.error('getSimilarItems failed:', err)
      })

    return () => {
      cancelled = true
    }
  }, [detailsExpanded, itemId])

  useEffect(() => {
    similarFetchedForRef.current = null
    lastRandomEpisodeRef.current = null
    commentsRequestSeqRef.current += 1
    actionGenRef.current += 1
    folderDialogOpenGenRef.current += 1
    window.clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = 0
    setFallbackTrailer(null)
    setShowCommentsModal(false)
    setComments([])
    setCommentsLoading(false)
    setCommentsError(null)
    setVoteLoading(false)
    setUserVote(null)
    setFeedbackNotice(null)
    setScheduleEpisodes([])
  }, [itemId])

  const loadedItemId = item?.id ?? null
  const itemHasSeasons = Boolean(item?.seasons && item.seasons.length > 0)
  const itemImdbId = formatImdbId(item?.imdb)

  useEffect(() => {
    setScheduleEpisodes([])
    if (!loadedItemId || !itemHasSeasons || !itemImdbId || !showEpisodeSchedule) return

    let cancelled = false
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null

    void fetchTvMazeSchedule(itemImdbId, { signal: abort ? abort.signal : undefined }).then(schedule => {
      if (cancelled || !schedule) return
      setScheduleEpisodes(schedule.episodes)
    }).catch(() => {})

    return () => {
      cancelled = true
      abort?.abort()
    }
  }, [loadedItemId, itemHasSeasons, itemImdbId, showEpisodeSchedule])

  useEffect(() => {
    if (scheduleEpisodes.length === 0) return
    let midnightTimer = 0
    const armMidnightTimer = () => {
      window.clearTimeout(midnightTimer)
      midnightTimer = 0
      if (document.hidden || document.visibilityState === 'hidden') return
      midnightTimer = window.setTimeout(() => {
        midnightTimer = 0
        setScheduleDayTick(prev => prev + 1)
        armMidnightTimer()
      }, getMsUntilNextLocalMidnight())
    }
    const onVisibilityChange = () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        window.clearTimeout(midnightTimer)
        midnightTimer = 0
        return
      }
      setScheduleDayTick(prev => prev + 1)
      armMidnightTimer()
    }
    armMidnightTimer()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearTimeout(midnightTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [scheduleEpisodes.length])

  const resolvedTrailer = item?.trailer?.url ? item.trailer : fallbackTrailer
  const resolvedTrailerUrl = resolvedTrailer?.url || null
  const triggerTrailerPlayback = useCallback((trailerTitle: string) => {
    if (!resolvedTrailer?.url) return
    const hasMeta = Boolean(resolvedTrailer.streamType || (resolvedTrailer.files && resolvedTrailer.files.length > 0))
    if (hasMeta) {
      onPlayTrailer(resolvedTrailer.url, trailerTitle, {
        ...(resolvedTrailer.files ? { files: resolvedTrailer.files } : {}),
        ...(resolvedTrailer.streamType ? { streamingType: resolvedTrailer.streamType } : {})
      })
    } else {
      onPlayTrailer(resolvedTrailer.url, trailerTitle)
    }
  }, [onPlayTrailer, resolvedTrailer])
  const canPickRandomEpisode = useMemo(
    () => Boolean(item?.seasons?.length && countPlayableEpisodes(item.seasons) >= 2),
    [item?.seasons]
  )

  const handlePlayRandomEpisode = useCallback(() => {
    if (!item?.seasons?.length) return
    const picked = pickRandomEpisode(item.seasons, lastRandomEpisodeRef.current)
    if (!picked) return
    lastRandomEpisodeRef.current = picked
    onPlay(itemId, picked.season, picked.episode, {
      quality: selectedQuality || undefined
    })
  }, [item?.seasons, itemId, onPlay, selectedQuality])

  const loadComments = useCallback(() => {
    if (typeof getItemComments !== 'function') return
    const seq = ++commentsRequestSeqRef.current
    setCommentsLoading(true)
    setCommentsError(null)
    void getItemComments(itemId).then(
      list => {
        if (seq !== commentsRequestSeqRef.current) return
        setComments(list)
        setCommentsLoading(false)
      },
      () => {
        if (seq !== commentsRequestSeqRef.current) return
        setCommentsLoading(false)
        setCommentsError(t.commentsError)
      }
    )
  }, [itemId, t.commentsError])

  const openCommentsModal = useCallback(() => {
    setShowCommentsModal(true)
    loadComments()
  }, [loadComments])

  const closeCommentsModal = useCallback(() => {
    commentsRequestSeqRef.current += 1
    setShowCommentsModal(false)
    setCommentsLoading(false)
    dispatch({ type: 'SET_FOCUS_AREA', area: 'comments' })
  }, [])

  const scrollCommentsBy = useCallback((delta: number) => {
    const list = commentsListRef.current
    if (list) list.scrollTop = Math.max(0, list.scrollTop + delta)
  }, [])

  const handleVote = useCallback(async (like: boolean) => {
    if (voteLoading || typeof voteItem !== 'function') return
    const capturedItemId = itemId
    const capturedGen = actionGenRef.current
    setVoteLoading(true)
    try {
      const result = await voteItem(capturedItemId, like)
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      if (result.alreadyVoted || !result.voted) {
        showFeedback(t.voteAlreadyVoted)
      } else {
        setUserVote(like ? 'up' : 'down')
        showFeedback(t.voteRecorded)
      }
    } catch {
      if (!mountedRef.current || activeItemIdRef.current !== capturedItemId || actionGenRef.current !== capturedGen) {
        return
      }
      showFeedback(t.voteFailed)
    } finally {
      if (mountedRef.current && activeItemIdRef.current === capturedItemId && actionGenRef.current === capturedGen) {
        setVoteLoading(false)
      }
    }
  }, [voteLoading, itemId, showFeedback, t.voteAlreadyVoted, t.voteRecorded, t.voteFailed])

  useEffect(() => {
    if (focusArea !== 'directors' && focusArea !== 'cast') return
    const root = detailsExpanded ? detailsPageRef.current : summarySectionRef.current
    if (!root) return
    const selector = focusArea === 'directors'
      ? `[data-director-index="${metaFocusIndex}"]`
      : `[data-actor-index="${metaFocusIndex}"]`
    const chip = root.querySelector(selector) as HTMLElement | null
    if (!chip) return

    if (detailsExpanded && detailsPageRef.current) {
      const page = detailsPageRef.current
      const pageRect = page.getBoundingClientRect()
      const chipRect = chip.getBoundingClientRect()
      const pad = 24
      if (chipRect.top < pageRect.top + pad) {
        page.scrollTop += chipRect.top - pageRect.top - pad
      } else if (chipRect.bottom > pageRect.bottom - pad) {
        page.scrollTop += chipRect.bottom - pageRect.bottom + pad
      }
    }
    const list = chip.parentElement
    if (list && list.scrollWidth > list.clientWidth) {
      const listRect = list.getBoundingClientRect()
      const chipRect = chip.getBoundingClientRect()
      const pad = 16
      if (chipRect.left < listRect.left + pad) {
        list.scrollLeft += chipRect.left - listRect.left - pad
      } else if (chipRect.right > listRect.right - pad) {
        list.scrollLeft += chipRect.right - listRect.right + pad
      }
    }
  }, [focusArea, metaFocusIndex, detailsExpanded])

  useEffect(() => {
    if (focusArea !== 'similar' || !detailsExpanded) return
    const page = detailsPageRef.current
    if (!page) return
    const cell = page.querySelector(`[data-similar-index="${similarFocusIndex}"]`) as HTMLElement | null
    if (!cell) return

    const pageRect = page.getBoundingClientRect()
    const cellRect = cell.getBoundingClientRect()
    const pad = 24
    if (cellRect.top < pageRect.top + pad) {
      page.scrollTop += cellRect.top - pageRect.top - pad
    } else if (cellRect.bottom > pageRect.bottom - pad) {
      page.scrollTop += cellRect.bottom - pageRect.bottom + pad
    }
  }, [focusArea, similarFocusIndex, detailsExpanded, similarPerRow])

  useWheelScroll({
    containerRef: detailsPageRef,
    enabled: isActive && detailsExpanded && !showFolderDialog && !showCommentsModal,
  })

  useEventListener('wheel', (event) => {
    if (Math.abs(event.deltaY) < 24) return

    if (!detailsExpanded && event.deltaY > 0) {
      event.preventDefault()
      openDetails()
      return
    }

    if (detailsExpanded && event.deltaY < 0 && (detailsPageRef.current?.scrollTop || 0) <= 0) {
      event.preventDefault()
      closeDetails()
    }
  }, isActive && !!item && !showFolderDialog && !showCommentsModal && focusArea !== 'qualitySelect' && focusArea !== 'versionSelect')

  const handlers = useMemo(() => {
    if (!item && !preview) {
      return {
        onBack,
        onLeft: onNavigateToMenu
      }
    }

    const hasSeries = Boolean(item?.seasons && item.seasons.length > 0) ||
      (!item && (preview?.type === 'serial' || preview?.type === 'docuserial' || preview?.type === 'tvshow'))
    const hasVersions = movieVersions.length > 1
    const hasSimilar = similarItems.length > 0
    const hasTrailer = Boolean(resolvedTrailerUrl)
    const hasGenres = genres.length > 0
    const hasDirectors = directors.length > 0
    const hasCast = activeCast.length > 0
    const hasLoadErrorWithPreview = Boolean(error && !item && preview)
    const primaryButton: FocusArea = hasLoadErrorWithPreview ? 'retry' : 'play'
    const actionRow: FocusArea[] = hasLoadErrorWithPreview ? ['retry', 'play'] : ['play']
    if (hasVersions) actionRow.push('version')
    if (hasSeries) actionRow.push('seasons')
    if (canPickRandomEpisode) actionRow.push('randomEpisode')
    if (hasSeries) actionRow.push('watching')
    actionRow.push('watchlist')
    if (hasTrailer) actionRow.push('trailer')
    if (item) actionRow.push('comments', 'voteUp', 'voteDown')

    if (showCommentsModal) {
      return {
        onBack: closeCommentsModal,
        onUp: () => scrollCommentsBy(-200),
        onDown: () => scrollCommentsBy(200),
        onEnter: () => {
          if (commentsError) loadComments()
        }
      }
    }

    if (showFolderDialog) {
      if (folderDialogError) {
        return {
          onBack: closeFolderDialog,
          onEnter: () => { void handleOpenFolderDialog() }
        }
      }
      return {
        onBack: closeFolderDialog,
        onUp: () => dispatch({ type: 'SET_FOLDER_FOCUS_INDEX', index: Math.max(0, folderFocusIndex - 1) }),
        onDown: () => dispatch({ type: 'SET_FOLDER_FOCUS_INDEX', index: Math.min(Math.max(0, folders.length - 1), folderFocusIndex + 1) }),
        onEnter: () => { void handleToggleFolder() }
      }
    }

    if (focusArea === 'versionSelect') {
      const maxIndex = movieVersions.length - 1
      return {
        onUp: () => dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: Math.max(0, dropdownFocusIndex - 1) }),
        onDown: () => dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: Math.min(maxIndex, dropdownFocusIndex + 1) }),
        onEnter: () => {
          const video = movieVersions[dropdownFocusIndex]
          if (video) selectMovieVersion(video.number)
        },
        onBack: () => dispatch({ type: 'SET_FOCUS_AREA', area: 'version' }),
        onRed: () => dispatch({ type: 'SET_FOCUS_AREA', area: 'version' })
      }
    }

    if (focusArea === 'qualitySelect') {
      const maxIndex = availableQualities.length - 1
      return {
        onUp: () => dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: Math.max(0, dropdownFocusIndex - 1) }),
        onDown: () => dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: Math.min(maxIndex, dropdownFocusIndex + 1) }),
        onEnter: () => {
          dispatch({ type: 'SET_SELECTED_QUALITY', quality: availableQualities[dropdownFocusIndex] })
          dispatch({ type: 'SET_FOCUS_AREA', area: 'play' })
        },
        onBack: () => dispatch({ type: 'SET_FOCUS_AREA', area: 'play' }),
        onRed: () => dispatch({ type: 'SET_FOCUS_AREA', area: 'play' })
      }
    }

    if (focusArea === 'genres') {
      return {
        onBack,
        onLeft: () => {
          if (metaFocusIndex > 0) {
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: metaFocusIndex - 1 })
          } else {
            onNavigateToMenu()
          }
        },
        onRight: () => dispatch({ type: 'SET_META_FOCUS_INDEX', index: Math.min(genres.length - 1, metaFocusIndex + 1) }),
        onUp: () => dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton }),
        onDown: () => {
          if (hasDirectors) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else if (hasCast) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else {
            dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton })
          }
        },
        onEnter: () => {
          const genre = genres[metaFocusIndex]
          const type = item?.type || preview?.type
          if (genre && type) onSelectGenre?.(genre.id, type)
        }
      }
    }

    if (focusArea === 'directors') {
      return {
        onBack: detailsExpanded ? closeDetails : onBack,
        onLeft: () => {
          if (metaFocusIndex > 0) {
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: metaFocusIndex - 1 })
          } else {
            onNavigateToMenu()
          }
        },
        onRight: () => dispatch({ type: 'SET_META_FOCUS_INDEX', index: Math.min(directors.length - 1, metaFocusIndex + 1) }),
        onUp: () => {
          if (detailsExpanded) {
            closeDetails()
          } else if (hasGenres) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'genres' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else {
            dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton })
          }
        },
        onDown: () => {
          if (detailsExpanded) {
            if (hasCast) {
              dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
              dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
            } else if (hasSimilar) {
              dispatch({ type: 'SET_FOCUS_AREA', area: 'similar' })
              dispatch({ type: 'SET_SIMILAR_FOCUS_INDEX', index: 0 })
            } else {
              scrollDetailsBy(260)
            }
            return
          }
          if (hasCast) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else {
            dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton })
          }
        },
        onEnter: () => {
          const director = directors[metaFocusIndex]
          if (director) onSelectDirector?.(director.name)
        }
      }
    }

    if (focusArea === 'cast') {
      return {
        onBack: detailsExpanded ? closeDetails : onBack,
        onLeft: () => {
          if (metaFocusIndex > 0) {
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: metaFocusIndex - 1 })
          } else {
            onNavigateToMenu()
          }
        },
        onRight: () => dispatch({ type: 'SET_META_FOCUS_INDEX', index: Math.min(activeCast.length - 1, metaFocusIndex + 1) }),
        onUp: () => {
          if (detailsExpanded) {
            if (hasDirectors) {
              dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
              dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
            } else {
              closeDetails()
            }
          } else if (hasDirectors) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else if (hasGenres) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'genres' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else {
            dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton })
          }
        },
        onDown: () => {
          if (!detailsExpanded) {
            dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton })
            return
          }
          if (hasSimilar) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'similar' })
            dispatch({ type: 'SET_SIMILAR_FOCUS_INDEX', index: 0 })
          } else {
            scrollDetailsBy(260)
          }
        },
        onEnter: () => {
          const actor = activeCast[metaFocusIndex]
          if (actor) onSelectActor?.(actor.name)
        }
      }
    }

    if (focusArea === 'similar') {
      const similarNav = createGridNavigationHandlers({
        itemCount: similarCount,
        itemsPerRow: similarPerRow,
        focusedIndex: similarFocusIndex,
        setFocusedIndex: (index) => dispatch({ type: 'SET_SIMILAR_FOCUS_INDEX', index }),
        onSelect: (index) => {
          const selectedItem = similarItems[index]
          if (selectedItem) onSelectItem(selectedItem.id, selectedItem)
        },
        onLeftEdge: onNavigateToMenu,
        onTopEdge: () => {
          if (hasCast) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
            scrollDetailsToTop()
          } else if (hasDirectors) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
            scrollDetailsToTop()
          } else if (detailsExpanded) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'details' })
            scrollDetailsToTop()
          } else if (hasGenres) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'genres' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else {
            dispatch({ type: 'SET_FOCUS_AREA', area: primaryButton })
          }
        }
      })
      return {
        onBack: detailsExpanded ? closeDetails : onBack,
        ...similarNav
      }
    }

    if (focusArea === 'details') {
      return {
        onBack: closeDetails,
        onUp: () => {
          if ((detailsPageRef.current?.scrollTop || 0) > 0) {
            scrollDetailsBy(-260)
          } else {
            closeDetails()
          }
        },
        onDown: () => {
          if (hasSimilar) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'similar' })
            dispatch({ type: 'SET_SIMILAR_FOCUS_INDEX', index: 0 })
          } else {
            scrollDetailsBy(260)
          }
        }
      }
    }

    const findVerticalActionNeighbor = (direction: 'up' | 'down'): FocusArea | null => {
      const container = actionsRef.current
      if (!container) return null
      const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-action-area]'))
      const currentEl = nodes.find(el => el.getAttribute('data-action-area') === focusArea)
      if (!currentEl) return null
      const currentTop = currentEl.offsetTop
      const currentCenter = currentEl.offsetLeft + currentEl.offsetWidth / 2
      const candidates = nodes.filter(el => (
        direction === 'down'
          ? el.offsetTop > currentTop + 10
          : el.offsetTop < currentTop - 10
      ))
      if (candidates.length === 0) return null
      let nearestRowTop = candidates[0].offsetTop
      for (const el of candidates) {
        if (Math.abs(el.offsetTop - currentTop) < Math.abs(nearestRowTop - currentTop)) {
          nearestRowTop = el.offsetTop
        }
      }
      const rowNodes = candidates.filter(el => Math.abs(el.offsetTop - nearestRowTop) <= 10)
      let best = rowNodes[0]
      let bestDist = Math.abs((best.offsetLeft + best.offsetWidth / 2) - currentCenter)
      for (const el of rowNodes) {
        const dist = Math.abs((el.offsetLeft + el.offsetWidth / 2) - currentCenter)
        if (dist < bestDist) {
          best = el
          bestDist = dist
        }
      }
      const area = best.getAttribute('data-action-area') as FocusArea | null
      return area && actionRow.includes(area) ? area : null
    }

    return {
      onBack,
      onUp: () => {
        if (focusArea === 'play' && !hasSeries && availableQualities.length > 1) {
          const currentIdx = availableQualities.indexOf(selectedQuality || '')
          dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: Math.max(0, currentIdx) })
          dispatch({ type: 'SET_FOCUS_AREA', area: 'qualitySelect' })
        } else if (focusArea === 'version' && hasVersions) {
          const idx = Math.max(0, movieVersions.findIndex(video => video.number === selectedVideoNumber))
          dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: idx })
          dispatch({ type: 'SET_FOCUS_AREA', area: 'versionSelect' })
        } else {
          const upperAction = findVerticalActionNeighbor('up')
          if (upperAction) {
            dispatch({ type: 'SET_FOCUS_AREA', area: upperAction })
          } else if (hasGenres) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'genres' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else if (hasDirectors) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          } else if (hasCast) {
            dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
            dispatch({ type: 'SET_META_FOCUS_INDEX', index: 0 })
          }
        }
      },
      onDown: () => {
        const lowerAction = findVerticalActionNeighbor('down')
        if (lowerAction) {
          dispatch({ type: 'SET_FOCUS_AREA', area: lowerAction })
        } else {
          openDetails()
        }
      },
      onLeft: () => {
        const idx = actionRow.indexOf(focusArea)
        if (idx > 0) {
          dispatch({ type: 'SET_FOCUS_AREA', area: actionRow[idx - 1] })
        } else {
          onNavigateToMenu()
        }
      },
      onRight: () => {
        const idx = actionRow.indexOf(focusArea)
        if (idx >= 0 && idx < actionRow.length - 1) {
          dispatch({ type: 'SET_FOCUS_AREA', area: actionRow[idx + 1] })
        }
      },
      onEnter: () => {
        if (focusArea === 'retry') {
          handleRetryLoad()
        } else if (focusArea === 'randomEpisode') {
          handlePlayRandomEpisode()
        } else if (focusArea === 'watching') {
          handleToggleWatching()
        } else if (focusArea === 'watchlist') {
          handleOpenFolderDialog()
        } else if (focusArea === 'trailer' && resolvedTrailerUrl && item) {
          triggerTrailerPlayback(`${item.title} - ${t.trailer}`)
        } else if (focusArea === 'comments') {
          openCommentsModal()
        } else if (focusArea === 'voteUp') {
          void handleVote(true)
        } else if (focusArea === 'voteDown') {
          void handleVote(false)
        } else {
          handlePlayOrSelect()
        }
      },
      onYellow: handleOpenFolderDialog
    }
  }, [item, preview, error, focusArea, availableQualities, dropdownFocusIndex, selectedQuality, selectedVideoNumber, movieVersions, selectMovieVersion, onBack, onNavigateToMenu, handlePlayOrSelect, handleRetryLoad, handleOpenFolderDialog, closeFolderDialog, handleToggleFolder, handleToggleWatching, handlePlayRandomEpisode, canPickRandomEpisode, resolvedTrailerUrl, showCommentsModal, closeCommentsModal, openCommentsModal, scrollCommentsBy, commentsError, loadComments, handleVote, similarItems, similarFocusIndex, similarCount, similarPerRow, metaFocusIndex, genres, directors, cast, activeCast, onSelectItem, onSelectGenre, onSelectActor, onSelectDirector, showFolderDialog, folderDialogError, folders, folderFocusIndex, triggerTrailerPlayback, t, itemId, detailsExpanded, openDetails, closeDetails, scrollDetailsBy, scrollDetailsToTop])

  const shell: ItemDetailsType | null = item || (preview
    ? {
        ...preview,
        directors: [],
        actors: [],
        countries: [],
        genres: []
      }
    : null)

  const showFullScreenError = !loading && ((Boolean(error) && !shell) || !shell)
  useKeyboardNavigation(handlers, isActive && !showFullScreenError)

  if (loading && !shell) {
    return (
      <div class="item-screen" ref={screenRootRef} aria-hidden={anyModalOpen ? 'true' : undefined}>
        <LoadingState />
      </div>
    )
  }

  if (showFullScreenError || !shell) {
    return (
      <div class="item-screen" ref={screenRootRef} aria-hidden={anyModalOpen ? 'true' : undefined}>
        <ErrorState
          message={error || t.errorLoading}
          onRetry={handleRetryLoad}
          onBack={onBack}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  // Spinner while the wide URL is unknown or its bitmap is still decoding.
  // Clear on item load error so a failed fetch with preview never spins forever.
  // The <canvas> banner still uses the 4-stage pre-decode pipeline once wide arrives.
  const bannerPending = (error && !item)
    ? false
    : (posterUrl
        ? !bannerReady
        : (loading || (!!preview && !item)))
  const hasSeasons = Boolean(item?.seasons && item.seasons.length > 0) ||
    (!item && (preview?.type === 'serial' || preview?.type === 'docuserial' || preview?.type === 'tvshow'))
  const versionSeconds = selectedVideo?.duration
  const durationMinutes = versionSeconds && versionSeconds > 0
    ? Math.floor(versionSeconds / 60)
    : item?.duration?.average
      ? item.duration.average > 300
        ? Math.floor(item.duration.average / 60)
        : item.duration.average
      : null
  const duration = durationMinutes
    ? durationMinutes >= 60
      ? `${Math.floor(durationMinutes / 60)} ${t.hourShort}${durationMinutes % 60 ? ` ${durationMinutes % 60} ${t.minuteShort}` : ''}`
      : `${durationMinutes} ${t.minuteShort}`
    : null

  const itemTypeLabels: Record<string, string> = {
    movie: t.typeMovie,
    serial: t.typeSeries,
    documovie: t.typeDocumentary,
    docuserial: t.typeDocuseries,
    tvshow: t.typeTvShow,
    concert: t.typeConcert,
    '3D': t.type3D,
  }
  const itemTypeLabel = itemTypeLabels[shell.type] || shell.type

  const kpRating = Number(shell.kinopoiskRating) || 0
  const imdbRating = Number(shell.imdbRating) || 0
  const kinopubRating = Number(shell.ratingPercentage) || 0
  const countries = item?.countries?.slice(0, 3).map(c => c.title).join(', ')

  return (
    <>
    <div class="item-screen" ref={screenRootRef} aria-hidden={anyModalOpen ? 'true' : undefined}>
      <div class="item-banner">
        {bannerPending && (
          <div class="item-banner-loading" aria-hidden="true">
            <LoadingSpinner size="md" />
          </div>
        )}
        {posterUrl && bannerReady && bannerHasImage && (
          <canvas
            ref={bannerCanvasRef}
            class="item-banner-image"
            data-src={posterUrl}
          />
        )}
      </div>

      <div class={`item-content ${detailsExpanded ? 'details-expanded' : ''}`}>
        <section ref={summarySectionRef} class="item-summary" aria-hidden={detailsExpanded}>
          <div class="item-summary-main">
            <h1 class="item-title">{shell.title}</h1>

            <div class="item-meta">
              <span class="item-year">{shell.year}</span>
              {kpRating > 0 && (
                <span class="item-rating item-rating-kp">
                  KP {kpRating.toFixed(1)}
                </span>
              )}
              {imdbRating > 0 && (
                <span class="item-rating item-rating-imdb">
                  IMDb {imdbRating.toFixed(1)}
                </span>
              )}
              {kinopubRating > 0 && (
                <span class="item-rating item-rating-kinopub">
                  <img src={thumbUpIcon} alt="" class="item-rating-icon" />
                  {kinopubRating}%
                </span>
              )}
              {duration && <span class="item-duration">{duration}</span>}
              <span class="item-type">{itemTypeLabel}</span>
            </div>

            {nextUpcomingEpisode && (
              <div class="item-next-episode-badge">
                {t.nextEpisodeSchedule
                  .replace('{season}', String(nextUpcomingEpisode.season))
                  .replace('{episode}', String(nextUpcomingEpisode.number))
                  .replace('{date}', formatShortIsoDate(nextUpcomingEpisode.displayDate || nextUpcomingEpisode.airdate, language))
                  .replace(
                    '{when}',
                    nextUpcomingEpisode.daysUntil <= 0
                      ? t.scheduleToday
                      : nextUpcomingEpisode.daysUntil === 1
                        ? t.scheduleTomorrow
                        : t.scheduleInDays.replace('{days}', String(nextUpcomingEpisode.daysUntil))
                  )}
              </div>
            )}

            {genres.length > 0 && (
              <div class="item-genres">
                {genres.map((genre, index) => (
                  <button
                    key={genre.id}
                    type="button"
                    class={`item-chip ${focusArea === 'genres' && metaFocusIndex === index ? 'focused' : ''}`}
                    onMouseEnter={() => {
                      dispatch({ type: 'SET_FOCUS_AREA', area: 'genres' })
                      dispatch({ type: 'SET_META_FOCUS_INDEX', index })
                    }}
                    onClick={() => onSelectGenre?.(genre.id, shell.type)}
                  >
                    {genre.title}
                  </button>
                ))}
              </div>
            )}

            {(countries || directors.length > 0 || summaryCast.length > 0) && (
              <ItemDetails
                className="item-summary-details"
                countries={countries}
                directors={directors}
                actors={summaryCast}
                maxActors={6}
                showActorPortraits={showActorPortraits}
                maxActorPortraits={6}
                focusedDirectorIndex={!detailsExpanded && focusArea === 'directors' ? metaFocusIndex : null}
                focusedActorIndex={!detailsExpanded && focusArea === 'cast' ? metaFocusIndex : null}
                onHoverDirector={(index) => {
                  dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
                  dispatch({ type: 'SET_META_FOCUS_INDEX', index })
                }}
                onHoverActor={(index) => {
                  dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
                  dispatch({ type: 'SET_META_FOCUS_INDEX', index })
                }}
                onSelectActor={onSelectActor}
                onSelectDirector={onSelectDirector}
              />
            )}

            {error && !item && (
              <div class="item-load-error" role="alert">
                <span class="item-load-error-message">{error}</span>
              </div>
            )}

            <div class="item-actions" ref={actionsRef}>
                {error && !item && (
                  <button
                    type="button"
                    data-action-area="retry"
                    class={`item-button item-button-primary ${focusArea === 'retry' ? 'focused' : ''}`}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'retry' })}
                    onClick={handleRetryLoad}
                  >
                    {t.retry}
                  </button>
                )}
                <div class="item-play-container" data-action-area="play">
                  <button
                    type="button"
                    class={`item-button item-button-primary ${focusArea === 'play' || focusArea === 'qualitySelect' ? 'focused' : ''}`}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'play' })}
                    onClick={handleContinuePlay}
                  >
                    <span class="item-button-icon">▶</span>
                    {continueAction?.kind === 'completed'
                      ? t.allWatched
                      : continueAction?.kind === 'start'
                        ? `${t.startWatching} · S${continueAction.season}E${continueAction.episode}`
                        : continueAction?.kind === 'continue'
                          ? `${t.menuContinue} · S${continueAction.season}E${continueAction.episode}`
                          : t.play}
                    {!hasSeasons && selectedQuality && (
                      <span class="item-quality-badge">{selectedQuality}</span>
                    )}
                    {!hasSeasons && availableQualities.length > 1 && (
                      <span
                        class="item-quality-hint"
                        onClick={(event) => {
                          event.stopPropagation()
                          const currentIdx = availableQualities.indexOf(selectedQuality || '')
                          dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: Math.max(0, currentIdx) })
                          dispatch({ type: 'SET_FOCUS_AREA', area: 'qualitySelect' })
                        }}
                      >
                        ▲
                      </span>
                    )}
                  </button>
                  {!hasSeasons && focusArea === 'qualitySelect' && (
                    <>
                      <div
                        class="item-dropdown-backdrop"
                        onClick={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'play' })}
                      />
                      <div class="item-dropdown item-dropdown-quality">
                        {availableQualities.map((q, idx) => (
                          <div
                            key={q}
                            class={`item-dropdown-option ${dropdownFocusIndex === idx ? 'focused' : ''} ${selectedQuality === q ? 'selected' : ''}`}
                            onMouseEnter={() => dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: idx })}
                            onClick={() => {
                              dispatch({ type: 'SET_SELECTED_QUALITY', quality: q })
                              dispatch({ type: 'SET_FOCUS_AREA', area: 'play' })
                            }}
                          >
                            {q}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
                {movieVersions.length > 1 && selectedVideo && (
                  <div class="item-play-container" data-action-area="version">
                    <button
                      type="button"
                      class={`item-button item-button-secondary item-version-button ${focusArea === 'version' || focusArea === 'versionSelect' ? 'focused' : ''}`}
                      onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'version' })}
                      onClick={() => {
                        const idx = Math.max(0, movieVersions.findIndex(video => video.number === selectedVideoNumber))
                        dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: idx })
                        dispatch({ type: 'SET_FOCUS_AREA', area: 'versionSelect' })
                      }}
                    >
                      <span class="item-version-label">
                        {videoVersionLabel(selectedVideo, t.videoVersion)}
                      </span>
                      <span class="item-quality-hint">▲</span>
                    </button>
                    {focusArea === 'versionSelect' && (
                      <>
                        <div
                          class="item-dropdown-backdrop"
                          onClick={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'version' })}
                        />
                        <div class="item-dropdown item-dropdown-version">
                          {movieVersions.map((video, idx) => (
                            <div
                              key={video.number}
                              class={`item-dropdown-option ${dropdownFocusIndex === idx ? 'focused' : ''} ${selectedVideoNumber === video.number ? 'selected' : ''}`}
                              onMouseEnter={() => dispatch({ type: 'SET_DROPDOWN_FOCUS_INDEX', index: idx })}
                              onClick={() => selectMovieVersion(video.number)}
                            >
                              <span>{videoVersionLabel(video, t.videoVersion)}</span>
                              {video.duration != null && video.duration > 0 && (
                                <span class="item-dropdown-option-meta">
                                  {Math.floor(video.duration / 3600) > 0
                                    ? `${Math.floor(video.duration / 3600)} ${t.hourShort} ${Math.floor((video.duration % 3600) / 60)} ${t.minuteShort}`
                                    : `${Math.floor(video.duration / 60)} ${t.minuteShort}`}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}
                {hasSeasons && (
                  <button
                    type="button"
                    data-action-area="seasons"
                    class={`item-button item-button-secondary ${focusArea === 'seasons' ? 'focused' : ''}`}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'seasons' })}
                    onClick={() => onSelectSeries(itemId)}
                  >
                    <span class="item-button-icon">≡</span>
                    {item?.seasons?.length
                      ? `${t.seasons} (${item.seasons.length})`
                      : t.seasons}
                  </button>
                )}
                {canPickRandomEpisode && (
                  <button
                    type="button"
                    data-action-area="randomEpisode"
                    class={`item-button item-button-secondary ${focusArea === 'randomEpisode' ? 'focused' : ''}`}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'randomEpisode' })}
                    onClick={handlePlayRandomEpisode}
                  >
                    <span class="item-button-icon">↻</span>
                    {t.randomEpisode}
                  </button>
                )}
                {hasSeasons && (
                  <button
                    type="button"
                    data-action-area="watching"
                    class={`item-button item-button-secondary ${focusArea === 'watching' ? 'focused' : ''}`}
                    disabled={watchingToggleLoading}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'watching' })}
                    onClick={handleToggleWatching}
                  >
                    <span class="item-button-icon">{isWatching ? '−' : '+'}</span>
                    {isWatching ? t.removeFromWatchlist : t.addToWatchlist}
                  </button>
                )}
                <button
                  type="button"
                  data-action-area="watchlist"
                  class={`item-button item-button-secondary ${focusArea === 'watchlist' ? 'focused' : ''}`}
                  disabled={watchlistLoading}
                  onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'watchlist' })}
                  onClick={handleOpenFolderDialog}
                >
                  <span class="item-button-icon">★</span>
                  {t.addToBookmarks}
                </button>
                {resolvedTrailerUrl && (
                  <button
                    type="button"
                    data-action-area="trailer"
                    class={`item-button item-button-secondary ${focusArea === 'trailer' ? 'focused' : ''}`}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'trailer' })}
                    onClick={() => {
                      if (resolvedTrailerUrl) {
                        triggerTrailerPlayback(`${shell.title} - ${t.trailer}`)
                      }
                    }}
                  >
                    <span class="item-button-icon">▷</span>
                    {t.trailer}
                  </button>
                )}
                {item && (
                  <button
                    type="button"
                    data-action-area="comments"
                    class={`item-button item-button-secondary ${focusArea === 'comments' ? 'focused' : ''}`}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'comments' })}
                    onClick={openCommentsModal}
                  >
                    {t.comments}
                  </button>
                )}
                {item && (
                  <button
                    type="button"
                    data-action-area="voteUp"
                    class={`item-button item-button-secondary item-button-compact ${focusArea === 'voteUp' ? 'focused' : ''} ${userVote === 'up' ? 'is-voted' : ''}`}
                    disabled={voteLoading}
                    aria-label={t.voteLike}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'voteUp' })}
                    onClick={() => { void handleVote(true) }}
                  >
                    👍
                  </button>
                )}
                {item && (
                  <button
                    type="button"
                    data-action-area="voteDown"
                    class={`item-button item-button-secondary item-button-compact ${focusArea === 'voteDown' ? 'focused' : ''} ${userVote === 'down' ? 'is-voted' : ''}`}
                    disabled={voteLoading}
                    aria-label={t.voteDislike}
                    onMouseEnter={() => dispatch({ type: 'SET_FOCUS_AREA', area: 'voteDown' })}
                    onClick={() => { void handleVote(false) }}
                  >
                    👎
                  </button>
                )}
            </div>

            {feedbackNotice && (
              <div class="item-feedback-notice" role="status">{feedbackNotice}</div>
            )}

            {item?.plot && <p class="item-plot-preview">{item.plot}</p>}

            <button
              type="button"
              class="item-scroll-hint"
              onClick={openDetails}
            >
              <span class="item-scroll-hint-icon" aria-hidden="true" />
              <span>{t.fullInfo}</span>
            </button>
          </div>
        </section>

        <section
          ref={detailsPageRef}
          class="item-details-page"
          aria-hidden={!detailsExpanded}
        >
          <button
            type="button"
            class="item-details-back"
            onClick={closeDetails}
          >
            <span class="item-details-back-icon" aria-hidden="true" />
            <span>{t.backToSummary}</span>
          </button>

          <div class="item-details-body">
            <div class="item-details-copy">
              <h2 class="item-details-title">{shell.title}</h2>
              {item?.plot && (
                <>
                  <h3 class="item-details-section-title">{t.synopsis}</h3>
                  <p class="item-plot-full">{item.plot}</p>
                </>
              )}
            </div>
            <ItemDetails
              key={itemId}
              countries={countries}
              directors={directors}
              actors={cast}
              showActorPortraits={Boolean(showActorPortraits && detailsExpanded)}
              maxActorPortraits={12}
              audios={audios}
              subtitles={subtitles}
              focusedDirectorIndex={detailsExpanded && focusArea === 'directors' ? metaFocusIndex : null}
              focusedActorIndex={detailsExpanded && focusArea === 'cast' ? metaFocusIndex : null}
              onHoverDirector={(index) => {
                dispatch({ type: 'SET_FOCUS_AREA', area: 'directors' })
                dispatch({ type: 'SET_META_FOCUS_INDEX', index })
              }}
              onHoverActor={(index) => {
                dispatch({ type: 'SET_FOCUS_AREA', area: 'cast' })
                dispatch({ type: 'SET_META_FOCUS_INDEX', index })
              }}
              onSelectActor={onSelectActor}
              onSelectDirector={onSelectDirector}
            />
          </div>

          <SimilarItems
            items={similarItems}
            focusedIndex={similarFocusIndex}
            isFocused={focusArea === 'similar'}
            cardWidth={similarCardWidth || undefined}
            onHoverItem={(index) => {
              dispatch({ type: 'SET_FOCUS_AREA', area: 'similar' })
              dispatch({ type: 'SET_SIMILAR_FOCUS_INDEX', index })
            }}
            onSelectItem={onSelectItem}
          />
        </section>
      </div>

    </div>

    {showFolderDialog && (
      <FolderDialog
        folders={folders}
        bookmarkedFolderIds={itemFolderIds}
        focusedIndex={folderFocusIndex}
        error={folderDialogError}
        onRetry={() => { void handleOpenFolderDialog() }}
        onSelect={(index: number) => dispatch({ type: 'SET_FOLDER_FOCUS_INDEX', index })}
        onConfirm={handleToggleFolder}
      />
    )}

    {showCommentsModal && (
      <div class="item-comments-overlay" role="dialog" aria-modal="true" aria-label={t.comments}>
        <div class="item-comments-modal" ref={commentsModalRef} tabIndex={-1}>
          <div class="item-comments-header">
            <h2 class="item-comments-title">{t.comments}</h2>
            <span class="item-comments-hint">{t.commentsHint}</span>
          </div>
          <div class="item-comments-list" ref={commentsListRef}>
            {commentsLoading && <LoadingState />}
            {!commentsLoading && commentsError && (
              <div class="item-comments-empty" role="alert">
                <p>{commentsError}</p>
                <button type="button" class="item-button item-button-secondary focused" onClick={loadComments}>
                  {t.retry}
                </button>
              </div>
            )}
            {!commentsLoading && !commentsError && comments.length === 0 && (
              <div class="item-comments-empty">{t.commentsEmpty}</div>
            )}
            {!commentsLoading && !commentsError && comments.map(comment => (
              <article key={comment.id} class="item-comment-card">
                <div class="item-comment-meta">
                  <span class="item-comment-author">{comment.user.name}</span>
                  {comment.created > 0 && (
                    <span class="item-comment-date">{formatUnixDate(comment.created, language)}</span>
                  )}
                  {comment.rating !== undefined && (
                    <span class="item-comment-rating">{comment.rating > 0 ? `+${comment.rating}` : comment.rating}</span>
                  )}
                </div>
                <p class="item-comment-body">{comment.message}</p>
              </article>
            ))}
          </div>
        </div>
      </div>
    )}
    </>
  )
}
