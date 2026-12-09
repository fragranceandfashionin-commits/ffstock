import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

type ErrorBoundaryProps = {
  children: ReactNode;
  fallbackMode?: 'fullscreen' | 'inline';
  resetKeys?: unknown[];
  onReset?: () => void;
};

type ErrorBoundaryState = {
  error: Error | null;
};

function isConfigError(error: Error): boolean {
  const msg = error.message || '';
  return msg.includes('VITE_SUPABASE_URL') || msg.includes('VITE_SUPABASE_ANON_KEY');
}

function areResetKeysEqual(prev?: unknown[], next?: unknown[]): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  return prev.every((item, idx) => Object.is(item, next[idx]));
}

/**
 * Catches render-time and module-load errors (e.g. missing Supabase config or view crashes)
 * and shows a readable screen instead of a blank page.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && !areResetKeysEqual(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Application error:', error, info);
  }

  private handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    const showConfigHelp = isConfigError(this.state.error) || import.meta.env.DEV;
    const isInline = this.props.fallbackMode === 'inline';

    return (
      <div
        className={
          isInline
            ? 'flex items-center justify-center py-12 px-4'
            : 'flex min-h-screen items-center justify-center bg-slate-50 p-6'
        }
      >
        <div className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-2xl">
            ⚠️
          </div>
          <h1 className="mt-4 text-lg font-semibold text-slate-900">Something went wrong</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">{this.state.error.message}</p>
          {showConfigHelp ? (
            <p className="mt-4 text-xs text-slate-400">
              Fix the issue (usually a missing value in <code className="rounded bg-slate-100 px-1 py-0.5">.env</code>), then retry.
            </p>
          ) : (
            <p className="mt-4 text-xs text-slate-500">
              Please retry or reload the workstation. If the problem persists, contact your plant administrator.
            </p>
          )}
          <div className="mt-5 flex items-center justify-center gap-2.5">
            {isInline && (
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 transition cursor-pointer"
              >
                Try Again
              </button>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition cursor-pointer"
            >
              Reload Workstation
            </button>
          </div>
        </div>
      </div>
    );
  }
}
