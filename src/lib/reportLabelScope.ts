/**
 * EU-E4: one label filter for the reports that can honour it. An entry is kept with only its lines that carry the
 * label value (the P&L's AU-2 rule, `lineHasLabel`: the line's own label, else the entry's), so a report built from
 * the kept lines shows that value alone. Entries with no such line drop out.
 */
import type { DimensionNode, Transaction } from '../types';
import { getLineDimension, lineHasLabel, stableLabelValue } from './dimensionUtils';
import { calculateDocumentNet, calculateDocumentTax, normalizeTaxRate, type DocumentTaxInput } from './documentMath';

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

/** The part of a document's figures that belongs to one label: of its net amount, and of its tax. */
interface LabelShare { net: number; tax: number }
const WHOLE: LabelShare = { net: 1, tax: 1 };

type AllocatableLine = LabelledDocumentLine & { amountCents?: number; taxRate?: number };
type AllocatableDocument = LabelledDocument & DocumentTaxInput & {
  selfAssessedTaxCents?: number;
  taxBreakdown?: Array<{ name: string; rate: number; taxCents: number }>;
};

/**
 * Codex P2 on #1160: a document whose lines carry different labels is split between them, not counted in full
 * under each. Its net goes by the lines' amounts; its tax by each line's amount at its own rate (the document's
 * rate when the line has none), or by the amounts when no line is taxed. Null: the document has nothing of the label.
 */
function labelShare(doc: AllocatableDocument, filter: ReportLabelFilterValue, nodes: readonly DimensionNode[]): { share: LabelShare; lines?: AllocatableLine[] } | null {
  const key = (v: string) => stableLabelValue(v, filter.dimensionId, nodes).normalize('NFC').toLowerCase();
  const normDim = filter.dimensionId.normalize('NFC').toLowerCase().trim();
  const own = doc.dimensions?.[normDim] ?? doc.dimensions?.[filter.dimensionId];
  if (own && key(own) === key(filter.value)) return { share: WHOLE };
  const lines: AllocatableLine[] = [...(doc.items || []), ...(doc.splits || [])];
  const matched = lines.filter(l => lineHasLabel(l as Parameters<typeof lineHasLabel>[0], undefined, filter, nodes));
  if (!matched.length) return null;
  if (matched.length === lines.length) return { share: WHOLE };
  const sum = (ls: AllocatableLine[], weight: (l: AllocatableLine) => number) => ls.reduce((total, l) => total + weight(l), 0);
  const amount = (l: AllocatableLine) => Number(l.amountCents) || 0;
  const taxed = (l: AllocatableLine) => amount(l) * normalizeTaxRate(l.taxRate ?? doc.taxRate);
  const allAmounts = sum(lines, amount);
  const net = allAmounts !== 0 ? sum(matched, amount) / allAmounts : matched.length / lines.length;
  const allTax = sum(lines, taxed);
  const tax = allTax !== 0 ? sum(matched, taxed) / allTax : net;
  return { share: { net, tax }, lines: matched };
}

/** The document with only the label's lines and its share of the net and the tax (as explicit amounts). */
function allocate<T extends AllocatableDocument>(doc: T, share: LabelShare, lines?: AllocatableLine[]): T {
  if (share.net === 1 && share.tax === 1) return doc;
  const tax = Math.round(calculateDocumentTax(doc) * share.tax);
  const net = Math.round(calculateDocumentNet(doc) * share.net);
  return {
    ...doc,
    ...(lines && doc.items ? { items: doc.items.filter(l => lines.includes(l)) } : {}),
    ...(lines && doc.splits ? { splits: doc.splits.filter(l => lines.includes(l)) } : {}),
    // the tax-code form's explicit amounts (documentMath taxVersion 2): the total owed and its tax
    taxVersion: 2,
    amountCents: net + tax,
    taxAmountCents: tax,
    discountCents: 0,
    ...(doc.selfAssessedTaxCents ? { selfAssessedTaxCents: Math.round(doc.selfAssessedTaxCents * share.tax) } : {}),
    ...(doc.taxBreakdown ? { taxBreakdown: doc.taxBreakdown.map(part => ({ ...part, taxCents: Math.round(part.taxCents * share.tax) })) } : {}),
  };
}

/**
 * EU-E4: the tax families' four lists at once — invoices and bills by their own lines, and a credit note
 * or vendor credit only with the invoice/bill it credits (they carry no lines of their own), at that
 * document's share. A document split between labels counts only its part for the label. One helper
 * so the tax return and the VAT return cannot drift apart.
 */
export function scopeTaxReturnDocuments<
  I extends AllocatableDocument & { id: string },
  B extends AllocatableDocument & { id: string },
  C extends AllocatableDocument & { id: string; invoiceId?: string },
  V extends AllocatableDocument & { id: string; billId?: string },
>(
  all: { invoices: readonly I[]; bills: readonly B[]; creditNotes: readonly C[]; vendorCredits: readonly V[] },
  filter: ReportLabelFilterValue | null,
  nodes: readonly DimensionNode[] = [],
): { invoices: I[]; bills: B[]; creditNotes: C[]; vendorCredits: V[] } {
  if (!filter) {
    return { invoices: [...all.invoices], bills: [...all.bills], creditNotes: [...all.creditNotes], vendorCredits: [...all.vendorCredits] };
  }
  const scope = <D extends AllocatableDocument & { id: string }>(documents: readonly D[]) => {
    const shares = new Map<string, LabelShare>();
    const kept: D[] = [];
    for (const doc of documents) {
      const found = labelShare(doc, filter, nodes);
      if (!found) continue;
      shares.set(doc.id, found.share);
      kept.push(allocate(doc, found.share, found.lines));
    }
    return { kept, shares };
  };
  const invoices = scope(all.invoices);
  const bills = scope(all.bills);
  const credits = <D extends AllocatableDocument>(documents: readonly D[], parent: (d: D) => string | undefined, shares: Map<string, LabelShare>) =>
    documents.flatMap(d => {
      const share = shares.get(parent(d) || '');
      return share ? [allocate(d, share)] : [];
    });
  return {
    invoices: invoices.kept,
    bills: bills.kept,
    creditNotes: credits(all.creditNotes, c => c.invoiceId, invoices.shares),
    vendorCredits: credits(all.vendorCredits, v => v.billId, bills.shares),
  };
}
