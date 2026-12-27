import { RowTable } from '../ui/RowTable';
import React, { useMemo, useState } from 'react';
import {
  buildSampleBusinessYear,
} from '../../lib/sampleBusinessYear';
import { summarizeSampleBusinessYear, verifySampleBusinessYear } from '../../lib/sampleBusinessYearChecks';
import {
  REPORT_BUDGET_MS,
  runSampleYearReportBenchmark,
  SAMPLE_YEAR_BENCHMARK_CSV_HEADERS,
  sampleYearBenchmarkCsvRows,
} from '../../lib/reportBenchmark';
import { formatCurrency, formatDate } from '../../lib/utils';
import { downloadCsv } from '../../lib/csvExport';
import ReportTableScroll from './ReportTableScroll';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

const controlClass = 'min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]';

/**
 * A-148 / A-206: read-only 12-month small-business fixture inspector and live speed check
 * for the five heaviest reports against the 1,000 ms budget.
 */
export default function SampleYearBenchmarkReportView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const [scale, setScale] = useState<number>(1);
  const [runCount, setRunCount] = useState<number>(0);

  const fixture = useMemo(() => buildSampleBusinessYear({ year: 2026, scale }), [scale]);
  const verification = useMemo(() => verifySampleBusinessYear(fixture), [fixture]);
  const monthly = useMemo(() => summarizeSampleBusinessYear(fixture), [fixture]);
  const benchmark = useMemo(() => {
    void runCount;
    return runSampleYearReportBenchmark(fixture, scale);
  }, [fixture, scale, runCount]);

  return (
    <section aria-label={reportText('r.sample-business-year-and-report-speed', 'Sample business year and report speed')} className="p-4 space-y-6 min-w-0 text-[var(--text)]">
      <div className="space-y-1">
        <h2 className="text-xl font-bold">{reportText('r.12-month-sample-business-report-speed', '12-month sample business & report speed')}</h2>
        <p className="text-sm text-[var(--muted)]">
          {reportText('r.generates-a-deterministic-12-month-small-busines', 'Generates a deterministic 12-month small-business year (invoices, supplier bills, purchase orders, warehouse receipts, lots and serials, payments, bank statements, reconciliations, and balanced double-entry postings) and times the')} {benchmark.reports.length} {reportText('r.report-computations-it-can-measure-led-by-the-fi', 'report computations it can measure — led by the five heaviest — against the')} {REPORT_BUDGET_MS} {reportText('r.ms-budget-it-is-a-speed-check-of-those-computati', 'ms budget. It is a speed check of those computations, not of every report screen: the browser-rendered screens are measured separately in the report-speed tests (AF13-004). Read-only fixture only: nothing here reads from, writes to, or alters your workspace books.')}
        </p>
      </div>

      <p role={verification.ok && benchmark.allWithinBudget ? 'status' : 'alert'} className="text-sm font-semibold">
        {verification.ok && benchmark.allWithinBudget
          ? fill(reportText('r.all-0-months-verified-1-balanced-entries-2-lines', 'All {0} months verified ({1} balanced entries, {2} lines) · Top 5 heaviest of the {3} report computations under {4} ms (max {5} ms).'), { 0: verification.monthsCovered, 1: verification.balancedTransactions, 2: verification.totalLines, 3: benchmark.reports.length, 4: REPORT_BUDGET_MS, 5: benchmark.topFiveHeaviest[0]?.durationMs.toFixed(2) || '0.00' })
          : fill(reportText('r.check-failed-0', 'Check failed: {0}.'), { 0: verification.failures.join('; ') || t('sampleYearBenchmarkReportView.oneMoreReportsExceeded1') })}
      </p>

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.volume-scale', 'Volume scale')}
          <select
            aria-label={reportText('r.volume-scale', 'Volume scale')}
            className={['input-field', controlClass].filter(Boolean).join(' ')}
            value={scale}
            onChange={e => setScale(Number(e.target.value))}
          >
            <option value={1}>{reportText('r.1-standard-year', '1× standard year (')}{fixture.transactions.length} {reportText('r.entries-2', 'entries)')}</option>
            <option value={2}>{reportText('r.2-busy-year', '2× busy year')}</option>
            <option value={3}>{reportText('r.3-high-volume-stress-year', '3× high-volume stress year')}</option>
          </select>
        </label>

        <button
          type="button"
          className="min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium"
          onClick={() => setRunCount(n => n + 1)}
        >
          {reportText('r.re-run-speed-check', 'Re-run speed check')}
        </button>

        <button
          type="button"
          className="min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium"
          onClick={() => downloadCsv(`sample-year-speed-${scale}x`, SAMPLE_YEAR_BENCHMARK_CSV_HEADERS, sampleYearBenchmarkCsvRows(benchmark))}
        >
          {reportText('r.export-csv', 'Export CSV')}
        </button>
      </div>

      <div className="space-y-2">
        <h3 className="font-semibold text-sm">{reportText('r.five-heaviest-reports-against-the', 'Five heaviest reports against the')} {REPORT_BUDGET_MS} {reportText('r.ms-budget', 'ms budget')}</h3>
        <ReportTableScroll nameFromCaption>
          <RowTable
caption={reportText('r.five-heaviest-reports-measured-on-the-12-month-s', 'Five heaviest reports measured on the 12-month sample business fixture')}
captionClassName={"sr-only"}
tableClassName={"w-full text-sm"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] text-xs text-[var(--muted)]"}
bodyClassName={''}
rows={benchmark.topFiveHeaviest.map((row, idx) => ({ row, idx }))}
rowKey={({ row }) => row.reportId}
rowHeaderClassName={''}
rowClassName={"border-b border-[var(--line)]/50"}
columns={[
{ header: reportText('r.rank', 'Rank'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: ({ idx }) => (idx + 1) },
{ header: reportText('r.report', 'Report'), rowHeader: true, headClassName: "text-left py-2 px-2", className: "text-left font-normal py-2 px-2 whitespace-nowrap", cell: ({ row }) => (<bdi>{row.label}</bdi>) },
{ header: reportText('r.measured-ms', 'Measured (ms)'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: ({ row }) => (row.durationMs.toFixed(2)) },
{ header: reportText('r.budget-ms', 'Budget (ms)'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: () => (benchmark.budgetMs) },
{ header: reportText('r.rows-computed', 'Rows computed'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: ({ row }) => (row.rowsProduced) },
{ header: reportText('r.result', 'Result'), headClassName: "text-left py-2 px-2", className: "py-2 px-2", cell: ({ row }) => (row.withinBudget ? fill(reportText('r.pass-0-ms', 'Pass (< {0} ms)'), { 0: benchmark.budgetMs }) : reportText('r.over-budget', 'Over budget')) }
]}
/>
        </ReportTableScroll>
      </div>

      <div className="space-y-2">
        <h3 className="font-semibold text-sm">{reportText('r.all-measured-reports', 'All measured reports (')}{benchmark.reports.length})</h3>
        <ReportTableScroll nameFromCaption>
          <RowTable
caption={reportText('r.all-measured-reports-ordered-from-heaviest-to-fa', 'All measured reports ordered from heaviest to fastest')}
captionClassName={"sr-only"}
tableClassName={"w-full text-sm"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] text-xs text-[var(--muted)]"}
bodyClassName={''}
rows={benchmark.reports.map((row, idx) => ({ row, idx }))}
rowKey={({ row }) => row.reportId}
rowHeaderClassName={''}
rowClassName={"border-b border-[var(--line)]/50"}
columns={[
{ header: reportText('r.rank', 'Rank'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: ({ idx }) => (idx + 1) },
{ header: reportText('r.report', 'Report'), rowHeader: true, headClassName: "text-left py-2 px-2", className: "text-left font-normal py-2 px-2 whitespace-nowrap", cell: ({ row }) => (<bdi>{row.label}</bdi>) },
{ header: reportText('r.top-5', 'Top 5'), headClassName: "text-left py-2 px-2", className: "py-2 px-2", cell: ({ row }) => (row.isTopFiveHeaviest ? reportText('r.top-5', 'Top 5') : '—') },
{ header: reportText('r.measured-ms', 'Measured (ms)'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: ({ row }) => (row.durationMs.toFixed(2)) },
{ header: reportText('r.rows-computed', 'Rows computed'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: ({ row }) => (row.rowsProduced) },
{ header: reportText('r.result', 'Result'), headClassName: "text-left py-2 px-2", className: "py-2 px-2", cell: ({ row }) => (row.withinBudget ? fill(reportText('r.pass-0-ms', 'Pass (< {0} ms)'), { 0: benchmark.budgetMs }) : reportText('r.over-budget', 'Over budget')) }
]}
/>
        </ReportTableScroll>
      </div>

      <div className="space-y-2">
        <h3 className="font-semibold text-sm">{reportText('r.12-month-sample-business-activity', '12-month sample business activity (')}{formatDate(fixture.startDate)} {reportText('r.to-2', 'to')} {formatDate(fixture.endDate)})</h3>
        <ReportTableScroll nameFromCaption>
          <RowTable
caption={reportText('r.monthly-document-counts-and-totals-in-the-12-mon', 'Monthly document counts and totals in the 12-month sample business fixture')}
captionClassName={"sr-only"}
tableClassName={"w-full text-sm"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] text-xs text-[var(--muted)]"}
bodyClassName={''}
rows={monthly}
rowKey={m => m.month}
rowHeaderClassName={''}
rowClassName={"border-b border-[var(--line)]/50"}
columns={[
{ header: reportText('r.month', 'Month'), headClassName: "text-left py-2 px-2", className: "text-left font-normal py-2 px-2 tabular-nums", cell: m => (m.month) },
{ header: reportText('r.invoices-2', 'Invoices'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: m => (m.invoices) },
{ header: reportText('r.bills-2', 'Bills'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: m => (m.bills) },
{ header: reportText('r.purchase-orders', 'Purchase orders'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: m => (m.purchaseOrders) },
{ header: reportText('r.payments', 'Payments'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: m => (m.payments) },
{ header: reportText('r.stock-moves', 'Stock moves'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: m => (m.stockMoves) },
{ header: reportText('r.journal-entries', 'Journal entries'), headClassName: "text-left py-2 px-2", className: "py-2 px-2 tabular-nums", cell: m => (m.transactions) },
{ header: reportText('r.invoiced-2', 'Invoiced'), headClassName: "text-end py-2 px-2", className: "text-end py-2 px-2 tabular-nums whitespace-nowrap", cell: m => (formatCurrency(m.invoicedCents, 'USD')) },
{ header: reportText('r.billed-2', 'Billed'), headClassName: "text-end py-2 px-2", className: "text-end py-2 px-2 tabular-nums whitespace-nowrap", cell: m => (formatCurrency(m.billedCents, 'USD')) }
]}
/>
        </ReportTableScroll>
      </div>
    </section>
  );
}
