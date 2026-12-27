import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { BankLineMatch, OpenDocument } from '../../lib/bankLineMatches';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { recordMatchesOn } from '../../lib/scheduledWork';
import { useUIStore } from '../../stores/useUIStore';
import { guestSession } from '../../lib/db/guestDatabase';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { commandErrorMessage, runCommand, writeWasAccepted } from '../../lib/runCommand';
import { formatCurrency, formatDate } from '../../lib/utils';
import { bankMatches } from '../../locales/areas/bank-matches';
import { useArea } from '../../locales/useArea';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import ExpandableSection from '../ui/ExpandableSection';
import type { BankLineActionTarget } from './BankLineActionDialog';

/** Documents named on one line, and lines shown before "Show more". */
const SHOWN = 3;
const ROWS = 8;

/**
 * Bank page: which waiting bank lines pay an open invoice or bill (docs/PLAN.md §20). The server compares; what fits exactly
 * one can be recorded here with one press, the rest is listed with what makes it uncertain. This page records nothing by
 * itself; it says whether the daily run does, and an owner gets the way to that switch.
 */
export function BankMatchesPanel({ onChoose, onShow }: { onChoose: (line: BankLineActionTarget['line']) => void; onShow: (lineId: string) => void }) {
  const t = useArea(bankMatches);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const role = useCurrentRole();
  const canRecord = hasRoleAtLeast(role, 'bookkeeper');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const alone = recordMatchesOn(workspace, bookCurrencyFrom(workspace as never) ?? '');
  const bankLines = useLedgerStore(s => s.bankLines);
  useLedgerCollections('bankLines');
  const [answer, setAnswer] = useState<{ workspaceId: string; matches: BankLineMatch[]; incomplete: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState<'all' | string | null>(null);
  const [rows, setRows] = useState(ROWS);
  // asked again when a line arrives or is matched here or by someone else
  const waiting = useMemo(() => (bankLines || []).filter(line => line.status === 'pending').map(line => line.id).sort().join(' '), [bankLines]);

  const load = useCallback(async (live: () => boolean = () => true) => {
    if (!workspaceId) return;
    try {
      const found = await runCommand<{ matches?: BankLineMatch[]; incomplete?: boolean }>({ path: `/api/v1/transactions/bank-lines/matches?workspaceId=${encodeURIComponent(workspaceId)}` });
      if (live()) { setAnswer({ workspaceId, matches: found.matches ?? [], incomplete: found.incomplete === true }); setFailed(false); }
    } catch (err) {
      console.warn('[BankMatches] not loaded:', err);
      if (live()) setFailed(true);
    }
  }, [workspaceId]);

  const sample = Boolean(guestSession());
  useEffect(() => {
    if (sample || !waiting) return;
    let live = true;
    void Promise.resolve().then(() => load(() => live));
    return () => { live = false; };
  }, [load, sample, waiting]);

  if (sample || !waiting) return null;
  if (failed) {
    return (
      <p role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm text-[var(--text)]">
        {t('failed')} <button type="button" className="btn-tonal" onClick={() => void load()}>{t('again')}</button>
      </p>
    );
  }
  if (answer === null) {
    return (
      <div role="status" aria-label={t('title')} aria-busy="true" className="mb-4 shrink-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
        <h2 className="text-base font-bold text-[var(--text)]">{t('title')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('loading')}</p>
      </div>
    );
  }
  const pending = new Set(waiting.split(' '));
  // another workspace's answer, or a line matched meanwhile, is not shown
  const matches = answer.workspaceId === workspaceId ? answer.matches.filter(match => pending.has(match.line.id)) : [];
  if (!matches.length) return null;
  const clear = matches.filter(match => match.verdict === 'clear');
  const ask = matches.filter(match => match.verdict === 'ask');

  const money = (cents: number, currency: string) => formatCurrency(cents, currency);
  const named = (doc: OpenDocument) => `${doc.number || doc.id} · ${doc.partyName || t('noName')}`;
  const lineName = ({ line }: BankLineMatch) => `${line.description} ${money(line.amountCents, line.currency)}`;

  const record = async (chosen: BankLineMatch[]) => {
    if (busy) return;
    setBusy(true);
    setRecording(chosen.length === 1 ? chosen[0].line.id : 'all');
    let done = 0;
    try {
      for (const { line, documents: [doc] } of chosen) {
        try {
          await runCommand({
            path: `/api/v1/transactions/bank-lines/${encodeURIComponent(line.id)}/pay`, method: 'POST',
            body: { workspaceId, ...(line.accountId ? { bankAccountId: line.accountId } : {}), allocations: [{ documentId: doc.id, amountCents: doc.dueCents }] },
          });
        } catch (err) {
          // saved, and only the answer was lost
          if (!writeWasAccepted(err)) throw err;
        }
        done += 1;
      }
      toast.success(done === 1 ? t('recorded.one') : t('recorded.many', { count: done }));
    } catch (err) {
      const reason = commandErrorMessage(err, uiLanguageNow());
      toast.error(chosen.length === 1 ? reason : t('partly', { done, count: chosen.length, reason }));
    } finally {
      setBusy(false);
      setRecording(null);
      void load();
    }
  };

  const row = (match: BankLineMatch, what: React.ReactNode, action: React.ReactNode) => (
    <li key={match.line.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--line)] py-2 text-sm">
      <span className="min-w-0 flex-1 basis-64">
        <span className="block break-words font-semibold text-[var(--text)]"><bdi>{match.line.description}</bdi></span>
        <span className="block text-xs text-[var(--muted)]">{formatDate(match.line.date)} · {what}</span>
      </span>
      <span dir="ltr" className="font-mono tabular-nums text-[var(--text)]">{money(match.line.amountCents, match.line.currency)}</span>
      {canRecord && action}
    </li>
  );

  const more = (count: number) => count > rows && <button type="button" className="btn-quiet" onClick={() => setRows(rows * 4)}>{t('more', { count: count - rows })}</button>;

  return (
    <section aria-label={t('title')} className="mb-4 shrink-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--text)]">{t('title')}</h2>
          <p className="text-sm text-[var(--muted)]">
            {clear.length === 0 ? (answer?.incomplete ? t('incomplete') : t('ready.none')) : clear.length === 1 ? t('ready.one') : t('ready.many', { count: clear.length })}
          </p>
          {(alone || (role === 'owner' && clear.length > 0)) && <p className="text-xs text-[var(--muted)]">
            {alone ? t('alone.on', { amount: money(alone.askAboveCents, alone.currency) }) : t('alone.offer')}
            {role === 'owner' && <> <button type="button" className="font-semibold text-[var(--brass-text)] underline"
              onClick={() => { useUIStore.getState().setActiveSettingsTab('schedule'); useUIStore.getState().setActiveTab('settings'); }}>{t('alone.open')}</button></>}
          </p>}
        </div>
        {canRecord && clear.length > 1 && <button type="button" className="btn-primary" disabled={busy} aria-busy={busy && recording === 'all'} onClick={() => void record(clear)}>{busy && recording === 'all' ? t('recording') : t('recordAll', { count: clear.length })}</button>}
      </div>
      {clear.length > 0 && <ul className="mt-2">
        {clear.slice(0, rows).map(match => {
          const doc = match.documents[0];
          return row(match, t('pays', { kind: t(`kind.${doc.kind}`), number: doc.number || doc.id, party: doc.partyName || t('noName') }),
            <button type="button" className="btn-tonal" disabled={busy} aria-busy={recording === match.line.id} aria-label={t('recordFor', { line: lineName(match) })} onClick={() => void record([match])}>{recording === match.line.id ? t('recording') : t('record')}</button>);
        })}
      </ul>}
      {more(clear.length)}
      {ask.length > 0 && <ExpandableSection className="mt-3" title={t('check', { count: ask.length })} defaultOpen={clear.length === 0}>
        <ul>
          {ask.slice(0, rows).map(match => {
            const list = match.documents.slice(0, SHOWN).map(named).join(', ');
            const others = match.documents.length - SHOWN;
            const elsewhere = match.reasons.includes('noRate') || match.reasons.includes('alreadyRecorded');
            return row(match, <>{others > 0 ? t('fits.more', { list, count: others }) : t('fits.one', { list })}. {match.reasons.map(reason => t(`why.${reason}`)).join(' ')}</>,
              elsewhere
                ? <button type="button" className="btn-tonal" aria-label={t('showFor', { line: lineName(match) })} onClick={() => onShow(match.line.id)}>{t('show')}</button>
                : <button type="button" className="btn-tonal" aria-label={t('chooseFor', { line: lineName(match) })} onClick={() => onChoose(match.line)}>{t('choose')}</button>);
          })}
        </ul>
        {more(ask.length)}
      </ExpandableSection>}
    </section>
  );
}
