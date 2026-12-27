import React, { useEffect, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand } from '../../../lib/runCommand';
import { currentIdentity, useAuthStore } from '../../../stores/useAuthStore';
import { RowTable } from '../../ui/RowTable';
import { useArea } from '../../../locales/useArea';
import { floQuality } from '../../../locales/areas/flo-quality';

interface Turn { at: string; path: string; model: string | null; steps: number; costCents: number | null; providerCostCents: number | null; chargedCredits: number | null; ok: boolean }

function parseTurns(body: unknown, incomplete: string): Turn[] {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { turns?: unknown }).turns)) throw new Error(incomplete);
  const rows: unknown[] = (body as { turns: unknown[] }).turns;
  if (rows.length > 50 || !rows.every(row => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return typeof r.at === 'string' && typeof r.path === 'string' && (r.model === null || typeof r.model === 'string') &&
      Number.isSafeInteger(r.steps) && (r.steps as number) >= 0 &&
      (r.costCents === null || (typeof r.costCents === 'number' && Number.isFinite(r.costCents) && r.costCents >= 0)) &&
      (r.providerCostCents === null || (typeof r.providerCostCents === 'number' && Number.isFinite(r.providerCostCents) && r.providerCostCents >= 0)) &&
      (r.chargedCredits === null || (typeof r.chargedCredits === 'number' && Number.isFinite(r.chargedCredits) && r.chargedCredits >= 0)) && typeof r.ok === 'boolean';
  })) throw new Error(incomplete);
  return rows as Turn[];
}

/** Owners/accountants only; remount on identity, workspace or permission change to discard old rows. */
export default function RecentAssistantTurns() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const identity = useAuthStore(() => currentIdentity());
  const available = useAuthStore(s => !!s.user && !s.user.isAnonymous && !s.isGuest);
  const role = useCurrentRole();
  if (!workspaceId || !identity || !available || !['owner', 'accountant'].includes(role)) return null;
  return <RecentTurns key={JSON.stringify([workspaceId, identity, role])} workspaceId={workspaceId} identity={identity} role={role} />;
}

function RecentTurns({ workspaceId, identity, role }: { workspaceId: string; identity: string; role: string }) {
  const t = useArea(floQuality);
  const [requested, setRequested] = useState(false);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ version: number; rows?: Turn[]; error?: string } | null>(null);
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    let live = true;
    const current = () => {
      const state = useAuthStore.getState();
      const workspace = state.workspaces.find(w => w.id === workspaceId);
      const actualRole = workspace?.uid === state.user?.uid ? 'owner' : workspace?.roles?.[state.user?.uid || ''];
      return live && state.currentWorkspaceId === workspaceId && currentIdentity() === identity && !state.isGuest && !state.user?.isAnonymous && actualRole === role;
    };
    runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/usage/assistant-turns?limit=20`, signal: controller.signal, parse: body => parseTurns(body, floQuality.t('The assistant usage response was incomplete.')) })
      .then(rows => { if (current()) setResult({ version, rows }); })
      .catch(err => { if (current()) setResult({ version, error: err instanceof Error ? err.message : floQuality.t('Could not load assistant turns.') }); });
    return () => { live = false; controller.abort(); };
  }, [workspaceId, identity, role, requested, version]);
  const shown = result?.version === version ? result : null;
  const occurrences = new Map<string, number>();
  const rowsWithKeys = shown?.rows?.map(turn => {
    const content = JSON.stringify(turn);
    const count = (occurrences.get(content) || 0) + 1;
    occurrences.set(content, count);
    return { turn, key: `${content}:${count}` };
  });
  return <section aria-labelledby="recent-assistant-turns-title" className="space-y-3 pt-4 border-t border-[var(--line)]">
    <h4 id="recent-assistant-turns-title" className="font-bold text-sm">{t('Recent assistant turns')}</h4>
    <p className="text-xs text-[var(--muted)]">{t('Up to 20 finished turns, newest first. Questions and answers are not shown. Steps are model calls; provider cost and estimated cost are in US cents; charged credits are shown separately.')}</p>
    {!requested ? <button type="button" className="min-h-11 px-3 rounded-lg border border-[var(--line)] text-sm font-semibold" onClick={() => setRequested(true)}>{t('Show recent turns')}</button> : <>
      {!shown && <p role="status">{t('Loading recent turns…')}</p>}
      {shown?.error && <p role="alert">{t('Could not load recent turns: {error}', { error: shown.error })}</p>}
      {shown && <button type="button" className="min-h-11 px-3 rounded-lg border border-[var(--line)] text-sm font-semibold" onClick={() => setVersion(v => v + 1)}>{shown.error ? t('Retry recent turns') : t('Refresh recent turns')}</button>}
      {shown?.rows?.length === 0 && <p>{t('No finished assistant turns yet.')}</p>}
      {!!rowsWithKeys?.length && <div className="overflow-x-auto" role="region" aria-label={t('Recent assistant turns')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}<RowTable
        caption={t('Recent assistant turns')} rows={rowsWithKeys} rowKey={row => row.key} rowHeaderColumn={false}
        tableClassName="min-w-full text-sm text-left" rowClassName="border-t border-[var(--line)]"
        columns={[
          { header: t('Time'), className: 'py-2 pe-3', cell: ({ turn }) => <bdi>{turn.at}</bdi> },
          { header: t('Path'), className: 'py-2 pe-3', cell: ({ turn }) => turn.path === 'rule' || turn.path === 'code' ? t('Code') : turn.path === 'cache' ? t('Cache') : turn.path === 'model' ? t('Model') : turn.path },
          { header: t('Model'), className: 'py-2 pe-3', cell: ({ turn }) => <bdi>{turn.model || '—'}</bdi> },
          { header: t('Steps'), className: 'py-2 pe-3', cell: ({ turn }) => turn.steps },
          { header: t('Provider cost (US cents)'), className: 'py-2 pe-3', cell: ({ turn }) => turn.providerCostCents === null ? t('Not reported') : String(turn.providerCostCents) },
          { header: t('Charged credits'), className: 'py-2 pe-3', cell: ({ turn }) => turn.chargedCredits === null ? t('Not recorded') : String(turn.chargedCredits) },
          { header: t('Cost (US cents)'), className: 'py-2 pe-3', cell: ({ turn }) => turn.costCents === null ? t('Not priced yet') : String(turn.costCents) },
          { header: t('Outcome'), className: 'py-2', cell: ({ turn }) => turn.ok ? t('Completed') : t('Failed') },
        ]}
      /></div>}
    </>}
  </section>;
}
