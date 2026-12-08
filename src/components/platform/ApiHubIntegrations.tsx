import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Mail, PlugZap, RefreshCw, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { commandErrorMessage, runCommand } from '../../lib/runCommand';
import { workspaceScope } from '../../lib/serverAction';
import { cn } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';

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
  UNMAPPED_ACCOUNT: 'bg-amber-50 text-amber-800 border-amber-200',
  UNMAPPED_TAX_RATE: 'bg-amber-50 text-amber-800 border-amber-200',
  MISSING_COUNTERPARTY: 'bg-orange-50 text-orange-800 border-orange-200',
  PERIOD_LOCKED: 'bg-rose-50 text-rose-800 border-rose-200',
  CURRENCY_MISMATCH: 'bg-purple-50 text-purple-800 border-purple-200',
  UNBALANCED_DOCUMENT: 'bg-rose-50 text-rose-800 border-rose-200',
  VALIDATION_REFUSED: 'bg-slate-100 text-slate-800 border-slate-300',
};

export function ApiHubIntegrations({ workspaceId }: { workspaceId: string | null }) {
  const workspaceRef = useRef(workspaceId);
  useEffect(() => {
    workspaceRef.current = workspaceId;
    return () => {
      workspaceRef.current = null;
    };
  }, [workspaceId]);

  const currentUid = useAuthStore(s => s.user?.uid);
  const currentWs = useAuthStore(s => (workspaceId ? s.workspaces.find(w => w.id === workspaceId) : undefined));
  const memberRole = currentUid ? currentWs?.roles?.[currentUid] : undefined;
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
        toast.error(commandErrorMessage(err) || 'Unable to load integration status');
      }
      return false;
    } finally {
      if (scope.isCurrent()) {
        setLoading(false);
      }
    }
  }, [workspaceId]);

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
          toast.error(commandErrorMessage(err) || 'Unable to load integration status');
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
          toast.error('A sync is already running for this connection.');
          return false;
        }
        if (outcome?.kind === 'reauth_required') {
          toast.error('Credentials expired or were revoked — reconnect this account.');
          return false;
        }
        if (outcome?.kind === 'no_adapter') {
          toast.error('No sync connector is active for this provider yet.');
          return false;
        }
        if (outcome?.kind === 'completed' && outcome.run?.status === 'failed') {
          toast.error(outcome.run.errorSummary || 'Integration sync failed.');
          return false;
        }
        if (outcome?.kind === 'completed' && outcome.run?.status === 'partial') {
          toast.warning(
            `Imported ${outcome.run.importedCount ?? 0} record(s); ${outcome.run.quarantinedCount ?? 0} quarantined for review.`,
          );
          return true;
        }

        toast.success('Incremental sync completed');
        return true;
      } catch (err) {
        if (scope.isCurrent()) {
          toast.error(commandErrorMessage(err) || 'Integration sync failed');
        }
        return false;
      }
    });
  };

  // INT-1 pilot: Gmail through Composio (read-only). The sign-in happens on Google's page; on return the
  // connection is checked once, so "connected" is what Composio says, never what the address bar says.
  const handleConnectGmail = async (): Promise<boolean> => {
    if (!workspaceId || !canManage) return false;
    const scope = workspaceScope(() => workspaceRef.current);
    return runLockedAction('gmail:connect', async () => {
      try {
        const back = new URL(window.location.href);
        back.searchParams.set('gmail', 'return');
        const res = await runCommand<{ data?: { connectUrl?: string } }>({
          path: '/api/v1/commands/integration.gmailconnectstart',
          method: 'POST',
          body: { workspaceId, input: { callbackUrl: back.toString() } },
        });
        if (!scope.isCurrent()) return false;
        const target = res?.data?.connectUrl;
        if (!target || !/^https:\/\//.test(target)) {
          toast.error('Gmail sign-in link was not returned.');
          return false;
        }
        window.location.assign(target);
        return true;
      } catch (err) {
        if (scope.isCurrent()) toast.error(commandErrorMessage(err) || 'Could not start connecting Gmail');
        return false;
      }
    });
  };

  const handleGmailAction = async (connectionId: string, mode: 'check' | 'disconnect'): Promise<boolean> => {
    if (!workspaceId || !canManage) return false;
    const scope = workspaceScope(() => workspaceRef.current);
    const command = mode === 'check' ? 'integration.gmailconnectrefresh' : 'integration.gmaildisconnect';
    return runLockedAction(`gmail:${mode}:${connectionId}`, async () => {
      try {
        const res = await runCommand<{ data?: { connection?: { status?: string } } }>({
          path: `/api/v1/commands/${command}`,
          method: 'POST',
          body: { workspaceId, input: { connectionId } },
        });
        if (!scope.isCurrent()) return false;
        const status = res?.data?.connection?.status;
        if (mode === 'disconnect') toast.success('Gmail disconnected. Documents already imported stay in the Vault.');
        else if (status === 'connected') toast.success('Gmail connected. Sync to import new attachments.');
        else if (status === 'pending_auth') toast.warning('The Google sign-in is not finished yet.');
        else toast.error('Gmail needs a new sign-in.');
        await refreshIntegrations();
        return status === 'connected' || mode === 'disconnect';
      } catch (err) {
        if (scope.isCurrent()) toast.error(commandErrorMessage(err) || 'Gmail request failed');
        return false;
      }
    });
  };

  const returnedFromGmailRef = useRef(
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('gmail') === 'return',
  );
  const pendingGmailId = connections.find(c => c.provider === 'gmail' && c.status === 'pending_auth')?.id;
  useEffect(() => {
    if (!returnedFromGmailRef.current || !pendingGmailId || !canManage) return;
    returnedFromGmailRef.current = false;
    const clean = new URL(window.location.href);
    clean.searchParams.delete('gmail');
    window.history.replaceState(window.history.state, '', clean.toString());
    void handleGmailAction(pendingGmailId, 'check');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the pending connection first loads
  }, [pendingGmailId, canManage]);

  const hasLiveGmail = connections.some(c => c.provider === 'gmail' && c.status !== 'disconnected');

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
        toast.success(mode === 'retry' ? 'Quarantined record retried and resolved' : 'Quarantined record dismissed');
        await refreshIntegrations();
        return true;
      } catch (err) {
        if (scope.isCurrent()) {
          toast.error(commandErrorMessage(err) || 'Could not update quarantined record');
        }
        return false;
      }
    });
  };

  if (!workspaceId) {
    return (
      <div className="ledger-card p-6 text-xs text-[var(--muted)]">
        Choose a workspace to review connected accounts and quarantined sync records.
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
              <PlugZap size={16} className="text-emerald-600" aria-hidden="true" />
              Connected Integration Accounts
            </h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Inbound webhooks verify raw-body HMAC signatures at <code className="font-mono text-xs">/api/webhooks/:provider</code> and route all mutations through registered commands.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
          {canManage && !hasLiveGmail && (
            <button
              type="button"
              onClick={() => { void handleConnectGmail(); }}
              disabled={busyLocks.includes('gmail:connect')}
              title="Read-only: attachments of new mail are kept as Vault documents"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Mail size={13} aria-hidden="true" />
              Connect Gmail
            </button>
          )}
          <button
            type="button"
            onClick={() => { void refreshIntegrations(); }}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={13} className={cn(loading && 'animate-spin')} aria-hidden="true" />
            Refresh
          </button>
          </div>
        </div>

        {connections.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--line)] p-4 text-xs text-[var(--muted)]">
            No external connector vaults configured in this workspace yet.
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
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : conn.status === 'reauth_required'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200',
                        )}
                      >
                        {conn.status}
                      </span>
                      {conn.credentialLastFour && (
                        <span className="font-mono text-xs text-[var(--muted)]">••••{conn.credentialLastFour}</span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--muted)] flex flex-wrap gap-x-4 gap-y-1">
                      <span>Cursor: <code className="font-mono">{conn.syncCursor ?? 'initial'}</code></span>
                      {conn.lastSyncedAt && <span>Last synced: {conn.lastSyncedAt.slice(0, 19).replace('T', ' ')} UTC</span>}
                    </div>
                    {conn.lastError && (
                      <p className="text-xs text-rose-600 font-medium">{conn.lastError}</p>
                    )}
                  </div>
                  {canManage && conn.provider === 'gmail' && conn.status !== 'disconnected' && (
                    <div className="flex items-center gap-2 shrink-0">
                      {conn.status !== 'connected' && (
                        <button
                          type="button"
                          disabled={busyLocks.includes(`gmail:check:${conn.id}`)}
                          onClick={() => { void handleGmailAction(conn.id, 'check'); }}
                          className="px-3 py-1.5 rounded-md border border-[var(--line)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer"
                        >
                          Check sign-in
                        </button>
                      )}
                      {conn.status === 'reauth_required' && (
                        <button
                          type="button"
                          disabled={busyLocks.includes('gmail:connect')}
                          onClick={() => { void handleConnectGmail(); }}
                          className="px-3 py-1.5 rounded-md border border-[var(--line)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer"
                        >
                          Reconnect
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyLocks.includes(`gmail:disconnect:${conn.id}`)}
                        onClick={() => { void handleGmailAction(conn.id, 'disconnect'); }}
                        className="px-3 py-1.5 rounded-md border border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                      >
                        Disconnect
                      </button>
                    </div>
                  )}
                  {canManage && conn.status !== 'disconnected' && conn.status !== 'pending_auth' && (
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => { void handleSyncConnection(conn.id); }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      <RefreshCw size={12} className={cn(syncing && 'animate-spin')} aria-hidden="true" />
                      {syncing ? 'Syncing…' : 'Sync Now'}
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
              <ShieldAlert size={16} className="text-amber-600" aria-hidden="true" />
              Sync Exceptions &amp; Quarantine Queue ({exceptions.length})
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Unmapped accounts, tax codes, or closed-period imports are quarantined here with scrubbed diagnostics instead of bypassing ledger validation.
            </p>
          </div>
        </div>

        {exceptions.length === 0 ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 flex items-center gap-2 text-xs text-emerald-800">
            <CheckCircle2 size={15} aria-hidden="true" />
            All clear — zero quarantined external records waiting for review.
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
                          ({exc.occurrences} {exc.occurrences === 1 ? 'attempt' : 'attempts'})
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
                        aria-label={`Resolution note for ${exc.externalId}`}
                        placeholder="Optional resolution note (e.g. mapped account 4100)"
                        value={notesByException[exc.id] ?? ''}
                        onChange={(e) => setNotesByException(prev => ({ ...prev, [exc.id]: e.target.value }))}
                        className="flex-1 rounded-md border border-[var(--line)] bg-[var(--ink)] px-2.5 py-1.5 text-xs text-[var(--text)]"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => { void handleResolveQuarantine(exc.id, 'retry'); }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          {retrying ? 'Retrying…' : 'Retry & Resolve'}
                        </button>
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => { void handleResolveQuarantine(exc.id, 'dismiss'); }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] text-xs font-semibold hover:bg-[var(--ink)] disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle size={12} aria-hidden="true" />
                          {dismissing ? 'Dismissing…' : 'Dismiss'}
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
            Recent Sync Runs
          </h3>
          <div className="divide-y divide-[var(--line)] border border-[var(--line)] rounded-lg text-xs">
            {recentRuns.slice(0, 8).map((run) => (
              <div key={run.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[var(--text)]">{run.provider}</span>
                  <span className="font-mono text-xs text-[var(--muted)]">{run.status}</span>
                </div>
                <div className="text-xs text-[var(--muted)]">
                  +{run.importedCount} new · {run.updatedCount} updated · {run.skippedCount} unchanged · {run.quarantinedCount} quarantined
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
