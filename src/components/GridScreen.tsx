import { ComponentChildren, Ref, RefObject } from 'preact'
import { VirtualGrid } from './VirtualGrid'
import { LoadingState } from './LoadingSpinner'
import { ErrorState } from './ErrorState'

interface GridScreenProps<T> {
  title: string
  loading: boolean
  items: T[]
  focusedIndex: number
  itemsPerRow: number
  renderItem: (item: T, index: number, focused: boolean) => ComponentChildren
  getItemKey: (item: T, index: number) => string | number
  emptyMessage?: string
  error?: string | null
  onRetry?: () => void
  onErrorBack?: () => void
  onNavigateToMenu?: () => void
  errorActive?: boolean
  containerRef?: Ref<HTMLDivElement>
  /** Below the title row (filters, etc.). Stays pinned above the scroll area. */
  header?: ComponentChildren
  /** Right side of the title row (sort actions, etc.). */
  trailing?: ComponentChildren
  footer?: ComponentChildren
  cardWidth?: number
  scrollToFocused?: boolean
}

export function GridScreen<T>({
  title,
  loading,
  items,
  focusedIndex,
  itemsPerRow,
  renderItem,
  getItemKey,
  emptyMessage,
  error,
  onRetry,
  onErrorBack,
  onNavigateToMenu,
  errorActive = false,
  containerRef,
  header,
  trailing,
  footer,
  cardWidth,
  scrollToFocused = true
}: GridScreenProps<T>) {
  if (loading && items.length === 0 && !header) {
    return (
      <div class="category-screen">
        <h1 class="category-title">{title}</h1>
        <LoadingState />
      </div>
    )
  }

  if (error && items.length === 0 && !loading && !header) {
    return (
      <div class="category-screen">
        <h1 class="category-title">{title}</h1>
        <ErrorState
          message={error}
          onRetry={onRetry}
          onBack={onErrorBack}
          onNavigateToMenu={onNavigateToMenu}
          isActive={errorActive}
        />
      </div>
    )
  }

  return (
    <div class="category-screen category-screen--chrome">
      <div class="category-chrome">
        <div class="category-chrome-bar">
          <h1 class="category-title">{title}</h1>
          {trailing}
        </div>
        {header}
      </div>
      <div class="category-scroll" ref={containerRef}>
        {loading && items.length === 0 ? (
          <LoadingState />
        ) : error && items.length === 0 ? (
          <ErrorState
            message={error}
            onRetry={onRetry}
            onBack={onErrorBack}
            onNavigateToMenu={onNavigateToMenu}
            isActive={errorActive}
          />
        ) : (
          <>
            <VirtualGrid
              items={items}
              focusedIndex={focusedIndex}
              itemsPerRow={itemsPerRow}
              renderItem={renderItem}
              getItemKey={getItemKey}
              emptyMessage={emptyMessage}
              cardWidth={cardWidth}
              scrollContainerRef={containerRef as RefObject<HTMLElement> | undefined}
              scrollToFocused={scrollToFocused}
            />
            {footer}
          </>
        )}
      </div>
    </div>
  )
}
