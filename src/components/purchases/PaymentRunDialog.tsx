import { AccountChoice } from '../ui/AccountChoice';
import React, { useMemo, useRef, useState } from 'react';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { resolveAccountRole } from '../../lib/accountUtils';
import { calculateAmountDue } from '../../lib/documentMath';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { downloadCsv } from '../../lib/csvExport';
import { paymentPlan, type BulkDocument } from '../../lib/bulkDocuments';
import { bankFileRows, billsDueBy, missingBankDetails } from '../../lib/paymentRun';
import { operationIdFor, workspaceScope } from '../../lib/serverAction';
import { recordPayments } from '../../services/bulkDocumentActions';
import type { Bill, Vendor } from '../../types';
import { commandErrorMessage, runCommand, ServerCommandError } from '../../lib/runCommand';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { useBookCurrency } from '../../hooks/useBookCurrency';

const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(y, m - 1, d + days);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

interface PayoutRun {
  cashAccountId: string;
  paymentDate: string;
  payouts: Array<{ vendorId: string; vendorName: string; amountCents: number; operationId: string; allocations: Array<{ documentId: string; documentType: 'bill'; amountCents: number }> }>;
}
interface PayoutRunAnswer {
  completed?: Array<{ vendorId: string }>;
  failed?: Array<{ vendorId: string; vendorName: string; message: string; code?: string }>;
  totalDisbursedCents?: number;
}

/** Only a shaped payout outcome may drive recovery; a proxy/transport error must not look like one. */
function payoutOutcomeFromError(error: unknown): PayoutRunAnswer | undefined {
  if (!(error instanceof ServerCommandError) || !error.body || typeof error.body !== 'object') return undefined;
  const body = error.body as Record<string, unknown>;
  if (!Array.isArray(body.completed) || !Array.isArray(body.failed)) return undefined;
  const completed = body.completed.every(item => item && typeof item === 'object'
    && typeof (item as { vendorId?: unknown }).vendorId === 'string' && Boolean((item as { vendorId: string }).vendorId));
  const failed = body.failed.every(item => item && typeof item === 'object'
    && typeof (item as { vendorId?: unknown }).vendorId === 'string' && Boolean((item as { vendorId: string }).vendorId)
    && typeof (item as { vendorName?: unknown }).vendorName === 'string'
    && typeof (item as { message?: unknown }).message === 'string'
    && ((item as { code?: unknown }).code === undefined || typeof (item as { code?: unknown }).code === 'string'));
  if (!completed || !failed) return undefined;
  return {
    completed: body.completed as PayoutRunAnswer['completed'],
    failed: body.failed as PayoutRunAnswer['failed'],
    ...(typeof body.totalDisbursedCents === 'number' && Number.isFinite(body.totalDisbursedCents)
      ? { totalDisbursedCents: body.totalDisbursedCents } : {}),
  };
}

/**
 * Payment run (K-24): every open bill due by a date, ticked; one payment per vendor out of the chosen
 * bank account (the same server payments as "Pay bills", K-06) and a bank file to upload to online
 * banking: one line per vendor with their bank details (from the vendor's page), amount and the bills
 * it pays. Bills in another currency are left out with the reason.
 */
export default function PaymentRunDialog({ bills, vendors, onClose }: { bills: Bill[]; vendors: Vendor[]; onClose: () => void }) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const currency = useBookCurrency();
  const accounts = useLedgerStore(s => s.accounts);
  const bankAccounts = useMemo(() => (accounts || []).filter(a => !a.isArchived && resolveAccountRole(a) === 'cash'), [accounts]);
  const [today] = useState(getLocalDateISO);
  const initialDueBy = addDays(today, 7);
  const defaultCashAccountId = bankAccounts[0]?.id || '';
  const [dueBy, setDueBy] = useState(initialDueBy);
  const [payDate, setPayDate] = useState(today);
  const [cashAccountId, setCashAccountId] = useState(defaultCashAccountId);
  const [left, setLeft] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const operationIds = useRef(new Map<string, string>());
  // payouts the bank has not answered for: their bills already left the list above, so they are kept here
  const [unconfirmed, setUnconfirmed] = useState<PayoutRun[]>([]);
  // A refused transfer whose payment could not be undone still has an active payment. Its bills
  // must wait for that payment to be voided; neither retry nor a fresh operation is safe here.
  const [needsVoid, setNeedsVoid] = useState<Set<string>>(new Set());
  const [voidMessages, setVoidMessages] = useState<Set<string>>(new Set());
  const t = useArea(purchases);
  const dirty = dueBy !== initialDueBy || payDate !== today || cashAccountId !== defaultCashAccountId || left.size > 0 || needsVoid.size > 0;
  const guardedClose = useGuardedClose(dirty, t('paymentRunDialog.paymentRun'), onClose, true);
  const requestClose = () => { if (!saving) guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);

  const due = useMemo(() => billsDueBy(bills, dueBy), [bills, dueBy]);
  const chosen = due.filter(b => !left.has(b.id) && !needsVoid.has(b.id));
  const { payments, skipped } = useMemo(() => paymentPlan(chosen as unknown as BulkDocument[], 'bill', currency), [chosen, currency]);
  const total = payments.reduce((sum, p) => sum + p.amountCents, 0);
  const vendorById = useMemo(() => new Map(vendors.map(v => [v.id, v])), [vendors]);
  const bank = (vendorId: string) => vendorById.get(vendorId)?.bankDetails;
  const missing = missingBankDetails(payments, bank);
  const missingConnect = payments.filter(
    p => !((vendorById.get(p.partyId) as { stripeConnectAccountId?: string } | undefined)?.stripeConnectAccountId?.trim()),
  );
  const paidCount = payments.reduce((n, p) => n + p.allocations.length, 0);

  const toggle = (id: string) => setLeft(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const downloadBankFile = (only: typeof payments = payments) => {
    const { headers, rows } = bankFileRows(only, bank, { date: payDate, currency });
    downloadCsv(`payment-run-${payDate}.csv`, headers, rows);
  };

  const pay = async (withFile: boolean) => {
    if (!cashAccountId || payments.length === 0 || saving) return;
    setSaving(true);
    try {
      // #109: the server records first; the bank file then holds only the payments it accepted, and
      // those bills leave the run, so pressing Pay again after a partial failure cannot pay twice
      const { done, failed } = await recordPayments(payments, { workspaceId, side: 'bill', cashAccountId, date: payDate, method: 'bank_transfer', operationIds: operationIds.current });
      if (withFile && done.length) downloadBankFile(done);
      if (done.length) setLeft(prev => new Set([...prev, ...done.flatMap(p => p.allocations.map(a => a.documentId))]));
      if (done.length) toast.success(t(done.length === 1 ? 'paymentRunDialog.1PaymentRecorded' : 'paymentRunDialog.paymentsRecorded', { count: done.length, amount: formatCurrency(done.reduce((s, p) => s + p.amountCents, 0), currency) }));
      for (const f of failed) toast.error(`${f.payment.partyName}: ${f.message}`);
      if (!failed.length) onClose();
    } finally {
      setSaving(false);
    }
  };

  /** Send a payout run, or ask again about one the bank never answered: the same operation ids cannot pay twice. */
  const sendPayoutRun = async (run: PayoutRun) => {
    if (saving) return;
    const scope = workspaceScope(() => useAuthStore.getState().currentWorkspaceId);
    setSaving(true);
    try {
      // the answer names the payouts it sent, which the screen ticks off and counts
      let body: PayoutRunAnswer;
      try {
        body = await runCommand<PayoutRunAnswer>({ path: '/api/v1/payments/payout-run', method: 'POST', body: { workspaceId, ...run } }) ?? {};
      } catch (error) {
        if (!scope.isCurrent()) return;
        // Payout outcomes deliberately use 409/422/502 for a refused, voided or uncertain
        // batch. runCommand exposes that JSON body on ServerCommandError; it is still the
        // outcome of a payout that was attempted, not a generic transport failure.
        const refusal = payoutOutcomeFromError(error);
        if (!refusal) {
          toast.error(commandErrorMessage(error, uiLanguageNow()) || t('paymentRunDialog.vendorPayoutsFailed'));
          return;
        }
        body = refusal;
      }
      if (!scope.isCurrent()) return;
      const completed = body.completed || [];
      const failed = body.failed || [];
      const completedIds = new Set(completed.map(c => c.vendorId));
      const paidDocIds = run.payouts.filter(p => completedIds.has(p.vendorId)).flatMap(p => p.allocations.map(a => a.documentId));
      if (paidDocIds.length > 0) {
        setLeft(prev => new Set([...prev, ...paidDocIds]));
        toast.success(
          t(completed.length === 1 ? 'paymentRunDialog.1VendorAchPayoutSent' : 'paymentRunDialog.vendorAchPayoutsSent', { count: completed.length, amount: formatCurrency(body.totalDisbursedCents || 0, currency) }),
        );
      }
      for (const f of failed) toast.error(`${f.vendorName}: ${f.message}`);
      const withCode = (...codes: string[]) => run.payouts.filter(p => failed.some(f => f.vendorId === p.vendorId && codes.includes(f.code || '')));
      // nothing was sent and the payment is void: paying the bill again is a new payout, with a new id
      const over = new Set(withCode('PAYOUT_REFUSED', 'PAYOUT_VOIDED').map(p => p.operationId));
      for (const [key, id] of operationIds.current) if (over.has(id)) operationIds.current.delete(key);
      const needsPaymentVoid = withCode('PAYOUT_NOT_UNDONE');
      if (needsPaymentVoid.length > 0) {
        const documentIds = needsPaymentVoid.flatMap(p => p.allocations.map(a => a.documentId));
        setNeedsVoid(prev => new Set([...prev, ...documentIds]));
        setVoidMessages(prev => new Set([...prev, ...needsPaymentVoid.map(p => {
          const failure = failed.find(f => f.vendorId === p.vendorId && f.code === 'PAYOUT_NOT_UNDONE');
          return failure?.message || t('paymentRunDialog.paymentVoidRequired');
        })]));
      }
      const unanswered = withCode('PAYOUT_UNCONFIRMED', 'PAYOUT_VOIDED_UNKNOWN');
      const asked = new Set(run.payouts.map(p => p.operationId));
      setUnconfirmed(prev => [
        ...prev.map(r => ({ ...r, payouts: r.payouts.filter(p => !asked.has(p.operationId)) })).filter(r => r.payouts.length > 0),
        ...(unanswered.length > 0 ? [{ ...run, payouts: unanswered }] : []),
      ]);
      if (!failed.length && !unconfirmed.some(r => r.payouts.some(p => !asked.has(p.operationId)))) onClose();
    } finally {
      if (scope.isCurrent()) setSaving(false);
    }
  };

  const sendProcessorPayouts = async () => {
    if (!cashAccountId || payments.length === 0 || saving || missing.length > 0 || missingConnect.length > 0) return;
    await sendPayoutRun({
      cashAccountId,
      paymentDate: payDate,
      payouts: payments.map(p => ({
        vendorId: p.partyId,
        vendorName: p.partyName,
        amountCents: p.amountCents,
        operationId: operationIdFor(operationIds.current, JSON.stringify([workspaceId, cashAccountId, payDate, p.partyId, p.amountCents, p.allocations])),
        allocations: p.allocations.map(a => ({ documentId: a.documentId, documentType: 'bill' as const, amountCents: a.amountCents })),
      })),
    });
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="region" aria-label={t('paymentRunDialog.paymentRun2')} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('paymentRunDialog.paymentRun2')}</h2>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} aria-label={t('paymentRunDialog.closePaymentRun')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('paymentRunDialog.billsDue')}</span>
              <input type="date" value={dueBy} onChange={e => { setDueBy(e.target.value); setLeft(new Set()); }} className={['input-field', field].filter(Boolean).join(' ')} />
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('paymentRunDialog.pay')}</span>
              <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </label>
            <label htmlFor="payment-run-account" className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('paymentRunDialog.fromBankAccount')}</span>
              <AccountChoice id="payment-run-account" accounts={bankAccounts} value={cashAccountId} onPick={setCashAccountId} none={t('paymentRunDialog.noBankAccountChart')} className={field} />
            </label>
          </div>

          {due.length === 0 ? (
            <p className="text-[var(--muted)]">{t('paymentRunDialog.noOpenBillsDue', { dueBy })}</p>
          ) : (
            <fieldset className="space-y-1">
              <legend className="text-xs font-semibold text-[var(--muted)] mb-1">{due.length === 1 ? t('paymentRunDialog.1BillDue', { dueBy }) : t('paymentRunDialog.billsDue2', { count: due.length, dueBy })}</legend>
              {due.map(b => (
                <label key={b.id} className="flex items-center gap-2 py-1 border-t border-[var(--line)] first:border-t-0">
                    <input type="checkbox" checked={!left.has(b.id) && !needsVoid.has(b.id)} disabled={needsVoid.has(b.id)} onChange={() => toggle(b.id)} aria-label={t('paymentRunDialog.payBillFrom', { number: b.number || b.id, vendorName: b.vendorName || 'vendor' })} />
                  <span className="flex-1 truncate">{b.vendorName || t('billModal.vendor')} · {b.number || b.id} {t('paymentRunDialog.due', { dueDate: formatDate(String(b.dueDate || b.date || '').slice(0, 10)) })}</span>
                  <span className="font-mono">{formatCurrency(calculateAmountDue(b), b.currency || currency)}</span>
                </label>
              ))}
            </fieldset>
          )}

          {skipped.length > 0 && (
            <ul className="text-xs text-[var(--warn)] dark:text-[var(--warn)] space-y-0.5">
              {skipped.map(s => <li key={s.id}>{s.label}: {s.reason}</li>)}
            </ul>
          )}
          {missing.length > 0 && (
            <p role="alert" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">
              {t('paymentRunDialog.noBankDetailsAddThem', { missing: missing.map(p => p.partyName).join(', ') })}
            </p>
          )}

          {missingConnect.length > 0 && payments.length > 0 && (
            <p className="text-xs text-[var(--muted)]">
              {missingConnect.length === 1 ? fillNodes(t('paymentRunDialog.liveProcessorPayoutsDisabledUntil'), { missingConnect: missingConnect.map(p => p.partyName).join(', '), payDownloadBankFile: <strong>{t('paymentRunDialog.payDownloadBankFile')}</strong> }) : fillNodes(t('paymentRunDialog.liveProcessorPayoutsDisabledUntil2'), { missingConnect: missingConnect.map(p => p.partyName).join(', '), payDownloadBankFile: <strong>{t('paymentRunDialog.payDownloadBankFile')}</strong> })}
            </p>
          )}

          {needsVoid.size > 0 && (
            <div role="alert" className="rounded-lg border border-[var(--warn)]/40 p-3 text-[var(--warn)]">
              {[...voidMessages].join(' ')}
            </div>
          )}

          {unconfirmed.length > 0 && (
            <div role="alert" className="rounded-lg border border-[var(--warn)]/40 p-3 space-y-2">
              <p className="text-[var(--text)]">{t('paymentRun.unconfirmed', { vendors: unconfirmed.flatMap(r => r.payouts.map(p => p.vendorName)).join(', ') })}</p>
              {unconfirmed.map(run => (
                <button key={run.payouts[0].operationId} type="button" disabled={saving} aria-busy={saving} onClick={() => void sendPayoutRun(run)}
                  className="btn-tonal text-[var(--text)] font-semibold disabled:opacity-50">
                  {saving ? t('paymentRunDialog.sending') : t('paymentRun.checkAgain', { vendors: run.payouts.map(p => p.vendorName).join(', ') })}
                </button>
              ))}
            </div>
          )}

          <p className="font-semibold text-[var(--text)]">
            {t(payments.length === 1 ? paidCount === 1 ? 'paymentRunDialog.1Payment1Vendor1' : 'paymentRunDialog.1Payment1VendorBills' : paidCount === 1 ? 'paymentRunDialog.paymentsVendors1Bill' : 'paymentRunDialog.paymentsVendorsBills', { count: payments.length, paidCount, amount: formatCurrency(total, currency) })}
          </p>
          <p className="text-xs text-[var(--muted)]">{t('paymentRunDialog.bankPayoutsOwnerOrAccountant')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => downloadBankFile()} disabled={payments.length === 0}
              className="px-3 py-2 rounded-lg border border-[var(--line)] text-[var(--text)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
              {t('paymentRunDialog.bankFileOnly')}
            </button>
            <button type="button" onClick={() => void sendProcessorPayouts()}
              aria-busy={saving} disabled={payments.length === 0 || !cashAccountId || saving || missing.length > 0 || missingConnect.length > 0}
              className="px-3 py-2 rounded-lg border border-[var(--pos)]/30 text-[var(--pos)] dark:text-[var(--pos)] font-semibold disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
              {saving ? t('paymentRunDialog.sending') : t('paymentRunDialog.sendBankPayouts')}
            </button>
            <button type="button" onClick={() => void pay(true)} disabled={payments.length === 0 || !cashAccountId || saving} aria-busy={saving}
              className="px-4 py-2 rounded-lg bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] font-semibold disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
              {saving ? t('paymentRunDialog.recording') : t('paymentRunDialog.payDownloadBankFile')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
