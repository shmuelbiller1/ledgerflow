import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removedItemCard } from '../areas/stock/server/itemCards';
import type { Firestore } from '../server/db/firestore';

function cardFrom(moves: Array<Record<string, unknown>>) {
  const query = {
    where() { return query; },
    get: async () => ({ docs: moves.map(move => ({ data: () => move })) }),
  };
  const missingDoc = { get: async () => ({ exists: false, data: () => undefined }) };
  const db = {
    sandboxId: 'ws-1',
    tablesExist: async (table: string) => table === 'stockMoves',
    collection: (name: string) => name === 'stockMoves' ? query : { doc: () => missingDoc },
  } as unknown as Firestore;
  return removedItemCard(db, undefined, 'ws-1', 'item-1');
}

const moves = [
  {
    id: 'move-b', workspaceId: 'ws-1', itemId: 'item-1', itemName: 'Lamp',
    seq: '2026-12-27T00:00:00.000Z#00000', createdAt: '2026-12-27T00:00:00.000Z', dbSeq: 1,
    date: '2026-12-27', kind: 'purchase', quantity: 1, quantityBefore: 0, quantityAfter: 2,
    unitCostCents: 2000, valueCents: 4000, uid: 'u1',
  },
  {
    id: 'move-a', workspaceId: 'ws-1', itemId: 'item-1', itemName: 'Lamp',
    seq: '2026-12-27T00:00:00.000Z#00000', createdAt: '2026-12-27T00:00:00.000Z', dbSeq: 2,
    date: '2026-12-27', kind: 'purchase', quantity: 1, quantityBefore: 2, quantityAfter: 3,
    unitCostCents: 1500, valueCents: 3000, uid: 'u1',
  },
];

for (const [label, rows] of [['as stored', moves], ['in the opposite order', [...moves].reverse()]] as const) {
  test(`BUG-08: a removed item card orders a seq tie by dbSeq, then id (${label})`, async () => {
    const card = await cardFrom(rows);
    assert.equal(card?.kept, false);
    assert.equal(card?.item.quantityAtHand, 3, 'dbSeq picks the later move even though its id sorts first');
    assert.equal(card?.item.unitCostCents, 1500, 'the last move supplies the cost');
  });
}
