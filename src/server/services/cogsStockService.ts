import { workspaceIn } from '../db/oneSaving';
import { FieldValue } from '../db/firestore';
import { averageAfter, costFields, unitCostMicroCentsOf } from '../../lib/averageCost';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { INVOICE_COGS_TYPE } from '../../services/invoiceCogs';
import { SALES_RETURN_TYPE } from '../../lib/salesReturns';
import { DELIVERY_COGS_TYPE, DELIVERY_RETURN_TYPE, goodsLeaveWith } from '../../lib/deliveries';
import { isPostable } from '../../lib/txFilters';
import { BILL_ACCRUAL_TYPE } from '../../lib/billStock';
import { CONSIGNMENT_COGS_TYPE, consignorItemHoldings } from '../../lib/consignmentStock';
import type { DimensionNode, Transaction } from '../../types';
import type { StockMove } from '../../lib/stockMoves';
import { putItemCardBack, removedItemCard, type RemovedCard } from '../../areas/stock/server/itemCards';
import { stockMovesReady, writeStockMoves, type NewStockMove } from './stockMoveService';
import { REPOST_COGS_TYPE } from './repostMarker';

/**
 * Stock follows the ledger: a cost-of-goods-sold entry for an invoice line (metadata.type
 * 'invoice-cogs-auto') lowers the item's quantity on hand, and reversing that entry raises it
 * back. The stock change is written in the same database transaction as the ledger entries,
 * so the two can't drift apart. A ledger entry can be reversed only once. Selling more than is on
 * hand is recorded with a warning, unless an owner turned on "Refuse sales beyond stock"
 * (`refuseNegativeStock` on the workspace, W-06: stockPolicyService.ts); then it is refused and
 * nothing is written. Putting stock back (a reversal) is never refused.
 *
 * J-08: a bill's entry may carry its item lines (`metadata.stockIn`): the units come in at the value
 * the line posted to Inventory, and the item's average cost moves with them; reversing the entry
 * takes them out again.
 *
 * BF-08 step 2: in a workspace where stock leaves with deliveries (`goodsLeaveWith: 'delivery'`), a
 * delivery's cost entry ('delivery-cogs-auto', deliveryService.ts) lowers stock the same way, and the
 * cost entry of an invoice made from an order is refused: the goods leave once, with the delivery.
 * An invoice made from no order has no order to deliver from, so it ships its own goods (Q: BF-08).
 */

export class LedgerPostingError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'LedgerPostingError';
  }
}

interface LedgerEntry {
  id: string;
  date?: string;
  uid?: string;
  totalAmountCents?: number;
  metadata?: Record<string, unknown>;
}

/** One entry's effect on one item, in the order of the request (W-02 records each as a stock move). */
interface PendingMove {
  itemId: string;
  quantity: number;
  kind: 'sale' | 'sale-reversal' | 'return' | 'return-reversal' | 'purchase' | 'purchase-reversal' | 'purchase-return' | 'purchase-return-reversal';
  entry: LedgerEntry;
  valueCents: number;
  /** M-21 step 2: a receipt's actual cost, beside the standard value it posted at */
  actualValueCents?: number;
  location?: string;
  /** DIM-2 phase 2: the document line the units came in on or went back from, and the entry that names them */
  line?: number;
  source?: LedgerEntry;
}

/** What a correction of a cost (repost) put into the stock's value. */
const stockValueOf = (correction: LedgerEntry) => Number(correction.metadata?.stockValueCents) || 0;
/** The warehouse on an entry's lines. */
const placeOfEntry = (entry: LedgerEntry) => (entry as { lines?: Array<{ dimensions?: Record<string, string> }> }).lines?.find(l => l.dimensions?.location)?.dimensions?.location;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function cogsMove(tx: { metadata?: Record<string, unknown> }): { itemId: string; quantity: number } | null {
  const meta = tx.metadata;
  if (meta?.type !== INVOICE_COGS_TYPE && meta?.type !== DELIVERY_COGS_TYPE) return null;
  const itemId = meta.inventoryItemId;
  const quantity = Number(meta.quantity);
  if (typeof itemId !== 'string' || !itemId || !Number.isFinite(quantity) || quantity <= 0) {
    throw new LedgerPostingError(400, 'A cost of goods sold entry needs inventoryItemId and a positive quantity.');
  }
  return { itemId, quantity };
}

/** Goods a customer sent back (BF-06, src/lib/salesReturns.ts): the units come back into stock. */
function returnMove(tx: { metadata?: Record<string, unknown> }): { itemId: string; quantity: number; invoiceId: string; lineId: string } | null {
  const meta = tx.metadata;
  if (meta?.type !== SALES_RETURN_TYPE) return null;
  const quantity = Number(meta.quantity);
  if (typeof meta.inventoryItemId !== 'string' || !meta.inventoryItemId || typeof meta.invoiceId !== 'string' || typeof meta.returnForLineId !== 'string' || !Number.isFinite(quantity) || quantity <= 0) {
    throw new LedgerPostingError(400, 'A goods-returned entry needs the item, the invoice line and a positive quantity.');
  }
  return { itemId: meta.inventoryItemId, quantity, invoiceId: meta.invoiceId, lineId: meta.returnForLineId };
}

/**
 * J-08: the item lines of a bill (`metadata.stockIn` on its entry, src/lib/billStock.ts): each brings
 * units in at the value its line posted to Inventory.
 */
/**
 * M-21 step 2: the actual cost, kept beside the standard value the books posted it at. Emitted only
 * when the value is a safe, non-negative whole number of cents; `negated` flips the sign for the
 * moves that undo a receipt or a return.
 */
function actualValueField(value: unknown, negated = false): { actualValueCents: number } | Record<string, never> {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) return {};
  return { actualValueCents: negated ? -cents : cents };
}

function billStockIn(tx: LedgerEntry): Array<{ itemId: string; quantity: number; valueCents: number; actualValueCents?: number; line?: number; locationId?: string }> {
  const lines = tx.metadata?.stockIn;
  if (lines === undefined) return [];
  if (tx.metadata?.type !== BILL_ACCRUAL_TYPE || !Array.isArray(lines) || lines.length > 500) {
    throw new LedgerPostingError(400, 'Stock comes in only on a bill\'s entry, as a list of its item lines.');
  }
  return lines.map(raw => {
    const l = (raw || {}) as Record<string, unknown>;
    const quantity = Number(l.quantity);
    const valueCents = Number(l.valueCents);
    if (typeof l.itemId !== 'string' || !l.itemId || !Number.isFinite(quantity) || quantity <= 0 || !Number.isSafeInteger(valueCents) || valueCents < 0) {
      throw new LedgerPostingError(400, 'Each item line of a bill needs the item, a positive quantity and its value in whole cents.');
    }
    // DIM-2 phase 2: the bill's own line (src/lib/billStock.ts keeps its index), when it is a whole number
    return {
      itemId: l.itemId, quantity, valueCents,
      ...actualValueField(l.actualValueCents),
      ...(Number.isSafeInteger(l.line) && Number(l.line) >= 0 ? { line: Number(l.line) } : {}),
      ...(typeof l.locationId === 'string' && l.locationId ? { locationId: l.locationId } : {}),
    };
  });
}

/**
 * BF-07: the stock a vendor credit sends back (`metadata.stockOut` on its entry, src/lib/vendorReturns.ts):
 * each takes units out at the value its line took off Inventory.
 */
function vendorReturnOut(tx: LedgerEntry): Array<{ itemId: string; quantity: number; valueCents: number; actualValueCents?: number; line?: number; locationId?: string }> {
  const lines = tx.metadata?.stockOut;
  if (lines === undefined) return [];
  if (tx.metadata?.type !== 'vendor-credit-issuance' || !Array.isArray(lines) || lines.length > 500) {
    throw new LedgerPostingError(400, 'Stock goes back to a vendor only on a vendor credit\'s entry, as a list of its lines.');
  }
  return lines.map(raw => {
    const l = (raw || {}) as Record<string, unknown>;
    const quantity = Number(l.quantity);
    const valueCents = Number(l.valueCents);
    if (typeof l.itemId !== 'string' || !l.itemId || !Number.isFinite(quantity) || quantity <= 0 || !Number.isSafeInteger(valueCents) || valueCents < 0) {
      throw new LedgerPostingError(400, 'Each line sent back to a vendor needs the item, a positive quantity and its value in whole cents.');
    }
    // DIM-2 phase 2: the line of the bill the units go back from
    return { itemId: l.itemId, quantity, valueCents, ...actualValueField(l.actualValueCents), ...(Number.isSafeInteger(l.billLine) && Number(l.billLine) >= 0 ? { line: Number(l.billLine) } : {}), ...(typeof l.locationId === 'string' && l.locationId ? { locationId: l.locationId } : {}) };
  });
}

/**
 * DIM-2 phase 2 (GitHub #132): where stock came from, kept with the move when it is received. A bill's units keep the
 * bill line they came in on and the vendor; units sent back keep the line of the bill they go back from
 * (`returnsFromBillId`) and the vendor. A reversal keeps its original's. Nothing is inferred: what the entry does not
 * name is left out.
 */
function sourceOf(p: PendingMove): { documentLine?: number; vendorId?: string; sourceBillId?: string } & ReturnType<typeof destinationOf> {
  if (!p.kind.startsWith('purchase')) return destinationOf(p);
  const meta = { ...(p.source?.metadata || {}), ...(p.entry.metadata || {}) } as Record<string, unknown>;
  const vendorId = typeof meta.vendorId === 'string' && meta.vendorId ? meta.vendorId : undefined;
  const fromBill = p.kind.startsWith('purchase-return') && typeof meta.returnsFromBillId === 'string' && meta.returnsFromBillId ? meta.returnsFromBillId : undefined;
  return { ...(p.line !== undefined ? { documentLine: p.line } : {}), ...(vendorId ? { vendorId } : {}), ...(fromBill ? { sourceBillId: fromBill } : {}) };
}

/**
 * DIM-2 phase 3: where sold units went, kept with the move: the customer, the invoice line (or the order line of a
 * delivery) and the sold line's labels (project, property, … — its location is already `locationId`). A return keeps
 * the customer and the invoice line it came back against; a reversal keeps its original's. Only what the entry (or
 * its original) names is kept.
 */
function destinationOf(p: PendingMove): { customerId?: string; documentLineId?: string; documentLine?: number; labels?: Record<string, string> } {
  const original = p.source || p.entry;
  const meta = { ...(original.metadata || {}), ...(p.entry.metadata || {}) } as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const customerId = text(meta.customerId);
  const documentLineId = text(meta.cogsForLineId) || text(meta.returnForLineId);
  const orderLine = Number.isSafeInteger(meta.orderLine) && Number(meta.orderLine) >= 0 ? Number(meta.orderLine) : undefined;
  // the labels the sold line carried, on the original entry's cost (or returned-cost) line
  const labelled = ((original as { lines?: Array<{ dimensions?: Record<string, unknown> }> }).lines || []).find(l => l.dimensions && Object.keys(l.dimensions).length);
  const labels = Object.fromEntries(Object.entries(labelled?.dimensions || {}).filter(([k, v]) => k !== 'location' && typeof v === 'string' && v));
  return {
    ...(customerId ? { customerId } : {}), ...(documentLineId ? { documentLineId } : {}), ...(orderLine !== undefined ? { documentLine: orderLine } : {}),
    ...(Object.keys(labels).length ? { labels: labels as Record<string, string> } : {}),
  };
}

/** What an entry does to stock: a sale takes units out, a return brings them back. */
function stockEffect(tx: LedgerEntry): { itemId: string; quantity: number; kind: 'sale' | 'return' } | null {
  const sale = cogsMove(tx);
  if (sale) return { itemId: sale.itemId, quantity: -sale.quantity, kind: 'sale' };
  const back = returnMove(tx);
  if (back) return { itemId: back.itemId, quantity: back.quantity, kind: 'return' };
  // BF-08: goods that came back after a delivery
  const meta = tx.metadata;
  if (meta?.type !== DELIVERY_RETURN_TYPE) return null;
  const quantity = Number(meta.quantity);
  if (typeof meta.inventoryItemId !== 'string' || !meta.inventoryItemId || !Number.isFinite(quantity) || quantity <= 0) {
    throw new LedgerPostingError(400, 'Goods coming back after a delivery need the item and a positive quantity.');
  }
  return { itemId: meta.inventoryItemId, quantity, kind: 'return' };
}

/** The entries of a document that are in force once this request is saved: stored ones and its own, less what is reversed. */
async function inForce(db: Firestore, t: DbTransaction, workspaceId: string, entries: LedgerEntry[], field: string, id: string): Promise<Transaction[]> {
  const read = async (key: string, op: '==' | 'in', value: unknown) => (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where(`metadata.${key}`, op, value))).docs.map(d => ({ ...d.data(), id: d.id }) as Transaction);
  const stored = await read(field, '==', id);
  // the reversals of those entries need not name the document (a voided credit note's names only the note)
  const reversals: Transaction[] = [];
  for (let i = 0; i < stored.length; i += 200) reversals.push(...await read('reversesTxId', 'in', stored.slice(i, i + 200).map(e => e.id)));
  const own = entries as unknown as Transaction[];
  const all = [...stored, ...own.filter(e => (e.metadata as Record<string, unknown> | undefined)?.[field] === id)];
  const reversed = new Set([...all, ...reversals, ...own].map(e => e.metadata?.reversesTxId).filter(Boolean));
  return all.filter(e => isPostable(e) && !e.metadata?.isReversal && !e.reversalEventId && !reversed.has(e.id));
}

/**
 * BF-06, BF-07: a line can't take back more than was sold on it, or send back more than came in on it, whichever of the two
 * is saved last: the credit, or the invoice or bill corrected after it. Counted from the entries in force after this request.
 */
async function checkReturns(db: Firestore, t: DbTransaction, workspaceId: string, entries: LedgerEntry[], corrected: { invoices: Set<string>; bills: Set<string> }): Promise<void> {
  const add = (to: Map<unknown, number>, line: unknown, quantity: unknown) => to.set(line, round6((to.get(line) || 0) + (Number(quantity) || 0)));
  for (const invoiceId of new Set([...corrected.invoices, ...entries.map(e => returnMove(e)?.invoiceId || '')])) {
    if (!invoiceId) continue;
    const sold = new Map<unknown, number>(), back = new Map<unknown, number>();
    for (const e of await inForce(db, t, workspaceId, entries, 'invoiceId', invoiceId)) {
      if (e.metadata?.type === INVOICE_COGS_TYPE) add(sold, e.metadata.cogsForLineId, e.metadata.quantity);
      if (e.metadata?.type === SALES_RETURN_TYPE) add(back, e.metadata.returnForLineId, e.metadata.quantity);
    }
    for (const [line, quantity] of back) {
      if (quantity > (sold.get(line) || 0)) throw new LedgerPostingError(409, `Only ${sold.get(line) || 0} of that item were sold on this invoice line, and ${quantity} would have come back. Return at most what was sold.`);
    }
  }
  for (const billId of new Set([...corrected.bills, ...entries.map(e => String(e.metadata?.returnsFromBillId || ''))])) {
    if (!billId) continue;
    const sent = new Map<unknown, number>(), received = new Map<unknown, number>();
    for (const e of await inForce(db, t, workspaceId, entries, 'returnsFromBillId', billId)) for (const l of vendorReturnOut(e as unknown as LedgerEntry)) if (l.line !== undefined) add(sent, l.line, l.quantity);
    if (!sent.size) continue;
    for (const e of await inForce(db, t, workspaceId, entries, 'billId', billId)) for (const l of billStockIn(e as unknown as LedgerEntry)) add(received, l.line, l.quantity);
    for (const [line, quantity] of sent) {
      if (quantity > (received.get(line) || 0)) throw new LedgerPostingError(409, `Only ${received.get(line) || 0} of that item came in on this bill line, and ${quantity} would have gone back to the vendor. Send back at most what came in.`);
    }
  }
}

export interface PreparedStockMoves {
  /** Queue the stock writes on the transaction (call after all reads). */
  apply: () => void;
  /** Human-readable notes, e.g. stock below zero. */
  warnings: string[];
}

/**
 * Reads what the entries need and checks the reversal rules. Call inside the posting's
 * database transaction, before any write.
 */
export async function prepareStockMoves(
  db: Firestore,
  t: DbTransaction,
  workspaceId: string,
  entries: LedgerEntry[],
  /** the invoice this request saves, and whether it was made from an order (its stored copy may not exist yet) */
  saving?: { invoiceId: string; fromOrder: boolean },
): Promise<PreparedStockMoves> {
  await stockMovesReady(db, t);
  const deltas = new Map<string, number>();
  const add = (itemId: string, delta: number) => deltas.set(itemId, round6((deltas.get(itemId) || 0) + delta));
  const pending: PendingMove[] = [];
  // the reversal entry of each target in this request (its stock move belongs to it)
  const reversalOf = new Map(entries.filter(e => typeof e.metadata?.reversesTxId === 'string').map(e => [String(e.metadata!.reversesTxId), e]));
  // invoices whose earlier cost entry this request reverses (an edit keeps how that invoice ships)
  const reshipped = new Set<string>();
  // bills whose earlier entry this request reverses
  const rebilled = new Set<string>();
  // EG-1 review: repost corrections undone with the entry they correct (a document edited or voided)
  const repostUndo: Array<{ entry: LedgerEntry; original: LedgerEntry }> = [];
  // BF-05 phase 2: supplier-owned consignment sales & their reversals (never touch owned InventoryItem.quantityAtHand)
  const consignedPending: Array<{
    itemId: string;
    quantity: number;
    kind: 'sale' | 'sale-reversal';
    locationId: string;
    vendorId: string;
    invoiceId?: string;
    customerId?: string;
    lineId?: string;
    labels?: Record<string, string>;
    entry: LedgerEntry;
  }> = [];
  const pushConsigned = (entry: LedgerEntry, source: LedgerEntry, kind: 'sale' | 'sale-reversal') => {
    const locId = String(source.metadata?.consignmentLocationId || '');
    const vendorId = String(source.metadata?.vendorId || '');
    const invoiceId = typeof source.metadata?.invoiceId === 'string' ? source.metadata.invoiceId : undefined;
    const rows = Array.isArray(source.metadata?.items)
      ? (source.metadata.items as Array<{ itemId?: string; units?: number; lineId?: string; labels?: Record<string, string>; customerId?: string }>)
      : [];
    if (!locId || !vendorId) return;
    for (const row of rows) {
      const itemId = String(row?.itemId || '');
      const units = round6(Number(row?.units) || 0);
      if (!itemId || !(units > 0)) continue;
      consignedPending.push({
        itemId,
        quantity: kind === 'sale' ? -units : units,
        kind,
        locationId: locId,
        vendorId,
        ...(invoiceId ? { invoiceId } : {}),
        ...(typeof row.lineId === 'string' && row.lineId ? { lineId: row.lineId } : {}),
        ...(row.labels ? { labels: row.labels } : {}),
        ...(row.customerId ? { customerId: row.customerId } : {}),
        entry,
      });
    }
  };
  const putBack = (target: string, original: LedgerEntry) => {
    if (original.metadata?.type === REPOST_COGS_TYPE) { repostUndo.push({ entry: reversalOf.get(target) || original, original }); return; }
    if (original.metadata?.type === CONSIGNMENT_COGS_TYPE) {
      pushConsigned(reversalOf.get(target) || original, original, 'sale-reversal');
      return;
    }
    if (original.metadata?.type === INVOICE_COGS_TYPE) reshipped.add(String(original.metadata.invoiceId));
    // J-08: a bill's item lines go back out with it
    if (original.metadata?.type === BILL_ACCRUAL_TYPE) rebilled.add(String(original.metadata.billId || ''));
    for (const line of billStockIn(original)) {
      add(line.itemId, -line.quantity);
      pending.push({ itemId: line.itemId, quantity: -line.quantity, kind: 'purchase-reversal', entry: reversalOf.get(target) || original, valueCents: -line.valueCents, ...actualValueField(line.actualValueCents, true), location: line.locationId ?? (original.metadata?.locationId as string | undefined), line: line.line, source: original });
    }
    // BF-07: stock sent back to a vendor comes back in when the credit is undone
    for (const line of vendorReturnOut(original)) {
      add(line.itemId, line.quantity);
      pending.push({ itemId: line.itemId, quantity: line.quantity, kind: 'purchase-return-reversal', entry: reversalOf.get(target) || original, valueCents: line.valueCents, ...actualValueField(line.actualValueCents), location: line.locationId ?? (original.metadata?.locationId as string | undefined), line: line.line, source: original });
    }
    const effect = stockEffect(original);
    if (!effect) return;
    const sign = effect.quantity > 0 ? -1 : 1;
    add(effect.itemId, -effect.quantity);
    pending.push({ itemId: effect.itemId, quantity: -effect.quantity, kind: effect.kind === 'sale' ? 'sale-reversal' : 'return-reversal', entry: reversalOf.get(target) || original, valueCents: sign * Math.abs(Number(original.totalAmountCents) || 0), location: original.metadata?.locationId as string | undefined, source: original });
  };

  for (const tx of entries) {
    if (tx.metadata?.type === CONSIGNMENT_COGS_TYPE && !tx.metadata?.isReversal) {
      pushConsigned(tx, tx, 'sale');
      continue;
    }
    for (const line of vendorReturnOut(tx)) {
      add(line.itemId, -line.quantity);
      pending.push({ itemId: line.itemId, quantity: -line.quantity, kind: 'purchase-return', entry: tx, valueCents: -line.valueCents, ...actualValueField(line.actualValueCents, true), location: line.locationId ?? (tx.metadata?.locationId as string | undefined), line: line.line, source: tx });
    }
    for (const line of billStockIn(tx)) {
      add(line.itemId, line.quantity);
      pending.push({ itemId: line.itemId, quantity: line.quantity, kind: 'purchase', entry: tx, valueCents: line.valueCents, ...actualValueField(line.actualValueCents), location: line.locationId ?? (tx.metadata?.locationId as string | undefined), line: line.line, source: tx });
    }
    const effect = stockEffect(tx);
    if (!effect) continue;
    add(effect.itemId, effect.quantity);
    pending.push({ itemId: effect.itemId, quantity: effect.quantity, kind: effect.kind, entry: tx, valueCents: Math.sign(effect.quantity) * Math.abs(Number(tx.totalAmountCents) || 0), location: tx.metadata?.locationId as string | undefined, source: tx });
  }
  // Reversals: each target once, in this workspace, not reversed before.
  const targets: string[] = [];
  for (const tx of entries) {
    const target = tx.metadata?.reversesTxId;
    if (target === undefined || target === null) continue;
    if (typeof target !== 'string' || !target) throw new LedgerPostingError(400, 'reversesTxId must be a transaction id.');
    if (targets.includes(target)) throw new LedgerPostingError(409, `Transaction ${target} is reversed twice in this request.`);
    targets.push(target);
  }
  if (targets.length > 0) {
    // an entry posted together with its own reversal (R-05: an accrual reversing next month) is in this
    // request, not in the database yet; its stock move comes back the same way
    const inRequest = new Map(entries.filter(e => e.id).map(e => [String(e.id), e]));
    for (const target of targets.filter(id => inRequest.has(id))) putBack(target, inRequest.get(target)!);
    const stored = targets.filter(id => !inRequest.has(id));
    const originals = stored.length ? await t.getAll(...stored.map(id => db.collection('transactions').doc(id))) : [];
    for (const snap of originals) {
      const data = snap.data();
      if (!snap.exists || !data) throw new LedgerPostingError(400, `Transaction ${snap.id} to reverse does not exist.`);
      if (data.workspaceId !== workspaceId) throw new LedgerPostingError(403, 'Forbidden: the transaction to reverse belongs to another workspace.');
      if (data.reversalEventId) throw new LedgerPostingError(409, `Transaction ${snap.id} was already reversed.`);
      putBack(snap.id, { ...data, id: snap.id } as LedgerEntry);
    }
    for (let i = 0; i < targets.length; i += 100) {
      const earlier = await t.get(db.collection('transactions')
        .where('workspaceId', '==', workspaceId)
        .where('metadata.reversesTxId', 'in', targets.slice(i, i + 100)));
      const live = earlier.docs.find(d => isPostable(d.data() as Transaction));
      if (live) throw new LedgerPostingError(409, `Transaction ${live.data().metadata?.reversesTxId} was already reversed.`);
    }
  }

  await checkReturns(db, t, workspaceId, entries, { invoices: reshipped, bills: rebilled });

  // a repost correction is undone only together with the entry it corrects, and its stock value goes with it
  for (const u of repostUndo) {
    if (!targets.includes(String(u.original.metadata?.correctsTxId || ''))) {
      throw new LedgerPostingError(409, `Entry ${u.original.id} corrects the cost of ${String(u.original.metadata?.itemName || 'an item')} after a backdated change; it is undone only with the entry it corrects (edit or void that document).`);
    }
  }
  // the same number of units, but at another place than before (a bill corrected to name the right warehouse): what is on
  // hand and its cost stay, the history of each place does not
  const placeOf = new Map<string, number>();
  for (const p of pending) {
    const key = `${p.itemId}\u0000${p.location || ''}`;
    placeOf.set(key, round6((placeOf.get(key) || 0) + p.quantity));
  }
  const elsewhere = new Set([...placeOf].filter(([, quantity]) => quantity !== 0).map(([key]) => key.split('\u0000')[0]));
  // ... and the same units at another value (a bill's price corrected, a correction of the cost undone): the average moves
  const worth = new Map<string, number>();
  for (const [itemId, cents] of [...pending.map(p => [p.itemId, p.valueCents] as const), ...repostUndo.map(u => [String(u.original.metadata?.itemId || ''), -stockValueOf(u.original)] as const)]) worth.set(itemId, (worth.get(itemId) || 0) + cents);
  const itemIds = Array.from(deltas.keys()).filter(id => deltas.get(id) !== 0 || elsewhere.has(id) || worth.get(id)
    // a sale (or goods back) posted anew: a later cost run finds the move by its entry
    || pending.some(p => p.itemId === id && (p.kind === 'sale' || p.kind === 'return')));
  const warnings: string[] = [];
  const writes: { id: string; quantityAtHand: number; unitCostCents?: number; unitCostMicroCents?: number }[] = [];
  const moves: NewStockMove[] = [];
  const cardsBack = new Map<string, RemovedCard>();
  const sellingInvoices = new Set(entries
    .filter(e => e.metadata?.type === INVOICE_COGS_TYPE && !reshipped.has(String(e.metadata?.invoiceId)))
    .map(e => String(e.metadata?.invoiceId)));
  const invoiceSale = sellingInvoices.size > 0;
  const workspace = invoiceSale || itemIds.some(id => (deltas.get(id) || 0) < 0)
    ? await workspaceIn(db, t, workspaceId)
    : undefined;
  // BF-08 step 2: where deliveries ship the goods, a new invoice made from an order moves no stock
  // (an invoice that already shipped its goods, before the switch, keeps doing so when it is edited).
  // An invoice from no order ships its own goods; one that cannot be read is refused, as before.
  if (invoiceSale && goodsLeaveWith(workspace) === 'delivery') {
    for (const invoiceId of sellingInvoices) {
      let fromOrder: boolean | undefined;
      if (saving?.invoiceId === invoiceId) fromOrder = saving.fromOrder;
      else {
        const stored = (await t.get(db.collection('invoices').doc(invoiceId))).data();
        if (stored?.workspaceId === workspaceId) fromOrder = Boolean(stored.metadata?.convertedFromEstimateId);
      }
      if (fromOrder !== false) {
        throw new LedgerPostingError(409, 'In this workspace stock leaves with deliveries, so an invoice made from an order books no cost of goods: save the invoice again (refresh first), and deliver the goods from the order.');
      }
    }
  }
  // W-06: selling below zero is allowed with a warning, unless an owner chose to refuse it
  const refuseBelowZero = itemIds.some(id => (deltas.get(id) || 0) < 0) && workspace?.refuseNegativeStock === true;
  if (itemIds.length > 0) {
    const items = await t.getAll(...itemIds.map(id => db.collection('inventory').doc(id)));
    for (const snap of items) {
      let item: DocumentData | undefined = snap.exists ? snap.data() : undefined;
      if (!item) {
        // a card that was removed comes back with its stock, or the books would hold goods no card shows
        const removed = await removedItemCard(db, t, workspaceId, snap.id);
        if (!removed) {
          warnings.push(`Inventory item ${snap.id} no longer exists; its stock was not changed.`);
          continue;
        }
        item = removed.item;
        cardsBack.set(snap.id, removed);
        warnings.push(`The item ${item.name || snap.id} had been removed. Its stock changed, so it is on the Inventory list again.`);
      }
      if (item.workspaceId !== workspaceId) throw new LedgerPostingError(403, 'Forbidden: inventory item belongs to another workspace.');
      const current = typeof item.quantityAtHand === 'number' ? item.quantityAtHand : 0;
      const delta = deltas.get(snap.id) || 0;
      const quantityAtHand = round6(current + delta);
      if (quantityAtHand < 0 && delta < 0 && refuseBelowZero) {
        throw new LedgerPostingError(409, `Only ${Math.max(0, current)} of ${item.name || snap.id} in stock, and this needs ${-delta}. Record the stock received first (Inventory → Adjust stock); an owner can allow selling below zero on Inventory.`);
      }
      if (quantityAtHand < 0) warnings.push(`Stock of ${item.name || snap.id} is now ${quantityAtHand} (below zero).`);
      // W-02: each entry's change, in order, from the quantity before
      let before = current;
      // J-08: what is bought (or a purchase undone) moves the weighted average cost of what is on hand
      let cost = unitCostMicroCentsOf(item);
      let costChanged = false;
      // a document edited in this request: what it did is undone before it is done again
      const mine = pending.filter(x => x.itemId === snap.id);
      const undone = (p: PendingMove) => p.kind.endsWith('-reversal');
      for (const p of [...mine.filter(undone), ...mine.filter(x => !undone(x))]) {
        const after = round6(before + p.quantity);
        // every move takes its own value along; under standard-cost posting a receipt carries its actual cost, and what
        // was sold at the standard leaves the average (which keeps the actual cost) alone
        if ((p.source || p.entry).metadata?.standard !== true) {
          // ... with the corrections of its cost, which are undone with it (their own moves are written below)
          const corrected = undone(p) ? repostUndo.filter(u => u.original.metadata?.correctsTxId === p.source?.id && u.original.metadata?.itemId === snap.id) : [];
          cost = averageAfter(before, cost, p.quantity, corrected.reduce((s, u) => s - stockValueOf(u.original), p.actualValueCents ?? p.valueCents));
          costChanged = true;
        }
        const invoiceId = typeof p.entry.metadata?.invoiceId === 'string' ? p.entry.metadata.invoiceId : undefined;
        const creditNoteId = typeof p.entry.metadata?.creditNoteId === 'string' ? p.entry.metadata.creditNoteId : undefined;
        const deliveryId = typeof p.entry.metadata?.deliveryId === 'string' ? p.entry.metadata.deliveryId : undefined;
        const billId = typeof p.entry.metadata?.billId === 'string' ? p.entry.metadata.billId : undefined;
        const vendorCreditId = typeof p.entry.metadata?.vendorCreditId === 'string' ? p.entry.metadata.vendorCreditId : undefined;
        const document = vendorCreditId ? { documentType: 'vendor-credit' as const, documentId: vendorCreditId }
          : billId ? { documentType: 'bill' as const, documentId: billId }
          : creditNoteId ? { documentType: 'credit-note' as const, documentId: creditNoteId }
          : invoiceId ? { documentType: 'invoice' as const, documentId: invoiceId }
            : deliveryId ? { documentType: 'delivery' as const, documentId: deliveryId } : {};
        moves.push({
          workspaceId, itemId: snap.id, itemName: String(item.name || ''), date: String(p.entry.date || '').slice(0, 10), kind: p.kind,
          quantity: p.quantity, quantityBefore: before, quantityAfter: after,
          unitCostCents: Math.round(Math.abs(p.valueCents) / Math.abs(p.quantity)), valueCents: p.valueCents,
          ...(p.actualValueCents !== undefined ? { actualValueCents: p.actualValueCents } : {}),
          transactionId: p.entry.id, ...document,
          // W-01: where the units left from or came back to (a reversal is where its original was)
          ...(typeof p.location === 'string' && p.location ? { locationId: p.location } : {}),
          ...sourceOf(p),
          uid: String(p.entry.uid || ''),
        });
        before = after;
      }
      writes.push({ id: snap.id, quantityAtHand, ...(costChanged ? costFields(cost) : {}) });
    }
  }

  if (consignedPending.length > 0) {
    // A saved location mark is not continuing authority to accrue a new
    // liability to its supplier. Resolve the live parent in this transaction,
    // just as receive/return does. Historical reversals use their recorded
    // ownership so a deleted supplier cannot trap an already-posted sale.
    const saleVendorIds = [...new Set(consignedPending.filter(c => c.kind === 'sale').map(c => c.vendorId))];
    if (saleVendorIds.length > 0) {
      const suppliers = await t.getAll(...saleVendorIds.map(id => db.collection('vendors').doc(id)));
      if (suppliers.some(s => !s.exists || s.data()?.workspaceId !== workspaceId)) {
        throw new LedgerPostingError(404, 'Choose an existing supplier in this workspace for the consignor location.');
      }
    }
    const locNodes = (
      await t.get(db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', 'location'))
    ).docs.map(d => d.data() as unknown as DimensionNode);
    const consignedItemIds = [...new Set(consignedPending.map(c => c.itemId))];
    const itemSnaps = await t.getAll(...consignedItemIds.map(id => db.collection('inventory').doc(id)));
    const itemById = new Map(itemSnaps.map(s => [s.id, s.exists ? s.data() : undefined]));
    const historyByItem = new Map<string, StockMove[]>();
    for (const itemId of consignedItemIds) {
      const snap = await t.get(db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('itemId', '==', itemId));
      historyByItem.set(itemId, snap.docs.map(d => d.data() as StockMove));
    }
    const pairs = new Set(consignedPending.map(c => `${c.locationId}\u0000${c.itemId}\u0000${c.vendorId}`));
    for (const pair of pairs) {
      const [locationId, itemId, vendorId] = pair.split('\u0000');
      const item = itemById.get(itemId);
      if (!item || item.workspaceId !== workspaceId) {
        throw new LedgerPostingError(404, `Inventory item ${itemId} not found in this workspace.`);
      }
      const locNode = locNodes.find(n => n.id === locationId);
      const locName = (locNode?.description || locationId).trim();
      let before = consignorItemHoldings(locationId, itemId, historyByItem.get(itemId) || [], locNodes, vendorId);
      const bucket = consignedPending.filter(c => c.locationId === locationId && c.itemId === itemId && c.vendorId === vendorId);
      const ordered = [
        ...bucket.filter(c => c.kind === 'sale-reversal'),
        ...bucket.filter(c => c.kind === 'sale'),
      ];
      for (const c of ordered) {
        const after = round6(before + c.quantity);
        if (after < 0 && c.kind === 'sale') {
          throw new LedgerPostingError(
            409,
            `Only ${Math.max(0, before)} consigned unit(s) of ${item.name || itemId} on hand at ${locName}; cannot sell ${-c.quantity}.`,
          );
        }
        moves.push({
          workspaceId,
          itemId,
          itemName: String(item.name || ''),
          date: String(c.entry.date || '').slice(0, 10),
          kind: c.kind,
          quantity: c.quantity,
          quantityBefore: before,
          quantityAfter: after,
          unitCostCents: 0,
          valueCents: 0,
          transactionId: c.entry.id,
          ...(c.invoiceId ? { documentType: 'invoice' as const, documentId: c.invoiceId } : {}),
          ...(c.lineId ? { documentLineId: c.lineId } : {}),
          ...(c.labels ? { labels: c.labels } : {}),
          ...(c.customerId ? { customerId: c.customerId } : {}),
          locationId,
          vendorId: c.vendorId,
          ownedBy: { vendorId: c.vendorId },
          uid: String(c.entry.uid || ''),
        });
        before = after;
      }
    }
  }

  for (const u of repostUndo) {
    const itemId = String(u.original.metadata?.itemId || '');
    const snap = await t.get(db.collection('inventory').doc(itemId));
    const item = snap.exists ? snap.data() : cardsBack.get(itemId)?.item;
    if (item?.workspaceId !== workspaceId) continue;
    const onHand = writes.find(w => w.id === itemId)?.quantityAtHand ?? (Number(item.quantityAtHand) || 0);
    const valueCents = -stockValueOf(u.original);
    if (valueCents === 0) continue;
    moves.push({
      workspaceId, itemId, itemName: String(item.name || ''), date: String(u.entry.date || '').slice(0, 10), kind: 'cost-repost',
      quantity: 0, quantityBefore: onHand, quantityAfter: onHand, unitCostCents: 0, valueCents, transactionId: u.entry.id,
      correctsTxId: String(u.original.metadata?.correctsTxId || ''), ...(placeOfEntry(u.original) ? { locationId: placeOfEntry(u.original) } : {}), uid: String(u.entry.uid || ''),
    });
  }

  return {
    warnings,
    apply: () => {
      for (const [id, card] of cardsBack) putItemCardBack(db, t, workspaceId, id, card);
      for (const w of writes) {
        t.update(db.collection('inventory').doc(w.id), { quantityAtHand: w.quantityAtHand, ...(w.unitCostCents !== undefined ? { unitCostCents: w.unitCostCents, ...(w.unitCostMicroCents !== undefined ? { unitCostMicroCents: w.unitCostMicroCents } : {}) } : {}), updatedAt: FieldValue.serverTimestamp() });
      }
      writeStockMoves(db, t, moves);
    },
  };
}
