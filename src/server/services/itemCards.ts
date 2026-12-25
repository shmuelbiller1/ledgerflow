import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { ownedStockMoves, type StockMove } from '../../lib/stockMoves';
import { costFields } from '../../lib/averageCost';
import { stockMovesReady } from './stockMoveService';

/**
 * The card of an item that was removed. A sold-out item may be removed while its sales and bills stay in the books;
 * when one of them is undone (or the item is used again) its stock moves, so the card comes back. Without that the
 * Inventory account would hold goods that no card shows.
 */
export interface RemovedCard {
  item: DocumentData;
  /** a copy was kept when it was removed (else this is what the stock history knows of it) */
  kept: boolean;
}

const keptId = (workspaceId: string, itemId: string) => `${workspaceId}_${itemId}`;
const keptCard = (db: Firestore, workspaceId: string, itemId: string) => db.collection('deletedItems').doc(keptId(workspaceId, itemId));

/** Until the migration of `deletedItems` is applied, removing an item and moving stock work as they did before it. */
async function cardsKept(db: Firestore, t?: DbTransaction): Promise<boolean> {
  const store = t ?? db;
  return typeof store.tablesExist === 'function' && store.tablesExist('deletedItems');
}

/** Removes a card and keeps a copy of it (call after all reads but this one's own). */
export async function removeItemCard(db: Firestore, t: DbTransaction, input: { workspaceId: string; itemId: string; actor: string; item: DocumentData }): Promise<void> {
  const keep = await cardsKept(db, t);
  t.delete(db.collection('inventory').doc(input.itemId));
  if (!keep) return;
  t.set(keptCard(db, input.workspaceId, input.itemId), {
    id: input.itemId, workspaceId: input.workspaceId, item: { ...input.item, id: input.itemId }, deletedAt: new Date().toISOString(), deletedBy: input.actor,
  });
}

/** What the stock history still knows of an item removed before its card was kept: its name and its last cost. */
async function fromHistory(db: Firestore, t: DbTransaction | undefined, workspaceId: string, itemId: string): Promise<DocumentData | undefined> {
  if (!await stockMovesReady(db, t)) return undefined;
  const query = db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('itemId', '==', itemId);
  const moves = ownedStockMoves((await (t ? t.get(query) : query.get())).docs.map(d => d.data() as StockMove))
    .sort((a, b) => {
      const seqA = String(a.seq || '');
      const seqB = String(b.seq || '');
      if (seqA !== seqB) return seqA < seqB ? -1 : 1;
      const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dateCmp !== 0) return dateCmp;
      const createdCmp = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      if (createdCmp !== 0) return createdCmp;
      const idA = String((a as { id?: unknown }).id || '');
      const idB = String((b as { id?: unknown }).id || '');
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    });
  const last = moves.at(-1);
  if (!last) return undefined;
  // Preserve exact micro-cents per unit across explicit micro costs, fractional/integer unit costs, and value-only moves.
  let unitCostMicroCents = 0;
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i] as StockMove & { unitCostMicroCents?: unknown; actualValueCents?: unknown };
    const micro = Number(m.unitCostMicroCents);
    if (Number.isFinite(micro) && micro > 0) {
      unitCostMicroCents = Math.round(micro);
      break;
    }
    const val = Number(m.actualValueCents);
    const qty = Number(m.quantity);
    if (Number.isFinite(val) && val > 0 && Number.isFinite(qty) && qty > 0 && val % qty !== 0) {
      unitCostMicroCents = Math.round((val * 1_000_000) / qty);
      break;
    }
    const unit = Number(m.unitCostCents);
    if (Number.isFinite(unit) && unit > 0) {
      unitCostMicroCents = Math.round(unit * 1_000_000);
      break;
    }
    if (Number.isFinite(val) && val > 0 && Number.isFinite(qty) && qty > 0) {
      unitCostMicroCents = Math.round((val * 1_000_000) / qty);
      break;
    }
  }
  return {
    id: itemId, workspaceId, uid: String(last.uid || ''), name: String(last.itemName || itemId), sku: '', unitPriceCents: 0, reorderPoint: 0,
    ...costFields(unitCostMicroCents), quantityAtHand: Number(last.quantityAfter) || 0, createdAt: new Date().toISOString(),
  };
}

/** The card of a removed item, as it was. */
export async function removedItemCard(db: Firestore, t: DbTransaction | undefined, workspaceId: string, itemId: string): Promise<RemovedCard | undefined> {
  if (await cardsKept(db, t)) {
    const ref = keptCard(db, workspaceId, itemId);
    const row = (await (t ? t.get(ref) : ref.get())).data();
    if (row?.workspaceId === workspaceId && row.item) return { item: row.item as DocumentData, kept: true };
  }
  const item = await fromHistory(db, t, workspaceId, itemId);
  return item && { item, kept: false };
}

/** Writes a removed card again, ahead of the change of its stock. */
export function putItemCardBack(db: Firestore, t: DbTransaction, workspaceId: string, itemId: string, card: RemovedCard): void {
  t.set(db.collection('inventory').doc(itemId), { ...card.item, id: itemId, workspaceId, updatedAt: new Date().toISOString() });
  if (card.kept) t.delete(keptCard(db, workspaceId, itemId));
}
