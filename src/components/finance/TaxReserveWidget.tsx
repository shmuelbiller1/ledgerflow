import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { addToDateISO, cn, formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { getFiscalYearBounds } from '../../lib/fiscalCalendar';
import { moneyToSpend, owedOn } from '../../lib/moneyToSpend';
import { periodBeforeOpening } from '../../lib/serverBalances';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { taxesWords } from '../../locales/areas/taxes';
import { useArea } from '../../locales/useArea';
import { MoneyInput } from '../ui/MoneyInput';

const SHOWN_BILLS = 5;

function Row({ title, help, amount, children }: { title: string; help: string; amount: string; children?: React.ReactNode }) {
  return (
    <div className="p-4 space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[var(--text)]">{title}</p>
          <p className="text-xs text-[var(--muted)]">{help}</p>
        </div>
        <span dir="ltr" className="shrink-0 text-sm font-bold text-[var(--text)] tabular-nums">{amount}</span>
      </div>
      {children}
    </div>
  );
}

/** What is left to spend after the tax, the bills coming up and an amount to leave in the bank (src/lib/moneyToSpend.ts). */
export function TaxReserveWidget() {
  const words = useArea(taxesWords);
  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const bills = useLedgerStore(s => s.bills);
  const opening = useLedgerStore(s => s.serverOpening);
  const fiscalYearStartMonth = useAuthStore(s => s.getCurrentWorkspace()?.fiscalYearStartMonth) || 1;
  useLedgerCollections('bills');
  const currency = useBookCurrency();

  const today = getLocalDateISO();
  const [taxRate, setTaxRate] = useState(30);
  const [keepCents, setKeepCents] = useState(0);
  const [until, setUntil] = useState(() => addToDateISO(getLocalDateISO(), { days: 14 }));
  const { startDate: yearStart } = getFiscalYearBounds(today, fiscalYearStartMonth);

  const sum = useMemo(() => moneyToSpend({
    accounts: computedAccounts?.length ? computedAccounts : rawAccounts,
    transactions, bills: Array.isArray(bills) ? bills : [], currency, taxRatePercent: taxRate, keepCents, yearStart, today, until,
  }), [computedAccounts, rawAccounts, transactions, bills, currency, taxRate, keepCents, yearStart, today, until]);

  const money = (cents: number) => formatCurrency(cents, currency);
  const less = (cents: number) => money(cents === 0 ? 0 : -cents);
  const short = sum.spendableCents < 0;
  const Icon = short ? AlertTriangle : CheckCircle2;

  return (
    <div className="bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-5 space-y-4">
      <div role="status" className={cn('flex items-start gap-3 rounded-xl border p-4',
        short ? 'border-[var(--neg)]/30 bg-[var(--neg)]/10' : 'border-[var(--pos)]/30 bg-[var(--pos)]/10')}>
        <Icon aria-hidden="true" size={18} className={cn('mt-1 shrink-0', short ? 'text-[var(--neg)]' : 'text-[var(--pos)]')} />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--text)]">{short ? words('taxReserveWidget.youAreShortBy') : words('taxReserveWidget.youCanSpend')}</p>
          <p dir="ltr" className="text-2xl font-black text-[var(--text)] tabular-nums rtl:text-right">{money(Math.abs(sum.spendableCents))}</p>
          <p className="text-xs text-[var(--text)]">
            {short
              ? words('taxReserveWidget.cashDoesNotCover', { date: formatDate(until) })
              : words('taxReserveWidget.thatIsPerDay', { amount: money(sum.perDayCents), date: formatDate(until) })}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
        <Row title={words('taxReserveWidget.cashNow')} help={words('taxReserveWidget.cashNowHelp')} amount={money(sum.cashCents)} />

        <Row title={words('taxReserveWidget.taxToKeep')}
          help={sum.profitCents > 0
            ? words('taxReserveWidget.taxOnProfit', { rate: taxRate, amount: money(sum.profitCents), date: formatDate(yearStart) })
            : words('taxReserveWidget.noProfitYet', { date: formatDate(yearStart) })}
          amount={less(sum.taxCents)}>
          <label className="flex items-center gap-3 text-xs text-[var(--muted)]">
            <span className="shrink-0">{words('taxReserveWidget.taxRateGuess')}</span>
            <input type="range" min="0" max="60" value={taxRate} onChange={e => setTaxRate(Number(e.target.value))}
              aria-valuetext={`${taxRate}%`} className="flex-1 min-w-0 accent-[var(--brass)] cursor-pointer" />
            <span className="w-10 text-end font-bold text-[var(--text)] tabular-nums">{taxRate}%</span>
          </label>
          {periodBeforeOpening(yearStart, opening) && (
            <p className="text-xs text-[var(--warn)]">{words('taxReserveWidget.olderEntriesNotLoaded')}</p>
          )}
        </Row>

        <Row title={words('taxReserveWidget.billsToPay')}
          help={sum.due.length === 1 ? words('taxReserveWidget.oneBillDue') : words('taxReserveWidget.billsDue', { count: sum.due.length })}
          amount={less(sum.billsCents)}>
          <label className="flex flex-wrap items-center gap-3 text-xs text-[var(--muted)]">
            <span>{words('taxReserveWidget.dueBy')}</span>
            <input type="date" value={until} min={today} onChange={e => { if (e.target.value >= today) setUntil(e.target.value); }}
              className="input-field rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-xs text-[var(--text)]" />
          </label>
          {sum.due.length > 0 && (
            <ul className="space-y-1 text-xs text-[var(--muted)]">
              {sum.due.slice(0, SHOWN_BILLS).map(({ bill, cents }) => (
                <li key={bill.id} className="flex items-center justify-between gap-3">
                  <bdi className="min-w-0 flex-1 truncate">{[bill.vendorName, bill.number].filter(Boolean).join(' · ')}</bdi>
                  <span className="shrink-0">{formatDate(owedOn(bill))}</span>
                  <span dir="ltr" className="shrink-0 tabular-nums">{money(cents)}</span>
                </li>
              ))}
              {sum.due.length > SHOWN_BILLS && <li>{words('taxReserveWidget.andMore', { count: sum.due.length - SHOWN_BILLS })}</li>}
            </ul>
          )}
          {sum.withoutRate.length > 0 && (
            <p className="text-xs text-[var(--warn)]">{words('taxReserveWidget.billsWithoutRate', { count: sum.withoutRate.length })}</p>
          )}
        </Row>

        <Row title={words('taxReserveWidget.leaveInBank')} help={words('taxReserveWidget.leaveInBankHelp')} amount={less(keepCents)}>
          <MoneyInput value={keepCents} currency={currency} min={0} emptyWhenZero onChange={setKeepCents} ariaLabel={words('taxReserveWidget.leaveInBank')}
            placeholder={words('taxReserveWidget.noAmount')}
            className="w-full sm:w-48 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2 text-sm text-[var(--text)]" />
        </Row>
      </div>
    </div>
  );
}
