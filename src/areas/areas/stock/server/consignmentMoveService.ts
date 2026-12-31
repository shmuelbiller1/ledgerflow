/**
 * BF-05 phase 2: receiving supplier-owned consigned stock into a `'from-supplier'` location or
 * returning unsold consigned units back to the supplier. Writes a `stockMoves` row marked
 * `ownedBy: { vendorId }` (`valueCents: 0`), leaves `InventoryItem.quantityAtHand` untouched,
 * and posts zero GL entries.
 */
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { assertPeriodOpen } from '../../../server/db/firestore';
import { WORLDS_UNKNOWN } from '../../../lib/periodLock';
import type { DimensionNode } from '../../../types';
import type { StockMove } from '../../../lib/stockMoves';
import {
  consignorItemHoldings,
  isConsignorLocationNode,
  resolveLocationNode,
} from '../../../lib/consignmentStock';
import { stockMovesReady, writeStockMoves } from '../../../server/services/stockMoveService';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { StockAdjustmentError } from './stockAdjustmentService';

export interface ConsignmentMoveInput {
  workspaceId: string;
  uid: string;
  email?: string;
  direction: 'receive' | 'return';
  itemId: string;
  locationId: string;
  quantity: number;
  date: string;
  note?: string;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export async function prepareConsignmentMove(db: Firestore, input: ConsignmentMoveInput): Promise<void> {
  await assertPeriodOpen(db, input.workspaceId, input.date, input.uid, WORLDS_UNKNOWN);
  if (!(await stockMovesReady(db))) {
    throw new StockAdjustmentError(503, 'Consignment stock movements require the stock-moves database table.');
  }
}

export async function consignmentMoveInTransaction(
  db: Firestore,
  t: Transaction,
  input: ConsignmentMoveInput,
) {
  const itemSnap = await t.get(db.collection('inventory').doc(input.itemId));
  const item = itemSnap.exists ? itemSnap.data() : undefined;
  if (!item || item.workspaceId !== input.workspaceId) {
    throw new StockAdjustmentError(404, `Item ${input.itemId} not found`);
  }
  if (item.itemType === 'service') {
    throw new StockAdjustmentError(400, `Service item ${item.name || input.itemId} does not carry physical consignment stock.`);
  }

  const locSnap = await t.get(
    db.collection('dimensionNodes')
      .where('workspaceId', '==', input.workspaceId)
      .where('dimensionId', '==', 'location'),
  );
  const nodes = locSnap.docs.map(d => d.data() as unknown as DimensionNode);
  const locNode = resolveLocationNode(input.locationId, nodes);
  if (!locNode || locNode.status === 'archived' || !isConsignorLocationNode(locNode)) {
    throw new StockAdjustmentError(
      400,
      `Location ${input.locationId} is not an active supplier consignment location (mark it as held from a supplier first).`,
    );
  }

  const vendorId = locNode.consignment.vendorId;
  // A location's saved mark is not continuing authority over its supplier.
  // Re-read with the same transaction so stale/imported marks cannot write
  // stock ownership against a missing supplier or one in another workspace.
  const vendor = await t.get(db.collection('vendors').doc(vendorId));
  if (!vendor.exists || vendor.data()?.workspaceId !== input.workspaceId) {
    throw new StockAdjustmentError(404, 'Choose an existing supplier in this workspace for the consignor location.');
  }
  const history = (
    await t.get(
      db.collection('stockMoves')
        .where('workspaceId', '==', input.workspaceId)
        .where('itemId', '==', input.itemId),
    )
  ).docs.map(d => d.data() as StockMove);

  const before = consignorItemHoldings(locNode.id, input.itemId, history, nodes, vendorId);
  const signedQty = input.direction === 'receive' ? input.quantity : -input.quantity;
  if (input.direction === 'return' && input.quantity > before) {
    throw new StockAdjustmentError(
      409,
      `Cannot return ${input.quantity} unit(s) of ${item.name || input.itemId} from ${locNode.description || locNode.id}: only ${before} consigned unit(s) on hand.`,
    );
  }
  const after = round6(before + signedQty);

  writeStockMoves(db, t, [
    {
      workspaceId: input.workspaceId,
      itemId: input.itemId,
      itemName: String(item.name || ''),
      date: input.date,
      kind: input.direction === 'receive' ? 'consignment-in' : 'consignment-return',
      quantity: signedQty,
      quantityBefore: before,
      quantityAfter: after,
      unitCostCents: 0,
      valueCents: 0,
      transactionId: null,
      documentType: 'consignment',
      locationId: locNode.id,
      vendorId,
      ownedBy: { vendorId },
      ...(input.note ? { purpose: input.note.trim() } : {}),
      uid: input.uid,
    },
  ]);

  await writeServerAuditLog(
    {
      workspaceId: input.workspaceId,
      uid: input.uid,
      email: input.email,
      action: input.direction === 'receive' ? 'CONSIGNMENT_RECEIVED' : 'CONSIGNMENT_RETURNED',
      entityType: 'inventory',
      entityId: input.itemId,
      details: {
        description: `${input.direction === 'receive' ? 'Received' : 'Returned'} ${input.quantity} consigned unit(s) of ${item.name || input.itemId} at ${locNode.description || locNode.id}`,
        locationId: locNode.id,
        vendorId,
        quantity: input.quantity,
      },
    },
    { db, tx: t },
  );

  return {
    direction: input.direction,
    itemId: input.itemId,
    locationId: locNode.id,
    vendorId,
    quantity: input.quantity,
    consignedOnHandAfter: after,
  };
}
