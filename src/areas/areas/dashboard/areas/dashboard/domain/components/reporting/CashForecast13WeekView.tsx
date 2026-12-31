
import React, { useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import {
  CASH_FORECAST_CSV_HEADERS, DEFAULT_FORECAST_WEEKS, cashForecast13Week, cashForecastCsvRows, owedByDay, openCreditForecast, recurringDirection,
  type CashForecastReport, type ForecastRecurringRule,
} from '../../lib/cashForecast13Week';
import { formatCurrency, getLocalDateISO, readAmountCents, formatDate } from '../../lib/utils';
import { downloadCsv } from '../../lib/csvExport';
import ReportTableScroll from './ReportTableScroll';
import { MoneyCalendar } from '../../areas/reports/ui/MoneyCalendar';
import { useKeptState } from '../../hooks/useKeptState';
import { useBooksCash } from '../../areas/reports/ui/useBooksCash';
import { formatDecimal } from '../../lib/moneyFormat';
import { RowTable } from '../ui/RowTable';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const field = 'min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]';
const MAX_LINE_ROWS = 200;

function centsFromText(value: string, currency?: string): number | undefined {
  // MU-01: the typed amount is read in the currency's own minor units, not a fixed ×100.
  return readAmountCents(value, { currency }) ?? undefined;
}

/**
 * A-186: the next 13 weeks of money already promised in the workspace — open invoices, open bills
 * and recurring rules — week by week. Read-only; nothing is posted and no rate is guessed.
 */
export default function CashForecast13WeekView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const invoices = useLedgerStore(state => state.invoices);
  const bills = useLedgerStore(state => state.bills);
  const recurring = useLedgerStore(state => state.recurring);
  const creditNotes = useLedgerStore(state => state.creditNotes);
  const vendorCredits = useLedgerStore(state => state.vendorCredits);
  const accounts = useLedgerStore(state => state.accounts);
  const truncated = useLedgerStore(state => state.truncatedCollections);
  const failed = useDataNeedsStore(state => state.failed);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const { loading } = useLedgerCollections('invoices', 'bills', 'creditNotes', 'vendorCredits', 'recurring');
  const [asOf, setAsOf] = useState(getLocalDateISO());
  const [typedCash, setTypedCash] = useState<string | null>(null);
  const homeCurrency = workspace?.currency || openBooksCurrency();
  // what the books hold in the bank and in cash that day, until somebody types what the bank says
  const booksCash = useBooksCash(asOf, workspaceId, homeCurrency);
  const openingCashText = typedCash ?? (booksCash.cents === null ? '' : formatDecimal(booksCash.cents, homeCurrency));

  const openingCashCents = centsFromText(openingCashText, homeCurrency);
  const validDay = /^\d{4}-\d{2}-\d{2}$/.test(asOf);

  const report = useMemo(() => {
    if (!validDay || openingCashCents === undefined) return null;
    const inWorkspace = <T extends { workspaceId?: string }>(row: T) => !workspaceId || row.workspaceId === workspaceId;
    const accountsById = new Map(accounts.map(account => [account.id, account]));
    const rules: ForecastRecurringRule[] = recurring.filter(inWorkspace).map(rule => ({
      id: rule.id,
      label: rule.description || rule.payee || reportText('r.recurring-entry', 'Recurring entry'),
      amountCents: rule.amountCents,
      frequency: rule.frequency,
      nextOccurrence: rule.nextOccurrence,
      anchorDay: rule.anchorDay,
      endDate: rule.endDate,
      isActive: rule.isActive,
      status: rule.status,
      ...{ direction: recurringDirection(rule, accountsById) },
    }));
    return cashForecast13Week({
      asOf,
      homeCurrency,
      openingCashCents,
      weeks: DEFAULT_FORECAST_WEEKS,
      invoices: invoices.filter(inWorkspace).flatMap(invoice => owedByDay(invoice, invoice.number || invoice.customerName || t('partyTransactionsShared.type.Invoice'))),
      bills: bills.filter(inWorkspace).flatMap(bill => owedByDay(bill, bill.number || bill.vendorName || t('partyTransactionsShared.type.Bill'))),
      creditNotes: creditNotes.filter(inWorkspace).flatMap(cn => openCreditForecast(cn, cn.number || cn.customerName || t('partyTransactionsShared.type.CreditNote'))),
      vendorCredits: vendorCredits.filter(inWorkspace).flatMap(vc => openCreditForecast(vc, vc.number || vc.vendorName || t('partyTransactionsShared.type.VendorCredit'))),
      recurring: rules,
    });
  }, [invoices, bills, creditNotes, vendorCredits, recurring, accounts, workspaceId, homeCurrency, asOf, openingCashCents, validDay, reportText, t]);

  const partial = Boolean(truncated.invoices || failed.invoices || truncated.bills || failed.bills || truncated.creditNotes || failed.creditNotes || truncated.vendorCredits || failed.vendorCredits || truncated.recurring || failed.recurring);
  return <CashForecast13WeekPanel
    report={report}
    currency={homeCurrency}
    asOf={asOf}
    onAsOfChange={setAsOf}
    openingCashText={openingCashText}
    onOpeningCashChange={setTypedCash}
    cashFromBooks={typedCash === null}
    cashUnknown={typedCash === null && booksCash.cents === null && !booksCash.loading}
    loading={loading || (typedCash === null && booksCash.loading)}
    partial={partial}
    validDay={validDay}
    openingCashValid={openingCashCents !== undefined || typedCash === null}
  />;
}

export function CashForecast13WeekPanel({ report, currency = openBooksCurrency(), asOf, onAsOfChange, openingCashText = '0', onOpeningCashChange, cashFromBooks = false, cashUnknown = false, loading = false, partial = false, validDay = true, openingCashValid = true }: {
  report: CashForecastReport | null;
  currency?: string;
  asOf: string;
  onAsOfChange: (value: string) => void;
  openingCashText?: string;
  onOpeningCashChange: (value: string) => void;
  cashFromBooks?: boolean;
  /** some entries are missing here, so the cash of the books is not known: it has to be typed */
  cashUnknown?: boolean;
  loading?: boolean;
  partial?: boolean;
  validDay?: boolean;
  openingCashValid?: boolean;
}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const [layout, setLayout] = useKeptState<'weeks' | 'month'>('cash-forecast:layout', 'weeks');
  const lines = report ? report.weeks.flatMap(week => week.lines.map(line => ({ ...line, week: week.index }))) : [];
  return <section aria-label={reportText('r.13-week-cash-forecast', '13-week cash forecast')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.13-week-cash-forecast', '13-week cash forecast')}</h2>
    <p className="text-sm text-[var(--muted)]">
      {reportText('r.open-invoices-on-their-own-due-dates-open-bills', 'Open invoices on their own due dates, open bills on theirs, open customer credit notes and vendor credits on theirs and the recurring rules you already recorded, added up week by week from the assessment day. This is arithmetic on what is recorded, not a prediction: it assumes every customer pays on the due date, no new work is won, no payment history or seasonality is modelled, and a document in another currency is counted instead of converted at an invented rate. Nothing here is posted and no bill or invoice is changed.')}
    </p>

    {loading && <p role="status">{reportText('r.loading-invoices-bills-and-recurring-rules', 'Loading invoices, bills, credit notes, vendor credits and recurring rules…')}</p>}
    {partial && <p role="alert">{reportText('r.a-loaded-list-is-capped-or-failed-the-weeks-and', 'A loaded list is capped or failed. The weeks and the export are provisional until every list is complete.')}</p>}
    {!validDay && <p role="alert">{reportText('r.choose-a-real-assessment-day-yyyy-mm-dd-to-see-t', 'Choose a real assessment day (YYYY-MM-DD) to see the forecast.')}</p>}
    {cashUnknown && <p role="alert">{t('moneyCalendar.cashUnknown')}</p>}
    {!openingCashValid && <p role="alert">{reportText('r.the-starting-cash-amount-is-not-a-number-type-an', 'The starting cash amount is not a number; type an amount like 12500.00.')}</p>}

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      <label className="flex flex-col gap-1 text-sm">{reportText('r.assessment-day', 'Assessment day')}
        <input type="date" aria-label={reportText('r.assessment-day', 'Assessment day')} className={['input-field', field].filter(Boolean).join(' ')} value={asOf} onChange={event => onAsOfChange(event.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">{reportText('r.cash-and-bank-today', 'Cash and bank today (')}{currency})
        <input aria-label={fill(reportText('r.cash-today-currency', 'Cash and bank today ({currency})'), { currency })} className={['input-field', field].filter(Boolean).join(' ')} inputMode="decimal" value={openingCashText} onChange={event => onOpeningCashChange(event.target.value)} placeholder={`${formatDecimal(0, currency)} ${currency}`} />
      </label>
      {report && <div role="group" aria-label={t('moneyCalendar.show')} className="flex gap-2">
        <button type="button" aria-pressed={layout === 'weeks'} onClick={() => setLayout('weeks')} className="option-state btn-quiet">{t('moneyCalendar.weeks')}</button>
        <button type="button" aria-pressed={layout === 'month'} onClick={() => setLayout('month')} className="option-state btn-quiet">{t('moneyCalendar.month')}</button>
      </div>}
      <button type="button" className="btn-tonal" disabled={!report || loading || partial} aria-busy={loading}
        onClick={() => report && downloadCsv('cash-forecast-13-week', CASH_FORECAST_CSV_HEADERS, cashForecastCsvRows(report))}>{loading ? reportText('r.loading', 'Loading…') : reportText('r.export-csv', 'Export CSV')}</button>
    </div>

    {cashFromBooks && report && <p className="text-sm text-[var(--muted)]">{t('moneyCalendar.cashFromBooks')}</p>}
    {report && <>
      <p className="text-sm">
        <b>{reportText('r.expected-in', 'Expected in:')}</b> {formatCurrency(report.totalInflowCents, currency)} · <b>{reportText('r.expected-out', 'Expected out:')}</b> {formatCurrency(report.totalOutflowCents, currency)} ·
        {' '}<b>{reportText('r.net-2', 'Net:')}</b> {formatCurrency(report.totalInflowCents - report.totalOutflowCents, currency)}
      </p>
      {(report.overdueInflowCents > 0 || report.overdueOutflowCents > 0) && <p role="alert">
        {reportText('r.already-past-its-due-date-on-the-assessment-day', 'Already past its due date on the assessment day and placed in week 1:')} {formatCurrency(report.overdueInflowCents, currency)} {reportText('r.to-come-in', 'to come in,')}
        {' '}{formatCurrency(report.overdueOutflowCents, currency)} {reportText('r.to-go-out', 'to go out.')}
      </p>}
      {(report.skippedOtherCurrency > 0 || report.undated > 0 || report.beyondHorizonCents.documents > 0 || report.unclassifiedRecurring > 0 || report.inactiveRecurring > 0) && <p className="text-sm text-[var(--muted)]">
        {reportText('r.not-in-the-weeks', 'Not in the weeks:')} {report.skippedOtherCurrency} {reportText('r.document-s-in-another-currency-never-converted', 'document(s) in another currency (never converted),')} {report.undated} {reportText('r.without-a-readable-date', 'without a readable date,')} {report.beyondHorizonCents.documents} {reportText('r.after-the-forecast-ends', 'after the forecast ends')}
        {report.beyondHorizonCents.documents > 0 ? ` ${fill(reportText('r.in-out-amounts', '({in} in / {out} out)'), { in: formatCurrency(report.beyondHorizonCents.inflowCents, currency), out: formatCurrency(report.beyondHorizonCents.outflowCents, currency) })}` : ''}
        {', '}{report.unclassifiedRecurring} {reportText('r.recurring-rule-s-whose-accounts-do-not-say-wheth', 'recurring rule(s) whose accounts do not say whether money comes in or goes out, and')} {report.inactiveRecurring} {reportText('r.paused-or-finished-rule-s', 'paused or finished rule(s).')}
      </p>}

      {layout === 'month' ? <MoneyCalendar report={report} currency={currency} /> : <>
      <ReportTableScroll nameFromCaption allowDisplayedExport={false}>
        <RowTable
          caption={
            <>
              {reportText('r.thirteen-weeks-from', 'Thirteen weeks from')} {formatDate(asOf)}
              {reportText('r.expected-money-in-expected-money-out-and-the-pro', ': expected money in, expected money out and the projected balance')}
            </>
          }
          captionClassName="text-left font-semibold text-[var(--text)] pb-1"
          tableClassName="w-full text-sm"
          headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
          bodyClassName=""
          rowClassName="border-b border-[var(--line)]/50"
          rows={report.weeks}
          rowKey={(week) => week.startDate}
          columns={[
            {
              header: reportText('r.week', 'Week'),
              headClassName: 'text-left py-1 px-2', className: 'text-left font-normal py-1 px-2',
              cell: (week) => (
                <>
                  {reportText('r.week', 'Week')} {week.index}
                </>
              ),
            },
            { header: reportText('r.start', 'Start'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2 tabular-nums', cell: (week) => formatDate(week.startDate) },
            { header: reportText('r.end', 'End'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2 tabular-nums', cell: (week) => formatDate(week.endDate) },
            {
              header: reportText('r.expected-in-2', 'Expected in'),
              headClassName: 'text-left py-1 px-2', className: 'py-1 px-2 tabular-nums whitespace-nowrap',
              cell: (week) => formatCurrency(week.inflowCents, currency),
            },
            {
              header: reportText('r.expected-out-2', 'Expected out'),
              headClassName: 'text-left py-1 px-2', className: 'py-1 px-2 tabular-nums whitespace-nowrap',
              cell: (week) => formatCurrency(week.outflowCents, currency),
            },
            {
              header: reportText('r.net', 'Net'),
              headClassName: 'text-left py-1 px-2', className: 'py-1 px-2 tabular-nums whitespace-nowrap',
              cell: (week) => formatCurrency(week.netCents, currency),
            },
            {
              header: reportText('r.projected-balance', 'Projected balance'),
              headClassName: 'text-left py-1 px-2',
              cellProps: (week) => ({ className: `py-1 px-2 tabular-nums whitespace-nowrap ${week.closingCents < 0 ? 'text-[var(--neg)] font-semibold' : ''}` }),
              cell: (week) => formatCurrency(week.closingCents, currency),
            },
          ]}
        />
      </ReportTableScroll>

      <h3 className="font-semibold text-sm">{reportText('r.what-is-dated-in-the-next-13-weeks', 'What is dated in the next 13 weeks')}</h3>
      <ReportTableScroll nameFromCaption allowDisplayedExport={false}>
        <RowTable
          rowClassName="border-b border-[var(--line)]/50"
          caption={(<>{reportText('r.each-dated-invoice-bill-and-recurring-occurrence', 'Each dated invoice, bill and recurring occurrence in the forecast')}</>)}
          rows={lines.slice(0, MAX_LINE_ROWS)}
          rowKey={line => `${line.kind}-${line.id}`}
          captionClassName="text-left font-semibold text-[var(--text)] pb-1"
          tableClassName="w-full text-sm"
          headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
          bodyClassName=""
          columns={[
            { header: reportText('r.date-2', 'Date'), className: "text-left font-normal py-1 px-2 tabular-nums", headClassName: "text-left py-1 px-2", cell: (line) => (<>{formatDate(line.date)}{line.overdue ? ` ${reportText('r.past-due', '(past due)')}` : ''}</>) },
            { header: reportText('r.week', 'Week'), className: "py-1 px-2 tabular-nums", headClassName: "text-left py-1 px-2", cell: (line) => line.week },
            { header: reportText('r.direction', 'Direction'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (line) => line.direction === 'outflow' ? t('bankClearanceReportView.out') : t('bankClearanceReportView.in') },
            { header: reportText('r.document', 'Document'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (line) => <bdi>{line.label}</bdi> },
            { header: reportText('r.amount', 'Amount'), className: "text-end py-1 px-2 tabular-nums whitespace-nowrap", headClassName: "text-end py-1 px-2", cell: (line) => formatCurrency(line.cents, currency) },
          ]}
        />
        {lines.length > MAX_LINE_ROWS && <p className="text-sm text-[var(--muted)]">{reportText('r.showing-the-first', 'Showing the first')} {MAX_LINE_ROWS} {reportText('r.of', 'of')} {lines.length} {reportText('r.dated-lines-the-weekly-totals-and-the-csv-includ', 'dated lines; the weekly totals and the CSV include all of them.')}</p>}
        {!lines.length && <p className="text-sm text-[var(--muted)]">{reportText('r.nothing-dated-in-the-next-13-weeks-no-open-invoi', 'Nothing dated in the next 13 weeks: no open invoice, open bill or active recurring rule falls inside it.')}</p>}
      </ReportTableScroll>
      </>}
    </>}
  </section>;
}
