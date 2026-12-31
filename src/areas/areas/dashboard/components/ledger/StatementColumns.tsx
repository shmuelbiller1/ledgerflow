import { toast } from 'sonner';
import { useReportText } from '../reporting/useReportText';
import ExpandableSection from '../ui/ExpandableSection';
import { StatementChangeReview } from './StatementChangeReview';
import type { ReportLabelFilterValue } from '../../lib/reportLabelScope';
import ExportTemplateControls from '../reporting/ExportTemplateControls';
import { useReportDates } from '../reporting/useReportDates';
import { useId, useMemo, useState } from "react";
import type { ChartAccount, Transaction } from "../../types";
import { useAuthStore } from "../../stores/useAuthStore";
import { useStatementColumns } from "../../hooks/useStatementColumns";
import { STATEMENT_COLLECTIONS, useBrowserProvenance } from "../../hooks/useBrowserProvenance";
import { ReportProvenanceNote } from "../reporting/ReportProvenanceNote";
import { combineProvenance, provenanceFromResponse } from "../../lib/reportProvenance";
import {
  splitReportPeriods,
  statementFigures,
  statementRows,
  percentageOfTotal,
  reportVariance,
  reportPercent,
  statementColumnCsv,
} from "../../lib/reportColumns";
import type {
  ReportColumnMode,
  ReportPeriod,
  StatementData,
  StatementKind,
  StatementRow,
} from "../../lib/reportColumns";
import { isDebitNatureType } from "../../lib/accountUtils";
import type { ExplainRequest } from "../../lib/reportExplain";
import { downloadCsv, labelFilterCsvRows } from "../../lib/csvExport";
import { isPostable, isTransactionInDateRange } from "../../lib/txFilters";
import {
  ACCOUNT_GROUP_INDENT_PX,
  toggleAccountGroup,
  visibleGroupRows,
} from "../../lib/accountGroups";
import { movePeriod, readPeriodLayout, savePeriodLayout, validPeriodLayout, visiblePeriods, type ReportPeriodLayout } from "../../lib/reportPeriodLayout";
import { GroupedRowTable } from "../ui/RowTable";
import { AccountGroupToggle } from "./AccountGroupControls";
import { formatLabelExpression, singleLabelExpression } from "../../lib/labelExpression";
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

interface StatementColumnsProps {
  kind: StatementKind;
  title: string;
  accounts: ChartAccount[];
  transactions: Transaction[];
  startDate: string;
  endDate: string;
  compareStartDate?: string;
  compareEndDate?: string;
  compare: boolean;
  /** the heading of the comparison column (R-2: "Budget"); "Previous" when not given */
  compareLabel?: string;
  /** the figures beside the actual ones are a budget, not an earlier period: there are no entries to explain a change */
  comparesBudget?: boolean;
  labelFilter?: ReportLabelFilterValue;
  mode: ReportColumnMode;
  onModeChange: (mode: ReportColumnMode) => void;
  showPercent: boolean;
  onPercentChange: (show: boolean) => void;
  totalData: StatementData;
  previousTotalData: StatementData;
  totalAuthoritative: boolean;
  formatMoney: (cents: number) => string;
  sortBy?: "code" | "name" | "balance";
  sortDir?: "asc" | "desc";
  onSort: (field: "code" | "name" | "balance") => void;
  onDrillDown: (name: string, transactions: Transaction[], explain: ExplainRequest) => void;
}

export function StatementColumns(props: StatementColumnsProps) {
  const t = useArea(statementsWords);
  const {
    kind,
    title,
    accounts,
    transactions,
    startDate,
    endDate,
    compareStartDate,
    compareEndDate,
    compare,
    compareLabel = t('statementColumns.previous'),
    mode,
    onModeChange,
    showPercent,
    onPercentChange,
    totalData,
    previousTotalData,
    totalAuthoritative,
    formatMoney,
    sortBy,
    sortDir,
    onSort,
    onDrillDown,
  } = props;
  const reportDates = useReportDates();
  const reportText = useReportText();
  const currency = useBookCurrency();
  const workspaceDimensions = useAuthStore(state => state.getCurrentWorkspace()?.dimensions);
  const formId = useId();
  // K-14: a group starts open, so a report with groups shows every account it showed before.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const fiscalStart =
    useAuthStore(
      (state) => state.getCurrentWorkspace()?.fiscalYearStartMonth,
    ) || 1;
  const periods = useMemo(
    () => splitReportPeriods(startDate, endDate, mode, fiscalStart),
    [startDate, endDate, mode, fiscalStart],
  );
  const previousPeriods = useMemo(
    () =>
      compare && compareStartDate && compareEndDate
        ? splitReportPeriods(
            compareStartDate,
            compareEndDate,
            mode,
            fiscalStart,
          )
        : [],
    [compare, compareStartDate, compareEndDate, mode, fiscalStart],
  );
  // RCC-1: the server's columns follow the same label filter as the transactions passed in (and as the total)
  const labelsText = useMemo(() => {
    const expr = singleLabelExpression(props.labelFilter);
    return expr ? formatLabelExpression(expr) : "";
  }, [props.labelFilter]);
  const report = useStatementColumns(
    kind,
    accounts,
    transactions,
    periods,
    previousPeriods,
    mode !== "total",
    currency,
    labelsText,
  );
  const columns = useMemo(
    () =>
      mode === "total"
        ? report.columns.map((column) => ({
            ...column,
            data: totalData,
            previousData: compare ? previousTotalData : undefined,
          }))
        : report.columns,
    [mode, report.columns, totalData, previousTotalData, compare],
  );
  const userId = useAuthStore(state => state.user?.uid || 'guest');
  const workspaceId = useAuthStore(state => state.currentWorkspaceId || 'sample');
  const layoutKey = JSON.stringify(['lf_report_periods_v1', userId, workspaceId, kind, mode, periods.map(period => period.id)]);
  const [choice, setChoice] = useState<{ key: string; layout: ReportPeriodLayout } | null>(null);
  const ids = columns.map(column => column.period.id);
  const layout = choice?.key === layoutKey ? validPeriodLayout(choice.layout, ids) : readPeriodLayout(layoutKey, ids);
  const displayedColumns = visiblePeriods(columns, layout);
  const updateLayout = (next: ReportPeriodLayout) => {
    setChoice({ key: layoutKey, layout: next });
    savePeriodLayout(layoutKey, next);
  };
  const active = mode !== "total" || showPercent || compare;
  const rows = useMemo(
    () =>
      columns[0] && report.columns[0]
        ? statementRows(
            accounts,
            report.columns[0].data,
            sortBy,
            sortDir,
            statementFigures(columns[0].data, accounts),
          )
        : [],
    [accounts, columns, report.columns, sortBy, sortDir],
  );
  const visibleRows = useMemo(
    () => visibleGroupRows(rows, collapsedGroups),
    [rows, collapsedGroups],
  );
  const figures = displayedColumns.map((column) => ({
    period: column.period,
    current: statementFigures(column.data, accounts),
    previous: column.previousData
      ? statementFigures(column.previousData, accounts)
      : undefined,
  }));
  const complete = mode === "total" ? totalAuthoritative : report.authoritative;
  // AUD-10: the period columns' provenance; the total column is the statement's own (its note)
  const browserFigures = useBrowserProvenance(STATEMENT_COLLECTIONS, report.incomplete);
  const truncated = browserFigures.completeness !== "complete";
  const provenance =
    mode === "total"
      ? null
      : report.authoritative
        ? combineProvenance(columns.map((column) => provenanceFromResponse(column.data)))
        : report.loading && !truncated
          ? null
          : browserFigures;
  const drillDown = (row: StatementRow & { accountId: string }, period: ReportPeriod, amount: number) =>
    onDrillDown(
      // H-8: the drill-down sentence names the period for a reader; the filter below keeps ISO
      `${row.label} · ${reportDates.periodText(period.startDate, period.endDate)}`,
      transactions.filter(
        (transaction) =>
          isPostable(transaction) &&
          isTransactionInDateRange(
            transaction,
            kind === "pl" ? period.startDate : undefined,
            period.endDate,
          ) &&
          transaction.lines?.some((line) => line.accountId === row.accountId),
      ),
      // the lines of this account in this period and under this filter, adding up to the figure clicked
      {
        accountIds: [row.accountId],
        startDate: kind === "pl" ? period.startDate : undefined,
        endDate: period.endDate,
        expectedCents: amount,
        sign: isDebitNatureType(accounts.find((account) => account.id === row.accountId)?.type) ? 1 : -1,
        ...(props.labelFilter ? { labelFilter: props.labelFilter } : {}),
      },
    );
  const exportCsv = () => {
    try {
      const csv = statementColumnCsv(visibleRows, displayedColumns, showPercent, compare, accounts, compareLabel, currency);
      // RCC-1: the columns follow the label filter, and the file says so (never read as the whole company's)
      downloadCsv(
        `${kind === "pl" ? "Profit_and_Loss" : "Balance_Sheet"}_${startDate}_${endDate}_${mode}.csv`,
        csv.headers, [...csv.rows, ...labelFilterCsvRows(csv.headers.length, props.labelFilter, workspaceDimensions || [])],
      );
    } catch {
      toast.error(reportText('r.report-csv-unavailable', 'CSV could not be created. Check the book currency and report amounts.'));
    }
  };
  const cellsPerColumn = 1 + (showPercent ? 1 : 0) + (compare ? 3 : 0);
  return (
    <section className="space-y-3" aria-label={t('statementColumns.columns', { title })}>
      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
        <label
          htmlFor={`${formId}-mode`}
          className="flex items-center gap-2 text-sm font-semibold"
        >
          {t('statementColumns.columns2')}
          <select
            id={`${formId}-mode`}
            value={mode}
            onChange={(event) =>
              onModeChange(event.target.value as ReportColumnMode)
            }
            className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3"
          >
            <option value="total">{t('statementColumns.total')}</option>
            <option value="months">{t('statementColumns.months')}</option>
            <option value="quarters">{t('statementColumns.quarters')}</option>
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showPercent}
            onChange={(event) => onPercentChange(event.target.checked)}
          />
          {t('statementColumns.total2')}
        </label>
        <button
          type="button"
          onClick={exportCsv}
          disabled={
            columns.length === 0 || report.loading || (truncated && !complete) || Boolean(report.refusal)
          }
          className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50"
        >
          {t('statementColumns.exportColumnsCsv')}
        </button>
      </div>
      {active && columns.length > 0 && <ExportTemplateControls report={`statement:${kind}:${mode}`} columns={columns.map(column=>`${column.period.id}|${column.period.label}|percent:${showPercent}|compare:${compare}`)} layout={{order:layout.order.map(id=>String(ids.indexOf(id))),hidden:layout.hidden.map(id=>String(ids.indexOf(id)))}} onUse={next=>updateLayout({order:next.order.map(index=>ids[Number(index)]),hidden:next.hidden.map(index=>ids[Number(index)])})} />}
      {active && columns.length > 1 && <ExpandableSection printHide className="text-sm" title={t('statementColumns.chooseOrderPeriods')}>
        <p className="text-sm">{t('statementColumns.amountsPercentagesComparisonsTotalsCsv')}</p>
        <fieldset className="space-y-2">
          <legend className="sr-only">{t('statementColumns.visibleReportPeriods')}</legend>
          {layout.order.map((id, index) => {
            const period = columns.find(column => column.period.id === id)!.period;
            const hidden = layout.hidden.includes(id);
            return <div key={id} className="flex flex-wrap items-center gap-2">
              <label className="min-h-11 flex items-center gap-2"><input type="checkbox" checked={!hidden}
                disabled={!hidden && displayedColumns.length === 1}
                onChange={() => updateLayout({ ...layout, hidden: hidden ? layout.hidden.filter(value => value !== id) : [...layout.hidden, id] })} />{period.label}</label>
              <button type="button" className="min-h-11 px-3 border rounded" aria-label={t('statementColumns.moveEarlier', { label: period.label })} disabled={index === 0} onClick={() => updateLayout(movePeriod(layout, id, -1))}>{t('statementColumns.earlier')}</button>
              <button type="button" className="min-h-11 px-3 border rounded" aria-label={t('statementColumns.moveLater', { label: period.label })} disabled={index === layout.order.length - 1} onClick={() => updateLayout(movePeriod(layout, id, 1))}>{t('statementColumns.later')}</button>
            </div>;
          })}
          <button type="button" className="min-h-11 px-3 border rounded" onClick={() => updateLayout(validPeriodLayout(null, ids))}>{t('statementColumns.resetPeriodColumns')}</button>
        </fieldset>
      </ExpandableSection>}
      {active && report.refusal && <p role="alert" data-testid="statement-columns-refusal" className="text-sm">{report.refusal}</p>}
      {active && !report.refusal && (
        <>
          <p className="text-xs text-[var(--muted)]">
            {/* H-8 (AI #10): the reader's date format, not the stored ISO string */}
            {reportDates.periodText(startDate, endDate)} ·{" "}
            {kind === "bs" ? `${t('statementColumns.closingBalancesEachPeriodEnd')} ` : `${t('statementColumns.activityInsideEachPeriod')} `}{kind === "pl" ? t('statementColumns.income') : t('statementColumns.totalAssets')}
          </p>
          {report.loading && (
            <p role="status" className="text-sm">
              {t('statementColumns.loadingFullPeriodReports')}
            </p>
          )}
          <ReportProvenanceNote provenance={provenance} />
          {truncated && !complete && (
            <p role="status" className="text-sm">
              {t('statementColumns.csvExportAvailableAfterFull')}
            </p>
          )}
          {compare && previousPeriods.length !== periods.length && (
            <p role="status" className="text-sm">
              {t('statementColumns.comparisonHasDifferentNumberPeriods')}
            </p>
          )}
          <div role="region" aria-label={t('statementColumns.periodTable', { title })} tabIndex={0} className="max-w-full overflow-x-auto rounded-xl border border-[var(--line)]">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
            <GroupedRowTable
              caption={<>{showPercent ? compare ? t('statementColumns.percentagesComparisonVariance', { title, mode }) : t('statementColumns.percentagesAmounts', { title, mode }) : compare ? t('statementColumns.comparisonVariance', { title, mode }) : t('statementColumns.amounts', { title, mode })}</>}
              captionClassName="sr-only"
              tableClassName="w-full border-collapse text-sm tabular-nums"
              headClassName="bg-[var(--ink)]"
              head={[
                { cells: [
                  { scope: 'col', rowSpan: 2, className: "p-3 text-start", content: (
                    <button type="button" onClick={() => onSort("name")} className="min-h-11" aria-label={t('statementColumns.sortAccountsName')}>{t('statementColumns.account')}</button>
                  ) },
                  { scope: 'col', rowSpan: 2, className: "p-3 text-start", content: (
                    <button type="button" onClick={() => onSort("code")} className="min-h-11" aria-label={t('statementColumns.sortAccountsCode')}>{t('balanceSheetView.code')}</button>
                  ) },
                  ...displayedColumns.map(column => ({ key: column.period.id, scope: 'colgroup' as const, colSpan: cellsPerColumn, className: "p-3 text-center whitespace-nowrap", content: (<>
                    {column.period.label}
                    <span className="block text-xs font-normal">
                      {/* H-8: the column headings write the reader's layout too */}
                      {kind === "bs" ? reportDates.dateText(column.period.endDate) : reportDates.periodText(column.period.startDate, column.period.endDate)}
                    </span>
                    {compare && column.previousPeriod && (
                      <span className="block text-xs font-normal">
                        {t('statementColumns.vs', { date: kind === "bs" ? reportDates.dateText(column.previousPeriod.endDate) : reportDates.periodText(column.previousPeriod.startDate, column.previousPeriod.endDate) })}
                      </span>
                    )}
                  </>) })),
                ] },
                { cells: displayedColumns.flatMap(column => [
                  { key: `${column.period.id}-amount`, scope: 'col' as const, className: "p-3 text-right", content: column.period.id === columns[0]?.period.id ? (
                    <button type="button" onClick={() => onSort("balance")} className="min-h-11" aria-label={t('statementColumns.sortAccountsFirstPeriodAmount')}>{t('statementColumns.amount')}</button>
                  ) : t('statementColumns.amount') },
                  showPercent && { key: `${column.period.id}-percent`, scope: 'col' as const, className: "p-3 text-right whitespace-nowrap", content: t('statementColumns.total2') },
                  compare && [
                    { key: `${column.period.id}-previous`, scope: 'col' as const, className: "p-3 text-right", content: compareLabel },
                    { key: `${column.period.id}-variance`, scope: 'col' as const, className: "p-3 text-right", content: t('balanceSheetView.variance') },
                    { key: `${column.period.id}-variance-percent`, scope: 'col' as const, className: "p-3 text-right whitespace-nowrap", content: t('balanceSheetView.variance2') },
                  ],
                ]) },
              ]}
              groups={[{ rows: visibleRows.map(row => {
                // K-14: the group a row can hide, when it is a parent account
                const groupId = row.group ? row.accountId : undefined;
                return { key: row.id, className: `border-t border-[var(--line)] ${row.total || row.heading ? "font-semibold bg-[var(--ink)]" : ""} ${row.subtotal ? "font-semibold" : ""}`, cells: [
                  { scope: 'row', className: "p-3 text-start whitespace-nowrap", content: (
                    <span className="inline-flex items-center gap-1" style={{ paddingInlineStart: `${(row.depth || 0) * ACCOUNT_GROUP_INDENT_PX}px` }}>
                      {groupId ? (
                        <AccountGroupToggle label={row.label} expanded={!collapsedGroups.has(groupId)} onToggle={() => setCollapsedGroups((collapsed) => toggleAccountGroup(collapsed, groupId))} />
                      ) : null}
                      {row.label}
                    </span>
                  ) },
                  { className: "p-3", content: row.code },
                  ...figures.flatMap(column => {
                    const amount = column.current.values[row.id] || 0;
                    const previous = column.previous?.values[row.id] || 0;
                    const variance = column.previous ? reportVariance(amount, previous) : null;
                    return [
                      { key: column.period.id, className: "p-3 text-right whitespace-nowrap", content: (
                        <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{!row.heading &&
                          (row.accountId ? (
                            <button type="button" onClick={() => drillDown({ ...row, accountId: row.accountId! }, column.period, amount)} className="min-h-11 underline decoration-dotted" aria-label={t('statementColumns.openLedger', { label: row.label, label2: column.period.label })}>
                              <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatMoney(amount)}</bdi>
                            </button>
                          ) : (
                            formatMoney(amount)
                          ))}</bdi>
                      ) },
                      showPercent && { key: `${column.period.id}-percent`, className: "p-3 text-right whitespace-nowrap", content: !row.heading && reportPercent(percentageOfTotal(amount, column.current.denominator)) },
                      compare && [
                        { key: `${column.period.id}-previous`, className: "p-3 text-right whitespace-nowrap", content: <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{!row.heading && (column.previous ? formatMoney(previous) : "—")}</bdi> },
                        { key: `${column.period.id}-variance`, className: "p-3 text-right whitespace-nowrap", content: <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{!row.heading && (variance ? formatMoney(variance.amount) : "—")}</bdi> },
                        { key: `${column.period.id}-variance-percent`, className: "p-3 text-right whitespace-nowrap", content: !row.heading && reportPercent(variance?.percent ?? null) },
                      ],
                    ];
                  }),
                ] };
              }) }]}
            />
          </div>
          {mode === 'total' && compare && !props.comparesBudget && columns[0]?.previousData && columns[0].previousPeriod && (
            <StatementChangeReview key={JSON.stringify([userId, workspaceId, periods, previousPeriods, props.labelFilter])}
              column={columns[0]} chartSections={report.columns[0].data} rows={rows} accounts={accounts} transactions={transactions}
              formatMoney={formatMoney} labelFilter={props.labelFilter} />
          )}
        </>
      )}
    </section>
  );
}
