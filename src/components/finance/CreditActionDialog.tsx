import { runCommand } from '../../lib/runCommand';
import { commonWords } from '../../locales/areas/common';

import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import { calculateAmountDue } from '../../lib/documentMath';
import { resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency, formatDecimal, getLocalDateISO } from '../../lib/utils';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';

export interface CreditActionTarget {
  kind: 'customer' | 'vendor';
  mode: 'apply' | 'refund';
  id: string;
  number?: string;
  partyId: string;
  partyName?: string;
  remainingCents: number;
  currency?: string;
}

const CLOSED = new Set(['draft', 'void', 'cancelled', 'rejected', 'paid']);

/** Apply a credit to an open invoice/bill, or refund it; the server does both in one database transaction. */
export default function CreditActionDialog({ target, onClose }: { target: CreditActionTarget; onClose: () => void }) {
  const t = useArea(financeWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspaceCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const currency = target.currency || workspaceCurrency || undefined;
  const showMoney = (cents: number) => currency ? formatCurrency(cents, currency) : t('creditActionDialog.currencyUnavailable');
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const accounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('bills', 'invoices');
  const initialAmount = currency ? formatDecimal(target.remainingCents, currency) : '';
  const [initialDate] = useState(getLocalDateISO);
  const [documentId, setDocumentId] = useState('');
  const [cashAccountId, setCashAccountId] = useState('');
  const [amount, setAmount] = useState(initialAmount);
  const [date, setDate] = useState(initialDate);
  const [busy, setBusy] = useState(false);
  const dirty = Boolean(documentId || cashAccountId || amount !== initialAmount || date !== initialDate);
  const guardedClose = useGuardedClose(dirty, target.mode === 'apply' ? t('creditActionDialog.creditApplication') : t('creditActionDialog.creditRefund'), onClose);
  const requestClose = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(guardedClose);

  const openDocuments = useMemo(() => {
    const docs: { id: string; number?: string; status: string; currency?: string; amountCents: number; amountPaidCents?: number; party?: string }[] =
      target.kind === 'customer'
        ? (invoices || []).map(i => ({ ...i, party: i.customerId }))
        : (bills || []).map(b => ({ ...b, party: b.vendorId }));
    return docs
      .filter(d => d.party === target.partyId && !CLOSED.has(d.status) && (d.currency || workspaceCurrency) === currency && Boolean(currency))
      .map(d => ({ id: d.id, label: d.number || d.id, dueCents: calculateAmountDue(d) }))
      .filter(d => d.dueCents > 0);
  }, [invoices, bills, target, workspaceCurrency, currency]);
  const cashAccounts = useMemo(() => (accounts || []).filter(a => resolveAccountRole(a) === 'cash'), [accounts]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!currency) return toast.error(t('creditActionDialog.setWorkspaceCurrencyBeforeApplying'));
    const amountCents = TruthEngine.parseAmountToCents(amount || '0', currency); // the credit's own currency or the books' currency for a legacy credit
    if (!amountCents || amountCents <= 0) return toast.error(t('creditActionDialog.enterAmount'));
    if (amountCents > target.remainingCents) return toast.error(t('creditActionDialog.onlyLeftCredit', { showMoney: showMoney(target.remainingCents) }));
    if (target.mode === 'apply' && !documentId) return toast.error(target.kind === 'customer' ? t('creditActionDialog.chooseInvoice') : t('creditActionDialog.chooseBill'));
    if (target.mode === 'refund' && !cashAccountId) return toast.error(t('creditActionDialog.chooseBankCashAccount'));
    setBusy(true);
    try {
      const body = target.mode === 'apply'
        ? { workspaceId, kind: target.kind, creditId: target.id, documentId, amountCents }
        : { workspaceId, kind: target.kind, creditId: target.id, amountCents, cashAccountId, date };
      await runCommand({
        path: `/api/v1/payments/credits/${target.mode}`,
        method: 'POST',
        body,
      });
      toast.success(t(target.mode === 'apply' ? target.kind === 'customer' ? 'creditActionDialog.appliedInvoice' : 'creditActionDialog.appliedBill' : 'creditActionDialog.refundRecorded', { showMoney: showMoney(amountCents) }));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const title = target.number
    ? t(target.mode === 'apply' ? 'creditActionDialog.applyNamed' : 'creditActionDialog.refundNamed', { number: target.number })
    : t(target.mode === 'apply' ? 'creditActionDialog.applyCredit' : 'creditActionDialog.refundCredit');
  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-6 text-[var(--text)]">
        <div>
          <h2 id={titleId} className="text-lg font-bold">{title}</h2>
          <p className="text-xs text-[var(--muted)]">{t('creditActionDialog.left', { partyName: target.partyName ?? '', showMoney: showMoney(target.remainingCents) })}</p>
        </div>
        {target.mode === 'apply' ? (
          <div className="space-y-1">
            <label htmlFor="credit-document" className="text-xs font-bold">{target.kind === 'customer' ? t('creditActionDialog.openInvoice') : t('creditActionDialog.openBill')}</label>
            <select id="credit-document" value={documentId} onChange={e => setDocumentId(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm">
              <option value="">{t('creditActionDialog.choose')}</option>
              {openDocuments.map(d => <option key={d.id} value={d.id}>{t('creditActionDialog.due', { label: d.label, showMoney: showMoney(d.dueCents) })}</option>)}
            </select>
            {openDocuments.length === 0 && <p className="text-xs text-[var(--muted)]">{t(target.kind === 'customer' ? 'creditActionDialog.noOpenInvoicesCurrency' : 'creditActionDialog.noOpenBillsCurrency', { partyName: target.partyName || t('creditActionDialog.contact') })}</p>}
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <label htmlFor="credit-cash" className="text-xs font-bold">{target.kind === 'customer' ? t('creditActionDialog.paidFrom') : t('creditActionDialog.receivedInto')}</label>
              <select id="credit-cash" value={cashAccountId} onChange={e => setCashAccountId(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm">
                <option value="">{t('creditActionDialog.chooseBankCashAccount2')}</option>
                {cashAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="credit-date" className="text-xs font-bold">{t('creditActionDialog.date')}</label>
              <input id="credit-date" type="date" value={date} onChange={e => setDate(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm" />
            </div>
          </>
        )}
        {!currency && <p role="alert" className="text-sm text-[var(--neg)]">{t('creditActionDialog.setWorkspaceCurrencyBeforeApplying2')}</p>}
        <div className="space-y-1">
          <label htmlFor="credit-amount" className="text-xs font-bold">{t('creditActionDialog.amount')}</label>
          <input id="credit-amount" inputMode="decimal" disabled={!currency} value={amount} onChange={e => setAmount(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 font-mono text-sm" />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={requestClose} disabled={busy} aria-busy={busy} className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50">{t('accountRegisterView.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <button type="submit" disabled={busy || !currency} aria-busy={busy} className="rounded-lg bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--on-brass)] disabled:opacity-50">{busy ? t('creditActionDialog.saving') : title}</button>
        </div>
      </form>
    </div>
  );
}
