import { useState, useEffect, useCallback, useRef, useMemo } from 'preact/hooks'
import { searchItems, getContentTypes, MovieItem, ContentType } from '../api/kinopub'
import { getContentTypesCache, saveContentTypesCache } from '../storage'
import { MovieCard } from '../components/MovieCard'
import { useKeyboardNavigation, useScrollToFocused, useGridLayout, createGridNavigationHandlers } from '../hooks'
import { LoadingState, LoadingSpinner } from '../components/LoadingSpinner'
import { useI18n } from '../i18n'
import { MovieSortMode, sortMovieItems } from '../utils/sortMovies'
import '../styles/search.css'
import '../styles/collections.css'

/** LG Magic Remote: yellow=3, blue=4 dots (same language as collections/player). */
function RemoteKeyDots({ count }: { count: 3 | 4 }) {
  return (
    <span class={`collections-hint-key-dots dots-${count}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} class="collections-hint-key-dot" />
      ))}
    </span>
  )
}

export type SearchField = 'title' | 'director' | 'actor' | undefined

export interface SearchScreenState {
  query: string
  field: SearchField
  type: string | null
}

export const DEFAULT_SEARCH_STATE: SearchScreenState = {
  query: '',
  field: undefined,
  type: null
}

interface SearchScreenProps {
  onBack: () => void
  exitDirectlyOnBack?: boolean
  onSelectItem: (itemId: number, preview?: MovieItem) => void
  onNavigateToMenu: () => void
  isActive: boolean
  initialQuery?: string
  initialField?: 'title' | 'director' | 'actor'
  initialState?: SearchScreenState | null
  initialFocusIndex?: number
  onStateChange?: (state: SearchScreenState) => void
  onFocusChange?: (index: number) => void
}

type FocusArea = 'query' | 'filter' | 'field' | 'results' | 'retry'
type FilterTarget = 'type' | 'field'

const SEARCH_FIELDS: { id: SearchField; labelKey: 'searchFieldAny' | 'searchFieldTitle' | 'searchFieldActor' | 'searchFieldDirector' }[] = [
  { id: undefined, labelKey: 'searchFieldAny' },
  { id: 'title', labelKey: 'searchFieldTitle' },
  { id: 'actor', labelKey: 'searchFieldActor' },
  { id: 'director', labelKey: 'searchFieldDirector' },
]

function buildSearchQueryKey(query: string, type: string | null, field: SearchField): string {
  return `${query.trim()}\u0000${type || ''}\u0000${field || ''}`
}

function resolveInitialState(
  initialState?: SearchScreenState | null,
  initialQuery?: string,
  initialField?: 'title' | 'director' | 'actor'
): SearchScreenState {
  if (initialState) {
    return {
      ...DEFAULT_SEARCH_STATE,
      ...initialState,
      query: initialState.query || initialQuery || '',
      field: initialState.field ?? initialField
    }
  }
  return {
    ...DEFAULT_SEARCH_STATE,
    query: initialQuery || '',
    field: initialField
  }
}

export function SearchScreen({
  onBack,
  exitDirectlyOnBack = false,
  onSelectItem,
  onNavigateToMenu,
  isActive,
  initialQuery = '',
  initialField,
  initialState = null,
  initialFocusIndex = 0,
  onStateChange,
  onFocusChange
}: SearchScreenProps) {
  const { t } = useI18n()
  const resolved = resolveInitialState(initialState, initialQuery, initialField)
  const [query, setQuery] = useState(resolved.query)
  const [searchField, setSearchField] = useState<SearchField>(resolved.field)
  const [results, setResults] = useState<MovieItem[]>([])
  const [resultsQueryKey, setResultsQueryKey] = useState<string | null>(null)
  const [sortMode, setSortMode] = useState<MovieSortMode>('default')
  const [loading, setLoading] = useState(false)
  const [searchFailed, setSearchFailed] = useState(false)
  const [focusArea, setFocusArea] = useState<FocusArea>(resolved.query.trim().length >= 2 ? 'results' : 'query')
  const [resultIndex, setResultIndex] = useState(initialFocusIndex)
  const [hasSearched, setHasSearched] = useState(false)
  /** Pointer hover must not auto-scroll — near the edge it cascades endlessly. */
  const [scrollWithFocus, setScrollWithFocus] = useState(true)
  const searchTimeoutRef = useRef<number | null>(null)
  const requestIdRef = useRef(0)
  const skipDebounceRef = useRef(resolved.query.trim().length >= 2)
  const resultsContainerRef = useRef<HTMLDivElement>(null)
  const queryInputRef = useRef<HTMLInputElement>(null)
  const filterDropdownRef = useRef<HTMLDivElement>(null)
  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange
  const onFocusChangeRef = useRef(onFocusChange)
  onFocusChangeRef.current = onFocusChange
  const [contentTypes, setContentTypes] = useState<ContentType[]>([])
  const [selectedType, setSelectedType] = useState<string | null>(resolved.type)
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false)
  const [filterDropdownIndex, setFilterDropdownIndex] = useState(0)
  const [activeFilter, setActiveFilter] = useState<FilterTarget>('type')
  const currentQueryKey = buildSearchQueryKey(query, selectedType, searchField)
  const currentQueryKeyRef = useRef(currentQueryKey)
  currentQueryKeyRef.current = currentQueryKey
  const resultsQueryKeyRef = useRef(resultsQueryKey)
  resultsQueryKeyRef.current = resultsQueryKey
  const resultsMatchCurrentQuery = resultsQueryKey !== null && resultsQueryKey === currentQueryKey
  const displayedResults = useMemo(
    () => sortMovieItems(results, sortMode),
    [results, sortMode]
  )
  const displayedResultsRef = useRef(displayedResults)
  displayedResultsRef.current = displayedResults
  const focusAreaRef = useRef(focusArea)
  focusAreaRef.current = focusArea

  const handleHoverResult = useCallback((index: number) => {
    setScrollWithFocus(false)
    // Keep IME open while typing — cards often appear under the pointer.
    if (focusAreaRef.current === 'query' || document.activeElement === queryInputRef.current) {
      return
    }
    setFocusArea('results')
    setResultIndex(index)
  }, [])

  const handleSelectResult = useCallback((index: number) => {
    if (resultsQueryKeyRef.current !== currentQueryKeyRef.current) return
    const item = displayedResultsRef.current[index]
    if (item) onSelectItem(item.id, item)
  }, [onSelectItem])
  const { itemsPerRow: resultsPerRow, cardWidth } = useGridLayout(
    '.search-results-grid',
    240,
    [displayedResults.length, loading, hasSearched],
    resultsContainerRef
  )

  const setResultsSort = useCallback((mode: MovieSortMode) => {
    setSortMode(prev => (prev === mode ? 'default' : mode))
    setResultIndex(0)
  }, [])

  useEffect(() => {
    onStateChangeRef.current?.({
      query,
      field: searchField,
      type: selectedType
    })
  }, [query, searchField, selectedType])

  useEffect(() => {
    onFocusChangeRef.current?.(resultIndex)
  }, [resultIndex])

  useEffect(() => {
    const cached = getContentTypesCache()
    if (cached) {
      setContentTypes(cached)
      return
    }

    getContentTypes()
      .then(types => {
        setContentTypes(types)
        saveContentTypesCache(types)
      })
      .catch(err => {
        if (import.meta.env.DEV) console.error('getContentTypes failed:', err)
      })
  }, [])

  // Blur input when screen loses active focus. Focus input on initial empty-query
  // mount only; navigating back to the query row via D-pad enters navigation mode
  // (press OK/Enter or click to re-enter text editing).
  const autoFocusedInitialRef = useRef(false)
  useEffect(() => {
    if (!isActive) {
      queryInputRef.current?.blur()
      return
    }
    if (!autoFocusedInitialRef.current) {
      autoFocusedInitialRef.current = true
      if (focusAreaRef.current === 'query' && !resolved.query.trim()) {
        queryInputRef.current?.focus()
      }
    }
  }, [isActive, resolved.query])

  const leaveQueryForNavigation = useCallback((next: FocusArea) => {
    queryInputRef.current?.blur()
    setFocusArea(next)
  }, [])

  const performSearch = useCallback(async (searchQuery: string, type: string | null, field: SearchField) => {
    const requestId = ++requestIdRef.current
    const queryKey = buildSearchQueryKey(searchQuery, type, field)
    if (!searchQuery.trim()) {
      setResults([])
      setResultsQueryKey(null)
      setHasSearched(false)
      setSearchFailed(false)
      setLoading(false)
      return
    }

    setLoading(true)
    setHasSearched(true)
    setSearchFailed(false)
    try {
      const response = await searchItems({
        q: searchQuery,
        perpage: 48,
        type: type || undefined,
        field
      })
      if (requestIdRef.current !== requestId || currentQueryKeyRef.current !== queryKey) return
      setResults(response.items)
      setResultsQueryKey(queryKey)
      setSearchFailed(false)
      setResultIndex(prev => {
        if (response.items.length === 0) return 0
        return Math.min(prev, response.items.length - 1)
      })
      if (focusAreaRef.current === 'retry') {
        setFocusArea(response.items.length > 0 ? 'results' : 'query')
      } else if (focusAreaRef.current === 'results' && response.items.length === 0) {
        setFocusArea('query')
      }
    } catch (err) {
      if (requestIdRef.current !== requestId || currentQueryKeyRef.current !== queryKey) return
      if (import.meta.env.DEV) console.error('Search failed:', err)
      setResults([])
      setResultsQueryKey(null)
      setSearchFailed(true)
      if (focusAreaRef.current === 'results') {
        setFocusArea('retry')
      }
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [])

  const retrySearch = useCallback(() => {
    if (query.trim().length >= 2) {
      void performSearch(query, selectedType, searchField)
    }
  }, [query, selectedType, searchField, performSearch])

  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current)
    }
    // Invalidate any in-flight search immediately whenever query or filters change,
    // before the 500ms debounce timer fires, so slow responses for a superseded query are discarded.
    requestIdRef.current += 1

    if (query.trim().length >= 2) {
      const delay = skipDebounceRef.current ? 0 : 500
      skipDebounceRef.current = false
      searchTimeoutRef.current = window.setTimeout(() => {
        void performSearch(query, selectedType, searchField)
      }, delay)
    } else {
      setLoading(false)
      setSearchFailed(false)
      setResults([])
      setResultsQueryKey(null)
      setHasSearched(false)
    }

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current)
      }
    }
  }, [query, selectedType, searchField, performSearch])

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

  const isQueryInputFocused = useCallback(() => {
    return document.activeElement === queryInputRef.current
  }, [])

  const typeOptions = useMemo(() => {
    return [{ id: '', title: '' }, ...contentTypes]
  }, [contentTypes])

  const currentDropdownOptions = activeFilter === 'type' ? typeOptions : SEARCH_FIELDS

  const sortColorHandlers = useMemo(() => {
    if (displayedResults.length === 0) return {}
    return {
      onYellow: () => setResultsSort('year'),
      onBlue: () => setResultsSort('rating')
    }
  }, [displayedResults.length, setResultsSort])

  const hasTypeFilter = contentTypes.length > 0

  useEffect(() => {
    if (!hasTypeFilter && focusArea === 'filter') {
      setFocusArea('field')
      setActiveFilter('field')
    }
  }, [hasTypeFilter, focusArea])

  const handlers = useMemo(() => {
    const inFilterBar = focusArea === 'filter' || focusArea === 'field'

    if (inFilterBar) {
      if (filterDropdownOpen) {
        return {
          onBack: () => setFilterDropdownOpen(false),
          onLeft: () => {},
          onRight: () => {},
          onUp: () => setFilterDropdownIndex(prev => (prev > 0 ? prev - 1 : prev)),
          onDown: () => setFilterDropdownIndex(prev => (prev < currentDropdownOptions.length - 1 ? prev + 1 : prev)),
          onEnter: () => {
            if (activeFilter === 'type') {
              const nextType = typeOptions[filterDropdownIndex]?.id || null
              if (nextType !== selectedType) {
                requestIdRef.current += 1
                setSelectedType(nextType)
              }
            } else {
              const nextField = SEARCH_FIELDS[filterDropdownIndex]?.id
              if (nextField !== searchField) {
                requestIdRef.current += 1
                setSearchField(nextField)
              }
            }
            setFilterDropdownOpen(false)
          }
        }
      }
      return {
        onBack: onBack,
        onLeft: () => {
          if (focusArea === 'field' && hasTypeFilter) {
            setFocusArea('filter')
            setActiveFilter('type')
          } else {
            onNavigateToMenu()
          }
        },
        onRight: () => {
          if (focusArea === 'filter') {
            setFocusArea('field')
            setActiveFilter('field')
          }
        },
        onUp: () => {},
        onDown: () => {
          setFocusArea('query')
        },
        onEnter: () => {
          setFilterDropdownIndex(0)
          setFilterDropdownOpen(true)
        },
        ...sortColorHandlers
      }
    }

    if (focusArea === 'retry') {
      return {
        onLeft: onNavigateToMenu,
        onUp: () => setFocusArea('query'),
        onEnter: retrySearch,
        onBack: exitDirectlyOnBack ? onBack : () => setFocusArea('query')
      }
    }

    if (focusArea === 'query') {
      const moveToFirstFilter = () => {
        if (hasTypeFilter) {
          leaveQueryForNavigation('filter')
          setActiveFilter('type')
        } else {
          leaveQueryForNavigation('field')
          setActiveFilter('field')
        }
      }
      return {
        onBack: () => {
          // Remote Back / Escape while editing text: exit text editing first, then leave search.
          if (isQueryInputFocused()) {
            queryInputRef.current?.blur()
            return
          }
          onBack()
        },
        onLeft: onNavigateToMenu,
        onRight: moveToFirstFilter,
        onUp: moveToFirstFilter,
        onDown: () => {
          if (searchFailed && !loading) {
            leaveQueryForNavigation('retry')
          } else if (displayedResults.length > 0 && resultsMatchCurrentQuery) {
            leaveQueryForNavigation('results')
            setResultIndex(0)
          } else if (isQueryInputFocused()) {
            queryInputRef.current?.blur()
          }
        },
        onEnter: () => {
          queryInputRef.current?.focus()
        },
        ...sortColorHandlers
      }
    }

    return {
      ...createGridNavigationHandlers({
        itemCount: displayedResults.length,
        itemsPerRow: resultsPerRow,
        focusedIndex: resultIndex,
        setFocusedIndex: (index) => {
          setScrollWithFocus(true)
          setResultIndex(index)
        },
        onSelect: (index) => {
          if (!resultsMatchCurrentQuery) return
          const item = displayedResults[index]
          if (item) {
            onSelectItem(item.id, item)
          }
        },
        onLeftEdge: onNavigateToMenu,
        onTopEdge: () => setFocusArea('query')
      }),
      onBack: exitDirectlyOnBack ? onBack : () => setFocusArea('query'),
      ...sortColorHandlers
    }
  }, [focusArea, hasTypeFilter, searchFailed, loading, retrySearch, displayedResults, resultsMatchCurrentQuery, resultIndex, resultsPerRow, onBack, onSelectItem, onNavigateToMenu, filterDropdownOpen, filterDropdownIndex, currentDropdownOptions.length, activeFilter, typeOptions, isQueryInputFocused, exitDirectlyOnBack, leaveQueryForNavigation, sortColorHandlers])

  useKeyboardNavigation(handlers, isActive)

  useEffect(() => {
    if (!filterDropdownOpen) return
    const dropdown = filterDropdownRef.current
    const focused = dropdown?.querySelector('.search-filter-option.focused') as HTMLElement | null
    if (!dropdown || !focused) return
    const top = focused.offsetTop
    const height = focused.offsetHeight
    if (top < dropdown.scrollTop) {
      dropdown.scrollTop = top
    } else if (top + height > dropdown.scrollTop + dropdown.clientHeight) {
      dropdown.scrollTop = top + height - dropdown.clientHeight
    }
  }, [filterDropdownOpen, filterDropdownIndex, activeFilter])

  useScrollToFocused({
    containerRef: resultsContainerRef,
    focusedIndex: focusArea === 'results' ? resultIndex : null,
    itemSelector: '[data-result-index]',
    itemCount: displayedResults.length,
    enabled: scrollWithFocus
  })

  const selectedTypeName = useMemo(() => {
    if (!selectedType) return t.allTypes
    const type = contentTypes.find(ct => ct.id === selectedType)
    return type?.title || t.allTypes
  }, [selectedType, contentTypes, t.allTypes])

  const selectedFieldName = useMemo(() => {
    const found = SEARCH_FIELDS.find(f => f.id === searchField)
    return t[found?.labelKey || 'searchFieldAny']
  }, [searchField, t])

  const openFilter = (target: FilterTarget) => {
    setActiveFilter(target)
    leaveQueryForNavigation(target === 'type' ? 'filter' : 'field')
    let initial = 0
    if (target === 'type') {
      initial = selectedType ? typeOptions.findIndex(o => o.id === selectedType) : 0
    } else {
      initial = Math.max(0, SEARCH_FIELDS.findIndex(f => f.id === searchField))
    }
    setFilterDropdownIndex(Math.max(0, initial))
    setFilterDropdownOpen(true)
  }

  return (
    <div class="search-screen">
      <div class="search-header">
        <div class="search-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
            <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
          </svg>
        </div>
        <div
          class={`search-input-container ${focusArea === 'query' ? 'focused' : ''}`}
          onClick={() => {
            setFocusArea('query')
            queryInputRef.current?.focus()
          }}
        >
          {searchField === 'actor' && <span class="search-field-badge">A</span>}
          {searchField === 'director' && <span class="search-field-badge">D</span>}
          {searchField === 'title' && <span class="search-field-badge">Aa</span>}
          <input
            ref={queryInputRef}
            class="search-query-input"
            type="text"
            value={query}
            placeholder={t.searchPlaceholder}
            autocomplete="off"
            autocorrect="off"
            spellcheck={false}
            onInput={(e) => {
              const value = (e.currentTarget as HTMLInputElement).value
              if (value !== query) {
                requestIdRef.current += 1
                setQuery(value)
                if (!value) {
                  setResults([])
                  setResultsQueryKey(null)
                  setHasSearched(false)
                  setSearchFailed(false)
                }
              }
            }}
            onKeyDown={(e) => {
              if (e.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' || e.keyCode === 13) {
                e.preventDefault()
                e.stopPropagation()
                queryInputRef.current?.blur()
              }
            }}
            onFocus={() => setFocusArea('query')}
          />
          {loading && (
            <div class="search-loading-indicator" role="status" aria-label={t.loading}>
              <LoadingSpinner size="sm" />
            </div>
          )}
        </div>
        <div class="search-filters">
          {contentTypes.length > 0 && (
            <div class="search-filter">
              <button
                class={`search-filter-button ${focusArea === 'filter' ? 'focused' : ''}`}
                onClick={() => openFilter('type')}
              >
                <span class="search-filter-label">{t.type}:</span>
                <span class="search-filter-value">{selectedTypeName}</span>
                <span class="search-filter-arrow">{filterDropdownOpen && activeFilter === 'type' ? '▲' : '▼'}</span>
              </button>
              {filterDropdownOpen && activeFilter === 'type' && (
                <div class="search-filter-dropdown" ref={filterDropdownRef}>
                  {typeOptions.map((option, index) => (
                    <button
                      key={option.id || 'all'}
                      class={`search-filter-option ${filterDropdownIndex === index ? 'focused' : ''} ${selectedType === (option.id || null) ? 'selected' : ''}`}
                      onClick={() => {
                        const nextType = option.id || null
                        if (nextType !== selectedType) {
                          requestIdRef.current += 1
                          setSelectedType(nextType)
                        }
                        setFilterDropdownOpen(false)
                      }}
                    >
                      {option.title || t.allTypes}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div class="search-filter">
            <button
              class={`search-filter-button ${focusArea === 'field' ? 'focused' : ''}`}
              onClick={() => openFilter('field')}
            >
              <span class="search-filter-label">{t.searchField}:</span>
              <span class="search-filter-value">{selectedFieldName}</span>
              <span class="search-filter-arrow">{filterDropdownOpen && activeFilter === 'field' ? '▲' : '▼'}</span>
            </button>
            {filterDropdownOpen && activeFilter === 'field' && (
              <div class="search-filter-dropdown" ref={filterDropdownRef}>
                {SEARCH_FIELDS.map((option, index) => (
                  <button
                    key={option.labelKey}
                    class={`search-filter-option ${filterDropdownIndex === index ? 'focused' : ''} ${searchField === option.id ? 'selected' : ''}`}
                    onClick={() => {
                      if (option.id !== searchField) {
                        requestIdRef.current += 1
                        setSearchField(option.id)
                      }
                      setFilterDropdownOpen(false)
                    }}
                  >
                    {t[option.labelKey]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {displayedResults.length > 0 && (
          <div class="collections-toolbar collections-toolbar--inline search-sort">
            <span class="collections-sort-label">{t.sort}</span>
            <button
              type="button"
              class={`collections-hint collections-hint-page ${sortMode === 'year' ? 'selected' : ''}`}
              onClick={() => setResultsSort('year')}
            >
              <RemoteKeyDots count={3} />
              <span class="collections-hint-label">{t.sortYear}</span>
            </button>
            <button
              type="button"
              class={`collections-hint collections-hint-top ${sortMode === 'rating' ? 'selected' : ''}`}
              onClick={() => setResultsSort('rating')}
            >
              <RemoteKeyDots count={4} />
              <span class="collections-hint-label">{t.sortRating}</span>
            </button>
          </div>
        )}
      </div>

      <div class="search-results" ref={resultsContainerRef}>
        {loading && displayedResults.length === 0 && (
          <LoadingState />
        )}

        {!loading && searchFailed && (
          <div class="search-error" role="alert">
            <span class="error-message">{t.errorLoading}</span>
            <button
              type="button"
              class={`error-retry-button ${focusArea === 'retry' ? 'focused' : ''}`}
              onMouseEnter={() => setFocusArea('retry')}
              onClick={retrySearch}
            >
              {t.retry}
            </button>
          </div>
        )}

        {!loading && !searchFailed && hasSearched && results.length === 0 && (
          <div class="search-empty">
            <span>{t.searchNoResults}</span>
          </div>
        )}

        {displayedResults.length > 0 && (
          <div
            class="search-results-grid"
            style={{ '--card-width': `${cardWidth > 0 ? cardWidth : 240}px` } as Record<string, string>}
          >
            {displayedResults.map((item, index) => (
              <div key={item.id} data-result-index={index}>
                <MovieCard
                  movie={item}
                  index={index}
                  focused={focusArea === 'results' && resultIndex === index}
                  onHoverIndex={handleHoverResult}
                  onSelectIndex={handleSelectResult}
                />
              </div>
            ))}
          </div>
        )}

        {!loading && !searchFailed && !hasSearched && (
          <div class="search-hint">
            <span>{t.searchHint}</span>
          </div>
        )}
      </div>
    </div>
  )
}
