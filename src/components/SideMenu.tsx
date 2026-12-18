import { ComponentType, Fragment } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useI18n } from '../i18n'
import { useScrollToFocused } from '../hooks/useScrollToFocused'
import { Translations } from '../i18n/translations'
import { getLocalSettings, sanitizeHiddenMenuItems } from '../storage'
import {
  HomeIcon, SearchIcon, BookmarkIcon, CollectionIcon, HistoryIcon, FilmIcon, TvIcon,
  MicIcon, GlassesIcon, VideoIcon, RadioIcon, LiveIcon, SettingsIcon, UserIcon, BellIcon
} from './Icons'
import '../styles/sidemenu.css'

export interface MenuItem {
  id: string
  Icon: ComponentType<{ size?: number; color?: string }>
  labelKey: keyof Translations
}

const MENU_ITEM_CONFIGS: MenuItem[] = [
  { id: 'home', Icon: HomeIcon, labelKey: 'menuHome' },
  { id: 'search', Icon: SearchIcon, labelKey: 'menuSearch' },
  { id: 'history', Icon: HistoryIcon, labelKey: 'menuHistory' },
  { id: 'movies', Icon: FilmIcon, labelKey: 'menuMovies' },
  { id: 'series', Icon: TvIcon, labelKey: 'menuSeries' },
  { id: 'concerts', Icon: MicIcon, labelKey: 'menuConcerts' },
  { id: '3d', Icon: GlassesIcon, labelKey: 'menu3D' },
  { id: 'docs', Icon: VideoIcon, labelKey: 'menuDocs' },
  { id: 'tvshows', Icon: RadioIcon, labelKey: 'menuTvShows' },
  { id: 'livetv', Icon: LiveIcon, labelKey: 'menuLiveTV' },
  { id: 'collections', Icon: CollectionIcon, labelKey: 'menuCollections' },
  { id: 'bookmarks', Icon: BookmarkIcon, labelKey: 'menuBookmarks' },
  { id: 'watching', Icon: BellIcon, labelKey: 'menuWatching' },
  { id: 'settings', Icon: SettingsIcon, labelKey: 'menuSettings' },
]

/** Visual group breaks — top (home..history), catalog (movies..livetv), library & settings (collections..settings). */
const MENU_GROUP_BY_ID: Record<string, number> = {
  home: 0,
  search: 0,
  history: 0,
  movies: 1,
  series: 1,
  concerts: 1,
  '3d': 1,
  docs: 1,
  tvshows: 1,
  livetv: 1,
  collections: 2,
  bookmarks: 2,
  watching: 2,
  settings: 2,
}

const PROTECTED_MENU_IDS = new Set(['home', 'settings', 'user'])

const USER_MENU_CONFIG: MenuItem = { id: 'user', Icon: UserIcon, labelKey: 'menuProfile' }

export const OPTIONAL_MENU_CONFIGS: ReadonlyArray<{ id: string; labelKey: keyof Translations }> = MENU_ITEM_CONFIGS
  .filter(item => !PROTECTED_MENU_IDS.has(item.id))
  .map(item => ({ id: item.id, labelKey: item.labelKey }))

export const MENU_ITEMS_COUNT = MENU_ITEM_CONFIGS.length
export const ALL_MENU_ITEMS_COUNT = MENU_ITEM_CONFIGS.length + 1

function normalizeHiddenIds(items?: ReadonlyArray<string> | null): string[] {
  if (typeof sanitizeHiddenMenuItems === 'function') {
    return sanitizeHiddenMenuItems(items)
  }
  if (!Array.isArray(items)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of items) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || PROTECTED_MENU_IDS.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function getVisibleMenuItems(hiddenMenuItems?: ReadonlyArray<string> | null): MenuItem[] {
  const hidden = new Set(normalizeHiddenIds(hiddenMenuItems !== undefined ? hiddenMenuItems : getLocalSettings().hiddenMenuItems))
  if (hidden.size === 0) return MENU_ITEM_CONFIGS
  return MENU_ITEM_CONFIGS.filter(item => !hidden.has(item.id))
}

export function getVisibleMenuIds(hiddenMenuItems?: ReadonlyArray<string> | null): string[] {
  return [...getVisibleMenuItems(hiddenMenuItems).map(m => m.id), USER_MENU_CONFIG.id]
}

export function getVisibleMenuCount(hiddenMenuItems?: ReadonlyArray<string> | null): number {
  return getVisibleMenuIds(hiddenMenuItems).length
}

export function getMenuIdByIndex(index: number): string | undefined {
  return getVisibleMenuIds()[index]
}

export function getMenuIndexById(id: string): number {
  const index = getVisibleMenuIds().indexOf(id)
  return index >= 0 ? index : 0
}

interface SideMenuProps {
  selectedId: string
  focusedIndex: number | null
  onSelect: (id: string) => void
}

export function SideMenu({ selectedId, focusedIndex, onSelect }: SideMenuProps) {
  const { t } = useI18n()
  const [menuSettings, setMenuSettings] = useState(() => {
    const initial = getLocalSettings()
    return {
      pinSideMenu: initial.pinSideMenu,
      hiddenMenuItems: normalizeHiddenIds(initial.hiddenMenuItems)
    }
  })
  const [pointerActive, setPointerActive] = useState(false)
  const isExpanded = menuSettings.pinSideMenu || focusedIndex !== null
  const menuItemsRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    const sync = () => {
      const next = getLocalSettings()
      const nextHidden = normalizeHiddenIds(next.hiddenMenuItems)
      setMenuSettings(prev => {
        const samePin = prev.pinSideMenu === next.pinSideMenu
        const sameHidden = prev.hiddenMenuItems.length === nextHidden.length
          && prev.hiddenMenuItems.every((id, i) => id === nextHidden[i])
        if (samePin && sameHidden) return prev
        return { pinSideMenu: next.pinSideMenu, hiddenMenuItems: nextHidden }
      })
    }
    window.addEventListener('kpuppy-settings-changed', sync)
    return () => window.removeEventListener('kpuppy-settings-changed', sync)
  }, [])

  useEffect(() => {
    // webOS can hide the Magic Remote cursor without clearing CSS :hover.
    // Once keyboard/D-pad navigation resumes, suppress that stale hover until
    // the pointer actually moves over the menu again.
    const handleKeyDown = () => setPointerActive(false)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  // Notify grids that content width changed (no window.resize, no ResizeObserver on webOS).
  // Track and cancel BOTH nested requestAnimationFrame IDs on cleanup (#58).
  useEffect(() => {
    let disposed = false
    const fire = () => {
      if (!disposed) window.dispatchEvent(new Event('kpuppy-content-resize'))
    }
    fire()
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      if (disposed) return
      raf2 = window.requestAnimationFrame(fire)
    })
    return () => {
      disposed = true
      window.cancelAnimationFrame(raf1)
      if (raf2) window.cancelAnimationFrame(raf2)
    }
  }, [isExpanded])

  const visibleMainItems = useMemo(
    () => getVisibleMenuItems(menuSettings.hiddenMenuItems),
    [menuSettings.hiddenMenuItems]
  )
  const maxIndex = visibleMainItems.length
  const clampedFocusedIndex = focusedIndex === null
    ? null
    : Math.max(0, Math.min(focusedIndex, maxIndex))

  useScrollToFocused({
    containerRef: menuItemsRef,
    focusedIndex: clampedFocusedIndex ?? 0,
    itemSelector: '.side-menu-item',
    direction: 'vertical',
    center: false
  })

  const renderMenuItem = (item: MenuItem, index: number) => {
    const isFocused = clampedFocusedIndex === index
    const isSelected = selectedId === item.id
    const { Icon } = item
    const label = t[item.labelKey]
    return (
      <li
        key={item.id}
        role="menuitem"
        aria-label={label}
        aria-current={isSelected ? 'page' : undefined}
        tabIndex={isFocused ? 0 : -1}
        class={`side-menu-item ${isFocused ? 'focused' : ''} ${isSelected ? 'selected' : ''}`}
        onClick={() => onSelect(item.id)}
      >
        <span class="side-menu-icon" aria-hidden="true"><Icon size={36} /></span>
        {isExpanded && <span class="side-menu-label">{label}</span>}
      </li>
    )
  }

  return (
    <nav
      class={`side-menu ${isExpanded ? 'expanded' : ''} ${pointerActive ? 'pointer-active' : ''}`}
      aria-label={t.appName}
      onMouseMove={() => setPointerActive(true)}
    >
      <div class="side-menu-logo">
        {isExpanded ? t.appName : 'K'}
      </div>
      <ul class="side-menu-items" role="menu" ref={menuItemsRef}>
        {visibleMainItems.map((item, index) => {
          const nextItem = visibleMainItems[index + 1]
          const showSeparator = Boolean(
            nextItem && MENU_GROUP_BY_ID[item.id] !== MENU_GROUP_BY_ID[nextItem.id]
          )
          return (
            <Fragment key={item.id}>
              {renderMenuItem(item, index)}
              {showSeparator && (
                <li class="side-menu-separator" aria-hidden="true" />
              )}
            </Fragment>
          )
        })}
      </ul>
      <ul class="side-menu-bottom" role="menu">
        {renderMenuItem(USER_MENU_CONFIG, visibleMainItems.length)}
      </ul>
    </nav>
  )
}
