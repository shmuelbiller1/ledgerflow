import { AccountChoice } from '../ui/AccountChoice';
import ExchangeRateInput from '../common/ExchangeRateInput';
import React, { useRef, useMemo, useState } from 'react';
import { operationIdFor } from '../../lib/serverAction';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useSuggestedRate } from '../../hooks/useSuggestedRate';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { resolveAccountRole } from '../../lib/accountUtils';
import { fitsPaymentAccount } from '../../lib/accountDefaults';
import { advanceAccount } from '../../lib/advancePayments';
import { formatCurrency, formatDecimal, getLocalDateISO, readAmountCents } from '../../lib/utils';
import type { Estimate } from '../../types';
import { runCommand } from '../../lib/runCommand';
import { estimatesWords } from '../../locales/areas/estimates';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';
const SHARES = [25, 50, 100];
/** `share` per cent of an amount in minor units, rounded to a whole minor unit. */
const percentOf = (minorUnits: number, share: number) => Math.round((minorUnits * share) / 100);

/**
 * Take a deposit for an estimate (BE-05): a payment from the estimate's customer, linked to it and
 * applied to nothing, so it waits in Customer Deposits (BE-12) until the estimate's invoice is issued
 * ("Apply deposit" on that invoice). The server checks the estimate, the customer and the month.
 */
export default function EstimateDepositDialog({ estimate, onClose }: { estimate: Estimate & { currency?: string }; onClose: () => void }) {
  const t = useArea(estimatesWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const currency = estimate.currency || workspace?.currency || openBooksCurrency();
  const accounts = useLedgerStore(s => s.accounts);
  const bankAccounts = useMemo(() => (accounts || []).filter(a => !a.isArchived && fitsPaymentAccount(a)), [accounts]);
  // a quote in another currency: the deposit is that money, at the rate of the day it came in
  const home = workspace?.currency || openBooksCurrency(), foreign = currency !== home;
  const [rate, setRate] = useState<number | undefined>();
  const [rateSource, setRateSource] = useState<'typed' | 'last-used' | 'live' | 'books-on-date'>('typed');
  const [rateTyped, setRateTyped] = useState(false);
  useLedgerCollections('invoices');
  const invoices = useLedgerStore(s => s.invoices);
  const depositsAccount = useMemo(() => advanceAccount(accounts || [], 'received', workspace?.defaultAccountMappings), [accounts, workspace]);
  // #114: the same payment retried after a lost reply is recorded once (server idempotency)
  const paymentOps = useRef(new Map<string, string>());
  const initialAmount = formatDecimal(Math.round(estimate.amountCents * 0.5), currency);
  const [initialDate] = useState(getLocalDateISO);
  const defaultCashAccountId = (bankAccounts.find(a => resolveAccountRole(a) === 'cash') || bankAccounts[0])?.id || '';
  const [amount, setAmount] = useState(initialAmount);
  const [date, setDate] = useState(initialDate);
  const [cashAccountId, setCashAccountId] = useState(defaultCashAccountId);
  const [method, setMethod] = useState('bank_transfer');
  const [saving, setSaving] = useState(false);
  const dirty = rateTyped || amount !== initialAmount || date !== initialDate || cashAccountId !== defaultCashAccountId || method !== 'bank_transfer';
  const guardedClose = useGuardedClose(dirty, t('estimateDepositDialog.deposit'), onClose, true);
  const requestClose = () => { if (saving) return; guardedClose(); };
  const rateNote = useSuggestedRate({ currency, homeCurrency: home, enabled: foreign && !rateTyped, docs: invoices || [], date, onRate: (found, from) => { setRate(found); setRateSource(from.source); } });
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const cents = readAmountCents(amount, { currency }) ?? 0; // MU-01: the estimate's minor units
  const problem = cents <= 0 ? t('estimateDepositDialog.enterDeposit') : cents > estimate.amountCents ? t('estimateDepositDialog.moreThanEstimate') : !cashAccountId ? t('estimateDepositDialog.chooseBankAccountCameInto') : foreign && !rate ? t('estimateDepositDialog.enterRate') : null;

  const save = async () => {
    if (problem || saving) return;
    setSaving(true);
    try {
      const paymentBody = JSON.stringify({
          workspaceId, amountCents: cents, paymentDate: date, cashAccountId, paymentMethod: method,
          customerId: estimate.customerId, entityName: estimate.customerName || '', estimateId: estimate.id,
          ...(foreign ? { paymentExchangeRate: rate, paymentRateSource: rateSource } : {}),
          // kept in the books, so the same words whatever language the screen is in
          memo: `Deposit for estimate ${estimate.number || estimate.id}`, allocations: [],
        });
      const operationId = operationIdFor(paymentOps.current, paymentBody);
      // the id is a hash of this exact text, so the text is what goes on the wire (see ReceivePaymentModal)
      await runCommand({
        path: '/api/v1/payments',
        method: 'POST',
        headers: { 'x-operation-id': operationId },
        rawBody: paymentBody,
      });
      toast.success(t('estimateDepositDialog.depositRecorded', { amount: formatCurrency(cents, currency) }));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('estimateDepositDialog.depositEstimate', { number: estimate.number || '' })}</h2>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} aria-label={t('estimateDepositDialog.closeDeposit')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          <p className="text-xs text-[var(--muted)]">
            {depositsAccount ? t('estimateDepositDialog.fromWaitsUntilInvoiceIssued', { customerName: estimate.customerName || t('estimateDepositDialog.customer'), amount: formatCurrency(estimate.amountCents, currency), name: depositsAccount.name }) : t('estimateDepositDialog.fromWithoutCustomerDepositsAccount', { customerName: estimate.customerName || t('estimateDepositDialog.customer'), amount: formatCurrency(estimate.amountCents, currency) })}
          </p>
          <div>
            <label htmlFor="deposit-amount" className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('estimateDepositDialog.deposit2', { currency })}</label>
            <input id="deposit-amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} className={`input-field ${field} font-mono text-right`} />
            <div className="mt-1 flex gap-2">
              {SHARES.map(share => (
                <button key={share} type="button" onClick={() => setAmount(formatDecimal(percentOf(estimate.amountCents, share), currency))}
                  className="px-2 py-0.5 text-xs rounded border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]">
                  {share === 100 ? t('estimateDepositDialog.all') : `${share}%`}
                </button>
              ))}
            </div>
          </div>
          {foreign && (
            <div>
              <label htmlFor="deposit-rate" className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('estimateDepositDialog.rate', { currency, home })}</label>
              <ExchangeRateInput id="deposit-rate" rate={rate} onRate={typed => { setRateTyped(true); setRateSource('typed'); setRate(typed); }} size={`${field} font-mono text-right`} />
              {rateNote && <p className="mt-1 text-xs text-[var(--muted)]">{rateNote}</p>}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('estimateDepositDialog.received')}</span>
              <input type="date" value={date} onChange={e => setDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('estimateDepositDialog.method')}</span>
              <select value={method} onChange={e => setMethod(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="bank_transfer">{t('estimateDepositDialog.bankTransfer')}</option>
                <option value="card">{t('estimateDepositDialog.card')}</option>
                <option value="check">{t('estimateDepositDialog.check')}</option>
                <option value="cash">{t('estimateDepositDialog.cash')}</option>
                <option value="other">{t('estimateDepositDialog.other')}</option>
              </select>
            </label>
          </div>
          <label htmlFor="estimate-deposit-account" className="block">
            <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('estimateDepositDialog.intoBankAccount')}</span>
            <AccountChoice id="estimate-deposit-account" accounts={bankAccounts} value={cashAccountId} onPick={setCashAccountId} none={t('estimateDepositDialog.noBankAccountChart')} className={field} />
          </label>
          {problem && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving || undefined} className="px-3 py-2 text-[var(--muted)] link-affordance disabled:opacity-50">{t('estimateDepositDialog.cancel')}</button>
            <button type="button" onClick={() => void save()} disabled={Boolean(problem) || saving} aria-busy={saving || undefined} aria-label={t('estimateDepositDialog.recordDeposit', { amount: formatCurrency(cents > 0 ? cents : 0, currency) })}
              className="px-4 py-2 rounded-lg bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] font-semibold disabled:opacity-50">
              {saving ? t('estimateDepositDialog.recording') : t('estimateDepositDialog.recordDeposit', { amount: formatCurrency(cents > 0 ? cents : 0, currency) })}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
