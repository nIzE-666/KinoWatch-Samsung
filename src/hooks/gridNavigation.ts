import { KeyboardHandlers } from './useKeyboardNavigation'

export interface GridNavigationOptions {
  itemCount: number
  itemsPerRow: number
  focusedIndex: number
  setFocusedIndex: (index: number) => void
  onSelect?: (index: number) => void
  onLeftEdge?: () => void
  onTopEdge?: () => void
  onBottomEdge?: () => void
}

export function createGridNavigationHandlers({
  itemCount,
  itemsPerRow,
  focusedIndex,
  setFocusedIndex,
  onSelect,
  onLeftEdge,
  onTopEdge,
  onBottomEdge
}: GridNavigationOptions): KeyboardHandlers {
  const safePerRow = Math.max(1, itemsPerRow)
  return {
    onLeft: () => {
      if (itemCount <= 0 || focusedIndex <= 0 || focusedIndex % safePerRow === 0) {
        onLeftEdge?.()
      } else {
        setFocusedIndex(Math.max(0, focusedIndex - 1))
      }
    },
    onRight: () => {
      if (itemCount <= 0) return
      setFocusedIndex(Math.min(itemCount - 1, focusedIndex + 1))
    },
    onUp: () => {
      if (itemCount <= 0) {
        onTopEdge?.()
        return
      }
      if (focusedIndex < safePerRow && onTopEdge) {
        onTopEdge()
      } else {
        setFocusedIndex(Math.max(0, focusedIndex - safePerRow))
      }
    },
    onDown: () => {
      if (itemCount <= 0) return
      const currentRow = Math.floor(focusedIndex / safePerRow)
      const lastRow = Math.floor((itemCount - 1) / safePerRow)
      if (currentRow < lastRow) {
        setFocusedIndex(Math.min(focusedIndex + safePerRow, itemCount - 1))
      } else {
        onBottomEdge?.()
      }
    },
    onEnter: () => {
      if (itemCount <= 0 || focusedIndex < 0 || focusedIndex >= itemCount) return
      onSelect?.(focusedIndex)
    }
  }
}
