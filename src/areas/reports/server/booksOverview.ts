/**
 * "How are my books?" in one short answer, for the whole books or for one branch, project or any label: money, this month
 * beside the same days of the last one, who owes what, and what still waits for a person. Every figure is read from the
 * report that owns it, so it can never say something else than that report; each row names it.
 */
import { needsBankMatch, type CloseChecklistInput } from '../../../lib/closeChecklist';
import { addDaysYMD, getDateInTimezoneISO } from '../../../lib/calendarDate';
import { holdsMoney } from '../../../lib/accountUtils';
import { FULL_LABEL_SUPPORT } from '../../../lib/labelExpression';
import { z } from '../../../lib/validation';
import { registeredReportsRows } from '../../../locales/both/registered-reports';
import type { ReportRow } from '../../../server/reports/registry';
import { leftToDo, monthEndChecklist } from '../../../server/services/monthEndChecklist';
import { dayParam, defineReport, getRegisteredReport, labelsParam, loadWorkspaceCollection, reportColsFromRows, type ReportComputationResult, type ReportComputeContext } from '../../../server/services/registeredReportCore';
import type { ChartAccount } from '../../../types';

type Figures = ReportComputationResult<Record<string, number>>;
/** Another report as it answers itself. Read by name when it is needed: these reports register this one. */
const answerOf = (ctx: ReportComputeContext, report: string, params: Record<string, unknown>) =>
  getRegisteredReport(report)!.compute(ctx, params as never) as Promise<Figures>;

type Words = { en: string; he: string; es: string };
/** Copied: a row of the word table is a live object, which the assistants' read cache cannot keep. */
const wordsOf = (row: string): Words => { const { en, he, es } = (registeredReportsRows as Record<string, Words>)[`booksOverview.${row}`]; return { en, he, es }; };
/** What a person calls the report a row names. */
const reportWords = (id: string): Words => { const { title, titleHe = title, titleEs = title } = getRegisteredReport(id)!; return { en: title, he: titleHe, es: titleEs }; };

/** The same days of the month before: 31 March is set beside the whole of February. */
export function sameDaysBefore(day: string): { startDate: string; endDate: string } {
  const last = addDaysYMD(`${day.slice(0, 7)}-01`, -1);
  return { startDate: `${last.slice(0, 7)}-01`, endDate: day.slice(8) < last.slice(8) ? `${last.slice(0, 7)}-${day.slice(8)}` : last };
}

export const booksOverviewReport = defineReport({
  id: 'books-overview',
  title: registeredReportsRows['booksOverview.title'].en,
  titleHe: registeredReportsRows['booksOverview.title'].he,
  titleEs: registeredReportsRows['booksOverview.title'].es,
  category: 'financial_statement',
  description: 'How the books stand on a day, in one short answer: money, income, costs and profit of the month so far beside the same days of the last month, what customers owe and what is owed to suppliers, how much of it is late, bank lines to match and the open month-end steps. Each row names the report with the details.',
  paramsSchema: z.object({ asOfDate: dayParam.optional(), labels: labelsParam.optional() }).strict(),
  contract: {
    dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'activity-and-balance', openingBalances: 'included',
    labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'excluded-unattributable' },
    notes: 'Without asOfDate, or with a day still to come, today. beforeCents: the same days of the month before. With a label filter, money, bank lines and month-end steps are left out: bank lines often carry no label, so the money of one branch is not known.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'booksOverview', [['item', 'item', 'text'], ['amountCents', 'amount', 'money_cents'], ['beforeCents', 'before', 'money_cents'], ['count', 'count', 'integer'], ['report', 'report', 'text']]),
  emptyMessage: 'There is nothing in the books yet.',
  async compute(ctx, params) {
    const { db, scope: { workspaceId, timezone }, workspaceData } = ctx;
    const today = getDateInTimezoneISO(new Date(), timezone);
    // "this month" on a page asks for its last day: what falls due by then is not late yet, and half a month is no whole one
    const day = params.asOfDate && params.asOfDate < today ? params.asOfDate : today;
    const month = { startDate: `${day.slice(0, 7)}-01`, endDate: day }, before = sameDaysBefore(day);
    const labels = params.labels ? { labels: params.labels } : {};
    const booksMonth = month.startDate.slice(0, 7);
    const [now, then, sheet, customers, suppliers, accounts, bankLines, checklist] = await Promise.all([
      answerOf(ctx, 'profit-and-loss', { ...month, basis: 'accrual', ...labels }),
      answerOf(ctx, 'profit-and-loss', { ...before, basis: 'accrual', ...labels }),
      params.labels ? undefined : answerOf(ctx, 'balance-sheet', { endDate: day, basis: 'accrual' }),
      answerOf(ctx, 'ar-aging-summary', { asOfDate: day, ...labels }),
      answerOf(ctx, 'ap-aging-summary', { asOfDate: day, ...labels }),
      loadWorkspaceCollection<ChartAccount>(db, 'chartAccounts', workspaceId),
      params.labels ? undefined : loadWorkspaceCollection<CloseChecklistInput['bankLines'][number]>(db, 'bankLines', workspaceId),
      params.labels ? undefined : monthEndChecklist(db, workspaceId, workspaceData, booksMonth),
    ]);
    const money = new Set(accounts.filter(account => holdsMoney(account)).map(account => account.id));
    const cash = sheet?.rows.filter(row => row.cells.section === 'Assets' && row.drilldown && money.has(row.drilldown.targetId)).reduce((sum, row) => sum + Number(row.cells.balanceCents), 0);
    const costs = (of: Figures) => of.metadata!.cogsTotalCents + of.metadata!.expenseTotalCents;
    const row = (id: string, report: string, cells: { amountCents?: number; beforeCents?: number; count?: number }): ReportRow => ({
      id, cells: { item: wordsOf(id).en, amountCents: cells.amountCents ?? null, beforeCents: cells.beforeCents ?? null, count: cells.count ?? null, report },
      cellWords: { item: wordsOf(id), ...(report ? { report: reportWords(report) } : {}) },
    });
    /** What is open, how much of it is late, and the credits taken off it: with these the late part can be more than the whole. */
    const open = (of: Figures, report: string, [whole, late, credits]: readonly [string, string, string]) => [
      row(whole, report, { amountCents: of.metadata!.totalCents, count: of.metadata!.partyCount }),
      row(late, report, { amountCents: of.metadata!.totalCents - of.metadata!.currentCents }),
      ...(of.metadata!.openCreditsCents ? [row(credits, report, { amountCents: -of.metadata!.openCreditsCents })] : []),
    ];
    const waiting = bankLines?.filter(line => line.status !== 'ignored' && needsBankMatch(line) && String(line.date ?? '').slice(0, 10) <= day).length;
    // a closed month needs nothing any more
    const steps = checklist && (checklist.state === 'hard' ? [] : leftToDo(checklist.items));
    return {
      rows: [
        ...(cash === undefined ? [] : [row('money', 'balance-sheet', { amountCents: cash })]),
        row('income', 'profit-and-loss', { amountCents: now.metadata!.incomeTotalCents, beforeCents: then.metadata!.incomeTotalCents }),
        row('costs', 'profit-and-loss', { amountCents: costs(now), beforeCents: costs(then) }),
        row('profit', 'profit-and-loss', { amountCents: now.metadata!.netIncomeCents, beforeCents: then.metadata!.netIncomeCents }),
        ...open(customers, 'ar-aging-summary', ['customersOwe', 'customersLate', 'customersCredits']),
        ...open(suppliers, 'ap-aging-summary', ['oweSuppliers', 'suppliersLate', 'suppliersCredits']),
        ...(waiting === undefined ? [] : [row('bankLines', '', { count: waiting })]),
        ...(steps ? [row('monthEnd', 'month-end-checklist', { count: steps.length })] : []),
      ],
      metadata: {
        asOfDate: day, thisMonth: month, sameDaysBefore: before,
        ...(checklist && steps ? { monthEnd: { month: checklist.month, monthIs: checklist.state, stepsLeft: steps.map(step => step.id) } } : {}),
      },
      scope: { period: { ...month, asOfDate: day }, ...(now.scope?.labelFilter ? { labelFilter: now.scope.labelFilter } : {}) },
    };
  },
});
