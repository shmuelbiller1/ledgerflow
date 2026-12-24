import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { reportClientError } from '../lib/errorTracker';
import { startupWords } from '../locales/areas/startup';
import { shellWords } from '../locales/areas/shell-words';
import { BRAND_NAME } from '../config/brand';
import { isChunkLoadFailure, reloadForNewVersionUnlessUnsaved } from '../lib/chunkReload';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class FallbackBoundary extends React.Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // a new version went live while this tab was open: its old file is gone, so load the new version
    if (isChunkLoadFailure(error) && reloadForNewVersionUnlessUnsaved()) return;
    console.error('Uncaught error:', error, errorInfo);
    console.debug("CRASH_DUMP:", error.stack || error.message);
    reportClientError(error, {
      severity: 'fatal',
      componentStack: errorInfo.componentStack || undefined
    }).catch((reportErr) => { console.warn('[FallbackBoundary] Telemetry delivery skipped:', reportErr); });
  }

  public render() {
    if (this.state.hasError && isChunkLoadFailure(this.state.error)) {
      return (
        <div role="status" className="p-8 max-w-xl mx-auto my-12 text-center space-y-4">
          <p className="text-sm text-[var(--text)]">{shellWords.t('viewErrorBoundary.newVersionAvailableUpdating', { product: BRAND_NAME })}</p>
          <button type="button" className="btn-secondary min-h-11 px-4" onClick={() => window.location.reload()}>{shellWords.t('viewErrorBoundary.reloadNow')}</button>
        </div>
      );
    }
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--ink)] p-6">
          <div className="bg-[var(--surface)] p-4 md:p-8 rounded-xl border border-[var(--neg)]/30 shadow-sm max-w-xl w-full text-center space-y-6">
            <div className="w-16 h-16 bg-[var(--neg)]/10 text-[var(--neg)] rounded-xl mx-auto flex items-center justify-center">
              <AlertCircle size={32} />
            </div>
            
            <div className="space-y-2">
              <h1 className="text-2xl font-semibold text-[var(--text)] tracking-tight font-display">{startupWords.t('fallbackBoundary.systemExceptionDetected')}</h1>
              <p className="text-sm font-medium text-[var(--muted)]">
                {startupWords.t('fallbackBoundary.applicationEncounteredUnexpectedErrorPlease')}
              </p>
            </div>

            <div className="p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)] text-left overflow-auto max-h-40">
              <code className="text-xs font-mono text-[var(--neg)] break-words">
                {this.state.error?.message || startupWords.t('fallbackBoundary.unknownRenderingException')}
              </code>
            </div>

            <button
              onClick={() => window.location.reload()}
              className="btn-primary flex items-center justify-center gap-2 w-full active:scale-[0.98]"
            >
              <RefreshCw size={16} />
              {startupWords.t('fallbackBoundary.reloadApplication')}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
