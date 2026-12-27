import { commonWords } from '../../../locales/areas/common';
/**
 * OPEN-1209 (BK-02): the QuickBooks Online card inside Settings → Import data.
 *
 * Uses only existing doors: `POST /api/v1/integrations/quickbooks/start|disconnect` for the Intuit
 * sign-in and the `integration.sync` command (`dryRun: true` preview, then the real import) for every
 * record. The screen shows a preview first and writes nothing until the person chooses "Import now".
 */
import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { commandErrorMessage, runCommand } from '../../../lib/runCommand';
import { useArea } from '../../../locales/useArea';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { fillNodes } from '../../../locales/fillNodes';

interface QuickBooksConnection {
  id: string;
  provider: string;
  displayName: string;
  status: 'connected' | 'pending_auth' | 'reauth_required' | 'disconnected' | 'error';
  lastSyncedAt: string | null;
  lastError: string | null;
}

interface PreviewRecord {
  entityType: string;
  externalId: string;
  action: string;
  commandName?: string;
  reasonCode?: string;
  message?: string;
}

interface PreviewSummary {
  import: number;
  update: number;
  skipUnchanged: number;
  skipClosed: number;
  quarantine: number;
}

interface Preview {
  kind?: string;
  records?: PreviewRecord[];
  summary?: PreviewSummary;
  hasMore?: boolean;
  message?: string;
}

interface SyncOutcome {
  kind?: string;
  run?: { status?: string; importedCount?: number; updatedCount?: number; skippedCount?: number; quarantinedCount?: number; errorSummary?: string | null };
}

const SHOWN_RECORDS = 50;

export default function QuickBooksImport({ workspaceId, canManage }: { workspaceId: string; canManage: boolean }) {
  const t = useArea(settingsImportWords);
  const [connection, setConnection] = useState<QuickBooksConnection | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'connect' | 'preview' | 'import' | 'disconnect'>('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [connectedBanner] = useState(() => new URLSearchParams(window.location.search).get('quickbooks') === 'connected');

  const refresh = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const payload = await runCommand<{ connections?: QuickBooksConnection[] }>({
        path: `/api/v1/integrations?workspaceId=${encodeURIComponent(workspaceId)}`,
      });
      const found = (Array.isArray(payload?.connections) ? payload.connections : [])
        .filter(c => c.provider === 'quickbooks' && c.status !== 'disconnected');
      setConnection(found[0] ?? null);
    } catch (err) {
      toast.error(commandErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return undefined;
    let cancelled = false;
    runCommand<{ connections?: QuickBooksConnection[] }>({ path: `/api/v1/integrations?workspaceId=${encodeURIComponent(workspaceId)}` })
      .then(payload => {
        if (cancelled) return;
        const found = (Array.isArray(payload?.connections) ? payload.connections : [])
          .filter(c => c.provider === 'quickbooks' && c.status !== 'disconnected');
        setConnection(found[0] ?? null);
      })
      .catch(err => {
        if (!cancelled) toast.error(commandErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [workspaceId]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('quickbooks') !== 'connected') return;
    params.delete('quickbooks');
    params.delete('connectionId');
    const rest = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  }, []);

  const connectQuickBooks = async () => {
    if (!workspaceId || !canManage) return;
    setBusy('connect');
    try {
      const result = await runCommand<{ connectUrl?: string }>({
        path: '/api/v1/integrations/quickbooks/start',
        method: 'POST',
        body: { workspaceId, callbackUrl: window.location.href.split('#')[0].split('?')[0] },
      });
      if (result?.connectUrl) {
        window.location.assign(result.connectUrl);
        return;
      }
      toast.error(t('quickBooksImport.couldNotStartSignIn'));
    } catch (err) {
      toast.error(commandErrorMessage(err));
    } finally {
      setBusy('');
    }
  };

  const previewQuickBooks = async () => {
    if (!connection || !canManage) return;
    setBusy('preview');
    setPreview(null);
    try {
      const res = await runCommand<{ data?: { preview?: Preview } }>({
        path: '/api/v1/commands/integration.sync',
        method: 'POST',
        body: { workspaceId, input: { connectionId: connection.id, dryRun: true } },
      });
      const outcome = res?.data?.preview;
      if (outcome?.kind === 'reauth_required') {
        toast.error(t('quickBooksImport.reconnectQuickBooks'));
        await refresh();
        return;
      }
      if (outcome?.kind === 'no_adapter') {
        toast.error(t('quickBooksImport.notAvailable'));
        return;
      }
      if (outcome?.kind === 'renewal_required') {
        toast.info(outcome.message || t('quickBooksImport.runImportRenewToken'));
        return;
      }
      if (outcome?.kind === 'preview') setPreview(outcome);
      else toast.error(t('quickBooksImport.couldNotReadPreview'));
    } catch (err) {
      toast.error(commandErrorMessage(err));
    } finally {
      setBusy('');
    }
    void refresh();
  };

  const runQuickBooksImport = async () => {
    if (!connection || !canManage) return;
    setBusy('import');
    try {
      const res = await runCommand<{ data?: { syncOutcome?: SyncOutcome } }>({
        path: '/api/v1/commands/integration.sync',
        method: 'POST',
        body: { workspaceId, input: { connectionId: connection.id } },
      });
      const outcome = res?.data?.syncOutcome;
      setPreview(null);
      await refresh();
      if (outcome?.kind === 'busy') {
        toast.error(t('quickBooksImport.alreadyRunning'));
        return;
      }
      if (outcome?.kind === 'reauth_required') {
        toast.error(t('quickBooksImport.reconnectQuickBooks'));
        return;
      }
      if (outcome?.kind === 'no_adapter') {
        toast.error(t('quickBooksImport.notAvailable'));
        return;
      }
      if (outcome?.kind === 'completed' && outcome.run?.status === 'failed') {
        toast.error(outcome.run.errorSummary || t('quickBooksImport.importFailed'));
        return;
      }
      if (outcome?.kind === 'completed' && outcome.run?.status === 'partial') {
        toast.warning(
          fillNodes(t('quickBooksImport.importedSomeQuarantined'), {
            imported: <strong>{outcome.run.importedCount ?? 0}</strong>,
            quarantined: <strong>{outcome.run.quarantinedCount ?? 0}</strong>,
          }),
        );
        return;
      }
      if (outcome?.kind === 'completed') {
        toast.success(
          fillNodes(t('quickBooksImport.importFinished'), {
            imported: <strong>{outcome.run?.importedCount ?? 0}</strong>,
            updated: <strong>{outcome.run?.updatedCount ?? 0}</strong>,
            unchanged: <strong>{outcome.run?.skippedCount ?? 0}</strong>,
          }),
        );
        return;
      }
      toast.info(t('quickBooksImport.importStarted'));
    } catch (err) {
      toast.error(commandErrorMessage(err));
    } finally {
      setBusy('');
    }
  };

  const disconnectQuickBooks = async () => {
    if (!connection || !canManage) return;
    setBusy('disconnect');
    try {
      await runCommand({
        path: '/api/v1/integrations/quickbooks/disconnect',
        method: 'POST',
        body: { workspaceId, connectionId: connection.id },
      });
      setPreview(null);
      await refresh();
      toast.success(t('quickBooksImport.disconnected'));
    } catch (err) {
      toast.error(commandErrorMessage(err));
    } finally {
      setBusy('');
    }
  };

  const actionLabel = (action: string): string => {
    switch (action) {
      case 'import': return t('quickBooksImport.actionImport');
      case 'update': return t('quickBooksImport.actionUpdate');
      case 'skip_unchanged': return t('quickBooksImport.actionSkipUnchanged');
      case 'skip_closed': return t('quickBooksImport.actionSkipClosed');
      case 'quarantine': return t('quickBooksImport.actionQuarantine');
      default: return action;
    }
  };
  const summary = preview?.summary;
  const records = preview?.records ?? [];

  return (
    <section className="ledger-card p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-4" aria-labelledby="quickbooks-import-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="quickbooks-import-title" className="text-sm font-bold text-[var(--text)]">{t('quickBooksImport.importFromQuickBooksOnline')}</h2>
          <p className="text-xs text-[var(--muted)] mt-1">{t('quickBooksImport.importDescription')}</p>
        </div>
        {connection?.status === 'connected' && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--pos)]">
            <CheckCircle2 size={14} aria-hidden="true" /> {connection.displayName || t('quickBooksImport.connected')}
          </span>
        )}
      </div>

      {connectedBanner && (
        <p className="text-xs text-[var(--pos)]" role="status">{t('quickBooksImport.connectedChoosePreview')}</p>
      )}

      {!canManage && <p className="text-xs text-[var(--muted)]">{t('quickBooksImport.ownerOrAccountantOnly')}</p>}

      {loading ? (
        <p className="text-xs text-[var(--muted)] inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden="true" /> {t('quickBooksImport.loading')}</p>
      ) : !connection ? (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted)]">{t('quickBooksImport.notConnectedYet')}</p>
          <button
            type="button"
            disabled={!canManage || busy !== ''}
            onClick={() => void connectQuickBooks()}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--brass)] px-3 py-2 text-xs font-semibold text-[var(--on-brass)] disabled:opacity-50"
          >
            {busy === 'connect' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
            {t('quickBooksImport.connectQuickBooks')}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {connection.status === 'reauth_required' && (
            <p className="text-xs text-[var(--warn)]" role="status">{t('quickBooksImport.signInExpired')}</p>
          )}
          {connection.lastError && <p className="text-xs text-[var(--neg)]">{connection.lastError}</p>}
          {connection.lastSyncedAt && (
            <p className="text-xs text-[var(--muted)]">{fillNodes(t('quickBooksImport.lastSync'), { time: connection.lastSyncedAt.slice(0, 16).replace('T', ' ') })}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!canManage || busy !== '' || connection.status === 'pending_auth'}
              onClick={() => void previewQuickBooks()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-semibold text-[var(--text)] disabled:opacity-50"
            >
              {busy === 'preview' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
              {t('quickBooksImport.previewImport')}
            </button>
            <button
              type="button"
              disabled={!canManage || busy !== '' || connection.status !== 'connected'}
              onClick={() => void runQuickBooksImport()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brass)] px-3 py-2 text-xs font-semibold text-[var(--on-brass)] disabled:opacity-50"
            >
              {busy === 'import' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              {t('quickBooksImport.importNow')}
            </button>
            {connection.status !== 'pending_auth' && (
              <button
                type="button"
                disabled={!canManage || busy !== ''}
                onClick={() => void disconnectQuickBooks()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-semibold text-[var(--neg)] disabled:opacity-50"
              >
                {t('quickBooksImport.disconnect')}
                {busy !== '' && <span className="sr-only">{commonWords.t('loading')}</span>}
              </button>
            )}
          </div>
          {connection.status === 'connected' && (
            <button
              type="button"
              disabled={!canManage || busy !== ''}
              onClick={() => void connectQuickBooks()}
              className="text-xs font-semibold text-[var(--brass-text)] link-affordance disabled:opacity-50"
            >
              {t('quickBooksImport.signInAgain')}
              {busy !== '' && <span className="sr-only">{commonWords.t('loading')}</span>}
            </button>
          )}
        </div>
      )}

      {preview && (
        <div className="space-y-2" role="status">
          <p className="text-xs font-semibold text-[var(--text)]">{t('quickBooksImport.previewNothingSaved')}</p>
          {summary && (
            <p className="text-xs text-[var(--muted)]">
              {fillNodes(t('quickBooksImport.previewCounts'), {
                imports: <strong>{summary.import}</strong>,
                updates: <strong>{summary.update}</strong>,
                unchanged: <strong>{summary.skipUnchanged + summary.skipClosed}</strong>,
                quarantined: <strong>{summary.quarantine}</strong>,
              })}
            </p>
          )}
          {preview.hasMore && <p className="text-xs text-[var(--warn)]">{t('quickBooksImport.previewShowsFirstRecords')}</p>}
          {records.length > 0 && (
            <ul className="divide-y divide-[var(--line)] text-xs max-h-64 overflow-y-auto">
              {records.slice(0, SHOWN_RECORDS).map(record => (
                <li key={`${record.entityType}:${record.externalId}`} className="py-1.5 flex items-start justify-between gap-3">
                  <span className="text-[var(--text)] break-all">{record.entityType} {record.externalId}</span>
                  <span className="text-[var(--muted)] text-end">
                    {actionLabel(record.action)}
                    {(record.message || record.reasonCode) ? ` — ${record.message || record.reasonCode}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
