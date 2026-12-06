import React, { useEffect, useRef, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runNamedCommand } from '../../../lib/commandByName';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';

interface RememberedChoice {
  command: string;
  subject: string;
  field: string;
  cases: number;
  choices: Record<string, number>;
  offered: { value: string } | null;
}

function parseChoices(value: unknown): RememberedChoice[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { remembered?: unknown }).remembered)) throw new Error('The remembered choices response was incomplete.');
  const rows: unknown[] = (value as { remembered: unknown[] }).remembered;
  if (!rows.every(row => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return typeof r.command === 'string' && typeof r.subject === 'string' && typeof r.field === 'string' &&
      Number.isSafeInteger(r.cases) && (r.cases as number) >= 0 && !!r.choices && typeof r.choices === 'object' && !Array.isArray(r.choices) &&
      Object.values(r.choices).every(n => Number.isSafeInteger(n) && n >= 0) &&
      (r.offered === null || (!!r.offered && typeof r.offered === 'object' && typeof (r.offered as { value?: unknown }).value === 'string'));
  })) throw new Error('The remembered choices response was incomplete.');
  return rows as RememberedChoice[];
}

/** Remount on identity or workspace changes: no old workspace data remains on screen. */
export default function RememberedChoices() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  const available = useAuthStore(s => !!s.user && !s.user.isAnonymous && !s.isGuest);
  const role = useCurrentRole();
  return <RememberedChoicesPanel key={JSON.stringify([workspaceId, uid, available])} workspaceId={workspaceId || ''} uid={uid || ''} available={available} canForget={role !== 'viewer'} />;
}

function RememberedChoicesPanel({ workspaceId, uid, available, canForget }: { workspaceId: string; uid: string; available: boolean; canForget: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState<RememberedChoice[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(true);
  const pending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => mounted.current && useAuthStore.getState().currentWorkspaceId === workspaceId && useAuthStore.getState().user?.uid === uid && !useAuthStore.getState().isGuest && !useAuthStore.getState().user?.isAnonymous;

  const read = async () => parseChoices(await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sandboxes/remembered` }));
  const load = async () => {
    if (!available || !workspaceId || pending.current) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try { const result = await read(); if (current()) setRows(result); }
    catch (err) { if (current()) setError(err instanceof Error ? err.message : 'Could not load remembered choices.'); }
    finally { pending.current = false; if (current()) setBusy(false); }
  };
  const forget = async (row?: RememberedChoice) => {
    if (!available || !workspaceId || !canForget || pending.current) return;
    if (!window.confirm(row ? `Forget the remembered ${row.field} choice for ${row.subject}?` : 'Forget all remembered choices for these books?')) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await runNamedCommand('assistant.forgetremembered', row ? { command: row.command, subject: row.subject, field: row.field } : {}, { workspaceId });
      if (!current()) return;
      setRows(null);
      setNotice('Forgotten. Refreshing the list…');
      try { const result = await read(); if (current()) { setRows(result); setNotice('Remembered choices updated.'); } }
      catch { if (current()) { setNotice('The choice was forgotten, but the list could not be refreshed.'); setError('Retry loading the list.'); } }
    } catch (err) { if (current()) setError(err instanceof Error ? err.message : 'Could not forget the choice.'); }
    finally { pending.current = false; if (current()) setBusy(false); }
  };
  return <section className="ledger-card space-y-3 p-6" aria-labelledby="remembered-choices-title">
    <h2 id="remembered-choices-title" className="text-xl font-bold">Remembered choices</h2>
    <p className="text-sm text-[var(--muted)]">Choices from earlier decisions can be suggested in a draft; you still review and accept it. Forgetting them does not change existing records.</p>
    {!available || !workspaceId ? <p>Sign in and select a workspace to see remembered choices.</p> : <>
      {!expanded ? <button type="button" className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold" onClick={() => { setExpanded(true); void load(); }}>Show remembered choices</button> : <>
        {busy && <p role="status">Working…</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {(!rows || error) && <button type="button" disabled={busy} onClick={() => void load()} className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold disabled:opacity-50">Retry loading choices</button>}
        {rows && rows.length === 0 && <p>No remembered choices for these books.</p>}
        {rows && rows.length > 0 && <>
          {!canForget && <p>Only an owner, accountant or bookkeeper can forget choices.</p>}
          <ul className="space-y-3">{rows.map(row => <li key={JSON.stringify([row.command, row.subject, row.field])} className="rounded-lg border border-[var(--line)] p-3 text-sm break-words">
            <p><strong>{row.subject}</strong> · {row.field} · {row.command}</p>
            <p>{row.cases} {row.cases === 1 ? 'case' : 'cases'}; {row.offered ? `currently suggested: ${row.offered.value}` : 'not currently suggested'}</p>
            <p>Recorded choices: {Object.entries(row.choices).map(([value, count]) => `${value} (${count})`).join(', ') || 'none'}</p>
            {canForget && <button type="button" disabled={busy} onClick={() => void forget(row)} aria-label={`Forget ${row.field} for ${row.subject} (${row.command})`} className="min-h-11 rounded-lg border border-[var(--line)] px-3 font-semibold disabled:opacity-50">Forget</button>}
          </li>)}</ul>
          {canForget && <button type="button" disabled={busy} onClick={() => void forget()} className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold disabled:opacity-50">Forget all</button>}
        </>}
      </>}
    </>}
  </section>;
}
