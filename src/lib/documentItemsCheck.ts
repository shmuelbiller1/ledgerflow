import { calculateDocumentTax, type DocumentTaxInput } from './documentMath';

/**
 * Audit F8 (5 Nov): an invoice or bill whose total is smaller than its own items can say. The audit saved one item of
 * $100.00 on a sent invoice with a total of $0.01, and the server posted $0.01. Totals follow several rules (tax
 * added or included, the explicit tax-code form, a header discount, retainage), so this refuses only what none of
 * them allows: whatever the tax rule, the total owed is at least the items less the header discount and retainage.
 * Items without a whole-cent amount, and documents without items, are not judged. A cent per item is allowed for
 * rounding. Returns what the total, items, discount and retainage are, or null when the total is possible.
 */
export function itemsExceedTotal(doc: { amountCents?: unknown; items?: unknown; discountCents?: unknown; retainageCents?: unknown }): { totalCents: number; itemsCents: number; discountCents: number; retainageCents: number } | null {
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
  return { totalCents: doc.amountCents as number, itemsCents: items, discountCents: off(doc.discountCents), retainageCents: off(doc.retainageCents) };
}

/** The parts of a document and its total, when they do not add up to each other. */
export interface TotalDifference { linesCents: number; taxCents: number; discountCents: number; retainageCents: number; totalCents: number; differenceCents: number }

/**
 * SF-14: a bill of 100.00 whose lines are 90.00 is recorded at 100.00, the 10.00 put on its lines. That is said to who
 * recorded it (a connected app, or the person who accepts its draft). Only when no tax, discount or retainage explains it:
 * every way a total can be made up is tried, with one smallest unit per line for rounding, and a doubt says nothing.
 */
export function totalDifference(doc: DocumentTaxInput & { items?: unknown; splits?: unknown; retainageCents?: number }): TotalDifference | null {
  const lines = (doc.splits ?? doc.items) as Array<{ amountCents?: unknown }> | undefined;
  const totalCents = doc.amountCents;
  if (!Array.isArray(lines) || !lines.length || !Number.isSafeInteger(totalCents) || !lines.every(line => Number.isSafeInteger(line?.amountCents))) return null;
  const linesCents = lines.reduce((sum, line) => sum + (line.amountCents as number), 0);
  const discountCents = Math.max(0, doc.discountCents || 0), retainageCents = Math.max(0, doc.retainageCents || 0);
  const taxCents = calculateDocumentTax({ ...doc, amountCents: linesCents });
  const expected = (tax: number, discount: number, retainage: number) => linesCents + tax - discount - retainage;
  for (const tax of [0, taxCents, calculateDocumentTax(doc)]) for (const discount of [0, discountCents]) for (const retainage of [0, retainageCents]) {
    if (Math.abs(totalCents! - expected(tax, discount, retainage)) <= lines.length) return null;
  }
  return { linesCents, taxCents, discountCents, retainageCents, totalCents: totalCents!, differenceCents: totalCents! - expected(doc.taxInclusive ? 0 : taxCents, discountCents, retainageCents) };
}

/**
 * TB-8: the strict form used when a document is saved or posted. Unlike `totalDifference`, it follows the tax,
 * discount and retainage the document actually declares; it never tries zeroing a set field to excuse a total.
 */
export function strictTotalDifference(doc: DocumentTaxInput & { items?: unknown; splits?: unknown; retainageCents?: number }): TotalDifference | null {
  const lines = (doc.splits ?? doc.items) as Array<{ amountCents?: unknown }> | undefined;
  const totalCents = doc.amountCents;
  if (!Array.isArray(lines) || !lines.length || !Number.isSafeInteger(totalCents) || !lines.every(line => Number.isSafeInteger(line?.amountCents))) return null;
  const linesCents = lines.reduce((sum, line) => sum + (line.amountCents as number), 0);
  const discountCents = Math.max(0, doc.discountCents || 0), retainageCents = Math.max(0, doc.retainageCents || 0);
  const inclusive = typeof doc.pricesIncludeTax === 'boolean' ? doc.pricesIncludeTax : Boolean(doc.taxInclusive);
  const taxCents = calculateDocumentTax({ ...doc, amountCents: linesCents, taxInclusive: inclusive });
  const taxPart = inclusive ? 0 : taxCents;
  // Both recorded forms of money kept back are valid: a total that already includes the retainage, and a total
  // that is only what falls due now (lines less retainage). Tax and discount are still never zeroed to fit.
  const withRetainage = linesCents + taxPart - discountCents - retainageCents;
  const withoutRetainage = linesCents + taxPart - discountCents;
  if (Math.abs(totalCents! - withRetainage) <= lines.length) return null;
  if (retainageCents > 0 && Math.abs(totalCents! - withoutRetainage) <= lines.length) return null;
  return { linesCents, taxCents, discountCents, retainageCents, totalCents: totalCents!, differenceCents: totalCents! - withRetainage };
}
