/**
 * The group summary as a file: every row the screen shows, in the person's language, with amounts as plain numbers a spreadsheet
 * can add up. A column can be in its own currency, so the first row says which.
 */
import { csvMoneyForBook, downloadCsv } from './csvExport';
import { reportingWords } from '../locales/areas/reporting';

export interface GroupSummaryFigures {
  income: number;
  cogs: number;
  grossProfit: number;
  expense: number;
  netIncome: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
}

export interface GroupSummaryMemberExport extends GroupSummaryFigures {
  workspaceId: string;
  name: string;
  currency: string;
  isBalanced: boolean;
  share?: number;
  associate?: boolean;
  translated?: GroupSummaryFigures & { cta: number };
}

export interface GroupSummaryEliminatedExport {
  assets: number;
  liabilities: number;
  difference: number;
  income?: number;
  cogs?: number;
  expense?: number;
  profitDifference?: number;
  investment?: number;
  goodwill?: number;
  belowBookValue?: number;
}

export interface GroupSummaryAccountLineExport {
  key: string;
  section: 'income' | 'cogs' | 'expense' | 'asset' | 'liability' | 'equity';
  name: string;
  code?: string;
  byMember: Record<string, number>;
  total: number;
}

export interface GroupSummaryExportData {
  group: { id: string; name: string };
  members: GroupSummaryMemberExport[];
  total: (GroupSummaryFigures & {
    currency: string;
    cta?: number;
    eliminated?: GroupSummaryEliminatedExport;
    otherOwners?: { equity: number; netIncome: number };
    associates?: { profit: number; equity: number };
  }) | null;
  accountLines?: GroupSummaryAccountLineExport[];
}

type ReportText = (key: string, english: string) => string;

const summaryRows = (text: ReportText): ReadonlyArray<{ key: keyof GroupSummaryFigures; label: string }> => [
  { key: 'income', label: text('r.section-income', 'Income') },
  { key: 'cogs', label: text('r.section-cogs', 'Cost of goods sold') },
  { key: 'grossProfit', label: text('r.gross-profit', 'Gross profit') },
  { key: 'expense', label: text('r.section-expense', 'Expenses') },
  { key: 'netIncome', label: text('r.net-income', 'Net income') },
  { key: 'totalAssets', label: text('r.total-assets', 'Total assets') },
  { key: 'totalLiabilities', label: text('r.total-liabilities', 'Total liabilities') },
  { key: 'totalEquity', label: text('r.equity-with-this-year-s-profit', 'Equity (with this year’s profit)') },
];

const accountSections = (text: ReportText): ReadonlyArray<{ section: GroupSummaryAccountLineExport['section']; label: string }> => [
  { section: 'income', label: text('r.gs-income', 'Income') },
  { section: 'cogs', label: text('r.gs-cogs', 'Cost of goods sold') },
  { section: 'expense', label: text('r.gs-expenses', 'Expenses') },
  { section: 'asset', label: text('r.gs-assets', 'Assets') },
  { section: 'liability', label: text('r.gs-liabilities', 'Liabilities') },
  { section: 'equity', label: text('r.gs-equity', 'Equity') },
];

/** What was taken out of the total or kept in it, in the total's column only; a figure of nothing has no row. */
function totalOnlyRows(total: NonNullable<GroupSummaryExportData['total']>): Array<[string, number]> {
  const t = reportingWords.t, out = total.eliminated;
  const rows: Array<[string, number]> = [
    [t('groupSummaryExport.eliminatedAssets'), out?.assets ?? 0],
    [t('groupSummaryExport.eliminatedLiabilities'), out?.liabilities ?? 0],
    [t('groupSummaryExport.owedDifference'), out?.difference ?? 0],
    [t('groupSummaryExport.eliminatedIncome'), out?.income ?? 0],
    [t('groupSummaryExport.eliminatedCosts'), (out?.cogs ?? 0) + (out?.expense ?? 0)],
    [t('groupSummaryExport.salesDifference'), out?.profitDifference ?? 0],
    [t('groupSummaryExport.eliminatedInvestment'), out?.investment ?? 0],
    [t('groupSummaryExport.goodwill'), out?.goodwill ?? 0],
    [t('groupSummaryExport.belowBookValue'), out?.belowBookValue ?? 0],
    [t('groupSummaryReportView.whichNetIncomeShareAssociates'), total.associates?.profit ?? 0],
    [t('groupSummaryReportView.whichEquityShareAssociatesEquity'), total.associates?.equity ?? 0],
  ];
  return rows.filter(([, amount]) => amount !== 0);
}

export function buildGroupSummaryCsvRows(summary: GroupSummaryExportData, text: ReportText = (_key, english) => english): {
  headers: string[];
  rows: string[][];
} {
  const { members, total } = summary;
  const inTotal = csvMoneyForBook(total?.currency);
  const shown = members.map(member => {
    const translated = total ? member.translated : undefined;
    const currency = translated && total ? total.currency : member.currency;
    return { member, figures: translated ?? member, cta: translated?.cta ?? 0, currency, money: csvMoneyForBook(currency) };
  });
  const headers = [text('r.figure', 'Figure'), ...members.map(member => member.name), ...(total ? [text('r.group-total', 'Group total')] : [])];
  const rows: string[][] = [[reportingWords.t('groupSummaryExport.currency'), ...shown.map(m => m.currency), ...(total ? [total.currency] : [])]];

  for (const { key, label } of summaryRows(text)) {
    rows.push([label, ...shown.map(m => m.money(m.figures[key])), ...(total ? [inTotal(total[key])] : [])]);
  }
  if (!total) return { headers, rows };

  if (members.some(member => member.translated)) {
    rows.push([text('r.of-which-translation-difference', 'of which translation difference'), ...shown.map(m => m.money(m.cta)), inTotal(total.cta ?? 0)]);
  }
  if (total.otherOwners) {
    const others = (key: 'netIncome' | 'totalEquity') => shown.map(m => (m.member.associate ? '' : m.money(otherOwnersPart(m.figures[key], m.member.share))));
    rows.push([reportingWords.t('groupSummaryReportView.whichNetIncomeOtherOwners'), ...others('netIncome'), inTotal(total.otherOwners.netIncome)]);
    rows.push([reportingWords.t('groupSummaryReportView.whichEquityOtherOwners'), ...others('totalEquity'), inTotal(total.otherOwners.equity)]);
  }
  const blank = members.map(() => '');
  for (const [label, amount] of totalOnlyRows(total)) rows.push([label, ...blank, inTotal(amount)]);

  for (const { section, label } of accountSections(text)) {
    const lines = summary.accountLines?.filter(line => line.section === section) ?? [];
    if (lines.length) rows.push([label, ...blank, '']);
    for (const line of lines) {
      const amounts = members.map(member => (line.byMember[member.workspaceId] ? inTotal(line.byMember[member.workspaceId]) : ''));
      rows.push([line.code ? `${line.code} ${line.name}` : line.name, ...amounts, inTotal(line.total)]);
    }
  }
  return { headers, rows };
}

/** The part of a company's figure that belongs to its other owners, when the parent holds `share` percent. */
export function otherOwnersPart(figure: number, share = 100): number {
  return Math.round((figure * (100 - share)) / 100); // currency-fixed: percent
}

export function exportGroupSummaryCsv(
  summary: GroupSummaryExportData,
  startDate: string,
  endDate: string,
  text?: ReportText,
): void {
  const { headers, rows } = buildGroupSummaryCsvRows(summary, text);
  const safeSlug = summary.group.name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '') || 'group';
  downloadCsv(`group-summary-${safeSlug}-${startDate}-to-${endDate}`, headers, rows);
}
