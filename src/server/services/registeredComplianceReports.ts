/**
 * Canonical budget, tax, inventory, and payment-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2 & `EG-2`).
 */
import { registeredReportsRows } from '../../locales/both/registered-reports';
import { z, trimmedNonempty } from '../../lib/validation';
import { budgetAccount, budgetForMonths, budgetInForce, type SavedBudget } from '../../lib/budgetActual';
import { isIncomeAccount } from '../../lib/accountUtils';
import { budgetLabel } from '../../lib/budgetByLabel';
import { addDaysYMD, getDateInTimezoneISO } from '../../lib/calendarDate';
import { creditsOfSellers } from '../../areas/tax/domain/tax/profile';
import { purchaseTaxClaimable } from '../../lib/tax/purchaseTax';
import { FULL_LABEL_SUPPORT } from '../../lib/labelExpression';
import { documentLabelShares, type LabelledDocuments } from '../../areas/reports/server/documentLabelShares';
import { activityNote } from '../reports/labelledReports';
import { documentLabelsOrRefusal } from '../../areas/reports/server/reportLabels';
import { labelledDateRangeParams } from './registeredOperationalReports';
import { calculateDocumentTax, includedTaxExact, normalizeTaxRate, type DocumentTaxInput } from '../../lib/documentMath';
import { inventoryAsOf } from '../../lib/inventoryAsOf';
import { splitReportPeriods } from '../../lib/reportColumns';
import { itemDetails, type StockMove } from '../../lib/stockMoves';
import type { Bill, CreditNote, InventoryItem, Invoice, VendorCredit } from '../../types';
import { computeGeneralLedger } from '../reports/computeReports';
import { computeInventoryValuation } from '../reports/itemReports';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED, toBaseCents } from '../reports/partyReports';
import type { ReportRow } from '../reports/registry';
import { ALLOCATIONS } from './allocationLedger';
import {
  asOfParams,
  dayParam,
  defineReport,
  inOptionalDateRange,
  loadWorkspaceAccountsAndTransactions,
  loadWorkspaceCollection,
  reportColsFromRows,
} from './registeredReportCore';

const budgetVsActualParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
    budgetId: trimmedNonempty.max(160).optional(),
  })
  .strict()
  .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, {
    message: 'startDate must be on or before endDate',
    path: ['endDate'],
  });

function defaultCurrentMonthBounds(timezone: string): { startDate: string; endDate: string } {
  const todayIso = getDateInTimezoneISO(new Date(), timezone);
  const year = Number(todayIso.slice(0, 4));
  const m = Number(todayIso.slice(5, 7));
  const nextFirst = m === 12 ? `${year + 1}-01-01` : `${year}-${String(m + 1).padStart(2, '0')}-01`;
  return { startDate: `${todayIso.slice(0, 7)}-01`, endDate: addDaysYMD(nextFirst, -1) };
}

export const budgetVsActualReport = defineReport({
  id: 'budget-vs-actual',
  title: registeredReportsRows['registeredComplianceReports.budget-vs-actual.title'].en,
  titleHe: registeredReportsRows['registeredComplianceReports.budget-vs-actual.title'].he,
  titleEs: registeredReportsRows['registeredComplianceReports.budget-vs-actual.title'].es,
  category: 'financial_statement',
  description: 'Account-level budgeted amounts compared against posted ledger actuals, remaining variance, and utilization.',
  paramsSchema: budgetVsActualParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable', labels: false,
    notes: 'Budgets are set per account, not per label, so a label filter is refused rather than comparing a labelled actual with a whole-company budget.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredComplianceReports', [['code', 'code', 'text'], ['account', 'account', 'text'], ['budgetCents', 'budget', 'money_cents'], ['actualCents', 'actual', 'money_cents'], ['varianceCents', 'remainingVariance', 'money_cents'], ['utilizationBps', 'utilization', 'percent_bps']]),
  emptyMessage: 'No account budgets configured for the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency, timezone } = ctx.scope;
    const defaults = defaultCurrentMonthBounds(timezone);
    const startDate = params.startDate ?? defaults.startDate;
    const endDate = params.endDate ?? defaults.endDate;

    const [allBudgets, { accounts, transactions }] = await Promise.all([
      loadWorkspaceCollection<SavedBudget & { accountId?: string }>(ctx.db, 'budgets', workspaceId),
      loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, startDate, endDate),
    ]);

    const accountBudgets = allBudgets.filter(
      b => !budgetLabel(b) && (!params.budgetId || b.id === params.budgetId) && (b.targetType === 'account' || Boolean(b.accountId)),
    );

    const months = splitReportPeriods(startDate, endDate, 'months').map(m => m.startDate.slice(0, 7));
    const rows: ReportRow[] = [];
    const seenAccounts = new Set<string>();
    // income and costs are never added together: the total is the costs', income has its own line
    const cost = { budgetCents: 0, actualCents: 0, count: 0 }, income = { budgetCents: 0, actualCents: 0, count: 0 };

    for (const b of accountBudgets) {
      const account = budgetAccount(String(b.targetId || b.accountId || ''), accounts);
      if (!account || (months.length > 0 && !months.some(month => budgetInForce(b, month)))) continue;

      const budgetCents = months.length ? budgetForMonths(b, months) : Math.round(b.amountCents || 0);

      const glAcc = computeGeneralLedger([account], transactions, startDate, endDate, account.id, undefined, baseCurrency).accounts[0];
      const actualCents = glAcc ? glAcc.endingBalanceCents - glAcc.openingBalanceCents : 0;
      const varianceCents = budgetCents - actualCents;
      const utilizationBps = budgetCents > 0 ? Math.round((actualCents / budgetCents) * 10000) : null;

      const side = isIncomeAccount(account) ? income : cost;
      side.budgetCents += budgetCents;
      side.count += 1;
      if (!seenAccounts.has(account.id)) {
        seenAccounts.add(account.id);
        side.actualCents += actualCents;
      }

      rows.push({
        id: `budget:${b.id || account.id}`,
        cells: { code: account.code ?? '', account: account.name, budgetCents, actualCents, varianceCents, utilizationBps },
        drilldown: { kind: 'account', targetId: account.id, startDate, endDate },
      });
    }

    rows.sort((a, b) => String(a.cells.code || a.cells.account).localeCompare(String(b.cells.code || b.cells.account)));
    const budgetCount = rows.length;
    const figures = ({ budgetCents, actualCents }: typeof cost) => ({
      budgetCents, actualCents, varianceCents: budgetCents - actualCents,
      utilizationBps: budgetCents > 0 ? Math.round((actualCents / budgetCents) * 10000) : null,
    });
    const both = income.count > 0 && cost.count > 0;
    if (both) rows.push({ id: 'income-total', emphasis: 'subtotal', cells: { code: '', account: 'Total income', ...figures(income) } });
    const total = figures(cost.count ? cost : income);

    return {
      rows,
      totals: {
        code: '',
        account: both ? 'Total costs' : 'Total',
        ...total,
      },
      metadata: { budgetCount, totalBudgetCents: total.budgetCents, totalActualCents: total.actualCents, totalVarianceCents: total.varianceCents },
      scope: { period: { startDate, endDate } },
    };
  },
});

interface TaxLineLike {
  amountCents?: number;
  totalCents?: number;
  unitPriceCents?: number;
  quantity?: number;
  taxCents?: number;
  taxAmountCents?: number;
  taxRate?: number;
  taxCode?: string;
  taxTreatment?: string;
  taxExempt?: boolean;
}

interface TaxBearingDoc extends DocumentTaxInput {
  status?: string;
  date?: string;
  issueDate?: string;
  exchangeRate?: number;
  currency?: string;
  taxRateName?: string;
  taxCode?: string;
  taxTreatment?: string;
  taxExempt?: boolean;
  taxableAmountCents?: number;
  exemptAmountCents?: number;
  items?: TaxLineLike[];
  splits?: TaxLineLike[];
  taxBreakdown?: Array<{ code?: string; rate?: number; taxableCents?: number; netCents?: number }>;
}

function docDateIso(doc: { date?: string; issueDate?: string }): string | undefined {
  const raw = (typeof doc.date === 'string' && doc.date.trim()) || (typeof doc.issueDate === 'string' && doc.issueDate.trim()) || '';
  return raw ? raw.slice(0, 10) : undefined;
}

function isExempt(x: { taxExempt?: boolean; taxTreatment?: string; taxCode?: string }): boolean {
  if (x.taxExempt === true) return true;
  const tr = (x.taxTreatment ?? '').trim().toLowerCase();
  const cd = (x.taxCode ?? '').trim().toUpperCase();
  return (
    tr === 'exempt' ||
    tr === 'out_of_scope' ||
    tr === 'non_taxable' ||
    cd === 'EXEMPT' ||
    cd === 'OUT_OF_SCOPE' ||
    cd === 'NON_TAXABLE'
  );
}

function isZeroRated(x: { taxTreatment?: string; taxCode?: string; taxRateName?: string }): boolean {
  const tr = (x.taxTreatment ?? '').trim().toLowerCase();
  const cd = (x.taxCode ?? '').trim().toUpperCase();
  return tr === 'zero_rated' || cd === 'ZERO' || cd === 'ZERO_RATED' || Boolean(x.taxRateName && /\bzero[- ]?rated\b/i.test(x.taxRateName));
}

type TaxBearingLine = NonNullable<TaxBearingDoc['items']>[number];
const lineTaxCents = (l: TaxBearingLine) => Math.max(0, Math.round(l.taxAmountCents ?? l.taxCents ?? 0));

const lineAmountCents = (l: TaxBearingLine) =>
  typeof l.amountCents === 'number'
    ? Math.round(l.amountCents)
    : typeof l.totalCents === 'number'
      ? Math.round(l.totalCents)
      : Math.round((l.unitPriceCents ?? 0) * (l.quantity ?? 1));
/** The taxed lines before tax, to share the taxed amount over: where the prices include it, each line's own tax comes off. */
const beforeTax = (doc: TaxBearingDoc, lines: TaxBearingLine[] | null) => ((doc.pricesIncludeTax ?? doc.taxInclusive) && lines ? lines.map(l => {
  const gross = lineAmountCents(l), own = lineTaxCents(l);
  return { ...l, amountCents: gross - (own || Math.round(includedTaxExact(gross, normalizeTaxRate(l.taxRate ?? doc.taxRate)))) };
}) : lines);

/** The lines of a document that are taxed. `marked`: its lines say so themselves; otherwise all of them are given, or null when it has none. */
function taxedLinesOf(doc: TaxBearingDoc, rawTax: number): { lines: TaxBearingLine[] | null; marked: boolean } {
  const all = Array.isArray(doc.items) && doc.items.length > 0 ? doc.items : Array.isArray(doc.splits) && doc.splits.length > 0 ? doc.splits : null;
  const marked = Boolean(all?.some(l => l.taxExempt !== undefined || l.taxTreatment !== undefined || l.taxCode !== undefined || l.taxRate !== undefined || l.taxAmountCents !== undefined || l.taxCents !== undefined));
  if (!all || !marked) return { lines: all, marked };
  const taxed = (l: TaxBearingLine) => !isExempt(l)
    && (lineTaxCents(l) > 0 || normalizeTaxRate(l.taxRate !== undefined ? l.taxRate : doc.taxRate) > 0 || isZeroRated(l) || (l.taxRate === undefined && rawTax > 0));
  return { lines: all.filter(taxed), marked };
}

function docTaxableNet(doc: TaxBearingDoc, rawTax: number): number | null {
  if (isExempt(doc) && rawTax === 0) return null;
  const rawNet = Math.max(0, Math.max(0, Math.round(doc.amountCents || 0)) - rawTax);

  if (typeof doc.taxableAmountCents === 'number' && Number.isFinite(doc.taxableAmountCents)) {
    const v = Math.max(0, Math.round(doc.taxableAmountCents));
    return v === 0 && rawTax === 0 && !isZeroRated(doc) ? null : v;
  }
  if (typeof doc.exemptAmountCents === 'number' && Number.isFinite(doc.exemptAmountCents)) {
    const v = Math.max(0, rawNet - Math.max(0, Math.round(doc.exemptAmountCents)));
    return v === 0 && rawTax === 0 && !isZeroRated(doc) ? null : v;
  }
  if (Array.isArray(doc.taxBreakdown) && doc.taxBreakdown.length > 0) {
    let taxable = 0;
    let seen = false;
    let missingBase = false;
    for (const r of doc.taxBreakdown) {
      const cd = (r.code ?? '').trim().toUpperCase();
      if (cd === 'EXEMPT' || cd === 'OUT_OF_SCOPE') continue;
      if ((typeof r.rate === 'number' ? r.rate : 0) > 0 || cd === 'ZERO' || cd === 'ZERO_RATED') {
        seen = true;
        // A breakdown that names the tax but not its base (the bill builder's components) carries
        // no taxable amount to add up: fall through to the line/net calculation below instead of
        // reporting a zero base for taxed documents.
        const base = typeof r.taxableCents === 'number' && Number.isFinite(r.taxableCents) ? r.taxableCents
          : typeof r.netCents === 'number' && Number.isFinite(r.netCents) ? r.netCents : undefined;
        if (base === undefined) missingBase = true;
        else taxable += Math.max(0, Math.round(base));
      }
    }
    if (!missingBase) return seen || rawTax > 0 ? taxable : null;
  }

  const { lines, marked } = taxedLinesOf(doc, rawTax);
  if (marked && lines) {
    const includesTax = doc.pricesIncludeTax ?? doc.taxInclusive;
    const sum = lines.reduce((total, l) => total + Math.max(0, includesTax ? lineAmountCents(l) - lineTaxCents(l) : lineAmountCents(l)), 0);
    return lines.length === 0 && rawTax === 0 ? null : Math.min(rawNet, sum);
  }

  if (rawTax === 0) return isZeroRated(doc) ? rawNet : null;
  const effRate = normalizeTaxRate(doc.taxRate);
  if (effRate > 0 && rawTax < Math.round(rawNet * effRate) - 2) {
    return Math.min(rawNet, Math.max(0, Math.round(rawTax / effRate)));
  }
  return isExempt(doc) ? 0 : rawNet;
}

export const taxSummaryReport = defineReport({
  id: 'tax-summary',
  title: registeredReportsRows['registeredComplianceReports.tax-summary.title'].en,
  titleHe: registeredReportsRows['registeredComplianceReports.tax-summary.title'].he,
  titleEs: registeredReportsRows['registeredComplianceReports.tax-summary.title'].es,
  category: 'tax_and_compliance',
  description: 'Taxable sales, output tax collected, taxable purchases, input tax recoverable, and net tax liability.',
  paramsSchema: labelledDateRangeParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable',
    labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'not-applicable' },
    notes: 'Issued invoices, bills and credits dated in the period. With a label filter: the part of each document under those labels, its tax as its entry put it on the tax account; a document of two labels counts once under each.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredComplianceReports', [['direction', 'category', 'text'], ['taxName', 'taxJurisdictionRate', 'text'], ['documentCount', 'documents', 'integer'], ['taxableBaseCents', 'taxableBase', 'money_cents'], ['taxCents', 'taxCharged', 'money_cents'], ['claimableTaxCents', 'taxAmountSignedLiability', 'money_cents']]),
  emptyMessage: 'No taxable sales or purchase documents in the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { startDate, endDate } = params;
    const labels = await documentLabelsOrRefusal(ctx, params.labels);
    const shares = labels && await documentLabelShares(ctx.db, workspaceId, { currency: baseCurrency, mappings: ctx.workspaceData.defaultAccountMappings as Record<string, string> | undefined }, labels);
    const [invoices, creditNotes, bills, vendorCredits] = await Promise.all([
      loadWorkspaceCollection<Invoice & TaxBearingDoc>(ctx.db, 'invoices', workspaceId),
      loadWorkspaceCollection<CreditNote & TaxBearingDoc>(ctx.db, 'creditNotes', workspaceId),
      loadWorkspaceCollection<Bill & TaxBearingDoc>(ctx.db, 'bills', workspaceId),
      loadWorkspaceCollection<VendorCredit & TaxBearingDoc>(ctx.db, 'vendorCredits', workspaceId),
    ]);

    type Direction = 'Output Tax (Sales)' | 'Input Tax (Purchases)';
    const buckets = new Map<
      string,
      { key: string; direction: Direction; taxName: string; documentCount: number; taxableBaseCents: number; signedTaxCents: number; signedClaimableTaxCents: number }
    >();
    const acc = (direction: Direction, kind: LabelledDocuments, doc: TaxBearingDoc & { id: string }, sign: 1 | -1, liabSign: 1 | -1) => {
      const claimable = direction === 'Output Tax (Sales)' || purchaseTaxClaimable(ctx.workspaceData, doc);
      const rawTax = calculateDocumentTax(doc);
      const rawNet = docTaxableNet(doc, rawTax);
      if (rawNet === null || (rawTax === 0 && rawNet === 0)) return;
      const inBooks = (cents: number) => toBaseCents(cents, doc.exchangeRate, doc.currency, baseCurrency);
      const whole = { taxableCents: inBooks(rawNet), taxCents: inBooks(rawTax) };
      const part = shares ? shares.ofTax(kind, doc, { totalCents: inBooks(doc.amountCents || 0), ...whole }, beforeTax(doc, taxedLinesOf(doc, rawTax).lines)) : whole;
      if (!part) return;
      const taxName = typeof doc.taxRateName === 'string' && doc.taxRateName.trim() ? doc.taxRateName.trim() : 'Standard';
      const key = `${direction}::${taxName}`;
      const b = buckets.get(key) ?? { key, direction, taxName, documentCount: 0, taxableBaseCents: 0, signedTaxCents: 0, signedClaimableTaxCents: 0 };
      b.documentCount += 1;
      b.taxableBaseCents += sign * part.taxableCents;
      const signedTax = sign * liabSign * part.taxCents;
      b.signedTaxCents += signedTax;
      if (claimable) b.signedClaimableTaxCents += signedTax;
      buckets.set(key, b);
    };

    for (const inv of invoices) if (INVOICE_IS_ISSUED.has(inv.status) && inOptionalDateRange(docDateIso(inv), startDate, endDate)) acc('Output Tax (Sales)', 'invoices', inv, 1, 1);
    for (const cn of creditNotes) if (cn.status !== 'void' && cn.status !== 'draft' && inOptionalDateRange(docDateIso(cn), startDate, endDate)) acc('Output Tax (Sales)', 'creditNotes', cn, -1, 1);
    for (const bill of bills) if (BILL_IS_ISSUED.has(bill.status) && inOptionalDateRange(docDateIso(bill), startDate, endDate)) acc('Input Tax (Purchases)', 'bills', bill, 1, -1);
    for (const vc of creditsOfSellers(vendorCredits, bills)) if (vc.status !== 'void' && vc.status !== 'draft' && inOptionalDateRange(docDateIso(vc), startDate, endDate)) acc('Input Tax (Purchases)', 'vendorCredits', vc, -1, -1);

    const sorted = [...buckets.values()].sort((a, b) => a.direction.localeCompare(b.direction) || a.taxName.localeCompare(b.taxName));
    let outputTaxCents = 0;
    let inputTaxCents = 0;
    let recoverableInputTaxCents = 0;
    let totalDocs = 0;
    for (const item of sorted) {
      totalDocs += item.documentCount;
      if (item.direction === 'Output Tax (Sales)') outputTaxCents += item.signedTaxCents;
      else {
        inputTaxCents += -item.signedTaxCents;
        recoverableInputTaxCents += -item.signedClaimableTaxCents;
      }
    }
    const inputTaxInCostCents = inputTaxCents - recoverableInputTaxCents;
    const netTaxLiabilityCents = outputTaxCents - recoverableInputTaxCents;

    return {
      rows: sorted.map(item => ({
        id: `tax:${item.key}`,
        cells: {
          direction: item.direction,
          taxName: item.taxName,
          documentCount: item.documentCount,
          taxableBaseCents: item.taxableBaseCents,
          taxCents: item.signedTaxCents,
          claimableTaxCents: item.signedClaimableTaxCents,
        },
      })),
      // the tax-charged column adds up signed (sales less purchases); the signed-liability column
      // is only the claimable part, which is the net liability, so non-recoverable purchase tax
      // never looks like it lowers what is owed
      totals: { direction: 'Net Tax Liability', taxName: '', documentCount: totalDocs, taxableBaseCents: null, taxCents: outputTaxCents - inputTaxCents, claimableTaxCents: netTaxLiabilityCents },
      metadata: { outputTaxCents, inputTaxCents, recoverableInputTaxCents, inputTaxInCostCents, netTaxLiabilityCents, documentCount: totalDocs },
      scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labels ? { labelFilter: { ...activityNote(labels), note: `Only the part of each document where ${labels.description}, with its tax.` } } : {}) },
    };
  },
});

export const inventoryValuationReport = defineReport({
  id: 'inventory-valuation',
  title: registeredReportsRows['registeredComplianceReports.inventory-valuation.title'].en,
  titleHe: registeredReportsRows['registeredComplianceReports.inventory-valuation.title'].he,
  titleEs: registeredReportsRows['registeredComplianceReports.inventory-valuation.title'].es,
  category: 'ledger',
  description: 'On-hand inventory quantities, unit costs, extended stock valuation, and reconciliation against Inventory GL accounts.',
  paramsSchema: asOfParams,
  contract: {
    dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'balance', openingBalances: 'included', labels: false,
    notes: 'Stock on hand by item, reconciled to the inventory accounts. Label filters are refused.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredComplianceReports', [['sku', 'sku', 'text'], ['item', 'item', 'text'], ['category', 'category2', 'text'], ['quantity', 'qtyHand', 'integer'], ['unitCostCents', 'unitCost', 'money_cents'], ['valueCents', 'assetValue', 'money_cents'], ['shareBps', 'share', 'percent_bps']]),
  emptyMessage: 'No tracked inventory items found in this workspace.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency, timezone } = ctx.scope;
    const todayIso = getDateInTimezoneISO(new Date(), timezone);
    const asOfIso = params.asOfDate ?? todayIso;
    const [items, { accounts, transactions }] = await Promise.all([
      loadWorkspaceCollection<InventoryItem>(ctx.db, 'inventory', workspaceId),
      loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, asOfIso),
    ]);

    const cur = computeInventoryValuation(items, accounts, transactions, asOfIso, Boolean(ctx.workspaceData.standardCosting), baseCurrency);
    let rows: ReportRow[];
    let totalQty: number | null;
    let totalValueCents: number | null;
    let knownValueCents: number;
    let unknownItems: number;
    let comparable: boolean;
    let negativeStockItems: number;

    if (asOfIso < todayIso) {
      const moves = await loadWorkspaceCollection<StockMove>(ctx.db, 'stockMoves', workspaceId);
      const itemMap = new Map(items.map(i => [i.id, i]));
      const hist = inventoryAsOf({
        asOf: asOfIso,
        items: items.map(i => ({
          id: i.id,
          name: i.name,
          quantityAtHand: i.quantityAtHand,
          itemType: (i as { itemType?: string }).itemType,
          createdAt: (i as { createdAt?: string }).createdAt,
        })),
        toToday: itemDetails(moves, '0000-01-01', '9999-12-31'),
      });
      comparable = hist.complete;
      knownValueCents = hist.knownValueCents;
      unknownItems = hist.unknownItems;
      negativeStockItems = hist.negativeStockItems;
      totalQty = comparable ? hist.rows.reduce((s, r) => s + (r.quantity ?? 0), 0) : null;
      totalValueCents = comparable ? knownValueCents : null;
      rows = hist.rows.map(r => {
        const meta = itemMap.get(r.itemId);
        return {
          id: `item:${r.itemId}`,
          cells: {
            sku: meta?.sku ?? '',
            item: r.name,
            category: meta?.category ?? 'Uncategorized',
            quantity: r.quantity,
            unitCostCents: r.unitCostCents,
            valueCents: r.valueCents,
            shareBps: comparable && knownValueCents > 0 && r.valueCents !== null && r.valueCents > 0 ? Math.round((r.valueCents / knownValueCents) * 10000) : null,
          },
        };
      });
    } else {
      comparable = true;
      knownValueCents = cur.totalValueCents;
      unknownItems = 0;
      negativeStockItems = cur.negativeStockItems;
      totalQty = cur.rows.reduce((s, r) => s + r.quantity, 0);
      totalValueCents = cur.totalValueCents;
      rows = cur.rows.map(r => ({
        id: `item:${r.itemId}`,
        cells: {
          sku: r.sku,
          item: r.name,
          category: r.category,
          quantity: r.quantity,
          unitCostCents: r.unitCostCents,
          valueCents: r.valueCents,
          shareBps: cur.totalValueCents > 0 && r.valueCents > 0 ? Math.round((r.valueCents / cur.totalValueCents) * 10000) : null,
        },
      }));
    }

    const differenceCents = totalValueCents !== null ? totalValueCents - cur.ledgerValueCents : null;
    return {
      rows,
      totals: {
        sku: '',
        item: 'Total Inventory Value',
        category: '',
        quantity: totalQty,
        unitCostCents: null,
        valueCents: totalValueCents,
        shareBps: comparable && rows.length > 0 && knownValueCents > 0 ? 10000 : null,
      },
      metadata: {
        asOfDate: asOfIso,
        itemCount: rows.length,
        totalValueCents,
        knownValueCents,
        unknownItems,
        comparable,
        ledgerValueCents: cur.ledgerValueCents,
        differenceCents,
        negativeStockItems,
      },
      scope: { period: { asOfDate: asOfIso, endDate: asOfIso } },
    };
  },
});

const paymentLedgerParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
    partyId: trimmedNonempty.max(160).optional(),
    documentId: trimmedNonempty.max(160).optional(),
  })
  .strict();

interface StoredAllocationDoc {
  id: string;
  date?: string;
  kind?: string;
  partyId?: string | null;
  documentType?: string;
  documentId?: string;
  sourceType?: string;
  sourceId?: string;
  baseClearedCents?: number;
  baseSettledCents?: number;
  realizedFxCents?: number;
  dateSource?: string;
}

export const paymentLedgerReport = defineReport({
  id: 'payment-ledger',
  title: registeredReportsRows['registeredComplianceReports.payment-ledger.title'].en,
  titleHe: registeredReportsRows['registeredComplianceReports.payment-ledger.title'].he,
  titleEs: registeredReportsRows['registeredComplianceReports.payment-ledger.title'].es,
  category: 'ledger',
  description: 'Immutable paymentAllocations rows with base cleared amounts, base settled amounts, realized FX, and date provenance.',
  paramsSchema: paymentLedgerParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable', labels: false,
    notes: 'Settlement rows (paymentAllocations) dated in the period. Label filters are refused.',
  },
  columns: reportColsFromRows(registeredReportsRows, 'registeredComplianceReports', [['date', 'settlementDate', 'date'], ['kind', 'kind', 'text'], ['document', 'document', 'text'], ['source', 'source', 'text'], ['dateSource', 'dateProvenance', 'text'], ['baseClearedCents', 'baseCleared', 'money_cents'], ['baseSettledCents', 'baseSettled', 'money_cents'], ['realizedFxCents', 'realizedFx', 'money_cents']]),
  emptyMessage: 'No payment-ledger allocation rows recorded in the selected scope.',
  async compute(ctx, params) {
    const { workspaceId } = ctx.scope;
    const { startDate, endDate, partyId, documentId } = params;
    const allRows = await loadWorkspaceCollection<StoredAllocationDoc>(ctx.db, ALLOCATIONS, workspaceId);

    const filtered = allRows
      .filter(r => {
        const d = String(r.date || '').slice(0, 10);
        return (
          inOptionalDateRange(d || undefined, startDate, endDate) &&
          (!partyId || r.partyId === partyId) &&
          (!documentId || r.documentId === documentId)
        );
      })
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || a.id.localeCompare(b.id));

    let totalClearedCents = 0;
    let totalSettledCents = 0;
    let totalRealizedFxCents = 0;

    const rows: ReportRow[] = filtered.map(r => {
      const cleared = Math.round(Number(r.baseClearedCents) || 0);
      const settled = Math.round(Number(r.baseSettledCents) || 0);
      const fx = Math.round(Number(r.realizedFxCents) || 0);
      totalClearedCents += cleared;
      totalSettledCents += settled;
      totalRealizedFxCents += fx;
      return {
        id: `alloc:${r.id}`,
        cells: {
          date: String(r.date || '').slice(0, 10),
          kind: String(r.kind || 'payment'),
          document: `${r.documentType || 'document'}:${r.documentId || ''}`,
          source: `${r.sourceType || 'source'}:${r.sourceId || ''}`,
          dateSource: String(r.dateSource || 'recorded'),
          baseClearedCents: cleared,
          baseSettledCents: settled,
          realizedFxCents: fx,
        },
        ...(r.documentId ? { drilldown: { kind: 'document', targetId: r.documentId, ...(r.documentType === 'invoice' || r.documentType === 'bill' ? { recordType: r.documentType } : {}) } } : {}),
      };
    });

    return {
      rows,
      totals: {
        date: '',
        kind: 'Total',
        document: '',
        source: '',
        dateSource: '',
        baseClearedCents: totalClearedCents,
        baseSettledCents: totalSettledCents,
        realizedFxCents: totalRealizedFxCents,
      },
      metadata: { allocationCount: rows.length, totalClearedCents, totalSettledCents, totalRealizedFxCents },
      scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } },
    };
  },
});
