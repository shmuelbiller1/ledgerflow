/**
 * A-202: "what does this number mean?" for the ten report totals a reader is most likely to take
 * at face value.
 *
 * Every sentence here was written against the code that produces the figure, not against what the
 * figure is usually called:
 * - `pnl`            → `calculateNetIncome` / the server P&L (`src/lib/txFilters.ts`, `src/server/reports/computeReports.ts`)
 * - `balance-sheet`  → `computeBalanceSheet` (same file)
 * - `cash-flow`      → `computeCashFlow` (same file)
 * - `ar-aging` / `ap-aging` → `computePartyAging` (`src/lib/aging.ts`)
 * - `inventory-valuation`   → `computeInventoryValuation` (`src/server/reports/itemReports.ts`)
 * - `tax-liability`  → `buildTaxReturn` (`src/lib/taxReturnDocs.ts`)
 * - `financial-ratios` → `financialRatiosReport` (`src/lib/financialRatiosReport.ts`)
 *
 * The four fields are deliberately separate: `what` names the figure, `includes` and `leavesOut`
 * bound it, and `notProves` says what a reader must not conclude from it. If a figure's definition
 * changes, this file must change with it — `report-total-explanations.test.ts` keeps every entry
 * pointed at a registered report and keeps both languages present, but only a person can keep the
 * words true.
 */
import { reportHelpRows } from '../locales/both/report-help';
export interface LocalizedText {
  en: string;
  he: string;
}

export interface ReportTotalExplanation {
  /** stable id for keys and tests */
  id: string;
  /** registry id of the report the total is printed on */
  reportId: string;
  /** the total's name, in the report's own words */
  total: LocalizedText;
  /** one sentence: what the figure is */
  what: LocalizedText;
  /** what the figure counts */
  includes: LocalizedText;
  /** what a reader might expect it to count, and it does not */
  leavesOut: LocalizedText;
  /** what the figure must not be read as proof of */
  notProves: LocalizedText;
}

export const REPORT_TOTAL_EXPLANATIONS: readonly ReportTotalExplanation[] = [
  {
    id: 'pnl-net-profit',
    reportId: 'pnl',
    total: reportHelpRows['reportTotalExplanations.pnl-net-profit.total'],
    what: reportHelpRows['reportTotalExplanations.pnl-net-profit.what'],
    includes: reportHelpRows['reportTotalExplanations.pnl-net-profit.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.pnl-net-profit.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.pnl-net-profit.notProves'],
  },
  {
    id: 'pnl-gross-profit',
    reportId: 'pnl',
    total: reportHelpRows['reportTotalExplanations.pnl-gross-profit.total'],
    what: reportHelpRows['reportTotalExplanations.pnl-gross-profit.what'],
    includes: reportHelpRows['reportTotalExplanations.pnl-gross-profit.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.pnl-gross-profit.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.pnl-gross-profit.notProves'],
  },
  {
    id: 'balance-sheet-total-assets',
    reportId: 'balance-sheet',
    total: reportHelpRows['reportTotalExplanations.balance-sheet-total-assets.total'],
    what: reportHelpRows['reportTotalExplanations.balance-sheet-total-assets.what'],
    includes: reportHelpRows['reportTotalExplanations.balance-sheet-total-assets.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.balance-sheet-total-assets.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.balance-sheet-total-assets.notProves'],
  },
  {
    id: 'balance-sheet-total-equity',
    reportId: 'balance-sheet',
    total: reportHelpRows['reportTotalExplanations.balance-sheet-total-equity.total'],
    what: reportHelpRows['reportTotalExplanations.balance-sheet-total-equity.what'],
    includes: reportHelpRows['reportTotalExplanations.balance-sheet-total-equity.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.balance-sheet-total-equity.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.balance-sheet-total-equity.notProves'],
  },
  {
    id: 'cash-flow-net-change',
    reportId: 'cash-flow',
    total: reportHelpRows['reportTotalExplanations.cash-flow-net-change.total'],
    what: reportHelpRows['reportTotalExplanations.cash-flow-net-change.what'],
    includes: reportHelpRows['reportTotalExplanations.cash-flow-net-change.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.cash-flow-net-change.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.cash-flow-net-change.notProves'],
  },
  {
    id: 'ar-aging-total',
    reportId: 'ar-aging',
    total: reportHelpRows['reportTotalExplanations.ar-aging-total.total'],
    what: reportHelpRows['reportTotalExplanations.ar-aging-total.what'],
    includes: reportHelpRows['reportTotalExplanations.ar-aging-total.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.ar-aging-total.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.ar-aging-total.notProves'],
  },
  {
    id: 'ap-aging-total',
    reportId: 'ap-aging',
    total: reportHelpRows['reportTotalExplanations.ap-aging-total.total'],
    what: reportHelpRows['reportTotalExplanations.ap-aging-total.what'],
    includes: reportHelpRows['reportTotalExplanations.ap-aging-total.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.ap-aging-total.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.ap-aging-total.notProves'],
  },
  {
    id: 'inventory-valuation-total',
    reportId: 'inventory-valuation',
    total: reportHelpRows['reportTotalExplanations.inventory-valuation-total.total'],
    what: reportHelpRows['reportTotalExplanations.inventory-valuation-total.what'],
    includes: reportHelpRows['reportTotalExplanations.inventory-valuation-total.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.inventory-valuation-total.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.inventory-valuation-total.notProves'],
  },
  {
    id: 'tax-liability-due',
    reportId: 'tax-liability',
    total: reportHelpRows['reportTotalExplanations.tax-liability-due.total'],
    what: reportHelpRows['reportTotalExplanations.tax-liability-due.what'],
    includes: reportHelpRows['reportTotalExplanations.tax-liability-due.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.tax-liability-due.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.tax-liability-due.notProves'],
  },
  {
    id: 'financial-ratios-current',
    reportId: 'financial-ratios',
    total: reportHelpRows['reportTotalExplanations.financial-ratios-current.total'],
    what: reportHelpRows['reportTotalExplanations.financial-ratios-current.what'],
    includes: reportHelpRows['reportTotalExplanations.financial-ratios-current.includes'],
    leavesOut: reportHelpRows['reportTotalExplanations.financial-ratios-current.leavesOut'],
    notProves: reportHelpRows['reportTotalExplanations.financial-ratios-current.notProves'],
  },
];

/** The explanations that belong on one report, in the order they are listed above. */
export function explanationsForReport(reportId: string): ReportTotalExplanation[] {
  return REPORT_TOTAL_EXPLANATIONS.filter((entry) => entry.reportId === reportId);
}

/** Index by id, for tests and for a report that wants to explain a single figure. */
export function explanationById(id: string): ReportTotalExplanation | undefined {
  return REPORT_TOTAL_EXPLANATIONS.find((entry) => entry.id === id);
}
