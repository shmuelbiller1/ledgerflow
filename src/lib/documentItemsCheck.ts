import { calculateDocumentTax } from './documentMath';
import { formatDecimal } from './moneyFormat';

/**
 * Audit F8 (5 Nov): an invoice or bill whose total is smaller than its own items can say. The audit saved one item of
 * $100.00 on a sent invoice with a total of $0.01, and the server posted $0.01. Totals follow several rules (tax
 * added or included, the explicit tax-code form, a header discount, retainage), so this refuses only what none of
 * them allows: whatever the tax rule, the total owed is at least the items less the header discount and retainage.
 * Items without a whole-cent amount, and documents without items, are not judged. A cent per item is allowed for
 * rounding. Returns the refusal message, or null when the total is possible.
 */
export function itemsExceedTotal(doc: { amountCents?: unknown; items?: unknown; discountCents?: unknown; retainageCents?: unknown }): string | null {
  if (!Array.isArray(doc.items) || doc.items.length === 0) return null;
  const amounts: number[] = [];
  for (const item of doc.items as Array<{ amountCents?: unknown }>) {
    if (!item || !Number.isSafeInteger(item.amountCents)) return null;
    amounts.push(item.amountCents as number);
  }
  if (!Number.isSafeInteger(doc.amountCents)) return null;
  const items = amounts.reduce((sum, a) => sum + a, 0);
  const off = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);
  const least = items - off(doc.discountCents) - off(doc.retainageCents) - amounts.length;
  if (items <= 0 || (doc.amountCents as number) >= least) return null;
  return `The document total (${doc.amountCents}) is less than its items allow (${items} in items, less ${off(doc.discountCents)} discount and ${off(doc.retainageCents)} retainage). Recalculate the total and save again.`;
}

export interface DocumentLineTotalMismatch {
  documentTotalCents: number;
  lineTotalCents: number;
}

/** The same warning at the command boundary and in a reviewed draft, in the document's currency. */
export function documentLineTotalWarning(
  collection: 'invoices' | 'bills',
  mismatch: DocumentLineTotalMismatch,
  currency?: unknown,
): string {
  const code = String(currency || '').trim().toUpperCase();
  const money = (cents: number) => code ? `${code} ${formatDecimal(cents, code)}` : `${cents} minor units`;
  const kind = collection === 'invoices' ? 'invoice' : 'bill';
  return `The ${kind} total is ${money(mismatch.documentTotalCents)}, but its lines add up to ${money(mismatch.lineTotalCents)}. The difference was spread across the line amounts when the ledger was posted; review the document.`;
}

type DocumentLineTotalInput = {
  amountCents?: unknown;
  items?: unknown;
  splits?: unknown;
  discountCents?: unknown;
  retainageCents?: unknown;
  taxAmountCents?: unknown;
  taxCents?: unknown;
  salesTaxCents?: unknown;
  taxRate?: unknown;
  taxInclusive?: unknown;
  pricesIncludeTax?: unknown;
};

const whole = (value: unknown): value is number => Number.isSafeInteger(value);
const nonNegative = (value: unknown): number => whole(value) && (value as number) > 0 ? value as number : 0;

/**
 * SF-14: the header and its lines disagree, and the posting has therefore spread the difference over
 * the lines. Return the two actual figures when the saved tax/discount fields cannot explain the
 * difference. This is deliberately a notice, not a second accounting policy: older documents may
 * legitimately use either tax-inclusive or tax-exclusive lines when `pricesIncludeTax` was never saved.
 */
export function documentLineTotalMismatch(
  doc: DocumentLineTotalInput,
  collection: 'invoices' | 'bills',
): DocumentLineTotalMismatch | null {
  const lines = collection === 'bills' ? doc.splits : doc.items;
  if (!Array.isArray(lines) || lines.length === 0 || !whole(doc.amountCents) || (doc.amountCents as number) < 0) return null;
  let lineTotal = 0;
  for (const line of lines) {
    const amount = (line as { amountCents?: unknown } | null)?.amountCents;
    if (!whole(amount)) return null;
    lineTotal += amount as number;
    if (!Number.isSafeInteger(lineTotal)) return null;
  }
  // Zero and credit-only documents do not have the positive bill/invoice case this notice describes.
  if (lineTotal <= 0 || lineTotal === doc.amountCents) return null;

  const discount = Math.min(nonNegative(doc.discountCents), lineTotal);
  const retainage = nonNegative(doc.retainageCents);
  let explicitTax: number | undefined;
  for (const key of ['taxAmountCents', 'taxCents', 'salesTaxCents'] as const) {
    if (doc[key] === undefined || doc[key] === null) continue;
    if (!whole(doc[key])) return null;
    explicitTax = Math.max(0, doc[key] as number);
    break;
  }
  let taxRate = 0;
  if (doc.taxRate !== undefined && doc.taxRate !== null) {
    taxRate = Number(doc.taxRate);
    if (!Number.isFinite(taxRate) || taxRate < 0) return null;
  }

  // An explicit pricesIncludeTax flag is authoritative. Without it, accept either interpretation;
  // taxInclusive describes the saved total, not whether the individual lines include tax.
  const modes = typeof doc.pricesIncludeTax === 'boolean' ? [doc.pricesIncludeTax] : [true, false];
  const tolerance = lines.length; // the same per-line rounding allowance as itemsExceedTotal
  for (const pricesIncludeTax of modes) {
    const tax = explicitTax ?? (taxRate > 0
      ? calculateDocumentTax({ amountCents: lineTotal, discountCents: discount, taxRate, taxInclusive: pricesIncludeTax })
      : 0);
    const base = Math.max(0, lineTotal - discount);
    const expected = pricesIncludeTax ? base : base + tax;
    // Retainage has existed in both forms of these documents; do not turn its old treatment into a new refusal.
    for (const withheld of retainage > 0 ? [0, retainage] : [0]) {
      const possible = expected - withheld;
      if (possible >= 0 && Math.abs((doc.amountCents as number) - possible) <= tolerance) return null;
    }
  }
  return { documentTotalCents: doc.amountCents as number, lineTotalCents: lineTotal };
}
