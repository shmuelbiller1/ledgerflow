/**
 * HARD-10: what an invoice, a bill or a credit still has open, part by part (src/lib/openParts.ts), read from its own
 * entry in the books and from the settlements since. Everything that settles one (payments, advances, credits, refunds,
 * write-offs) starts here:
 *
 *   const open = await documentOpen(…);        // read before any write
 *   const taken = takeFrom(open, cents);       // what this settlement clears: labels, accounts, exact books' amounts
 *   … post `taken`, and keep `partsToKeep(taken)` on the settlement's row
 *
 * `takeFrom` also takes it off `open`, so several settlements of one request share one `open`.
 */
import type { ChartAccount, Transaction as LedgerEntry } from '../../types';
import type { DocumentData, Firestore } from '../db/firestore';
import { labelKey, shareOverLines } from '../../kernel/templates/TransactionTemplates';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { liveDocumentPostings } from '../../services/ledgerPost/postingCore';
import { openAmountCents, depositAppliedCents } from '../../lib/documentMath';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { findRetainageReceivable } from '../../lib/retainageAccount';
import { isManualJournal } from '../../lib/manualJournalMarker';
import { postedControl } from '../../lib/postedControl';
import { baseOf, centsOf, mergedParts, takeParts, takeRecorded, withBase, type LabelShare, type OpenPart } from '../../lib/openParts';
import { liveStoredRowsOf, liveStoredRowsOfSource, type StoredAllocation } from './allocationLedger';
import { effectiveDocument, postedWhere } from '../../areas/accounting/server/postedState';

export type CreditKind = 'customer' | 'vendor';
/** A transaction (or anything that reads like one). */
type Reads = { get: (q: never) => Promise<{ docs: Array<{ id: string; data: () => DocumentData | undefined }> }> };

/** Live or draft entries matching one metadata link (or the posted rows in a sandbox, per the waiting-draft rule). */
async function relatedTransactions(db: Firestore, t: unknown, workspaceId: string, field: string, value: string, posted: boolean): Promise<LedgerEntry[]> {
  if (posted && db.sandboxId) {
    return (await postedWhere(db, t, 'transactions', workspaceId, field, value)).map(({ id, data }) => ({ ...data, id }) as LedgerEntry);
  }
  const snap = await (t as Reads).get(db.collection('transactions').where('workspaceId', '==', workspaceId).where(field, '==', value) as never);
  return snap.docs.map(e => ({ ...(e.data() || {}), id: e.id }) as LedgerEntry);
}

export interface OpenAmounts {
  parts: OpenPart[];
  /** the receivable (payable) its own entry stands on; none when no entry says */
  accountId?: string;
  /** an amount of it in the books' currency, at its own rate */
  inBooks: (cents: number) => number;
}

/** Takes `cents` off what is open, and says what that was (`takeParts`). */
export function takeFrom(open: OpenAmounts, cents: number, prefer?: readonly LabelShare[]): OpenPart[] {
  const { taken, left } = takeParts(open.parts, cents, open.inBooks(cents), prefer);
  open.parts = left;
  return taken;
}

/**
 * The rate a document is settled at: 1 when it names the books' own currency, whatever an old version saved on it (Data
 * Health points at those). One that names no currency keeps its own rate: nothing says what that rate stood for.
 */
export const settlingRate = (doc: DocumentData, books: string): number =>
  (doc.currency !== books && typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1);

/** As the posting converts it (`documentMinorRate`): by the document's own rate, also where it names no currency. */
function converter(doc: DocumentData, books: string): { inBooks: (cents: number) => number; same: boolean } {
  const currency = String(doc.currency || books), rate = settlingRate(doc, books);
  const same = currency === books && rate === 1;
  return { same, inBooks: cents => (same ? cents : convertMinorUnits(cents, rate, currency, books)) };
}

/** The labels of an invoice's items (a bill's splits), as weights that add up to `cents`; unlabelled lines keep an unlabelled share. */
export function documentLabelWeights(doc: Record<string, unknown>, type: string, cents: number): LabelShare[] {
  const lines = (type === 'invoice' ? doc.items : doc.splits) as Array<{ amountCents?: number; dimensions?: Record<string, string> }> | undefined;
  if (!Array.isArray(lines) || lines.length === 0) return [{ cents: cents }];
  const amounts = lines.map(l => Number(l.amountCents) || 0);
  const labelsOf = (l: { dimensions?: Record<string, string> }) => Object.fromEntries(Object.entries(l.dimensions || {}).filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, String(v).trim()]));
  if (amounts.some(a => a < 0)) {
    // a line below zero lowers what its own labels owe, so what is owed is added up for each set of labels first
    const owed = new Map<string, LabelShare>();
    lines.forEach((l, i) => {
      const dimensions = labelsOf(l);
      const key = labelKey(dimensions);
      owed.set(key, { cents: (owed.get(key)?.cents || 0) + amounts[i], ...(key ? { dimensions } : {}) });
    });
    const shares = [...owed.values()];
    return shareOverLines(cents, shares.map(s => s.cents)).map((cents, i) => ({ ...shares[i], cents })).filter(w => w.cents !== 0);
  }
  const parts = shareOverLines(cents, amounts);
  return lines.map((l, i) => {
    const labels = labelsOf(l);
    return { cents: parts[i], ...(Object.keys(labels).length ? { dimensions: labels } : {}) };
  }).filter(w => w.cents > 0);
}

/** `cents` shared over the parts by what the books hold for them. A part too small to get a cent joins the largest one. */
function inDocumentCents(parts: OpenPart[], cents: number): OpenPart[] {
  const shared = shareOverLines(cents, parts.map(p => p.base)).map((share, i) => ({ ...parts[i], cents: share }));
  const usable = shared.filter(p => p.cents !== 0);
  if (!usable.length) return [];
  const largest = usable.reduce((a, b) => (b.cents > a.cents ? b : a), usable[0]);
  for (const part of shared) if (part.cents === 0) largest.base += part.base;
  return usable;
}

/** What the lines on one account hold under each label; `sign` 1 when a debit opens it. */
function heldByLabel(entries: LedgerEntry[], accountId: string | undefined, sign: 1 | -1, books: string, kept?: true): OpenPart[] {
  if (!accountId) return [];
  return mergedParts(entries.flatMap(e => (e.lines || []).filter(l => l.accountId === accountId).map((l): OpenPart => ({
    cents: 0, base: sign * lineAmount(l, e, books), accountId, ...(labelKey(l.dimensions) ? { dimensions: { ...l.dimensions } as Record<string, string> } : {}), ...(kept ? { kept } : {}),
  }))));
}

/** Whether two lists hold the same under each label, in the books' currency. */
function sameByLabel(a: OpenPart[], b: OpenPart[]): boolean {
  const left = new Map<string, number>();
  for (const [parts, sign] of [[a, 1], [b, -1]] as const) for (const p of parts) left.set(labelKey(p.dimensions), (left.get(labelKey(p.dimensions)) || 0) + sign * p.base);
  return [...left.values()].every(cents => cents === 0);
}
/** What a settlement's row says it took: from before rows kept it part by part, worked out from its totals. */
const recordedParts = (value: unknown): OpenPart[] | undefined =>
  Array.isArray(value) && value.every((p: Partial<OpenPart> | null) => Number.isSafeInteger(p?.base) && Number.isSafeInteger(p?.cents) && p!.base! * p!.cents! >= 0 && Object.values(p?.dimensions ?? {}).every(label => typeof label === 'string')) ? value as OpenPart[] : undefined;

/**
 * The parts are used as they are when they explain what is due: the document's cents exactly, the books' amount to the
 * cents that converting in parts can leave. Otherwise something is not on record (settled before there were rows, an
 * imported balance): what is due is then shared by the same labels at the document's own rate.
 */
function provenOr(parts: OpenPart[], due: number, inBooks: (cents: number) => number, inBooksCurrency: boolean, steps: number, estimate: () => LabelShare[]): OpenPart[] {
  const expected = inBooks(due);
  const slack = inBooksCurrency ? 0 : steps + parts.length + 2;
  if (centsOf(parts) === due && Math.abs(baseOf(parts) - expected) <= slack && parts.every(p => p.base * p.cents >= 0 && (!inBooksCurrency || p.base === p.cents))) return parts;
  const like: LabelShare[] = parts.some(p => p.cents > 0) ? parts : estimate();
  return withBase(shareOverLines(due, like.map(p => p.cents)).map((cents, i) => ({ ...like[i], cents, base: 0 })).filter(p => p.cents !== 0), expected);
}

export interface DocumentToSettle {
  workspaceId: string;
  type: 'invoice' | 'bill';
  id: string;
  document: DocumentData;
  /** the books' currency */
  books: string;
  chart: ChartAccount[];
  /** the workspace's default accounts */
  mappings?: Record<string, string>;
  /** whether settlements keep rows (`allocationLedgerReady`) */
  ledgerReady: boolean;
}

/** The entries an invoice (bill) posts for itself: what it charges, and the deposit or payment typed on the document. */
const OWN_ENTRIES = { invoice: ['invoice-accrual', 'invoice-deposit', 'invoice-payment'], bill: ['bill-accrual', 'bill-payment'] };

/** What an invoice (bill) still has open. Read inside the caller's transaction, before any write. */
export async function documentOpen(db: Firestore, t: unknown, d: DocumentToSettle): Promise<OpenAmounts> {
  const settled = await effectiveDocument(db, t, d.workspaceId, d.type === 'invoice' ? 'invoices' : 'bills', d.id, d.document);
  const doc = settled.doc;
  const { inBooks, same } = converter(doc, d.books);
  const live = liveDocumentPostings(await relatedTransactions(db, t, d.workspaceId, `metadata.${d.type}Id`, d.id, settled.posted), e => !isManualJournal(e));
  const own = live.filter(e => OWN_ENTRIES[d.type].includes(String(e.metadata?.type)));
  const control = postedControl(live, d.chart, doc);

  const amount = Math.max(0, Number(doc.amountCents) || 0), paid = Math.max(0, Number(doc.amountPaidCents) || 0);
  // bill posting credits the whole bill to the payable: only an invoice has a part kept back on an account of its own
  const retained = d.type === 'invoice' ? Math.min(amount, Math.max(0, Number(doc.retainageCents) || 0)) : 0;
  const retainageAccount = retained > 0 ? findRetainageReceivable(d.chart, d.mappings) : undefined;
  // a written-off document can have no paid amount left after its payments are voided, but its live
  // write-off row still says which labels it cleared
  const writtenOff = Number(doc.writtenOffCents) > 0 || Number(doc.writtenOffBaseCents) > 0 || Boolean(doc.writeOffTransactionId);
  const rows = d.ledgerReady && (paid > 0 || writtenOff)
    ? (await liveStoredRowsOf(db, t as never, d.workspaceId, d.id, settled.posted)).filter(r => r.data.documentType === d.type && r.data.kind !== 'deposit' && r.data.kind !== 'manual')
      .sort((a, b) => String(a.data.createdAt || '').localeCompare(String(b.data.createdAt || '')) || a.id.localeCompare(b.id))
    : [];
  // what no row knows was typed on the document itself (or settled before there were rows)
  const withoutRow = Math.max(0, paid - rows.reduce((sum, r) => sum + Number(r.data.amountCents), 0)) + depositAppliedCents(doc);
  const trade = Math.max(0, amount - retained - withoutRow), kept = Math.max(0, Math.min(retained, amount - withoutRow));

  const sign = d.type === 'invoice' ? 1 : -1;
  const estimate = () => [
    ...documentLabelWeights(doc, d.type, trade).map((share): OpenPart => ({ ...share, base: inBooks(share.cents), ...(control ? { accountId: control.id } : {}) })),
    ...(kept ? documentLabelWeights(doc, d.type, kept).map((share): OpenPart => ({ ...share, base: inBooks(share.cents), kept: true, ...(retainageAccount ? { accountId: retainageAccount.id } : {}) })) : []),
  ];
  const posted = [
    ...inDocumentCents(heldByLabel(own, control?.id, sign, d.books), trade),
    ...inDocumentCents(heldByLabel(own, retainageAccount?.id, sign, d.books, true), kept),
  ];
  let parts = mergedParts(centsOf(posted) === trade + kept ? posted : estimate());
  for (const row of rows) {
    const taken = recordedParts(row.data.clearedLabels);
    parts = taken ? takeRecorded(parts, taken)
      : takeParts(parts, Math.min(Number(row.data.amountCents) || 0, centsOf(parts)), Number(row.data.baseClearedCents) || 0, await labelsBefore(db, t, d, row, settled.posted)).left;
  }
  return { parts: provenOr(parts, openAmountCents(doc), inBooks, same, rows.length, estimate), ...(control ? { accountId: control.id } : {}), inBooks };
}

/** The labels a row from before 24 Dec 2026 took: the ones it names, a credit's own, else the document's lines. */
async function labelsBefore(db: Firestore, t: unknown, d: DocumentToSettle, row: StoredAllocation, posted: boolean): Promise<LabelShare[]> {
  if (Array.isArray(row.data.clearedLabels)) return row.data.clearedLabels as LabelShare[];
  if (row.data.kind !== 'credit') return documentLabelWeights(d.document, d.type, Number(row.data.amountCents) || 0);
  const kind: CreditKind = d.type === 'invoice' ? 'customer' : 'vendor';
  const issued = await liveIssuance(db, t as Reads, kind, d.workspaceId, String(row.data.sourceId), posted);
  return heldByLabel(issued, postedControl(issued, d.chart)?.id, kind === 'customer' ? -1 : 1, d.books).map(p => ({ cents: p.base, ...(p.dimensions ? { dimensions: p.dimensions } : {}) }));
}

/** The credit's own issuance entries in force (not reversed, in the books). */
export async function liveIssuance(db: Firestore, t: Reads, kind: CreditKind, workspaceId: string, creditId: string, posted = false): Promise<LedgerEntry[]> {
  const key = kind === 'customer' ? 'creditNoteId' : 'vendorCreditId';
  const entries = await relatedTransactions(db, t, workspaceId, `metadata.${key}`, creditId, posted);
  const reversed = new Set(entries.map(e => e.metadata?.reversesTxId || e.metadata?.reversedTransactionId).filter(Boolean).map(String));
  // only the credit's own issuance counts (a returned-goods stock entry carries the same id), and only if it is in the books
  const issuance = kind === 'customer' ? 'credit-note-issuance' : 'vendor-credit-issuance';
  return entries.filter(e => e.metadata?.type === issuance && isPostable(e)
    && !e.metadata?.isReversal && !e.metadata?.reversesTxId && !e.reversalEventId && !reversed.has(String(e.id)));
}

export const remainingOf = (credit: DocumentData): number =>
  (typeof credit.remainingCents === 'number' ? credit.remainingCents : credit.amountCents || 0);

/** What a credit note (vendor credit) still has open: what it was issued with, less its uses and what was paid back. */
export async function creditOpen(db: Firestore, t: unknown, c: { workspaceId: string; kind: CreditKind; id: string; credit: DocumentData; books: string; chart: ChartAccount[] }): Promise<OpenAmounts> {
  const settled = await effectiveDocument(db, t, c.workspaceId, c.kind === 'customer' ? 'creditNotes' : 'vendorCredits', c.id, c.credit);
  const credit = settled.doc;
  const currency = String(credit.currency || c.books);
  const { inBooks, same } = converter(credit, c.books);
  const issued = await liveIssuance(db, t as Reads, c.kind, c.workspaceId, c.id, settled.posted);
  const control = postedControl(issued, c.chart);
  const sign = c.kind === 'customer' ? -1 : 1;
  const amount = Number(credit.amountCents) || 0;
  let parts = inDocumentCents(heldByLabel(issued, control?.id, sign, c.books), amount);
  const refunds = liveDocumentPostings(await relatedTransactions(db, t, c.workspaceId, 'metadata.refundOfCreditId', c.id, settled.posted), e => !e.reversalEventId && !isManualJournal(e));
  for (const entry of refunds) {
    const lines = heldByLabel([entry], control?.id, sign === 1 ? -1 : 1, c.books).filter(p => p.base !== 0);
    // only a refund the credit knows of says part by part what it took, and only while its lines say the same: their labels
    // may be corrected in the journal
    const kept = Array.isArray(credit.refundTransactionIds) && credit.refundTransactionIds.includes(entry.id) ? recordedParts(entry.metadata?.clearedParts) : undefined;
    const taken = kept && sameByLabel(kept, lines) ? kept : undefined;
    const cents = Number(entry.metadata?.documentAmountCents) || (String(entry.currency || c.books) === currency ? Math.abs((entry.lines || []).filter(l => l.accountId === control?.id).reduce((sum, l) => sum + l.amountCents, 0)) : 0);
    parts = takeRecorded(parts, taken ?? inDocumentCents(lines, cents));
  }
  const rows = await liveStoredRowsOfSource(db, t as never, c.workspaceId, c.kind === 'customer' ? 'creditNote' : 'vendorCredit', c.id, settled.posted);
  for (const { data } of rows) {
    const taken = recordedParts(data.settledLabels);
    // rows from before 24 Dec 2026: one without an entry cleared the credit's own labels, the others left all of them alike
    const labels = !data.transactionId && Array.isArray(data.clearedLabels) ? data.clearedLabels as LabelShare[] : [];
    parts = taken ? takeRecorded(parts, taken) : takeParts(parts, Math.min(Number(data.amountCents) || 0, centsOf(parts)), Number(data.baseSettledCents) || 0, labels).left;
  }
  const estimate = (): LabelShare[] => {
    const held = heldByLabel(issued, control?.id, sign, c.books).filter(p => p.base !== 0);
    return held.length ? held.map(p => ({ ...p, cents: p.base })) : [{ cents: 1 }];
  };
  return { parts: provenOr(parts, remainingOf(credit), inBooks, same, rows.length + refunds.length, estimate), ...(control ? { accountId: control.id } : {}), inBooks };
}
