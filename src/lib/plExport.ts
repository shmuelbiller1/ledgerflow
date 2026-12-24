/**
 * The Profit & Loss screen's spreadsheet export (moved out of ProfitAndLossView.tsx): each income and
 * expense account, its total, and net income; with the prior period and the change when comparing.
 */
import { minorToMajor } from './currencyMinorUnits';
import { changePercent } from './statementChange';
import { currentReportExportContext, exportToExcel as exportToExcelHelper } from './excelExport';
import { appHelpWords } from '../locales/areas/app-help';

interface PLAccount { name: string; code?: string; balance: number; parentId?: string }
interface PLSection { total: number; accounts: Record<string, PLAccount> }
interface PLFigures { income: PLSection; cogs?: PLSection; expense: PLSection; netIncome: number }

export async function exportPlToExcel(input: {
  data: PLFigures | null; prevData: PLFigures | null; isComparative: boolean;
  /** R-2: the comparison column's name ('Budget'); 'Prior Amount' when not given */
  compareLabel?: string;
  labels: { title: string; revenueStreams: string; expenseClusters: string; netLabel: string; exportName: string };
  start: string; end: string; cash: boolean;
  /** RCC-1: the label filter the figures were computed with, in words; it heads the sheet so the file says its scope */
  labelScope?: string;
}) {
  const { data, prevData, labels, start, end, cash } = input;
  if (!data) return;
  const isComp = input.isComparative;

  const columns = [
    { header: appHelpWords.t('plExport.account'), key: 'account', width: 30 },
    { header: appHelpWords.t('plExport.amount'), key: 'amount', width: 20 },
    { header: isComp ? (input.compareLabel || 'Prior Amount') : '', key: 'priorAmount', width: 20 },
    { header: isComp ? appHelpWords.t('plExport.variance') : '', key: 'variance', width: 20 },
  ];

  const reportContext = {
    ...currentReportExportContext(
      labels.title,
      cash ? appHelpWords.t('plExport.cashBasis', { start, end }) : appHelpWords.t('releaseNotes.to', { start, end }),
      cash ? 'Cash' : 'Accrual',
    ),
    ...(input.labelScope ? { filters: [appHelpWords.t('plExport.onlyLinesWhereActivityPeriod', { labelScope: input.labelScope })] } : {}),
  };
  const toMajor = (cents: number | undefined | null) => minorToMajor(cents || 0, reportContext.currency);

  const rows: (Record<string, string | number | null> | string[])[] = [];

  type Section = 'income' | 'cogs' | 'expense';
  /** One section: its heading, a row per account (with the prior period and its change when comparing), its total. */
  const section = (key: Section, heading: string, totalLabel: string) => {
    rows.push([heading.toUpperCase()]);
    Object.entries(data[key]?.accounts || {}).forEach(([id, acc]: [string, PLAccount]) => {
      const pBal = prevData?.[key]?.accounts?.[id]?.balance || 0;
      const varPct = changePercent((acc.balance || 0) - pBal, pBal) ?? 0;
      rows.push({
        account: acc.name,
        amount: toMajor(acc.balance),
        priorAmount: isComp ? toMajor(pBal) : null,
        variance: isComp && pBal !== 0 ? varPct.toFixed(2) + '%' : null
      });
    });
    rows.push({
      account: totalLabel,
      amount: toMajor(data[key]?.total),
      priorAmount: isComp ? toMajor(prevData?.[key]?.total) : null
    });
  };

  section('income', labels.revenueStreams, `Total ${labels.revenueStreams}`);
  // RCC-1: cost of sales is part of net income, so the sheet lists it (it was left out, so the lines did not add up)
  if (Object.keys(data.cogs?.accounts || {}).length > 0 || (data.cogs?.total || 0) !== 0) {
    rows.push([]);
    section('cogs', appHelpWords.t('plExport.costSales'), appHelpWords.t('plExport.totalCostSales'));
  }
  rows.push([]);
  section('expense', labels.expenseClusters, `Total ${labels.expenseClusters}`);

  rows.push([]);
  rows.push({
    account: labels.netLabel.toUpperCase(),
    amount: toMajor(data.netIncome),
    priorAmount: isComp ? toMajor(prevData?.netIncome) : null
  });

  await exportToExcelHelper(columns, rows, {
    sheetName: 'Statement',
    fileName: `${labels.exportName}_${start}_${end}.xlsx`,
    reportContext: reportContext
  });
}
