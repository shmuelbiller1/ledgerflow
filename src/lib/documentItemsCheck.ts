/** SF-14 (#1620, from #1725): what the caller sent and what was stored, when the header total and line sum differ. */
export interface DocumentTotalDifference {
  sent: { amountCents: number; lineSumCents: number };
  stored: { amountCents: number; lineSumCents: number };
  /** The stored header total less the stored line sum. */
  differenceCents: number;
}

function wholeCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function sumLineAmounts(lines: unknown): number | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  let total = 0;
  for (const line of lines) {
    const amount = line && typeof line === 'object' ? (line as { amountCents?: unknown }).amountCents : undefined;
    if (!wholeCents(amount)) return null;
    total += amount;
  }
  return total;
}

/**
 * A bill or invoice whose header total does not match its lines is saved as sent and posted at the
 * header total, with the difference spread over its ledger lines. This reports both numbers as sent
 * and as stored so a connected app can see the gap; null means the lines are absent or not whole
 * cents, or the stored header and lines agree.
 */
export function documentTotalDifference(
  sentDocument: { amountCents?: unknown; items?: unknown; splits?: unknown },
  storedDocument: { amountCents?: unknown; items?: unknown; splits?: unknown },
  linesField: 'items' | 'splits',
): DocumentTotalDifference | null {
  const sentAmount = sentDocument.amountCents;
  const storedAmount = storedDocument.amountCents;
  const sentLineSum = sumLineAmounts(sentDocument[linesField]);
  const storedLineSum = sumLineAmounts(storedDocument[linesField]);
  if (!wholeCents(sentAmount) || !wholeCents(storedAmount) || sentLineSum === null || storedLineSum === null) return null;
  const differenceCents = storedAmount - storedLineSum;
  if (differenceCents === 0) return null;
  return {
    sent: { amountCents: sentAmount, lineSumCents: sentLineSum },
    stored: { amountCents: storedAmount, lineSumCents: storedLineSum },
    differenceCents,
  };
}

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
