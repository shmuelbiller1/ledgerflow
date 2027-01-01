/**
 * TB-4: a credit note must say which line of the credited invoice it belongs to, or give its own lines, when that
 * invoice spreads over more than one account or set of labels. These helpers are shared by the command, the
 * document save path and the posting service so every door asks the same question.
 */
export interface CreditSourceLine {
  id?: string;
  accountId?: string;
  dimensions?: Record<string, string>;
  description?: string;
  amountCents?: number;
  quantity?: number;
}

export interface CreditSourceInvoice {
  items?: CreditSourceLine[];
}

export interface CreditLineSnapshot extends CreditSourceLine {
  /** The original position of the line in the credited invoice. */
  index: number;
}

export const CREDIT_LINE_LIMIT = 500;

/** The same line cap and shape as CreditNoteSchema, enforced on every save path including direct browser writes. */
export function creditLinesCountProblem(creditNote: Record<string, unknown>): string | null {
  const lines = creditNote.lines;
  if (lines === undefined || lines === null) return null;
  if (!Array.isArray(lines)) return 'Credit note lines must be a list.';
  if (lines.length > CREDIT_LINE_LIMIT) {
    return `A credit note can have at most ${CREDIT_LINE_LIMIT} lines.`;
  }
  const allowedKeys = new Set(['description', 'quantity', 'rateCents', 'amountCents', 'accountId', 'dimensions']);
  for (const [index, raw] of lines.entries()) {
    const where = `Credit note line ${index + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `${where} must be an object.`;
    const line = raw as Record<string, unknown>;
    const extra = Object.keys(line).find(key => !allowedKeys.has(key));
    if (extra) return `${where} has an unsupported field "${extra}".`;
    // The database trigger allows null for these optional fields, so older lines with null still save and void.
    if (line.description !== undefined && line.description !== null && typeof line.description !== 'string') return `${where} description must be text.`;
    if (line.accountId !== undefined && line.accountId !== null && typeof line.accountId !== 'string') return `${where} accountId must be text.`;
    if (line.quantity !== undefined && line.quantity !== null && (typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0)) {
      return `${where} quantity must be a positive number.`;
    }
    if (line.rateCents !== undefined && line.rateCents !== null && (typeof line.rateCents !== 'number' || !Number.isSafeInteger(line.rateCents) || line.rateCents < 0)) {
      return `${where} rateCents must be a non-negative whole number of cents.`;
    }
    if (typeof line.amountCents !== 'number' || !Number.isSafeInteger(line.amountCents) || line.amountCents < 0) {
      return `${where} amountCents must be a non-negative whole number of cents.`;
    }
    if (line.dimensions !== undefined && line.dimensions !== null) {
      if (!line.dimensions || typeof line.dimensions !== 'object' || Array.isArray(line.dimensions)) {
        return `${where} dimensions must be a label map.`;
      }
      if (Object.values(line.dimensions as Record<string, unknown>).some(value => typeof value !== 'string')) {
        return `${where} dimensions values must be text.`;
      }
    }
  }
  return null;
}

/** The immutable snapshot stored on a credit that names an invoice line which had no id. */
function creditLineSnapshot(creditNote: Record<string, unknown>): CreditLineSnapshot | undefined {
  const metadata = creditNote.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const raw = (metadata as Record<string, unknown>).invoiceLineSnapshot;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const snapshot = raw as Record<string, unknown>;
  if (typeof snapshot.index !== 'number' || !Number.isInteger(snapshot.index) || snapshot.index < 0) return undefined;
  return snapshot as unknown as CreditLineSnapshot;
}

/**
 * The value a picker sends for an invoice line. A line normally carries its own id; older lines without one get a
 * position choice, and the server stores an immutable snapshot of that line on the credit so a later reorder cannot
 * change which line the credit points at.
 */
export function creditInvoiceLineId(line: { id?: string }, index: number): string {
  return typeof line.id === 'string' && line.id ? line.id : `~line-${index}`;
}

/** The credit's chosen invoice line, from its immutable snapshot for a position choice, else from the invoice. */
export function chosenCreditSourceLine(invoice: CreditSourceInvoice | undefined, creditNote: Record<string, unknown>): CreditSourceLine | undefined {
  const chosenLineId = typeof creditNote.invoiceLineId === 'string' && creditNote.invoiceLineId ? creditNote.invoiceLineId : '';
  if (!chosenLineId) return undefined;
  if (chosenLineId.startsWith('~line-')) {
    const snapshot = creditLineSnapshot(creditNote);
    if (snapshot && `~line-${snapshot.index}` === chosenLineId) return snapshot;
  }
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  return items.find((line, index) => creditInvoiceLineId(line, index) === chosenLineId);
}

/** The metadata a credit needs to keep pointing at the same line after an id-less invoice is reordered. */
export function creditNoteMetadataWithSnapshot(
  creditNote: Record<string, unknown>,
  invoice: CreditSourceInvoice | undefined,
): Record<string, unknown> | null {
  const chosenLineId = typeof creditNote.invoiceLineId === 'string' && creditNote.invoiceLineId ? creditNote.invoiceLineId : '';
  if (!chosenLineId.startsWith('~line-') || !invoice) return null;
  const existing = creditLineSnapshot(creditNote);
  const metadata = creditNote.metadata && typeof creditNote.metadata === 'object' && !Array.isArray(creditNote.metadata)
    ? { ...(creditNote.metadata as Record<string, unknown>) } : {};
  if (existing && `~line-${existing.index}` === chosenLineId) return { ...metadata, invoiceLineSnapshot: existing };
  const match = /^~line-(\d+)$/.exec(chosenLineId);
  const index = match ? Number(match[1]) : -1;
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const line = index >= 0 ? items[index] : undefined;
  if (!line) return null;
  const snapshot: CreditLineSnapshot = {
    index,
    ...(typeof line.id === 'string' && line.id ? { id: line.id } : {}),
    ...(typeof line.accountId === 'string' && line.accountId ? { accountId: line.accountId } : {}),
    ...(line.dimensions && typeof line.dimensions === 'object' ? { dimensions: { ...line.dimensions } } : {}),
    ...(typeof line.description === 'string' ? { description: line.description } : {}),
    ...(typeof line.amountCents === 'number' && Number.isFinite(line.amountCents) ? { amountCents: line.amountCents } : {}),
    ...(typeof line.quantity === 'number' && Number.isFinite(line.quantity) ? { quantity: line.quantity } : {}),
  };
  return { ...metadata, invoiceLineSnapshot: snapshot };
}

/**
 * Why this credit cannot be allocated to the credited invoice without a source choice, or null when it can.
 * `configuredLabels`: the workspace defines label axes, so a credit with no lines may inherit the invoice's recorded
 * label split (branch, project or other label), as posting and the label reports already share it. Without configured
 * labels, lines whose labels differ are unconfigured targets and still need a source choice.
 */
export function creditNoteSourceProblem(
  invoice: CreditSourceInvoice | undefined,
  creditNote: Record<string, unknown>,
  options: { configuredLabels?: boolean } = {},
): string | null {
  const linesProblem = creditLinesCountProblem(creditNote);
  if (linesProblem) return linesProblem;
  const hasLines = Array.isArray(creditNote.lines) && creditNote.lines.length > 0;
  const chosenLineId = typeof creditNote.invoiceLineId === 'string' && creditNote.invoiceLineId ? creditNote.invoiceLineId : '';
  const hasGoods = Array.isArray(creditNote.returnedGoods) && creditNote.returnedGoods.length > 0;
  const invoiceId = typeof creditNote.invoiceId === 'string' ? creditNote.invoiceId : '';
  if (chosenLineId && !invoiceId) return 'An invoiceLineId needs the credited invoice (invoiceId).';
  if (!invoiceId || !invoice) return null;
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  if (chosenLineId && !chosenCreditSourceLine(invoice, creditNote)) {
    return 'The invoiceLineId is not a line of the credited invoice. Choose a line of that invoice, or give the credit its own lines.';
  }
  if (hasLines || chosenLineId || hasGoods) return null;
  // A configured label axis splits a credit over the invoice's recorded lines (as its tax and payments already do);
  // only unconfigured labels make the allocation a guess that needs the person's source choice.
  if (options.configuredLabels) return null;
  const targets = new Set(items.map(line => JSON.stringify(
    Object.entries(line.dimensions || {})
      .filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '')
      .map(([k, v]) => [k, v.trim()])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )));
  if (targets.size > 1) {
    return 'This credit has no lines and no chosen invoice line. Choose the invoice line it belongs to (invoiceLineId), or give the credit lines with an account and labels.';
  }
  return null;
}
