import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Mail, PlugZap, RefreshCw, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { commandErrorMessage, runCommand } from '../../lib/runCommand';
import { workspaceScope } from '../../lib/serverAction';
import { cn } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { stateWord } from '../../lib/stateWord';
import { workspaceRole } from '../../areas/platform/domain/workspaceMembership';

export interface ClientIntegrationConnection {
  id: string;
  workspaceId: string;
  provider: string;
  displayName: string;
  externalAccountId: string | null;
  status: 'connected' | 'pending_auth' | 'reauth_required' | 'disconnected' | 'error';
  scopes: string[];
  credentialLastFour: string | null;
  syncCursor: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface ClientSyncException {
  id: string;
  workspaceId: string;
  connectionId: string;
  provider: string;
  entityType: string;
  externalId: string;
  reasonCode: string;
  message: string;
  sanitizedPayload: Record<string, unknown>;
  status: 'open' | 'resolved' | 'ignored';
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface ClientSyncRun {
  id: string;
  connectionId: string;
  provider: string;
  status: 'running' | 'succeeded' | 'partial' | 'failed';
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  quarantinedCount: number;
  errorSummary: string | null;
  startedAt: string;
  durationMs: number | null;
}

const REASON_BADGE_TONE: Record<string, string> = {
  UNMAPPED_ACCOUNT: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]',
  UNMAPPED_TAX_RATE: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]',
  MISSING_COUNTERPARTY: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]',
  PERIOD_LOCKED: 'bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30',
  CURRENCY_MISMATCH: 'bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)]',
  UNBALANCED_DOCUMENT: 'bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30',
  VALIDATION_REFUSED: 'bg-[var(--surface)] text-[var(--text)] border-[var(--line)]',
};

export function ApiHubIntegrations({ workspaceId }: { workspaceId: string | null }) {
  const t = useArea(apiHubWords);
  const workspaceRef = useRef(workspaceId);
  useEffect(() => {
    workspaceRef.current = workspaceId;
    return () => {
      workspaceRef.current = null;
    };
  }, [workspaceId]);

  const currentUid = useAuthStore(s => s.user?.uid);
  const currentWs = useAuthStore(s => (workspaceId ? s.workspaces.find(w => w.id === workspaceId) : undefined));
  const memberRole = currentUid && currentWs ? workspaceRole(currentWs, currentUid) : undefined;
  const canManage = Boolean(
    workspaceId && (
      !currentWs
      || (currentUid && (currentWs.uid === currentUid || memberRole === 'owner' || memberRole === 'accountant'))
    ),
  );

  const inFlightSetRef = useRef<Set<string>>(new Set());
  const [boundWorkspaceId, setBoundWorkspaceId] = useState(workspaceId);
  const [connections, setConnections] = useState<ClientIntegrationConnection[]>([]);
  const [exceptions, setExceptions] = useState<ClientSyncException[]>([]);
  const [recentRuns, setRecentRuns] = useState<ClientSyncRun[]>([]);
  const [notesByException, setNotesByException] = useState<Record<string, string>>({});
  const [busyLocks, setBusyLocks] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  if (boundWorkspaceId !== workspaceId) {
    setBoundWorkspaceId(workspaceId);
    setConnections([]);
    setExceptions([]);
    setRecentRuns([]);
    setNotesByException({});
    setBusyLocks([]);
    setLoading(false);
  }

  const refreshIntegrations = useCallback(async (): Promise<boolean> => {
    if (!workspaceId) return false;
    const scope = workspaceScope(() => workspaceRef.current);
    setLoading(true);
    try {
      const payload = await runCommand<{
        connections?: ClientIntegrationConnection[];
        openExceptions?: ClientSyncException[];
        recentRuns?: ClientSyncRun[];
      }>({
        path: `/api/v1/integrations?workspaceId=${encodeURIComponent(workspaceId)}`,
      });
      if (!scope.isCurrent()) return false;
      setConnections(Array.isArray(payload?.connections) ? payload.connections : []);
      setExceptions(Array.isArray(payload?.openExceptions) ? payload.openExceptions : []);
      setRecentRuns(Array.isArray(payload?.recentRuns) ? payload.recentRuns : []);
      return true;
    } catch (err) {
      if (scope.isCurrent()) {
        toast.error(commandErrorMessage(err) || t('apiHubIntegrations.unableLoadIntegrationStatus'));
      }
      return false;
    } finally {
      if (scope.isCurrent()) {
        setLoading(false);
      }
    }
  }, [workspaceId, t]);

  useEffect(() => {
    let cancelled = false;
    if (!workspaceId) return undefined;
    void runCommand<{
      connections?: ClientIntegrationConnection[];
      openExceptions?: ClientSyncException[];
      recentRuns?: ClientSyncRun[];
    }>({
      path: `/api/v1/integrations?workspaceId=${encodeURIComponent(workspaceId)}`,
    })
      .then(payload => {
        if (cancelled) return;
        setConnections(Array.isArray(payload?.connections) ? payload.connections : []);
        setExceptions(Array.isArray(payload?.openExceptions) ? payload.openExceptions : []);
        setRecentRuns(Array.isArray(payload?.recentRuns) ? payload.recentRuns : []);
      })
      .catch(err => {
        if (!cancelled) {
          toast.error(commandErrorMessage(err) || apiHubWords.t('apiHubIntegrations.unableLoadIntegrationStatus'));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const runLockedAction = async (lockKey: string, action: () => Promise<boolean>): Promise<boolean> => {
    if (inFlightSetRef.current.has(lockKey)) return false;
    inFlightSetRef.current.add(lockKey);
    setBusyLocks(prev => [...prev, lockKey]);
    try {
      return await action();
    } finally {
      inFlightSetRef.current.delete(lockKey);
      setBusyLocks(prev => prev.filter(item => item !== lockKey));
    }
  };

  const handleSyncConnection = async (connectionId: string): Promise<boolean> => {
    if (!workspaceId || !canManage) return false;
    const scope = workspaceScope(() => workspaceRef.current);
    return runLockedAction(`sync:${connectionId}`, async () => {
      try {
        const res = await runCommand<{
          data?: {
            syncOutcome?: {
              kind?: string;
              run?: {
                status?: string;
                importedCount?: number;
                quarantinedCount?: number;
                errorSummary?: string | null;
              };
            };
          };
        }>({
          path: '/api/v1/commands/integration.sync',
          method: 'POST',
          body: { workspaceId, input: { connectionId } },
        });
        if (!scope.isCurrent()) return false;
        const outcome = res?.data?.syncOutcome;
        await refreshIntegrations();
        if (!scope.isCurrent()) return false;

        if (outcome?.kind === 'busy') {
          toast.error(t('apiHubIntegrations.syncAlreadyRunningConnection'));
          return false;
        }
        if (outcome?.kind === 'reauth_required') {
          toast.error(t('apiHubIntegrations.credentialsExpiredWereRevokedReconnect'));
          return false;
        }
        if (outcome?.kind === 'no_adapter') {
          toast.error(t('apiHubIntegrations.noSyncConnectorActiveProvider'));
          return false;
        }
        if (outcome?.kind === 'completed' && outcome.run?.status === 'failed') {
          toast.error(outcome.run.errorSummary || t('apiHubIntegrations.integrationSyncFailed'));
          return false;
        }
        if (outcome?.kind === 'completed' && outcome.run?.status === 'partial') {
          toast.warning(
            t('apiHubIntegrations.importedRecordSQuarantinedReview', { importedCount: outcome.run.importedCount ?? 0, quarantinedCount: outcome.run.quarantinedCount ?? 0 }),
          );
          return true;
        }

        toast.success(t('apiHubIntegrations.incrementalSyncCompleted'));
        return true;
      } catch (err) {
        if (scope.isCurrent()) {
          toast.error(commandErrorMessage(err) || t('apiHubIntegrations.integrationSyncFailed2'));
        }
        return false;
      }
    });
  };

  // INT-1 pilot: Gmail through Composio (read-only). After the Google sign-in, "Check sign-in" asks Composio,
  // so "connected" is what Composio says, never what the address bar says.
  const gmailCommand = (command: string, input: Record<string, string>) => runLockedAction(`gmail:${command}`, async () => {
    if (!workspaceId || !canManage) return false;
    const scope = workspaceScope(() => workspaceRef.current);
    try {
      const res = await runCommand<{ data?: { connectUrl?: string; connection?: { status?: string } } }>({
        path: `/api/v1/commands/integration.gmail${command}`,
        method: 'POST',
        body: { workspaceId, input },
      });
      if (!scope.isCurrent()) return false;
      const link = res?.data?.connectUrl;
      if (link?.startsWith('https://')) window.location.assign(link);
      else if (command === 'connectrefresh') toast.message(t('apiHubIntegrations.gmail', { status: res?.data?.connection?.status ?? t('apiHubIntegrations.unknown') }));
      await refreshIntegrations();
      return true;
    } catch (err) {
      if (scope.isCurrent()) toast.error(commandErrorMessage(err) || t('apiHubIntegrations.gmailRequestFailed'));
      return false;
    }
  });
  const gmailActive = connections.some(c => c.provider === 'gmail' && (c.status === 'connected' || c.status === 'pending_auth'));
  const gmailButton = 'px-3 py-1.5 rounded-md border border-[var(--line)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer';

  const handleResolveQuarantine = async (
    exceptionId: string,
    mode: 'retry' | 'dismiss',
  ): Promise<boolean> => {
    if (!workspaceId || !canManage) return false;
    const scope = workspaceScope(() => workspaceRef.current);
    const note = (notesByException[exceptionId] ?? '').trim();
    const command = mode === 'retry' ? 'integration.retryexception' : 'integration.dismissexception';
    return runLockedAction(`${mode}:${exceptionId}`, async () => {
      try {
        await runCommand({
          path: `/api/v1/commands/${command}`,
          method: 'POST',
          body: {
            workspaceId,
            input: {
              id: exceptionId,
              ...(note ? { resolutionNote: note } : {}),
            },
          },
        });
        if (!scope.isCurrent()) return false;
        setExceptions(prev => prev.filter(item => item.id !== exceptionId));
        toast.success(mode === 'retry' ? t('apiHubIntegrations.quarantinedRecordRetriedResolved') : t('apiHubIntegrations.quarantinedRecordDismissed'));
        await refreshIntegrations();
        return true;
      } catch (err) {
        if (scope.isCurrent()) {
          toast.error(commandErrorMessage(err) || t('apiHubIntegrations.couldNotUpdateQuarantinedRecord'));
        }
        return false;
      }
    });
  };

  if (!workspaceId) {
    return (
      <div className="ledger-card p-6 text-xs text-[var(--muted)]">
        {t('apiHubIntegrations.chooseWorkspaceReviewConnectedAccounts')}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Connected Accounts Overview */}
      <section className="ledger-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[var(--text)] flex items-center gap-2">
              <PlugZap size={16} className="text-[var(--pos)]" aria-hidden="true" />
              {t('apiHubIntegrations.connectedIntegrationAccounts')}
            </h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {fillNodes(t('apiHubIntegrations.inboundWebhooksVerifyRawBody'), { apiWebhooksProvider: <code className="font-mono text-xs">/api/webhooks/:provider</code> })}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
          {canManage && !gmailActive && (
            <button
              type="button"
              onClick={() => { void gmailCommand('connectstart', { callbackUrl: window.location.href }); }}
              disabled={busyLocks.includes('gmail:connectstart')}
              className={gmailButton}
            >
              <Mail size={13} aria-hidden="true" className="inline mr-1" />
              {t('apiHubIntegrations.connectGmail')}
            </button>
          )}
          <button
            type="button"
            onClick={() => { void refreshIntegrations(); }}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={13} className={cn(loading && 'animate-spin')} aria-hidden="true" />
            {t('apiHubIntegrations.refresh')}
          </button>
          </div>
        </div>

        {connections.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--line)] p-4 text-xs text-[var(--muted)]">
            {t('apiHubIntegrations.noExternalConnectorVaultsConfigured')}
          </div>
        ) : (
          <div className="divide-y divide-[var(--line)] border border-[var(--line)] rounded-lg">
            {connections.map((conn) => {
              const syncing = busyLocks.includes(`sync:${conn.id}`);
              return (
                <div key={conn.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-[var(--text)]">{conn.displayName}</span>
                      <span className="uppercase text-xs font-black tracking-wider px-2 py-0.5 rounded bg-[var(--ink)] border border-[var(--line)] text-[var(--muted)]">
                        {conn.provider}
                      </span>
                      <span
                        className={cn(
                          'text-xs font-bold px-2 py-0.5 rounded border',
                          conn.status === 'connected'
                            ? 'bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30'
                            : conn.status === 'reauth_required'
                              ? 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]'
                              : 'bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30',
                        )}
                      >
                        {stateWord(conn.status)}
                      </span>
                      {conn.credentialLastFour && (
                        <span className="font-mono text-xs text-[var(--muted)]">••••{conn.credentialLastFour}</span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--muted)] flex flex-wrap gap-x-4 gap-y-1">
                      <span>{fillNodes(t('apiHubIntegrations.cursor'), { syncCursor: <code className="font-mono">{conn.syncCursor ?? t('apiHubIntegrations.initial')}</code> })}</span>
                      {conn.lastSyncedAt && <span>{t('apiHubIntegrations.lastSyncedUtc', { lastSyncedAt: conn.lastSyncedAt.slice(0, 19).replace('T', ' ') })}</span>}
                    </div>
                    {conn.lastError && (
                      <p className="text-xs text-[var(--neg)] font-medium">{conn.lastError}</p>
                    )}
                  </div>
                  {canManage && conn.provider === 'gmail' && conn.status !== 'disconnected' && (
                    <div className="flex gap-2 shrink-0">
                      {conn.status !== 'connected' && (
                        <button type="button" className={gmailButton} onClick={() => { void gmailCommand('connectrefresh', { connectionId: conn.id }); }}>
                          {t('apiHubIntegrations.checkSign')}
                        </button>
                      )}
                      <button type="button" className={gmailButton} onClick={() => { void gmailCommand('disconnect', { connectionId: conn.id }); }}>
                        {t('apiHubIntegrations.disconnect')}
                      </button>
                    </div>
                  )}
                  {canManage && conn.status !== 'disconnected' && conn.status !== 'pending_auth' && (
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => { void handleSyncConnection(conn.id); }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--contrast-bg)] text-[var(--contrast-fg)] text-xs font-bold hover:brightness-95 disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      <RefreshCw size={12} className={cn(syncing && 'animate-spin')} aria-hidden="true" />
                      {syncing ? t('apiHubIntegrations.syncing') : t('apiHubIntegrations.syncNow')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Sync Quarantine Queue */}
      <section className="ledger-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--text)] flex items-center gap-2">
              <ShieldAlert size={16} className="text-[var(--warn)]" aria-hidden="true" />
              {t('apiHubIntegrations.syncExceptionsQuarantineQueue', { count: exceptions.length })}
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {t('apiHubIntegrations.unmappedAccountsTaxCodesClosed')}
            </p>
          </div>
        </div>

        {exceptions.length === 0 ? (
          <div className="rounded-lg border border-[var(--pos)]/30 bg-[var(--pos)]/10 p-4 flex items-center gap-2 text-xs text-[var(--pos)]">
            <CheckCircle2 size={15} aria-hidden="true" />
            {t('apiHubIntegrations.allClearZeroQuarantinedExternal')}
          </div>
        ) : (
          <div className="space-y-3">
            {exceptions.map((exc) => {
              const retrying = busyLocks.includes(`retry:${exc.id}`);
              const dismissing = busyLocks.includes(`dismiss:${exc.id}`);
              const rowBusy = retrying || dismissing;
              const badgeTone = REASON_BADGE_TONE[exc.reasonCode] ?? REASON_BADGE_TONE.VALIDATION_REFUSED;

              return (
                <div key={exc.id} className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={cn('px-2 py-0.5 rounded border text-xs font-black tracking-wide', badgeTone)}>
                          {exc.reasonCode}
                        </span>
                        <span className="font-bold text-[var(--text)]">
                          {exc.provider} · {exc.entityType} <code className="font-mono">{exc.externalId}</code>
                        </span>
                        <span className="text-xs text-[var(--muted)]">
                          {exc.occurrences === 1 ? t('apiHubIntegrations.1Attempt') : t('apiHubIntegrations.attempts', { occurrences: exc.occurrences })}
                        </span>
                      </div>
                      <p className="text-[var(--text)] font-medium">{exc.message}</p>
                    </div>
                  </div>

                  {Object.keys(exc.sanitizedPayload || {}).length > 0 && (
                    <pre className="rounded bg-[var(--ink)] border border-[var(--line)] p-2.5 text-xs font-mono text-[var(--muted)] overflow-x-auto">
                      {JSON.stringify(exc.sanitizedPayload)}
                    </pre>
                  )}

                  {canManage && (
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                      <input
                        type="text"
                        aria-label={t('apiHubIntegrations.resolutionNote', { externalId: exc.externalId })}
                        placeholder={t('apiHubIntegrations.optionalResolutionNoteEG')}
                        value={notesByException[exc.id] ?? ''}
                        onChange={(e) => setNotesByException(prev => ({ ...prev, [exc.id]: e.target.value }))}
                        className="input-field flex-1 rounded-md border border-[var(--line)] bg-[var(--ink)] px-2.5 py-1.5 text-xs text-[var(--text)]"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => { void handleResolveQuarantine(exc.id, 'retry'); }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--pos)] text-[var(--on-pos)] text-xs font-bold hover:bg-[var(--pos)] disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          {retrying ? t('apiHubIntegrations.retrying') : t('apiHubIntegrations.retryResolve')}
                        </button>
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => { void handleResolveQuarantine(exc.id, 'dismiss'); }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] text-xs font-semibold hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle size={12} aria-hidden="true" />
                          {dismissing ? t('apiHubIntegrations.dismissing') : t('apiHubIntegrations.dismiss')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Sync Run Telemetry */}
      {recentRuns.length > 0 && (
        <section className="ledger-card p-5 space-y-3">
          <h3 className="text-xs font-black uppercase tracking-wider text-[var(--muted)] flex items-center gap-1.5">
            <AlertTriangle size={13} aria-hidden="true" />
            {t('apiHubIntegrations.recentSyncRuns')}
          </h3>
          <div className="divide-y divide-[var(--line)] border border-[var(--line)] rounded-lg text-xs">
            {recentRuns.slice(0, 8).map((run) => (
              <div key={run.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[var(--text)]">{run.provider}</span>
                  <span className="font-mono text-xs text-[var(--muted)]">{stateWord(run.status)}</span>
                </div>
                <div className="text-xs text-[var(--muted)]">
                  {t('apiHubIntegrations.newUpdatedUnchangedQuarantined', { importedCount: run.importedCount, updatedCount: run.updatedCount, skippedCount: run.skippedCount, quarantinedCount: run.quarantinedCount })}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
