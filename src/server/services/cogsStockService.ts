import { FieldValue } from '../db/firestore';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { INVOICE_COGS_TYPE } from '../../services/invoiceCogs';
import { SALES_RETURN_TYPE } from '../../lib/salesReturns';
import { DELIVERY_COGS_TYPE, DELIVERY_RETURN_TYPE, goodsLeaveWith } from '../../lib/deliveries';
import { isPostable } from '../../lib/txFilters';
import { BILL_ACCRUAL_TYPE } from '../../lib/billStock';
import { CONSIGNMENT_COGS_TYPE, consignorItemHoldings } from '../../lib/consignmentStock';
import type { DimensionNode, Transaction } from '../../types';
import type { StockMove } from '../../lib/stockMoves';
import { stockMovesReady, writeStockMoves, type NewStockMove } from './stockMoveService';
import { REPOST_COGS_TYPE } from './repostMarker';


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

interface PendingMove {
  itemId: string;
  quantity: number;
  kind: 'sale' | 'sale-reversal' | 'return' | 'return-reversal' | 'purchase' | 'purchase-reversal' | 'purchase-return' | 'purchase-return-reversal';
  entry: LedgerEntry;
  valueCents: number;
  actualValueCents?: number;
  location?: string;
  line?: number;
  source?: LedgerEntry;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function unitCostMicroCentsOf(item: { unitCostCents?: unknown; unitCostMicroCents?: unknown } | null | undefined): number {
  const exact = item?.unitCostMicroCents;
  const cents = Math.round(Number(item?.unitCostCents) || 0);
  if (typeof exact === 'number' && Number.isFinite(exact)) {
    if (Math.round(exact / 1_000_000) !== cents) return cents * 1_000_000;
    return exact;
  }
  return cents * 1_000_000;
}

export function movingAverageCents(before: number, costCents: number, valueCents: number, after: number): number {
  return Math.round((Math.max(0, before) * costCents + valueCents) / after);
}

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

function returnMove(tx: { metadata?: Record<string, unknown> }): { itemId: string; quantity: number; invoiceId: string; lineId: string } | null {
  const meta = tx.metadata;
  if (meta?.type !== SALES_RETURN_TYPE) return null;
  const quantity = Number(meta.quantity);
  if (typeof meta.inventoryItemId !== 'string' || !meta.inventoryItemId || typeof meta.invoiceId !== 'string' || typeof meta.returnForLineId !== 'string' || !Number.isFinite(quantity) || quantity <= 0) {
    throw new LedgerPostingError(400, 'A goods-returned entry needs the item, the invoice line and a positive quantity.');
  }
  return { itemId: meta.inventoryItemId, quantity, invoiceId: meta.invoiceId, lineId: meta.returnForLineId };
}

function actualValueField(value: unknown, negated = false): { actualValueCents: number } | Record<string, never> {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) return {};
  return { actualValueCents: negated ? -cents : cents };
}

function billStockIn(tx: LedgerEntry): Array<{ itemId: string; quantity: number; valueCents: number; actualValueCents?: number; line?: number }> {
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
    return {
      itemId: l.itemId, quantity, valueCents,
      ...actualValueField(l.actualValueCents),
      ...(Number.isSafeInteger(l.line) && Number(l.line) >= 0 ? { line: Number(l.line) } : {}),
    };
  });
}

function vendorReturnOut(tx: LedgerEntry): Array<{ itemId: string; quantity: number; valueCents: number; actualValueCents?: number; line?: number }> {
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
    return { itemId: l.itemId, quantity, valueCents, ...actualValueField(l.actualValueCents), ...(Number.isSafeInteger(l.billLine) && Number(l.billLine) >= 0 ? { line: Number(l.billLine) } : {}) };
  });
}

function sourceOf(p: PendingMove): { documentLine?: number; vendorId?: string; sourceBillId?: string } & ReturnType<typeof destinationOf> {
  if (!p.kind.startsWith('purchase')) return destinationOf(p);
  const meta = { ...(p.source?.metadata || {}), ...(p.entry.metadata || {}) } as Record<string, unknown>;
  const vendorId = typeof meta.vendorId === 'string' && meta.vendorId ? meta.vendorId : undefined;
  const fromBill = p.kind.startsWith('purchase-return') && typeof meta.returnsFromBillId === 'string' && meta.returnsFromBillId ? meta.returnsFromBillId : undefined;
  return { ...(p.line !== undefined ? { documentLine: p.line } : {}), ...(vendorId ? { vendorId } : {}), ...(fromBill ? { sourceBillId: fromBill } : {}) };
}

function destinationOf(p: PendingMove): { customerId?: string; documentLineId?: string; documentLine?: number; labels?: Record<string, string> } {
  const original = p.source || p.entry;
  const meta = { ...(original.metadata || {}), ...(p.entry.metadata || {}) } as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const customerId = text(meta.customerId);
  const documentLineId = text(meta.cogsForLineId) || text(meta.returnForLineId);
  const orderLine = Number.isSafeInteger(meta.orderLine) && Number(meta.orderLine) >= 0 ? Number(meta.orderLine) : undefined;
  const labelled = ((original as { lines?: Array<{ dimensions?: Record<string, unknown> }> }).lines || []).find(l => l.dimensions && Object.keys(l.dimensions).length);
  const labels = Object.fromEntries(Object.entries(labelled?.dimensions || {}).filter(([k, v]) => k !== 'location' && typeof v === 'string' && v));
  return {
    ...(customerId ? { customerId } : {}), ...(documentLineId ? { documentLineId } : {}), ...(orderLine !== undefined ? { documentLine: orderLine } : {}),
    ...(Object.keys(labels).length ? { labels: labels as Record<string, string> } : {}),
  };
}

function stockEffect(tx: LedgerEntry): { itemId: string; quantity: number; kind: 'sale' | 'return' } | null {
  const sale = cogsMove(tx);
  if (sale) return { itemId: sale.itemId, quantity: -sale.quantity, kind: 'sale' };
  const back = returnMove(tx);
  if (back) return { itemId: back.itemId, quantity: back.quantity, kind: 'return' };
  const meta = tx.metadata;
  if (meta?.type !== DELIVERY_RETURN_TYPE) return null;
  const quantity = Number(meta.quantity);
  if (typeof meta.inventoryItemId !== 'string' || !meta.inventoryItemId || !Number.isFinite(quantity) || quantity <= 0) {
    throw new LedgerPostingError(400, 'Goods coming back after a delivery need the item and a positive quantity.');
  }
  return { itemId: meta.inventoryItemId, quantity, kind: 'return' };
}

export interface PreparedStockMoves {
  apply: () => void;
  warnings: string[];
}

async function checkReturns(db: Firestore, t: DbTransaction, workspaceId: string, entries: LedgerEntry[]): Promise<void> {
  const invoices = new Set(entries.map(e => returnMove(e)?.invoiceId).filter((x): x is string => Boolean(x)));
  for (const invoiceId of invoices) {
    const stored = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.invoiceId', '==', invoiceId))).docs
      .map(d => ({ ...d.data(), id: d.id }) as Transaction);
    const storedIds = stored.map(e => e.id);
    const reversals: Transaction[] = [];
    for (let i = 0; i < storedIds.length; i += 200) {
      const snap = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.reversesTxId', 'in', storedIds.slice(i, i + 200)));
      reversals.push(...snap.docs.map(d => ({ ...d.data(), id: d.id }) as Transaction));
    }
    const all = [...stored, ...entries.filter(e => e.metadata?.invoiceId === invoiceId) as unknown as Transaction[]];
    const reversed = new Set([...all, ...reversals, ...entries as unknown as Transaction[]].map(e => e.metadata?.reversesTxId).filter(Boolean));
    const live = all.filter(e => isPostable(e) && !e.metadata?.isReversal && !e.reversalEventId && !reversed.has(e.id));
    const lines = new Set(live.map(e => (e.metadata?.type === SALES_RETURN_TYPE ? String(e.metadata.returnForLineId) : '')).filter(Boolean));
    for (const lineId of lines) {
      const sold = live.filter(e => e.metadata?.type === INVOICE_COGS_TYPE && e.metadata?.cogsForLineId === lineId).reduce((s, e) => s + (Number(e.metadata?.quantity) || 0), 0);
      const back = live.filter(e => e.metadata?.type === SALES_RETURN_TYPE && e.metadata?.returnForLineId === lineId).reduce((s, e) => s + (Number(e.metadata?.quantity) || 0), 0);
      if (round6(back) > round6(sold)) {
        throw new LedgerPostingError(409, `Only ${sold} of that item were sold on this invoice line, and ${back} would have come back. Return at most what was sold.`);
      }
    }
  }
}

export async function prepareStockMoves(
  db: Firestore,
  t: DbTransaction,
  workspaceId: string,
  entries: LedgerEntry[],
  saving?: { invoiceId: string; fromOrder: boolean },
): Promise<PreparedStockMoves> {
  await stockMovesReady(db, t);
  const deltas = new Map<string, number>();
  const add = (itemId: string, delta: number) => deltas.set(itemId, round6((deltas.get(itemId) || 0) + delta));
  const pending: PendingMove[] = [];
  const reversalOf = new Map(entries.filter(e => typeof e.metadata?.reversesTxId === 'string').map(e => [String(e.metadata!.reversesTxId), e]));
  const reshipped = new Set<string>();
  const repostUndo: Array<{ entry: LedgerEntry; original: LedgerEntry }> = [];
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
    for (const line of billStockIn(original)) {
      add(line.itemId, -line.quantity);
      pending.push({ itemId: line.itemId, quantity: -line.quantity, kind: 'purchase-reversal', entry: reversalOf.get(target) || original, valueCents: -line.valueCents, ...actualValueField(line.actualValueCents, true), location: original.metadata?.locationId as string | undefined, line: line.line, source: original });
    }
    for (const line of vendorReturnOut(original)) {
      add(line.itemId, line.quantity);
      pending.push({ itemId: line.itemId, quantity: line.quantity, kind: 'purchase-return-reversal', entry: reversalOf.get(target) || original, valueCents: line.valueCents, ...actualValueField(line.actualValueCents), location: original.metadata?.locationId as string | undefined, line: line.line, source: original });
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
      pending.push({ itemId: line.itemId, quantity: -line.quantity, kind: 'purchase-return', entry: tx, valueCents: -line.valueCents, ...actualValueField(line.actualValueCents, true), location: tx.metadata?.locationId as string | undefined, line: line.line, source: tx });
    }
    for (const line of billStockIn(tx)) {
      add(line.itemId, line.quantity);
      pending.push({ itemId: line.itemId, quantity: line.quantity, kind: 'purchase', entry: tx, valueCents: line.valueCents, ...actualValueField(line.actualValueCents), location: tx.metadata?.locationId as string | undefined, line: line.line, source: tx });
    }
    const effect = stockEffect(tx);
    if (!effect) continue;
    add(effect.itemId, effect.quantity);
    pending.push({ itemId: effect.itemId, quantity: effect.quantity, kind: effect.kind, entry: tx, valueCents: Math.sign(effect.quantity) * Math.abs(Number(tx.totalAmountCents) || 0), location: tx.metadata?.locationId as string | undefined, source: tx });
  }
  await checkReturns(db, t, workspaceId, entries);

  const targets: string[] = [];
  for (const tx of entries) {
    const target = tx.metadata?.reversesTxId;
    if (target === undefined || target === null) continue;
    if (typeof target !== 'string' || !target) throw new LedgerPostingError(400, 'reversesTxId must be a transaction id.');
    if (targets.includes(target)) throw new LedgerPostingError(409, `Transaction ${target} is reversed twice in this request.`);
    targets.push(target);
  }
  if (targets.length > 0) {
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

  for (const u of repostUndo) {
    if (!targets.includes(String(u.original.metadata?.correctsTxId || ''))) {
      throw new LedgerPostingError(409, `Entry ${u.original.id} corrects the cost of ${String(u.original.metadata?.itemName || 'an item')} after a backdated change; it is undone only with the entry it corrects (edit or void that document).`);
    }
  }
  const itemIds = Array.from(deltas.keys()).filter(id => deltas.get(id) !== 0);
  const warnings: string[] = [];
  const writes: { id: string; quantityAtHand: number; unitCostCents?: number; unitCostMicroCents?: number }[] = [];
  const moves: NewStockMove[] = [];
  const sellingInvoices = new Set(entries
    .filter(e => e.metadata?.type === INVOICE_COGS_TYPE && !reshipped.has(String(e.metadata?.invoiceId)))
    .map(e => String(e.metadata?.invoiceId)));
  const invoiceSale = sellingInvoices.size > 0;
  const workspace = invoiceSale || itemIds.some(id => (deltas.get(id) || 0) < 0)
    ? (await t.get(db.collection('workspaces').doc(workspaceId))).data()
    : undefined;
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
  const refuseBelowZero = itemIds.some(id => (deltas.get(id) || 0) < 0) && workspace?.refuseNegativeStock === true;
  if (itemIds.length > 0) {
    const items = await t.getAll(...itemIds.map(id => db.collection('inventory').doc(id)));
    for (const snap of items) {
      const item: DocumentData | undefined = snap.data();
      if (!snap.exists || !item) {
        warnings.push(`Inventory item ${snap.id} no longer exists; its stock was not changed.`);
        continue;
      }
      if (item.workspaceId !== workspaceId) throw new LedgerPostingError(403, 'Forbidden: inventory item belongs to another workspace.');
      const current = typeof item.quantityAtHand === 'number' ? item.quantityAtHand : 0;
      const delta = deltas.get(snap.id) || 0;
      const quantityAtHand = round6(current + delta);
      if (quantityAtHand < 0 && delta < 0 && refuseBelowZero) {
        throw new LedgerPostingError(409, `Only ${Math.max(0, current)} of ${item.name || snap.id} in stock, and this needs ${-delta}. Record the stock received first (Inventory → Adjust stock); an owner can allow selling below zero on Inventory.`);
      }
      if (quantityAtHand < 0) warnings.push(`Stock of ${item.name || snap.id} is now ${quantityAtHand} (below zero).`);
      let before = current;
      let cost = unitCostMicroCentsOf(item);
      let costChanged = false;
      const mine = pending.filter(x => x.itemId === snap.id);
      const undoFirst = (k: string) => k === 'purchase-reversal' || k === 'purchase-return-reversal';
      for (const p of [...mine.filter(x => undoFirst(x.kind)), ...mine.filter(x => !undoFirst(x.kind))]) {
        const after = round6(before + p.quantity);
        if (['purchase', 'purchase-reversal', 'purchase-return', 'purchase-return-reversal'].includes(p.kind) && after > 0) {
          cost = movingAverageCents(before, cost, (p.actualValueCents ?? p.valueCents) * 1_000_000, after);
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
          ...(typeof p.location === 'string' && p.location ? { locationId: p.location } : {}),
          ...sourceOf(p),
          uid: String(p.entry.uid || ''),
        });
        before = after;
      }
      writes.push({ id: snap.id, quantityAtHand, ...(costChanged ? { unitCostCents: Math.round(cost / 1_000_000), unitCostMicroCents: cost } : {}) });
    }
  }

  if (consignedPending.length > 0) {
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
    if (!snap.exists || snap.data()?.workspaceId !== workspaceId) continue;
    const onHand = writes.find(w => w.id === itemId)?.quantityAtHand ?? (Number(snap.data()?.quantityAtHand) || 0);
    const valueCents = -(Number(u.original.metadata?.stockValueCents) || 0);
    if (valueCents === 0) continue;
    moves.push({
      workspaceId, itemId, itemName: String(snap.data()?.name || ''), date: String(u.entry.date || '').slice(0, 10), kind: 'cost-repost',
      quantity: 0, quantityBefore: onHand, quantityAfter: onHand, unitCostCents: 0, valueCents, transactionId: u.entry.id,
      correctsTxId: String(u.original.metadata?.correctsTxId || ''), uid: String(u.entry.uid || ''),
    });
  }

  return {
    warnings,
    apply: () => {
      for (const w of writes) {
        t.update(db.collection('inventory').doc(w.id), { quantityAtHand: w.quantityAtHand, ...(w.unitCostCents !== undefined ? { unitCostCents: w.unitCostCents, ...(w.unitCostMicroCents !== undefined ? { unitCostMicroCents: w.unitCostMicroCents } : {}) } : {}), updatedAt: FieldValue.serverTimestamp() });
      }
      writeStockMoves(db, t, moves);
    },
  };
}
