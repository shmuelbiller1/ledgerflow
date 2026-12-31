import React, { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import { calculateAmountDue } from '../../../lib/documentMath';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';
import { formatCurrency, formatDecimal, formatDate } from '../../../lib/utils';
import { convertMinorUnits, openBooksCurrency } from '../../../lib/currencyMinorUnits';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import ExchangeRateInput from '../../../components/common/ExchangeRateInput';
import { LineLabels } from '../../../components/common/LineLabels';
import { usePaymentsWaiting } from '../../../hooks/usePaymentsWaiting';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand, writeWasAccepted } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';

export interface BankLineActionTarget {
  mode: 'pay' | 'split' | 'categorize';
  line: { id: string; date: string; description: string; amountCents: number; accountId?: string; currency?: string; suggestion?: { accountId?: string; ruleIds?: string[] } | null };
}

const OPEN = (status: string) => !['draft', 'void', 'cancelled', 'rejected', 'paid'].includes(status);
const inputClass = 'w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm';

/**
 * Clear a pending bank line: pay one or more open invoices (deposit) or bills (withdrawal) of one
 * contact, or split it over several accounts. A deposit may also hold the money of several customers, less a fee or a refund
 * (a card company's payout): then each customer gets a payment and one entry takes them to the bank. The server records it and marks the line matched.
 */
export default function BankLineActionDialog({ target, onClose }: { target: BankLineActionTarget; onClose: () => void }) {
  const t = useArea(reconcileWords);
  const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const { line, mode } = target;
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const accounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('bills', 'invoices');
  const isDeposit = line.amountCents > 0;
  const lineCents = Math.abs(line.amountCents);
  const bankAccounts = useMemo(() => (accounts || []).filter(a => resolveAccountRole(a) === 'cash'), [accounts]);
  const initialBankAccountId = line.accountId || (bankAccounts.length === 1 ? bankAccounts[0].id : '');
  const [bankAccountId, setBankAccountId] = useState(initialBankAccountId);
  // the books' currency and the line's currency are needed before the first form state (to offer the whole amount)
  const bookCurrency = useLedgerStore(s => s.baseCurrency) || openBooksCurrency();
  const lineCurrency = line.currency || (accounts || []).find(a => a.id === bankAccountId)?.currency || bookCurrency;
  const categoryAccounts = useMemo(() => (accounts || []).filter(a => resolveAccountRole(a) !== 'cash'), [accounts]);
  const suggestedAccountId = line.suggestion?.accountId && categoryAccounts.some(a => a.id === line.suggestion?.accountId)
    ? line.suggestion.accountId
    : '';
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  /** what was offered for an invoice, to tell it from what the person typed */
  const [cut, setCut] = useState<Record<string, string>>({});
  const newSplit = () => ({ key: Math.random().toString(36).slice(2), accountId: '', amount: '', description: '', dimensions: {} as Record<string, string> });
  const [splits, setSplits] = useState(() => [mode === 'categorize'
    ? { ...newSplit(), accountId: suggestedAccountId, amount: formatDecimal(lineCents, lineCurrency) }
    : newSplit()]);
  /** what a deposit holds besides its invoices: a fee or refund taken off it, or other money in it */
  /** payments recorded before that wait in Undeposited Funds and are in this deposit */
  const [taken, setTaken] = useState<string[]>([]);
  const [others, setOthers] = useState<Array<ReturnType<typeof newSplit> & { added: boolean }>>([]);
  /** for a split in another currency: what one unit was worth; empty takes the rate of the line's day */
  const [rate, setRate] = useState<number>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const dirty = bankAccountId !== initialBankAccountId
    || Object.keys(amounts).length > 0
    || splits.length > 1
    || others.length > 0
    || taken.length > 0
    || rate !== undefined
    || splits.some(s => Boolean(s.accountId || s.amount.trim() || s.description.trim() || Object.keys(s.dimensions).length));
  const guardedClose = useGuardedClose(dirty && !busy, mode === 'pay' ? t('bankLineActionDialog.paymentMatch') : mode === 'categorize' ? t('bankLineActionDialog.bankCategory') : t('bankLineActionDialog.bankSplit'), onClose);
  const { dialogProps, titleId } = useDialog(guardedClose);

  const documents = useMemo(() => {
    const list = isDeposit
      ? (invoices || []).map(i => ({ id: i.id, number: i.number, party: i.customerId, partyName: i.customerName, status: i.status, due: calculateAmountDue(i), currency: i.currency }))
      : (bills || []).map(b => ({ id: b.id, number: b.number, party: b.vendorId, partyName: b.vendorName, status: b.status, due: calculateAmountDue(b), currency: b.currency }));
    return list.filter(d => OPEN(d.status) && d.due > 0);
  }, [invoices, bills, isDeposit]);
  // a bank line pays documents in its own currency; the server reads the day's rate when that is not the books'
  const payable = documents.filter(d => (d.currency || bookCurrency) === lineCurrency);
  const foreignCount = documents.length - payable.length;

  const cents = (text: string) => TruthEngine.parseAmountToCents(text || '0', lineCurrency) || 0;
  const chosen = Object.entries(amounts).map(([documentId, text]) => ({ documentId, amountCents: cents(text) })).filter(a => a.amountCents > 0);
  const chosenParties = new Set(chosen.map(a => documents.find(d => d.id === a.documentId)?.party));
  const otherLines = others.map(x => ({ accountId: x.accountId, amountCents: (x.added ? 1 : -1) * cents(x.amount), description: x.description || undefined, ...(Object.keys(x.dimensions).length ? { dimensions: x.dimensions } : {}) }));
  const waiting = usePaymentsWaiting(bookCurrency).filter(p => mode === 'pay' && isDeposit && lineCurrency === bookCurrency && (p.date || '').slice(0, 10) <= line.date.slice(0, 10));
  if (!canWrite) return null;
  const waitingCents = waiting.filter(p => taken.includes(p.id)).reduce((s, p) => s + p.inBooks, 0);
  const severalPayments = mode === 'pay' && isDeposit && (chosenParties.size > 1 || others.length > 0 || taken.length > 0);
  const total = mode === 'pay' ? chosen.reduce((s, a) => s + a.amountCents, 0) + otherLines.reduce((s, x) => s + x.amountCents, 0) + waitingCents : mode === 'categorize' ? lineCents : splits.reduce((s, x) => s + cents(x.amount), 0);

  /** The amount offered for an invoice: what the line still has, or all that is due when a fee or several customers make the invoices more than the line. */
  const partOf = (id: string) => documents.find(d => d.id === id);
  const offered = (id: string, left: number) => formatDecimal(Math.min(partOf(id)?.due ?? 0, Math.max(0, left)), lineCurrency);
  /** An amount cut to the line that nobody changed is offered in full once the deposit holds more than one payment. */
  const inFull = (kept: Record<string, string>) => Object.fromEntries(Object.entries(kept).map(([id, text]) => [id, text === cut[id] ? offered(id, Infinity) : text]));
  const toggle = (docId: string) => {
    const next = { ...amounts };
    if (next[docId] !== undefined) {
      delete next[docId];
      return setAmounts(next);
    }
    const several = isDeposit && (severalPayments || new Set([...Object.keys(next), docId].map(id => partOf(id)?.party)).size > 1);
    if (several) return setAmounts({ ...inFull(next), [docId]: offered(docId, Infinity) });
    const text = offered(docId, lineCents - total);
    setCut(kept => ({ ...kept, [docId]: text }));
    setAmounts({ ...next, [docId]: text });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    if (!bankAccountId) return toast.error(t('bankLineActionDialog.chooseBankAccount'));
    if (mode === 'pay' && chosen.length + taken.length === 0) return toast.error(isDeposit ? t('bankLineActionDialog.chooseInvoicesPays') : t('bankLineActionDialog.chooseBillsPays'));
    if (mode === 'pay' && !isDeposit && chosenParties.size > 1) return toast.error(t('bankLineActionDialog.chooseBillsOneVendor'));
    if (mode === 'categorize' && !splits[0]?.accountId) return toast.error(t('bankLineActionDialog.chooseCategoryAccount'));
    if (severalPayments && otherLines.some(x => !x.accountId || x.amountCents === 0)) return toast.error(t('bankLineActionDialog.otherLineNeedsAccountAmount'));
    if (severalPayments && total !== lineCents) return toast.error(t('bankLineActionDialog.depositMustAddUp', { amount: formatCurrency(lineCents, lineCurrency), amount2: formatCurrency(total, lineCurrency) }));
    if (mode === 'split' && total !== lineCents) return toast.error(t('bankLineActionDialog.linesMustAddUp', { amount: formatCurrency(lineCents, lineCurrency) }));
    submitting.current = true;
    setBusy(true);
    const doneText = mode === 'pay' ? t('bankLineActionDialog.paymentRecordedBankLineMatched') : mode === 'categorize' ? t('bankLineActionDialog.bankLineCategorizedMatched') : t('bankLineActionDialog.bankLineSplitMatched');
    try {
      if (severalPayments) {
        await runNamedCommand('reconciliations.banklinedeposit', { id: line.id, bankAccountId, ...(chosen.length ? { allocations: chosen } : {}), ...(taken.length ? { paymentIds: taken } : {}), ...(otherLines.length ? { otherLines } : {}) }, { workspaceId: workspaceId || undefined });
      } else {
        const body = mode === 'pay'
          ? { workspaceId, bankAccountId, allocations: chosen }
          : { workspaceId, bankAccountId, ...(rate === undefined || lineCurrency === bookCurrency ? {} : { exchangeRate: rate }), splits: splits.map(x => ({ accountId: x.accountId, amountCents: mode === 'categorize' ? lineCents : cents(x.amount), description: x.description || undefined, ...(Object.keys(x.dimensions).length ? { dimensions: x.dimensions } : {}) })) };
        await runCommand({
          path: `/api/v1/transactions/bank-lines/${encodeURIComponent(line.id)}/${mode === 'categorize' ? 'split' : mode}`,
          method: 'POST',
          body,
        });
      }
      toast.success(doneText);
      onClose();
    } catch (err) {
      // the server recorded the payment and only the answer was cut off — closing is correct here, and an
      // open dialog with an error would invite paying the same line twice
      if (writeWasAccepted(err)) {
        toast.success(doneText);
        onClose();
        return;
      }
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const title = mode === 'pay' ? (isDeposit ? t('bankLineActionDialog.payInvoicesDeposit') : t('bankLineActionDialog.payBillsPayment')) : mode === 'categorize' ? t('bankLineActionDialog.categorizeBankLine') : t('bankLineActionDialog.splitBankLine');
  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-lg rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] flex flex-col overflow-hidden">
        <div role="region" aria-labelledby={titleId} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-6 space-y-4">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
        <div>
          <h2 id={titleId} className="text-lg font-bold">{title}</h2>
          <p className="text-xs text-[var(--muted)]">{formatDate(line.date)} · {line.description} · {formatCurrency(line.amountCents, lineCurrency)}</p>
        </div>
        <div className="space-y-1">
          <label htmlFor="bank-line-account" className="text-xs font-bold">{t('bankFeedImport.bankAccount')}</label>
          <select id="bank-line-account" value={bankAccountId} onChange={e => setBankAccountId(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
            <option value="">{t('bankLineActionDialog.choose')}</option>
            {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>

        {mode === 'categorize' ? (
          <fieldset className="space-y-2">
            <legend className="text-xs font-bold">{t('bankLineActionDialog.categoryAccount')}</legend>
            {suggestedAccountId && <p className="text-xs text-[var(--pos)]">{t('bankLineActionDialog.suggestedByRulesCheck')}</p>}
            <select aria-label={t('bankLineActionDialog.categoryAccount')} value={splits[0]?.accountId || ''} onChange={e => setSplits(s => s.map((y, j) => (j === 0 ? { ...y, accountId: e.target.value } : y)))} className={['input-field', inputClass].filter(Boolean).join(' ')}>
              <option value="">{t('bankLineActionDialog.account')}</option>
              {categoryAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
            </select>
            <p className="text-xs text-[var(--muted)]">{t('bankLineActionDialog.lineAmount', { amount: formatCurrency(lineCents, lineCurrency) })}</p>
            <input aria-label={t('bankLineActionDialog.memo')} placeholder={t('bankLineActionDialog.memoOptional')} value={splits[0]?.description || ''} onChange={e => setSplits(s => s.map((y, j) => (j === 0 ? { ...y, description: e.target.value } : y)))} className={['input-field', inputClass].filter(Boolean).join(' ')} />
            <LineLabels value={splits[0]?.dimensions || {}} accountId={splits[0]?.accountId || ''} date={line.date} lineNumber={1}
              onChange={dimensions => setSplits(s => s.map((y, j) => (j === 0 ? { ...y, dimensions } : y)))} />
            {lineCurrency !== bookCurrency && <div className="space-y-1">
              <label htmlFor="bank-line-rate" className="text-xs font-bold">{t('bankLineActionDialog.rateOf', { currency: lineCurrency, home: bookCurrency })}</label>
              <ExchangeRateInput id="bank-line-rate" rate={rate} onRate={setRate} size="px-3 py-2 text-sm font-mono" />
              <p className="text-xs text-[var(--muted)]">{rate === undefined ? t('bankLineActionDialog.rateOfDay', { date: formatDate(line.date) }) : `${formatCurrency(lineCents, lineCurrency)} = ${formatCurrency(convertMinorUnits(lineCents, rate, lineCurrency, bookCurrency), bookCurrency)}`}</p>
            </div>}
          </fieldset>
        ) : mode === 'pay' ? (
          <fieldset className="space-y-2">
            <legend className="text-xs font-bold">{isDeposit ? t('bankLineActionDialog.openInvoices') : t('bankLineActionDialog.openBills')}</legend>
            {payable.length === 0 && <p className="text-xs text-[var(--muted)]">{t('bankLineActionDialog.nothingOpen')}</p>}
            {foreignCount > 0 && <p className="text-xs text-[var(--muted)]">{foreignCount === 1 ? isDeposit ? t('bankLineActionDialog.1AnotherCurrencyNotListed') : t('bankLineActionDialog.1AnotherCurrencyNotListed2') : isDeposit ? t('bankLineActionDialog.anotherCurrencyNotListedRecord', { foreignCount }) : t('bankLineActionDialog.anotherCurrencyNotListedRecord2', { foreignCount })}</p>}
            {payable.map(d => (
              <div key={d.id} className="flex items-center gap-2 text-sm">
                <input id={`bl-doc-${d.id}`} type="checkbox" checked={amounts[d.id] !== undefined} onChange={() => toggle(d.id)} />
                <label htmlFor={`bl-doc-${d.id}`} className="flex-1 truncate">{t('bankLineActionDialog.due', { number: d.number || d.id, partyName: d.partyName || d.party, amount: formatCurrency(d.due, lineCurrency) })}</label>
                {amounts[d.id] !== undefined && (
                  <input aria-label={t('bankLineActionDialog.amount', { number: d.number || d.id })} inputMode="decimal" value={amounts[d.id]} onChange={e => setAmounts(p => ({ ...p, [d.id]: e.target.value }))} className="input-field w-28 rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-right font-mono" />
                )}
              </div>
            ))}
            {waiting.length > 0 && <p className="pt-2 text-xs font-bold">{t('bankLineActionDialog.waitingPayments')}</p>}
            {waiting.map(p => (
              <div key={p.id} className="flex items-center gap-2 text-sm">
                <input id={`bl-wait-${p.id}`} type="checkbox" checked={taken.includes(p.id)} onChange={() => setTaken(ids => (ids.includes(p.id) ? ids.filter(id => id !== p.id) : [...ids, p.id]))} />
                <label htmlFor={`bl-wait-${p.id}`} className="flex-1 truncate">{[p.number, p.contactName, formatCurrency(p.inBooks, bookCurrency)].filter(Boolean).join(' · ')}</label>
              </div>
            ))}
            {isDeposit && others.map((x, i) => {
              const change = (part: Partial<typeof x>) => setOthers(rows => rows.map(y => (y.key === x.key ? { ...y, ...part } : y)));
              return (
                <div key={x.key} className="grid grid-cols-[1fr_7rem] gap-2 border-t border-[var(--line)] pt-2">
                  <select aria-label={t('bankLineActionDialog.kindLine', { i: i + 1 })} value={x.added ? 'added' : 'off'} onChange={e => change({ added: e.target.value === 'added' })} className={`input-field ${inputClass}`}>
                    <option value="off">{t('bankLineActionDialog.takenOff')}</option>
                    <option value="added">{t('bankLineActionDialog.otherMoneyIn')}</option>
                  </select>
                  <input aria-label={t('bankLineActionDialog.amountLine', { i: i + 1 })} inputMode="decimal" value={x.amount} onChange={e => change({ amount: e.target.value })} className={`input-field ${inputClass} text-right font-mono`} />
                  <select aria-label={t('bankLineActionDialog.accountLine', { i: i + 1 })} value={x.accountId} onChange={e => change({ accountId: e.target.value })} className={`input-field ${inputClass} col-span-2`}>
                    <option value="">{t('bankLineActionDialog.account')}</option>
                    {categoryAccounts.filter(a => !isUndepositedFundsAccount(a)).map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
                  </select>
                  <input aria-label={t('bankLineActionDialog.memoLine', { i: i + 1 })} placeholder={t('bankLineActionDialog.memoOptional')} value={x.description} onChange={e => change({ description: e.target.value })} className={`input-field ${inputClass} col-span-2`} />
                  <div className="col-span-2">
                    <LineLabels value={x.dimensions} accountId={x.accountId} date={line.date} lineNumber={i + 1} onChange={dimensions => change({ dimensions })} />
                  </div>
                  <button type="button" onClick={() => setOthers(rows => rows.filter(y => y.key !== x.key))} className="btn-quiet col-span-2 justify-self-start">{t('bankLineActionDialog.removeLine')}</button>
                </div>
              );
            })}
            {isDeposit && lineCurrency === bookCurrency && <button type="button" onClick={() => { setOthers(rows => [...rows, { ...newSplit(), added: false }]); setAmounts(inFull); }} className="btn-quiet">{t('bankLineActionDialog.addFeeOrOther')}</button>}
            {severalPayments && <p className="text-xs text-[var(--muted)]">{t('bankLineActionDialog.severalPaymentsNote')}</p>}
          </fieldset>
        ) : (
          <fieldset className="space-y-2">
            <legend className="text-xs font-bold">{t('bankLineActionDialog.lines')}</legend>
            {splits.map((x, i) => (
              <div key={x.key} className="grid grid-cols-[1fr_7rem] gap-2">
                <select aria-label={t('bankLineActionDialog.accountLine', { i: i + 1 })} value={x.accountId} onChange={e => setSplits(s => s.map((y, j) => (j === i ? { ...y, accountId: e.target.value } : y)))} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="">{t('bankLineActionDialog.account')}</option>
                  {categoryAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
                </select>
                <input aria-label={t('bankLineActionDialog.amountLine', { i: i + 1 })} inputMode="decimal" value={x.amount} onChange={e => setSplits(s => s.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} className={`input-field ${inputClass} text-right font-mono`} />
                <input aria-label={t('bankLineActionDialog.memoLine', { i: i + 1 })} placeholder={t('bankLineActionDialog.memoOptional')} value={x.description} onChange={e => setSplits(s => s.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))} className={`input-field ${inputClass} col-span-2`} />
                <div className="col-span-2">
                  <LineLabels value={x.dimensions} accountId={x.accountId} date={line.date} lineNumber={i + 1}
                    onChange={dimensions => setSplits(s => s.map((y, j) => (j === i ? { ...y, dimensions } : y)))} />
                </div>
              </div>
            ))}
            {lineCurrency !== bookCurrency && <div className="space-y-1">
              <label htmlFor="bank-line-rate" className="text-xs font-bold">{t('bankLineActionDialog.rateOf', { currency: lineCurrency, home: bookCurrency })}</label>
              <ExchangeRateInput id="bank-line-rate" rate={rate} onRate={setRate} size="px-3 py-2 text-sm font-mono" />
              <p className="text-xs text-[var(--muted)]">{rate === undefined ? t('bankLineActionDialog.rateOfDay', { date: formatDate(line.date) }) : `${formatCurrency(lineCents, lineCurrency)} = ${formatCurrency(convertMinorUnits(lineCents, rate, lineCurrency, bookCurrency), bookCurrency)}`}</p>
            </div>}
            <button type="button" onClick={() => setSplits(s => [...s, newSplit()])} className="btn-quiet">{t('bankLineActionDialog.addLine')}</button>
          </fieldset>
        )}

        <p className={total === lineCents ? 'text-xs text-[var(--pos)]' : 'text-xs text-[var(--muted)]'}>
          {t(mode === 'pay' && !severalPayments && total < lineCents && total > 0 ? 'bankLineActionDialog.restStaysAsUnappliedPayment' : 'bankLineActionDialog.of', { amount: formatCurrency(total, lineCurrency), amount2: formatCurrency(lineCents, lineCurrency) })}
        </p>
        </div>
        <div className="flex justify-end gap-2 p-6 pt-4 border-t border-[var(--line)]">
          <button type="button" onClick={guardedClose} className="btn-tonal">{t('bankFeedImport.cancel')}</button>
          <button type="submit" disabled={busy} aria-busy={busy} className="btn-primary">{busy ? t('bankLineActionDialog.saving') : mode === 'pay' ? t('bankLineActionDialog.recordPayment') : mode === 'categorize' ? t('bankLineActionDialog.categorize') : t('bankLineActionDialog.split')}</button>
        </div>
      </form>
    </div>
  );
}
