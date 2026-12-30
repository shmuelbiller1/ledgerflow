/**
 * Canonical Document Arithmetic & Tax Calculation Library
 * 
 * Central source of truth for:
 * 1. Tax calculation (inclusive vs. exclusive rates)
 * 2. Net taxable base calculations
 * 3. Amount due and payment settlements
 * 4. Line-item arithmetic across Invoices, Bills, Estimates, and Credit Notes.
 */

import { convertMinorUnits } from './currencyMinorUnits';

export interface DocumentTaxLineInput {
  amountCents?: number;
  taxAmountCents?: number;
  taxRate?: number;
  taxCodeId?: string;
  taxTreatment?: string;
}

export interface DocumentTaxInput {
  amountCents?: number;
  taxAmountCents?: number;
  taxCents?: number;
  salesTaxCents?: number;
  taxRate?: number;
  taxInclusive?: boolean;
  pricesIncludeTax?: boolean;
  discountCents?: number;
  retainageCents?: number;
  /** A bill's splits or an invoice's items: a line may carry its own tax (lineTax.ts). */
  items?: unknown;
  splits?: unknown;
  /**
   * 2 = saved by the tax-code forms (src/areas/tax/domain/taxCodes.ts documentTotals): `amountCents` is the
   * total owed (after the discount, tax included) and `taxAmountCents` the tax, both explicit.
   * Documents without it keep the older rules below.
   */
  taxVersion?: number;
}

/**
 * Normalizes user-entered tax rate (e.g. 20, 20.0, 0.20 -> 0.20)
 */
export function normalizeTaxRate(taxRate?: number): number {
  if (taxRate === undefined || taxRate === null || Number.isNaN(taxRate) || taxRate <= 0) {
    return 0;
  }
  return taxRate > 1 ? taxRate / 100 : taxRate;
}

/**
 * Computes exact tax in integer cents for an invoice or bill.
 * Handles explicit overrides, tax-inclusive gross amounts, and tax-exclusive net amounts.
 */
/** Tax on lines that carry their own tax fields, or null when no line does (the document-level rules below apply). */
function lineTaxSum(doc: DocumentTaxInput): number | null {
  const splits = Array.isArray(doc.splits) ? doc.splits as DocumentTaxLineInput[] : null;
  const items = Array.isArray(doc.items) ? doc.items as DocumentTaxLineInput[] : null;
  const lines = splits && splits.length ? splits : items && items.length ? items : null;
  const ownTaxField = (line: DocumentTaxLineInput, field: keyof DocumentTaxLineInput) => Object.hasOwn(line, field) && line[field] !== undefined;
  if (!lines || !lines.some(line => line && (ownTaxField(line, 'taxRate') || ownTaxField(line, 'taxAmountCents')
    || ownTaxField(line, 'taxCodeId') || ownTaxField(line, 'taxTreatment')))) return null;
  const inclusive = doc.pricesIncludeTax ?? doc.taxInclusive ?? false;
  let sum = 0;
  for (const line of lines) {
    if (!line) continue;
    if (line.taxAmountCents !== undefined && line.taxAmountCents !== null && !Number.isNaN(line.taxAmountCents)) {
      sum += Math.max(0, Math.round(line.taxAmountCents));
      continue;
    }
    const treatment = line.taxTreatment;
    if (treatment === 'zero_rated' || treatment === 'exempt' || treatment === 'out_of_scope' || treatment === 'reverse_charge') continue;
    const rate = normalizeTaxRate(line.taxRate);
    if (rate === 0) continue;
    const amount = Math.max(0, Math.round(line.amountCents || 0));
    if (amount === 0) continue;
    sum += inclusive ? Math.max(0, Math.round(amount - amount / (1 + rate))) : Math.max(0, Math.round(amount * rate));
  }
  return sum;
}

export function calculateDocumentTax(doc: DocumentTaxInput): number {
  if (doc.taxAmountCents !== undefined && doc.taxAmountCents !== null && !Number.isNaN(doc.taxAmountCents)) {
    return Math.max(0, Math.round(doc.taxAmountCents));
  }
  if (doc.taxCents !== undefined && doc.taxCents !== null && !Number.isNaN(doc.taxCents)) {
    return Math.max(0, Math.round(doc.taxCents));
  }
  if (doc.salesTaxCents !== undefined && doc.salesTaxCents !== null && !Number.isNaN(doc.salesTaxCents)) {
    return Math.max(0, Math.round(doc.salesTaxCents));
  }

  const fromLines = lineTaxSum(doc);
  if (fromLines !== null) return fromLines;

  const rate = normalizeTaxRate(doc.taxRate);
  if (rate === 0) return 0;

  const discount = Math.max(0, doc.discountCents || 0);

  if (doc.taxInclusive) {
    // Total is tax inclusive (Total = Net + Tax)
    const grossTotal = Math.max(0, (doc.amountCents || 0) - discount);
    if (grossTotal === 0) return 0;
    const computedTax = grossTotal - (grossTotal / (1 + rate));
    return Math.max(0, Math.round(computedTax));
  } else {
    // Total/Amount is tax exclusive (Tax = Base * Rate)
    const taxableBase = Math.max(0, (doc.amountCents || 0) - discount);
    if (taxableBase === 0) return 0;
    return Math.max(0, Math.round(taxableBase * rate));
  }
}

/** The amount before tax inside a tax-inclusive amount, for a total rate (0.155 = 15.5%). */
export function netFromGross(grossCents: number, totalRate: number): number {
  return Math.round(grossCents / (1 + totalRate));
}

/** The tax inside a gross amount, unrounded (Y-35: the caller rounds it by the workspace's policy). */
export function includedTaxExact(grossCents: number, totalRate: number): number {
  return grossCents - grossCents / (1 + totalRate);
}

/**
 * Computes the net pre-tax amount in integer cents.
 */
export function calculateDocumentNet(doc: DocumentTaxInput): number {
  // Explicit amounts: the total owed already has the discount taken off
  if (doc.taxVersion === 2) return Math.max(0, (doc.amountCents || 0) - calculateDocumentTax(doc));

  const discount = Math.max(0, doc.discountCents || 0);

  if (doc.taxInclusive) {
    const grossTotal = Math.max(0, (doc.amountCents || 0) - discount);
    const tax = calculateDocumentTax(doc);
    return Math.max(0, grossTotal - tax);
  } else {
    const base = Math.max(0, (doc.amountCents || 0) - discount);
    return base;
  }
}

/**
 * The deposit taken off an invoice (AF-03). A deposit is a payment in advance: tax is charged on
 * the full invoice, and the deposit only lowers the amount still due. It never changes the
 * taxable amount, and it can't be more than the invoice total.
 */
export function depositAppliedCents(doc: { amountCents?: number; depositCents?: number }): number {
  return Math.min(Math.max(0, doc.amountCents || 0), Math.max(0, Math.round(doc.depositCents || 0)));
}

/**
 * What payment records and applied credits have cleared on a document in the books' currency: the stored figure when
 * the document has one, else the document's settled-by-records amount converted once. New settlements add what they
 * cleared, rounded on its own, so several parts do not drift a cent apart from the books.
 */
export function recordsClearedBaseCents(
  doc: { settledByRecordsCents?: number; settledByRecordsBaseCents?: number; exchangeRate?: number; currency?: string | null },
  baseCurrency: string,
): number {
  if (typeof doc.settledByRecordsBaseCents === 'number' && Number.isFinite(doc.settledByRecordsBaseCents)) {
    return Math.max(0, Math.round(doc.settledByRecordsBaseCents));
  }
  const rate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  return convertMinorUnits(doc.settledByRecordsCents || 0, rate, doc.currency || baseCurrency, baseCurrency);
}

/**
 * The one open amount for an invoice or bill, used by both the invoice screen and every payment or credit check.
 *
 * Rule: a draft that waits for approval never reduces what is open. The screen reads the live document, and a
 * settlement check in a sandbox reads the posted document and posted settlements (postedState.ts), so both
 * sides always see the same figure.
 */
export function openAmountCents(doc: {
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
}): number {
  const total = Math.max(0, doc.amountCents || 0);
  const paid = Math.max(0, doc.amountPaidCents || 0);
  return Math.max(0, total - depositAppliedCents(doc) - paid);
}

/**
 * Computes remaining amount due for invoices or bills: the total less the deposit received in
 * advance and the payments and credits made.
 */
export function calculateAmountDue(doc: {
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
}): number {
  return openAmountCents(doc);
}

/** Status of a document once `paidCents` in total has been paid or credited on it. */
export function settledStatus(
  doc: { amountCents?: number; depositCents?: number },
  paidCents: number
): 'paid' | 'partially_paid' {
  return calculateAmountDue({ ...doc, amountPaidCents: paidCents }) === 0 ? 'paid' : 'partially_paid';
}

/**
 * The part of an invoice/bill's paid amount that its own ledger posting records as cash.
 * Payments recorded as payment records, and credits applied to the document, post their own
 * entries (or none: a credit already reduced receivables/payables when it was issued); they are
 * counted in `settledByRecordsCents` and must not be posted again when the document is re-posted.
 * A document marked paid without a recorded amount counts as paid in full, less its deposit
 * ("mark as paid").
 */
export function cashPostedWithDocumentCents(doc: {
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
  settledByRecordsCents?: number;
  status?: string;
}): number {
  if (doc.status !== 'paid' && doc.status !== 'partially_paid') return 0;
  // "Mark as paid" settles what the deposit left
  const paid = doc.amountPaidCents || (doc.status === 'paid' ? Math.max(0, doc.amountCents || 0) - depositAppliedCents(doc) : 0);
  return Math.max(0, paid - Math.max(0, doc.settledByRecordsCents || 0));
}
