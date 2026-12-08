import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './ui.tsx';

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  /** 当传入值变化时自动重置错误态（如路由 pathname） */
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  private handleGoHome = (): void => {
    this.setState({ error: null });
    if (typeof window !== 'undefined') {
      window.location.assign('/');
    }
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        role="alert"
        style={{
          minHeight: 320,
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: 'var(--c-bg)',
        }}
      >
        <div
          className="card"
          style={{
            width: '100%',
            maxWidth: 460,
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="ui-dialog-icon danger" aria-hidden="true">
              <Icon name="alert" size={16} />
            </div>
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--c-ink)' }}>
              {this.props.title ?? '页面渲染遇到异常'}
            </div>
          </div>

          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'color-mix(in srgb, var(--c-danger) 8%, transparent)',
              color: 'var(--c-danger)',
              fontSize: 12.5,
              lineHeight: 1.55,
              wordBreak: 'break-word',
            }}
          >
            {error.message || '发生了未知错误，请尝试重试或返回首页。'}
          </div>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={this.handleGoHome}>
              <Icon name="home" size={14} /> 返回首页
            </button>
            <button type="button" className="btn btn-primary" onClick={this.handleRetry}>
              <Icon name="refresh" size={14} /> 重试
            </button>
          </div>
        </div>
      </div>
    );
  }
}
