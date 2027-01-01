/**
 * Declarative `ReportRegistry` & built-in canonical report definitions (`#1073 §6 RPT-1`).
 */
import { registeredReportsRows } from '../../locales/both/registered-reports';
import { z } from '../../lib/validation';
import type { ChartAccount } from '../../types';
import type { RequestUser } from '../auth/requestUser';
import type { Firestore } from '../db/firestore';
import type { ReportReadScope } from '../reports/readScope';
import { serverProvenance } from '../../lib/reportProvenance';
import {
  computeBalanceSheet,
  computeCashFlow,
  computeProfitAndLoss,
  profitAndLossPeriodEntries,
  computeTrialBalance,
} from '../reports/computeReports';
import { cashBasisBalanceSheet, cashBasisEntries, type CashBasisPayment } from '../reports/cashBasis';
import { openingBefore } from '../reports/reportOpening';
import { FULL_LABEL_SUPPORT, scopeTransactionsToExpression, type ResolvedLabelExpression } from '../../lib/labelExpression';
import { activityNote, chartWithoutOpenings, historyNote, LabelFilterRefusal, labelExpressionFromParams, resolveRequestLabels, scopeCashFlowEntries, type LabelScopeNote } from '../reports/labelledReports';
import type { ReportOutput, ReportRow, ReportScope } from '../reports/registry';
import {
  dayParam,
  defineReport,
  getRegisteredReport,
  labelsParam,
  listRegisteredReportsMetadata,
  loadWorkspaceAccountsAndTransactions,
  registerPartnerReport,
  registerReport,
  reportParameterNames,
  getPartnerReport,
  reportColsFromRows,
  ReportRegistryError,
  type RegisteredReportDefinition,
  type ReportComputationResult,
  type ReportComputeContext,
} from './registeredReportCore';
import {
  apAgingSummaryReport,
  arAgingSummaryReport,
  expensesByVendorReport,
  generalLedgerReport,
  salesByCustomerReport,
} from './registeredOperationalReports';
import {
  budgetVsActualReport,
  inventoryValuationReport,
  paymentLedgerReport,
  taxSummaryReport,
} from './registeredComplianceReports';
import { openBillsReport, openInvoicesReport } from '../../areas/reports/server/openDocuments';
import { booksOverviewReport } from '../../areas/reports/server/booksOverview';
import { monthEndChecklistReport } from './registeredCloseReports';
import { depreciationLedgerReport, profitabilityReport, vendor1099Report, vendorWithholdingReport } from '../../areas/reports/server/analysisReports';
import { salesByProductReport } from '../../areas/reports/server/salesByProductReport';

export {
  apAgingSummaryReport,
  arAgingSummaryReport,
  budgetVsActualReport,
  defineReport,
  expensesByVendorReport,
  generalLedgerReport,
  getRegisteredReport,
  inventoryValuationReport,
  listRegisteredReportsMetadata,
  paymentLedgerReport,
  registerPartnerReport,
  registerReport,
  reportParameterNames,
  getPartnerReport,
  ReportRegistryError,
  salesByCustomerReport,
  salesByProductReport,
  taxSummaryReport,
  type RegisteredReportDefinition,
  type ReportComputationResult,
  type ReportComputeContext,
};

async function loadCashPaymentsForReport(db: Firestore, wsId: string): Promise<CashBasisPayment[]> {
  const [paySnap, advSnap] = await Promise.all([
    db.collection('payments').where('workspaceId', '==', wsId).get(),
    db.collection('paymentAllocations').where('workspaceId', '==', wsId).where('kind', '==', 'advance_application').get(),
  ]);
  const payments = paySnap.docs.map(d => ({ ...d.data(), id: d.id }) as CashBasisPayment);
  const byPay = new Map<string, CashBasisPayment['applications']>();
  for (const d of advSnap.docs) {
    const r = d.data() as { sourceId?: string; documentId?: string; documentType?: 'invoice' | 'bill'; date?: string };
    if (!r.sourceId || !r.documentId || !r.date) continue;
    const list = byPay.get(r.sourceId) ?? [];
    list.push({ documentId: r.documentId, documentType: r.documentType || 'invoice', date: r.date });
    byPay.set(r.sourceId, list);
  }
  for (const p of payments) {
    const apps = byPay.get(p.id);
    if (apps) p.applications = apps;
  }
  return payments;
}

/** RCC-1: the report's label filter, resolved against the workspace (null without one); a refusal is a 400. */
async function reportLabels(ctx: ReportComputeContext, labels: string | undefined): Promise<ResolvedLabelExpression | null> {
  if (labels === undefined) return null;
  try {
    return await resolveRequestLabels(ctx.db, ctx.scope.workspaceId, ctx.workspaceData, labelExpressionFromParams({ labels }), FULL_LABEL_SUPPORT);
  } catch (err) {
    if (err instanceof LabelFilterRefusal) throw new ReportRegistryError(400, err.code, err.message, err.details);
    throw err;
  }
}

const LEDGER_LABELS = { support: FULL_LABEL_SUPPORT } as const;

const profitAndLossParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
    basis: z.enum(['accrual', 'cash']).default('accrual'),
    labels: labelsParam.optional(),
  })
  .strict()
  .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, {
    message: 'startDate must be on or before endDate',
    path: ['endDate'],
  });

function periodRatesUsed(entries: readonly { currency?: string; exchangeRate?: number }[], baseCurrency: string) {
  const base = (baseCurrency || '').toUpperCase();
  if (!base) return [];
  const byCurrency = new Map<string, { min: number; max: number }>();
  for (const entry of entries) {
    const currency = typeof entry.currency === 'string' ? entry.currency.toUpperCase() : '';
    const rate = Number(entry.exchangeRate);
    if (!currency || currency === base || !Number.isFinite(rate) || rate <= 0) continue;
    const kept = byCurrency.get(currency);
    if (kept) { kept.min = Math.min(kept.min, rate); kept.max = Math.max(kept.max, rate); }
    else byCurrency.set(currency, { min: rate, max: rate });
  }
  return [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, range]) => ({ currency, ...range }));
}

export const profitAndLossReport = defineReport({
  id: 'profit-and-loss',
  title: registeredReportsRows['registeredReportsService.profit-and-loss.title'].en,
  titleHe: registeredReportsRows['registeredReportsService.profit-and-loss.title'].he,
  titleEs: registeredReportsRows['registeredReportsService.profit-and-loss.title'].es,
  category: 'financial_statement',
  description: 'Income, cost of goods sold, operating expenses, gross profit, and net income over a period.',
  paramsSchema: profitAndLossParams,
  contract: {
    dates: 'period', basis: ['accrual', 'cash'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable',
    labels: { ...LEDGER_LABELS, openingBalancesWithLabels: 'not-applicable' },
    notes: 'On cash basis, invoices and bills count when paid; the label filter applies to the paid share of each line.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredReportsService', [['code', 'code', 'text'], ['account', 'account', 'text'], ['section', 'section', 'text'], ['amountCents', 'amount', 'money_cents']]),
  emptyMessage: 'No posted income or expense activity in the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { startDate, endDate, basis } = params;
    const labels = await reportLabels(ctx, params.labels);
    const labelFilter: LabelScopeNote | undefined = labels ? activityNote(labels) : undefined;
    let pl: ReturnType<typeof computeProfitAndLoss>;
    let leftOut = 0;
    let scopedPeriod: readonly { currency?: string; exchangeRate?: number }[];

    if (basis === 'cash') {
      const [{ accounts, transactions }, payments] = await Promise.all([
        loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate),
        loadCashPaymentsForReport(ctx.db, workspaceId),
      ]);
      const conv = cashBasisEntries(accounts, transactions, payments, baseCurrency, endDate);
      leftOut = conv.leftOut;
      // the settlement copies keep their lines' labels (cashBasis.ts), so the filter applies to the paid share
      // only the period's entries are checked against the filter (as /profit-and-loss does)
      scopedPeriod = scopeTransactionsToExpression(profitAndLossPeriodEntries(conv.entries, startDate, endDate), labels);
      pl = computeProfitAndLoss(accounts, scopedPeriod as typeof conv.entries, startDate, endDate, baseCurrency);
    } else {
      const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, startDate, endDate);
      scopedPeriod = scopeTransactionsToExpression(transactions, labels);
      pl = computeProfitAndLoss(accounts, scopedPeriod as typeof transactions, startDate, endDate, baseCurrency);
    }
    const ratesUsed = periodRatesUsed(scopedPeriod, baseCurrency);

    const rows: ReportRow[] = [];
    const pushSec = (sec: string, entries: Record<string, { name: string; code?: string; balance: number }>) => {
      for (const [accId, acc] of Object.entries(entries)
        .filter(([, a]) => a.balance !== 0)
        .sort((a, b) => (a[1].code || a[1].name).localeCompare(b[1].code || b[1].name))) {
        rows.push({
          id: `acc:${accId}`,
          depth: 1,
          cells: { code: acc.code ?? '', account: acc.name, section: sec, amountCents: acc.balance },
          drilldown: { kind: 'account', targetId: accId, ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
        });
      }
    };
    const pushSub = (id: string, account: string, section: string, amountCents: number) =>
      rows.push({ id, emphasis: 'subtotal', cells: { code: '', account, section, amountCents } });

    pushSec('Income', pl.income.accounts);
    if (pl.income.total !== 0 || rows.length > 0) pushSub('subtotal:income', 'Total Income', 'Income', pl.income.total);
    pushSec('Cost of Goods Sold', pl.cogs.accounts);
    if (pl.cogs.total !== 0) pushSub('subtotal:cogs', 'Total Cost of Goods Sold', 'Cost of Goods Sold', pl.cogs.total);
    if (pl.income.total !== 0 || pl.cogs.total !== 0) pushSub('subtotal:gross-profit', 'Gross Profit', 'Summary', pl.grossProfit);
    pushSec('Operating Expenses', pl.expense.accounts);
    if (pl.expense.total !== 0) pushSub('subtotal:expense', 'Total Operating Expenses', 'Operating Expenses', pl.expense.total);

    return {
      rows,
      totals: { code: '', account: 'Net Income', section: 'Summary', amountCents: pl.netIncome },
      metadata: {
        incomeTotalCents: pl.income.total,
        cogsTotalCents: pl.cogs.total,
        grossProfitCents: pl.grossProfit,
        expenseTotalCents: pl.expense.total,
        netIncomeCents: pl.netIncome,
        ...(ratesUsed.length ? { ratesUsed } : {}),
        ...(basis === 'cash' ? { leftOut } : {}),
      },
      scope: { basis, period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labelFilter ? { labelFilter } : {}) },
    };
  },
});

const balanceSheetParams = z.object({ endDate: dayParam.optional(), basis: z.enum(['accrual', 'cash']).default('accrual'), labels: labelsParam.optional() }).strict();

export const balanceSheetReport = defineReport({
  id: 'balance-sheet',
  title: registeredReportsRows['registeredReportsService.balance-sheet.title'].en,
  titleHe: registeredReportsRows['registeredReportsService.balance-sheet.title'].he,
  titleEs: registeredReportsRows['registeredReportsService.balance-sheet.title'].es,
  category: 'financial_statement',
  description: 'Assets, liabilities, equity, retained/net income, and accounting equation check as of a date.',
  paramsSchema: balanceSheetParams,
  contract: {
    dates: 'as-of', basis: ['accrual', 'cash'], currency: 'workspace-base', figures: 'balance', openingBalances: 'included',
    labels: { ...LEDGER_LABELS, openingBalancesWithLabels: 'excluded-unattributable', refusedOnBasis: ['cash'] },
    notes: 'With a label filter: every labelled entry since the beginning, without the accounts\' own opening balances (they carry no label) and without unlabelled lines of the same entries. isBalanced says whether they balance, and the note gives the amount off when they do not. On cash basis a label filter is refused: the cash-basis sheet reworks whole entries.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredReportsService', [['code', 'code', 'text'], ['account', 'account', 'text'], ['section', 'section', 'text'], ['balanceCents', 'balance', 'money_cents']]),
  emptyMessage: 'No non-zero asset, liability, or equity balances as of the selected date.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { endDate, basis } = params;
    let bs: ReturnType<typeof computeBalanceSheet> | undefined;
    let byId = new Map<string, ChartAccount>();
    if (params.labels !== undefined && basis === 'cash') {
      throw new ReportRegistryError(400, 'LABEL_UNSUPPORTED', 'The cash-basis balance sheet cannot be filtered by label (it reworks whole entries); use accrual basis');
    }
    const labels = await reportLabels(ctx, params.labels);
    let labelFilter: LabelScopeNote | undefined;

    if (labels) {
      // the whole history: a labelled balance is every labelled line since the beginning (no snapshot by expression)
      const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
      const chart = chartWithoutOpenings(full.accounts);
      byId = new Map(chart.accounts.map(a => [a.id, a]));
      bs = computeBalanceSheet(chart.accounts, scopeTransactionsToExpression(full.transactions, labels), endDate, undefined, baseCurrency);
      labelFilter = historyNote(labels, chart.excluded, { isBalanced: bs.isBalanced, offByCents: bs.totalAssets - bs.totalClaims });
    } else if (basis === 'accrual' && endDate) {
      const fast = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, endDate, endDate);
      const opening = await openingBefore(ctx.db, workspaceId, fast.accounts, endDate, { gross: true });
      if (opening) {
        byId = new Map(fast.accounts.map(a => [a.id, a]));
        bs = computeBalanceSheet(fast.accounts, fast.transactions, endDate, opening.accounts, baseCurrency);
      }
    }
    if (!bs) {
      const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
      byId = new Map(full.accounts.map(a => [a.id, a]));
      bs =
        basis === 'cash'
          ? cashBasisBalanceSheet(full.accounts, full.transactions, await loadCashPaymentsForReport(ctx.db, workspaceId), endDate, baseCurrency)
          : computeBalanceSheet(full.accounts, full.transactions, endDate, undefined, baseCurrency);
    }

    const rows: ReportRow[] = [];
    const appendGroup = (sec: string, map: Record<string, number>) => {
      for (const [accId, cents] of Object.entries(map)
        .filter(([, c]) => c !== 0)
        .sort((a, b) => {
          const x = byId.get(a[0]);
          const y = byId.get(b[0]);
          return (x?.code || x?.name || a[0]).localeCompare(y?.code || y?.name || b[0]);
        })) {
        const acc = byId.get(accId);
        rows.push({
          id: `acc:${accId}`,
          depth: 1,
          cells: { code: acc?.code ?? '', account: acc?.name ?? accId, section: sec, balanceCents: cents },
          drilldown: { kind: 'account', targetId: accId, ...(endDate ? { endDate } : {}) },
        });
      }
    };
    const pushSub = (id: string, account: string, section: string, balanceCents: number) =>
      rows.push({ id, emphasis: 'subtotal', cells: { code: '', account, section, balanceCents } });

    appendGroup('Assets', bs.assets);
    pushSub('subtotal:assets', 'Total Assets', 'Assets', bs.totalAssets);
    appendGroup('Liabilities', bs.liabilities);
    pushSub('subtotal:liabilities', 'Total Liabilities', 'Liabilities', bs.totalLiabilities);
    appendGroup('Equity', bs.equity);
    if (bs.netIncome !== 0) {
      rows.push({ id: 'equity:net-income', depth: 1, cells: { code: '', account: 'Net Income', section: 'Equity', balanceCents: bs.netIncome } });
    }
    pushSub('subtotal:equity', 'Total Equity (incl. Net Income)', 'Equity', bs.totalEquity + bs.netIncome);

    return {
      rows,
      totals: { code: '', account: 'Total Liabilities & Equity', section: 'Summary', balanceCents: bs.totalClaims },
      metadata: {
        totalAssetsCents: bs.totalAssets,
        totalLiabilitiesCents: bs.totalLiabilities,
        totalEquityCents: bs.totalEquity,
        netIncomeCents: bs.netIncome,
        totalClaimsCents: bs.totalClaims,
        isBalanced: bs.isBalanced,
        orphanedLineCount: bs.orphanedLines.length,
      },
      scope: { basis, period: endDate ? { asOfDate: endDate, endDate } : {}, ...(labelFilter ? { labelFilter } : {}) },
    };
  },
});

export const trialBalanceReport = defineReport({
  id: 'trial-balance',
  title: registeredReportsRows['registeredReportsService.trial-balance.title'].en,
  titleHe: registeredReportsRows['registeredReportsService.trial-balance.title'].he,
  titleEs: registeredReportsRows['registeredReportsService.trial-balance.title'].es,
  category: 'ledger',
  description: 'Gross debit and credit totals for every chart account with double-entry balance verification.',
  paramsSchema: z.object({ asOfDate: dayParam.optional(), labels: labelsParam.optional() }).strict(),
  contract: {
    dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'balance', openingBalances: 'included',
    labels: { ...LEDGER_LABELS, openingBalancesWithLabels: 'excluded-unattributable' },
    notes: 'With a label filter: gross debits and credits of every labelled line since the beginning, without the accounts\' own opening balances; unlabelled counterpart lines are not included. isBalanced says whether they balance, and the note gives the amount off when they do not.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredReportsService', [['code', 'code', 'text'], ['account', 'account', 'text'], ['type', 'type', 'text'], ['debitCents', 'debit', 'money_cents'], ['creditCents', 'credit', 'money_cents']]),
  emptyMessage: 'No posted debits or credits up to the selected date.',
  async compute(ctx, { asOfDate, labels: labelText }) {
    const labels = await reportLabels(ctx, labelText);
    const loaded = await loadWorkspaceAccountsAndTransactions(ctx.db, ctx.scope.workspaceId, undefined, asOfDate);
    const chart = labels ? chartWithoutOpenings(loaded.accounts) : { accounts: loaded.accounts, excluded: 0 };
    const tb = computeTrialBalance(chart.accounts, scopeTransactionsToExpression(loaded.transactions, labels), asOfDate, undefined, ctx.scope.baseCurrency);
    const labelFilter = labels ? historyNote(labels, chart.excluded, { isBalanced: tb.isBalanced, offByCents: Number(tb.totalDebit) - Number(tb.totalCredit) }) : undefined;
    const rows: ReportRow[] = tb.accounts
      .filter(a => a.debit !== 0 || a.credit !== 0)
      .sort((a, b) => (a.code || a.name).localeCompare(b.code || b.name))
      .map(acc => ({
        id: `acc:${acc.id}`,
        cells: { code: acc.code ?? '', account: acc.name, type: acc.type, debitCents: acc.debit, creditCents: acc.credit },
        drilldown: { kind: 'account', targetId: acc.id, ...(asOfDate ? { endDate: asOfDate } : {}) },
      }));

    return {
      rows,
      totals: { code: '', account: 'Total', type: tb.isBalanced ? 'Balanced' : 'Unbalanced', debitCents: tb.totalDebit, creditCents: tb.totalCredit },
      metadata: {
        totalDebitCents: tb.totalDebit,
        totalCreditCents: tb.totalCredit,
        isBalanced: tb.isBalanced,
        orphanedLineCount: tb.orphanedLines.length,
      },
      scope: { period: asOfDate ? { asOfDate, endDate: asOfDate } : {}, ...(labelFilter ? { labelFilter } : {}) },
    };
  },
});

export const cashFlowStatementReport = defineReport({
  id: 'cash-flow-statement',
  title: registeredReportsRows['registeredReportsService.cash-flow-statement.title'].en,
  titleHe: registeredReportsRows['registeredReportsService.cash-flow-statement.title'].he,
  titleEs: registeredReportsRows['registeredReportsService.cash-flow-statement.title'].es,
  category: 'financial_statement',
  description: 'Operating, investing, and financing cash inflows, outflows, and net cash change.',
  paramsSchema: z
    .object({ startDate: dayParam.optional(), endDate: dayParam.optional(), labels: labelsParam.optional() })
    .strict()
    .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, { message: 'startDate must be on or before endDate', path: ['endDate'] }),
  contract: {
    dates: 'period', basis: ['cash'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable',
    labels: { ...LEDGER_LABELS, openingBalancesWithLabels: 'not-applicable' },
    notes: 'With a label filter an entry keeps its matching lines plus its unlabelled lines (its bank line) unless another value of the same labels is on it; then only the matching lines. Cash that cannot be attributed to the filter (an unlabelled bank line for lines inside and outside it, or cash-only lines that do not net to zero) is shown on its own Unexplained cash row and in metadata.unexplainedCashCents, never a refusal.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredReportsService', [['section', 'section2', 'text'], ['inflowCents', 'inflows', 'money_cents'], ['outflowCents', 'outflows', 'money_cents'], ['netCents', 'netCashFlow', 'money_cents']]),
  emptyMessage: 'No cash movements recorded in the selected period.',
  async compute(ctx, { startDate, endDate, labels: labelText }) {
    const labels = await reportLabels(ctx, labelText);
    const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(ctx.db, ctx.scope.workspaceId, startDate, endDate);
    let scoped: typeof transactions;
    try {
      scoped = scopeCashFlowEntries(accounts, transactions, labels, ctx.scope.baseCurrency, { startDate, endDate });
    } catch (err) {
      if (err instanceof LabelFilterRefusal) throw new ReportRegistryError(400, err.code, err.message, err.details);
      throw err;
    }
    const cf = computeCashFlow(accounts, scoped, startDate, endDate, ctx.scope.baseCurrency);
    const labelFilter = labels ? activityNote(labels) : undefined;
    if (labelFilter && cf.unexplainedCash.count > 0) {
      const n = cf.unexplainedCash.count;
      labelFilter.note += ` Cash of ${n} entr${n === 1 ? 'y' : 'ies'} could not be attributed to this filter and is shown on the Unexplained cash row.`;
    }
    const secs = [
      ['operating', 'Operating Activities', cf.operating],
      ['investing', 'Investing Activities', cf.investing],
      ['financing', 'Financing Activities', cf.financing],
    ] as const;
    // F-26: each section row is followed by its lines. Every line carries its section (and says when it
    // could not be placed), so a figure can be checked against the entry that made it.
    const rows: ReportRow[] = [
      ...secs.flatMap(([k, label, s]) => {
        const summary: ReportRow = {
          id: `section:${k}`,
          cells: { section: label, inflowCents: s.inflow, outflowCents: s.outflow, netCents: s.total },
        };
        const lines: ReportRow[] = s.lines.map((line, index) => ({
          id: `line:${k}:${line.transactionId}:${index}`,
          depth: 1,
          cells: {
            section: `${label} — ${line.description || line.transactionId}${line.date ? ` (${line.date})` : ''}${line.unplaced ? ' (not placed)' : ''}`,
            inflowCents: line.amount > 0 ? line.amount : 0,
            outflowCents: line.amount < 0 ? -line.amount : 0,
            netCents: line.amount,
          },
          ...(line.transactionId ? { drilldown: { kind: 'transaction' as const, targetId: line.transactionId, ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } } : {}),
        }));
        return [summary, ...lines];
      }),
      ...(cf.unexplained.total !== 0 || cf.unexplainedCash.count > 0 ? [{
        id: 'section:unexplained',
        cells: { section: cf.unexplained.name, inflowCents: cf.unexplained.inflow, outflowCents: cf.unexplained.outflow, netCents: cf.unexplained.total },
      }] : []),
    ];
    return {
      rows,
      totals: {
        section: 'Net Change in Cash',
        inflowCents: cf.operating.inflow + cf.investing.inflow + cf.financing.inflow + cf.unexplained.inflow,
        outflowCents: cf.operating.outflow + cf.investing.outflow + cf.financing.outflow + cf.unexplained.outflow,
        netCents: cf.netChange,
      },
      metadata: {
        operatingNetCents: cf.operating.total,
        investingNetCents: cf.investing.total,
        financingNetCents: cf.financing.total,
        unexplainedCashCents: cf.unexplained.total,
        unexplainedCashCount: cf.unexplainedCash.count,
        netChangeCents: cf.netChange,
        unplacedCount: cf.unplaced.count,
        unplacedAmountCents: cf.unplaced.amount,
      },
      scope: { basis: 'cash', period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labelFilter ? { labelFilter } : {}) },
    };
  },
});

registerReport(profitAndLossReport);
registerReport(balanceSheetReport);
registerReport(trialBalanceReport);
registerReport(cashFlowStatementReport);
registerReport(arAgingSummaryReport);
registerReport(apAgingSummaryReport);
registerReport(generalLedgerReport);
registerReport(salesByCustomerReport);
registerPartnerReport(salesByProductReport);
registerReport(expensesByVendorReport);
registerReport(budgetVsActualReport);
registerReport(taxSummaryReport);
registerReport(inventoryValuationReport);
registerReport(paymentLedgerReport);
registerReport(monthEndChecklistReport);
registerReport(profitabilityReport);
registerReport(depreciationLedgerReport);
registerReport(vendor1099Report);
registerReport(vendorWithholdingReport);
registerReport(booksOverviewReport);
registerReport(openInvoicesReport);
registerReport(openBillsReport);

export async function executeRegisteredReport(
  readScope: ReportReadScope,
  user: RequestUser,
  workspaceId: string,
  reportId: string,
  rawParams: Record<string, unknown> = {},
  options: { now?: () => Date } = {},
): Promise<ReportOutput> {
  const globalDef = getRegisteredReport(reportId);
  const partnerDef = globalDef ? undefined : getPartnerReport(reportId);
  const def = globalDef ?? partnerDef;
  if (!def || (partnerDef && !(user as { agentGrantId?: string }).agentGrantId)) throw new ReportRegistryError(404, 'REPORT_NOT_FOUND', `Unknown registered report: ${reportId}`);

  const { data: wsData } = await readScope.authorize(workspaceId, user);
  const parsed = def.paramsSchema.safeParse(rawParams);
  if (!parsed.success) throw new ReportRegistryError(400, 'INVALID_INPUT', `Invalid report parameters. This report takes: ${reportParameterNames(reportId).join(', ')}`, parsed.error.issues);

  const wsRecord = (wsData ?? {}) as Record<string, unknown>;
  const rawCcy = typeof wsRecord.currency === 'string' ? wsRecord.currency.trim().toUpperCase() : '';
  if (!rawCcy) throw new ReportRegistryError(400, 'MISSING_WORKSPACE_CURRENCY', 'Workspace base currency is required');

  const baseScope: ReportScope = {
    workspaceId,
    baseCurrency: rawCcy,
    timezone: String(wsRecord.timezone || 'UTC'),
    fiscalYearStartMonth: typeof wsRecord.fiscalYearStartMonth === 'number' ? wsRecord.fiscalYearStartMonth : 1,
    basis: 'accrual',
    ...(readScope.db.sandboxId ? { sandboxId: readScope.db.sandboxId } : {}),
  };

  const computed = await def.compute({ db: readScope.db, scope: baseScope, workspaceData: wsRecord }, parsed.data);
  return {
    reportId: def.id,
    title: def.title,
    ...(def.titleHe ? { titleHe: def.titleHe } : {}),
    ...(def.titleEs ? { titleEs: def.titleEs } : {}),
    category: def.category,
    scope: {
      ...baseScope,
      ...(computed.scope?.basis ? { basis: computed.scope.basis } : {}),
      ...(computed.scope?.period ? { period: computed.scope.period } : {}),
      ...(computed.scope?.labelFilter ? { labelFilter: computed.scope.labelFilter } : {}),
    },
    generatedAt: (options.now ?? (() => new Date()))().toISOString(),
    columns: def.columns,
    rows: computed.rows,
    ...(computed.totals ? { totals: computed.totals } : {}),
    emptyMessage: def.emptyMessage,
    ...(computed.metadata ? { metadata: computed.metadata as Record<string, unknown> } : {}),
    provenance: serverProvenance(),
  };
}
