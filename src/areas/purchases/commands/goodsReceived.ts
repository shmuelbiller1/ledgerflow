/**
 * Goods received before the supplier's bill (#1620). The order screen used to write the order's lines and receipts itself,
 * so an app, an assistant or a script had to know how; now each delivery is one action the server works out, and one
 * recorded by mistake can be taken back. Nothing is posted: the bill made from the order brings the units and their cost in.
 */
import { randomUUID } from 'node:crypto';
import { isoDayShape, optionalTrimmedText200, recordId, trimmedLabel120, z } from '../../../lib/validation';
import { isIsoDate } from '../../../lib/warehouseRecordUtils';
import { workspaceToday } from '../../../lib/approvalDelegation';
import { CommandRefusal } from '../../../server/utils/commandExecutor';
import { guardPurchaseOrderApproval } from '../../../server/commands/purchaseOrderApprovalGuard';
import type { AnyCommandDefinition, CommandContext, CommandDefinition } from '../../../server/commands/types';
import type { PurchaseOrder } from '../../../types';
import { deliveryProblem, withDelivery, withoutDelivery, type DeliveredLine, type Delivery } from '../domain/goodsReceipts';

const WRITERS = ['owner', 'accountant', 'bookkeeper'] as const;
const day = isoDayShape.refine(isIsoDate, 'Must be a real calendar date');

const lineInput = z.object({
  poItemId: recordId,
  quantity: z.number().min(0).max(1_000_000_000),
  serialNumbers: z.array(z.string().trim().min(1).max(80)).max(1000).optional(),
  lotNumber: z.string().trim().min(1).max(40).optional(),
  lotExpiryDate: day.optional(),
}).strict();

export const goodsReceivedInput = z.object({
  id: recordId,
  receivedDate: day.optional(),
  condition: z.enum(['good', 'damaged', 'rejected']).default('good'),
  /** left out: everything the order still waits for */
  lines: z.array(lineInput).min(1).max(500).optional(),
  notes: optionalTrimmedText200,
  /** how many deliveries the order showed when this was written: a colleague's own entry of the same goods is then not added to */
  deliveriesSeen: z.number().int().min(0).max(100_000).optional(),
}).strict();
type ReceivedInput = z.output<typeof goodsReceivedInput>;

export const goodsReceivedUndoInput = z.object({ id: recordId, receiptId: trimmedLabel120 }).strict();
type UndoInput = z.output<typeof goodsReceivedUndoInput>;

type Ctx = Pick<CommandContext, 'workspaceId' | 'workspace'>;
type Read = { exists: boolean; data(): unknown };
function ownOrder(ctx: Ctx, id: string, found: Read): PurchaseOrder {
  const order = found.data() as PurchaseOrder | undefined;
  if (!found.exists || order?.workspaceId !== ctx.workspaceId) throw new CommandRefusal('This purchase order is not in the selected workspace.', 404, 'NOT_FOUND');
  return { ...order, id, items: Array.isArray(order.items) ? order.items : [] };
}

const REFUSED = {
  waiting: ['This order is not approved yet, so no goods can be received on it.', 409, 'CONFLICT'],
  closed: ['This order is cancelled or closed, so no goods can be received on it.', 409, 'CONFLICT'],
  'unknown-line': ['One of the lines is not on this order. Use the ids of its own lines.', 400, 'INVALID_INPUT'],
  'line-twice': ['The same order line is named twice. Give each line once, with everything that came.', 400, 'INVALID_INPUT'],
  nothing: ['Nothing is left to receive on this order, or no quantity was given.', 409, 'CONFLICT'],
} as const;

function sameSerialTwice(lines: DeliveredLine[]): string | undefined {
  for (const line of lines) {
    const seen = new Set<string>();
    for (const serial of line.serialNumbers ?? []) {
      if (seen.has(serial.toLowerCase())) return serial;
      seen.add(serial.toLowerCase());
    }
  }
  return undefined;
}

function deliveryOf(ctx: Ctx, order: PurchaseOrder, input: ReceivedInput): Delivery {
  const lines: DeliveredLine[] = input.lines ?? order.items
    .map(item => ({ poItemId: item.id, quantity: Math.max(0, item.quantity - (item.receivedQuantity || 0)) })).filter(line => line.quantity > 0);
  const problem = deliveryProblem(order, lines);
  if (problem) {
    const [message, status, code] = REFUSED[problem];
    throw new CommandRefusal(message, status, code);
  }
  if (input.deliveriesSeen !== undefined && input.deliveriesSeen !== (order.receipts ?? []).length) {
    throw new CommandRefusal('Another delivery was recorded on this order meanwhile. Look at it first, then record what is still missing.', 409, 'CONFLICT');
  }
  const serial = sameSerialTwice(lines);
  if (serial) throw new CommandRefusal(`Serial number ${serial} is given twice on one line.`, 400, 'INVALID_INPUT');
  return { receivedDate: input.receivedDate ?? workspaceToday(ctx.workspace, new Date().toISOString()), condition: input.condition, lines, notes: input.notes };
}

type Received = { id: string; receiptId: string; receiptNumber: string; status: PurchaseOrder['status'] };

export const goodsReceivedCommand: CommandDefinition<typeof goodsReceivedInput, Received> = {
  name: 'purchaseorder.receive', apiKeyScope: 'write:transactions',
  input: goodsReceivedInput,
  roles: [...WRITERS],
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('purchaseOrders').doc(input.id);
    const order = ownOrder(ctx, input.id, await tx.get(ref) as unknown as Read);
    const at = new Date().toISOString();
    const { after, receipt } = withDelivery(order, deliveryOf(ctx, order, input), { id: randomUUID(), by: ctx.actor, at });
    // more than was ordered is more to pay: the approval rule looks at it as at any other change of the order
    const merged = { ...order, ...after } as unknown as Record<string, unknown>;
    guardPurchaseOrderApproval(order as unknown as Record<string, unknown>, merged, { role: ctx.role, uid: ctx.actor, workspace: ctx.workspace, now: at });
    tx.update(ref, { ...after, status: merged.status, updatedAt: at });
    return { id: input.id, receiptId: receipt.id, receiptNumber: receipt.receiptNumber, status: merged.status as PurchaseOrder['status'] };
  },
  async preview(ctx, input) {
    const order = ownOrder(ctx, input.id, await ctx.db.collection('purchaseOrders').doc(input.id).get() as unknown as Read);
    const { receipt } = withDelivery(order, deliveryOf(ctx, order, input), { id: 'preview', by: ctx.actor, at: '' });
    return {
      title: `Goods received for ${order.poNumber}`,
      lines: [
        ...receipt.items.map(item => `${item.quantityReceived} × ${item.description}`),
        ...(input.condition === 'good' ? [] : [input.condition === 'damaged' ? 'Damaged: flagged as a difference' : 'Sent back: not counted as received']),
        `Dated ${receipt.receivedDate}. Nothing is posted: stock and cost come in with the bill`,
      ],
    };
  },
  audit(input, result) {
    return {
      action: 'GOODS_RECEIVED', entityType: 'purchaseOrders', entityId: result.id, description: `Goods received ${result.receiptNumber}`,
      details: { receiptId: result.receiptId, condition: input.condition, status: result.status },
    };
  },
  inverse(_input, result) { return { command: 'purchaseorder.undoreceipt', input: { id: result.id, receiptId: result.receiptId } }; },
  risk: 'normal',
  describe: {
    sentence: 'Record goods that arrived on an approved purchase order, before or after its bill; do not use it to bring units into stock or to owe the supplier: the bill does both.',
    example: { id: 'po_123', receivedDate: '2026-06-30', lines: [{ poItemId: 'line_1', quantity: 4 }] },
    refusals: [
      { code: 'CONFLICT', when: 'The order is not approved, is cancelled or closed, has nothing left to receive, or got another delivery meanwhile.', next: 'Read the order again and record only what is still missing.' },
      { code: 'FORBIDDEN', when: 'More arrived than was ordered, and the larger total needs an approval.', next: 'Ask an owner or an accountant to record it.' },
      { code: 'INVALID_INPUT', when: 'A line is not on the order, is named twice, or carries a serial number twice.', next: 'Use the ids of the order’s own lines, each once.' },
      { code: 'NOT_FOUND', when: 'The order is not in this workspace.', next: 'Choose an order of this workspace.' },
    ],
  },
};

const BILLED = 'This order already has its bill, so a delivery cannot be taken back. Correct the bill first.';
function takenBack(order: PurchaseOrder, receiptId: string) {
  if (order.status === 'billed' || order.billId) throw new CommandRefusal(BILLED, 409, 'CONFLICT');
  const undone = withoutDelivery(order, receiptId);
  if (!undone) throw new CommandRefusal('This delivery is not on the order, or was already taken back.', 404, 'NOT_FOUND');
  return undone;
}

export const goodsReceivedUndoCommand: CommandDefinition<typeof goodsReceivedUndoInput, Omit<Received, 'receiptId'>> = {
  name: 'purchaseorder.undoreceipt', apiKeyScope: 'write:transactions',
  input: goodsReceivedUndoInput,
  roles: [...WRITERS],
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('purchaseOrders').doc(input.id);
    const { after, receipt } = takenBack(ownOrder(ctx, input.id, await tx.get(ref) as unknown as Read), input.receiptId);
    tx.update(ref, { ...after, updatedAt: new Date().toISOString() });
    return { id: input.id, receiptNumber: receipt.receiptNumber, status: after.status };
  },
  async preview(ctx, input: UndoInput) {
    const order = ownOrder(ctx, input.id, await ctx.db.collection('purchaseOrders').doc(input.id).get() as unknown as Read);
    const { receipt } = takenBack(order, input.receiptId);
    return { title: `Take back delivery ${receipt.receiptNumber}`, lines: receipt.items.map(item => `${item.quantityReceived} × ${item.description}`) };
  },
  audit(input, result) {
    return { action: 'GOODS_RECEIPT_UNDONE', entityType: 'purchaseOrders', entityId: result.id, description: `Took back delivery ${result.receiptNumber}`, details: { receiptId: input.receiptId, status: result.status } };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Take back a delivery recorded on a purchase order by mistake; do not use it for goods returned to the supplier after they were billed.',
    example: { id: 'po_123', receiptId: 'receipt_123' },
    refusals: [
      { code: 'CONFLICT', when: 'The order already has its bill.', next: 'Correct or delete the bill first.' },
      { code: 'NOT_FOUND', when: 'The order or the delivery is not in this workspace, or was already taken back.', next: 'Read the order again.' },
    ],
  },
};

export const GOODS_RECEIVED_COMMANDS: AnyCommandDefinition[] = [goodsReceivedCommand, goodsReceivedUndoCommand];
