import { z } from './validation';
import { reportWords } from '../locales/areas/report-words';
import { reportShared } from '../locales/areas/report-shared';

export const PACK_REPORTS = {
  get pl() { return reportShared.t('reportPack.profitLoss'); }, get bs() { return reportShared.t('reportPack.balanceSheet'); }, get ar() { return reportShared.t('reportPack.receivablesAging'); },
  get tb() { return reportWords.t('accountantExportPack.trialBalance'); }, get cf() { return reportWords.t('reportPack.cashFlow'); }, get ap() { return reportWords.t('reportPack.payablesAging'); },
  get budget() { return reportWords.t('reportPack.budgetVsActual'); }, get stock() { return reportWords.t('reportPack.stockHandAge'); },
  // C-50: the period's tax summary (registered report tax-summary), one line per tax jurisdiction/rate.
  get tax() { return reportWords.t('reportPack.taxSummary'); },
  // C-64: the Israel VAT return figures, one block per Israeli registration (computed like the VAT screen).
  get ilvat() { return reportWords.t('reportPack.israelVatReturn'); },
} as const;
export type PackReport = keyof typeof PACK_REPORTS;
export interface PackRow { id: string; label: string; cents: number; total?: boolean }
export interface PackSection { kind: PackReport; rows: PackRow[]; warnings: string[] }
const amount = z.number().int().safe();
const accounts = z.record(z.string(), z.object({ name: z.string(), code: z.string().optional(), balance: amount }));
const group = z.object({ total: amount, accounts });
const balances = z.record(z.string(), amount);
const plSchema = z.object({ income: group, cogs: group, expense: group, grossProfit: amount, netIncome: amount });
const bsSchema = z.object({ assets: balances, liabilities: balances, equity: balances, totalAssets: amount,
  totalLiabilities: amount, totalEquity: amount, netIncome: amount, totalClaims: amount, isBalanced: z.boolean(),
  orphanedLines: z.array(z.unknown()).optional() });
const agingSchema = z.object({ current: amount, '1-30': amount, '31-60': amount, '61-90': amount, '90+': amount, total: amount });
const tbSchema = z.object({ accounts: z.array(z.object({ name: z.string(), code: z.string().optional(), debit: amount, credit: amount, netSigned: amount })), totalDebit: amount, totalCredit: amount, isBalanced: z.boolean() });
const flowGroup = z.object({ total: amount, inflow: amount, outflow: amount, items: z.array(z.object({ name: z.string(), amount })) });
const cfSchema = z.object({ operating: flowGroup, investing: flowGroup, financing: flowGroup, netChange: amount });
/** C-84: the budget screen's own answer (GET /reports/budget-vs-actual), in cents, one month */
const budgetSchema = z.array(z.object({ accountId: z.string().nullish(), accountCode: z.string().nullish(), accountName: z.string(), kind: z.enum(['income', 'cost']).optional(), budget: amount, actual: amount, variance: amount, percent: z.number() }));
/** C-84: the stock screen's own answer (GET /reports/stock-aging); quantity is units, the value is money.
 *  The age buckets are carried through: "stock on hand by age" must keep which units are old. */
const ageBuckets = z.record(z.string(), z.number()).optional();
const stockSchema = z.object({ asOf: z.string(), items: z.array(z.object({
  itemName: z.string(), quantity: z.number(), valueCents: amount, unknownAge: z.number().optional(),
  buckets: ageBuckets, oldestDays: z.number().nullable().optional(), lastSold: z.string().nullable().optional(),
  daysSinceSold: z.number().nullable().optional(),
})) });
/** C-50: the registered tax-summary report's own answer (GET /reports/registry/tax-summary). */
const taxRowSchema = z.object({ id: z.string().optional(), cells: z.object({
  direction: z.string(), taxName: z.string(), documentCount: z.number().int().safe().optional(),
  taxableBaseCents: amount.nullable().optional(), taxCents: amount,
}) });
const taxSummarySchema = z.object({
  rows: z.array(taxRowSchema),
  metadata: z.object({
    outputTaxCents: amount.optional(), inputTaxCents: amount.optional(),
    recoverableInputTaxCents: amount.optional(), inputTaxInCostCents: amount.optional(),
    netTaxLiabilityCents: amount.optional(), documentCount: z.number().int().safe().optional(),
  }).optional(),
  totals: z.object({ taxCents: amount.nullable().optional() }).optional(),
});
/** C-64: one registration's Israel VAT return, the shape `israelVatReturn` produces (the VAT screen's figures). */
const ilVatReturnSchema = z.object({
  registration: z.string().min(1),
  taxableSalesCents: amount, outputVatCents: amount, zeroRatedSalesCents: amount, exemptSalesCents: amount,
  fixedAssetInputVatCents: amount, otherInputVatCents: amount, toPayCents: amount,
  documentCount: z.number().int().safe().optional(),
  /** counted bills that mix equipment and operating lines (their input VAT is under "other") */
  mixedBills: z.number().int().nonnegative().safe().optional(),
});
/** the bucket order the stock screen uses (src/lib/stockMoves.ts AGE_BUCKETS), for printing */
const STOCK_BUCKETS = (): ReadonlyArray<readonly [string, string]> => [
  ['d30', reportWords.t('reportPack.030Days')], ['d90', reportWords.t('reportPack.3190Days')], ['d180', reportWords.t('reportPack.91180Days')], ['d365', reportWords.t('reportPack.181365Days')], ['older', reportWords.t('reportPack.overYear')],
];

/** Presentation only: preserve the single-report server totals, never reconstruct financial history. */
export function packSection(kind: PackReport, input: unknown, names: Record<string, string>): PackSection {
  const rows: PackRow[] = [], warnings: string[] = [];
  const row = (label: string, cents: number, total = false) => rows.push({ id: `${rows.length}:${label}`, label, cents, total });
  if (kind === 'pl') {
    const data = plSchema.parse(input);
    for (const [key, total] of [['income', reportWords.t('reportPack.totalIncome')], ['cogs', reportWords.t('reportPack.totalCostGoods')], ['expense', reportWords.t('reportPack.totalExpenses')]] as const) {
      for (const account of Object.values(data[key].accounts)) row(`${account.code ? `${account.code} · ` : ''}${account.name}`, account.balance);
      row(total, data[key].total, true);
    }
    row(reportWords.t('groupSummaryExport.grossProfit'), data.grossProfit, true); row(reportWords.t('groupSummaryExport.netIncome'), data.netIncome, true);
  } else if (kind === 'bs') {
    const data = bsSchema.parse(input);
    for (const [key, total, label, totalLabel] of [['assets', 'totalAssets', reportWords.t('dashboardOverview.assets'), reportWords.t('groupSummaryExport.totalAssets')], ['liabilities', 'totalLiabilities', reportWords.t('dashboardOverview.liabilities'), reportWords.t('groupSummaryExport.totalLiabilities')], ['equity', 'totalEquity', reportWords.t('reportColumns.equity'), reportWords.t('reportPack.totalEquity')]] as const) {
      for (const [id, cents] of Object.entries(data[key])) row(`${label} · ${names[id] || id}`, cents);
      row(totalLabel, data[total], true);
    }
    row(reportWords.t('reportColumns.currentEarnings'), data.netIncome, true); row(reportWords.t('reportPack.totalLiabilitiesEquityIncludingEarnings'), data.totalClaims, true);
    if (!data.isBalanced) warnings.push(reportWords.t('reportPack.balanceSheetNotBalanced'));
    if (data.orphanedLines?.length) warnings.push(reportWords.t('reportPack.postingLinesReferenceMissingAccounts', { count: data.orphanedLines.length }));
  } else if (kind === 'ar' || kind === 'ap') {
    const data = agingSchema.parse(input);
    for (const key of ['current', '1-30', '31-60', '61-90', '90+'] as const) row(key === 'current' ? reportWords.t('reportPack.notOverdue') : reportWords.t('reportPack.daysOverdue', { key }), data[key]);
    row(reportWords.t('reportPack.totalOutstanding'), data.total, true);
  } else if (kind === 'tb') {
    const data = tbSchema.parse(input);
    for (const account of data.accounts) {
      const name = `${account.code ? `${account.code} · ` : ''}${account.name}`;
      row(reportWords.t('reportPack.debit', { name }), account.debit); row(reportWords.t('reportPack.credit', { name }), account.credit);
    }
    row(reportWords.t('reportPack.totalDebit'), data.totalDebit, true); row(reportWords.t('reportPack.totalCredit'), data.totalCredit, true);
    if (!data.isBalanced) warnings.push(reportWords.t('reportPack.trialBalanceNotBalanced'));
  } else if (kind === 'budget') {
    const data = budgetSchema.parse(input);
    if (!data.length) warnings.push(reportWords.t('reportPack.noBudgetsSetMonthPack'));
    // The service answers one row per saved budget and gives each row its account's whole monthly
    // actual, so two budgets on one account would count the same spending twice. The account is the
    // unit: its budgets add up, its actual counts once, and the variance follows from those two.
    const byAccount = new Map<string, { accountName: string; accountRef: string; income: boolean; budgetCents: number; actualCents: number }>();
    for (const line of data) {
      // keyed by the resolved account id: two accounts may share a name (older responses carry no id)
      const key = line.accountId || `name:${line.accountName}`;
      const account = byAccount.get(key) || { accountName: line.accountName, accountRef: line.accountCode || line.accountId || '', income: line.kind === 'income', budgetCents: 0, actualCents: line.actual };
      account.budgetCents += line.budget;
      byAccount.set(key, account);
    }
    // income and costs are never added together
    const cost = { budget: 0, actual: 0 }, income = { budget: 0, actual: 0 };
    let over = 0, below = 0;
    const nameCount = new Map<string, number>();
    for (const { accountName } of byAccount.values()) nameCount.set(accountName, (nameCount.get(accountName) || 0) + 1);
    for (const { accountName: name, accountRef, ...account } of byAccount.values()) {
      // two accounts that share a name are told apart by their code (or id) so the pack never prints twin rows
      const accountName = (nameCount.get(name) || 0) > 1 && accountRef ? `${name} (${accountRef})` : name;
      const variance = account.budgetCents - account.actualCents;
      row(reportWords.t('reportPack.budget', { accountName }), account.budgetCents);
      row(reportWords.t('reportPack.actual', { accountName }), account.actualCents);
      row(reportWords.t('reportPack.variance', { accountName }), variance);
      const side = account.income ? income : cost;
      side.budget += account.budgetCents; side.actual += account.actualCents;
      if (account.income ? variance > 0 : variance < 0) { if (account.income) below += 1; else over += 1; }
    }
    const incomes = [...byAccount.values()].filter(account => account.income).length;
    const total = (budget: string, actual: string, variance: string, side: typeof cost) => {
      row(budget, side.budget, true); row(actual, side.actual, true); row(variance, side.budget - side.actual, true);
    };
    if (incomes) total(reportWords.t('reportPack.totalIncomeBudget'), reportWords.t('reportPack.totalIncomeActual'), reportWords.t('reportPack.totalIncomeVariance'), income);
    if (byAccount.size > incomes && incomes) total(reportWords.t('reportPack.totalCostBudget'), reportWords.t('reportPack.totalCostActual'), reportWords.t('reportPack.totalCostVariance'), cost);
    else if (byAccount.size > incomes) total(reportWords.t('reportPack.totalBudget'), reportWords.t('reportPack.totalActual'), reportWords.t('reportPack.totalVariance'), cost);
    if (data.length > byAccount.size) warnings.push(reportWords.t('reportPack.budgetsSavedAcrossAccountsEach', { count: data.length, count2: byAccount.size }));
    if (over) warnings.push(over === 1 ? reportWords.t('reportPack.1AccountOverBudgetMonth') : reportWords.t('reportPack.accountsOverBudgetMonth', { over }));
    if (below) warnings.push(below === 1 ? reportWords.t('reportPack.1IncomeAccountBelowBudget') : reportWords.t('reportPack.incomeAccountsBelowBudgetMonth', { below }));
  } else if (kind === 'stock') {
    const data = stockSchema.parse(input);
    if (!data.items.length) warnings.push(reportWords.t('reportPack.noItemHadStockHand', { asOf: data.asOf }));
    let total = 0, undated = 0;
    for (const item of data.items) {
      row(reportWords.t('reportPack.units', { itemName: item.itemName, quantity: item.quantity }), item.valueCents);
      total += item.valueCents;
      if ((item.unknownAge || 0) > 0) undated += 1;
      // the age of the units on hand is the point of this section: keep it in the pack
      for (const [key, label] of STOCK_BUCKETS()) {
        const units = item.buckets?.[key] || 0;
        if (units) row(reportWords.t('reportPack.units2', { itemName: item.itemName, label, units }), 0);
      }
      if ((item.unknownAge || 0) > 0) row(reportWords.t('reportPack.ageUnknownBeforeStockHistory', { itemName: item.itemName, unknownAge: String(item.unknownAge) }), 0);
      if (item.oldestDays !== null && item.oldestDays !== undefined) row(reportWords.t('reportPack.oldestUnitsDaysOld', { itemName: item.itemName, oldestDays: item.oldestDays }), 0);
    }
    if (data.items.length) row(reportWords.t('reportPack.totalStockHand'), total, true);
    if (undated) warnings.push(undated === 1 ? reportWords.t('reportPack.1ItemIncludesUnitsFrom') : reportWords.t('reportPack.itemsIncludeUnitsFromBefore', { undated }));
  } else if (kind === 'tax') {
    // C-50: the service's own buckets — one row per jurisdiction/rate, then the direction totals and
    // the net liability exactly as the registered report's metadata reports them.
    const data = taxSummarySchema.parse(input);
    let outputTaxCents = 0;
    let inputTaxCents = 0;
    for (const item of data.rows) {
      row(`${item.cells.direction === 'Output Tax (Sales)' ? reportWords.t('reportPack.outputTaxSales') : reportWords.t('reportPack.inputTaxPurchases')} · ${item.cells.taxName}`, item.cells.taxCents);
      if (item.cells.direction === 'Output Tax (Sales)') outputTaxCents += item.cells.taxCents;
      else inputTaxCents += -item.cells.taxCents;
    }
    const meta = data.metadata;
    const outputCents = meta?.outputTaxCents ?? outputTaxCents;
    // Total input tax is the tax on all purchases (what the detail rows above add up to). Only the
    // reclaimable part lowers what is owed, and the rest stays in the purchases' costs: both parts
    // are printed, so the total, its parts and the net liability agree on the page.
    const allInputCents = meta?.inputTaxCents ?? inputTaxCents;
    const reclaimableCents = meta?.recoverableInputTaxCents ?? allInputCents - (meta?.inputTaxInCostCents ?? 0);
    const netCents = meta?.netTaxLiabilityCents ?? outputCents - reclaimableCents;
    row(reportWords.t('reportPack.totalOutputTax'), outputCents, true);
    row(reportWords.t('reportPack.totalInputTax'), allInputCents, true);
    if (meta?.recoverableInputTaxCents !== undefined) row(reportWords.t('reportPack.claimableInputTax'), reclaimableCents);
    if (meta?.inputTaxInCostCents !== undefined) row(reportWords.t('reportPack.inputTaxInCosts'), meta.inputTaxInCostCents);
    row(reportWords.t('reportPack.netTaxLiability'), netCents, true);
  } else if (kind === 'ilvat') {
    // C-64: one block per Israeli registration; the figures are `israelVatReturn`'s own numbers,
    // passed in by the pack dialog exactly as the VAT screen computes them.
    const returns = z.array(ilVatReturnSchema).parse(input);
    let totalToPay = 0;
    for (const r of returns) {
      const prefix = returns.length > 1 ? `${r.registration} · ` : '';
      row(reportWords.t('reportPack.taxableSales', { prefix }), r.taxableSalesCents);
      row(reportWords.t('reportPack.outputVat', { prefix }), r.outputVatCents);
      row(reportWords.t('reportPack.zeroRatedSales', { prefix }), r.zeroRatedSalesCents);
      row(reportWords.t('reportPack.exemptSales', { prefix }), r.exemptSalesCents);
      row(reportWords.t('reportPack.inputVatFixedAssets', { prefix }), r.fixedAssetInputVatCents);
      row(reportWords.t('reportPack.inputVatOther', { prefix }), r.otherInputVatCents);
      row(reportWords.t('reportPack.totalInputVat', { prefix }), r.fixedAssetInputVatCents + r.otherInputVatCents);
      row(reportWords.t('reportPack.payRefund', { prefix }), r.toPayCents, true);
      totalToPay += r.toPayCents;
      if (r.mixedBills) warnings.push(r.mixedBills === 1 ? reportWords.t('reportPack.1BillMixesEquipmentOperating', { prefix }) : reportWords.t('reportPack.billsMixEquipmentOperatingExpense', { prefix, mixedBills: r.mixedBills }));
    }
    if (returns.length > 1) row(reportWords.t('reportPack.totalPayRefundAcrossRegistrations'), totalToPay, true);
  } else {
    const data = cfSchema.parse(input);
    for (const [key, inflow, outflow, total] of [
      ['operating', reportWords.t('reportPack.operatingInflow'), reportWords.t('reportPack.operatingOutflow'), reportWords.t('reportPack.totalOperating')],
      ['investing', reportWords.t('reportPack.investingInflow'), reportWords.t('reportPack.investingOutflow'), reportWords.t('reportPack.totalInvesting')],
      ['financing', reportWords.t('reportPack.financingInflow'), reportWords.t('reportPack.financingOutflow'), reportWords.t('reportPack.totalFinancing')],
    ] as const) {
      row(inflow, data[key].inflow); row(outflow, data[key].outflow);
      for (const item of data[key].items) row(item.name, item.amount);
      row(total, data[key].total, true);
    }
    row(reportWords.t('reportPack.netChangeCash'), data.netChange, true);
  }
  return { kind, rows, warnings };
}
export function packReportUrl(kind: PackReport, workspaceId: string, startDate: string, endDate: string): string {
  const query = new URLSearchParams({ workspaceId });
  // C-64: the Israel VAT return is computed in the browser from the workspace's own documents
  // (there is no server report for it); the dialog builds that section without a URL.
  if (kind === 'ilvat') throw new Error(reportWords.t('reportPack.israelVatReturnSectionHas'));
  const path = { pl: 'profit-and-loss', bs: 'balance-sheet', ar: 'aging', ap: 'aging', tb: 'trial-balance', cf: 'cash-flow', budget: 'budget-vs-actual', stock: 'stock-aging', tax: 'registry/tax-summary' }[kind];
  if (kind === 'ar' || kind === 'ap') query.set('type', kind);
  else if (kind === 'tb') query.set('asOfDate', endDate);
  // C-84: the budget report is one month at a time, so the pack asks for the month it ends in
  else if (kind === 'budget') query.set('month', endDate.slice(0, 7));
  else if (kind === 'stock') query.set('asOf', endDate);
  else { query.set('endDate', endDate); if (kind === 'pl' || kind === 'cf' || kind === 'tax') query.set('startDate', startDate); }
  return `/api/v1/reports/${path}?${query}`;
}
