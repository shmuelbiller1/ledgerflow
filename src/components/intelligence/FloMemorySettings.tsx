import React, { useEffect, useId, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { runCommand } from '../../lib/runCommand';
import { runNamedCommand } from '../../lib/commandByName';
import { assistantTextIn, useAssistantText } from './assistantText';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import ExpandableSection from '../ui/ExpandableSection';
import { screenLocale } from '../../lib/monthTitle';

type Settings = { enabled: boolean; compressAfterDays: 1 | 7 | 30; budgetTokens: 8000 | 16000 | 32000 };
type Memory = { settings: Settings; savedMessages: number; extraTokensPerQuestion: { minTokens: number; maxTokens: number }; retentionDays: number };

/**
 * "Remember conversations across sessions" (issue #1067): OFF by default, for this person in this workspace only.
 * Shows what memory stores and costs, and lets the person export or delete what was saved.
 */
export function FloMemorySettings({ base, workspaceId }: { base: string; workspaceId: string }) {
  const id = useId();
  const [memory, setMemory] = useState<Memory | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  const t = useAssistantText();
  const loading = open && !memory && !error;

  // loaded only when the panel is opened: no extra call for people who never look
  useEffect(() => {
    if (!open) return;
    let live = true;
    runCommand<Memory>({ path: `${base}/memory` })
      .then(m => { if (live && m?.settings && m.extraTokensPerQuestion) { setMemory(m); setError(''); } })
      .catch(() => { if (live) setError(assistantTextIn(uiLanguageNow())('Memory settings could not be loaded.')); });
    return () => { live = false; };
  }, [base, tick, open]);

  const save = async (next: Settings) => {
    setBusy(true); setError('');
    try {
      // the saved values are shown before the controls come back, so a quick second change never sends old ones (Codex #1071)
      const saved = await runNamedCommand<{ settings?: Settings }>('assistant.setmemory', next, { workspaceId });
      setMemory(m => m ? { ...m, settings: saved?.settings ?? next } : m);
      setTick(t => t + 1);
    }
    catch { setError(t('The memory setting could not be saved.')); }
    finally { setBusy(false); }
  };
  const exportAll = async () => {
    try {
      const data = await runCommand<unknown>({ path: `${base}/memory/export` });
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'flo-memory.json'; a.click();
      URL.revokeObjectURL(url);
    } catch { setError(t('The saved conversation could not be exported.')); }
  };
  const clearAll = async () => {
    if (!window.confirm(t('Delete every saved message with Flo in this workspace? This cannot be undone.'))) return;
    setBusy(true);
    try { await runNamedCommand('assistant.forgetmemory', {}, { workspaceId }); setTick(t => t + 1); }
    catch { setError(t('The saved conversation could not be deleted.')); }
    finally { setBusy(false); }
  };

  const s = memory?.settings;
  return <ExpandableSection
    open={open}
    onOpenChange={setOpen}
    title={memory ? (s?.enabled ? t('Memory: on ({count} saved messages)', { count: memory.savedMessages }) : t('Memory: off')) : t('Memory (off unless you turn it on)')}
    className="rounded-lg text-sm"
  >
    <div className="space-y-3 text-[var(--muted)]">
      {error && <p role="alert" className="text-[var(--neg)] dark:text-[var(--neg)]">{error} <button type="button" className="underline" disabled={busy} aria-busy={busy} onClick={() => { setError(''); setTick(t => t + 1); }}>{t('Try again')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button></p>}
      {loading && <p role="status">{t('Loading…')}</p>}
      <label className="flex min-h-11 items-center gap-3 font-semibold text-[var(--text)]">
        <input type="checkbox" checked={!!s?.enabled} disabled={!s || busy} aria-busy={busy} onChange={e => s && save({ ...s, enabled: e.target.checked })} />
        {t('Remember conversations across sessions')}
      </label>
      <p>{t("Off by default. When on, your questions and Flo's answers in this workspace are saved for you only, so you can say “continue what we were doing yesterday”. Remembered messages are history, not permission: every change still needs your review. Keys and card numbers are removed before saving. Messages are kept {days} days.", { days: memory?.retentionDays ?? 365 })}</p>
      {memory && <p>{t('Cost: each question may send up to about {tokens} extra tokens of history, which uses more AI credits. Shortening old messages happens on the server without an AI call, so it costs nothing extra.', { tokens: memory.extraTokensPerQuestion.maxTokens.toLocaleString(screenLocale()) })}</p>}
      {s && <div className="flex flex-wrap gap-4">
        <label htmlFor={`${id}-days`} className="flex items-center gap-2">{t('Shorten messages older than')}
          <select id={`${id}-days`} value={s.compressAfterDays} disabled={busy} aria-busy={busy} onChange={e => save({ ...s, compressAfterDays: Number(e.target.value) as Settings['compressAfterDays'] })}
            className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]">
            <option value={1}>{t('1 day')}</option><option value={7}>{t('{count} days', { count: 7 })}</option><option value={30}>{t('{count} days', { count: 30 })}</option>
          </select></label>
        <label htmlFor={`${id}-budget`} className="flex items-center gap-2">{t('or when history passes')}
          <select id={`${id}-budget`} value={s.budgetTokens} disabled={busy} aria-busy={busy} onChange={e => save({ ...s, budgetTokens: Number(e.target.value) as Settings['budgetTokens'] })}
            className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]">
            {[8, 16, 32].map(k => <option key={k} value={k * 1000}>{t('{count}k tokens', { count: k })}</option>)}
          </select></label>
      </div>}
      <p>{t('Shortened messages stay saved word for word; only what Flo sees is shorter.')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={exportAll} disabled={!memory || busy} aria-busy={busy} className="btn-tonal font-semibold text-[var(--text)]">{busy ? t('Saving…') : t('Export saved messages')}</button>
        <button type="button" onClick={clearAll} disabled={!memory || busy} aria-busy={busy} className="min-h-11 rounded-lg border border-[var(--neg)]/30 px-4 font-semibold text-[var(--neg)] dark:text-[var(--neg)] disabled:opacity-50">{busy ? t('Saving…') : t('Delete saved messages')}</button>
      </div>
    </div>
  </ExpandableSection>;
}
