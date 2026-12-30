/**
 * Deliveries (BF-08 step 2, src/lib/deliveries.ts): in a workspace where stock leaves with
 * deliveries, delivering items from an order lowers their stock and books the cost of the units
 * that left, in one database transaction. One cost entry per order line ('delivery-cogs-auto', DR
 * Cost of Goods Sold, CR Inventory at the item's cost), with ids made from the delivery id, so a
 * retried request finds its entries and changes nothing. Never more than is left to deliver of a
 * line. Undoing a delivery reverses its entries and puts the units back (cogsStockService.ts moves
 * the stock both ways and keeps the history). Owners, accountants and bookkeepers; audited.
 *
 * The setting itself (`goodsLeaveWith`) is the owner's, on Inventory. Going back to "the invoice
 * ships the goods" is refused while an order is part-way (delivered but not fully invoiced, or the
 * other way round), so no unit leaves twice or never.
 */
import { removedItemCard } from '../../areas/stock/server/itemCards';
import { workspaceIn } from '../db/oneSaving';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { FieldValue } from '../db/firestore';
import { ledgerCreate, ledgerMark } from './ledgerDoor';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { assertPeriodOpen, validateWorkspaceAccounts } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { WORLDS_UNKNOWN, workspaceRole } from '../../lib/periodLock';
import { isPostable } from '../../lib/txFilters';
import { isOrder, orderProgress } from '../../lib/salesOrders';
import { DELIVERY_COGS_TYPE, DELIVERY_RETURN_TYPE, deliveredByLine, deliveredUnitCost, deliveryEntryId, deliveryLines, deliveryProblem, goodsLeaveWith, invoiceDeliveryLines, invoiceDeliveryProblem, liveDeliveryEntries, newDeliveryId, orderDeliveries, returnProblem, type GoodsLeaveWith } from '../../lib/deliveries';
import { INVOICE_COGS_TYPE, planInvoiceCogs } from '../../services/invoiceCogs';
import { findAccount } from '../../services/ledgerPost/postingCore';
import { resolveAccountRole } from '../../lib/accountUtils';
import type { Estimate, InventoryItem, Invoice, Transaction } from '../../types';
import { prepareStockMoves } from './cogsStockService';
import { averageAfter, unitCostMicroCentsOf, valueOfUnits } from '../../lib/averageCost';
import { validStandardCost } from '../../lib/standardCostSettings';
import { resolveLocationNode } from '../../lib/consignmentStock';
import { isConsignorLocationNode } from '../../lib/consignmentSettlement';

/** M-21 step 2: the standard to relieve stock at on a delivery, or null to use the item's actual cost. */
function ctx_workspace_standard(workspace: Record<string, unknown> | undefined, item: Record<string, unknown> | undefined): number | null {
  const sc = workspace?.standardCosting as { enabled?: boolean } | undefined;
  if (!sc?.enabled) return null;
  return validStandardCost(item?.standardCostCents);
}
import { writeServerAuditLog } from './auditLogService';

/** The books' currency, or a refusal: a delivery's cost entry is kept in it, so there is no dollar default. */
function bookCurrency(workspace: DocumentData | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new DeliveryError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class DeliveryError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'DeliveryError';
  }
}

const DELIVERY_ROLES = ['owner', 'accountant', 'bookkeeper'];

export interface DeliveryInput {
  workspaceId: string;
  uid: string;
  email?: string;
  orderId: string;
  deliveryId: string;
  date: string;
  lines: Array<{ position: number; quantity: number }>;
  inventoryAccountId: string;
  cogsAccountId: string;
  /** W-01: where the units leave from (a Location label value) */
  locationId?: string;
  note?: string;
}

/** The order's delivery entries and their reversals. */
const orderEntries = async (db: Firestore, t: DbTransaction, workspaceId: string, orderId: string) => {
  const mine = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.orderId', '==', orderId))).docs
    .map(d => ({ ...d.data(), id: d.id }) as Transaction);
  const ids = mine.map(e => e.id);
  const reversals: Transaction[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const snap = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.reversesTxId', 'in', ids.slice(i, i + 200)));
    reversals.push(...snap.docs.map(d => ({ ...d.data(), id: d.id }) as Transaction));
  }
  return [...mine, ...reversals];
};

export interface DeliveryAccounts {
  inventoryAcc: { id: string; name: string };
  cogsAcc: { id: string; name: string };
}

/**
 * The checks and account reads ahead of either write (read-only): the period is open and both
 * accounts belong to this workspace and are different accounts.
 */
async function prepareDeliveryAccounts(
  db: Firestore,
  input: { workspaceId: string; uid: string; date: string; inventoryAccountId: string; cogsAccountId: string },
): Promise<DeliveryAccounts> {
  await assertPeriodOpen(db, input.workspaceId, input.date, input.uid, WORLDS_UNKNOWN);
  const accounts = await validateWorkspaceAccounts(db, input.workspaceId, [input.inventoryAccountId, input.cogsAccountId]);
  const inventoryAcc = accounts.get(input.inventoryAccountId);
  const cogsAcc = accounts.get(input.cogsAccountId);
  if (!inventoryAcc || !cogsAcc || input.inventoryAccountId === input.cogsAccountId) throw new DeliveryError(400, 'Choose the Inventory and Cost of Goods Sold accounts of this workspace');
  // DL-01: the accounts must be the right kind — stock leaves Inventory (an asset) and the cost
  // lands in Cost of Goods Sold (an expense)
  if (inventoryAcc.type !== 'asset') throw new DeliveryError(400, `The Inventory account ${inventoryAcc.name} must be an asset account`);
  if (cogsAcc.type !== 'expense' && cogsAcc.type !== 'cost_of_goods') throw new DeliveryError(400, `The Cost of Goods Sold account ${cogsAcc.name} must be an expense or cost_of_goods account`);
  return { inventoryAcc: { id: inventoryAcc.id, name: inventoryAcc.name }, cogsAcc: { id: cogsAcc.id, name: cogsAcc.name } };
}

/**
 * The end of both delivery writes: the units move, the entries are created, and the delivery is
 * audited in the same transaction.
 */
async function commitDeliveryEntries(
  db: Firestore,
  t: DbTransaction,
  posted: Transaction[],
  audit: { workspaceId: string; uid: string; email?: string; action: string; entityId: string; description: string },
): Promise<{ warnings: string[] }> {
  const stock = await prepareStockMoves(db, t, audit.workspaceId, posted as unknown as Parameters<typeof prepareStockMoves>[3]);
  stock.apply();
  for (const tx of posted) ledgerCreate(t, db.collection('transactions').doc(tx.id), { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  await writeServerAuditLog({
    workspaceId: audit.workspaceId, uid: audit.uid, email: audit.email, action: audit.action, entityType: 'estimates', entityId: audit.entityId,
    details: { description: audit.description },
  }, { db, tx: t });
  return { warnings: stock.warnings };
}

/** The checks and account reads ahead of the write (read-only). */
export function prepareDeliverOrder(db: Firestore, input: DeliveryInput): Promise<DeliveryAccounts> {
  return prepareDeliveryAccounts(db, input);
}

export async function deliverOrder(db: Firestore, input: DeliveryInput) {
  const prepared = await prepareDeliverOrder(db, input);
  return db.runTransaction(t => deliverOrderInTransaction(db, t, input, prepared));
}

/** The entries a repeated request already made. Entries of another order or company under that id are refused: its goods have not moved (BUG-09). */
async function repeatedEntryIds(db: Firestore, t: DbTransaction, ids: string[], input: { workspaceId: string; orderId: string }, type: string): Promise<string[]> {
  const found = ids.length ? (await t.getAll(...ids.map(id => db.collection('transactions').doc(id)))).filter(s => s.exists) : [];
  for (const entry of found) {
    const { workspaceId, metadata } = entry.data() as Transaction;
    if (workspaceId !== input.workspaceId || metadata?.orderId !== input.orderId || metadata?.type !== type) {
      throw new DeliveryError(409, 'This id was already used for another order. Try again with a new one.');
    }
  }
  return found.map(s => s.id);
}

/** The write, inside a transaction the caller owns. */
export async function deliverOrderInTransaction(db: Firestore, t: DbTransaction, input: DeliveryInput, prepared: DeliveryAccounts) {
  const { inventoryAcc, cogsAcc } = prepared;
  {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new DeliveryError(404, 'Workspace not found');
    if (!DELIVERY_ROLES.includes(workspaceRole(workspace, input.uid))) throw new DeliveryError(403, 'Only owners, accountants and bookkeepers deliver goods');
    if (goodsLeaveWith(workspace) !== 'delivery') throw new DeliveryError(409, 'In this workspace the invoice ships the goods. An owner can choose deliveries on Inventory.');
    if (input.locationId) {
      const locationRows = await t.get(db.collection('dimensionNodes').where('workspaceId', '==', input.workspaceId).where('dimensionId', '==', 'location'));
      const locationNodes = locationRows.docs.map(row => ({ ...row.data(), id: row.id })) as import('../../types').DimensionNode[];
      const resolved = resolveLocationNode(input.locationId, locationNodes);
      if (resolved && isConsignorLocationNode(resolved)) {
        throw new DeliveryError(400, 'Supplier-owned consignment stock cannot be delivered as business inventory.');
      }
    }
    const orderSnap = await t.get(db.collection('estimates').doc(input.orderId));
    const order = orderSnap.exists ? ({ ...orderSnap.data(), id: orderSnap.id } as Estimate) : null;
    if (!order || order.workspaceId !== input.workspaceId) throw new DeliveryError(404, 'Order not found');
    if (!isOrder(order)) throw new DeliveryError(409, 'Deliver from an order: the customer has not accepted this quote yet');

    // a retried request: its entries are there, nothing more to do
    const sending = input.lines.filter(l => l.quantity > 0);
    const ids = sending.map(l => deliveryEntryId(input.deliveryId, l.position));
    const already = await repeatedEntryIds(db, t, ids, input, DELIVERY_COGS_TYPE);
    if (already.length > 0) return { deliveryId: input.deliveryId, transactionIds: already, warnings: [] as string[], repeated: true };

    const entries = await orderEntries(db, t, input.workspaceId, input.orderId);
    const lines = deliveryLines(order, deliveredByLine(entries, input.orderId));
    const problem = deliveryProblem(lines, input.lines);
    if (problem) throw new DeliveryError(400, problem);

    const items = await t.getAll(...sending.map(l => db.collection('inventory').doc(lines.find(x => x.position === l.position)!.itemId)));
    const createdAt = new Date().toISOString();
    const left = new Map<string, { quantity: number; micro: number }>();
    const posted: Transaction[] = [];
    for (const [n, l] of sending.entries()) {
      const line = lines.find(x => x.position === l.position)!;
      // a card removed since the order was made comes back with its stock (itemCards.ts)
      const item = items[n].exists ? items[n].data() : (await removedItemCard(db, t, input.workspaceId, line.itemId))?.item;
      if (!item || item.workspaceId !== input.workspaceId) throw new DeliveryError(404, `${line.description || 'An item'} is not in this workspace's stock`);
      // M-21 step 2: with standard-cost posting on, stock is carried at the standard, so the delivery
      // relieves it at the standard (the receipt's actual cost stays the item's cost basis)
      const standard = ctx_workspace_standard(workspace, item);
      // an item on two lines of the order: the second one leaves at what the first one left
      const now = left.get(line.itemId) || { quantity: Number(item.quantityAtHand) || 0, micro: unitCostMicroCentsOf(item) };
      const costCents = standard !== null ? Math.round(l.quantity * standard) : valueOfUnits(l.quantity, now.micro);
      if (standard === null) left.set(line.itemId, { quantity: now.quantity - l.quantity, micro: averageAfter(now.quantity, now.micro, -l.quantity, -costCents) });
      if (costCents <= 0) throw new DeliveryError(400, `${item.name || line.description} has no cost: set its unit cost on Inventory first`);
      const name = String(item.name || line.description || 'item');
      posted.push(await TransactionValidator.validateAndPrepare({
        id: deliveryEntryId(input.deliveryId, l.position),
        workspaceId: input.workspaceId,
        uid: input.uid,
        date: input.date,
        description: `Delivered: ${name} × ${l.quantity} (order ${order.number || order.id})`,
        totalAmountCents: costCents,
        currency: bookCurrency(workspace),
        exchangeRate: 1,
        status: 'completed',
        type: 'actual',
        createdAt,
        metadata: {
          type: DELIVERY_COGS_TYPE, orderId: order.id, orderLine: l.position, deliveryId: input.deliveryId,
          customerId: order.customerId || null, inventoryItemId: line.itemId, quantity: l.quantity,
          // M-21 step 2: when the delivery relieved stock at the standard, mark the entry so the cost
          // replay leaves it alone (it carries COGS at the standard, not the moving average)
          ...(standard !== null ? { standard: true } : {}),
          ...(input.locationId ? { locationId: input.locationId } : {}), ...(input.note ? { note: input.note } : {}),
        },
        lines: [
          { accountId: cogsAcc.id, accountName: cogsAcc.name, amountCents: costCents, debitCents: costCents, creditCents: 0, description: `Cost of ${name}`, ...(input.locationId ? { dimensions: { location: input.locationId } } : {}) },
          // DL-01: the Inventory credit carries the same location label as the COGS debit, so
          // Balance Sheet by Location stays balanced within the location
          { accountId: inventoryAcc.id, accountName: inventoryAcc.name, amountCents: -costCents, debitCents: 0, creditCents: costCents, description: `Inventory out: ${name}`, ...(input.locationId ? { dimensions: { location: input.locationId } } : {}) },
        ],
      } as unknown as Transaction, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t));
    }
    const { warnings } = await commitDeliveryEntries(db, t, posted, {
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'GOODS_DELIVERED', entityId: order.id,
      description: `Delivered from order ${order.number || order.id}: ${sending.map(l => `${lines.find(x => x.position === l.position)!.description || 'item'} × ${l.quantity}`).join(', ')}`,
    });
    return { deliveryId: input.deliveryId, transactionIds: posted.map(tx => tx.id), warnings, repeated: false };
  }
}

/** Undo a delivery: its entries are reversed (dated like the delivery while that month is open) and the units come back. */
export interface UndoDeliveryInput { workspaceId: string; uid: string; email?: string; orderId: string; deliveryId: string; date: string }

export async function prepareUndoDelivery(db: Firestore, input: UndoDeliveryInput): Promise<void> {
  await assertPeriodOpen(db, input.workspaceId, input.date, input.uid, WORLDS_UNKNOWN);
}

export async function undoDelivery(db: Firestore, input: UndoDeliveryInput) {
  await prepareUndoDelivery(db, input);
  return db.runTransaction(t => undoDeliveryInTransaction(db, t, input));
}

/** The write, inside a transaction the caller owns. */
export async function undoDeliveryInTransaction(db: Firestore, t: DbTransaction, input: UndoDeliveryInput) {
  {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new DeliveryError(404, 'Workspace not found');
    if (!DELIVERY_ROLES.includes(workspaceRole(workspace, input.uid))) throw new DeliveryError(403, 'Only owners, accountants and bookkeepers undo deliveries');
    const entries = await orderEntries(db, t, input.workspaceId, input.orderId);
    const delivery = orderDeliveries(entries, input.orderId).find(d => d.deliveryId === input.deliveryId);
    if (!delivery) throw new DeliveryError(404, 'That delivery is not on this order, or it was undone already');
    // DL-01: a reversal cannot be dated earlier than the delivery it reverses
    if (String(input.date) < String(delivery.date)) {
      throw new DeliveryError(400, `A delivery undone on ${input.date} cannot be dated before the delivery it reverses (${delivery.date})`);
    }
    // goods already came back from this order: undoing a whole delivery would put them back twice
    if (liveDeliveryEntries(entries, input.orderId, DELIVERY_RETURN_TYPE).length > 0) {
      throw new DeliveryError(409, 'Goods from this order already came back, so a delivery can no longer be undone whole: record what else came back instead.');
    }
    const originals = delivery.lines.map(l => entries.find(e => e.id === l.entryId)!);
    const now = new Date().toISOString();
    const reversals: Transaction[] = [];
    for (const original of originals) {
      reversals.push(await TransactionValidator.validateAndPrepare({
        id: `${original.id}_undo`,
        workspaceId: input.workspaceId,
        uid: input.uid,
        date: input.date,
        description: `Delivery undone: ${original.description || ''}`.trim(),
        totalAmountCents: original.totalAmountCents,
        currency: original.currency,
        exchangeRate: 1,
        status: 'completed',
        type: 'actual',
        createdAt: now,
        metadata: { isReversal: true, reversesTxId: original.id, orderId: input.orderId, deliveryId: input.deliveryId },
        lines: (original.lines || []).map(l => ({ ...l, amountCents: -l.amountCents, debitCents: l.creditCents || 0, creditCents: l.debitCents || 0 })),
      } as unknown as Transaction, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t));
    }
    const stock = await prepareStockMoves(db, t, input.workspaceId, reversals as unknown as Parameters<typeof prepareStockMoves>[3]);
    stock.apply();
    for (const tx of reversals) ledgerCreate(t, db.collection('transactions').doc(tx.id), { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    for (const original of originals) ledgerMark(t, db.collection('transactions').doc(original.id), { reversalEventId: `${original.id}_undo`, updatedAt: FieldValue.serverTimestamp() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'DELIVERY_UNDONE', entityType: 'estimates', entityId: input.orderId,
      details: { description: `Delivery of ${delivery.date} undone: ${delivery.lines.map(l => `× ${l.quantity}`).join(', ')}` },
    }, { db, tx: t });
    return { deliveryId: input.deliveryId, reversed: reversals.map(r => r.id) };
  }
}

/**
 * Goods that came back after a delivery (BF-08): stock comes back in and the cost of goods sold is
 * taken back at what the deliveries of that line booked, never more than was delivered and kept.
 * One entry per order line ('delivery-return-auto'), ids from the return id: a retry changes
 * nothing. The money owed back to the customer is a credit note, made apart.
 */
export interface ReturnDeliveredInput {
  workspaceId: string; uid: string; email?: string; orderId: string; returnId: string; date: string;
  lines: Array<{ position: number; quantity: number }>; inventoryAccountId: string; cogsAccountId: string; note?: string;
}

/** The checks and account reads ahead of the write (read-only). */
export function prepareReturnDelivered(db: Firestore, input: ReturnDeliveredInput): Promise<DeliveryAccounts> {
  return prepareDeliveryAccounts(db, input);
}

export async function returnDelivered(db: Firestore, input: ReturnDeliveredInput) {
  const prepared = await prepareReturnDelivered(db, input);
  return db.runTransaction(t => returnDeliveredInTransaction(db, t, input, prepared));
}

/**
 * M-21 step 2: the refusal for a delivery return whose restoring value does not match the item's current
 * standard. Under standard-cost posting the deliveries relieved stock at the standard, so restoring the
 * units at the delivery's booked cost leaves Inventory out of step when the standard has since changed —
 * a one-cent allowance covers the delivery's own rounding of fractional quantities.
 */
export function deliveryReturnStandardProblem(
  standardCosting: { enabled?: boolean } | undefined,
  standardCostCents: unknown,
  quantity: number,
  costCents: number,
  name: string
): string | null {
  if (!standardCosting?.enabled) return null;
  const standard = validStandardCost(standardCostCents);
  if (standard === null) return null;
  if (Math.abs(Math.round(quantity * standard) - costCents) > 1) {
    return `The standard cost of ${name} changed since it was delivered, so returning it at the delivery's cost would leave Inventory out of step with the standard. Revalue the stock or turn standard-cost posting off before recording this return.`;
  }
  return null;
}

/** The write, inside a transaction the caller owns. */
export async function returnDeliveredInTransaction(db: Firestore, t: DbTransaction, input: ReturnDeliveredInput, prepared: DeliveryAccounts) {
  const { inventoryAcc, cogsAcc } = prepared;
  {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new DeliveryError(404, 'Workspace not found');
    if (!DELIVERY_ROLES.includes(workspaceRole(workspace, input.uid))) throw new DeliveryError(403, 'Only owners, accountants and bookkeepers record goods coming back');
    const orderSnap = await t.get(db.collection('estimates').doc(input.orderId));
    const order = orderSnap.exists ? ({ ...orderSnap.data(), id: orderSnap.id } as Estimate) : null;
    if (!order || order.workspaceId !== input.workspaceId) throw new DeliveryError(404, 'Order not found');

    const sending = input.lines.filter(l => l.quantity > 0);
    const ids = sending.map(l => `${input.returnId}_${l.position}`);
    const already = await repeatedEntryIds(db, t, ids, input, DELIVERY_RETURN_TYPE);
    if (already.length > 0) return { returnId: input.returnId, transactionIds: already, repeated: true };

    const entries = await orderEntries(db, t, input.workspaceId, input.orderId);
    const lines = deliveryLines(order, deliveredByLine(entries, input.orderId));
    const problem = returnProblem(lines, input.lines);
    if (problem) throw new DeliveryError(400, problem);
    const unitCost = deliveredUnitCost(entries, input.orderId);
    const now = new Date().toISOString();
    // M-21 step 2: under standard-cost posting the deliveries relieve stock at the standard, so a return
    // restoring the units at the delivery's booked cost would leave Inventory out of step when the item's
    // standard has since changed. Check the restoring value against the current standard before posting.
    const itemIds = Array.from(new Set(sending.map(l => lines.find(x => x.position === l.position)!.itemId)));
    const itemDocs = itemIds.length ? (await t.getAll(...itemIds.map(id => db.collection('inventory').doc(id)))).filter(snap => snap.exists) : [];
    const itemsById = new Map(itemDocs.map(snap => [snap.id, snap.data() as InventoryItem]));
    const standardCosting = workspace.standardCosting as { enabled?: boolean } | undefined;
    const posted: Transaction[] = [];
    for (const l of sending) {
      const line = lines.find(x => x.position === l.position)!;
      const costCents = Math.round(l.quantity * (unitCost.get(l.position) || 0));
      if (costCents <= 0) throw new DeliveryError(400, `${line.description || 'An item'}: its delivery booked no cost to take back`);
      const problem = deliveryReturnStandardProblem(standardCosting, (itemsById.get(line.itemId) as { standardCostCents?: unknown } | undefined)?.standardCostCents, l.quantity, costCents, line.description || 'the item');
      if (problem) throw new DeliveryError(409, problem);
      const name = line.description || 'item';
      posted.push(await TransactionValidator.validateAndPrepare({
        id: `${input.returnId}_${l.position}`, workspaceId: input.workspaceId, uid: input.uid, date: input.date,
        description: `Came back: ${name} × ${l.quantity} (order ${order.number || order.id})`,
        totalAmountCents: costCents, currency: bookCurrency(workspace), exchangeRate: 1, status: 'completed', type: 'actual', createdAt: now,
        metadata: {
          type: DELIVERY_RETURN_TYPE, orderId: order.id, orderLine: l.position, returnId: input.returnId, deliveryId: input.returnId,
          customerId: order.customerId || null, inventoryItemId: line.itemId, quantity: l.quantity, ...(input.note ? { note: input.note } : {}),
        },
        lines: [
          { accountId: inventoryAcc.id, accountName: inventoryAcc.name, amountCents: costCents, debitCents: costCents, creditCents: 0, description: `Inventory back: ${name}` },
          { accountId: cogsAcc.id, accountName: cogsAcc.name, amountCents: -costCents, debitCents: 0, creditCents: costCents, description: `Cost of ${name} taken back` },
        ],
      } as unknown as Transaction, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t));
    }
    await commitDeliveryEntries(db, t, posted, {
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'GOODS_RETURNED', entityId: order.id,
      description: `Came back from order ${order.number || order.id}: ${sending.map(l => `${lines.find(x => x.position === l.position)!.description || 'item'} × ${l.quantity}`).join(', ')}`,
    });
    return { returnId: input.returnId, transactionIds: posted.map(tx => tx.id), repeated: false };
  }
}

/**
 * F-20: deliver the stock lines of an invoice when the workspace delivers as a separate step.
 * The same invoice-cogs-auto entries the invoice would have posted ship the goods: DR Cost of
 * Goods Sold, CR Inventory at the item's average cost.
 */
export interface InvoiceDeliveryInput {
  workspaceId: string;
  uid: string;
  email?: string;
  invoiceId: string;
  deliveryId?: string;
  date?: string;
  lines?: Array<{ position: number; quantity: number }>;
  inventoryAccountId?: string;
  cogsAccountId?: string;
  locationId?: string;
  note?: string;
}

export interface InvoiceDeliveryPrepared {
  date: string;
  deliveryId: string;
}

/** The checks ahead of the write (read-only): the period is open and the delivery id is known. */
export async function prepareDeliverInvoice(db: Firestore, input: InvoiceDeliveryInput): Promise<InvoiceDeliveryPrepared> {
  const date = input.date || new Date().toISOString().slice(0, 10);
  await assertPeriodOpen(db, input.workspaceId, date, input.uid, WORLDS_UNKNOWN);
  return { date, deliveryId: input.deliveryId || newDeliveryId() };
}

export async function deliverInvoice(db: Firestore, input: InvoiceDeliveryInput) {
  const prepared = await prepareDeliverInvoice(db, input);
  return db.runTransaction(t => deliverInvoiceInTransaction(db, t, input, prepared));
}

/** The invoice's cost-of-goods entries and their reversals. */
const invoiceEntries = async (db: Firestore, t: DbTransaction, workspaceId: string, invoiceId: string) => {
  const mine = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.invoiceId', '==', invoiceId))).docs
    .map(d => ({ ...d.data(), id: d.id }) as Transaction);
  const ids = mine.map(e => e.id);
  const reversals: Transaction[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const snap = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.reversesTxId', 'in', ids.slice(i, i + 200)));
    reversals.push(...snap.docs.map(d => ({ ...d.data(), id: d.id }) as Transaction));
  }
  return [...mine, ...reversals];
};

/** The write, inside a transaction the caller owns. */
export async function deliverInvoiceInTransaction(db: Firestore, t: DbTransaction, input: InvoiceDeliveryInput, prepared: InvoiceDeliveryPrepared) {
  const { date, deliveryId } = prepared;
  const workspace = await workspaceIn(db, t, input.workspaceId);
  if (!workspace) throw new DeliveryError(404, 'Workspace not found');
  if (!DELIVERY_ROLES.includes(workspaceRole(workspace, input.uid))) throw new DeliveryError(403, 'Only owners, accountants and bookkeepers deliver goods');
  if (goodsLeaveWith(workspace) !== 'delivery') throw new DeliveryError(409, 'In this workspace the invoice ships the goods. Choose the separate Deliver step on the business settings screen first.');
  const invoiceSnap = await t.get(db.collection('invoices').doc(input.invoiceId));
  const invoice = invoiceSnap.exists ? ({ ...invoiceSnap.data(), id: invoiceSnap.id } as Invoice) : null;
  if (!invoice || invoice.workspaceId !== input.workspaceId) throw new DeliveryError(404, 'Invoice not found');
  if (['draft', 'rejected', 'void', 'cancelled'].includes(String(invoice.status || ''))) throw new DeliveryError(409, 'Only a posted invoice can deliver its stock');
  if (invoice.metadata?.convertedFromEstimateId) throw new DeliveryError(409, 'This invoice came from an order: deliver its goods from the order.');

  const entries = await invoiceEntries(db, t, input.workspaceId, input.invoiceId);
  const lines = invoiceDeliveryLines(invoice, entries);
  const repeatPositions = input.lines ? input.lines.filter(l => l.quantity > 0).map(l => l.position) : lines.map(l => l.position);
  const repeatIds = repeatPositions.map(position => deliveryEntryId(deliveryId, position));
  const existingRepeats = repeatIds.length ? (await t.getAll(...repeatIds.map(id => db.collection('transactions').doc(id)))).filter(s => s.exists) : [];
  if (existingRepeats.length > 0) {
    for (const snap of existingRepeats) {
      const data = snap.data() as Transaction;
      if (data.workspaceId !== input.workspaceId || data.metadata?.invoiceId !== input.invoiceId || data.metadata?.type !== INVOICE_COGS_TYPE) {
        throw new DeliveryError(409, 'This id was already used for another invoice. Try again with a new one.');
      }
    }
    return { deliveryId, transactionIds: existingRepeats.map(s => s.id), warnings: [] as string[], repeated: true };
  }

  const requested = input.lines ?? lines.filter(l => l.left > 0).map(l => ({ position: l.position, quantity: l.left }));
  if (requested.length === 0) throw new DeliveryError(409, 'This invoice has no stock left to deliver');
  const problem = invoiceDeliveryProblem(lines, requested);
  if (problem) throw new DeliveryError(400, problem);
  const sending = requested.filter(l => l.quantity > 0);
  if (sending.length === 0) throw new DeliveryError(400, 'Enter how many units to deliver');

  let inventoryAcc: { id: string; name: string; type?: string } | undefined;
  let cogsAcc: { id: string; name: string; type?: string } | undefined;
  if (input.inventoryAccountId && input.cogsAccountId) {
    const accounts = await validateWorkspaceAccounts(db, input.workspaceId, [input.inventoryAccountId, input.cogsAccountId]);
    inventoryAcc = accounts.get(input.inventoryAccountId);
    cogsAcc = accounts.get(input.cogsAccountId);
  } else {
    const chartSnap = await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId));
    const chart = chartSnap.docs.map(d => ({ ...d.data(), id: d.id })) as Array<{ id: string; name: string; type?: string }>;
    const mappings = ((workspace.defaultAccountMappings || {}) as Record<string, string>);
    const byId = new Map(chart.map(a => [a.id, a]));
    const invFound = input.inventoryAccountId ? byId.get(input.inventoryAccountId)
      : findAccount(chart as never, mappings, ['inventory', 'stock', 'inventory asset'], a => resolveAccountRole(a as never) === 'inventory');
    const cogsFound = input.cogsAccountId ? byId.get(input.cogsAccountId)
      : findAccount(chart as never, mappings, ['cogs', 'cost of goods sold', 'direct costs'], a => resolveAccountRole(a as never) === 'cogs');
    inventoryAcc = invFound ? (byId.get(invFound.id) || invFound) : undefined;
    cogsAcc = cogsFound ? (byId.get(cogsFound.id) || cogsFound) : undefined;
  }
  if (!inventoryAcc || !cogsAcc) {
    const missing: string[] = [];
    if (!inventoryAcc) missing.push('Inventory');
    if (!cogsAcc) missing.push('Cost of Goods Sold');
    throw new DeliveryError(400, `This invoice sells stock items, but the books have no ${missing.join(' or ')} account. Add it or choose it in settings first. Accounts are never created automatically.`);
  }
  if (inventoryAcc.id === cogsAcc.id) throw new DeliveryError(400, 'The Inventory and Cost of Goods Sold accounts must be different accounts');
  if (inventoryAcc.type !== 'asset') throw new DeliveryError(400, `The Inventory account ${inventoryAcc.name} must be an asset account`);
  if (cogsAcc.type !== 'expense' && cogsAcc.type !== 'cost_of_goods') throw new DeliveryError(400, `The Cost of Goods Sold account ${cogsAcc.name} must be an expense or cost_of_goods account`);

  const itemIds = Array.from(new Set(sending.map(l => lines.find(x => x.position === l.position)!.itemId)));
  const itemSnaps = await t.getAll(...itemIds.map(id => db.collection('inventory').doc(id)));
  const items = itemSnaps.filter(s => s.exists).map(s => ({ ...s.data(), id: s.id } as InventoryItem & { id: string }));
  const itemById = new Map(items.map(i => [i.id, i]));
  for (const lineId of itemIds) {
    const line = lines.find(l => l.itemId === lineId)!;
    const item = itemById.get(lineId);
    if (!item || (item as { workspaceId?: string }).workspaceId !== input.workspaceId) throw new DeliveryError(404, `${line.description || 'An item'} is not in this workspace's stock`);
    const asked = sending.filter(l => lines.find(x => x.position === l.position)!.itemId === lineId).reduce((sum, l) => sum + l.quantity, 0);
    const onHand = Number(item.quantityAtHand) || 0;
    if (asked > onHand && workspace.refuseNegativeStock !== false) {
      throw new DeliveryError(409, `Not enough stock for ${item.name || line.description}: this delivery asks for ${asked}, but only ${onHand} is on hand. Receive more stock first.`);
    }
  }

  const syntheticItems = sending.map(l => {
    const line = lines.find(x => x.position === l.position)!;
    const original = (invoice.items || []).find((it, pos) => pos === l.position || it.id === line.lineId) || { id: line.lineId, itemId: line.itemId, description: line.description, quantity: l.quantity, rateCents: 0, amountCents: 0, accountId: '' };
    return { ...original, id: line.lineId, itemId: line.itemId, quantity: l.quantity };
  }) as unknown as NonNullable<Invoice['items']>;
  const dimensionRows = await t.get(db.collection('dimensionNodes').where('workspaceId', '==', input.workspaceId));
  const dimensionNodes = dimensionRows.docs.map(d => ({ ...d.data(), id: d.id })) as import('../../types').DimensionNode[];
  const cogs = planInvoiceCogs({
    invoiceId: input.invoiceId,
    invoice: { ...invoice, items: syntheticItems },
    date,
    uid: input.uid,
    workspaceId: input.workspaceId,
    baseCurrency: bookCurrency(workspace),
    inventoryAccount: { id: inventoryAcc.id, name: inventoryAcc.name },
    cogsAccount: { id: cogsAcc.id, name: cogsAcc.name },
    items,
    comingBack: [],
    originalCosts: new Map(),
    dimensionNodes,
    postAtStandard: Boolean((workspace as { standardCosting?: { enabled?: boolean } }).standardCosting?.enabled),
  });
  if (cogs.pendingReason) throw new DeliveryError(400, cogs.pendingReason);
  if (cogs.entries.length !== sending.length) throw new DeliveryError(400, 'One of the items has no cost recorded: set its cost on Inventory first');

  const posted: Transaction[] = [];
  for (const entry of cogs.entries) {
    const line = syntheticItems.find(it => it.id === entry.metadata.cogsForLineId)!;
    const position = lines.find(l => l.lineId === line.id)?.position ?? 0;
    const id = deliveryEntryId(deliveryId, position);
    posted.push(await TransactionValidator.validateAndPrepare({
      ...entry,
      id,
      metadata: { ...entry.metadata, ...(input.locationId ? { locationId: input.locationId } : {}), ...(input.note ? { note: input.note } : {}) },
      createdAt: new Date().toISOString(),
    } as unknown as Transaction, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t));
  }
  const stock = await prepareStockMoves(db, t, input.workspaceId, posted as unknown as Parameters<typeof prepareStockMoves>[3]);
  stock.apply();
  for (const tx of posted) ledgerCreate(t, db.collection('transactions').doc(tx.id), { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'GOODS_DELIVERED', entityType: 'invoices', entityId: input.invoiceId,
    details: { description: `Stock delivered for invoice ${invoice.number || input.invoiceId}: ${sending.map(l => `× ${l.quantity}`).join(', ')}` },
  }, { db, tx: t });
  return { deliveryId, transactionIds: posted.map(tx => tx.id), warnings: stock.warnings, repeated: false, transactions: posted };
}

/**
 * The owner chooses when stock leaves. Back to "the invoice" is refused while an order is part-way:
 * units delivered that are not invoiced, or invoiced that are not delivered.
 */
export interface GoodsLeaveWithInput { workspaceId: string; uid: string; email?: string; value: GoodsLeaveWith }

export async function setGoodsLeaveWith(db: Firestore, input: GoodsLeaveWithInput) {
  return db.runTransaction(t => setGoodsLeaveWithInTransaction(db, t, input));
}

/** The write, inside a transaction the caller owns. */
export async function setGoodsLeaveWithInTransaction(db: Firestore, t: DbTransaction, input: GoodsLeaveWithInput) {
  {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new DeliveryError(404, 'Workspace not found');
    if (workspaceRole(workspace, input.uid) !== 'owner') throw new DeliveryError(403, 'Only owners choose when stock leaves');
    if (input.value === 'invoice' && goodsLeaveWith(workspace) === 'delivery') {
      const delivered = (await t.get(db.collection('transactions').where('workspaceId', '==', input.workspaceId).where('metadata.type', '==', DELIVERY_COGS_TYPE))).docs
        .map(d => ({ ...d.data(), id: d.id }) as Transaction).filter(isPostable);
      for (const orderId of new Set(delivered.map(e => String(e.metadata?.orderId)))) {
        const entries = await orderEntries(db, t, input.workspaceId, orderId);
        const done = deliveredByLine(entries, orderId);
        if (done.size === 0) continue;
        const orderSnap = await t.get(db.collection('estimates').doc(orderId));
        const order = { ...orderSnap.data(), id: orderId } as Estimate;
        const invoices = (await t.get(db.collection('invoices').where('workspaceId', '==', input.workspaceId).where('metadata.convertedFromEstimateId', '==', orderId))).docs
          .map(d => ({ ...d.data(), id: d.id }) as Invoice);
        const fullyDelivered = deliveryLines(order, done).every(l => l.left === 0);
        if (!fullyDelivered || orderProgress(order, invoices).leftCents > 0) {
          throw new DeliveryError(409, `Order ${order.number || orderId} is part-way (delivered and invoiced differ): finish it, or undo its deliveries, before invoices ship the goods again.`);
        }
      }
    }
    t.update(ref, { goodsLeaveWith: input.value, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'STOCK_POLICY_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: input.value === 'delivery' ? 'Stock now leaves with deliveries (invoices made from an order book no cost of goods; invoices made without an order ship their own goods)' : 'Stock leaves with the invoice again' },
    }, { db, tx: t });
    return { goodsLeaveWith: input.value };
  }
}
