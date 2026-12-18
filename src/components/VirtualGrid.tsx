import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ComponentChildren, RefObject } from 'preact'

interface VirtualGridProps<T> {
  items: T[]
  focusedIndex: number
  itemsPerRow: number
  itemHeight?: number
  renderBuffer?: number
  renderItem: (item: T, index: number, focused: boolean) => ComponentChildren
  getItemKey: (item: T, index: number) => string | number
  containerClass?: string
  emptyMessage?: string
  cardWidth?: number
  /** Scrollable parent; falls back to .category-scroll or .category-screen */
  scrollContainerRef?: RefObject<HTMLElement>
  /** When false, skip auto-scroll (pointer hover must not edge-cascade). */
  scrollToFocused?: boolean
  /** When false, do not scale shared-parent scrollTop on measured row-height changes. */
  compensateScroll?: boolean
}

interface RowBand {
  startRow: number
  endRow: number
  role: 'viewport' | 'focus'
}

function resolveScrollContainer(
  root: HTMLElement | null,
  scrollContainerRef?: RefObject<HTMLElement>
): HTMLElement | null {
  if (!root) return null
  return (scrollContainerRef?.current
    || root.closest('.category-scroll')
    || root.closest('.category-screen')) as HTMLElement | null
}

function computeGridOffsetTop(root: HTMLElement, container: HTMLElement): number {
  const rootRect = root.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  if (rootRect.top !== 0 || containerRect.top !== 0 || rootRect.height > 0 || containerRect.height > 0) {
    return Math.max(0, rootRect.top - containerRect.top + container.scrollTop)
  }
  let offset = 0
  let el: HTMLElement | null = root
  while (el && el !== container) {
    offset += el.offsetTop || 0
    el = el.offsetParent as HTMLElement | null
  }
  return Math.max(0, offset)
}

export function computeVirtualBands(
  itemCount: number,
  itemsPerRow: number,
  rowHeight: number,
  renderBuffer: number,
  localTop: number,
  viewportHeight: number,
  focusedIndex: number
): RowBand[] {
  const safePerRow = Math.max(1, itemsPerRow)
  const totalRows = Math.ceil(itemCount / safePerRow)
  if (totalRows <= 0) return []

  const safeRowHeight = Math.max(1, rowHeight)
  const bufferRows = Math.max(1, Math.ceil(renderBuffer / safePerRow))
  const rawStartRow = Math.floor(localTop / safeRowHeight) - bufferRows
  const rawEndRow = Math.ceil((localTop + viewportHeight) / safeRowHeight) + bufferRows
  const visStartRow = Math.max(0, Math.min(totalRows, rawStartRow))
  const visEndRow = Math.max(visStartRow, Math.min(totalRows, rawEndRow))

  if (focusedIndex < 0 || focusedIndex >= itemCount) {
    return visEndRow > visStartRow ? [{ startRow: visStartRow, endRow: visEndRow, role: 'viewport' }] : []
  }

  const focusedRow = Math.floor(focusedIndex / safePerRow)
  const focusPad = Math.min(bufferRows, 1)
  const focusStartRow = Math.max(0, focusedRow - focusPad)
  const focusEndRow = Math.min(totalRows, focusedRow + focusPad + 1)

  if (visEndRow <= visStartRow) {
    return [{ startRow: focusStartRow, endRow: focusEndRow, role: 'viewport' }]
  }

  // Overlap or adjacent -> single contiguous band.
  // Disjoint -> two compact separate bands so jumping to far focus (e.g. index 600) never
  // materializes the entire intervening slice [0..630) (#56).
  if (focusStartRow <= visEndRow && focusEndRow >= visStartRow) {
    return [{
      startRow: Math.min(visStartRow, focusStartRow),
      endRow: Math.max(visEndRow, focusEndRow),
      role: 'viewport'
    }]
  }

  return focusStartRow < visStartRow
    ? [{ startRow: focusStartRow, endRow: focusEndRow, role: 'focus' }, { startRow: visStartRow, endRow: visEndRow, role: 'viewport' }]
    : [{ startRow: visStartRow, endRow: visEndRow, role: 'viewport' }, { startRow: focusStartRow, endRow: focusEndRow, role: 'focus' }]
}

export function VirtualGrid<T>({
  items,
  focusedIndex,
  itemsPerRow,
  itemHeight = 420,
  renderBuffer = 24,
  renderItem,
  getItemKey,
  containerClass = 'category-grid',
  emptyMessage,
  cardWidth,
  scrollContainerRef,
  scrollToFocused = true,
  compensateScroll = true
}: VirtualGridProps<T>) {
  const [measuredRowHeight, setMeasuredRowHeight] = useState(0)
  const rowHeight = measuredRowHeight || itemHeight
  const rootRef = useRef<HTMLDivElement>(null)
  const [scrollMetrics, setScrollMetrics] = useState({ localTop: 0, height: 800 })

  // Stale row height after side-menu expand makes totalHeight too small → sections overlap.
  useEffect(() => {
    setMeasuredRowHeight(0)
  }, [itemsPerRow, cardWidth])

  const syncScrollMetrics = useCallback(() => {
    const root = rootRef.current
    const container = resolveScrollContainer(root, scrollContainerRef)
    if (!root || !container) return
    const gridOffsetTop = computeGridOffsetTop(root, container)
    const localTop = container.scrollTop - gridOffsetTop
    const height = container.clientHeight || 800
    setScrollMetrics(prev => (
      prev.localTop === localTop && prev.height === height ? prev : { localTop, height }
    ))
  }, [scrollContainerRef])

  // Virtualize from grid-local scroll position so multiple grids sharing a parent work cleanly (#56).
  useEffect(() => {
    const root = rootRef.current
    const container = resolveScrollContainer(root, scrollContainerRef)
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
  }, [scrollContainerRef, items.length, itemsPerRow, cardWidth, syncScrollMetrics])

  const bands = computeVirtualBands(
    items.length,
    itemsPerRow,
    rowHeight,
    renderBuffer,
    scrollMetrics.localTop,
    scrollMetrics.height,
    focusedIndex
  )

  useEffect(() => {
    if (measuredRowHeight > 0) return
    const root = rootRef.current
    if (!root || items.length === 0) return

    // Measure strictly inside a single contiguous band so disjoint bands never skew row height.
    const bandEl = root.querySelector('[data-virtual-band]')
    if (!bandEl) return
    const cells = bandEl.querySelectorAll('[data-category-index]')
    if (cells.length > itemsPerRow) {
      const idx0 = Number(cells[0].getAttribute('data-category-index'))
      const idxNext = Number(cells[itemsPerRow].getAttribute('data-category-index'))
      if (idxNext - idx0 === itemsPerRow) {
        const firstRowTop = cells[0].getBoundingClientRect().top
        const secondRowTop = cells[itemsPerRow].getBoundingClientRect().top
        const measured = secondRowTop - firstRowTop
        if (measured > 0 && Math.abs(measured - rowHeight) > 1) {
          setMeasuredRowHeight(measured)
          return
        }
      }
    }
    if (cells.length > 0) {
      const measured = cells[0].getBoundingClientRect().height + 32
      if (measured > 32 && Math.abs(measured - rowHeight) > 1) {
        setMeasuredRowHeight(measured)
      }
    }
  }, [measuredRowHeight, itemsPerRow, rowHeight, items.length, cardWidth, bands.length])

  // Keep the same row under the viewport when measured height replaces the estimate.
  // Only the designated scroll owner compensates, and only within its own local coordinates (#56).
  const appliedHeightRef = useRef(itemHeight)
  useLayoutEffect(() => {
    const next = measuredRowHeight || itemHeight
    const prev = appliedHeightRef.current
    if (compensateScroll && prev > 0 && Math.abs(next - prev) > 1) {
      const root = rootRef.current
      const container = resolveScrollContainer(root, scrollContainerRef)
      if (root && container && container.scrollTop > 0) {
        const gridOffsetTop = computeGridOffsetTop(root, container)
        const localScroll = container.scrollTop - gridOffsetTop
        if (localScroll > 0) {
          container.scrollTop = gridOffsetTop + localScroll * (next / prev)
        }
      }
    }
    appliedHeightRef.current = next
  }, [compensateScroll, measuredRowHeight, itemHeight, scrollContainerRef])

  useEffect(() => {
    if (!scrollToFocused) return
    const root = rootRef.current
    if (!root || items.length === 0) return

    const container = resolveScrollContainer(root, scrollContainerRef)
    if (!container) return

    const focusedCell = root.querySelector(`[data-category-index="${focusedIndex}"]`) as HTMLElement | null
    if (!focusedCell) return

    const containerTop = container.getBoundingClientRect().top
    const cellRect = focusedCell.getBoundingClientRect()
    const cellTop = cellRect.top - containerTop + container.scrollTop
    const cellBottom = cellTop + cellRect.height
    const viewTop = container.scrollTop
    const viewBottom = viewTop + container.clientHeight
    const pad = 24

    let nextTop = container.scrollTop
    if (cellTop < viewTop + pad) {
      nextTop = Math.max(0, cellTop - pad)
    } else if (cellBottom > viewBottom - pad) {
      nextTop = cellBottom - container.clientHeight + pad
    }
    if (Math.abs(nextTop - container.scrollTop) > 0.5) {
      container.scrollTop = nextTop
      syncScrollMetrics()
    }
  }, [focusedIndex, itemsPerRow, rowHeight, items.length, cardWidth, scrollContainerRef, scrollToFocused, syncScrollMetrics])

  if (items.length === 0 && emptyMessage) {
    return <div class="category-empty">{emptyMessage}</div>
  }

  const totalHeight = Math.ceil(items.length / Math.max(1, itemsPerRow)) * rowHeight
  // Render viewport band first and optional disjoint focus band second with stable keys
  // so shifting `startRow` on scroll never destroys/remounts still-visible cells (#55-#57).
  const orderedBandsForRender = bands.length === 2 && bands[0].role === 'focus'
    ? [bands[1], bands[0]]
    : bands

  return (
    <div
      class="category-grid-container"
      ref={rootRef}
      style={{ height: `${totalHeight}px`, position: 'relative' }}
    >
      {orderedBandsForRender.map(band => {
        const startIndex = band.startRow * itemsPerRow
        const endIndex = Math.min(items.length, band.endRow * itemsPerRow)
        const slice = items.slice(startIndex, endIndex)
        return (
          <div
            key={`band-${band.role}`}
            data-virtual-band={band.startRow}
            class={containerClass}
            style={{
              position: 'absolute',
              top: `${band.startRow * rowHeight}px`,
              left: 0,
              right: 0,
              ...(cardWidth ? { '--card-width': `${cardWidth}px` } : {})
            }}
          >
            {slice.map((item, index) => {
              const actualIndex = startIndex + index
              return (
                <div key={getItemKey(item, actualIndex)} data-category-index={actualIndex}>
                  {renderItem(item, actualIndex, focusedIndex === actualIndex)}
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
