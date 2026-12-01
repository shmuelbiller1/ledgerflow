/**
 * Declarative `ReportRegistry` & built-in canonical report definitions (`#1073 §6 RPT-1`).
 *
 * One `defineReport()` contract powers:
 *  - `GET /api/v1/reports/registry` & `GET /api/v1/reports/registry/:reportId` (JSON + CSV)
 *  - `sdk/ledgerflowClient.ts` (`listReports`, `runReport`, `exportReportCsv`)
 *  - Flo's `run_report` tool (`report: "registry/<id>"`) on both live and `SBX-1` sandbox books
 *  - `<RegisteredReportView />` and scheduled report summaries (`AUD-01` parity).
 */
import { z } from 'zod';
import type { ChartAccount } from '../../types';
import type { RequestUser } from '../auth/requestUser';
import type { Firestore } from '../db/firestore';
import type { ReportReadScope } from '../reports/readScope';
import { serverProvenance } from '../../lib/reportProvenance';
import {
  computeBalanceSheet,
  computeCashFlow,
  computeProfitAndLoss,
  computeTrialBalance,
} from '../reports/computeReports';
import { cashBasisBalanceSheet, cashBasisEntries, type CashBasisPayment } from '../reports/cashBasis';
import { openingBefore } from '../reports/reportOpening';
import type {
  ReportOutput,
  ReportRow,
  ReportScope,
} from '../reports/registry';
import {
  dayParam,
  defineReport,
  getRegisteredReport,
  listRegisteredReportsMetadata,
  loadWorkspaceAccountsAndTransactions,
  registerReport,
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
  registerReport,
  ReportRegistryError,
  salesByCustomerReport,
  taxSummaryReport,
  type RegisteredReportDefinition,
  type ReportComputationResult,
  type ReportComputeContext,
};

async function loadCashPaymentsForReport(db: Firestore, workspaceId: string): Promise<CashBasisPayment[]> {
  const payments = (await db.collection('payments').where('workspaceId', '==', workspaceId).get())
    .docs.map(d => ({ ...d.data(), id: d.id }) as CashBasisPayment);
  const advanceRows = (
    await db
      .collection('paymentAllocations')
      .where('workspaceId', '==', workspaceId)
      .where('kind', '==', 'advance_application')
      .get()
  ).docs.map(
    d => d.data() as { sourceId?: string; documentId?: string; documentType?: 'invoice' | 'bill'; date?: string },
  );
  const applicationsByPayment = new Map<string, CashBasisPayment['applications']>();
  for (const r of advanceRows) {
    if (!r.sourceId || !r.documentId || !r.date) continue;
    const list = applicationsByPayment.get(r.sourceId) ?? [];
    list.push({ documentId: r.documentId, documentType: r.documentType || 'invoice', date: r.date });
    applicationsByPayment.set(r.sourceId, list);
  }
  for (const p of payments) {
    const applications = applicationsByPayment.get(p.id);
    if (applications) p.applications = applications;
  }
  return payments;
}

// ---------------------------------------------------------------------------
// 6 Built-in Canonical Reports
// ---------------------------------------------------------------------------

const profitAndLossParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
    basis: z.enum(['accrual', 'cash']).default('accrual'),
  })
  .strict();

export const profitAndLossReport = defineReport({
  id: 'profit-and-loss',
  title: 'Profit & Loss',
  titleHe: 'דוח רווח והפסד',
  category: 'financial_statement',
  description: 'Income, cost of goods sold, operating expenses, gross profit, and net income over a period.',
  paramsSchema: profitAndLossParams,
  columns: [
    { id: 'code', header: 'Code', headerHe: 'קוד', kind: 'text', align: 'left' },
    { id: 'account', header: 'Account', headerHe: 'חשבון', kind: 'text', align: 'left' },
    { id: 'section', header: 'Section', headerHe: 'סעיף', kind: 'text', align: 'left' },
    { id: 'amountCents', header: 'Amount', headerHe: 'סכום', kind: 'money_cents', align: 'right' },
  ],
  emptyMessage: 'No posted income or expense activity in the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { startDate, endDate, basis } = params;
    let pl: ReturnType<typeof computeProfitAndLoss>;
    let leftOut = 0;

    if (basis === 'cash') {
      const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(
        ctx.db,
        workspaceId,
        undefined,
        endDate,
      );
      const payments = await loadCashPaymentsForReport(ctx.db, workspaceId);
      const converted = cashBasisEntries(accounts, transactions, payments, baseCurrency, endDate);
      leftOut = converted.leftOut;
      pl = computeProfitAndLoss(accounts, converted.entries, startDate, endDate, baseCurrency);
    } else {
      const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(
        ctx.db,
        workspaceId,
        startDate,
        endDate,
      );
      pl = computeProfitAndLoss(accounts, transactions, startDate, endDate, baseCurrency);
    }

    const rows: ReportRow[] = [];
    const pushSection = (
      sectionLabel: string,
      entries: Record<string, { name: string; code?: string; balance: number }>,
    ) => {
      const sorted = Object.entries(entries)
        .filter(([, acc]) => acc.balance !== 0)
        .sort((a, b) => (a[1].code || a[1].name).localeCompare(b[1].code || b[1].name));
      for (const [accId, acc] of sorted) {
        rows.push({
          id: `acc:${accId}`,
          depth: 1,
          cells: {
            code: acc.code ?? '',
            account: acc.name,
            section: sectionLabel,
            amountCents: acc.balance,
          },
          drilldown: { kind: 'account', targetId: accId, ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
        });
      }
    };

    pushSection('Income', pl.income.accounts);
    if (pl.income.total !== 0 || rows.length > 0) {
      rows.push({
        id: 'subtotal:income',
        emphasis: 'subtotal',
        cells: { code: '', account: 'Total Income', section: 'Income', amountCents: pl.income.total },
      });
    }
    pushSection('Cost of Goods Sold', pl.cogs.accounts);
    if (pl.cogs.total !== 0) {
      rows.push({
        id: 'subtotal:cogs',
        emphasis: 'subtotal',
        cells: { code: '', account: 'Total Cost of Goods Sold', section: 'Cost of Goods Sold', amountCents: pl.cogs.total },
      });
    }
    if (pl.income.total !== 0 || pl.cogs.total !== 0) {
      rows.push({
        id: 'subtotal:gross-profit',
        emphasis: 'subtotal',
        cells: { code: '', account: 'Gross Profit', section: 'Summary', amountCents: pl.grossProfit },
      });
    }
    pushSection('Operating Expenses', pl.expense.accounts);
    if (pl.expense.total !== 0) {
      rows.push({
        id: 'subtotal:expense',
        emphasis: 'subtotal',
        cells: { code: '', account: 'Total Operating Expenses', section: 'Operating Expenses', amountCents: pl.expense.total },
      });
    }

    return {
      rows,
      totals: {
        code: '',
        account: 'Net Income',
        section: 'Summary',
        amountCents: pl.netIncome,
      },
      metadata: {
        incomeTotalCents: pl.income.total,
        cogsTotalCents: pl.cogs.total,
        grossProfitCents: pl.grossProfit,
        expenseTotalCents: pl.expense.total,
        netIncomeCents: pl.netIncome,
        ...(basis === 'cash' ? { leftOut } : {}),
      },
      scope: {
        basis,
        period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
      },
    };
  },
});

const balanceSheetParams = z
  .object({
    endDate: dayParam.optional(),
    basis: z.enum(['accrual', 'cash']).default('accrual'),
  })
  .strict();

export const balanceSheetReport = defineReport({
  id: 'balance-sheet',
  title: 'Balance Sheet',
  titleHe: 'מאזן',
  category: 'financial_statement',
  description: 'Assets, liabilities, equity, retained/net income, and accounting equation check as of a date.',
  paramsSchema: balanceSheetParams,
  columns: [
    { id: 'code', header: 'Code', headerHe: 'קוד', kind: 'text', align: 'left' },
    { id: 'account', header: 'Account', headerHe: 'חשבון', kind: 'text', align: 'left' },
    { id: 'section', header: 'Section', headerHe: 'סעיף', kind: 'text', align: 'left' },
    { id: 'balanceCents', header: 'Balance', headerHe: 'יתרה', kind: 'money_cents', align: 'right' },
  ],
  emptyMessage: 'No non-zero asset, liability, or equity balances as of the selected date.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { endDate, basis } = params;
    let bs: ReturnType<typeof computeBalanceSheet>;
    let accountsById = new Map<string, ChartAccount>();

    if (basis === 'accrual' && endDate) {
      const fast = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, endDate, endDate);
      const opening = await openingBefore(ctx.db, workspaceId, fast.accounts, endDate, { gross: true });
      if (opening) {
        accountsById = new Map(fast.accounts.map(a => [a.id, a]));
        bs = computeBalanceSheet(fast.accounts, fast.transactions, endDate, opening.accounts, baseCurrency);
      } else {
        const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
        accountsById = new Map(full.accounts.map(a => [a.id, a]));
        bs = computeBalanceSheet(full.accounts, full.transactions, endDate, undefined, baseCurrency);
      }
    } else {
      const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
      accountsById = new Map(full.accounts.map(a => [a.id, a]));
      if (basis === 'cash') {
        const payments = await loadCashPaymentsForReport(ctx.db, workspaceId);
        bs = cashBasisBalanceSheet(full.accounts, full.transactions, payments, endDate, baseCurrency);
      } else {
        bs = computeBalanceSheet(full.accounts, full.transactions, endDate, undefined, baseCurrency);
      }
    }

    const rows: ReportRow[] = [];
    const appendGroup = (sectionName: string, map: Record<string, number>) => {
      const entries = Object.entries(map)
        .filter(([, cents]) => cents !== 0)
        .sort((a, b) => {
          const accA = accountsById.get(a[0]);
          const accB = accountsById.get(b[0]);
          return (accA?.code || accA?.name || a[0]).localeCompare(accB?.code || accB?.name || b[0]);
        });
      for (const [accId, cents] of entries) {
        const acc = accountsById.get(accId);
        rows.push({
          id: `acc:${accId}`,
          depth: 1,
          cells: {
            code: acc?.code ?? '',
            account: acc?.name ?? accId,
            section: sectionName,
            balanceCents: cents,
          },
          drilldown: { kind: 'account', targetId: accId, ...(endDate ? { endDate } : {}) },
        });
      }
    };

    appendGroup('Assets', bs.assets);
    rows.push({
      id: 'subtotal:assets',
      emphasis: 'subtotal',
      cells: { code: '', account: 'Total Assets', section: 'Assets', balanceCents: bs.totalAssets },
    });
    appendGroup('Liabilities', bs.liabilities);
    rows.push({
      id: 'subtotal:liabilities',
      emphasis: 'subtotal',
      cells: { code: '', account: 'Total Liabilities', section: 'Liabilities', balanceCents: bs.totalLiabilities },
    });
    appendGroup('Equity', bs.equity);
    if (bs.netIncome !== 0) {
      rows.push({
        id: 'equity:net-income',
        depth: 1,
        cells: { code: '', account: 'Net Income', section: 'Equity', balanceCents: bs.netIncome },
      });
    }
    rows.push({
      id: 'subtotal:equity',
      emphasis: 'subtotal',
      cells: { code: '', account: 'Total Equity (incl. Net Income)', section: 'Equity', balanceCents: bs.totalEquity + bs.netIncome },
    });

    return {
      rows,
      totals: {
        code: '',
        account: 'Total Liabilities & Equity',
        section: 'Summary',
        balanceCents: bs.totalClaims,
      },
      metadata: {
        totalAssetsCents: bs.totalAssets,
        totalLiabilitiesCents: bs.totalLiabilities,
        totalEquityCents: bs.totalEquity,
        netIncomeCents: bs.netIncome,
        totalClaimsCents: bs.totalClaims,
        isBalanced: bs.isBalanced,
        orphanedLineCount: bs.orphanedLines.length,
      },
      scope: {
        basis,
        period: endDate ? { asOfDate: endDate, endDate } : {},
      },
    };
  },
});

const trialBalanceParams = z
  .object({
    asOfDate: dayParam.optional(),
  })
  .strict();

export const trialBalanceReport = defineReport({
  id: 'trial-balance',
  title: 'Trial Balance',
  titleHe: 'מאזן בוחן',
  category: 'ledger',
  description: 'Gross debit and credit totals for every chart account with double-entry balance verification.',
  paramsSchema: trialBalanceParams,
  columns: [
    { id: 'code', header: 'Code', headerHe: 'קוד', kind: 'text', align: 'left' },
    { id: 'account', header: 'Account', headerHe: 'חשבון', kind: 'text', align: 'left' },
    { id: 'type', header: 'Type', headerHe: 'סוג', kind: 'text', align: 'left' },
    { id: 'debitCents', header: 'Debit', headerHe: 'חובה', kind: 'money_cents', align: 'right' },
    { id: 'creditCents', header: 'Credit', headerHe: 'זכות', kind: 'money_cents', align: 'right' },
  ],
  emptyMessage: 'No posted debits or credits up to the selected date.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { asOfDate } = params;
    const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(
      ctx.db,
      workspaceId,
      undefined,
      asOfDate,
    );
    const tb = computeTrialBalance(accounts, transactions, asOfDate, undefined, baseCurrency);

    const rows: ReportRow[] = tb.accounts
      .filter(a => a.debit !== 0 || a.credit !== 0)
      .sort((a, b) => (a.code || a.name).localeCompare(b.code || b.name))
      .map(acc => ({
        id: `acc:${acc.id}`,
        cells: {
          code: acc.code ?? '',
          account: acc.name,
          type: acc.type,
          debitCents: acc.debit,
          creditCents: acc.credit,
        },
        drilldown: { kind: 'account', targetId: acc.id, ...(asOfDate ? { endDate: asOfDate } : {}) },
      }));

    return {
      rows,
      totals: {
        code: '',
        account: 'Total',
        type: tb.isBalanced ? 'Balanced' : 'Unbalanced',
        debitCents: tb.totalDebit,
        creditCents: tb.totalCredit,
      },
      metadata: {
        totalDebitCents: tb.totalDebit,
        totalCreditCents: tb.totalCredit,
        isBalanced: tb.isBalanced,
        orphanedLineCount: tb.orphanedLines.length,
      },
      scope: {
        period: asOfDate ? { asOfDate, endDate: asOfDate } : {},
      },
    };
  },
});

const cashFlowParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
  })
  .strict();

export const cashFlowStatementReport = defineReport({
  id: 'cash-flow-statement',
  title: 'Statement of Cash Flows',
  titleHe: 'דוח תזרים מזומנים',
  category: 'financial_statement',
  description: 'Operating, investing, and financing cash inflows, outflows, and net cash change.',
  paramsSchema: cashFlowParams,
  columns: [
    { id: 'section', header: 'Section', headerHe: 'פעילות', kind: 'text', align: 'left' },
    { id: 'inflowCents', header: 'Inflows', headerHe: 'תקבולים', kind: 'money_cents', align: 'right' },
    { id: 'outflowCents', header: 'Outflows', headerHe: 'תשלומים', kind: 'money_cents', align: 'right' },
    { id: 'netCents', header: 'Net Cash Flow', headerHe: 'תזרים נטו', kind: 'money_cents', align: 'right' },
  ],
  emptyMessage: 'No cash movements recorded in the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { startDate, endDate } = params;
    const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(
      ctx.db,
      workspaceId,
      startDate,
      endDate,
    );
    const cf = computeCashFlow(accounts, transactions, startDate, endDate, baseCurrency);

    const rows: ReportRow[] = [
      {
        id: 'section:operating',
        cells: {
          section: 'Operating Activities',
          inflowCents: cf.operating.inflow,
          outflowCents: cf.operating.outflow,
          netCents: cf.operating.total,
        },
      },
      {
        id: 'section:investing',
        cells: {
          section: 'Investing Activities',
          inflowCents: cf.investing.inflow,
          outflowCents: cf.investing.outflow,
          netCents: cf.investing.total,
        },
      },
      {
        id: 'section:financing',
        cells: {
          section: 'Financing Activities',
          inflowCents: cf.financing.inflow,
          outflowCents: cf.financing.outflow,
          netCents: cf.financing.total,
        },
      },
    ];

    return {
      rows,
      totals: {
        section: 'Net Change in Cash',
        inflowCents: cf.operating.inflow + cf.investing.inflow + cf.financing.inflow,
        outflowCents: cf.operating.outflow + cf.investing.outflow + cf.financing.outflow,
        netCents: cf.netChange,
      },
      metadata: {
        operatingNetCents: cf.operating.total,
        investingNetCents: cf.investing.total,
        financingNetCents: cf.financing.total,
        netChangeCents: cf.netChange,
      },
      scope: {
        basis: 'cash',
        period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
      },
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
registerReport(expensesByVendorReport);
registerReport(budgetVsActualReport);
registerReport(taxSummaryReport);
registerReport(inventoryValuationReport);
registerReport(paymentLedgerReport);

/**
 * Executes a registered report inside the caller's authorized `ReportReadScope`
 * (live PostgreSQL or `SBX-1` sandbox books).
 */
export async function executeRegisteredReport(
  readScope: ReportReadScope,
  user: RequestUser,
  workspaceId: string,
  reportId: string,
  rawParams: Record<string, unknown> = {},
  options: { now?: () => Date } = {},
): Promise<ReportOutput> {
  const definition = getRegisteredReport(reportId);
  if (!definition) {
    throw new ReportRegistryError(404, 'REPORT_NOT_FOUND', `Unknown registered report: ${reportId}`);
  }

  const { data: wsData } = await readScope.authorize(workspaceId, user);
  const parsed = definition.paramsSchema.safeParse(rawParams);
  if (!parsed.success) {
    throw new ReportRegistryError(400, 'INVALID_INPUT', 'Invalid report parameters', parsed.error.issues);
  }

  const wsRecord = (wsData ?? {}) as Record<string, unknown>;
  const rawWsCurrency = typeof wsRecord.currency === 'string' ? wsRecord.currency.trim().toUpperCase() : '';
  if (!rawWsCurrency) {
    throw new ReportRegistryError(400, 'MISSING_WORKSPACE_CURRENCY', 'Workspace base currency is required');
  }
  const baseScope: ReportScope = {
    workspaceId,
    baseCurrency: rawWsCurrency,
    timezone: String(wsRecord.timezone || 'UTC'),
    fiscalYearStartMonth: typeof wsRecord.fiscalYearStartMonth === 'number' ? wsRecord.fiscalYearStartMonth : 1,
    basis: 'accrual',
    ...(readScope.db.sandboxId ? { sandboxId: readScope.db.sandboxId } : {}),
  };

  const nowDate = (options.now ?? (() => new Date()))();
  const computed = await definition.compute({ db: readScope.db, scope: baseScope, workspaceData: wsRecord }, parsed.data);

  const mergedScope: ReportScope = {
    ...baseScope,
    ...(computed.scope?.basis ? { basis: computed.scope.basis } : {}),
    ...(computed.scope?.period ? { period: computed.scope.period } : {}),
    ...(computed.scope?.labelFilter ? { labelFilter: computed.scope.labelFilter } : {}),
  };

  return {
    reportId: definition.id,
    title: definition.title,
    ...(definition.titleHe ? { titleHe: definition.titleHe } : {}),
    category: definition.category,
    scope: mergedScope,
    generatedAt: nowDate.toISOString(),
    columns: definition.columns,
    rows: computed.rows,
    ...(computed.totals ? { totals: computed.totals } : {}),
    emptyMessage: definition.emptyMessage,
    ...(computed.metadata ? { metadata: computed.metadata as Record<string, unknown> } : {}),
    provenance: serverProvenance(),
  };
}
