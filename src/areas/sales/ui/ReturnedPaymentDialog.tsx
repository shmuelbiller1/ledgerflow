import React, { useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { toast } from 'sonner';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { parseAmountToCents } from '../../../lib/moneyFormat';
import { commandErrorMessage, runCommand, writeWasAccepted } from '../../../lib/runCommand';
import { amountStep, formatCurrency, formatDate, getLocalDateISO } from '../../../lib/utils';
import { financeWords } from '../../../locales/areas/finance';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { BankStatementLine, Payment } from '../../../types';

const CHARGES = /return(ed)? (check|cheque|item|payment)|bank (fee|charge|service)|service charge/i;

/** CE-06: the bank took a payment back. Asks for the day, and what the bank charged for it. */
export default function ReturnedPaymentDialog({ payment, line, onClose }: { payment: Payment; /** the bank line that shows it: matched when the return is saved */ line?: BankStatementLine; onClose: () => void }) {
  const t = useArea(financeWords);
  const home = useBookCurrency();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const accounts = useLedgerStore(s => s.accounts);
  const deposited = payment.depositedAt;
  const costs = (accounts || []).filter(a => resolveAccountRole(a) === 'expense' && !a.isArchived);
  const [usual] = useState(() => costs.find(a => CHARGES.test(a.name))?.id || '');
  const [first] = useState(() => line?.date.slice(0, 10) || getLocalDateISO());
  const [date, setDate] = useState(first);
  const [fee, setFee] = useState('');
  const [feeAccountId, setFeeAccountId] = useState(usual);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const feeCents = fee.trim() ? parseAmountToCents(fee, { currency: home }) : 0;
  const dirty = fee !== '' || date !== first || feeAccountId !== usual;
  const guardedClose = useGuardedClose(dirty, t('returnedPaymentDialog.return'), onClose);
  const close = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(close);
  const amount = formatCurrency(payment.amountCents || 0, payment.currency);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (feeCents > 0 && !feeAccountId) { toast.error(t('returnedPaymentDialog.chooseAccount')); return; }
    setError('');
    setBusy(true);
    try {
      await runCommand({
        path: `/api/v1/payments/${encodeURIComponent(payment.id)}/void`, method: 'POST',
        body: { workspaceId, date, returnedByBank: { ...(feeCents > 0 ? { feeCents, feeAccountId } : {}), ...(line ? { bankLineId: line.id } : {}) } },
      });
    } catch (err) {
      // a cut-off answer to a request the server took means the return is recorded
      if (!writeWasAccepted(err)) { setError(commandErrorMessage(err).replace(/^Period Locked:\s*/i, '')); setBusy(false); return; }
    }
    toast.success(t('returnedPaymentDialog.done', { amount }));
    onClose();
  };


  const label = 'block text-xs font-semibold text-[var(--text)] mb-1';
  return (
    <div {...dialogProps} className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} className="w-full max-w-md max-h-full rounded-xl bg-[var(--panel)] border border-[var(--line)] shadow-xl flex flex-col overflow-hidden">
        <div role="region" aria-labelledby={titleId} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-6 space-y-4">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
          <div>
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('returnedPaymentDialog.title')}</h2>
            <p className="text-sm text-[var(--muted)] mt-1">{payment.contactName || payment.contactId} · <bdi dir="ltr">{amount}</bdi> · {formatDate(deposited || payment.date)}</p>
          </div>
          <p className="text-sm text-[var(--muted)]">{t(payment.direction === 'made' ? 'returnedPaymentDialog.whatHappensPaid' : 'returnedPaymentDialog.whatHappens')}</p>
          <div>
            <label htmlFor="returned-date" className={label}>{t('returnedPaymentDialog.date')}</label>
            <input id="returned-date" type="date" required disabled={busy} min={(deposited || payment.date || '').slice(0, 10)} value={date} onChange={e => { setDate(e.target.value); setError(''); }} aria-invalid={error ? true : undefined} aria-describedby={error ? 'returned-date-error' : undefined} className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
            {error && <p id="returned-date-error" role="alert" className="mt-1 text-xs text-[var(--neg)]">{error}</p>}
          </div>
          <div>
            <label htmlFor="returned-fee" className={label}>{t('returnedPaymentDialog.fee', { currency: home })}</label>
            <input id="returned-fee" type="number" inputMode="decimal" disabled={busy} min="0" step={amountStep(home)} value={fee} onChange={e => setFee(e.target.value)} className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
          </div>
          {feeCents > 0 && (
            <div>
              <label htmlFor="returned-account" className={label}>{t('returnedPaymentDialog.account')}</label>
              <select id="returned-account" disabled={busy} value={feeAccountId} onChange={e => setFeeAccountId(e.target.value)} className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]">
                <option value="">{t('returnedPaymentDialog.chooseAccount')}</option>
                {costs.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} - ` : ''}{a.name}</option>)}
              </select>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-3 p-6 pt-4 border-t border-[var(--line)]">
          <button type="button" onClick={close} disabled={busy} aria-busy={busy} className="btn-quiet">{t('returnedPaymentDialog.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <button type="submit" disabled={busy} aria-busy={busy} className="btn-primary">{busy ? t('creditActionDialog.saving') : t('returnedPaymentDialog.save')}</button>
        </div>
      </form>
    </div>
  );
}
