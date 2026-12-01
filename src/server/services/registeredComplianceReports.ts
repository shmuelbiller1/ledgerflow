/**
 * Canonical budget, tax, inventory, and payment-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2 & `EG-2`).
 */
import { z } from 'zod';
import { budgetMonthAmount, type SavedBudget } from '../../lib/budgetActual';
import { budgetLabel } from '../../lib/budgetByLabel';
import { addDaysYMD, getDateInTimezoneISO } from '../../lib/calendarDate';
import { splitReportPeriods } from '../../lib/reportColumns';
import type {
  Bill,
  CreditNote,
  InventoryItem,
  Invoice,
  VendorCredit,
} from '../../types';
import { computeGeneralLedger } from '../reports/computeReports';
import { computeInventoryValuation } from '../reports/itemReports';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED, toBaseCents } from '../reports/partyReports';
import type { ReportRow } from '../reports/registry';
import { ALLOCATIONS } from './allocationLedger';
import {
  dayParam,
  defineReport,
  loadWorkspaceAccountsAndTransactions,
  loadWorkspaceCollection,
} from './registeredReportCore';

const dateRangeParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
  })
  .strict();

const asOfParams = z
  .object({
    asOfDate: dayParam.optional(),
  })
  .strict();

function inOptionalDateRange(date: string | undefined, startDate?: string, endDate?: string): boolean {
  if (!date) return !startDate && !endDate;
  if (startDate && date < startDate) return false;
  if (endDate && date > endDate) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 10. Budget vs. Actual (`budget-vs-actual`)
// ---------------------------------------------------------------------------
const budgetVsActualParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
    budgetId: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

function defaultCurrentMonthBounds(timezone: string): { startDate: string; endDate: string } {
  const todayIso = getDateInTimezoneISO(new Date(), timezone);
  const year = Number(todayIso.slice(0, 4));
  const monthOneBased = Number(todayIso.slice(5, 7));
  const ym = todayIso.slice(0, 7);
  const nextMonthFirst =
    monthOneBased === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(monthOneBased + 1).padStart(2, '0')}-01`;
  return {
    startDate: `${ym}-01`,
    endDate: addDaysYMD(nextMonthFirst, -1),
  };
}

export const budgetVsActualReport = defineReport({
  id: 'budget-vs-actual',
  title: 'Budget vs. Actual',
  titleHe: 'תקציב מול ביצוע',
  category: 'financial_statement',
  description: 'Account-level budgeted amounts compared against posted ledger actuals, remaining variance, and utilization.',
  paramsSchema: budgetVsActualParams,
  columns: [
    { id: 'code', header: 'Code', headerHe: 'קוד', kind: 'text', align: 'left' },
    { id: 'account', header: 'Account', headerHe: 'חשבון', kind: 'text', align: 'left' },
    { id: 'budgetCents', header: 'Budget', headerHe: 'תקציב', kind: 'money_cents', align: 'right' },
    { id: 'actualCents', header: 'Actual', headerHe: 'ביצוע', kind: 'money_cents', align: 'right' },
    { id: 'varianceCents', header: 'Remaining / Variance', headerHe: 'הפרש', kind: 'money_cents', align: 'right' },
    { id: 'utilizationBps', header: 'Utilization', headerHe: 'ניצול', kind: 'percent_bps', align: 'right' },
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

    const accountBudgets = allBudgets.filter(b => {
      if (budgetLabel(b)) return false;
      if (params.budgetId && b.id !== params.budgetId) return false;
      return b.targetType === 'account' || Boolean(b.accountId);
    });

    const monthSlices = splitReportPeriods(startDate, endDate, 'months');
    const rows: ReportRow[] = [];
    let totalBudgetCents = 0;
    let totalActualCents = 0;

    for (const b of accountBudgets) {
      const target = String(b.targetId || b.accountId || '').trim();
      if (!target) continue;
      const targetLower = target.toLowerCase();
      const matched = accounts.filter(
        a =>
          a.id === target ||
          a.name.toLowerCase() === targetLower ||
          (a.code ?? '').toLowerCase() === targetLower,
      );
      const account = matched.find(a => a.id === target) ?? (matched.length === 1 ? matched[0] : undefined);
      if (!account) continue;

      const normalizedBudget: SavedBudget = {
        ...b,
        targetType: 'account',
        targetId: account.id,
        createdAt: b.createdAt || `${startDate}T00:00:00.000Z`,
      };
      const periodBudgetCents =
        monthSlices.length > 0
          ? monthSlices.reduce((sum, m) => sum + budgetMonthAmount(normalizedBudget, m.startDate.slice(0, 7)), 0)
          : b.amountCents || 0;
      const budgetCents = periodBudgetCents > 0 ? periodBudgetCents : b.amountCents || 0;

      const glAccount = computeGeneralLedger(
        [account],
        transactions,
        startDate,
        endDate,
        account.id,
        undefined,
        baseCurrency,
      ).accounts[0];
      const actualCents = glAccount ? glAccount.endingBalanceCents - glAccount.openingBalanceCents : 0;
      const varianceCents = budgetCents - actualCents;
      const utilizationBps = budgetCents > 0 ? Math.round((actualCents / budgetCents) * 10000) : 0;

      totalBudgetCents += budgetCents;
      totalActualCents += actualCents;

      rows.push({
        id: `budget:${b.id || account.id}`,
        cells: {
          code: account.code ?? '',
          account: account.name,
          budgetCents,
          actualCents,
          varianceCents,
          utilizationBps,
        },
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
        utilizationBps: totalBudgetCents > 0 ? Math.round((totalActualCents / totalBudgetCents) * 10000) : 0,
      },
      metadata: {
        budgetCount: rows.length,
        totalBudgetCents,
        totalActualCents,
        totalVarianceCents,
      },
      scope: {
        period: { startDate, endDate },
      },
    };
  },
});

// ---------------------------------------------------------------------------
// 11. Tax Summary (`tax-summary`)
// ---------------------------------------------------------------------------
interface TaxBearingDoc {
  status?: string;
  date?: string;
  amountCents?: number;
  taxAmountCents?: number;
  salesTaxCents?: number;
  exchangeRate?: number;
  currency?: string;
  taxRateName?: string;
}

function docTaxMinorUnits(doc: TaxBearingDoc): number {
  if (typeof doc.taxAmountCents === 'number' && Number.isFinite(doc.taxAmountCents)) {
    return Math.max(0, Math.round(doc.taxAmountCents));
  }
  if (typeof doc.salesTaxCents === 'number' && Number.isFinite(doc.salesTaxCents)) {
    return Math.max(0, Math.round(doc.salesTaxCents));
  }
  return 0;
}

export const taxSummaryReport = defineReport({
  id: 'tax-summary',
  title: 'Tax Summary',
  titleHe: 'ריכוז מע״מ ומסים',
  category: 'tax_and_compliance',
  description: 'Taxable sales, output tax collected, taxable purchases, input tax recoverable, and net tax liability.',
  paramsSchema: dateRangeParams,
  columns: [
    { id: 'direction', header: 'Category', headerHe: 'סוג', kind: 'text', align: 'left' },
    { id: 'taxName', header: 'Tax Jurisdiction / Rate', headerHe: 'שיעור / תחום מס', kind: 'text', align: 'left' },
    { id: 'documentCount', header: 'Documents', headerHe: 'מסמכים', kind: 'integer', align: 'right' },
    { id: 'taxableBaseCents', header: 'Taxable Base', headerHe: 'בסיס חייב', kind: 'money_cents', align: 'right' },
    { id: 'taxCents', header: 'Tax Amount (Signed Liability)', headerHe: 'סכום מס (נטו לתשלום)', kind: 'money_cents', align: 'right' },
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

    interface TaxBucket {
      key: string;
      direction: 'Output Tax (Sales)' | 'Input Tax (Purchases)';
      taxName: string;
      documentCount: number;
      taxableBaseCents: number;
      signedTaxCents: number;
    }

    const buckets = new Map<string, TaxBucket>();
    const accumulate = (
      direction: TaxBucket['direction'],
      doc: TaxBearingDoc,
      sign: 1 | -1,
      liabilitySign: 1 | -1,
    ) => {
      const rawTax = docTaxMinorUnits(doc);
      const rawGross = Math.max(0, Math.round(doc.amountCents || 0));
      if (rawTax === 0 && rawGross === 0) return;
      const rawNet = Math.max(0, rawGross - rawTax);
      const baseNetCents = toBaseCents(rawNet, doc.exchangeRate, doc.currency, baseCurrency);
      const baseTaxCents = toBaseCents(rawTax, doc.exchangeRate, doc.currency, baseCurrency);
      const taxName = typeof doc.taxRateName === 'string' && doc.taxRateName.trim() ? doc.taxRateName.trim() : 'Standard';
      const key = `${direction}::${taxName}`;
      let b = buckets.get(key);
      if (!b) {
        b = { key, direction, taxName, documentCount: 0, taxableBaseCents: 0, signedTaxCents: 0 };
        buckets.set(key, b);
      }
      b.documentCount += 1;
      b.taxableBaseCents += sign * baseNetCents;
      b.signedTaxCents += sign * liabilitySign * baseTaxCents;
    };

    for (const inv of invoices) {
      if (!INVOICE_IS_ISSUED.has(inv.status)) continue;
      if (!inOptionalDateRange(inv.date, startDate, endDate)) continue;
      accumulate('Output Tax (Sales)', inv, 1, 1);
    }
    for (const cn of creditNotes) {
      if (cn.status === 'void' || cn.status === 'draft') continue;
      if (!inOptionalDateRange(cn.date, startDate, endDate)) continue;
      accumulate('Output Tax (Sales)', cn, -1, 1);
    }
    for (const bill of bills) {
      if (!BILL_IS_ISSUED.has(bill.status)) continue;
      if (!inOptionalDateRange(bill.date, startDate, endDate)) continue;
      accumulate('Input Tax (Purchases)', bill, 1, -1);
    }
    for (const vc of vendorCredits) {
      if (vc.status === 'void' || vc.status === 'draft') continue;
      if (!inOptionalDateRange(vc.date, startDate, endDate)) continue;
      accumulate('Input Tax (Purchases)', vc, -1, -1);
    }

    const sorted = [...buckets.values()].sort(
      (a, b) => a.direction.localeCompare(b.direction) || a.taxName.localeCompare(b.taxName),
    );

    let outputTaxCents = 0;
    let inputTaxCents = 0;
    let totalDocs = 0;
    for (const item of sorted) {
      totalDocs += item.documentCount;
      if (item.direction === 'Output Tax (Sales)') {
        outputTaxCents += item.signedTaxCents;
      } else {
        inputTaxCents += -item.signedTaxCents;
      }
    }
    const netTaxLiabilityCents = outputTaxCents - inputTaxCents;

    const rows: ReportRow[] = sorted.map(item => ({
      id: `tax:${item.key}`,
      cells: {
        direction: item.direction,
        taxName: item.taxName,
        documentCount: item.documentCount,
        taxableBaseCents: item.taxableBaseCents,
        taxCents: item.signedTaxCents,
      },
    }));

    return {
      rows,
      totals: {
        direction: 'Net Tax Liability',
        taxName: '',
        documentCount: totalDocs,
        taxableBaseCents: null,
        taxCents: netTaxLiabilityCents,
      },
      metadata: {
        outputTaxCents,
        inputTaxCents,
        netTaxLiabilityCents,
        documentCount: totalDocs,
      },
      scope: {
        period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
      },
    };
  },
});

// ---------------------------------------------------------------------------
// 12. Inventory Valuation (`inventory-valuation`)
// ---------------------------------------------------------------------------
export const inventoryValuationReport = defineReport({
  id: 'inventory-valuation',
  title: 'Inventory Valuation Summary',
  titleHe: 'שווי מלאי',
  category: 'ledger',
  description: 'On-hand inventory quantities, unit costs, extended stock valuation, and reconciliation against Inventory GL accounts.',
  paramsSchema: asOfParams,
  columns: [
    { id: 'sku', header: 'SKU', headerHe: 'מק״ט', kind: 'text', align: 'left' },
    { id: 'item', header: 'Item', headerHe: 'פריט', kind: 'text', align: 'left' },
    { id: 'category', header: 'Category', headerHe: 'קטגוריה', kind: 'text', align: 'left' },
    { id: 'quantity', header: 'Qty On Hand', headerHe: 'כמות במלאי', kind: 'integer', align: 'right' },
    { id: 'unitCostCents', header: 'Unit Cost', headerHe: 'עלות יחידה', kind: 'money_cents', align: 'right' },
    { id: 'valueCents', header: 'Asset Value', headerHe: 'שווי מלאי', kind: 'money_cents', align: 'right' },
    { id: 'shareBps', header: 'Share', headerHe: 'נתח', kind: 'percent_bps', align: 'right' },
  ],
  emptyMessage: 'No tracked inventory items found in this workspace.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency, timezone } = ctx.scope;
    const asOfIso = params.asOfDate ?? getDateInTimezoneISO(new Date(), timezone);
    const [items, { accounts, transactions }] = await Promise.all([
      loadWorkspaceCollection<InventoryItem>(ctx.db, 'inventory', workspaceId),
      loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, asOfIso),
    ]);

    const valuation = computeInventoryValuation(
      items,
      accounts,
      transactions,
      asOfIso,
      Boolean(ctx.workspaceData.standardCosting),
      baseCurrency,
    );

    const rows: ReportRow[] = valuation.rows.map(row => ({
      id: `item:${row.itemId}`,
      cells: {
        sku: row.sku,
        item: row.name,
        category: row.category,
        quantity: row.quantity,
        unitCostCents: row.unitCostCents,
        valueCents: row.valueCents,
        shareBps:
          valuation.totalValueCents > 0 && row.valueCents > 0
            ? Math.round((row.valueCents / valuation.totalValueCents) * 10000)
            : 0,
      },
    }));

    const totalQty = valuation.rows.reduce((sum, r) => sum + r.quantity, 0);

    return {
      rows,
      totals: {
        sku: '',
        item: 'Total Inventory Value',
        category: '',
        quantity: totalQty,
        unitCostCents: null,
        valueCents: valuation.totalValueCents,
        shareBps: rows.length > 0 && valuation.totalValueCents > 0 ? 10000 : 0,
      },
      metadata: {
        asOfDate: asOfIso,
        itemCount: rows.length,
        totalValueCents: valuation.totalValueCents,
        ledgerValueCents: valuation.ledgerValueCents,
        differenceCents: valuation.differenceCents,
        negativeStockItems: valuation.negativeStockItems,
      },
      scope: {
        period: { asOfDate: asOfIso, endDate: asOfIso },
      },
    };
  },
});

// ---------------------------------------------------------------------------
// 13. Payment Settlement Ledger (`payment-ledger` — EG-2)
// ---------------------------------------------------------------------------
const paymentLedgerParams = z
  .object({
    startDate: dayParam.optional(),
    endDate: dayParam.optional(),
    partyId: z.string().trim().min(1).max(160).optional(),
    documentId: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

interface StoredAllocationDoc {
  id: string;
  date?: string;
  kind?: string;
  side?: string;
  partyId?: string | null;
  documentType?: string;
  documentId?: string;
  sourceType?: string;
  sourceId?: string;
  currency?: string;
  amountCents?: number;
  baseClearedCents?: number;
  baseSettledCents?: number;
  realizedFxCents?: number;
  dateSource?: string;
}

export const paymentLedgerReport = defineReport({
  id: 'payment-ledger',
  title: 'Payment & Settlement Ledger',
  titleHe: 'יומן סילוקים והקצאות תשלום',
  category: 'ledger',
  description: 'Immutable paymentAllocations rows with base cleared amounts, base settled amounts, realized FX, and date provenance.',
  paramsSchema: paymentLedgerParams,
  columns: [
    { id: 'date', header: 'Settlement Date', headerHe: 'תאריך סילוק', kind: 'date', align: 'left' },
    { id: 'kind', header: 'Kind', headerHe: 'סוג', kind: 'text', align: 'left' },
    { id: 'document', header: 'Document', headerHe: 'מסמך', kind: 'text', align: 'left' },
    { id: 'source', header: 'Source', headerHe: 'מקור', kind: 'text', align: 'left' },
    { id: 'dateSource', header: 'Date Provenance', headerHe: 'מקור תאריך', kind: 'text', align: 'left' },
    { id: 'baseClearedCents', header: 'Base Cleared', headerHe: 'נסלק במטבע בסיס', kind: 'money_cents', align: 'right' },
    { id: 'baseSettledCents', header: 'Base Settled', headerHe: 'שולם במטבע בסיס', kind: 'money_cents', align: 'right' },
    { id: 'realizedFxCents', header: 'Realized FX', headerHe: 'הפרשי שער ממומשים', kind: 'money_cents', align: 'right' },
  ],
  emptyMessage: 'No payment-ledger allocation rows recorded in the selected scope.',
  async compute(ctx, params) {
    const { workspaceId } = ctx.scope;
    const { startDate, endDate, partyId, documentId } = params;
    const allRows = await loadWorkspaceCollection<StoredAllocationDoc>(ctx.db, ALLOCATIONS, workspaceId);

    const filtered = allRows
      .filter(r => {
        const d = String(r.date || '').slice(0, 10);
        if (!inOptionalDateRange(d || undefined, startDate, endDate)) return false;
        if (partyId && r.partyId !== partyId) return false;
        if (documentId && r.documentId !== documentId) return false;
        return true;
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
      metadata: {
        allocationCount: rows.length,
        totalClearedCents,
        totalSettledCents,
        totalRealizedFxCents,
      },
      scope: {
        period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) },
      },
    };
  },
});
