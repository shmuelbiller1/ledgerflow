/**
 * T-11 Intrastat: goods sent to (dispatches) or bought from (arrivals) businesses in other EU
 * countries in one month, per commodity code and partner country, with value and net mass.
 * Read-only; computed on the server (src/lib/tax/euTradeReports.ts). Lines that cannot be placed
 * are listed, never guessed. Nothing is filed from here.
 */
import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { INTRASTAT_CSV_HEADERS, intrastatCsvRows, type IntrastatResult } from '../../lib/tax/euTradeReports';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import ReportTableScroll from './ReportTableScroll';
import { LoadingState } from '../ui/LoadingState';
import { RowTable } from '../ui/RowTable';
import { useReportText, fill } from './useReportText';
import { screenLocale } from '../../lib/monthTitle';

const field = 'min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]';

/** The month before the one `today` falls in, as "YYYY-MM". */
function previousMonth(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

const kg = (grams: number) => (grams / 1000).toLocaleString(screenLocale(), { maximumFractionDigits: 3 });

export default function IntrastatReportView() {
  const reportText = useReportText();
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const [month, setMonth] = useState(() => previousMonth(getLocalDateISO()));
  const [state, setState] = useState<{ key: string; report?: IntrastatResult; error?: string } | null>(null);
  const key = `${workspaceId}|${month}`;
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);

  useEffect(() => {
    if (!workspaceId || !valid) return;
    let cancelled = false;
    runCommand<CommandBody>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/eu-reports/intrastat?month=${encodeURIComponent(month)}` })
      .then(data => { if (!cancelled) setState({ key, report: (data as { report?: IntrastatResult } | undefined)?.report }); })
      .catch((err: Error) => { if (!cancelled) setState({ key, error: err.message }); });
    return () => { cancelled = true; };
  }, [workspaceId, month, valid, key]);

  const current = state?.key === key ? state : null;
  const report = current?.report;
  const money = (cents: number) => report?.status === 'ok' ? formatCurrency(cents, report.booksCurrency) : '';
  const flowName = (flow: 'dispatch' | 'arrival') => flow === 'dispatch' ? reportText('r.intrastat-dispatch', 'Dispatch') : reportText('r.intrastat-arrival', 'Arrival');
  const problemName = (problem: 'no-item' | 'no-commodity-code' | 'no-net-mass') => problem === 'no-item'
    ? reportText('r.intrastat-no-item', 'No item on the line')
    : problem === 'no-commodity-code'
      ? reportText('r.intrastat-no-code', 'The item has no commodity code')
      : reportText('r.intrastat-no-mass', 'The item has no net mass');

  return <section aria-label={reportText('r.intrastat', 'Intrastat')} className="p-4 space-y-4 min-w-0">
    <h2 className="text-lg font-semibold">{reportText('r.intrastat', 'Intrastat')}</h2>
    <p className="text-sm text-[var(--muted)]">{reportText('r.intrastat-intro', 'Goods sent to or bought from businesses in other EU countries in one month, from posted invoices and bills, per commodity code and partner country. The value is each line’s share of the document’s net in the books’ currency; the net mass is the quantity times the item’s net mass (set both on the item). Nothing is filed from this screen.')}</p>
    <label className="flex flex-col gap-1 w-fit" data-print-hide>{reportText('r.month', 'Month')}
      <input aria-label={reportText('r.intrastat-month', 'Intrastat month')} type="month" className={['input-field', field].filter(Boolean).join(' ')} value={month} onChange={event => setMonth(event.target.value)} />
    </label>
    {!workspaceId && <p className="text-sm text-[var(--muted)]">{reportText('r.eu-needs-workspace', 'This report is made on the server from a signed-in workspace’s saved records.')}</p>}
    {workspaceId && valid && !current && <LoadingState label={reportText('r.loading', 'Loading…')} rows={3} />}
    {current?.error && <p role="alert" className="text-sm text-[var(--warn)]">{current.error}</p>}
    {report?.status === 'refused' && <p role="alert" className="text-sm text-[var(--warn)]">{report.problem === 'no-books-country'
      ? reportText('r.eu-books-no-country', 'Set the books’ country in Settings → Taxes first: the list is only for books in an EU country.')
      : reportText('r.eu-books-not-eu', 'The books’ country (Settings → Taxes) is not an EU country, so there is no EC Sales List or Intrastat to make.')}</p>}
    {report?.status === 'ok' && <>
      {report.rows.length > 0 && <button type="button" data-print-hide disabled={report.missingExchangeRate.length > 0}
        className="min-h-11 px-4 rounded border border-[var(--line)] text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
        onClick={() => { if (report.missingExchangeRate.length > 0) return; downloadCsv(`intrastat-${month}`, INTRASTAT_CSV_HEADERS, intrastatCsvRows(report)); }}>{reportText('r.export-csv', 'Export CSV')}</button>}
      {report.missingExchangeRate.length > 0 && <p role="alert" className="text-sm text-[var(--warn)]">{reportText('r.eu-export-disabled-missing-rate', 'CSV export is disabled until every foreign-currency document listed below has an exchange rate.')}</p>}
      <ReportTableScroll><RowTable
        rowClassName="border-t border-[var(--line)] align-top"
        caption={fill(reportText('r.intrastat-caption', 'Intrastat, {start} to {end}'), { start: report.startDate, end: report.endDate })}
        rows={report.rows}
        rowKey={row => `${row.flow}|${row.commodityCode}|${row.partnerCountry}`}
        tableClassName="w-full text-sm"
        emptyRow={<td colSpan={6} className="py-2 text-[var(--muted)]">{reportText('r.intrastat-empty', 'No goods moved to or from other EU countries in this month.')}</td>}
        columns={[
          { header: reportText('r.intrastat-flow', 'Flow'), cell: row => flowName(row.flow) },
          { header: reportText('r.commodity-code', 'Commodity code'), cell: row => <bdi>{row.commodityCode}</bdi> },
          { header: reportText('r.partner-country', 'Partner country'), cell: row => row.partnerCountry },
          { header: reportText('r.value', 'Value'), align: 'right', cell: row => money(row.valueCents) },
          { header: reportText('r.net-mass-kg', 'Net mass (kg)'), align: 'right', cell: row => kg(row.netMassGrams) },
          { header: reportText('r.quantity', 'Quantity'), align: 'right', cell: row => row.quantity },
        ]}
      /></ReportTableScroll>
      {report.rows.length > 0 && <p className="text-sm">{fill(reportText('r.intrastat-totals', 'Dispatches {dispatchValue}, {dispatchKg} kg. Arrivals {arrivalValue}, {arrivalKg} kg.'), {
        dispatchValue: money(report.totals.dispatch.valueCents), dispatchKg: kg(report.totals.dispatch.netMassGrams),
        arrivalValue: money(report.totals.arrival.valueCents), arrivalKg: kg(report.totals.arrival.netMassGrams),
      })}</p>}
      {report.incomplete.length > 0 && <ReportTableScroll><RowTable
        rowClassName="border-t border-[var(--line)] align-top"
        caption={reportText('r.intrastat-incomplete', 'Not counted: lines to fix first')}
        rows={report.incomplete}
        rowKey={(row, index) => `${row.documentId}|${index}`}
        tableClassName="w-full text-sm"
        columns={[
          { header: reportText('r.intrastat-flow', 'Flow'), cell: row => flowName(row.flow) },
          { header: reportText('r.document', 'Document'), cell: row => <bdi>{row.documentNumber}</bdi> },
          { header: reportText('r.item', 'Item'), cell: row => <bdi>{row.itemName}</bdi> },
          { header: reportText('r.problem', 'Problem'), cell: row => problemName(row.problem) },
          { header: reportText('r.value', 'Value'), align: 'right', cell: row => money(row.valueCents) },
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
          { header: reportText('r.value', 'Value'), align: 'right', cell: row => formatCurrency(row.amountCents, row.currency) },
        ]}
      /></ReportTableScroll>}
    </>}
  </section>;
}
