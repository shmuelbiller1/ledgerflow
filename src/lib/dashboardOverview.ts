import type { ChartAccount, Transaction, Invoice, Bill } from '../types';
import { computeBalanceSheet, computeProfitAndLoss } from '../server/reports/computeReports';
import { holdsMoney } from './accountUtils';
import { computePartyAging } from './aging';
import { openBaseCents } from '../server/reports/partyReports';
import { getFiscalYearBounds, getFiscalQuarter, getReportPeriod, getComparePeriod, addDaysYMD } from './fiscalCalendar';
import { addToDateISO } from './calendarDate';
import { calculateAmountDue } from './documentMath';
import { validCustomReportPeriod } from './reportCustomPeriod';
import { reportWords } from '../locales/areas/report-words';
import { reportShared } from '../locales/areas/report-shared';

export type DashboardRange = 'month' | 'quarter' | 'year' | 'custom';
export interface DashboardPeriod { startDate: string; endDate: string }
export function validDashboardPeriod(period: DashboardPeriod): boolean {
  return validCustomReportPeriod(period);
}
export function dashboardPeriod(range: Exclude<DashboardRange, 'custom'>, today: string, fiscalStart = 1): DashboardPeriod {
  const year = getFiscalYearBounds(today, fiscalStart).fiscalYear;
  return getReportPeriod(range, year, getFiscalQuarter(today, fiscalStart).quarter - 1, Number(today.slice(5, 7)) - 1, fiscalStart);
}
export function dashboardFigures(accounts: ChartAccount[], transactions: Transaction[], period: DashboardPeriod, homeCurrency: string | undefined) {
  const pl = computeProfitAndLoss(accounts, transactions, period.startDate, period.endDate, homeCurrency);
  const bs = computeBalanceSheet(accounts, transactions, period.endDate, undefined, homeCurrency);
  const cashAccounts = accounts.filter(holdsMoney);
  const banks = cashAccounts.map(account => ({ id: account.id, name: account.name, cents: bs.assets[account.id] ?? 0 }));
  return { networth: bs.totalAssets - bs.totalLiabilities, revenue: pl.income.total, expenses: pl.cogs.total + pl.expense.total, profit: pl.netIncome, cash: banks.reduce((sum, bank) => sum + bank.cents, 0), banks, summary: [{ label: reportWords.t('dashboardOverview.assets'), cents: bs.totalAssets, scope: reportWords.t('dashboardOverview.asDate'), ofPeriod: false }, { label: reportWords.t('dashboardOverview.liabilities'), cents: bs.totalLiabilities, scope: reportWords.t('dashboardOverview.asDate'), ofPeriod: false }, { label: reportWords.t('dashboardOverview.equityAccounts'), cents: bs.totalEquity, scope: reportWords.t('dashboardOverview.asDate'), ofPeriod: false }, { label: reportWords.t('dashboardOverview.profitNotYetClosedInto'), cents: bs.netIncome, scope: reportWords.t('dashboardOverview.asDate'), ofPeriod: false }, { label: reportWords.t('dashboardOverview.income'), cents: pl.income.total, scope: reportWords.t('dashboardOverview.periodActivity'), ofPeriod: true }, { label: reportWords.t('dashboardOverview.costsExpenses'), cents: pl.cogs.total + pl.expense.total, scope: reportWords.t('dashboardOverview.periodActivity'), ofPeriod: true }], balanced: bs.isBalanced, orphanCount: bs.orphanedLines.length };
}
export function dashboardComparison(accounts: ChartAccount[], transactions: Transaction[], period: DashboardPeriod, homeCurrency: string | undefined) {
  const previousPeriod = getComparePeriod(period.startDate, period.endDate, 'previous')!;
  const endMonth = `${period.endDate.slice(0, 7)}-01`;
  const months = Array.from({ length: 12 }, (_, i) => {
    const startDate = addToDateISO(endMonth, { months: i - 11 });
    const endDate = i === 11 ? period.endDate : addDaysYMD(addToDateISO(startDate, { months: 1 }), -1);
    return { label: startDate.slice(0, 7), ...dashboardFigures(accounts, transactions, { startDate, endDate }, homeCurrency) };
  });
  return { current: dashboardFigures(accounts, transactions, period, homeCurrency), previous: dashboardFigures(accounts, transactions, previousPeriod, homeCurrency), previousPeriod, months };
}
type Figures = ReturnType<typeof dashboardFigures>;
/**
 * L-123 step 3b: the dashboard with the server's balances folded in (src/lib/serverBalances.ts foldServerOpening).
 * Figures as of a date (net worth, cash, banks, assets/liabilities/equity) come from `server`; period figures
 * (revenue, expenses, profit) too when the period starts after the server's day, else from the loaded entries.
 */
export function withServerBalances(loaded: ReturnType<typeof dashboardComparison>, server: ReturnType<typeof dashboardComparison>, period: DashboardPeriod, asOf: string): ReturnType<typeof dashboardComparison> {
  const pick = (l: Figures, s: Figures, startDate: string): Figures => {
    const period = startDate > asOf ? s : l;
    return { ...s, revenue: period.revenue, expenses: period.expenses, profit: period.profit, summary: s.summary.map((row, i) => row.ofPeriod ? period.summary[i] : row) };
  };
  return {
    ...server,
    current: pick(loaded.current, server.current, period.startDate),
    previous: pick(loaded.previous, server.previous, server.previousPeriod.startDate),
    months: server.months.map((m, i) => ({ ...m, ...pick(loaded.months[i], m, `${m.label}-01`) })),
  };
}
/** Current unpaid amounts aged at the selected date, not historical payment reconstruction. */
export function dashboardAging(parties: Array<{ id: string; name: string }>, documents: Array<Invoice | Bill>, side: 'customer' | 'vendor', endDate: string, baseCurrency: string, adjustments?: ReadonlyArray<{ partyId: string; cents: number }>) {
  const included = documents.filter(doc => !doc.date || doc.date.slice(0, 10) <= endDate);
  const names = new Map(parties.map(party => [party.id, party]));
  for (const doc of included) {
    const id = (side === 'customer' ? (doc as Invoice).customerId : (doc as Bill).vendorId) || '';
    if (!names.has(id)) names.set(id, { id, name: id || reportWords.t('dashboardOverview.unknownParty') });
  }
  const rows = computePartyAging([...names.values()], included, side, endDate, baseCurrency, undefined, undefined, adjustments);
  const top = rows.map(row => ({ ...row, overdue: row.total - row.buckets.current })).filter(row => row.overdue > 0).sort((a, b) => b.overdue - a.overdue || a.partyId.localeCompare(b.partyId)).slice(0, 5);
  return { rows, top };
}

/** D-58: bills due in the next 7 days (inclusive of asOfDate) that still have something to pay. */
export interface BillsDueSummary {
  count: number;
  /** in the books' currency */
  totalCents: number;
  bills: Array<{ id: string; billNumber: string; vendorName: string; dueDate: string; amountDueCents: number; currency: string }>;
}

/** Bills that are not owed: settled, voided, refused, or still a draft. */
const NOT_PAYABLE = new Set(['paid', 'void', 'cancelled', 'rejected', 'draft']);

export function billsDueThisWeek(bills: readonly Bill[], asOfDate: string, booksCurrency: string): BillsDueSummary {
  const start = asOfDate.slice(0, 10);
  const end = addDaysYMD(start, 7);
  const matching: BillsDueSummary['bills'] = [];
  let totalCents = 0;
  for (const bill of bills) {
    if (NOT_PAYABLE.has(String(bill.status))) continue;
    const due = (bill.dueDate || '').slice(0, 10);
    if (!due || due < start || due > end) continue;
    const amountDueCents = calculateAmountDue(bill);
    if (amountDueCents <= 0) continue;
    totalCents += openBaseCents(bill, booksCurrency);
    matching.push({
      id: bill.id,
      billNumber: bill.number || bill.id,
      vendorName: bill.vendorName || 'Vendor',
      dueDate: due,
      amountDueCents,
      currency: bill.currency || booksCurrency,
    });
  }
  matching.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amountDueCents - a.amountDueCents);
  return { count: matching.length, totalCents, bills: matching.slice(0, 5) };
}

/** Step 4: primary rows first (Cash | Profit, Owed to you | You owe, Bank and cash accounts | Bills due + Recent), then More. */
export const DASHBOARD_WIDGETS = ['cash', 'profit', 'receivables', 'payables', 'banks', 'billsDue', 'recent', 'networth', 'revenue', 'expenses', 'integrity', 'summary', 'scenario', 'feeds'] as const;
export type DashboardWidget = typeof DASHBOARD_WIDGETS[number];
export interface DashboardLayout { order: DashboardWidget[]; hidden: DashboardWidget[] }
export function dashboardLayout(value?: unknown): DashboardLayout {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const allowed = (items: unknown): DashboardWidget[] => Array.isArray(items) ? [...new Set(items.slice(0, 100).filter((item): item is DashboardWidget => typeof item === 'string' && DASHBOARD_WIDGETS.includes(item as DashboardWidget)))] : [];
  const order = allowed(record.order);
  return { order: [...order, ...DASHBOARD_WIDGETS.filter(id => !order.includes(id))], hidden: allowed(record.hidden) };
}
/** BC-02: the roles an owner can give a starting layout. */
export const DASHBOARD_ROLES = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const;
export type DashboardRole = typeof DASHBOARD_ROLES[number];
export type RoleDashboards = Partial<Record<DashboardRole, DashboardLayout>>;
/** What an owner sends for one role's starting layout (null takes it away); null when it is fine. */
export function roleDashboardProblem(role: unknown, layout: unknown): string | null {
  if (!DASHBOARD_ROLES.includes(role as DashboardRole)) return reportShared.t('dashboardOverview.chooseOneRoles');
  if (layout === null) return null;
  const record = layout && typeof layout === 'object' ? layout as Record<string, unknown> : null;
  if (!record || !Array.isArray(record.order) || !Array.isArray(record.hidden)) return reportShared.t('dashboardOverview.layoutNeedsWidgetsOrderHidden');
  const known = (items: unknown[]) => items.length <= DASHBOARD_WIDGETS.length && items.every(item => DASHBOARD_WIDGETS.includes(item as DashboardWidget));
  return known(record.order) && known(record.hidden) ? null : reportShared.t('dashboardOverview.layoutNamesWidgetDoesNot');
}
/** BC-02: the person's own arrangement when they made one, else their role's starting layout, else the default. */
export function startingLayout(own: unknown, roleLayouts: unknown, role: string | null | undefined): DashboardLayout {
  if (own) return dashboardLayout(own);
  const forRole = roleLayouts && typeof roleLayouts === 'object' ? (roleLayouts as Record<string, unknown>)[String(role)] : undefined;
  return dashboardLayout(forRole);
}
export function dashboardReportHref(report: string, startDate: string, endDate: string, fiscalStart: number): string {
  const query = new URLSearchParams({ report, start: startDate, end: endDate, y: String(getFiscalYearBounds(endDate, fiscalStart).fiscalYear), t: 'month', m: String(Number(endDate.slice(5, 7))) });
  return `?${query.toString()}#reports`;
}
