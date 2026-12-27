/**
 * T-10 EC Sales List: supplies with no VAT charged to customers registered in another EU country,
 * per customer VAT number, split into goods, services and triangular goods. Read-only; computed on
 * the server (src/lib/tax/euTradeReports.ts) from posted documents. Nothing is filed from here.
 */
import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { EC_SALES_LIST_CSV_HEADERS, ecSalesListCsvRows, type EcSalesListResult } from '../../lib/tax/euTradeReports';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import ReportTableScroll from './ReportTableScroll';
import { LoadingState } from '../ui/LoadingState';
import { RowTable } from '../ui/RowTable';
import { useReportText, fill } from './useReportText';

const field = 'min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]';

/** The quarter before the one `today` falls in, as "YYYY-Qn". */
function previousQuarter(today: string): string {
  const year = Number(today.slice(0, 4));
  const quarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1;
  return quarter === 1 ? `${year - 1}-Q4` : `${year}-Q${quarter - 1}`;
}

export default function EcSalesListReportView() {
  const reportText = useReportText();
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const [period, setPeriod] = useState(() => previousQuarter(getLocalDateISO()));
  const [state, setState] = useState<{ key: string; report?: EcSalesListResult; error?: string } | null>(null);
  const key = `${workspaceId}|${period}`;
  const valid = /^\d{4}-(Q[1-4]|0[1-9]|1[0-2])$/.test(period);

  useEffect(() => {
    if (!workspaceId || !valid) return;
    let cancelled = false;
    runCommand<CommandBody>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/eu-reports/ec-sales-list?period=${encodeURIComponent(period)}` })
      .then(data => { if (!cancelled) setState({ key, report: (data as { report?: EcSalesListResult } | undefined)?.report }); })
      .catch((err: Error) => { if (!cancelled) setState({ key, error: err.message }); });
    return () => { cancelled = true; };
  }, [workspaceId, period, valid, key]);

  const current = state?.key === key ? state : null;
  const report = current?.report;
  const money = (cents: number) => report?.status === 'ok' ? formatCurrency(cents, report.booksCurrency) : '';

  return <section aria-label={reportText('r.ec-sales-list', 'EC Sales List')} className="p-4 space-y-4 min-w-0">
    <h2 className="text-lg font-semibold">{reportText('r.ec-sales-list', 'EC Sales List')}</h2>
    <p className="text-sm text-[var(--muted)]">{reportText('r.esl-intro', 'Sales with no VAT charged (reverse charge or zero-rated) to customers registered for VAT in another EU country, per customer VAT number, from posted invoices less their credit notes. Goods and services come from each line’s item; an invoice tagged “triangular” counts as triangular goods. Nothing is filed from this screen.')}</p>
    <label className="flex flex-col gap-1 w-fit" data-print-hide>{reportText('r.esl-period', 'Quarter or month')}
      <input aria-label={reportText('r.esl-period', 'Quarter or month')} className={['input-field', field].filter(Boolean).join(' ')} value={period} onChange={event => setPeriod(event.target.value.trim().toUpperCase())} />
    </label>
    {!valid && <p role="alert" className="text-sm text-[var(--warn)]">{reportText('r.esl-period-help', 'Write a quarter like 2026-Q3 or a month like 2026-07.')}</p>}
    {!workspaceId && <p className="text-sm text-[var(--muted)]">{reportText('r.eu-needs-workspace', 'This report is made on the server from a signed-in workspace’s saved records.')}</p>}
    {workspaceId && valid && !current && <LoadingState label={reportText('r.loading', 'Loading…')} rows={3} />}
    {current?.error && <p role="alert" className="text-sm text-[var(--warn)]">{current.error}</p>}
    {report?.status === 'refused' && <p role="alert" className="text-sm text-[var(--warn)]">{report.problem === 'no-books-country'
      ? reportText('r.eu-books-no-country', 'Set the books’ country in Settings → Taxes first: the list is only for books in an EU country.')
      : reportText('r.eu-books-not-eu', 'The books’ country (Settings → Taxes) is not an EU country, so there is no EC Sales List or Intrastat to make.')}</p>}
    {report?.status === 'ok' && <>
      {report.rows.length > 0 && <button type="button" data-print-hide disabled={report.missingExchangeRate.length > 0}
        className="min-h-11 px-4 rounded border border-[var(--line)] text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
        onClick={() => { if (report.missingExchangeRate.length > 0) return; downloadCsv(`ec-sales-list-${period}`, EC_SALES_LIST_CSV_HEADERS, ecSalesListCsvRows(report)); }}>{reportText('r.export-csv', 'Export CSV')}</button>}
      {report.missingExchangeRate.length > 0 && <p role="alert" className="text-sm text-[var(--warn)]">{reportText('r.eu-export-disabled-missing-rate', 'CSV export is disabled until every foreign-currency document listed below has an exchange rate.')}</p>}
      <ReportTableScroll><RowTable
        rowClassName="border-t border-[var(--line)] align-top"
        caption={fill(reportText('r.esl-caption', 'EC Sales List, {start} to {end}'), { start: report.startDate, end: report.endDate })}
        rows={report.rows}
        rowKey={row => row.vatNumber}
        tableClassName="w-full text-sm"
        emptyRow={<td colSpan={7} className="py-2 text-[var(--muted)]">{reportText('r.esl-empty', 'No sales to EU customers in other countries in this period.')}</td>}
        columns={[
          { header: reportText('r.customer', 'Customer'), cell: row => <bdi>{row.customerName}</bdi> },
          { header: reportText('r.vat-number', 'VAT number'), cell: row => <bdi>{row.vatNumber}</bdi> },
          { header: reportText('r.goods', 'Goods'), align: 'right', cell: row => money(row.goodsCents) },
          { header: reportText('r.services', 'Services'), align: 'right', cell: row => money(row.servicesCents) },
          { header: reportText('r.triangular', 'Triangular'), align: 'right', cell: row => money(row.triangularCents) },
          { header: reportText('r.esl-not-classified', 'Not classified'), align: 'right', cell: row => money(row.unclassifiedCents) },
          { header: reportText('r.total', 'Total'), align: 'right', cell: row => money(row.totalCents) },
        ]}
        footer={report.rows.length > 0 ? <tr className="border-t border-[var(--line)] font-semibold">
          <th scope="row" colSpan={2} className="text-left">{reportText('r.total', 'Total')}</th>
          <td className="text-right">{money(report.totals.goodsCents)}</td>
          <td className="text-right">{money(report.totals.servicesCents)}</td>
          <td className="text-right">{money(report.totals.triangularCents)}</td>
          <td className="text-right">{money(report.totals.unclassifiedCents)}</td>
          <td className="text-right">{money(report.totals.totalCents)}</td>
        </tr> : undefined}
      /></ReportTableScroll>
      {report.totals.unclassifiedCents !== 0 && <p className="text-sm text-[var(--warn)]">{reportText('r.esl-unclassified-help', 'Some lines have no item, so goods or services is not known: choose an item on those invoice lines (a service item for services).')}</p>}
      {report.missingVatNumber.length > 0 && <ReportTableScroll><RowTable
        rowClassName="border-t border-[var(--line)] align-top"
        caption={reportText('r.esl-missing-vat', 'Left off the list: the customer has no usable VAT number')}
        rows={report.missingVatNumber}
        rowKey={row => row.customerId}
        tableClassName="w-full text-sm"
        columns={[
          { header: reportText('r.customer', 'Customer'), cell: row => <bdi>{row.customerName}</bdi> },
          { header: reportText('r.country', 'Country'), cell: row => row.country },
          { header: reportText('r.problem', 'Problem'), cell: row => row.problem === 'empty' ? reportText('r.esl-no-vat-number', 'No VAT number') : reportText('r.esl-vat-number-format', 'The VAT number does not match the country’s format') },
          { header: reportText('r.total', 'Total'), align: 'right', cell: row => money(row.totalCents) },
        ]}
      /></ReportTableScroll>}
      {report.missingExchangeRate.length > 0 && <ReportTableScroll><RowTable
        rowClassName="border-t border-[var(--line)] align-top"
        caption={reportText('r.eu-missing-rate', 'Left off the list: foreign-currency documents with no exchange rate')}
        rows={report.missingExchangeRate}
        rowKey={row => `${row.documentType}|${row.documentId}`}
        tableClassName="w-full text-sm"
        columns={[
          { header: reportText('r.document', 'Document'), cell: row => <bdi>{row.documentNumber}</bdi> },
          { header: reportText('r.currency-2', 'Currency'), cell: row => row.currency },
          { header: reportText('r.total', 'Total'), align: 'right', cell: row => formatCurrency(row.amountCents, row.currency) },
        ]}
      /></ReportTableScroll>}
    </>}
  </section>;
}
