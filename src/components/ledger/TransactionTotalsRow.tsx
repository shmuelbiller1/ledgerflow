import { formatCurrency } from '../../lib/utils';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { screenLocale } from '../../lib/monthTitle';

/** Present the existing filtered statistics; this component performs no ledger arithmetic. */
export function TransactionTotalsRow({ inflowCents, outflowCents, count, incomplete }: { inflowCents: number; outflowCents: number; count: number; incomplete: boolean }) {
  const t = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
  return <section aria-label={t('transactionTotalsRow.filteredTransactionTotals')} className={`sticky bottom-0 z-10 border-t border-[var(--line)] bg-[var(--surface)] px-4 py-2 ${incomplete ? "" : "md:hidden"}`}>
    <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm tabular-nums">
      <div><dt className="text-[var(--muted)]">{t('transactionTotalsRow.matchingRecords')}</dt><dd className="font-semibold">{count.toLocaleString(screenLocale())}</dd></div>
      <div><dt className="text-[var(--muted)]">{t('transactionTotalsRow.totalInflow')}</dt><dd className="font-semibold">{formatCurrency(inflowCents, bookCurrency)}</dd></div>
      <div><dt className="text-[var(--muted)]">{t('transactionTotalsRow.totalOutflow')}</dt><dd className="font-semibold">{formatCurrency(outflowCents, bookCurrency)}</dd></div>
    </dl>
    {incomplete && <p role="status" className="mt-2 text-sm">{t('transactionTotalsRow.totalsCoverLoadedMatchingRecords')}</p>}
  </section>;
}
