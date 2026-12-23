/**
 * Canonical budget, tax, inventory, and payment-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2 & `EG-2`).
 */
import { registeredReportsRows } from '../../locales/both/registered-reports';
import { z, trimmedNonempty } from '../../lib/validation';
import { budgetMonthAmount, type SavedBudget } from '../../lib/budgetActual';
import { budgetLabel } from '../../lib/budgetByLabel';
import { addDaysYMD, getDateInTimezoneISO } from '../../lib/calendarDate';
import { calculateDocumentTax, normalizeTaxRate, type DocumentTaxInput } from '../../lib/documentMath';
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
  dateRangeParams,
  dayParam,
  defineReport,
  inOptionalDateRange,
  loadWorkspaceAccountsAndTransactions,
  loadWorkspaceCollection,
  reportCol,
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

function isRecognizedBudgetPeriod(p: string): boolean {
  return p === 'monthly' || p === 'quarterly' || p === 'yearly' || /^\d{4}(-\d{2})?$/.test(p);
}

function datedQuarterMonthAmount(period: string, amountCents: number, monthYm: string): number | null {
  const m = /^(\d{4})-Q([1-4])$/i.exec(period);
  if (!m || !Number.isSafeInteger(amountCents)) return null;
  const firstMonth = (Number(m[2]) - 1) * 3 + 1;
  const idx = [0, 1, 2]
    .map(i => `${m[1]}-${String(firstMonth + i).padStart(2, '0')}`)
    .indexOf(monthYm);
  if (idx === -1) return 0;
  const base = Math.trunc(amountCents / 3);
  return idx === 2 ? base + (amountCents - base * 3) : base;
}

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
  category: 'financial_statement',
  description: 'Account-level budgeted amounts compared against posted ledger actuals, remaining variance, and utilization.',
  paramsSchema: budgetVsActualParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable', labels: false,
    notes: 'Budgets are set per account, not per label, so a label filter is refused rather than comparing a labelled actual with a whole-company budget.',
  },
  columns: [
    reportCol('code', registeredReportsRows['registeredComplianceReports.code'].en, registeredReportsRows['registeredComplianceReports.code'].he, 'text'),
    reportCol('account', registeredReportsRows['registeredComplianceReports.account'].en, registeredReportsRows['registeredComplianceReports.account'].he, 'text'),
    reportCol('budgetCents', registeredReportsRows['registeredComplianceReports.budget'].en, registeredReportsRows['registeredComplianceReports.budget'].he, 'money_cents'),
    reportCol('actualCents', registeredReportsRows['registeredComplianceReports.actual'].en, registeredReportsRows['registeredComplianceReports.actual'].he, 'money_cents'),
    reportCol('varianceCents', registeredReportsRows['registeredComplianceReports.remainingVariance'].en, registeredReportsRows['registeredComplianceReports.remainingVariance'].he, 'money_cents'),
    reportCol('utilizationBps', registeredReportsRows['registeredComplianceReports.utilization'].en, registeredReportsRows['registeredComplianceReports.utilization'].he, 'percent_bps'),
  ],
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

    const monthSlices = splitReportPeriods(startDate, endDate, 'months');
    const rows: ReportRow[] = [];
    const seenAccounts = new Set<string>();
    let totalBudgetCents = 0;
    let totalActualCents = 0;

    for (const b of accountBudgets) {
      const target = String(b.targetId || b.accountId || '').trim();
      if (!target) continue;
      const lower = target.toLowerCase();
      const matched = accounts.filter(
        a => a.id === target || a.name.toLowerCase() === lower || (a.code ?? '').toLowerCase() === lower,
      );
      const account = matched.find(a => a.id === target) ?? (matched.length === 1 ? matched[0] : undefined);
      if (!account) continue;

      const normalized: SavedBudget = {
        ...b,
        targetType: 'account',
        targetId: account.id,
        createdAt: b.createdAt || `${startDate}T00:00:00.000Z`,
      };
      const rawPeriod = typeof b.period === 'string' ? b.period.trim() : '';
      const rawAmt = Math.round(b.amountCents || 0);
      let budgetCents = rawAmt;
      if (monthSlices.length > 0 && isRecognizedBudgetPeriod(rawPeriod)) {
        budgetCents = monthSlices.reduce((s, m) => s + budgetMonthAmount(normalized, m.startDate.slice(0, 7)), 0);
      } else if (monthSlices.length > 0 && /^(\d{4})-Q([1-4])$/i.test(rawPeriod)) {
        budgetCents = monthSlices.reduce(
          (s, m) => s + (datedQuarterMonthAmount(rawPeriod, rawAmt, m.startDate.slice(0, 7)) ?? 0),
          0,
        );
      }

      const glAcc = computeGeneralLedger([account], transactions, startDate, endDate, account.id, undefined, baseCurrency).accounts[0];
      const actualCents = glAcc ? glAcc.endingBalanceCents - glAcc.openingBalanceCents : 0;
      const varianceCents = budgetCents - actualCents;
      const utilizationBps = budgetCents > 0 ? Math.round((actualCents / budgetCents) * 10000) : null;

      totalBudgetCents += budgetCents;
      if (!seenAccounts.has(account.id)) {
        seenAccounts.add(account.id);
        totalActualCents += actualCents;
      }

      rows.push({
        id: `budget:${b.id || account.id}`,
        cells: { code: account.code ?? '', account: account.name, budgetCents, actualCents, varianceCents, utilizationBps },
        drilldown: { kind: 'account', targetId: account.id, startDate, endDate },
      });
    }

    rows.sort((a, b) => String(a.cells.code || a.cells.account).localeCompare(String(b.cells.code || b.cells.account)));
    const totalVarianceCents = totalBudgetCents - totalActualCents;

    return {
      rows,
      totals: {
        code: '',
        account: 'Total',
        budgetCents: totalBudgetCents,
        actualCents: totalActualCents,
        varianceCents: totalVarianceCents,
        utilizationBps: totalBudgetCents > 0 ? Math.round((totalActualCents / totalBudgetCents) * 10000) : null,
      },
      metadata: { budgetCount: rows.length, totalBudgetCents, totalActualCents, totalVarianceCents },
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
    for (const r of doc.taxBreakdown) {
      const cd = (r.code ?? '').trim().toUpperCase();
      if (cd === 'EXEMPT' || cd === 'OUT_OF_SCOPE') continue;
      if ((typeof r.rate === 'number' ? r.rate : 0) > 0 || cd === 'ZERO' || cd === 'ZERO_RATED') {
        seen = true;
        taxable += Math.max(0, Math.round(r.taxableCents ?? r.netCents ?? 0));
      }
    }
    return seen || rawTax > 0 ? taxable : null;
  }

  const lines = (Array.isArray(doc.items) && doc.items.length > 0 ? doc.items : Array.isArray(doc.splits) && doc.splits.length > 0 ? doc.splits : null);
  if (
    lines?.some(
      l =>
        l.taxExempt !== undefined ||
        l.taxTreatment !== undefined ||
        l.taxCode !== undefined ||
        l.taxRate !== undefined ||
        l.taxAmountCents !== undefined ||
        l.taxCents !== undefined,
    )
  ) {
    let sum = 0;
    let seen = false;
    for (const l of lines) {
      if (isExempt(l)) continue;
      const lTax = Math.max(0, Math.round(l.taxAmountCents ?? l.taxCents ?? 0));
      const lRate = normalizeTaxRate(l.taxRate !== undefined ? l.taxRate : doc.taxRate);
      const lAmt =
        typeof l.amountCents === 'number'
          ? Math.round(l.amountCents)
          : typeof l.totalCents === 'number'
            ? Math.round(l.totalCents)
            : Math.round((l.unitPriceCents ?? 0) * (l.quantity ?? 1));
      if (lTax > 0 || lRate > 0 || isZeroRated(l) || (l.taxRate === undefined && rawTax > 0)) {
        seen = true;
        sum += Math.max(0, doc.taxInclusive ? lAmt - lTax : lAmt);
      }
    }
    return !seen && rawTax === 0 ? null : Math.min(rawNet, sum);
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
  category: 'tax_and_compliance',
  description: 'Taxable sales, output tax collected, taxable purchases, input tax recoverable, and net tax liability.',
  paramsSchema: dateRangeParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
    notes: 'Issued invoices, bills and credits dated in the period. Label filters are refused here; the tax screens split documents by label in the browser.',
  },
  columns: [
    reportCol('direction', registeredReportsRows['registeredComplianceReports.category'].en, registeredReportsRows['registeredComplianceReports.category'].he, 'text'),
    reportCol('taxName', registeredReportsRows['registeredComplianceReports.taxJurisdictionRate'].en, registeredReportsRows['registeredComplianceReports.taxJurisdictionRate'].he, 'text'),
    reportCol('documentCount', registeredReportsRows['registeredComplianceReports.documents'].en, registeredReportsRows['registeredComplianceReports.documents'].he, 'integer'),
    reportCol('taxableBaseCents', registeredReportsRows['registeredComplianceReports.taxableBase'].en, registeredReportsRows['registeredComplianceReports.taxableBase'].he, 'money_cents'),
    reportCol('taxCents', registeredReportsRows['registeredComplianceReports.taxAmountSignedLiability'].en, registeredReportsRows['registeredComplianceReports.taxAmountSignedLiability'].he, 'money_cents'),
  ],
  emptyMessage: 'No taxable sales or purchase documents in the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { startDate, endDate } = params;
    const [invoices, creditNotes, bills, vendorCredits] = await Promise.all([
      loadWorkspaceCollection<Invoice & TaxBearingDoc>(ctx.db, 'invoices', workspaceId),
      loadWorkspaceCollection<CreditNote & TaxBearingDoc>(ctx.db, 'creditNotes', workspaceId),
      loadWorkspaceCollection<Bill & TaxBearingDoc>(ctx.db, 'bills', workspaceId),
      loadWorkspaceCollection<VendorCredit & TaxBearingDoc>(ctx.db, 'vendorCredits', workspaceId),
    ]);

    type Direction = 'Output Tax (Sales)' | 'Input Tax (Purchases)';
    const buckets = new Map<
      string,
      { key: string; direction: Direction; taxName: string; documentCount: number; taxableBaseCents: number; signedTaxCents: number }
    >();
    const acc = (direction: Direction, doc: TaxBearingDoc, sign: 1 | -1, liabSign: 1 | -1) => {
      const rawTax = calculateDocumentTax(doc);
      const rawNet = docTaxableNet(doc, rawTax);
      if (rawNet === null || (rawTax === 0 && rawNet === 0)) return;
      const baseNet = toBaseCents(rawNet, doc.exchangeRate, doc.currency, baseCurrency);
      const baseTax = toBaseCents(rawTax, doc.exchangeRate, doc.currency, baseCurrency);
      const taxName = typeof doc.taxRateName === 'string' && doc.taxRateName.trim() ? doc.taxRateName.trim() : 'Standard';
      const key = `${direction}::${taxName}`;
      const b = buckets.get(key) ?? { key, direction, taxName, documentCount: 0, taxableBaseCents: 0, signedTaxCents: 0 };
      b.documentCount += 1;
      b.taxableBaseCents += sign * baseNet;
      b.signedTaxCents += sign * liabSign * baseTax;
      buckets.set(key, b);
    };

    for (const inv of invoices) if (INVOICE_IS_ISSUED.has(inv.status) && inOptionalDateRange(docDateIso(inv), startDate, endDate)) acc('Output Tax (Sales)', inv, 1, 1);
    for (const cn of creditNotes) if (cn.status !== 'void' && cn.status !== 'draft' && inOptionalDateRange(docDateIso(cn), startDate, endDate)) acc('Output Tax (Sales)', cn, -1, 1);
    for (const bill of bills) if (BILL_IS_ISSUED.has(bill.status) && inOptionalDateRange(docDateIso(bill), startDate, endDate)) acc('Input Tax (Purchases)', bill, 1, -1);
    for (const vc of vendorCredits) if (vc.status !== 'void' && vc.status !== 'draft' && inOptionalDateRange(docDateIso(vc), startDate, endDate)) acc('Input Tax (Purchases)', vc, -1, -1);

    const sorted = [...buckets.values()].sort((a, b) => a.direction.localeCompare(b.direction) || a.taxName.localeCompare(b.taxName));
    let outputTaxCents = 0;
    let inputTaxCents = 0;
    let totalDocs = 0;
    for (const item of sorted) {
      totalDocs += item.documentCount;
      if (item.direction === 'Output Tax (Sales)') outputTaxCents += item.signedTaxCents;
      else inputTaxCents += -item.signedTaxCents;
    }
    const netTaxLiabilityCents = outputTaxCents - inputTaxCents;

    return {
      rows: sorted.map(item => ({
        id: `tax:${item.key}`,
        cells: {
          direction: item.direction,
          taxName: item.taxName,
          documentCount: item.documentCount,
          taxableBaseCents: item.taxableBaseCents,
          taxCents: item.signedTaxCents,
        },
      })),
      totals: { direction: 'Net Tax Liability', taxName: '', documentCount: totalDocs, taxableBaseCents: null, taxCents: netTaxLiabilityCents },
      metadata: { outputTaxCents, inputTaxCents, netTaxLiabilityCents, documentCount: totalDocs },
      scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } },
    };
  },
});

export const inventoryValuationReport = defineReport({
  id: 'inventory-valuation',
  title: registeredReportsRows['registeredComplianceReports.inventory-valuation.title'].en,
  titleHe: registeredReportsRows['registeredComplianceReports.inventory-valuation.title'].he,
  category: 'ledger',
  description: 'On-hand inventory quantities, unit costs, extended stock valuation, and reconciliation against Inventory GL accounts.',
  paramsSchema: asOfParams,
  contract: {
    dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'balance', openingBalances: 'included', labels: false,
    notes: 'Stock on hand by item, reconciled to the inventory accounts. Label filters are refused.',
  },
  columns: [
    reportCol('sku', registeredReportsRows['registeredComplianceReports.sku'].en, registeredReportsRows['registeredComplianceReports.sku'].he, 'text'),
    reportCol('item', registeredReportsRows['registeredComplianceReports.item'].en, registeredReportsRows['registeredComplianceReports.item'].he, 'text'),
    reportCol('category', registeredReportsRows['registeredComplianceReports.category2'].en, registeredReportsRows['registeredComplianceReports.category2'].he, 'text'),
    reportCol('quantity', registeredReportsRows['registeredComplianceReports.qtyHand'].en, registeredReportsRows['registeredComplianceReports.qtyHand'].he, 'integer'),
    reportCol('unitCostCents', registeredReportsRows['registeredComplianceReports.unitCost'].en, registeredReportsRows['registeredComplianceReports.unitCost'].he, 'money_cents'),
    reportCol('valueCents', registeredReportsRows['registeredComplianceReports.assetValue'].en, registeredReportsRows['registeredComplianceReports.assetValue'].he, 'money_cents'),
    reportCol('shareBps', registeredReportsRows['registeredComplianceReports.share'].en, registeredReportsRows['registeredComplianceReports.share'].he, 'percent_bps'),
  ],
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
  category: 'ledger',
  description: 'Immutable paymentAllocations rows with base cleared amounts, base settled amounts, realized FX, and date provenance.',
  paramsSchema: paymentLedgerParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable', labels: false,
    notes: 'Settlement rows (paymentAllocations) dated in the period. Label filters are refused.',
  },
  columns: [
    reportCol('date', registeredReportsRows['registeredComplianceReports.settlementDate'].en, registeredReportsRows['registeredComplianceReports.settlementDate'].he, 'date'),
    reportCol('kind', registeredReportsRows['registeredComplianceReports.kind'].en, registeredReportsRows['registeredComplianceReports.kind'].he, 'text'),
    reportCol('document', registeredReportsRows['registeredComplianceReports.document'].en, registeredReportsRows['registeredComplianceReports.document'].he, 'text'),
    reportCol('source', registeredReportsRows['registeredComplianceReports.source'].en, registeredReportsRows['registeredComplianceReports.source'].he, 'text'),
    reportCol('dateSource', registeredReportsRows['registeredComplianceReports.dateProvenance'].en, registeredReportsRows['registeredComplianceReports.dateProvenance'].he, 'text'),
    reportCol('baseClearedCents', registeredReportsRows['registeredComplianceReports.baseCleared'].en, registeredReportsRows['registeredComplianceReports.baseCleared'].he, 'money_cents'),
    reportCol('baseSettledCents', registeredReportsRows['registeredComplianceReports.baseSettled'].en, registeredReportsRows['registeredComplianceReports.baseSettled'].he, 'money_cents'),
    reportCol('realizedFxCents', registeredReportsRows['registeredComplianceReports.realizedFx'].en, registeredReportsRows['registeredComplianceReports.realizedFx'].he, 'money_cents'),
  ],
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
        ...(r.documentId ? { drilldown: { kind: 'document', targetId: r.documentId } } : {}),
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
