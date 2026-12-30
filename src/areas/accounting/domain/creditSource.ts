/**
 * TB-4: a credit note must say which line of the credited invoice it belongs to, or give its own lines, when that
 * invoice spreads over more than one account or set of labels. These helpers are shared by the command, the
 * document save path and the posting service so every door asks the same question.
 */
export interface CreditSourceInvoice {
  items?: Array<{ id?: string; accountId?: string; dimensions?: Record<string, string> }>;
}

/**
 * The value a picker sends for an invoice line. A line normally carries its own id; older lines without one get a
 * stable choice by position so a credit can still name them.
 */
export function creditInvoiceLineId(line: { id?: string }, index: number): string {
  return typeof line.id === 'string' && line.id ? line.id : `~line-${index}`;
}

/** Why this credit cannot be allocated to the credited invoice without a source choice, or null when it can. */
export function creditNoteSourceProblem(invoice: CreditSourceInvoice | undefined, creditNote: Record<string, unknown>): string | null {
  const hasLines = Array.isArray(creditNote.lines) && creditNote.lines.length > 0;
  const chosenLineId = typeof creditNote.invoiceLineId === 'string' && creditNote.invoiceLineId ? creditNote.invoiceLineId : '';
  const hasGoods = Array.isArray(creditNote.returnedGoods) && creditNote.returnedGoods.length > 0;
  const invoiceId = typeof creditNote.invoiceId === 'string' ? creditNote.invoiceId : '';
  if (chosenLineId && !invoiceId) return 'An invoiceLineId needs the credited invoice (invoiceId).';
  if (!invoiceId || !invoice) return null;
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  if (chosenLineId && !items.some((line, index) => creditInvoiceLineId(line, index) === chosenLineId)) {
    return 'The invoiceLineId is not a line of the credited invoice. Choose a line of that invoice, or give the credit its own lines.';
  }
  if (hasLines || chosenLineId || hasGoods) return null;
  const targets = new Set(items.map(line => JSON.stringify([
    String(line.accountId || ''),
    Object.entries(line.dimensions || {}).filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, v.trim()]).sort(),
  ])));
  if (targets.size > 1) {
    return 'This credit has no lines and no chosen invoice line. Choose the invoice line it belongs to (invoiceLineId), or give the credit lines with an account and labels.';
  }
  return null;
}
