/**
 * EU-E4: one label filter for the reports that can honour it. An entry is kept with only its lines that carry the
 * label value (the P&L's AU-2 rule, `lineHasLabel`: the line's own label, else the entry's), so a report built from
 * the kept lines shows that value alone. Entries with no such line drop out.
 */
import { labelIn } from './canonicalLineDimensions';
import type { DimensionNode, Transaction } from '../types';
import { getLineDimension, lineHasLabel, stableLabelValue } from './dimensionUtils';
import { LabelExpressionError, resolveLabelExpression, scopeTransactionsToExpression, singleLabelExpression } from './labelExpression';
import { lineLabelShares } from './labelShares';
import { isTransactionInDateRange } from './txFilters';
import { calculateDocumentNet, calculateDocumentTax, includedTaxExact, normalizeTaxRate, type DocumentTaxInput } from './documentMath';
import { documentEntityLabels } from '../areas/tax/domain/tax/ilVatReturn';
import { chosenCreditSourceLine } from '../areas/accounting/domain/creditSource';

export interface ReportLabelFilterValue {
  dimensionId: string;
  value: string;
  /** the value with every value beneath it (#1319 LAB-6) */
  beneath?: true;
  /** more labels the same line must carry; only a report that reads the filter through labelExpression.ts offers it */
  and?: Array<{ dimensionId: string; value: string; beneath?: true }>;
}

/** More than one label, or the values beneath one: only the shared expression engine answers that. */
const isExpression = (filter: ReportLabelFilterValue) => Boolean(filter.beneath || filter.and?.length);
const labelsNamed = (filter: ReportLabelFilterValue) => [filter, ...(filter.and || [])].map(f => ({ id: f.dimensionId }));

export function scopeTransactionsToLabel<T extends Transaction>(transactions: readonly T[], filter: ReportLabelFilterValue | null, nodes: readonly DimensionNode[] = [], homeCurrency: string | undefined): T[] {
  if (!filter) return [...transactions];
  if (isExpression(filter)) {
    const orNone = <R,>(read: () => R[]): R[] => {
      try { return read(); } catch (error) { if (error instanceof LabelExpressionError) return []; throw error; } // sharedLabelRefusal says why
    };
    const [expr] = orNone(() => [resolveLabelExpression(singleLabelExpression(filter)!, { dimensions: labelsNamed(filter), nodes, ...(homeCurrency ? { homeCurrency } : {}) })]);
    // one entry at a time: a shared name on an entry of another year must not empty the period on screen
    return expr ? transactions.flatMap(t => orNone(() => scopeTransactionsToExpression([t], expr))) : [];
  }
  const scoped: T[] = [];
  const key = (v: string) => stableLabelValue(v, filter.dimensionId, nodes).normalize('NFC').toLowerCase();
  const wanted = key(filter.value);
  for (const t of transactions) {
    // ARCH-6: a line split across values keeps only its share for this value (lineLabelShares)
    const lines = (t.lines || []).flatMap(l => lineLabelShares(l, t, filter.dimensionId, homeCurrency).filter(share => key(share.value) === wanted).map(share => share.line));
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
/** @deprecated RCC-1: the Cash flow screen uses computeReports.ts `scopeCashFlowToLabels` (refuses unattributable cash). */
/**
 * RCC-1 (Codex P1 on #1349): the server's reason for refusing a one-label filter that a value two values share makes
 * unanswerable (LABEL_AMBIGUOUS), worked out on the entries here, or null. The P&L's figures from this browser, used
 * when the server is not reached, are refused for it too, never merged across both values. (A value with no record is
 * still matched as typed here, as this one-label rule always has; the server answers for it when reached.)
 */
export function sharedLabelRefusal(transactions: readonly Transaction[], filter: ReportLabelFilterValue | null, nodes: readonly DimensionNode[] = [],
  periods?: ReadonlyArray<{ start: string; end: string }>): string | null {
  const expr = singleLabelExpression(filter);
  if (!expr || !filter || (!nodes.length && !isExpression(filter))) return null;
  // given the periods a P&L shows, only their entries: one outside them cannot change it (Codex P2 on #1349)
  const read = periods ? transactions.filter(t => periods.some(p => isTransactionInDateRange(t, p.start, p.end))) : transactions;
  try {
    scopeTransactionsToExpression(read, resolveLabelExpression(expr, { dimensions: labelsNamed(filter), nodes }));
    return null;
  } catch (error) {
    if (error instanceof LabelExpressionError) return error.code === 'LABEL_AMBIGUOUS' || isExpression(filter) ? error.message : null;
    throw error;
  }
}

export function scopeEntriesContainingLabel<T extends Transaction>(transactions: readonly T[], filter: ReportLabelFilterValue | null, nodes: readonly DimensionNode[] = [], homeCurrency: string | undefined): T[] {
  if (!filter) return [...transactions];
  const scoped: T[] = [];
  for (const t of transactions) {
    // ARCH-6: a line split across values is first shared out (lineLabelShares); each share carries its value
    const lines = (t.lines || []).flatMap(l => lineLabelShares(l, t, filter.dimensionId, homeCurrency).map(share => share.line));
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
    const own = labelIn(doc.dimensions, normDim);
    if (own && key(own) === key(filter.value)) return true;
    return (doc.items || []).some(has) || (doc.splits || []).some(has);
  });
}

/** The part of a document's figures that belongs to one label, in whole minor units: its net and its tax. */
interface LabelShare { net: number; tax: number }
/**
 * How a split document divides between the label values on its lines: the weights of each value's net and tax,
 * and which values the filter covers. A credit of that document divides by the same weights.
 */
interface LabelSplit { netWeights: number[]; taxWeights: number[]; covered: boolean[] }

/** The covered parts of `total` split by `weights`, in whole minor units. */
const coveredPart = (total: number, weights: number[], covered: boolean[]) =>
  splitWhole(total, weights).reduce((sum, part, i) => sum + (covered[i] ? part : 0), 0);

type AllocatableLine = LabelledDocumentLine & { amountCents?: number; taxRate?: number };
type AllocatableDocument = LabelledDocument & DocumentTaxInput & {
  pricesIncludeTax?: boolean;
  selfAssessedTaxCents?: number;
  taxBreakdown?: Array<{ name: string; rate: number; taxCents: number }>;
  /** the seller's labels of the whole document, kept when its lines are pruned (src/areas/tax/domain/tax/ilVatReturn.ts) */
  sellerLabels?: Record<string, string>;
};

/**
 * Splits `total` (whole minor units) over `weights` so the parts add up to it exactly: each part is rounded
 * down and the units left over go to the largest fractions, the earlier part first on a tie.
 */
function splitWhole(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map(w => (sum !== 0 ? (total * w) / sum : total / weights.length));
  const parts = raw.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) { if (left <= 0) break; parts[i] += 1; left -= 1; }
  return parts;
}

/**
 * Codex on #1160: a document whose lines carry different labels is split between them, not counted in full
 * under each. Each line's own net and tax come first (its rate, else the document's; tax included in the
 * price when the document says so), then the document's net and tax are split in whole minor units over the
 * label values on its lines (an unlabelled line is a part of its own), so the parts always add back up to the
 * document; the filter takes the parts of the values it covers. Null: nothing of the label.
 */
function labelShare(doc: AllocatableDocument, filter: ReportLabelFilterValue, nodes: readonly DimensionNode[]): { split: LabelSplit | null; lines?: AllocatableLine[] } | null {
  const key = (v: string) => stableLabelValue(v, filter.dimensionId, nodes).normalize('NFC').toLowerCase();
  const normDim = filter.dimensionId.normalize('NFC').toLowerCase().trim();
  const own = labelIn(doc.dimensions, normDim);
  if (own && key(own) === key(filter.value)) return { split: null };
  const lines: AllocatableLine[] = [...(doc.items || []), ...(doc.splits || [])];
  const matches = (l: AllocatableLine) => lineHasLabel(l as Parameters<typeof lineHasLabel>[0], undefined, filter, nodes);
  const matched = lines.filter(matches);
  if (!matched.length) return null;
  if (matched.length === lines.length) return { split: null };
  // the explicit flag wins; the older one only when it is absent (the forms save taxInclusive either way) — Codex on #1160
  const inclusive = doc.pricesIncludeTax ?? Boolean(doc.taxInclusive);
  const parts = lines.map(l => {
    const amount = Number(l.amountCents) || 0;
    const rate = normalizeTaxRate(l.taxRate ?? doc.taxRate);
    // weights only, so unrounded: the tax inside a tax-inclusive price (documentMath's one rule), else on top
    const tax = inclusive ? includedTaxExact(amount, rate) : amount * rate;
    return { net: inclusive ? amount - tax : amount, tax };
  });
  // one part per label value on the lines (and one for the unlabelled ones), in a fixed order
  const valueOf = (l: AllocatableLine) => {
    const v = getLineDimension(l as Parameters<typeof getLineDimension>[0], undefined, filter.dimensionId)?.trim();
    return v && v !== 'Unassigned' ? key(v) : '';
  };
  const groups = [...new Set(lines.map(valueOf))].sort((a, b) => a.localeCompare(b));
  const sumFor = (field: 'net' | 'tax', g: string) => lines.reduce((total, l, i) => total + (valueOf(l) === g ? parts[i][field] : 0), 0);
  const covered = groups.map(g => lines.some(l => valueOf(l) === g && matches(l)));
  const netWeights = groups.map(g => sumFor('net', g));
  const taxed = groups.map(g => sumFor('tax', g));
  // no line is taxed (all at 0%): the tax follows the net
  return { split: { netWeights, taxWeights: taxed.some(w => w !== 0) ? taxed : netWeights, covered }, lines: matched };
}

/** The label's net and tax of a document (or of a credit of it) divided as `split` says. */
const shareOf = (doc: AllocatableDocument, split: LabelSplit): LabelShare => ({
  net: coveredPart(calculateDocumentNet(doc), split.netWeights, split.covered),
  tax: coveredPart(calculateDocumentTax(doc), split.taxWeights, split.covered),
});

/** The document with only the label's lines and its share of the net and the tax (as explicit amounts). */
function allocate<T extends AllocatableDocument>(doc: T, split: LabelSplit, lines?: AllocatableLine[]): T {
  const share = shareOf(doc, split);
  return {
    ...doc,
    ...(lines ? { sellerLabels: doc.sellerLabels ?? documentEntityLabels(doc) } : {}),
    ...(lines && doc.items ? { items: doc.items.filter(l => lines.includes(l)) } : {}),
    ...(lines && doc.splits ? { splits: doc.splits.filter(l => lines.includes(l)) } : {}),
    // the tax-code form's explicit amounts (documentMath taxVersion 2): the total owed and its tax
    taxVersion: 2,
    amountCents: share.net + share.tax,
    taxAmountCents: share.tax,
    discountCents: 0,
    ...(doc.selfAssessedTaxCents ? { selfAssessedTaxCents: coveredPart(doc.selfAssessedTaxCents, split.taxWeights, split.covered) } : {}),
    ...(doc.taxBreakdown ? { taxBreakdown: labelBreakdown(doc.taxBreakdown, calculateDocumentTax(doc), split) } : {}),
  };
}

/**
 * The parts of a two-part code ("GST 5%", "PST 7%") for one label, so that both the labels and the parts reconcile
 * (Codex on #1160): the document's tax is laid out as a grid of whole minor units — one row per label value, one
 * column per part — whose rows add up to each value's tax and whose columns add up to each part's tax as the
 * whole document shows it (taxByRate's own split). The label's parts are the sum of the rows it covers.
 */
function labelBreakdown(parts: Array<{ name: string; rate: number; taxCents: number }>, docTax: number, split: LabelSplit) {
  const rows = splitWhole(docTax, split.taxWeights);
  const columns = splitWhole(docTax, parts.map(p => Math.abs(p.taxCents || 0)));
  const room = [...rows];
  const grid = rows.map(() => parts.map(() => 0));
  columns.forEach((column, j) => {
    // the last part takes what each row still has room for, so every row adds up exactly
    if (j === columns.length - 1) { room.forEach((left, i) => { grid[i][j] = left; }); return; }
    const ideal = rows.map(row => (docTax !== 0 ? (row * column) / docTax : 0));
    const cells = ideal.map((x, i) => Math.min(Math.floor(x), room[i]));
    let left = column - cells.reduce((a, b) => a + b, 0);
    const order = ideal.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
    while (left > 0) {
      let placed = false;
      for (const { i } of order) {
        if (left <= 0) break;
        if (cells[i] < room[i]) { cells[i] += 1; left -= 1; placed = true; }
      }
      if (!placed) break;
    }
    cells.forEach((cell, i) => { grid[i][j] = cell; room[i] -= cell; });
  });
  return parts.map((part, j) => ({ ...part, taxCents: grid.reduce((sum, row, i) => sum + (split.covered[i] ? row[j] : 0), 0) }));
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
  C extends AllocatableDocument & { id: string; invoiceId?: string; invoiceLineId?: string; lines?: Array<LabelledDocumentLine & { amountCents?: number }> },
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
    // null: the whole document is the label's (its own label, or every line carries it)
    const splits = new Map<string, LabelSplit | null>();
    const kept: D[] = [];
    for (const doc of documents) {
      const found = labelShare(doc, filter, nodes);
      if (!found) continue;
      splits.set(doc.id, found.split);
      kept.push(found.split ? allocate(doc, found.split, found.lines) : doc);
    }
    return { kept, splits };
  };
  const invoices = scope(all.invoices);
  const bills = scope(all.bills);
  const invoicesById = new Map(all.invoices.map(invoice => [invoice.id, invoice]));
  const creditOwnSplit = (credit: C, parentDoc: AllocatableDocument | undefined): LabelSplit | null | false | undefined => {
    const rawLines = Array.isArray(credit.lines) ? credit.lines.filter(line => Number(line.amountCents) > 0) : [];
    if (rawLines.length) {
      const weights = rawLines.map(line => Number(line.amountCents) || 0);
      const covered = rawLines.map(line => lineHasLabel(line as Parameters<typeof lineHasLabel>[0], undefined, filter, nodes));
      if (covered.every(Boolean)) return null;
      if (!covered.some(Boolean)) return false;
      return { netWeights: weights, taxWeights: weights, covered };
    }
    if (credit.invoiceLineId) {
      const chosen = chosenCreditSourceLine(parentDoc as { items?: Array<{ id?: string; accountId?: string; dimensions?: Record<string, string> }> } | undefined, credit as unknown as Record<string, unknown>);
      const parentLines = parentDoc?.items || parentDoc?.splits || [];
      const line = chosen ?? (parentLines as Array<LabelledDocumentLine & { id?: string }>).find(item => item.id === credit.invoiceLineId);
      if (line) return lineHasLabel(line as Parameters<typeof lineHasLabel>[0], undefined, filter, nodes) ? null : false;
    }
    return undefined;
  };
  const creditNotes = all.creditNotes.flatMap(credit => {
    const id = credit.invoiceId || '';
    const own = creditOwnSplit(credit, invoicesById.get(id));
    if (own === false) return [];
    if (own === null) return [credit];
    if (own) return [allocate(credit, own)];
    // A credit with no lines of its own inherits its parent invoice's split and needs that parent in the report.
    if (!invoices.splits.has(id)) return [];
    const split = invoices.splits.get(id);
    return [split ? allocate(credit, split) : credit];
  });
  const vendorCredits = all.vendorCredits.flatMap(credit => {
    const id = credit.billId || '';
    if (!bills.splits.has(id)) return [];
    const split = bills.splits.get(id);
    return [split ? allocate(credit, split) : credit];
  });
  return {
    invoices: invoices.kept,
    bills: bills.kept,
    creditNotes,
    vendorCredits,
  };
}
