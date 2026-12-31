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

export type TaxTreatment = 'standard' | 'zero_rated' | 'exempt' | 'reverse_charge' | 'out_of_scope';

export interface TaxComponent {
  name: string;
  /** Percent, e.g. 5 or 9.975. */
  rate: number;
  /** Jurisdiction metadata when supplied by a rate provider (for example OpenTaxRate). */
  level?: 'country' | 'state' | 'county' | 'city' | 'district';
  code?: string;
  ids?: string[];
  /** Charged on the amount plus the parts listed before it. */
  compound?: boolean;
}

export interface TaxCode {
  id: string;
  name: string;
  treatment: TaxTreatment;
  components: TaxComponent[];
}

export interface TaxBreakdown {
  treatment: TaxTreatment;
  netCents: number;
  /** Tax charged on the document (0 for zero-rated, exempt, reverse charge, out of scope). */
  taxCents: number;
  components: Array<TaxComponent & { taxCents: number }>;
  /** Reverse charge only: the tax the buyer must account for (due and reclaimable). */
  selfAssessedCents: number;
}

/**
 * Y-35: how a tax amount is rounded to whole cents, set per workspace (Settings). `half_up` is the
 * default and what every document saved before this setting used; `half_even` (banker's rounding)
 * sends exact halves to the even cent; `down` drops the fraction (some authorities allow it).
 * Only the tax on a document is rounded this way; line amounts and money conversion are unchanged.
 */
export type TaxRounding = 'half_up' | 'half_even' | 'down';

// a product like 1005 × 10 / 100 can land a hair off its exact value in floating point
const EPSILON = 1e-7;

/** A non-negative amount of cents (with a fraction) rounded to whole cents by the policy. */
export function roundTaxCents(cents: number, mode: TaxRounding = 'half_up'): number {
  if (!Number.isFinite(cents)) return 0;
  if (cents < 0) return -roundTaxCents(-cents, mode);
  const whole = Math.floor(cents + EPSILON);
  const fraction = cents - whole;
  if (mode === 'down') return whole;
  if (mode === 'half_even' && Math.abs(fraction - 0.5) < EPSILON) return whole % 2 === 0 ? whole : whole + 1;
  return fraction >= 0.5 - EPSILON ? whole + 1 : whole;
}

function componentTaxes(baseCents: number, components: TaxComponent[], mode: TaxRounding = 'half_up'): number[] {
  let running = 0;
  return components.map(c => {
    const onAmount = c.compound ? baseCents + running : baseCents;
    const tax = roundTaxCents((onAmount * c.rate) / 100, mode);
    running += tax;
    return tax;
  });
}

/** Tax per 1 of net amount, exactly (compound parts included), e.g. 0.05 + 0.09975 × 1.05. */
export function effectiveRate(components: TaxComponent[]): number {
  let running = 0;
  for (const c of components) running += ((c.compound ? 1 + running : 1) * c.rate) / 100;
  return running;
}

/** The tax on an amount (net, or gross when `inclusive`) under a tax code. */
export function computeTax(amountCents: number, code: TaxCode | null | undefined, inclusive = false, rounding: TaxRounding = 'half_up'): TaxBreakdown {
  const amount = Math.max(0, Math.round(amountCents || 0));
  const treatment = code?.treatment || 'out_of_scope';
  const components = code?.components?.filter(c => Number.isFinite(c.rate) && c.rate > 0) || [];
  const none: TaxBreakdown = { treatment, netCents: amount, taxCents: 0, components: [], selfAssessedCents: 0 };
  if (!code || components.length === 0 || treatment === 'zero_rated' || treatment === 'exempt' || treatment === 'out_of_scope') return none;

  if (treatment === 'reverse_charge') {
    const taxes = componentTaxes(amount, components, rounding);
    return { ...none, selfAssessedCents: taxes.reduce((s, t) => s + t, 0), components: components.map((c, i) => ({ ...c, taxCents: taxes[i] })) };
  }

  let net = amount;
  let taxes: number[];
  if (inclusive) {
    const rate = effectiveRate(components);
    // half up keeps the long-standing calculation (net rounded, tax the rest); another policy rounds
    // the included tax itself, so 'down' on 19.99 at 10% gives 1.81 (of 1.8172…), and the net is the rest
    net = rounding === 'half_up' ? netFromGross(amount, rate) : amount - roundTaxCents(includedTaxExact(amount, rate), rounding);
    // the net is what is left of the gross after tax, so the policy rounds the net's tax parts
    taxes = componentTaxes(net, components, rounding);
    // the parts must add up to the gross amount exactly: a rounding cent more goes on the last part;
    // cents less come off the parts from the last one back, never taking a part below zero
    let residual = amount - net - taxes.reduce((s, t) => s + t, 0);
    if (residual > 0) taxes[taxes.length - 1] += residual;
    for (let i = taxes.length - 1; residual < 0 && i >= 0; i--) {
      const take = Math.min(taxes[i], -residual);
      taxes[i] -= take;
      residual += take;
    }
  } else {
    taxes = componentTaxes(net, components, rounding);
  }
  return {
    treatment, netCents: net, taxCents: taxes.reduce((s, t) => s + t, 0), selfAssessedCents: 0,
    components: components.map((c, i) => ({ ...c, taxCents: taxes[i] })),
  };
}

/** The workspace's saved tax rates as tax codes (a rate without parts is one part at its rate). */
export function taxCodeFromRate(rate: { id: string; name: string; rate?: number; treatment?: TaxTreatment; components?: TaxComponent[] }): TaxCode {
  // Only the single legacy `rate` may be a fraction (0.2 = 20%). Components are always saved as
  // percentages (TaxManager), so a 0.5% component must stay 0.5, not become 50 (AI #4, D-11).
  const percent = (r: number) => (r > 0 && r <= 1 ? r * 100 : r);
  const components = rate.components?.length
    ? rate.components.map(c => ({ ...c, rate: Number(c.rate) || 0 }))
    : [{ name: rate.name, rate: percent(Number(rate.rate) || 0) }];
  return { id: rate.id, name: rate.name, treatment: rate.treatment || 'standard', components };
}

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
  /** The document forms' explicit flag; wins over the older taxInclusive flag when present. */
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

interface WrittenOffFields {
  amountCents?: number;
  amountPaidCents?: number;
  settledByRecordsCents?: number;
  depositCents?: number;
  writtenOffCents?: number;
  /**
   * Server-written marker (badDebtService): this document's paid/settled counters already exclude the
   * written-off part, so the split never has to be inferred from the figures. Set by every write-off
   * and by the void/reverse paths that normalize an older folded document at their mutation boundary.
   */
  paidExcludesWriteOff?: boolean;
  /** Server-written: what the write-off cleared in the books' currency, so balances never reconvert it. */
  writtenOffBaseCents?: number;
}

function roundedCents(value?: number): number {
  return Math.max(0, Math.round(value || 0));
}

/**
 * Older write-offs folded the written-off part into amountPaidCents (and the settled-by-records
 * counters). Detect that stored shape so reads and repairs of old records show the same two figures
 * as new ones. New write-offs keep them apart at the source and say so with `paidExcludesWriteOff`.
 *
 * The marker is the durable signal. Without it the document predates the split, and every writer
 * from then folded the write-off into both counters: untouched, paid + writtenOff exceeds the
 * obligation; after a payment was voided under the old rules the counters were lowered by the
 * payment but still contain the written-off part (each at least it), which is the second shape
 * below. A document whose paid counter never contained the write-off (paid below it) is not
 * folded. The services that lower those counters (payment voids, write-off reversal) normalize a
 * folded document and set the marker in the same write.
 */
export function writtenOffFoldedIntoPaid(doc: WrittenOffFields): boolean {
  if (doc.paidExcludesWriteOff === true) return false;
  const writtenOff = roundedCents(doc.writtenOffCents);
  if (writtenOff === 0) return false;
  const paid = roundedCents(doc.amountPaidCents);
  const settled = roundedCents(doc.settledByRecordsCents);
  const netObligation = Math.max(0, roundedCents(doc.amountCents) - depositAppliedCents(doc));
  if (paid + writtenOff > netObligation) return true;
  // Folded, then a payment voided under the old rules: the void lowered both counters by the
  // payment, but the written-off part is still inside each of them.
  return paid >= writtenOff && settled >= writtenOff;
}

/**
 * What the write-off cleared in the books' currency: the figure the write-off itself stored when it
 * had one (its entry's own base amount), else the written-off part converted at the document's rate,
 * exactly as the stored-base open balance converts the rest of the document.
 */
export function writtenOffBaseCents(
  doc: WrittenOffFields & { exchangeRate?: number; currency?: string | null },
  baseCurrency: string,
): number {
  // (a stored 0 with a live write-off means none was stored then — fall through to the conversion)
  if (typeof doc.writtenOffBaseCents === 'number' && Number.isFinite(doc.writtenOffBaseCents) && doc.writtenOffBaseCents > 0) {
    return Math.round(doc.writtenOffBaseCents);
  }
  const rate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  return convertMinorUnits(roundedCents(doc.writtenOffCents), rate, doc.currency || baseCurrency, baseCurrency);
}

/** What was paid on a document, with a written-off part never counted as paid. */
export function documentPaidCents(doc: WrittenOffFields): number {
  const paid = roundedCents(doc.amountPaidCents);
  return writtenOffFoldedIntoPaid(doc) ? Math.max(0, paid - roundedCents(doc.writtenOffCents)) : paid;
}

/** What payment records and applied credits settled, keeping a written-off part out of that figure. */
export function documentSettledByRecordsCents(doc: WrittenOffFields & { settledByRecordsCents?: number }): number {
  const settled = roundedCents(doc.settledByRecordsCents);
  return writtenOffFoldedIntoPaid(doc) ? Math.max(0, settled - roundedCents(doc.writtenOffCents)) : settled;
}

/**
 * Computes remaining amount due for invoices or bills: the total less the deposit received in
 * advance, the payments and credits made, and any amount written off as bad debt.
 */
export function calculateAmountDue(doc: WrittenOffFields): number {
  const total = roundedCents(doc.amountCents);
  return Math.max(0, total - depositAppliedCents(doc) - documentPaidCents(doc) - roundedCents(doc.writtenOffCents));
}

/**
 * The one open amount for an invoice or bill, used by both the invoice screen and every payment or credit check.
 *
 * Rule: a draft that waits for approval never reduces what is open. The screen reads the live document, and a
 * settlement check in a sandbox reads the posted document and posted settlements (postedState.ts), so both
 * sides always see the same figure.
 */
export function openAmountCents(doc: WrittenOffFields): number {
  return calculateAmountDue(doc);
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
export function cashPostedWithDocumentCents(doc: WrittenOffFields & {
  settledByRecordsCents?: number;
  status?: string;
}): number {
  if (doc.status !== 'paid' && doc.status !== 'partially_paid') return 0;
  const writtenOff = roundedCents(doc.writtenOffCents);
  // "Mark as paid" settles what the deposit left, less any amount written off
  const paid = documentPaidCents(doc) || (doc.status === 'paid' ? Math.max(0, roundedCents(doc.amountCents) - depositAppliedCents(doc) - writtenOff) : 0);
  return Math.max(0, paid - documentSettledByRecordsCents(doc));
}
