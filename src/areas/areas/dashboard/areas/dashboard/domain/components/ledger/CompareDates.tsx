import React, { useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useBalanceEntries } from '../../hooks/useBalanceEntries';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { balancesAsOf } from '../../lib/closingSnapshot';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';
import { Labelled } from '../ui/Labelled';
import { RowTable } from '../ui/RowTable';


/** Each account's balance on two days, and what moved between them. Debits are positive, as in the trial balance. */
export function CompareDates({ from, onFrom }: { from: string; onFrom: (day: string) => void }) {
  const t = useArea(closeWords);
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const currency = useBookCurrency();
  const { loading } = useLedgerCollections('accounts', 'transactions');
  const [to, setTo] = useState(getLocalDateISO);
  const valid = validCustomReportPeriod({ startDate: from, endDate: to });
  const first = useBalanceEntries(transactions, from);
  const second = useBalanceEntries(transactions, to);
  const rows = useMemo(() => {
    if (!valid) return [];
    const before = balancesAsOf(accounts, first.entries, from, { homeCurrency: currency }).balances;
    const after = balancesAsOf(accounts, second.entries, to, { homeCurrency: currency }).balances;
    const names = new Map(accounts.map(a => [a.id, a]));
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .map(id => ({ id, code: names.get(id)?.code || '', name: names.get(id)?.name || id, before: before[id] || 0, after: after[id] || 0 }))
      .filter(row => row.before !== row.after)
      .sort((a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name));
  }, [accounts, first.entries, second.entries, from, to, valid, currency]);
  const money = (cents: number) => <bdi dir="ltr" className="whitespace-nowrap">{formatCurrency(cents, currency)}</bdi>;

  return (
    <section aria-label={t('timeMachine.compareDates')} className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-sm">
      <p className="text-sm text-[var(--muted)]">{t('timeMachine.compareDatesHelp')}</p>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1"><Labelled labelClassName="text-sm text-[var(--muted)]" label={t('timeMachine.firstDay')}>
          <input type="date" className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--text)]" value={from} onChange={e => onFrom(e.target.value)} />
        </Labelled></div>
        <div className="flex flex-col gap-1"><Labelled labelClassName="text-sm text-[var(--muted)]" label={t('timeMachine.secondDay')}>
          <input type="date" className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--text)]" value={to} onChange={e => setTo(e.target.value)} />
        </Labelled></div>
      </div>
      {!valid ? <p role="alert" className="text-sm text-[var(--neg)]">{t('timeMachine.daysOutOfOrder')}</p>
        : loading ? <p role="status" className="text-sm text-[var(--muted)]">{t('timeMachine.loadingEntries')}</p>
          : rows.length === 0 ? <p role="status" className="text-sm text-[var(--muted)]">{t('timeMachine.noBalanceMoved')}</p>
            : <div className="overflow-x-auto"><RowTable
              rows={rows}
              rowKey={row => row.id}
              caption={t('timeMachine.accountsMoved', { count: rows.length })}
              captionClassName="pb-2 text-start text-sm text-[var(--muted)]"
              tableClassName="w-full text-sm"
              headRowClassName="text-start text-[var(--muted)]"
              rowClassName="border-t border-[var(--line)]"
              columns={[
                { header: t('timeMachine.account'), className: 'py-2 pe-3 text-start font-normal', headClassName: 'text-start', cell: row => <bdi>{[row.code, row.name].filter(Boolean).join(' · ')}</bdi> },
                { header: formatDate(from), align: 'right', className: 'ps-3 tabular-nums', cell: row => money(row.before) },
                { header: formatDate(to), align: 'right', className: 'ps-3 tabular-nums', cell: row => money(row.after) },
                { header: t('timeMachine.change'), align: 'right', className: 'ps-3 tabular-nums font-semibold', cell: row => money(row.after - row.before) },
              ]}
            /></div>}
    </section>
  );
}
