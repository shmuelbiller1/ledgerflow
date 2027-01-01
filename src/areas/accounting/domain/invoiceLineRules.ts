/**
 * APW-14: the one rule for an ordinary invoice line, shared by the invoice screen, the server commands that save and
 * post invoices, the Flo/assistant record checks and every other door that writes invoice lines.
 *
 * - A quantity of 0 is refused, because the line would add 0.00 to the invoice. A draft with no lines is still allowed.
 * - Quantity 1 at price 0, quantity 0.5 and a negative quantity (a return or credit) are allowed.
 * - Posting needs at least one line whose quantity and price produce a real, rounded amount.
 */
export const INVOICE_LINE_ZERO_MESSAGE = 'Each invoice line needs a quantity other than 0, because a line with quantity 0 adds 0.00 to the invoice';
export const INVOICE_POSTING_NO_LINE_MESSAGE = 'Add at least one line with a quantity and a price that produce an amount before posting this invoice, or save it as a draft';

export type InvoiceLineProblem =
  | { code: 'zero-quantity'; lineIndex: number }
  | { code: 'no-meaningful-line' };

export interface InvoiceLineRuleOptions {
  /** True when the invoice is not a draft, rejected, void or cancelled invoice: it posts to the ledger. */
  posting?: boolean;
}

const numberOrNull = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const rowOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** A meaningful line has both a quantity and a price, and quantity × price rounded to cents is not zero. */
function meaningfulLine(row: unknown): boolean {
  const line = rowOf(row);
  if (!line) return false;
  const quantity = numberOrNull(line.quantity);
  const price = numberOrNull(line.rateCents ?? line.unitPriceCents);
  return quantity !== null && price !== null && Math.round(quantity * price) !== 0;
}

/** The first problem with an invoice's lines, or null when the lines pass the shared rule. */
export function invoiceLineProblem(
  rows: ReadonlyArray<unknown>,
  options: InvoiceLineRuleOptions = {},
): InvoiceLineProblem | null {
  for (let lineIndex = 0; lineIndex < rows.length; lineIndex += 1) {
    const line = rowOf(rows[lineIndex]);
    if (line && numberOrNull(line.quantity) === 0) return { code: 'zero-quantity', lineIndex };
  }
  if (options.posting && !rows.some(meaningfulLine)) return { code: 'no-meaningful-line' };
  return null;
}
