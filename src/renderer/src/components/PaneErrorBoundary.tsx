import React, { ReactNode } from 'react'
import { AlertTriangle, RotateCw } from 'lucide-react'

interface PaneErrorBoundaryProps {
  label?: string
  children: ReactNode
}

interface PaneErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

/** Isolates unexpected render failures inside a single pane or workspace tab. */
export class PaneErrorBoundary extends React.Component<
  PaneErrorBoundaryProps,
  PaneErrorBoundaryState
> {
  constructor(props: PaneErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, errorMessage: '' }
  }

  static getDerivedStateFromError(error: Error): PaneErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error'
    }
  }

  componentDidCatch(error: Error): void {
    console.error(`[PaneErrorBoundary:${this.props.label || 'Pane'}]`, error)
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            height: '100%',
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            padding: '20px',
            textAlign: 'center',
            backgroundColor: '#13151d',
            color: '#e2e8f0',
            borderRadius: '8px',
            border: '1px solid rgba(239, 68, 68, 0.3)'
          }}
        >
          <AlertTriangle size={24} color="#f87171" />
          <strong style={{ fontSize: '13.5px' }}>
            {this.props.label ? `${this.props.label} ran into an error` : 'This pane ran into an error'}
          </strong>
          <span
            style={{
              fontSize: '11.5px',
              color: '#94a3b8',
              maxWidth: '380px',
              wordBreak: 'break-word'
            }}
          >
            {this.state.errorMessage}
          </span>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: '' })}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: '6px',
              backgroundColor: 'rgba(117, 157, 255, 0.16)',
              border: '1px solid rgba(117, 157, 255, 0.4)',
              color: '#8baeff',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            <RotateCw size={13} /> Retry Pane
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export default PaneErrorBoundary
