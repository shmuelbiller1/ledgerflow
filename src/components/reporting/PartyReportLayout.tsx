import { ClearSearchButton } from '../ui/ClearSearchButton';
import { RowTable } from '../ui/RowTable';
import React from 'react';
import { Download, Search, LucideIcon } from 'lucide-react';
import { formatCurrency } from '../../lib/utils';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { usePagedRows } from '../../hooks/usePagedRows';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import type { LedgerKey } from '../../lib/ledgerCollections';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

export interface ColumnDef<T> {
  key: string;
  header: string;
  align?: 'left' | 'right' | 'center';
  className?: string;
  render?: (item: T) => React.ReactNode;
}

export interface PartyReportLayoutProps<T> {
  title: string;
  description: string;
  icon: LucideIcon;
  totalLabel: string;
  totalAmountCents: number;
  currency?: string;
  /** shown instead of the amount when the total is not known (never a made-up 0) */
  totalDisplay?: string;
  secondaryTotalLabel?: string;
  secondaryTotalCents?: number;
  exportFilename: string;
  onExportCSV: () => void;
  /** A provisional or unavailable report must not export an apparently complete file. */
  exportDisabled?: boolean;
  searchTerm: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  asOfDate?: string;
  onAsOfDateChange?: (val: string) => void;
  startDate?: string;
  endDate?: string;
  onStartDateChange?: (val: string) => void;
  onEndDateChange?: (val: string) => void;
  columns: ColumnDef<T>[];
  data: T[];
  emptyMessage?: string;
  getRowId?: (item: T, index: number) => string;
  /** Columns (cents) to total in a footer row over the rows shown, e.g. ['balanceCents'] (I-14) */
  sumKeys?: Array<keyof T & string>;
  /**
   * R-11 / #926: the lists this report reads that can be capped in this browser. When one was
   * capped the report says so above the table, so a short list is not read as the whole ledger.
   */
  cappedCollections?: readonly LedgerKey[];
  /** what those lists make, e.g. "this balance summary" (only used with `cappedCollections`) */
  cappedWhat?: string;
  /** the id the capped note is found by in tests, e.g. "customer-balance-summary-capped" */
  cappedTestId?: string;
}

export function PartyReportLayout<T>({
  title,
  description,
  icon: Icon,
  totalLabel,
  totalAmountCents,
  currency,
  totalDisplay,
  secondaryTotalLabel,
  secondaryTotalCents,
  onExportCSV,
  exportDisabled = false,
  searchTerm,
  onSearchChange,
  searchPlaceholder = reportingWords.t('partyReportLayout.search'),
  asOfDate,
  onAsOfDateChange,
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  columns,
  data,
  emptyMessage = reportingWords.t('partyReportLayout.noRecordsFoundMatchingCriteria'),
  getRowId = (_, i) => String(i),
  sumKeys = [],
  cappedCollections,
  cappedWhat = reportingWords.t('partyReportLayout.report'),
  cappedTestId = 'party-report-capped',
}: PartyReportLayoutProps<T>) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  // the header cards and the footer must read in the same currency as the cells. A caller that passes
  // `currency` is followed; one that does not (Journal Sheet, Depreciation Ledger, Budget vs Actual) falls
  // back to the book currency, never to a hardcoded USD (R-11 / #926 family).
  const bookCurrency = useBookCurrency();
  const moneyCurrency = currency || bookCurrency;
  // R-5: a year of rows draws its first page at once; the footer totals and the export keep every row
  const paged = usePagedRows(data, `${startDate || ''}|${endDate || ''}|${asOfDate || ''}|${searchTerm || ''}`);
  return (
    <div className="space-y-6 max-w-6xl mx-auto p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--line)] pb-5">
        <div>
          <h2 className="text-xl font-bold text-[var(--text)] flex items-center gap-2.5">
            <Icon className="w-5 h-5 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />
            {title}
          </h2>
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-1 max-w-2xl">
            {description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="text-right bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] px-4 py-2 rounded-xl">
            <div className="text-xs uppercase font-bold tracking-wider text-[var(--muted)] dark:text-[var(--faint)]">
              {totalLabel}
            </div>
            <div className="text-base font-mono font-bold text-[var(--text)]">
              {totalDisplay ?? formatCurrency(totalAmountCents, moneyCurrency)}
            </div>
          </div>

          {secondaryTotalLabel && secondaryTotalCents !== undefined && (
            <div className="text-right bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] px-4 py-2 rounded-xl">
              <div className="text-xs uppercase font-bold tracking-wider text-[var(--muted)] dark:text-[var(--faint)]">
                {secondaryTotalLabel}
              </div>
              <div className="text-base font-mono font-bold text-[var(--pos)] dark:text-[var(--pos)]">
                {formatCurrency(secondaryTotalCents, moneyCurrency)}
              </div>
            </div>
          )}

          <button
            onClick={onExportCSV}
            disabled={exportDisabled}
            className="px-3.5 py-2 bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] font-medium rounded-xl flex items-center gap-2 text-xs shadow-sm transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download aria-hidden="true" className="w-3.5 h-3.5" />
            {reportText('r.export-csv', 'Export CSV')}
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search aria-hidden="true" className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--faint)]" />
          <input aria-label={searchPlaceholder || reportText('r.search-report', 'Search report')}
            type="text"
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            className="input-field w-full pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] placeholder:text-[var(--faint)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
          />
        </div>

        {onAsOfDateChange && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-[var(--muted)] text-xs font-semibold uppercase">{reportText('r.as-of-date-2', 'As of Date:')}</span>
            <input aria-label={reportText('r.as-of-date-3', 'As of Date')}
              type="date"
              value={asOfDate || ''}
              onChange={(e) => onAsOfDateChange(e.target.value)}
              className="input-field px-2.5 py-1 text-xs bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            />
          </div>
        )}

        {onStartDateChange && onEndDateChange && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-2">
              <span className="text-[var(--muted)] text-xs font-semibold uppercase">{reportText('r.from-4', 'From:')}</span>
              <input aria-label={reportText('r.from-date', 'From date')}
                type="date"
                value={startDate || ''}
                onChange={(e) => onStartDateChange(e.target.value)}
                className="input-field px-2.5 py-1 text-xs bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </label>
            <label className="inline-flex items-center gap-2">
              <span className="text-[var(--muted)] text-xs font-semibold uppercase">{reportText('r.to-4', 'To:')}</span>
              <input aria-label={reportText('r.to-date', 'To date')}
                type="date"
                value={endDate || ''}
                onChange={(e) => onEndDateChange(e.target.value)}
                className="input-field px-2.5 py-1 text-xs bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </label>
          </div>
        )}
      </div>

      {cappedCollections && cappedCollections.length > 0 && (
        <CappedCollectionsNote testId={cappedTestId} keys={cappedCollections} what={cappedWhat} />
      )}

      {/* Report Table */}
      <div className="bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-xl overflow-hidden shadow-xs">
        {/* the table scrolls inside its box so the header (and totals) stay in view (I-14) */}
        <div role="region" aria-label={reportText('r.scrollable-party-report', 'Scrollable party report')} tabIndex={0} className="overflow-auto max-h-[70vh] print:max-h-none print:overflow-visible">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
          <RowTable
            windowed /* D-61: long list, drawn near the screen only */
caption={title}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs"}
headRowClassName={"sticky top-0 z-10 bg-[var(--surface)] dark:bg-[var(--surface)] border-b border-[var(--line)] text-[var(--muted)] font-semibold uppercase tracking-wider text-xs"}
bodyClassName={"divide-y divide-[var(--line)] dark:divide-[var(--line)]"}
rows={paged.visible.map((item, index) => { const rowKey = getRowId(item, index);
return { item, index, rowKey }; })}
rowKey={({ rowKey }) => rowKey}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"hover:bg-[var(--surface)]/60 dark:hover:bg-[var(--surface)]/40 transition-colors"}
emptyRow={<tr>
                  <td colSpan={columns.length} className="text-center py-10 text-[var(--faint)] text-xs">
                    {emptyMessage}
                    {searchTerm.trim() && <ClearSearchButton onClear={() => onSearchChange('')} />}
                  </td>
                </tr>}
footerClassName={"sticky bottom-0 bg-[var(--surface)] dark:bg-[var(--surface)] border-t-2 border-[var(--line)] dark:border-[var(--line)] font-bold text-[var(--text)]"}
footer={sumKeys.length > 0 && data.length > 0 && <><tr>
                  {columns.map((col, i) => (
                    <td key={col.key} className={`px-4 py-3 ${col.align === 'right' ? 'text-right font-mono' : col.align === 'center' ? 'text-center' : 'text-left'}`}>
                      {(sumKeys as string[]).includes(col.key)
                        ? formatCurrency(data.reduce((sum, item) => sum + (Number((item as Record<string, unknown>)[col.key]) || 0), 0), moneyCurrency)
                        : i === 0 ? fill(reportText('r.total-0', 'Total ({0})'), { 0: data.length }) : ''}
                    </td>
                  ))}
                </tr></>}
columns={[
...(columns.map((col) => ({key: col.key, header: col.header, headClassName: `px-4 py-3 ${
                      col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left'
                    } ${col.className || ''}`, className: `px-4 py-3 ${
                            col.align === 'right'
                              ? 'text-right font-mono'
                              : col.align === 'center'
                              ? 'text-center'
                              : 'text-left'
                          } ${col.className || ''}`, cell: ({ item }: { item: T }) => (col.render ? col.render(item) : String((item as Record<string, unknown>)[col.key] ?? '')) })))
]}
/>
          <ShowMoreRows shown={paged.visible.length} total={paged.total} noun={t('partyReportLayout.rows')} onMore={paged.more} onAll={paged.all} />
        </div>
      </div>
    </div>
  );
}

export { RegisteredReportView } from './RegisteredReportView';

