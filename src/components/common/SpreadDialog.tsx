import { getIdToken } from '../../firebase';
import { runCommand } from '../../lib/runCommand';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency, minorToMajor, readAmountCents, formatDate } from '../../lib/utils';
import { convertMinorUnits, currencyDigits, openBooksCurrency } from '../../lib/currencyMinorUnits';
import { DEFAULT_ACCOUNT_SLOTS, accountInUse } from '../../lib/accountDefaults';
import { deferredRevenueAccount, documentLine, prepaidAccount, spreadPlan, spreadProblem } from '../../lib/prepaidSchedule';
import type { ChartAccount } from '../../types';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

const inputClass = 'w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)]';

/** Parse user-typed spread amount into integer minor units of `currency` without `* 100` scaling bugs on JPY/KWD. */
function readSpreadMinorUnits(text: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  if (digits === 2) return readAmountCents(text, { currency });
  const cleaned = text.trim().replace(/[\s,](?=\d{3}(\D|$))/g, '');
  if (!cleaned) return null;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;
  const frac = m[2] || '';
  if (frac.length > digits) return null;
  const minor = Number(m[1]) * 10 ** digits + Number((frac.padEnd(digits, '0')) || 0);
  return Number.isSafeInteger(minor) ? minor : null;
}

export interface SpreadableDocument {
  id: string;
  number?: string;
  date?: string;
  issueDate?: string;
  amountCents?: number;
  currency?: string;
  exchangeRate?: number;
  vendorName?: string;
  customerName?: string;
  items?: Array<{ accountId?: string; amountCents?: number }>;
  splits?: Array<{ accountId?: string; amountCents?: number }>;
}

const SIDE = {
  bill: {
    role: 'expense' as const, get accountLabel() { return contactsWords.t('spreadDialog.expenseAccount'); }, get holdLabel() { return contactsWords.t('spreadDialog.prepaidAccount'); }, holdName: 'Prepaid Expenses',
    accountField: 'expenseAccountId', holdField: 'prepaidAccountId', path: 'bills',
    holdFits: (a: ChartAccount) => resolveAccountRole(a) === 'asset',
    findHold: prepaidAccount,
    intro: (date: string) => contactsWords.t('spreadDialog.costGoesPrepaidBackExpense', { date: formatDate(date) }),
    get missing() { return contactsWords.t('spreadDialog.noPrepaidExpensesAccountYet'); },
  },
  invoice: {
    role: 'revenue' as const, get accountLabel() { return contactsWords.t('spreadDialog.incomeAccount'); }, get holdLabel() { return contactsWords.t('spreadDialog.deferredRevenueAccount'); }, holdName: 'Deferred Revenue',
    accountField: 'revenueAccountId', holdField: 'deferredAccountId', path: 'invoices',
    holdFits: (a: ChartAccount) => resolveAccountRole(a) === 'liability',
    findHold: deferredRevenueAccount,
    intro: (date: string) => contactsWords.t('spreadDialog.incomeGoesDeferredRevenueEarned', { date: formatDate(date) }),
    get missing() { return contactsWords.t('spreadDialog.noDeferredRevenueAccountYet'); },
  },
};

/**
 * Spread a bill's cost (K-17, prepaid expense) or an invoice's income (K-16, deferred revenue) over
 * months: amount, account, number of months and first month, with the monthly share shown before
 * anything is posted. The server posts all entries at once (src/server/services/prepaidService.ts).
 */
export default function SpreadDialog({ kind, document: doc, onClose }: { kind: 'bill' | 'invoice'; document: SpreadableDocument; onClose: () => void }) {
  const t = useArea(contactsWords);
  const side = SIDE[kind];
  const storedAccounts = useLedgerStore(s => s.accounts);
  const accounts = useMemo(() => (storedAccounts || []).filter(a => !a.isArchived), [storedAccounts]);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const currency = workspace?.currency || openBooksCurrency();
  const mappings = workspace?.defaultAccountMappings;
  const choices = useMemo(() => accounts.filter(a => resolveAccountRole(a) === side.role), [accounts, side]);
  const holdChoices = useMemo(() => accounts.filter(side.holdFits), [accounts, side]);
  // lines without an account of their own post to the default income/expense account
  const fallback = useMemo(() => accountInUse(DEFAULT_ACCOUNT_SLOTS.find(s => s.key === (kind === 'bill' ? 'expense' : 'revenue'))!, accounts, mappings).account?.id, [kind, accounts, mappings]);
  const line = useMemo(() => documentLine(doc, accounts, side.role, fallback, currency), [doc, accounts, side, fallback, currency]);
  const rate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  const docCurrency = doc.currency || currency;
  const docBaseCents = convertMinorUnits(doc.amountCents || 0, rate, docCurrency, currency);
  const initialSpreadCents = useMemo(() => {
    if (!line) return docBaseCents;
    const rawLineSum = [...(doc.items || []), ...(doc.splits || [])]
      .filter(l => (l.accountId || fallback) === line.accountId)
      .reduce((s, l) => s + (Number(l.amountCents) || 0), 0);
    return Math.min(convertMinorUnits(rawLineSum, rate, docCurrency, currency), docBaseCents);
  }, [line, doc.items, doc.splits, fallback, rate, docCurrency, currency, docBaseCents]);
  const digits = currencyDigits(currency);
  const date = String(doc.date || doc.issueDate || '').slice(0, 10);
  const foundHold = useMemo(() => side.findHold(accounts, mappings), [side, accounts, mappings]);

  const initialAccountId = line?.accountId || '';
  const initialHoldAccountId = foundHold?.id || '';
  const initialAmount = minorToMajor(initialSpreadCents, currency).toFixed(digits);
  const initialStartMonth = date.slice(0, 7);

  const [accountId, setAccountId] = useState(initialAccountId);
  const [holdAccountId, setHoldAccountId] = useState(initialHoldAccountId);
  const [amount, setAmount] = useState(initialAmount);
  const [months, setMonths] = useState('12');
  const [startMonth, setStartMonth] = useState(initialStartMonth);
  const [busy, setBusy] = useState(false);
  const dirty = accountId !== initialAccountId
    || holdAccountId !== initialHoldAccountId
    || amount !== initialAmount
    || months !== '12'
    || startMonth !== initialStartMonth;
  const guardedClose = useGuardedClose(dirty && !busy, t('spreadDialog.schedule'), onClose);
  const { dialogProps, titleId } = useDialog(guardedClose);

  const input = { date, amountCents: readSpreadMinorUnits(amount, currency) ?? Number.NaN, months: Number(months), startMonth };
  const problem = spreadProblem(input, docBaseCents, kind)
    || (!accountId ? t('spreadDialog.choose', { accountLabel: side.accountLabel.toLowerCase() }) : null)
    || (!holdAccountId ? t('spreadDialog.chooseAccount', { holdName: side.holdName }) : null);
  const plan = problem ? [] : spreadPlan(input);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    try {
      const token = await getIdToken().catch(() => null);
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace?.id || '')}/${side.path}/${encodeURIComponent(doc.id)}/spread`,
        method: 'POST',
        token,
        body: { [side.accountField]: accountId, [side.holdField]: holdAccountId, amountCents: input.amountCents, months: input.months, startMonth },
      });
      toast.success(t('spreadDialog.spreadOverMonths', { months: input.months }));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const party = kind === 'bill' ? (doc.vendorName ? t('spreadDialog.from', { vendorName: doc.vendorName }) : '') : (doc.customerName ? t('spreadDialog.to', { customerName: doc.customerName }) : '');
  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--panel)] p-6 text-[var(--text)]">
        <div>
          <h2 id={titleId} className="text-lg font-bold">{t('spreadDialog.spreadOverMonths2')}</h2>
          <p className="text-xs text-[var(--muted)]">
            {t(kind === 'bill' ? 'spreadDialog.bill' : 'spreadDialog.invoice', { number: doc.number || '', party, intro: side.intro(date || `the ${kind} date`) })}
          </p>
        </div>
        <label className="block text-sm">
          <span className="text-xs font-bold">{side.accountLabel}</span>
          <select value={accountId} onChange={e => setAccountId(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
            <option value="">{t('spreadDialog.choose2')}</option>
            {choices.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} – ` : ''}{a.name}</option>)}
          </select>
        </label>
        <label className="block text-sm">
          <span className="text-xs font-bold">{side.holdLabel}</span>
          <select value={holdAccountId} onChange={e => setHoldAccountId(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
            <option value="">{t('spreadDialog.choose2')}</option>
            {holdChoices.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} – ` : ''}{a.name}</option>)}
          </select>
          {!foundHold && <span className="text-xs text-[var(--muted)]">{side.missing}</span>}
        </label>
        <div className="grid grid-cols-3 gap-3">
          <label className="block text-sm">
            <span className="text-xs font-bold">{t('spreadDialog.amount', { currency })}</span>
            <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} className={`input-field ${inputClass} font-mono text-right`} />
          </label>
          <label className="block text-sm">
            <span className="text-xs font-bold">{t('spreadDialog.months')}</span>
            <input type="number" min={2} max={60} value={months} onChange={e => setMonths(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
          </label>
          <label className="block text-sm">
            <span className="text-xs font-bold">{t('spreadDialog.firstMonth')}</span>
            <input type="month" value={startMonth} min={date.slice(0, 7) || undefined} onChange={e => setStartMonth(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
          </label>
        </div>
        {problem ? (
          <p role="alert" className="text-xs text-[var(--neg)]">{serverAnswer(problem)}</p>
        ) : (
          <p className="text-sm" aria-live="polite">
            {t(plan[plan.length - 1].amountCents !== plan[0].amountCents ? 'spreadDialog.monthLast' : 'spreadDialog.month', { amount: formatCurrency(plan[0].amountCents, currency), date: formatDate(plan[0].date), date2: formatDate(plan[plan.length - 1].date), amount2: formatCurrency(plan[plan.length - 1].amountCents, currency) })}
          </p>
        )}
        <div className="flex justify-end gap-3">
          <button type="button" onClick={guardedClose} className="px-3 py-2 text-sm text-[var(--muted)] hover:underline">{t('mergePartyDialog.cancel')}</button>
          <button type="submit" disabled={Boolean(problem) || busy} className="rounded-lg bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--on-brass)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
            {busy ? t('spreadDialog.spreading') : t('spreadDialog.spread')}
          </button>
        </div>
      </form>
    </div>
  );
}
