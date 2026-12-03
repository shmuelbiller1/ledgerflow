/**
 * Israel's allocation numbers (PLAN IL-6, "חשבוניות ישראל", מספר הקצאה): a tax invoice to a business
 * buyer (one with a VAT / dealer number) above a threshold before VAT needs an allocation number from
 * the Tax Authority, or the buyer cannot deduct its VAT. The threshold steps down by date (rows with
 * the source). Until the workspace is registered for the Tax Authority's service the number is typed
 * on the invoice by hand (docs/FOR_YOU.md 42). Pure.
 */
import { IL_VAT_STANDARD, rateOn, type DatedRate } from './ilVatRates';
import { convertMinorUnits } from '../currencyMinorUnits';

const ITA = 'https://www.gov.il/he/departments/topics/israel-invoices';

/** The threshold before VAT, in agorot (stored in `rate` as shekels for the shared row shape). */
export const IL_ALLOCATION_THRESHOLD: DatedRate[] = [
  { validFrom: '2024-05-05', validTo: '2024-12-31', rate: 25000, source: ITA },
  { validFrom: '2025-01-01', validTo: '2025-12-31', rate: 20000, source: ITA },
  { validFrom: '2026-01-01', validTo: '2026-05-31', rate: 10000, source: ITA },
  { validFrom: '2026-06-01', rate: 5000, source: ITA },
];

/** The threshold in agorot on `date`, or undefined before the rule began. */
export function allocationThresholdCents(date: string): number | undefined {
  const row = rateOn(IL_ALLOCATION_THRESHOLD, date);
  return row ? Math.round(row.rate * 100) : undefined;
}

export interface AllocationInput { date: string; netCents: number; currency: string; exchangeRate?: number; buyerVatNumber?: string; taxCents: number }

/**
 * AR-02 / AR-03 (audit #1002): the assessment, with a missing fact kept apart from "not needed".
 * - `required`: a business buyer, a fully taxed invoice, net above the threshold in shekels;
 * - `not-required`: before the rule, no VAT, or net at or below the threshold;
 * - `unknown`: a fact that decides it is missing — the exchange rate of a foreign invoice, or the
 *   buyer's VAT number on an invoice above the threshold (a business buyer would need a number);
 * - `review`: above the threshold but only partly taxed (mixed taxable and zero-rated or exempt lines),
 *   where the Tax Authority's FAQ describes the VAT amount as the criterion and its VAT is under the
 *   threshold's VAT. This is a flag for an Israeli tax adviser, not a legal answer either way.
 */
export type AllocationStatus = 'required' | 'not-required' | 'unknown' | 'review';
export interface AllocationAssessment {
  status: AllocationStatus;
  reason: 'before-rule' | 'no-vat' | 'below-threshold' | 'no-exchange-rate' | 'no-buyer-vat-number' | 'mixed-tax' | 'above-threshold';
  thresholdCents?: number;
}

export function assessAllocationNumber(input: AllocationInput): AllocationAssessment {
  const threshold = allocationThresholdCents(input.date);
  if (threshold === undefined) return { status: 'not-required', reason: 'before-rule' };
  if (!(input.taxCents > 0)) return { status: 'not-required', reason: 'no-vat', thresholdCents: threshold };
  const foreign = input.currency !== 'ILS';
  const rate = Number(input.exchangeRate);
  if (foreign && !(Number.isFinite(rate) && rate > 0)) return { status: 'unknown', reason: 'no-exchange-rate', thresholdCents: threshold };
  const toShekels = (cents: number) => (foreign ? convertMinorUnits(cents, rate, input.currency, 'ILS') : cents);
  const netShekels = toShekels(input.netCents);
  if (!(netShekels > threshold)) return { status: 'not-required', reason: 'below-threshold', thresholdCents: threshold };
  if (!input.buyerVatNumber?.trim()) return { status: 'unknown', reason: 'no-buyer-vat-number', thresholdCents: threshold };
  const vatRate = rateOn(IL_VAT_STANDARD, input.date)?.rate;
  if (vatRate !== undefined) {
    const fullVat = Math.round(input.netCents * vatRate);
    // more than a rounding cent short of full VAT on the net: some of the net is not taxed at the standard rate
    const partlyTaxed = input.taxCents < fullVat - 1;
    if (partlyTaxed && toShekels(input.taxCents) <= Math.round(threshold * vatRate)) return { status: 'review', reason: 'mixed-tax', thresholdCents: threshold };
  }
  return { status: 'required', reason: 'above-threshold', thresholdCents: threshold };
}

/** Whether an invoice definitely needs an allocation number (only `required`; see assessAllocationNumber for the rest). */
export function needsAllocationNumber(input: AllocationInput): boolean {
  return assessAllocationNumber(input).status === 'required';
}

/** Plain words for an assessment that is not `required` / `not-required`. */
export function allocationOpenQuestion(a: AllocationAssessment): string | null {
  if (a.reason === 'no-exchange-rate') return 'The exchange rate is not recorded yet, so whether this invoice needs an allocation number is unknown. Enter the rate before issuing it.';
  if (a.reason === 'no-buyer-vat-number') return 'The buyer has no VAT (dealer) number recorded. If the buyer is a business, this invoice needs an allocation number: record the number or confirm the buyer is not a business.';
  if (a.reason === 'mixed-tax') return 'Part of this invoice is not taxed at the standard rate. Whether it needs an allocation number may turn on the VAT amount rather than the net: check with an Israeli tax adviser.';
  return null;
}

/** An allocation number is 9 digits (the Tax Authority's confirmation number). */
export const allocationNumberProblem = (value: string) => (/^\d{9}$/.test(value.trim()) ? null : 'An allocation number is 9 digits');
