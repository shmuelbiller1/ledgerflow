import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, LayoutDashboard } from 'lucide-react';
import { reportClientError } from '../../lib/errorTracker';
import { isChunkLoadFailure, reloadForNewVersionUnlessUnsaved } from '../../lib/chunkReload';
import { hasUnsavedDocumentWork } from '../../lib/pwaUpdateManager';
import { safeConfirm } from '../../lib/utils';

import { BRAND_NAME } from '../../config/brand';
import { commonWords } from '../../locales/areas/common';
import { fillNodes } from '../../locales/fillNodes';
interface Props {
  children: ReactNode;
  viewName?: string;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  /** The telemetry id for this crash, shown to the user so a report can point at it (F-03). */
  errorRef?: string;
}

function confirmReloadWhenUnsaved(): boolean {
  try {
    if (!hasUnsavedDocumentWork()) return true;
  } catch {
    return true;
  }
  return safeConfirm(commonWords.t('viewErrorBoundary.youHaveOpenFormUnsaved'));
}

export class ViewErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // a new version went live while this tab was open: its old screen file is gone, so load the new version
    if (isChunkLoadFailure(error) && reloadForNewVersionUnlessUnsaved()) return;
    console.error(`[ViewErrorBoundary] Error captured in ${this.props.viewName || 'view'}:`, error, errorInfo);
    // a crash inside a screen is caught here, so the global error listener never sees it (L-14)
    reportClientError(error, { severity: 'error', componentStack: errorInfo.componentStack || undefined, metadata: { view: this.props.viewName || 'view' } })
      .then(errorRef => { if (errorRef && this.state.hasError) this.setState({ errorRef }); })
      .catch((reportErr) => { console.warn('[ViewErrorBoundary] Telemetry delivery skipped:', reportErr); });
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  private handleReload = (goToDashboard = false) => {
    if (!confirmReloadWhenUnsaved()) return;
    if (goToDashboard) window.location.hash = '#dashboard';
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      if (isChunkLoadFailure(this.state.error)) {
        const unsaved = (() => {
          try { return hasUnsavedDocumentWork(); } catch { return false; }
        })();
        return (
          <div role="status" className="p-8 max-w-xl mx-auto my-12 text-center space-y-4">
            <p className="text-sm text-[var(--text)]">
              {unsaved ? commonWords.t('viewErrorBoundary.newVersionAvailableAutomaticReload', { product: BRAND_NAME }) : commonWords.t('viewErrorBoundary.newVersionAvailableUpdating', { product: BRAND_NAME })}
            </p>
            <button type="button" className="btn-primary min-h-11 px-4" onClick={() => this.handleReload()}>{commonWords.t('viewErrorBoundary.reloadNow')}</button>
          </div>
        );
      }
      return (
        <div className="p-8 max-w-xl mx-auto my-12 bg-[var(--surface)] border border-[var(--neg)]/30/30 rounded-xl shadow-2xl space-y-6 text-center">
          <div className="w-16 h-16 mx-auto rounded-full bg-[var(--neg)]/10 border border-[var(--neg)]/30/20 flex items-center justify-center text-[var(--neg)]">
            <AlertTriangle size={32} />
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-black text-[var(--text)] tracking-tight">
              {commonWords.t('viewErrorBoundary.viewRenderError', { value: this.props.viewName ? `(${this.props.viewName})` : '' })}
            </h2>
            <p className="text-xs text-[var(--muted)] max-w-md mx-auto leading-relaxed">
              {commonWords.t('viewErrorBoundary.unexpectedExceptionOccurredWhileRendering')}
            </p>
            {this.state.errorRef && (
              <p className="text-xs text-[var(--muted)]">
                {fillNodes(commonWords.t('viewErrorBoundary.errorReference'), { errorRef: <code className="font-mono text-[var(--text)]">{this.state.errorRef}</code> })}
              </p>
            )}
          </div>

          {this.state.error && (
            <div className="p-4 bg-[var(--ink)]/40 border border-[var(--line)] rounded-2xl text-left overflow-x-auto text-xs font-mono text-[var(--neg)] max-h-36">
              {this.state.error.message || commonWords.t('viewErrorBoundary.unknownRenderError')}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              onClick={this.handleRetry}
              className="px-5 py-2.5 btn-tonal font-bold text-xs rounded-xl flex items-center gap-2 shadow-lg shadow-indigo-600/20 transition-all"
            >
              <RefreshCw size={14} />
              <span>{commonWords.t('viewErrorBoundary.retryRendering')}</span>
            </button>
            <button
              onClick={() => this.handleReload()}
              className="px-5 py-2.5 bg-[var(--ink)] hover:bg-[var(--line)] text-[var(--text)] font-bold text-xs rounded-xl border border-[var(--line)] transition-all"
            >
              {commonWords.t('viewErrorBoundary.reloadPage')}
            </button>
            <button
              onClick={() => this.handleReload(true)}
              className="px-5 py-2.5 bg-[var(--surface)] hover:bg-[var(--ink)] text-[var(--muted)] hover:text-[var(--text)] font-semibold text-xs rounded-xl border border-[var(--line)] flex items-center gap-2 transition-all"
            >
              <LayoutDashboard size={14} />
              <span>{commonWords.t('viewErrorBoundary.dashboard')}</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
