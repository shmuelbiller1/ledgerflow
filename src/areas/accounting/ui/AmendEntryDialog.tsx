import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { amendDifference } from '../domain/amendEntry';
import type { JournalListEntry } from '../../../components/ledger/JournalView';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { runCommand } from '../../../lib/runCommand';
import { formatDecimal, parseAmountToCents, amountStep, formatDate } from '../../../lib/utils';
import { formatMoney } from '../../../lib/moneyFormat';
import { transactionsWords } from '../../../locales/areas/transactions';
import { useArea } from '../../../locales/useArea';
import type { Transaction } from '../../../types';

type Props = {
  entry: JournalListEntry;
  onClose: () => void;
  onAmended?: (result: { reversal?: Transaction; correction?: Transaction }) => void;
};

type DraftLine = { accountId: string; amountCents: number };

/** F-21: show the old and new lines, totals and account effects, then ask for a second confirmation before posting both entries. */
export default function AmendEntryDialog({ entry, onClose, onAmended }: Props) {
  const words = useArea(transactionsWords);
  const currency = useBookCurrency();
  const accounts = useLedgerStore(s => s.accounts || []);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [date, setDate] = useState(String(entry.date || '').slice(0, 10));
  const [description, setDescription] = useState(entry.description || '');
  const [payee, setPayee] = useState((entry as { payee?: string }).payee || '');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<DraftLine[]>(() => (entry.lines || []).map(line => ({
    accountId: line.accountId,
    amountCents: Number(line.debit || 0) - Number(line.credit || 0),
  })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const original = useMemo<Transaction>(() => ({
    ...(entry as unknown as Transaction),
    lines: (entry.lines || []).map(line => ({
      accountId: line.accountId,
      accountName: line.accountName,
      amountCents: Number(line.debit || 0) - Number(line.credit || 0),
    })),
  }), [entry]);
  const corrected = useMemo<Transaction>(() => ({
    ...original,
    date,
    description,
    payee: payee.trim() || undefined,
    lines: lines.map(line => ({ accountId: line.accountId, amountCents: line.amountCents })),
  }), [original, date, description, payee, lines]);
  const diff = useMemo(() => amendDifference(original, corrected, accounts, currency), [original, corrected, accounts, currency]);
  const debits = lines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0);
  const credits = lines.reduce((sum, line) => sum + Math.max(0, -line.amountCents), 0);
  const balanced = lines.length >= 2 && debits > 0 && debits === credits;
  const canReview = Boolean(reason.trim()) && Boolean(date) && balanced && !busy;

  const setLine = (index: number, patch: Partial<DraftLine>) => {
    setLines(prev => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  };

  const confirm = async () => {
    if (busy || !canReview) return;
    setBusy(true);
    setError(null);
    try {
      const raw = await runCommand<{
        data?: { reversal?: Transaction; correction?: Transaction };
        reversal?: Transaction;
        correction?: Transaction;
      }>({
        path: '/api/v1/commands/journal.amend',
        method: 'POST',
        body: {
          id: entry.id,
          reason: reason.trim(),
          date,
          description,
          ...(payee.trim() ? { payee: payee.trim() } : {}),
          lines: lines.map(line => ({ accountId: line.accountId, amountCents: line.amountCents })),
        },
      });
      const payload = raw?.data ?? raw;
      if (!payload?.reversal || !payload?.correction) throw new Error(words('amendEntry.notConfirmed'));
      const store = useLedgerStore.getState();
      const current = store.transactions || [];
      const updated = current.map(tx => tx.id === entry.id ? { ...tx, reversalEventId: payload.reversal!.id } : tx);
      store.setTransactions([payload.reversal, payload.correction, ...updated]);
      onAmended?.({ reversal: payload.reversal, correction: payload.correction });
      toast.success(words('amendEntry.posted'));
      onClose();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const differencePanel = (
    <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--ink)]/40 p-4 text-xs">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <h3 className="font-bold uppercase tracking-wider text-[var(--muted)]">{words('amendEntry.oldLines')}</h3>
          <table className="mt-2 w-full text-start">
            <thead><tr className="text-[var(--muted)]"><th className="text-start font-semibold">{words('amendEntry.account')}</th><th className="text-end font-semibold">{words('amendEntry.amount')}</th></tr></thead>
            <tbody>
              {diff.oldLines.map((line, i) => (
                <tr key={`${line.accountId}-${i}`}><td>{line.accountName}</td><td className="text-end font-mono">{line.amountCents >= 0 ? 'Dr' : 'Cr'} {formatMoney(Math.abs(line.amountCents), currency)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h3 className="font-bold uppercase tracking-wider text-[var(--muted)]">{words('amendEntry.newLines')}</h3>
          <table className="mt-2 w-full text-start">
            <thead><tr className="text-[var(--muted)]"><th className="text-start font-semibold">{words('amendEntry.account')}</th><th className="text-end font-semibold">{words('amendEntry.amount')}</th></tr></thead>
            <tbody>
              {diff.newLines.map((line, i) => (
                <tr key={`${line.accountId}-${i}`}><td>{line.accountName}</td><td className="text-end font-mono">{line.amountCents >= 0 ? 'Dr' : 'Cr'} {formatMoney(Math.abs(line.amountCents), currency)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2 border-t border-[var(--line)] pt-3 md:grid-cols-2">
        <div><span className="text-[var(--muted)]">{words('amendEntry.oldTotal')}: </span><span className="font-mono font-bold">{formatMoney(diff.oldTotalCents, currency)}</span></div>
        <div><span className="text-[var(--muted)]">{words('amendEntry.newTotal')}: </span><span className="font-mono font-bold">{formatMoney(diff.newTotalCents, currency)}</span></div>
      </div>
      <div className="border-t border-[var(--line)] pt-3">
        <h3 className="font-bold uppercase tracking-wider text-[var(--muted)]">{words('amendEntry.netEffect')}</h3>
        {diff.netByAccount.length === 0 ? <p className="mt-1 text-[var(--muted)]">{words('amendEntry.noAccountEffect')}</p> : (
          <ul className="mt-1 space-y-1">
            {diff.netByAccount.map(effect => (
              <li key={effect.accountId} className="flex items-center justify-between gap-3">
                <span>{effect.accountName}</span>
                <span className="font-mono font-semibold">{effect.netCents >= 0 ? '+' : '−'}{formatMoney(Math.abs(effect.netCents), currency)} {effect.netCents >= 0 ? words('amendEntry.debit') : words('amendEntry.credit')}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="border-t border-[var(--line)] pt-3 text-[var(--muted)]">
        <div>{words('amendEntry.dateChange')}: <span className="font-mono text-[var(--text)]">{diff.oldDate} → {diff.newDate}</span></div>
        <div>{words('amendEntry.descriptionChange')}: <span className="text-[var(--text)]">{diff.oldDescription || '—'} → {diff.newDescription || '—'}</span></div>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[220] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={words('amendEntry.title')}>
      <button type="button" aria-label={words('amendEntry.cancel')} className="absolute inset-0 bg-[var(--surface)]/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--ink)]/50 px-6 py-4">
          <div>
            <h2 className="text-lg font-bold text-[var(--text)]">{words('amendEntry.title')}</h2>
            <p className="text-xs text-[var(--muted)]">
              {entry.description || entry.id} · {formatDate(entry.date)} · {words('amendEntry.originalNeverEdited')}
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn-quiet">{words('amendEntry.cancel')}</button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
          {error && <div role="alert" className="rounded-xl border border-[var(--neg)]/30 bg-[var(--neg)]/10 p-3 text-xs font-semibold text-[var(--neg)]">{error}</div>}
          {step === 'edit' ? (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{words('amendEntry.correctedDate')}
                  <input aria-label={words('amendEntry.correctedDate')} type="date" value={date} onChange={e => setDate(e.target.value)} className="input-field px-3 py-2" />
                </label>
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)] md:col-span-2">{words('amendEntry.description')}
                  <input aria-label={words('amendEntry.description')} value={description} onChange={e => setDescription(e.target.value)} className="input-field px-3 py-2" />
                </label>
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{words('amendEntry.vendorPayee')}
                  <input aria-label={words('amendEntry.vendorPayee')} value={payee} onChange={e => setPayee(e.target.value)} className="input-field px-3 py-2" />
                </label>
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)] md:col-span-2">{words('amendEntry.reasonRequired')}
                  <input aria-label={words('amendEntry.reasonRequired')} required value={reason} onChange={e => setReason(e.target.value)} placeholder={words('amendEntry.reasonPlaceholder')} className="input-field px-3 py-2" />
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('amendEntry.correctedLines')}</h3>
                  <button type="button" className="btn-quiet text-xs" onClick={() => setLines(prev => [...prev, { accountId: accounts[0]?.id || entry.lines[0]?.accountId || '', amountCents: 0 }])}>
                    + {words('amendEntry.addLine')}
                  </button>
                </div>
                {lines.map((line, index) => (
                  <div key={index} className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--line)] p-2">
                    <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-[var(--muted)]">{words('amendEntry.accountLine', { line: index + 1 })}
                      <select aria-label={words('amendEntry.accountLine', { line: index + 1 })} value={line.accountId}
                        onChange={e => setLine(index, { accountId: e.target.value })} className="input-field px-2 py-1.5">
                        {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                        {!accounts.some(account => account.id === line.accountId) && <option value={line.accountId}>{entry.lines.find(l => l.accountId === line.accountId)?.accountName || line.accountId}</option>}
                      </select>
                    </label>
                    <label className="flex w-40 flex-col gap-1 text-xs text-[var(--muted)]">{words('amendEntry.amountLine', { line: index + 1 })}
                      <input aria-label={words('amendEntry.amountLine', { line: index + 1 })} type="number" step={amountStep(currency)}
                        value={line.amountCents === 0 ? '' : formatDecimal(line.amountCents, currency)}
                        onChange={e => setLine(index, { amountCents: parseAmountToCents(e.target.value, { currency }) })}
                        className="input-field px-2 py-1.5 text-end font-mono" />
                    </label>
                    {lines.length > 2 && <button type="button" className="btn-quiet text-xs text-[var(--neg)]" onClick={() => setLines(prev => prev.filter((_, i) => i !== index))}>{words('amendEntry.removeLine')}</button>}
                  </div>
                ))}
                {!balanced && <p className="text-xs font-semibold text-[var(--neg)]" role="alert">{words('amendEntry.unbalanced', { debits: formatMoney(debits, currency), credits: formatMoney(credits, currency) })}</p>}
              </div>

              {differencePanel}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={onClose} className="btn-quiet">{words('amendEntry.cancel')}</button>
                <button type="button" disabled={!canReview} onClick={() => { setError(null); setStep('review'); }} className="btn-primary">
                  {words('amendEntry.previewAmendment')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] p-3 text-xs text-[var(--brass-text)]">
                <p className="font-bold">{words('amendEntry.confirmReview')}</p>
                <p className="mt-1">{words('amendEntry.reasonLabel')}: <bdi>{reason.trim()}</bdi></p>
              </div>
              {differencePanel}
              <div className="flex justify-end gap-2">
                <button type="button" disabled={busy} onClick={() => setStep('edit')} className="btn-quiet">{words('amendEntry.back')}</button>
                <button type="button" disabled={!canReview} onClick={() => void confirm()} className="btn-primary">
                  {busy ? words('amendEntry.posting') : words('amendEntry.confirmPost')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
