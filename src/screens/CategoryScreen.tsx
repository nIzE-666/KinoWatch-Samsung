import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import {
  getItems,
  getWatching,
  getGenres,
  getCountries,
  getSubtitleLanguages,
  MovieItem,
  ItemsParams,
  Genre,
  Country,
  SubtitleLanguageOption
} from '../api/kinopub'
import { MovieCard } from '../components/MovieCard'
import { GridScreen, scrollElementIntoContainer } from '../components/GridScreen'
import { useKeyboardNavigation, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { LoadingState, LoadingSpinner } from '../components/LoadingSpinner'
import { ErrorState } from '../components/ErrorState'
import { useI18n } from '../i18n'
import { getLocalSettings } from '../storage'
import '../styles/category.css'

export type CategorySortOption = NonNullable<ItemsParams['sort']>

export interface CategoryFilters {
  genreId: number | null
  countryId: number | null
  sort: CategorySortOption
  year: number | null
  only4k: boolean
  kpRatingFrom: number | null
  imdbRatingFrom: number | null
  finishedOnly: boolean
  subtitleLang?: string | null
}

export const DEFAULT_CATEGORY_FILTERS: CategoryFilters = {
  genreId: null,
  countryId: null,
  sort: 'created-',
  year: null,
  only4k: false,
  kpRatingFrom: null,
  imdbRatingFrom: null,
  finishedOnly: false
}

interface CategoryScreenProps {
  categoryId: string
  title: string
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
  initialFocusIndex?: number
  onFocusChange?: (index: number) => void
  initialGenreId?: number | null
  initialFilters?: CategoryFilters | null
  externalFilterNonce?: number
  onFiltersChange?: (filters: CategoryFilters) => void
}

const CATEGORY_PARAMS: Record<string, ItemsParams> = {
  movies: { type: 'movie' },
  series: { type: 'serial' },
  concerts: { type: 'concert' },
  '3d': { type: '3D' },
  docs: { type: 'documovie' },
  tvshows: { type: 'tvshow' },
}

const ITEMS_PER_PAGE = 48
const MAX_HIDE_ANIME_AUTO_PAGES = 3
const MIN_SPARSE_PAGE_ITEMS = 6
const CURRENT_YEAR = new Date().getFullYear()
const YEAR_OPTIONS = Array.from({ length: CURRENT_YEAR - 1969 }, (_, i) => CURRENT_YEAR - i)
const RATING_OPTIONS = [6, 7, 8] as const
const SERIES_TYPES = new Set(['serial', 'docuserial', 'tvshow'])

type FocusArea = 'filter' | 'grid' | 'filterErrorRetry' | 'loadMoreRetry'
type SortOption = CategorySortOption
type FilterKind = 'genre' | 'country' | 'sort' | 'year' | 'quality' | 'subtitles' | 'kp' | 'imdb' | 'finished'

function resolveInitialFilters(
  initialFilters?: CategoryFilters | null,
  initialGenreId?: number | null
): CategoryFilters {
  if (initialFilters) {
    return {
      ...DEFAULT_CATEGORY_FILTERS,
      ...initialFilters,
      genreId: initialFilters.genreId ?? initialGenreId ?? null
    }
  }
  return {
    ...DEFAULT_CATEGORY_FILTERS,
    genreId: initialGenreId ?? null
  }
}

const SORT_OPTIONS: { id: SortOption; labelKey: 'sortNewest' | 'sortRating' | 'sortViews' | 'sortYear' | 'sortTitle' }[] = [
  { id: 'created-', labelKey: 'sortNewest' },
  { id: 'rating-', labelKey: 'sortRating' },
  { id: 'views-', labelKey: 'sortViews' },
  { id: 'year-', labelKey: 'sortYear' },
  { id: 'title', labelKey: 'sortTitle' },
]

const BASE_FILTER_KINDS: FilterKind[] = ['genre', 'country', 'sort', 'year', 'quality', 'subtitles', 'kp', 'imdb']

function ratingLabel(
  value: number | null,
  t: { ratingAny: string; ratingFrom6: string; ratingFrom7: string; ratingFrom8: string }
): string {
  if (value === 6) return t.ratingFrom6
  if (value === 7) return t.ratingFrom7
  if (value === 8) return t.ratingFrom8
  return t.ratingAny
}

export function CategoryScreen({
  categoryId,
  title,
  onSelectItem,
  onNavigateToMenu,
  isActive,
  initialFocusIndex = 0,
  onFocusChange,
  initialGenreId = null,
  initialFilters = null,
  externalFilterNonce = 0,
  onFiltersChange
}: CategoryScreenProps) {
  const { t } = useI18n()
  const [items, setItems] = useState<MovieItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [focusedIndex, setFocusedIndex] = useState(initialFocusIndex)
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const [hasMore, setHasMore] = useState(true)
  const [lastFetchedPage, setLastFetchedPage] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const loadMoreRetryRef = useRef<HTMLButtonElement>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items
  const requestIdRef = useRef(0)
  const watchingAbortRef = useRef<AbortController | null>(null)
  const isFirstRenderRef = useRef(true)
  const prevCategoryIdRef = useRef<string>(categoryId)
  const appliedExternalNonceRef = useRef<number>(externalFilterNonce)
  const categoryIdRef = useRef(categoryId)
  categoryIdRef.current = categoryId
  const lastFetchedPageRef = useRef(0)
  const hasMoreRef = useRef(true)
  const loadingRef = useRef(true)
  const loadingMoreRef = useRef(false)
  const onFocusChangeRef = useRef(onFocusChange)
  onFocusChangeRef.current = onFocusChange
  const onFiltersChangeRef = useRef(onFiltersChange)
  onFiltersChangeRef.current = onFiltersChange
  const initialFiltersRef = useRef(initialFilters)
  initialFiltersRef.current = initialFilters
  const initialGenreIdRef = useRef(initialGenreId)
  initialGenreIdRef.current = initialGenreId
  const { itemsPerRow, cardWidth } = useGridLayout('.category-grid', 240, [items.length])

  const resolvedInitial = resolveInitialFilters(initialFilters, initialGenreId)
  const [genres, setGenres] = useState<Genre[]>([])
  const [countries, setCountries] = useState<Country[]>([])
  const [subtitleLanguages, setSubtitleLanguages] = useState<SubtitleLanguageOption[]>([])
  const [selectedGenre, setSelectedGenre] = useState<number | null>(resolvedInitial.genreId)
  const [selectedCountry, setSelectedCountry] = useState<number | null>(resolvedInitial.countryId)
  const [selectedSort, setSelectedSort] = useState<SortOption>(resolvedInitial.sort)
  const [selectedYear, setSelectedYear] = useState<number | null>(resolvedInitial.year)
  const [only4k, setOnly4k] = useState(resolvedInitial.only4k)
  const [selectedSubtitle, setSelectedSubtitle] = useState<string | null>(resolvedInitial.subtitleLang ?? null)
  const [kpRatingFrom, setKpRatingFrom] = useState<number | null>(resolvedInitial.kpRatingFrom)
  const [imdbRatingFrom, setImdbRatingFrom] = useState<number | null>(resolvedInitial.imdbRatingFrom)
  const [finishedOnly, setFinishedOnly] = useState(resolvedInitial.finishedOnly)
  const [focusArea, setFocusArea] = useState<FocusArea>('grid')
  const [filterFocusIndex, setFilterFocusIndex] = useState(0)
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false)
  const [dropdownFocusIndex, setDropdownFocusIndex] = useState(0)

  const showFilters = categoryId !== 'watching' && !!CATEGORY_PARAMS[categoryId]
  const supportsFinished = SERIES_TYPES.has(CATEGORY_PARAMS[categoryId]?.type || '')
  const filterKinds = useMemo(
    () => (supportsFinished ? [...BASE_FILTER_KINDS, 'finished' as const] : BASE_FILTER_KINDS),
    [supportsFinished]
  )
  const filterCount = filterKinds.length
  const activeFilter = filterKinds[filterFocusIndex] || 'genre'

  useEffect(() => {
    onFocusChangeRef.current?.(focusedIndex)
  }, [focusedIndex])

  useEffect(() => {
    if (appliedExternalNonceRef.current !== externalFilterNonce) return
    const nextFilters: CategoryFilters = {
      genreId: selectedGenre,
      countryId: selectedCountry,
      sort: selectedSort,
      year: selectedYear,
      only4k,
      kpRatingFrom,
      imdbRatingFrom,
      finishedOnly: supportsFinished ? finishedOnly : false
    }
    if (selectedSubtitle !== null || initialFiltersRef.current?.subtitleLang !== undefined) {
      nextFilters.subtitleLang = selectedSubtitle
    }
    onFiltersChangeRef.current?.(nextFilters)
  }, [selectedGenre, selectedCountry, selectedSort, selectedYear, only4k, selectedSubtitle, kpRatingFrom, imdbRatingFrom, finishedOnly, supportsFinished, externalFilterNonce])

  useEffect(() => {
    if (filterFocusIndex >= filterCount) {
      setFilterFocusIndex(Math.max(0, filterCount - 1))
    }
  }, [filterCount, filterFocusIndex])

  useEffect(() => {
    if (showFilters) {
      const categoryType = CATEGORY_PARAMS[categoryId]?.type
      const genreTypeMap: Record<string, string> = {
        'movie': 'movie',
        'serial': 'movie',
        'concert': 'music',
        '3D': 'movie',
        'documovie': 'docu',
        'tvshow': 'tvshow'
      }
      const genreType = categoryType ? genreTypeMap[categoryType] : null
      getGenres().then(allGenres => {
        const filtered = genreType
          ? allGenres.filter(g => g.type === genreType)
          : allGenres
        setGenres(filtered)
      }).catch(err => {
        if (import.meta.env.DEV) console.error('getGenres failed:', err)
      })
      getCountries().then(setCountries).catch(err => {
        if (import.meta.env.DEV) console.error('getCountries failed:', err)
      })
      if (typeof getSubtitleLanguages === 'function') {
        getSubtitleLanguages().then(setSubtitleLanguages).catch(err => {
          if (import.meta.env.DEV) console.error('getSubtitleLanguages failed:', err)
        })
      }
    }
  }, [showFilters, categoryId])

  const loadItems = useCallback(async (page: number, append: boolean = false) => {
    const requestId = ++requestIdRef.current
    watchingAbortRef.current?.abort()
    watchingAbortRef.current = null
    if (append) {
      loadingMoreRef.current = true
      setLoadingMore(true)
      setLoadMoreError(null)
    } else {
      loadingRef.current = true
      loadingMoreRef.current = false
      setLoading(true)
      setLoadingMore(false)
      setLoadError(null)
      setLoadMoreError(null)
    }

    try {
      if (categoryId === 'watching') {
        const abort = typeof AbortController !== 'undefined' ? new AbortController() : null
        watchingAbortRef.current = abort
        const signalOpt = abort ? { signal: abort.signal } : {}
        const watchingItems = await getWatching({ enrich: false, ...signalOpt })
        if (requestIdRef.current !== requestId || abort?.signal.aborted) return
        setItems(watchingItems)
        lastFetchedPageRef.current = 1
        hasMoreRef.current = false
        setHasMore(false)
        setLoadError(null)
        setFocusArea(prev => (prev === 'filterErrorRetry' || prev === 'loadMoreRetry' ? 'grid' : prev))
        void getWatching({ concurrency: 3, ...signalOpt }).then(enrichedItems => {
          if (requestIdRef.current === requestId && categoryIdRef.current === 'watching' && !abort?.signal.aborted) {
            setItems(enrichedItems)
          }
        }).catch(err => {
          if (requestIdRef.current !== requestId || abort?.signal.aborted) return
          if (import.meta.env.DEV) console.error('Failed to enrich continue watching:', err)
        })
      } else {
        const params = CATEGORY_PARAMS[categoryId]
        if (params) {
          const conditions: string[] = []
          if (kpRatingFrom) conditions.push(`kinopoisk_rating>=${kpRatingFrom}`)
          if (imdbRatingFrom) conditions.push(`imdb_rating>=${imdbRatingFrom}`)
          const filterParams: ItemsParams = {
            ...params,
            page,
            perpage: ITEMS_PER_PAGE,
            sort: selectedSort,
            ...(selectedGenre && { genre: selectedGenre }),
            ...(selectedCountry && { country: selectedCountry }),
            ...(selectedYear && { year: String(selectedYear) }),
            ...(only4k && { quality: '4k' }),
            ...(selectedSubtitle && { subtitles: selectedSubtitle }),
            ...(supportsFinished && finishedOnly && { finished: 1 }),
            ...(conditions.length > 0 && { conditions })
          }
          const hideAnimeActive = typeof getLocalSettings === 'function' && Boolean(getLocalSettings().hideAnime)
          let nextPage = page
          let lastFetchedPage = page - 1
          let totalPages = page
          const collected: MovieItem[] = []
          const seenIds = new Set<number>()
          const maxPagesToFetch = hideAnimeActive ? MAX_HIDE_ANIME_AUTO_PAGES : 1

          for (let attempt = 0; attempt < maxPagesToFetch; attempt += 1) {
            let response
            try {
              response = await getItems({ ...filterParams, page: nextPage })
            } catch (pageErr) {
              if (requestIdRef.current !== requestId) return
              if (append && lastFetchedPage >= page) {
                if (collected.length > 0) {
                  setItems(prev => {
                    const existing = new Set(prev.map(entry => entry.id))
                    return [...prev, ...collected.filter(entry => !existing.has(entry.id))]
                  })
                }
                lastFetchedPageRef.current = lastFetchedPage
                setLastFetchedPage(lastFetchedPage)
                hasMoreRef.current = lastFetchedPage < totalPages
                setHasMore(lastFetchedPage < totalPages)
                setLoadMoreError(t.errorLoading)
                return
              }
              throw pageErr
            }
            if (requestIdRef.current !== requestId) return
            lastFetchedPage = nextPage
            totalPages = response.pagination.total
            for (const entry of response.items) {
              if (!seenIds.has(entry.id)) {
                seenIds.add(entry.id)
                collected.push(entry)
              }
            }
            if (!hideAnimeActive || collected.length >= MIN_SPARSE_PAGE_ITEMS || lastFetchedPage >= totalPages) {
              break
            }
            if (attempt + 1 < maxPagesToFetch) {
              nextPage += 1
            }
          }

          if (requestIdRef.current !== requestId) return
          const nextHasMore = lastFetchedPage < totalPages
          let resultingCount = collected.length
          if (append) {
            const existing = new Set(itemsRef.current.map(entry => entry.id))
            const nextList = [...itemsRef.current, ...collected.filter(entry => !existing.has(entry.id))]
            resultingCount = nextList.length
            setItems(nextList)
          } else {
            setItems(collected)
          }
          lastFetchedPageRef.current = lastFetchedPage
          setLastFetchedPage(lastFetchedPage)
          hasMoreRef.current = nextHasMore
          setHasMore(nextHasMore)
          setLoadError(null)
          setLoadMoreError(null)
          if (resultingCount === 0 && nextHasMore) {
            setFocusArea(prev => (prev === 'filter' ? prev : 'loadMoreRetry'))
          } else {
            setFocusArea(prev => (prev === 'filterErrorRetry' || prev === 'loadMoreRetry' ? 'grid' : prev))
          }
        }
      }
    } catch (err) {
      if (requestIdRef.current !== requestId) return
      if (import.meta.env.DEV) console.error('Failed to load category:', err)
      if (append) {
        setLoadMoreError(t.errorLoading)
      } else {
        setLoadError(t.errorLoading)
        if (itemsRef.current.length > 0) {
          setFocusArea('filterErrorRetry')
        } else {
          setFilterDropdownOpen(false)
          setFocusArea('grid')
        }
      }
    } finally {
      if (requestIdRef.current === requestId) {
        loadingRef.current = false
        loadingMoreRef.current = false
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [categoryId, selectedGenre, selectedCountry, selectedSort, selectedYear, only4k, selectedSubtitle, kpRatingFrom, imdbRatingFrom, finishedOnly, supportsFinished, t.errorLoading])

  useEffect(() => {
    const isFirstRender = isFirstRenderRef.current
    isFirstRenderRef.current = false
    const categoryChanged = prevCategoryIdRef.current !== categoryId
    const externalNonceChanged = appliedExternalNonceRef.current !== externalFilterNonce
    prevCategoryIdRef.current = categoryId
    appliedExternalNonceRef.current = externalFilterNonce

    if (categoryChanged || externalNonceChanged) {
      const next = resolveInitialFilters(initialFiltersRef.current, initialGenreIdRef.current)
      const nextSubtitle = next.subtitleLang ?? null
      const filtersDiffer =
        selectedGenre !== next.genreId ||
        selectedCountry !== next.countryId ||
        selectedSort !== next.sort ||
        selectedYear !== next.year ||
        only4k !== next.only4k ||
        selectedSubtitle !== nextSubtitle ||
        kpRatingFrom !== next.kpRatingFrom ||
        imdbRatingFrom !== next.imdbRatingFrom ||
        finishedOnly !== next.finishedOnly

      if (categoryChanged) {
        setItems([])
      }
      lastFetchedPageRef.current = 0
      setLastFetchedPage(0)
      hasMoreRef.current = true
      setHasMore(true)
      setLoadError(null)
      setLoadMoreError(null)
      setFocusedIndex(0)
      setFocusArea('grid')
      setFilterFocusIndex(0)
      setFilterDropdownOpen(false)

      if (filtersDiffer) {
        setSelectedGenre(next.genreId)
        setSelectedCountry(next.countryId)
        setSelectedSort(next.sort)
        setSelectedYear(next.year)
        setOnly4k(next.only4k)
        setSelectedSubtitle(nextSubtitle)
        setKpRatingFrom(next.kpRatingFrom)
        setImdbRatingFrom(next.imdbRatingFrom)
        setFinishedOnly(next.finishedOnly)
        return
      }
    } else if (!isFirstRender) {
      setFocusedIndex(0)
    }

    lastFetchedPageRef.current = 0
    setLastFetchedPage(0)
    hasMoreRef.current = true
    setHasMore(true)
    void loadItems(1, false)
    // initialFilters / initialGenreId are read via refs only on category change or explicit externalFilterNonce bump
    // so parent echo of onFiltersChange never triggers a redundant reload.
  }, [categoryId, externalFilterNonce, selectedGenre, selectedCountry, selectedSort, selectedYear, only4k, selectedSubtitle, kpRatingFrom, imdbRatingFrom, finishedOnly, loadItems])

  useEffect(() => {
    if (items.length > 0 && focusedIndex >= items.length) {
      setFocusedIndex(items.length - 1)
    }
  }, [items.length, focusedIndex])

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
      watchingAbortRef.current?.abort()
      watchingAbortRef.current = null
    }
  }, [])

  const loadMore = useCallback(() => {
    if (loadingRef.current || loadingMoreRef.current || !hasMoreRef.current) return
    if (lastFetchedPageRef.current < 1) return
    const nextPage = lastFetchedPageRef.current + 1
    loadingMoreRef.current = true
    void loadItems(nextPage, true)
  }, [loadItems])

  const retryLoad = useCallback(() => {
    void loadItems(1, false)
  }, [loadItems])

  const dropdownOptionCount = useMemo(() => {
    switch (activeFilter) {
      case 'genre': return genres.length + 1
      case 'country': return countries.length + 1
      case 'sort': return SORT_OPTIONS.length
      case 'year': return YEAR_OPTIONS.length + 1
      case 'quality': return 2
      case 'subtitles': return subtitleLanguages.length + 1
      case 'kp':
      case 'imdb': return RATING_OPTIONS.length + 1
      case 'finished': return 2
      default: return 0
    }
  }, [activeFilter, genres.length, countries.length, subtitleLanguages.length])

  const applyDropdownSelection = useCallback((index: number) => {
    switch (activeFilter) {
      case 'genre':
        setSelectedGenre(index === 0 ? null : genres[index - 1]?.id || null)
        break
      case 'country':
        setSelectedCountry(index === 0 ? null : countries[index - 1]?.id || null)
        break
      case 'sort':
        setSelectedSort(SORT_OPTIONS[index]?.id || 'created-')
        break
      case 'year':
        setSelectedYear(index === 0 ? null : YEAR_OPTIONS[index - 1] || null)
        break
      case 'quality':
        setOnly4k(index === 1)
        break
      case 'subtitles':
        setSelectedSubtitle(index === 0 ? null : subtitleLanguages[index - 1]?.id || null)
        break
      case 'kp':
        setKpRatingFrom(index === 0 ? null : RATING_OPTIONS[index - 1] || null)
        break
      case 'imdb':
        setImdbRatingFrom(index === 0 ? null : RATING_OPTIONS[index - 1] || null)
        break
      case 'finished':
        setFinishedOnly(index === 1)
        break
    }
    setFilterDropdownOpen(false)
  }, [activeFilter, genres, countries, subtitleLanguages])

  const openDropdown = useCallback((kind: FilterKind = activeFilter) => {
    let initial = 0
    if (kind === 'genre') {
      initial = selectedGenre ? genres.findIndex(g => g.id === selectedGenre) + 1 : 0
    } else if (kind === 'country') {
      initial = selectedCountry ? countries.findIndex(c => c.id === selectedCountry) + 1 : 0
    } else if (kind === 'sort') {
      initial = Math.max(0, SORT_OPTIONS.findIndex(o => o.id === selectedSort))
    } else if (kind === 'year') {
      initial = selectedYear ? YEAR_OPTIONS.indexOf(selectedYear) + 1 : 0
    } else if (kind === 'quality') {
      initial = only4k ? 1 : 0
    } else if (kind === 'subtitles') {
      initial = selectedSubtitle ? subtitleLanguages.findIndex(s => s.id === selectedSubtitle) + 1 : 0
    } else if (kind === 'kp') {
      initial = kpRatingFrom ? RATING_OPTIONS.indexOf(kpRatingFrom as 6 | 7 | 8) + 1 : 0
    } else if (kind === 'imdb') {
      initial = imdbRatingFrom ? RATING_OPTIONS.indexOf(imdbRatingFrom as 6 | 7 | 8) + 1 : 0
    } else if (kind === 'finished') {
      initial = finishedOnly ? 1 : 0
    }
    setDropdownFocusIndex(Math.max(0, initial))
    setFilterDropdownOpen(true)
  }, [activeFilter, selectedGenre, selectedCountry, selectedSort, selectedYear, only4k, selectedSubtitle, kpRatingFrom, imdbRatingFrom, finishedOnly, genres, countries, subtitleLanguages])

  const hasEmptyMore = !loading && !loadError && items.length === 0 && hasMore && lastFetchedPage >= 1

  const handlers = useMemo(() => {
    const itemCount = items.length
    const currentRow = Math.floor(focusedIndex / itemsPerRow)
    const totalRows = Math.ceil(itemCount / itemsPerRow)

    if (focusArea === 'filter' && filterDropdownOpen) {
      return {
        onUp: () => setDropdownFocusIndex(prev => Math.max(0, prev - 1)),
        onDown: () => setDropdownFocusIndex(prev => Math.min(dropdownOptionCount - 1, prev + 1)),
        onBack: () => setFilterDropdownOpen(false),
        onEnter: () => applyDropdownSelection(dropdownFocusIndex)
      }
    }

    if (focusArea === 'filter') {
      return {
        onLeft: () => {
          if (filterFocusIndex > 0) {
            setFilterFocusIndex(prev => prev - 1)
          } else {
            onNavigateToMenu()
          }
        },
        onRight: () => setFilterFocusIndex(prev => Math.min(filterCount - 1, prev + 1)),
        onDown: () => {
          if (loadError && items.length > 0 && !loading) {
            setFocusArea('filterErrorRetry')
          } else if (items.length > 0) {
            setFocusArea('grid')
          } else if (hasEmptyMore) {
            setFocusArea('loadMoreRetry')
          }
        },
        onBack: () => {
          if (items.length > 0) {
            setFocusArea('grid')
          } else if (hasEmptyMore) {
            setFocusArea('loadMoreRetry')
          } else {
            onNavigateToMenu()
          }
        },
        onEnter: openDropdown
      }
    }

    if (focusArea === 'filterErrorRetry') {
      return {
        onLeft: onNavigateToMenu,
        onUp: showFilters ? () => setFocusArea('filter') : undefined,
        onDown: items.length > 0 ? () => setFocusArea('grid') : undefined,
        onBack: items.length > 0 ? () => setFocusArea('grid') : onNavigateToMenu,
        onEnter: retryLoad
      }
    }

    if (focusArea === 'loadMoreRetry') {
      return {
        onLeft: onNavigateToMenu,
        onUp: () => {
          if (items.length > 0) {
            setScrollWithFocus(true)
            setFocusArea('grid')
          } else if (showFilters) {
            setFocusArea('filter')
          }
        },
        onBack: onNavigateToMenu,
        onEnter: loadMore
      }
    }

    // While initial page 1 is loading or truly empty (no more pages), block grid pagination and selection —
    // when hideAnime filtered all initial pages but more pages remain, allow D-pad Load more (#38).
    if ((loading && itemCount === 0) || itemCount === 0) {
      return {
        onLeft: onNavigateToMenu,
        onBack: onNavigateToMenu,
        onUp: showFilters ? () => setFocusArea('filter') : undefined,
        onDown: hasEmptyMore ? () => setFocusArea('loadMoreRetry') : undefined,
        onEnter: hasEmptyMore ? loadMore : undefined
      }
    }

    const setFocusedIndexFromKeys = (index: number) => {
      setScrollWithFocus(true)
      setFocusedIndex(index)
    }

    const gridHandlers = createGridNavigationHandlers({
      itemCount,
      itemsPerRow,
      focusedIndex,
      setFocusedIndex: setFocusedIndexFromKeys,
      onSelect: (index) => {
        const item = items[index]
        if (item) {
          onSelectItem(item.id, item)
        }
      },
      onLeftEdge: onNavigateToMenu,
      onTopEdge: () => {
        if (loadError && !loading) {
          setFocusArea('filterErrorRetry')
        } else if (showFilters) {
          setFocusArea('filter')
        }
      }
    })

    return {
      ...gridHandlers,
      onBack: onNavigateToMenu,
      onDown: () => {
        if (currentRow >= totalRows - 1 && loadMoreError && !loadingMore) {
          setFocusArea('loadMoreRetry')
          return
        }
        gridHandlers.onDown?.()
        if (!loading && !loadMoreError && itemCount > 0 && currentRow >= totalRows - 2 && hasMore) {
          loadMore()
        }
      }
    }
  }, [items, focusedIndex, loading, loadingMore, loadError, loadMoreError, onNavigateToMenu, onSelectItem, itemsPerRow, hasMore, hasEmptyMore, loadMore, retryLoad, focusArea, filterFocusIndex, filterCount, filterDropdownOpen, dropdownFocusIndex, dropdownOptionCount, applyDropdownSelection, openDropdown, showFilters])

  const showFullError = Boolean(loadError) && items.length === 0 && !loading
  useKeyboardNavigation(handlers, isActive && !showFullError)

  useLayoutEffect(() => {
    if (focusArea === 'loadMoreRetry' && loadMoreRetryRef.current) {
      scrollElementIntoContainer(containerRef.current, loadMoreRetryRef.current, 24)
    }
  }, [focusArea, loadMoreError, hasEmptyMore])

  useEffect(() => {
    if (filterDropdownOpen) {
      const dropdown = document.querySelector('.category-filter-dropdown') as HTMLElement
      const focusedOption = dropdown?.querySelector('.category-filter-option.focused') as HTMLElement
      if (dropdown && focusedOption) {
        const optionTop = focusedOption.offsetTop
        const optionHeight = focusedOption.offsetHeight
        const dropdownHeight = dropdown.clientHeight
        const scrollTop = dropdown.scrollTop
        if (optionTop < scrollTop) {
          dropdown.scrollTop = optionTop
        } else if (optionTop + optionHeight > scrollTop + dropdownHeight) {
          dropdown.scrollTop = optionTop + optionHeight - dropdownHeight
        }
      }
    }
  }, [dropdownFocusIndex, filterDropdownOpen])

  const handleHoverIndex = useCallback((index: number) => {
    setScrollWithFocus(false)
    setFocusArea('grid')
    setFocusedIndex(index)
  }, [])

  const handleSelectIndex = useCallback((index: number) => {
    const item = itemsRef.current[index]
    if (item) onSelectItem(item.id, item)
  }, [onSelectItem])

  const renderCategoryItem = useCallback((item: MovieItem, index: number, focused: boolean) => (
    <MovieCard
      movie={item}
      index={index}
      focused={focused}
      onHoverIndex={handleHoverIndex}
      onSelectIndex={handleSelectIndex}
    />
  ), [handleHoverIndex, handleSelectIndex])

  if (loading && items.length === 0 && !showFilters) {
    return (
      <div class="category-screen">
        <h1 class="category-title">{title}</h1>
        <LoadingState />
      </div>
    )
  }

  if (loadError && items.length === 0 && !loading && !showFilters) {
    return (
      <div class="category-screen">
        <h1 class="category-title">{title}</h1>
        <ErrorState
          message={loadError}
          onRetry={retryLoad}
          onBack={onNavigateToMenu}
          onNavigateToMenu={onNavigateToMenu}
          isActive={isActive}
        />
      </div>
    )
  }

  const selectedGenreTitle = selectedGenre ? genres.find(g => g.id === selectedGenre)?.title : null
  const selectedCountryTitle = selectedCountry ? countries.find(c => c.id === selectedCountry)?.title : null
  const selectedSubtitleTitle = selectedSubtitle
    ? (subtitleLanguages.find(s => s.id === selectedSubtitle)?.title || selectedSubtitle)
    : null
  const selectedSortLabel = t[SORT_OPTIONS.find(o => o.id === selectedSort)?.labelKey || 'sortNewest']

  const renderDropdown = (kind: FilterKind) => {
    if (!(focusArea === 'filter' && activeFilter === kind && filterDropdownOpen)) return null

    const option = (index: number, label: string, key?: string | number) => (
      <div
        key={key ?? index}
        class={`category-filter-option ${dropdownFocusIndex === index ? 'focused' : ''}`}
        onMouseEnter={() => setDropdownFocusIndex(index)}
        onClick={(event) => {
          event.stopPropagation()
          applyDropdownSelection(index)
        }}
      >
        {label}
      </div>
    )

    if (kind === 'genre') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.allGenres)}
          {genres.map((genre, idx) => option(idx + 1, genre.title, genre.id))}
        </div>
      )
    }
    if (kind === 'country') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.allCountries)}
          {countries.map((country, idx) => option(idx + 1, country.title, country.id))}
        </div>
      )
    }
    if (kind === 'sort') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {SORT_OPTIONS.map((sortOption, idx) => option(idx, t[sortOption.labelKey], sortOption.id))}
        </div>
      )
    }
    if (kind === 'year') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.allYears)}
          {YEAR_OPTIONS.map((year, idx) => option(idx + 1, String(year), year))}
        </div>
      )
    }
    if (kind === 'quality') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.allQualities)}
          {option(1, t.filter4k)}
        </div>
      )
    }
    if (kind === 'subtitles') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.allSubtitles)}
          {subtitleLanguages.map((lang, idx) => option(idx + 1, lang.title, lang.id))}
        </div>
      )
    }
    if (kind === 'kp' || kind === 'imdb') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.ratingAny)}
          {RATING_OPTIONS.map((rating, idx) => option(idx + 1, ratingLabel(rating, t), rating))}
        </div>
      )
    }
    if (kind === 'finished') {
      return (
        <div class="category-filter-dropdown" onClick={(event) => event.stopPropagation()}>
          {option(0, t.finishedAny)}
          {option(1, t.finishedOnly)}
        </div>
      )
    }
    return null
  }

  const filterDefs: { kind: FilterKind; label: string; value: string }[] = [
    { kind: 'genre', label: t.genre, value: selectedGenreTitle || t.allGenres },
    { kind: 'country', label: t.country, value: selectedCountryTitle || t.allCountries },
    { kind: 'sort', label: t.sort, value: selectedSortLabel },
    { kind: 'year', label: t.year, value: selectedYear ? String(selectedYear) : t.allYears },
    { kind: 'quality', label: t.quality, value: only4k ? t.filter4k : t.allQualities },
    { kind: 'subtitles', label: t.subtitles, value: selectedSubtitleTitle || t.allSubtitles },
    { kind: 'kp', label: t.filterKp, value: ratingLabel(kpRatingFrom, t) },
    { kind: 'imdb', label: t.filterImdb, value: ratingLabel(imdbRatingFrom, t) },
    ...(supportsFinished
      ? [{ kind: 'finished' as const, label: t.filterFinished, value: finishedOnly ? t.finishedOnly : t.finishedAny }]
      : []),
  ]

  return (
    <GridScreen
      title={title}
      loading={loading}
      items={items}
      focusedIndex={focusArea === 'grid' ? focusedIndex : -1}
      itemsPerRow={itemsPerRow}
      scrollToFocused={scrollWithFocus && focusArea === 'grid'}
      renderItem={renderCategoryItem}
      getItemKey={(item) => item.id}
      emptyMessage={hasEmptyMore ? '' : t.errorNoItems}
      error={loadError}
      onRetry={retryLoad}
      onErrorBack={onNavigateToMenu}
      onNavigateToMenu={onNavigateToMenu}
      errorActive={isActive && showFullError}
      containerRef={containerRef}
      cardWidth={cardWidth}
      trailing={loading && items.length > 0 ? (
        <div class="category-refresh-status" role="status" aria-label={t.loading}>
          <LoadingSpinner size="sm" />
        </div>
      ) : null}
      header={(showFilters || (loadError && items.length > 0 && !loading)) && (
        <>
          {showFilters && (
            <div class="category-filters">
              {filterDefs.map((filter, index) => (
                <div
                  key={filter.kind}
                  class={`category-filter ${focusArea === 'filter' && filterFocusIndex === index ? 'focused' : ''}`}
                  onMouseEnter={() => {
                    setFocusArea('filter')
                    setFilterFocusIndex(index)
                  }}
                  onClick={() => {
                    setFocusArea('filter')
                    setFilterFocusIndex(index)
                    openDropdown(filter.kind)
                  }}
                >
                  <span class="category-filter-label">{filter.label}:</span>
                  <span class="category-filter-value">{filter.value}</span>
                  {renderDropdown(filter.kind)}
                </div>
              ))}
            </div>
          )}
          {loadError && items.length > 0 && !loading && (
            <div class="category-filter-error" role="alert">
              <span class="error-message">{loadError}</span>
              <button
                type="button"
                class={`error-retry-button ${focusArea === 'filterErrorRetry' ? 'focused' : ''}`}
                onMouseEnter={() => setFocusArea('filterErrorRetry')}
                onClick={retryLoad}
              >
                {t.retry}
              </button>
            </div>
          )}
        </>
      )}
      footer={loadingMore ? (
        <div class="category-loading-more">
          <div class="category-spinner-small" />
          <span>{t.loadingMore}</span>
        </div>
      ) : loadMoreError ? (
        <div class="category-load-more-error" role="alert">
          <span class="error-message">{loadMoreError}</span>
          <button
            ref={loadMoreRetryRef}
            type="button"
            class={`error-retry-button ${focusArea === 'loadMoreRetry' ? 'focused' : ''}`}
            onMouseEnter={() => setFocusArea('loadMoreRetry')}
            onClick={loadMore}
          >
            {t.retry}
          </button>
        </div>
      ) : hasEmptyMore ? (
        <div class="category-load-more-error">
          <button
            ref={loadMoreRetryRef}
            type="button"
            class={`error-retry-button ${focusArea === 'loadMoreRetry' ? 'focused' : ''}`}
            onMouseEnter={() => setFocusArea('loadMoreRetry')}
            onClick={loadMore}
          >
            {t.loadMore}
          </button>
        </div>
      ) : null}
    />
  )
}
