import { ReportInputBoundary } from './ReportInputBoundary';
import React from 'react';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';
import { csvMoneyForBook } from '../../lib/csvExport';
import type { ColumnDef } from '@tanstack/react-table';
import { formatCurrency, workspaceYearMonth } from '../../lib/utils';
import { useServerMonthlyAverages } from '../../hooks/useServerMonthlyAverages';
import { AccountReportResult } from './AccountReportResult';
import { Calendar, AlertTriangle, TrendingUp, TrendingDown } from 'lucide-react';
import ReportEmptyState from './ReportEmptyState';
import { useReportText } from './useReportText';
import { useBookCurrency } from '../../hooks/useBookCurrency';

interface Props {
  selectedYear?: number;
}

const LoadedReport: React.FC<Props> = ({
  selectedYear = workspaceYearMonth().year
}) => {
  const reportText = useReportText();
  const bookCurrency = useBookCurrency();
  // L-123 step 4f: with the loaded lists capped, the months come from the server (every entry of the year)
  const { summary, ...read } = useServerMonthlyAverages(selectedYear);
  const noActivity = summary.monthlyData.every(month => month.incomeCents === 0 && month.expenseCents === 0);

  const writeCsvMoney = csvMoneyForBook(bookCurrency);

  /** One row per month: what came in, what went out, the difference, and whether it was out of line. */
  const columns: ColumnDef<(typeof summary.monthlyData)[number], unknown>[] = [
    /**
     * The accessor is what the reader sees, so search finds "April". The sort is on the numeric month,
     * because sorting the printed name put April, August and December before January.
     */
    { id: 'month', accessorFn: row => `${row.monthName} ${selectedYear}`, sortingFn: (a, b) => a.original.month - b.original.month, header: reportText('r.month', 'Month'), cell: info => <span className="font-semibold">{String(info.getValue())}</span> },
    { id: 'income', accessorFn: row => row.incomeCents, header: reportText('r.revenue', 'Revenue'), cell: info => <span className="font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(Number(info.getValue()), bookCurrency)}</span> },
    { id: 'expense', accessorFn: row => row.expenseCents, header: reportText('r.expense-burn', 'Expense / Burn'), cell: info => <span className="font-mono text-rose-600 dark:text-rose-400">{formatCurrency(Number(info.getValue()), bookCurrency)}</span> },
    { id: 'net', accessorFn: row => row.incomeCents - row.expenseCents, header: reportText('r.net-cash-flow', 'Net Cash Flow'), cell: info => (
      <span className={`font-mono font-bold ${Number(info.getValue()) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{formatCurrency(Number(info.getValue()), bookCurrency)}</span>
    ) },
    { id: 'status', accessorFn: row => (row.isExpenseAnomaly || row.isIncomeAnomaly ? reportText('r.variance-spike', 'Variance spike') : reportText('r.normal', 'Normal')), header: reportText('r.status-anomaly', 'Status / Anomaly'), cell: info => (
      info.row.original.isExpenseAnomaly || info.row.original.isIncomeAnomaly
        ? <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 text-amber-800 border border-amber-200 rounded-full text-xs font-semibold"><AlertTriangle className="w-3 h-3 text-amber-600" aria-hidden="true" />{reportText('r.variance-spike', 'Variance spike')}</span>
        : <span className="text-neutral-400 text-xs font-medium">{reportText('r.normal', 'Normal')}</span>
    ) },
  ];

  return (
    <div className="space-y-6 max-w-5xl mx-auto p-4 sm:p-6" id="monthly-averages-report">
      <div className="flex items-center justify-between border-b border-neutral-200 pb-4">
        <div>
          <h2 className="text-lg font-bold text-neutral-900 flex items-center gap-2">
            <Calendar className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            {reportText('r.monthly-averages-outlier-forensics', 'Monthly Averages & Outlier Forensics (')}{selectedYear})
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            {reportText('r.baseline-run-rate-averages-with-automated-statis', 'Baseline run-rate averages with automated statistical anomaly detection (>50% variance).')}
          </p>
        </div>
      </div>
      <AccountReportResult read={read} testId="monthly-averages-source" hasRows={!noActivity}>
        {noActivity && <ReportEmptyState title={reportText('r.no-income-or-expenses-in-the-loaded-records-for', 'No income or expenses in the loaded records for this year')}
          description={reportText('r.choose-another-year-or-record-posted-sales-and-e', 'Choose another year, or record posted sales and expense entries first. The twelve months remain visible at zero so the selected period is clear.')} />}

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-4 bg-[var(--panel)] rounded-lg border border-neutral-200 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase">{reportText('r.monthly-average-revenue', 'Monthly Average Revenue')}</span>
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="text-xl font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-2">
              {formatCurrency(summary.monthlyAverageIncomeCents, bookCurrency)}
              <span className="text-xs text-neutral-400 font-normal"> {reportText('r.mo', '/ mo')}</span>
            </div>
          </div>

          <div className="p-4 bg-[var(--panel)] rounded-lg border border-neutral-200 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase">{reportText('r.monthly-average-burn-expense', 'Monthly Average Burn / Expense')}</span>
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            </div>
            <div className="text-xl font-mono font-bold text-rose-600 dark:text-rose-400 mt-2">
              {formatCurrency(summary.monthlyAverageExpenseCents, bookCurrency)}
              <span className="text-xs text-neutral-400 font-normal"> {reportText('r.mo', '/ mo')}</span>
            </div>
          </div>
        </div>

        {/* Monthly Breakdown Table */}
        <TanStackDataGrid
          caption={reportText('r.monthly-averages', 'Monthly averages')}
          data={summary.monthlyData}
          columns={columns}
          rowHeaderColumn="month"
          pageSize={25}
          searchPlaceholder={reportText('r.search-months', 'Search months...')}
          searchLabel="Search months"
          columnScope="report-average-monthly"
          columnLabel="Monthly averages columns"
          columnNames={['Month', 'Revenue', 'Expense / Burn', 'Net Cash Flow', 'Status / Anomaly']}
          exportConfig={read.source === 'loaded-incomplete' ? undefined : {
            filename: 'monthly-averages.csv',
            label: reportText('r.export-csv', 'Export CSV'),
            headers: ['Month', 'Revenue', 'Expense / Burn', 'Net Cash Flow', 'Status / Anomaly'],
            mapRow: row => [
              `${row.monthName} ${selectedYear}`,
              writeCsvMoney(row.incomeCents),
              writeCsvMoney(row.expenseCents),
              writeCsvMoney(row.incomeCents - row.expenseCents),
              row.isExpenseAnomaly || row.isIncomeAnomaly ? 'Variance spike' : 'Normal',
            ],
          }}
          emptyState={<EmptyState title={reportText('r.no-months-in-this-year', 'No months in this year')} description={reportText('r.choose-another-year', 'Choose another year.')} />}
          filteredEmptyState={<EmptyState title={reportText('r.no-month-matches-your-search', 'No month matches your search')} description={reportText('r.try-another-month-name', 'Try another month name.')} />}
        />
      </AccountReportResult>
    </div>
  );
};

export function AverageMonthlyReportView(props: Props) {
  return <ReportInputBoundary><LoadedReport {...props} /></ReportInputBoundary>;
}

export default AverageMonthlyReportView;
