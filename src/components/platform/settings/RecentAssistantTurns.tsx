import React, { useEffect, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand } from '../../../lib/runCommand';
import { currentIdentity, useAuthStore } from '../../../stores/useAuthStore';

interface Turn { at: string; path: string; model: string | null; steps: number; costCents: number | null; ok: boolean }

function parseTurns(body: unknown): Turn[] {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { turns?: unknown }).turns)) throw new Error('The assistant usage response was incomplete.');
  const rows: unknown[] = (body as { turns: unknown[] }).turns;
  if (rows.length > 50 || !rows.every(row => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return typeof r.at === 'string' && typeof r.path === 'string' && (r.model === null || typeof r.model === 'string') &&
      Number.isSafeInteger(r.steps) && (r.steps as number) >= 0 &&
      (r.costCents === null || (typeof r.costCents === 'number' && Number.isFinite(r.costCents) && r.costCents >= 0)) && typeof r.ok === 'boolean';
  })) throw new Error('The assistant usage response was incomplete.');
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
    runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/usage/assistant-turns?limit=20`, signal: controller.signal, parse: parseTurns })
      .then(rows => { if (current()) setResult({ version, rows }); })
      .catch(err => { if (current()) setResult({ version, error: err instanceof Error ? err.message : 'Could not load assistant turns.' }); });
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
    <h4 id="recent-assistant-turns-title" className="font-bold text-sm">Recent assistant turns</h4>
    <p className="text-xs text-[var(--muted)]">Up to 20 finished turns, newest first. Questions and answers are not shown. Steps are model calls; costs are in US cents.</p>
    {!requested ? <button type="button" className="min-h-11 px-3 rounded-lg border border-[var(--line)] text-sm font-semibold" onClick={() => setRequested(true)}>Show recent turns</button> : <>
      {!shown && <p role="status">Loading recent turns…</p>}
      {shown?.error && <p role="alert">Could not load recent turns: {shown.error}</p>}
      {shown && <button type="button" className="min-h-11 px-3 rounded-lg border border-[var(--line)] text-sm font-semibold" onClick={() => setVersion(v => v + 1)}>{shown.error ? 'Retry recent turns' : 'Refresh recent turns'}</button>}
      {shown?.rows?.length === 0 && <p>No finished assistant turns yet.</p>}
      {!!shown?.rows?.length && <div className="overflow-x-auto"><table className="min-w-full text-sm text-left">
        <caption className="sr-only">Recent assistant turns</caption>
        <thead><tr><th scope="col">Time</th><th scope="col">Path</th><th scope="col">Model</th><th scope="col">Steps</th><th scope="col">Cost (US cents)</th><th scope="col">Outcome</th></tr></thead>
        <tbody>{rowsWithKeys!.map(({ turn, key }) => <tr key={key} className="border-t border-[var(--line)]">
          <td className="py-2 pe-3"><bdi>{turn.at}</bdi></td><td className="py-2 pe-3">{turn.path === 'rule' || turn.path === 'code' ? 'Code' : turn.path === 'cache' ? 'Cache' : turn.path === 'model' ? 'Model' : turn.path}</td>
          <td className="py-2 pe-3"><bdi>{turn.model || '—'}</bdi></td><td className="py-2 pe-3">{turn.steps}</td>
          <td className="py-2 pe-3">{turn.costCents === null ? 'Not priced yet' : String(turn.costCents)}</td><td className="py-2">{turn.ok ? 'Completed' : 'Failed'}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
  </section>;
}
