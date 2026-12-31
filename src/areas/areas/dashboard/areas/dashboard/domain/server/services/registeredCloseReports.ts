/**
 * #1470 H08: the month-end checklist as a registered report, so Flo, connected apps, the API and the Reports screen
 * read the list the Month-End Close screen shows: each step, what is left of it, and which records.
 */
import { registeredReportsRows } from '../../locales/both/registered-reports';
import { addDaysYMD, getDateInTimezoneISO } from '../../lib/calendarDate';
import { monthEnd } from '../../lib/periodLock';
import type { ReportDrilldownTarget, ReportRow } from '../reports/registry';
import { leftToDo, monthEndChecklist, type MonthEndItem } from './monthEndChecklist';
import { asOfParams, defineReport, reportColsFromRows } from './registeredReportCore';

const DOCUMENT_TYPES: Record<string, ReportDrilldownTarget['recordType']> = {
  invoices: 'invoice', bills: 'bill', creditNotes: 'creditNote', vendorCredits: 'vendorCredit',
};

/** At most this many records are named for one step; the step says how many there are. */
export const RECORDS_NAMED = 50;

const stateOf = (item: MonthEndItem): string => item.status === 'blocker' ? 'blocks closing' : item.status === 'done' ? 'done' : item.signedOff ? 'signed off' : 'needs attention';

export const monthEndChecklistReport = defineReport({
  id: 'month-end-checklist',
  title: registeredReportsRows['registeredCloseReports.month-end-checklist.title'].en,
  titleHe: registeredReportsRows['registeredCloseReports.month-end-checklist.title'].he,
  titleEs: registeredReportsRows['registeredCloseReports.month-end-checklist.title'].es,
  category: 'ledger',
  description: 'What is left before one month can be closed: every step of the month-end checklist, its state, and the records behind it. asOfDate is any day of that month; without it, the last month that ended. A person signs steps off and closes the month.',
  paramsSchema: asOfParams,
  contract: {
    dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
    notes: 'The month that holds asOfDate. It counts records; its only amounts are in agreements: what the open documents and the stock add up to on the last day of the month (recordsCents) beside what their accounts hold (booksCents). rates says how many invoices and bills in another currency, open that day, still wait for its rates; it is left out when none were open. A label filter is refused.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredCloseReports', [['item', 'item', 'text'], ['state', 'state', 'text'], ['count', 'count', 'integer'], ['detail', 'detail', 'text'], ['kind', 'kind', 'text'], ['record', 'record', 'text'], ['date', 'date', 'date']]),
  emptyMessage: 'There is no checklist for this month.',
  async compute(ctx, params) {
    const { workspaceId, timezone } = ctx.scope;
    const today = getDateInTimezoneISO(new Date(), timezone);
    const month = (params.asOfDate ?? addDaysYMD(`${today.slice(0, 7)}-01`, -1)).slice(0, 7);
    const list = await monthEndChecklist(ctx.db, workspaceId, ctx.workspaceData, month);
    const rows = list.items.flatMap((item): ReportRow[] => [
      { id: item.id, emphasis: 'subtotal', cells: { item: item.title, state: stateOf(item), count: item.count, detail: item.detail, kind: '', record: '', date: '' } },
      ...item.records.slice(0, RECORDS_NAMED).map((record): ReportRow => ({
        id: `${item.id}:${record.collection}:${record.id}`, depth: 1,
        cells: { item: '', state: '', count: null, detail: '', kind: record.collection, record: record.number || record.id, date: record.date || '' },
        ...(record.collection === 'transactions' ? { drilldown: { kind: 'transaction' as const, targetId: record.id } }
          : DOCUMENT_TYPES[record.collection] ? { drilldown: { kind: 'document' as const, targetId: record.id, recordType: DOCUMENT_TYPES[record.collection] } } : {}),
      })),
    ]);
    const left = leftToDo(list.items);
    return {
      rows,
      metadata: {
        month, monthIs: list.state, readyToClose: list.ready, stepsLeft: left.map(item => item.id), agreements: list.agreements,
        ...(list.rates ? { rates: list.rates } : {}),
        ...(list.waitingDrafts.length ? { waitingDrafts: list.waitingDrafts } : {}),
        recordsNotNamed: list.items.reduce((sum, item) => sum + Math.max(0, item.records.length - RECORDS_NAMED), 0),
      },
      scope: { period: { startDate: `${month}-01`, endDate: monthEnd(month) } },
    };
  },
});
