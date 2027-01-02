/**
 * APW-14: the one rule for an ordinary invoice line, shared by the invoice screen, the server commands that save and
 * post invoices, the Flo/assistant record checks and every other door that writes invoice lines.
 *
 * - A quantity of 0 is refused, because the line would add 0.00 to the invoice. A draft with no lines is still allowed.
 * - A negative quantity is refused too: it belongs on a credit note, not an ordinary invoice line.
 * - Quantity 1 at price 0 and quantity 0.5 are allowed.
 * - Posting refuses a document with no meaningful line (a description, item or amount) and no non-zero header amount.
 *   A real line with quantity 1 at price 0, or a rounded zero amount, can post: a correction may bring a document
 *   down to zero.
 */
export const INVOICE_LINE_ZERO_MESSAGE = 'Each invoice line needs a quantity greater than zero, because a line with quantity 0 adds 0.00 to the invoice';
export const INVOICE_LINE_NEGATIVE_MESSAGE = 'An invoice line cannot have a negative quantity. A negative quantity goes to a credit note; enter a quantity greater than zero on this invoice.';
export const INVOICE_POSTING_NO_LINE_MESSAGE = 'Add at least one line with a description or an amount before posting this invoice, or save it as a draft.';

export type InvoiceLineProblem =
  | { code: 'zero-quantity'; lineIndex: number }
  | { code: 'negative-quantity'; lineIndex: number }
  | { code: 'no-lines' };

export interface InvoiceLineRuleOptions {
  /** True when the invoice is not a draft, rejected, void or cancelled invoice: it posts to the ledger. */
  posting?: boolean;
  /** Document header amounts (`amountCents`, `lineSumCents`) that let an imported/legacy invoice post without usable lines. */
  headerAmounts?: ReadonlyArray<unknown>;
}

const numberOrNull = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const rowOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** A non-zero header amount is enough for an imported/legacy invoice with no usable lines to post. */
const nonZeroAmount = (value: unknown): boolean => {
  const amount = numberOrNull(value);
  return amount !== null && amount !== 0;
};

/** A line someone would notice on the invoice: it names something, carries an amount or price, or links a stock item. */
const meaningfulLines = (rows: ReadonlyArray<unknown>): boolean => rows.some(value => {
  const row = rowOf(value);
  if (!row) return false;
  const description = typeof row.description === 'string' ? row.description.trim() : '';
  const itemId = typeof row.itemId === 'string' ? row.itemId.trim() : '';
  const money = (key: string) => Number.isFinite(Number(row[key])) && Number(row[key]) !== 0;
  return description !== '' || itemId !== '' || money('amountCents') || money('rateCents') || money('unitPriceCents');
});

/** The plain sentence for a problem with an invoice's lines, shared by every door that refuses it. */
export function invoiceLineProblemMessage(problem: InvoiceLineProblem): string {
  if (problem.code === 'zero-quantity') return INVOICE_LINE_ZERO_MESSAGE;
  if (problem.code === 'negative-quantity') return INVOICE_LINE_NEGATIVE_MESSAGE;
  return INVOICE_POSTING_NO_LINE_MESSAGE;
}

/** The first problem with an invoice's lines, or null when the lines pass the shared rule. */
export function invoiceLineProblem(
  rows: ReadonlyArray<unknown>,
  options: InvoiceLineRuleOptions = {},
): InvoiceLineProblem | null {
  for (let lineIndex = 0; lineIndex < rows.length; lineIndex += 1) {
    const line = rowOf(rows[lineIndex]);
    const quantity = line ? numberOrNull(line.quantity) : null;
    if (quantity === 0) return { code: 'zero-quantity', lineIndex };
    if (quantity !== null && quantity < 0) return { code: 'negative-quantity', lineIndex };
  }
  if (options.posting && !(options.headerAmounts ?? []).some(nonZeroAmount) && !meaningfulLines(rows)) {
    return { code: 'no-lines' };
  }
  return null;
}
