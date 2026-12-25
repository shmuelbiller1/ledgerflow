import React, { useEffect, useRef, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runNamedCommand } from '../../../lib/commandByName';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

interface RememberedChoice {
  command: string;
  subject: string;
  field: string;
  cases: number;
  choices: Record<string, number>;
  offered: { value: string } | null;
  rule?: string;
}

function parseChoices(value: unknown): RememberedChoice[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { remembered?: unknown }).remembered)) throw new Error(settingsRulesWords.t('rememberedChoices.rememberedChoicesResponseWasIncomplete'));
  const rows: unknown[] = (value as { remembered: unknown[] }).remembered;
  if (!rows.every(row => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Record<string, unknown>;
    return typeof r.command === 'string' && typeof r.subject === 'string' && typeof r.field === 'string' &&
      Number.isSafeInteger(r.cases) && (r.cases as number) >= 0 && !!r.choices && typeof r.choices === 'object' && !Array.isArray(r.choices) &&
      Object.values(r.choices).every(n => Number.isSafeInteger(n) && n >= 0) &&
      (r.rule === undefined || typeof r.rule === 'string') && (r.offered === null || (!!r.offered && typeof r.offered === 'object' && typeof (r.offered as { value?: unknown }).value === 'string'));
  })) throw new Error(settingsRulesWords.t('rememberedChoices.rememberedChoicesResponseWasIncomplete'));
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
  const t = useArea(settingsRulesWords);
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
    catch (err) { if (current()) setError(err instanceof Error ? err.message : t('rememberedChoices.couldNotLoadRememberedChoices')); }
    finally { pending.current = false; if (current()) setBusy(false); }
  };
  const forget = async (row?: RememberedChoice) => {
    if (!available || !workspaceId || !canForget || pending.current) return;
    if (!window.confirm(row ? t('rememberedChoices.forgetRememberedChoice', { field: row.field, subject: row.subject }) : t('rememberedChoices.forgetAllRememberedChoicesThese'))) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await runNamedCommand('assistant.forgetremembered', row ? { command: row.command, subject: row.subject, field: row.field } : {}, { workspaceId });
      if (!current()) return;
      setRows(null);
      setNotice(t('rememberedChoices.forgottenRefreshingList'));
      try { const result = await read(); if (current()) { setRows(result); setNotice(t('rememberedChoices.rememberedChoicesUpdated')); } }
      catch { if (current()) { setNotice(t('rememberedChoices.choiceWasForgottenButList')); setError(t('rememberedChoices.retryLoadingList')); } }
    } catch (err) { if (current()) setError(err instanceof Error ? err.message : t('rememberedChoices.couldNotForgetChoice')); }
    finally { pending.current = false; if (current()) setBusy(false); }
  };
  return <section className="ledger-card space-y-3 p-6" aria-labelledby="remembered-choices-title">
    <h2 id="remembered-choices-title" className="text-xl font-bold">{t('rememberedChoices.rememberedChoices')}</h2>
    <p className="text-sm text-[var(--muted)]">{t('rememberedChoices.choicesFromEarlierDecisionsCan')}</p>
    {!available || !workspaceId ? <p>{t('rememberedChoices.signSelectWorkspaceSeeRemembered')}</p> : <>
      {!expanded ? <button type="button" className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold" onClick={() => { setExpanded(true); void load(); }}>{t('rememberedChoices.showRememberedChoices')}</button> : <>
        {busy && <p role="status">{t('rememberedChoices.working')}</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {(!rows || error) && <button type="button" disabled={busy} onClick={() => void load()} className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold disabled:opacity-50">{t('rememberedChoices.retryLoadingChoices')}</button>}
        {rows && rows.length === 0 && <p>{t('rememberedChoices.noRememberedChoicesTheseBooks')}</p>}
        {rows && rows.length > 0 && <>
          {!canForget && <p>{t('rememberedChoices.onlyOwnerAccountantBookkeeperCan')}</p>}
          <ul className="space-y-3">{rows.map(row => <li key={JSON.stringify([row.command, row.subject, row.field])} className="rounded-lg border border-[var(--line)] p-3 text-sm break-words">
            <p><strong>{row.subject}</strong> · {row.field} · {row.command}</p>
            {row.rule && <p className="font-semibold">{t('rememberedChoices.yourRule', { value: row.rule })}</p>}
            <p>{row.cases === 1 ? row.offered ? t('rememberedChoices.1CaseCurrentlySuggested', { value: row.offered.value }) : t('rememberedChoices.1CaseNotCurrentlySuggested') : row.offered ? t('rememberedChoices.casesCurrentlySuggested', { cases: row.cases, value: row.offered.value }) : t('rememberedChoices.casesNotCurrentlySuggested', { cases: row.cases })}</p>
            <p>{t('rememberedChoices.recordedChoices', { entries: Object.entries(row.choices).map(([value, count]) => `${value} (${count})`).join(', ') || t('rememberedChoices.none') })}</p>
            {canForget && <button type="button" disabled={busy} onClick={() => void forget(row)} aria-label={t('rememberedChoices.forget', { field: row.field, subject: row.subject, command: row.command })} className="min-h-11 rounded-lg border border-[var(--line)] px-3 font-semibold disabled:opacity-50">{t('rememberedChoices.forget2')}</button>}
          </li>)}</ul>
          {canForget && <button type="button" disabled={busy} onClick={() => void forget()} className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold disabled:opacity-50">{t('rememberedChoices.forgetAll')}</button>}
        </>}
      </>}
    </>}
  </section>;
}
