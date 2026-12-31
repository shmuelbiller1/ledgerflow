import { useMemo } from 'react';
import ReportEmptyState from '../../../components/reporting/ReportEmptyState';
import InlineEdit from '../../../components/ui/InlineEdit';
import { LoadingState } from '../../../components/ui/LoadingState';
import { RowTable } from '../../../components/ui/RowTable';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { csvMoneyForBook, downloadCsv } from '../../../lib/csvExport';
import { isOpenInvoice } from '../../../lib/txFilters';
import { formatCurrency, formatDate, getLocalDateISO } from '../../../lib/utils';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import type { Invoice } from '../../../types';
import { HELD_BACK_DAY, heldBackRows, type HeldBackRow, type HeldBackState } from '../domain/heldBack';

const head = 'px-2 py-1 text-end font-semibold';
const figure = 'px-2 py-1 text-end font-mono tabular-nums whitespace-nowrap';
const start = 'px-2 py-1 text-start';
const STATE = { late: 'heldBack.stateLate', now: 'heldBack.stateNow', later: 'heldBack.stateLater', noDay: 'heldBack.stateNoDay' } as const satisfies Record<HeldBackState, string>;

/** What customers keep back until the work is done, and the day each part is due (BI-07). */
export default function HeldBackView() {
  const t = useArea(salesWords);
  const home = useBookCurrency();
  const canWrite = useCurrentRole() !== 'viewer';
  const { loading } = useLedgerCollections('invoices', 'customers');
  const invoices = useLedgerStore(s => s.invoices);
  const customers = useLedgerStore(s => s.customers);
  const openRecord = useUIStore(s => s.openRecord);
  const { updateEntity } = useEntityOperations();
  const rows = useMemo(() => heldBackRows(invoices.filter(isOpenInvoice), getLocalDateISO()), [invoices]);
  const currencyOf = (r: HeldBackRow<Invoice>) => r.invoice.currency || home;
  const nameOf = (r: HeldBackRow<Invoice>) => r.invoice.customerName || customers.find(c => c.id === r.invoice.customerId)?.name || '—';
  const money = (cents: number, currency: string) => <bdi dir="ltr">{formatCurrency(cents, currency)}</bdi>;
  const totals = useMemo(() => {
    const sums = new Map<string, { kept: number; held: number; rest: number }>();
    for (const r of rows) {
      const currency = r.invoice.currency || home, sum = sums.get(currency) ?? { kept: 0, held: 0, rest: 0 };
      sums.set(currency, { kept: sum.kept + r.keptCents, held: sum.held + r.heldCents, rest: sum.rest + r.restCents });
    }
    return [...sums].sort(([a], [b]) => a.localeCompare(b));
  }, [rows, home]);
  const saveDay = async (invoice: Invoice, day: string) => {
    if (!(await updateEntity('invoices', invoice.id, { metadata: { ...invoice.metadata, [HELD_BACK_DAY]: day } }, t('heldBack.daySaved')))) throw new Error(t('invoiceRecordPage.invoiceDateWasNotSaved'));
  };
  const exportCsv = () => downloadCsv(`held_back_${getLocalDateISO()}.csv`,
    [t('heldBack.invoice'), t('heldBack.customer'), t('invoiceModalOptionsAndFooter.currency'), t('heldBack.kept'), t('heldBack.left'), t('heldBack.rest'), t('heldBack.day'), t('heldBack.state')],
    rows.map(r => { const cell = csvMoneyForBook(currencyOf(r)); return [r.invoice.number || r.invoice.id, nameOf(r), currencyOf(r), cell(r.keptCents), cell(r.heldCents), cell(r.restCents), r.day, t(STATE[r.state])]; }));

  return <section aria-labelledby="held-back-title" className="space-y-4 text-[var(--text)]">
    <h2 id="held-back-title" className="text-lg font-bold">{t('heldBack.title')}</h2>
    <p className="max-w-3xl text-sm text-[var(--muted)]">{t('heldBack.about')}</p>
    {loading ? <LoadingState label={t('heldBack.loading')} rows={3} /> : rows.length === 0
      ? <ReportEmptyState title={t('heldBack.empty')} description={t('heldBack.emptyHelp')} />
      : <>
        <button type="button" className="btn-tonal min-h-11 px-4" data-print-hide onClick={exportCsv}>{t('heldBack.exportCsv')}</button>
        <div role="region" aria-label={t('heldBack.title')} tabIndex={0} className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">{/* NOSONAR: a wide table scrolls by keyboard */}
          <RowTable caption={t('heldBack.title')} captionClassName="sr-only" tableClassName="w-full text-sm" headerRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
            rowClassName="border-b border-[var(--line)]/50 align-top" rows={rows} rowKey={r => r.invoice.id} windowed
            columns={[
              { header: t('heldBack.invoice'), headClassName: `${start} font-semibold`, className: `${start} font-normal`, cell: r => <button type="button" className="min-h-11 text-start underline decoration-dotted md:min-h-0"
                onClick={() => openRecord({ type: 'invoice', id: r.invoice.id })}><bdi>{r.invoice.number || r.invoice.id}</bdi></button> },
              { header: t('heldBack.customer'), headClassName: `${start} font-semibold`, className: `${start} min-w-28`, cell: r => <bdi>{nameOf(r)}</bdi> },
              { header: t('heldBack.kept'), headClassName: head, className: figure, cell: r => money(r.keptCents, currencyOf(r)) },
              { header: t('heldBack.left'), headClassName: head, className: figure, cell: r => money(r.heldCents, currencyOf(r)) },
              { header: t('heldBack.rest'), headClassName: head, className: figure, cell: r => money(r.restCents, currencyOf(r)) },
              { header: t('heldBack.day'), headClassName: `${start} font-semibold`, className: `${start} whitespace-nowrap`, cell: r => <InlineEdit kind="date" value={r.day} display={r.day ? formatDate(r.day) : t('heldBack.setDay')}
                label={t('heldBack.dayOf', { invLabel: r.invoice.number || r.invoice.id })} canEdit={canWrite}
                validate={v => (r.invoice.date && v && String(v) < r.invoice.date.slice(0, 10) ? t('invoiceRecordPage.dueDateBeforeInvoiceDate') : null)} onSave={v => saveDay(r.invoice, String(v))} /> },
              { header: t('heldBack.state'), headClassName: `${start} font-semibold`, className: `${start} whitespace-nowrap`, cell: r => <span className={r.state === 'late' ? 'font-semibold text-[var(--neg)]' : undefined}>{t(STATE[r.state])}</span> },
            ]}
            footer={totals.map(([currency, sum]) => <tr key={currency} className="border-t border-[var(--line)] font-semibold">
              <th scope="row" colSpan={2} className="px-2 py-2 text-start">{t('heldBack.total', { currency })}</th>
              <td className={figure}>{money(sum.kept, currency)}</td><td className={figure}>{money(sum.held, currency)}</td><td className={figure}>{money(sum.rest, currency)}</td><td colSpan={2} />
            </tr>)} />
        </div>
      </>}
  </section>;
}
