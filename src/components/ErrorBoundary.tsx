import { Component, ComponentChildren } from 'preact'
import { ErrorState } from './ErrorState'
import { platformBack } from '../platform/service'

export interface ErrorBoundaryProps {
  children: ComponentChildren
  fallback?: ComponentChildren
  onBack?: () => void
  onNavigateToMenu?: () => void
  onRetry?: () => void
  retryLabel?: string
  isActive?: boolean
  resetKey?: string | number | null
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
  lastResetKey?: string | number | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    error: null,
    lastResetKey: this.props.resetKey
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error }
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.lastResetKey) {
      return {
        hasError: false,
        error: null,
        lastResetKey: props.resetKey
      }
    }
    return null
  }

  componentDidCatch(error: Error, errorInfo: { componentStack?: string }) {
    if (import.meta.env.DEV) {
      console.error('ErrorBoundary caught error:', error, errorInfo)
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null })
    if (this.props.onRetry) {
      this.props.onRetry()
    }
  }

  handleBack = () => {
    if (this.props.onBack) {
      this.setState({ hasError: false, error: null })
      this.props.onBack()
    } else if (this.props.onNavigateToMenu) {
      this.props.onNavigateToMenu()
    } else {
      platformBack()
    }
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback
      }
      return (
        <div class="error-boundary">
          <ErrorState
            message={this.state.error?.message}
            onRetry={this.handleRetry}
            retryLabel={this.props.retryLabel}
            onBack={this.handleBack}
            onNavigateToMenu={this.props.onNavigateToMenu}
            isActive={this.props.isActive ?? true}
          />
        </div>
      )
    }

    return this.props.children
  }
}
