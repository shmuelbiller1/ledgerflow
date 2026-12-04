/**
 * EU-E4: one label filter for the reports that can honour it. An entry is kept with only its lines that carry the
 * label value (the P&L's AU-2 rule, `lineHasLabel`: the line's own label, else the entry's), so a report built from
 * the kept lines shows that value alone. Entries with no such line drop out.
 */
import type { DimensionNode, Transaction } from '../types';
import { getLineDimension, lineHasLabel, stableLabelValue } from './dimensionUtils';

export interface ReportLabelFilterValue { dimensionId: string; value: string }

export function scopeTransactionsToLabel<T extends Transaction>(transactions: readonly T[], filter: ReportLabelFilterValue | null, nodes: readonly DimensionNode[] = []): T[] {
  if (!filter) return [...transactions];
  const scoped: T[] = [];
  for (const t of transactions) {
    const lines = (t.lines || []).filter(l => lineHasLabel(l, t, filter, nodes));
    if (lines.length) scoped.push({ ...t, lines });
  }
  return scoped;
}

/**
 * EU-E4: the cash-flow variant. A line is kept when it carries the label — plus unlabelled lines of the
 * same entry while every labelled line there matches, so the bank/cash counterpart of a label that sits
 * only on the category line survives (`computeCashFlow` skips entries without a cash line) without ever
 * dragging in another label's cash: an entry that mixes labels keeps only its matching lines, and its
 * unlabelled lines (a shared cash line above all) drop out rather than overstate the filtered figure.
 */
export function scopeEntriesContainingLabel<T extends Transaction>(transactions: readonly T[], filter: ReportLabelFilterValue | null, nodes: readonly DimensionNode[] = []): T[] {
  if (!filter) return [...transactions];
  const scoped: T[] = [];
  for (const t of transactions) {
    const lines = t.lines || [];
    const matches = (l: typeof lines[number]) => lineHasLabel(l, t, filter, nodes);
    // a value on this axis from the line itself, else the entry's own (getLineDimension's AU-2 rule);
    // that helper answers 'Unassigned' when there is none — which carries nothing
    const carriesAxis = (l: typeof lines[number]) => {
      const own = getLineDimension(l, t, filter.dimensionId)?.trim();
      return Boolean(own) && own !== 'Unassigned';
    };
    const hasOtherLabel = lines.some(l => carriesAxis(l) && !matches(l));
    // Codex P2 on #1160: an entry with no matching line keeps nothing — otherwise a fully unlabelled
    // movement would survive every label filter (its lines all fail `carriesAxis`) and contaminate
    // each labelled statement. Unlabelled counterparts are retained only inside an entry that matched.
    if (!lines.some(matches)) continue;
    const kept = lines.filter(l => matches(l) || (!hasOtherLabel && !carriesAxis(l)));
    if (kept.length) scoped.push({ ...t, lines: kept });
  }
  return scoped;
}

/** A line-shaped label carrier on a document (an invoice's `items`, a bill's `lines`). */
export interface LabelledDocumentLine {
  dimensions?: Record<string, string>;
  class?: string;
  location?: string;
  project?: string;
  department?: string;
  tags?: string[];
}

/**
 * A document that can carry the filter: line labels (BF-09 — invoices keep them on `items`, bills on `splits`) and,
 * on older records, labels on the document itself.
 */
export interface LabelledDocument {
  dimensions?: Record<string, string>;
  /** an invoice's lines */
  items?: LabelledDocumentLine[];
  /** a bill's lines */
  splits?: LabelledDocumentLine[];
}

/**
 * EU-E4: the same filter for reports built from documents (ageing, the tax returns). A document is kept when one of
 * its lines carries the label value, or — for records whose labels sit on the document — when the document itself does.
 */
export function scopeDocumentsToLabel<T extends LabelledDocument>(documents: readonly T[], filter: ReportLabelFilterValue | null, nodes: readonly DimensionNode[] = []): T[] {
  if (!filter) return [...documents];
  const key = (v: string) => stableLabelValue(v, filter.dimensionId, nodes).normalize('NFC').toLowerCase();
  const normDim = filter.dimensionId.normalize('NFC').toLowerCase().trim();
  const has = (line: LabelledDocumentLine) =>
    lineHasLabel(line as Parameters<typeof lineHasLabel>[0], undefined, filter, nodes);
  return documents.filter(doc => {
    const own = doc.dimensions?.[normDim] ?? doc.dimensions?.[filter.dimensionId];
    if (own && key(own) === key(filter.value)) return true;
    return (doc.items || []).some(has) || (doc.splits || []).some(has);
  });
}

/**
 * EU-E4: the tax families' four lists at once — invoices and bills by their own lines, and a credit note
 * or vendor credit only with the invoice/bill it credits (they carry no lines of their own). One helper
 * so the tax return and the VAT return cannot drift apart.
 */
export function scopeTaxReturnDocuments<
  I extends LabelledDocument & { id: string },
  B extends LabelledDocument & { id: string },
  C extends { id: string; invoiceId?: string },
  V extends { id: string; billId?: string },
>(
  all: { invoices: readonly I[]; bills: readonly B[]; creditNotes: readonly C[]; vendorCredits: readonly V[] },
  filter: ReportLabelFilterValue | null,
  nodes: readonly DimensionNode[] = [],
): { invoices: I[]; bills: B[]; creditNotes: C[]; vendorCredits: V[] } {
  if (!filter) {
    return { invoices: [...all.invoices], bills: [...all.bills], creditNotes: [...all.creditNotes], vendorCredits: [...all.vendorCredits] };
  }
  const invoices = scopeDocumentsToLabel(all.invoices, filter, nodes);
  const bills = scopeDocumentsToLabel(all.bills, filter, nodes);
  const invoiceIds = new Set(invoices.map(d => d.id));
  const billIds = new Set(bills.map(d => d.id));
  return {
    invoices,
    bills,
    creditNotes: all.creditNotes.filter(c => Boolean(c.invoiceId) && invoiceIds.has(c.invoiceId!)),
    vendorCredits: all.vendorCredits.filter(v => Boolean(v.billId) && billIds.has(v.billId!)),
  };
}
