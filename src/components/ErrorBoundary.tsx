import { Component, ErrorInfo, ReactNode } from 'react'

interface Props {
  children: ReactNode
  fallback?: ReactNode
}

interface State {
  hasError: boolean
  error?: Error
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('React Error Boundary:', error, errorInfo)
  }

  handleReset = (): void => {
    this.setState({ hasError: false, error: undefined })
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    if (this.props.fallback) return this.props.fallback

    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', padding: 20, textAlign: 'center' }}>
        <h1>应用遇到了一个错误</h1>
        <p style={{ color: '#666', marginBottom: 20 }}>请点击下方按钮重新加载页面。</p>
        {this.state.error && (
          <details style={{ marginBottom: 20, textAlign: 'left' }}>
            <summary style={{ cursor: 'pointer', marginBottom: 10 }}>错误详情</summary>
            <pre style={{ background: '#f5f5f5', padding: 10, borderRadius: 4, overflow: 'auto', maxWidth: 600 }}>
              {this.state.error.message}
              {'\n\n'}
              {this.state.error.stack}
            </pre>
          </details>
        )}
        <button
          onClick={this.handleReset}
          style={{ padding: '10px 20px', fontSize: 16, cursor: 'pointer', background: '#1890ff', color: '#fff', border: 'none', borderRadius: 4 }}
        >
          重新加载
        </button>
      </div>
    )
  }
}
