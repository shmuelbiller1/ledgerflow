import React, { useMemo } from 'react';
import { formatCurrency } from '../../lib/utils';
import { useServerTagBreakdown } from '../../hooks/useServerTagBreakdown';
import { RangeReportSourceNote } from './RangeReportSourceNote';
import { Tag, Hash } from 'lucide-react';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';
import { csvMoneyForBook } from '../../lib/csvExport';
import type { ColumnDef } from '@tanstack/react-table';
import { useReportText } from './useReportText';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

interface Props {
  selectedYear?: number;
  startDate?: string;
  endDate?: string;
}

export const TagBreakdownReportView: React.FC<Props> = ({
  selectedYear,
  startDate,
  endDate
}) => {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  // #910: the file is in the book's currency, so its decimals come from that currency (JPY yen, KWD fils)
  const bookCurrency = useBookCurrency();
  const moneyCell = useMemo(() => csvMoneyForBook(bookCurrency), [bookCurrency]);
  const start = startDate || (selectedYear ? `${selectedYear}-01-01` : undefined);
  const end = endDate || (selectedYear ? `${selectedYear}-12-31` : undefined);

  // L-123 step 4g: with the loaded lists capped, the tags come from the server (every entry of the range)
  const { tags: tagData, source } = useServerTagBreakdown(start, end);

  /**
   * The tag, how many items carry it, and what they came to. The tag names the row, so it is drawn as
   * a row header; money leaves the export as plain decimals, never the display format.
   */
  const columns: ColumnDef<(typeof tagData)[number], unknown>[] = [
    { id: 'tag', accessorFn: row => row.tag, header: reportText('r.tag', 'Tag'), cell: info => (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-[var(--brass-soft)] text-[var(--brass-text)] border border-[var(--brass-line)] rounded-md">
        <Hash className="w-3 h-3 text-[var(--brass-text)]" aria-hidden="true" />
        <bdi>{String(info.getValue())}</bdi>
      </span>
    ) },
    { id: 'count', accessorFn: row => row.count, header: reportText('r.tagged-items', 'Tagged Items'), cell: info => <span className="font-mono">{String(info.getValue())}</span> },
    { id: 'income', accessorFn: row => row.incomeCents, header: reportText('r.revenue-inflow', 'Revenue Inflow'), cell: info => <span className="font-mono text-[var(--pos)]">{formatCurrency(Number(info.getValue()), bookCurrency)}</span> },
    { id: 'expense', accessorFn: row => row.expenseCents, header: reportText('r.expense-outflow', 'Expense Outflow'), cell: info => <span className="font-mono text-[var(--neg)]">{formatCurrency(Number(info.getValue()), bookCurrency)}</span> },
    { id: 'net', accessorFn: row => row.netCents, header: reportText('r.net-financial-impact', 'Net Financial Impact'), cell: info => (
      <span className={`font-mono font-bold ${Number(info.getValue()) >= 0 ? 'text-[var(--pos)]' : 'text-[var(--neg)]'}`}>{formatCurrency(Number(info.getValue()), bookCurrency)}</span>
    ) },
  ];

  return (
    <div className="space-y-6 max-w-5xl mx-auto p-4 sm:p-6" id="tag-breakdown-report">
      <div className="flex items-center justify-between border-b border-[var(--line)] pb-4">
        <div>
          <h2 className="text-lg font-bold text-[var(--text)] flex items-center gap-2">
            <Tag className="w-5 h-5 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />
            {reportText('r.tag-analytical-dimension-breakdown', 'Tag & Analytical Dimension Breakdown')}
          </h2>
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-0.5">
            {reportText('r.aggregated-financials-across-multi-dimensional-t', 'Aggregated financials across multi-dimensional transaction and line item tags.')}
          </p>
        </div>
      </div>

      <RangeReportSourceNote source={source} testId="tag-breakdown-source" />

      <TanStackDataGrid
        caption={reportText('r.totals-by-tag', 'Totals by tag')}
        data={tagData}
        columns={columns}
        rowHeaderColumn="tag"
        pageSize={25}
        searchPlaceholder={reportText('r.search-tags', 'Search tags...')}
        searchLabel={t('tagBreakdownReportView.searchTags')}
        columnScope="report-tag-breakdown"
        columnLabel={t('tagBreakdownReportView.tagBreakdownColumns')}
        columnNames={[t('tagBreakdownReportView.tag'), t('tagBreakdownReportView.taggedItems'), t('tagBreakdownReportView.revenueInflow'), t('tagBreakdownReportView.expenseOutflow'), t('tagBreakdownReportView.netFinancialImpact')]}
        exportConfig={{
          filename: 'tag-breakdown.csv',
          label: reportText('r.export-csv', 'Export CSV'),
          headers: ['Tag', 'Tagged Items', 'Revenue Inflow', 'Expense Outflow', 'Net Financial Impact'],
          mapRow: row => [row.tag, row.count, moneyCell(row.incomeCents), moneyCell(row.expenseCents), moneyCell(row.netCents)],
        }}
        emptyState={<EmptyState title={reportText('r.no-tagged-transactions-in-this-period', 'No tagged transactions in this period')} description={reportText('r.try-a-wider-period-or-tag-some-transactions-firs', 'Try a wider period, or tag some transactions first.')} />}
        filteredEmptyState={<EmptyState title={reportText('r.no-tag-matches-your-search', 'No tag matches your search')} description={reportText('r.try-another-word', 'Try another word.')} />}
      />
    </div>
  );
};

export default TagBreakdownReportView;
