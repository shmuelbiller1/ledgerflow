import { ACCOUNTANTS, OWNERS } from '../../../server/commands/types';
import { legacyWorkspace, optionalNonempty, optionalBool, integer, nonempty, trimmedText, positiveNumber, positiveInt, isoDayShape, optionalTrimmedText200, trimmedId200, optionalText200, optionalText300, z } from '../../../lib/validation';

import { DELIVERY_ID, RETURN_ID } from '../../../lib/deliveries';
import {
  deliverInvoiceInTransaction,
  deliverOrderInTransaction,
  prepareDeliverInvoice,
  prepareDeliverOrder,
  prepareReturnDelivered,
  prepareUndoDelivery,
  returnDeliveredInTransaction,
  setGoodsLeaveWithInTransaction,
  undoDeliveryInTransaction,
  type DeliveryAccounts,
  type InvoiceDeliveryPrepared,
} from '../../../server/services/deliveryService';
import {
  landInTransaction, prepareLandedCost, undoLandedCostInTransaction, type LandedCostInput, type LandedCostUndoInput,
} from '../server/landedCostService';
import { prepareStockClosing, writeStockClosingInTransaction } from '../server/stockClosingService';
import { setNegativeStockPolicyInTransaction, setStockMovesAccountInTransaction } from '../server/stockPolicyService';
import { prepareTransferStock, transferStockInTransaction } from '../server/stockTransferService';
import { consignmentMoveInTransaction, prepareConsignmentMove } from '../server/consignmentMoveService';
import type { CommandContext, CommandDefinition } from '../../../server/commands/types';
import type { Transaction } from '../../../types';
import { money, STOCK_PERIOD_REFUSAL, STOCK_ROLES, todayIn } from './inventoryStock';

/**
 * The stock settings and the goods that leave (W-06, BF-08, EG-6, EG-7, W-01): the negative-stock
 * policy and when stock leaves, deliveries, returns and their undo, transfers between locations,
 * the stock closing of a locked period, and a landed cost with its undo.
 */

const DAY = isoDayShape;
const groupIdLike = (value: string) => value.trim();

// These services write their own audit inside the transaction and have no generic undo.
const serviceAudited = {
  audit() { return null; },
  inverse() { return null; },
} as const;

/** Command admission supplies the authoritative workspace/actor, never the caller's legacy fields. */
function scopedInput<T>(ctx: Pick<CommandContext, 'workspaceId' | 'actor' | 'email'>, input: T, includeEmail = true) {
  return { ...input, workspaceId: ctx.workspaceId, uid: ctx.actor, ...(includeEmail ? { email: ctx.email } : {}) };
}

// --------------------------------------------------------------------------- inventory.stockpolicy

export const inventoryStockPolicyInput = z.object({
  ...legacyWorkspace,
  refuseNegativeStock: optionalBool,
  goodsLeaveWith: z.enum(['invoice', 'delivery']).optional(),
  /** the account the value of moved stock passes through; null: units only */
  stockMovesAccountId: nonempty.nullable().optional(),
}).strict().refine(
  input => [input.refuseNegativeStock, input.goodsLeaveWith, input.stockMovesAccountId].filter(v => v !== undefined).length === 1,
  'Send one of refuseNegativeStock (true or false), goodsLeaveWith (invoice or delivery) or stockMovesAccountId (an account, or null)',
);
type InventoryStockPolicyInput = z.output<typeof inventoryStockPolicyInput>;

type StockPolicyResult = { refuseNegativeStock: boolean } | { goodsLeaveWith: 'invoice' | 'delivery' } | { stockMovesAccountId: string | null };

export const inventoryStockPolicyCommand: CommandDefinition<typeof inventoryStockPolicyInput, StockPolicyResult> = {
  name: 'inventory.stockpolicy', apiKeyScope: 'write:transactions',
  input: inventoryStockPolicyInput,
  roles: OWNERS,
  async handler(ctx, tx, input: InventoryStockPolicyInput) {
    if (input.goodsLeaveWith !== undefined) {
      return setGoodsLeaveWithInTransaction(ctx.db, tx, {
        workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, value: input.goodsLeaveWith,
      });
    }
    if (input.stockMovesAccountId !== undefined) return setStockMovesAccountInTransaction(ctx.db, tx, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, accountId: input.stockMovesAccountId });
    return setNegativeStockPolicyInTransaction(ctx.db, tx, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, refuse: input.refuseNegativeStock as boolean,
    });
  },
  async preview(ctx, input: InventoryStockPolicyInput) {
    if (input.goodsLeaveWith !== undefined) {
      return {
        title: 'Choose when stock leaves',
        lines: [
          `Today: stock leaves with ${ctx.workspace.goodsLeaveWith === 'delivery' ? 'deliveries' : 'the invoice'}`,
          `After: stock leaves with ${input.goodsLeaveWith === 'delivery' ? 'deliveries' : 'the invoice'}`,
          'Going back to invoices shipping the goods is refused while an order is part-way',
        ],
      };
    }
    if (input.stockMovesAccountId !== undefined) {
      return {
        title: 'Choose whether moving stock moves its value',
        lines: [
          `Today: ${ctx.workspace.stockMovesAccountId ? 'the value moves too' : 'only the units move'}`,
          `After: ${input.stockMovesAccountId ? 'the value moves too, through the account chosen' : 'only the units move'}`,
          'Moves made before are not changed',
        ],
      };
    }
    return {
      title: 'Choose whether sales may take stock below zero',
      lines: [
        `Today: ${ctx.workspace.refuseNegativeStock === true ? 'refused' : 'allowed, with a warning'}`,
        `After: ${input.refuseNegativeStock ? 'refused' : 'allowed, with a warning'}`,
      ],
    };
  },
  // the service writes the audit line itself (inside the same transaction), so the runner adds none
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'An owner chooses whether a sale may take stock below zero, whether stock leaves with the invoice or with the delivery, or whether moving stock between locations moves its value in the books too; do not use it to change stock quantities.',
    example: { refuseNegativeStock: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'No setting, or more than one, is sent, or the account cannot hold the value of moved stock.', next: 'Send one of { refuseNegativeStock: true|false }, { goodsLeaveWith: "invoice"|"delivery" } or { stockMovesAccountId: an asset, liability or equity account, or null }.' },
      { code: 'CONFLICT', when: 'An order is part-way, so invoices shipping the goods again would ship twice.', next: 'Finish or undo the delivery first.' },
      { code: 'FORBIDDEN', when: 'The caller is not an owner.', next: 'Ask an owner to change this.' },
    ],
  },
};

// --------------------------------------------------------------------------- deliveries

const deliveryLines = z.array(z.object({ position: integer.min(0), quantity: z.number().finite() }).strict()).min(1).max(500);

export const inventoryDeliverInput = z.object({
  ...legacyWorkspace,
  orderId: nonempty.optional(),
  deliveryId: z.string().regex(DELIVERY_ID, 'Unknown delivery id'),
  date: DAY,
  lines: deliveryLines,
  inventoryAccountId: nonempty,
  cogsAccountId: nonempty,
  locationId: optionalTrimmedText200,
  note: optionalText200,
}).strict().refine(input => Boolean(input.orderId), 'Send the order whose goods are delivered');
type InventoryDeliverInput = z.output<typeof inventoryDeliverInput>;

export const invoiceDeliverInput = z.object({
  ...legacyWorkspace,
  invoiceId: nonempty,
  deliveryId: z.string().regex(DELIVERY_ID, 'Unknown delivery id').optional(),
  date: DAY.optional(),
  lines: deliveryLines.optional(),
  inventoryAccountId: nonempty.optional(),
  cogsAccountId: nonempty.optional(),
  locationId: optionalTrimmedText200,
  note: optionalText200,
}).strict();
type InvoiceDeliverInput = z.output<typeof invoiceDeliverInput>;

export const inventoryReturnInput = z.object({
  ...legacyWorkspace,
  orderId: nonempty,
  returnId: z.string().regex(RETURN_ID, 'Unknown return id'),
  date: DAY,
  lines: deliveryLines,
  inventoryAccountId: nonempty,
  cogsAccountId: nonempty,
  note: optionalText200,
}).strict();
type InventoryReturnInput = z.output<typeof inventoryReturnInput>;

export const inventoryUndoDeliveryInput = z.object({
  ...legacyWorkspace,
  orderId: nonempty,
  deliveryId: z.string().regex(DELIVERY_ID, 'Unknown delivery id'),
  date: DAY,
}).strict();
type InventoryUndoDeliveryInput = z.output<typeof inventoryUndoDeliveryInput>;

type DeliveryResult = { deliveryId: string; transactionIds: string[]; warnings: string[]; repeated: boolean; transactions?: Transaction[] };
type ReturnResult = { returnId: string; transactionIds: string[]; repeated: boolean };
type UndoDeliveryResult = { deliveryId: string; reversed: string[] };

export const inventoryDeliverCommand: CommandDefinition<typeof inventoryDeliverInput, DeliveryResult, DeliveryAccounts> = {
  name: 'inventory.deliver', apiKeyScope: 'write:transactions',
  input: inventoryDeliverInput,
  roles: STOCK_ROLES,
  dated: 'date',
  async prepare(ctx, input: InventoryDeliverInput) {
    return prepareDeliverOrder(ctx.db, scopedInput(ctx, input) as unknown as import('../../../server/services/deliveryService').DeliveryInput);
  },
  async handler(ctx, tx, input: InventoryDeliverInput) {
    return deliverOrderInTransaction(ctx.db, tx, scopedInput(ctx, input) as unknown as import('../../../server/services/deliveryService').DeliveryInput, ctx.prepared as DeliveryAccounts);
  },
  async preview(ctx, input: InventoryDeliverInput) {
    const prepared = await prepareDeliverOrder(ctx.db, scopedInput(ctx, input, false) as unknown as import('../../../server/services/deliveryService').DeliveryInput);
    return {
      title: `Deliver from order ${input.orderId}`,
      lines: [
        `${input.lines.length} line(s), ${input.lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s)`,
        `Cost of goods sold: ${prepared.cogsAcc.name}`,
        'Stock leaves and its cost is booked once per line; never more than is left to deliver',
      ],
    };
  },
  // the delivery / landed-cost service writes its own audit line in the same transaction
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Deliver units from an accepted order: stock leaves and the cost of those units is booked, never more than is left to deliver; do not use it in a workspace where the invoice ships the goods.',
    example: { orderId: 'est_123', deliveryId: 'dlv_abcdef12', date: '2026-11-01', lines: [{ position: 0, quantity: 2 }], inventoryAccountId: 'acc_inventory', cogsAccountId: 'acc_cogs' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A line, an account or an id is malformed, or the two accounts match.', next: 'Fix the named field.' },
      { code: 'NOT_FOUND', when: 'The order or an item is not in this workspace.', next: 'Use an order and items of this workspace.' },
      { code: 'CONFLICT', when: 'The workspace ships with invoices, the order is still a quote, or more is sent than is left.', next: 'Check the shipping setting and the quantity left on the line.' },
      STOCK_PERIOD_REFUSAL,
    ],
  },
};

export const invoiceDeliverCommand: CommandDefinition<typeof invoiceDeliverInput, DeliveryResult, InvoiceDeliveryPrepared> = {
  name: 'invoice.deliver', apiKeyScope: 'write:transactions',
  input: invoiceDeliverInput,
  roles: STOCK_ROLES,
  dated: 'date',
  async prepare(ctx, input: InvoiceDeliverInput) {
    return prepareDeliverInvoice(ctx.db, scopedInput(ctx, input));
  },
  async handler(ctx, tx, input: InvoiceDeliverInput) {
    return deliverInvoiceInTransaction(ctx.db, tx, scopedInput(ctx, input), ctx.prepared as InvoiceDeliveryPrepared);
  },
  async preview(ctx, input: InvoiceDeliverInput) {
    return {
      title: `Deliver stock for invoice ${input.invoiceId}`,
      lines: [
        input.lines ? `${input.lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s)` : 'All stock lines still to deliver',
        'Stock leaves and its cost is booked once per line at the item average cost',
      ],
    };
  },
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Deliver the stock lines of a posted invoice when stock leaves as a separate step: stock goes down and the cost of goods sold is booked at the item average cost; do not use it when the invoice ships the goods on posting.',
    example: { invoiceId: 'inv_123', deliveryId: 'dlv_abcdef12', date: '2026-11-01' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A line, an account or an id is malformed, or more is sent than is left.', next: 'Fix the named field.' },
      { code: 'NOT_FOUND', when: 'The invoice or an item is not in this workspace.', next: 'Use an invoice and items of this workspace.' },
      { code: 'CONFLICT', when: 'The workspace ships with invoices, the invoice is not posted, or stock is short.', next: 'Check the shipping setting, the invoice status, and stock on hand.' },
      STOCK_PERIOD_REFUSAL,
    ],
  },
};

export const inventoryReturnCommand: CommandDefinition<typeof inventoryReturnInput, ReturnResult, DeliveryAccounts> = {
  name: 'inventory.return', apiKeyScope: 'write:transactions',
  input: inventoryReturnInput,
  roles: STOCK_ROLES,
  dated: 'date',
  async prepare(ctx, input: InventoryReturnInput) {
    return prepareReturnDelivered(ctx.db, scopedInput(ctx, input));
  },
  async handler(ctx, tx, input: InventoryReturnInput) {
    return returnDeliveredInTransaction(ctx.db, tx, scopedInput(ctx, input), ctx.prepared as DeliveryAccounts);
  },
  async preview(ctx, input: InventoryReturnInput) {
    const prepared = await prepareReturnDelivered(ctx.db, scopedInput(ctx, input, false));
    return {
      title: `Take back units from order ${input.orderId}`,
      lines: [
        `${input.lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s) come back in`,
        `Cost of goods sold is taken back from ${prepared.cogsAcc.name}`,
        'Never more than was delivered and kept',
      ],
    };
  },
  // the delivery / landed-cost service writes its own audit line in the same transaction
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Record goods that came back after a delivery: the units come back in and the cost booked for them is taken back; do not use it to deliver new units.',
    example: { orderId: 'est_123', returnId: 'ret_abcdef12', date: '2026-11-02', lines: [{ position: 0, quantity: 1 }], inventoryAccountId: 'acc_inventory', cogsAccountId: 'acc_cogs' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A line, an account or an id is malformed.', next: 'Fix the named field.' },
      { code: 'CONFLICT', when: 'More comes back than was delivered and kept.', next: 'Check what that line still has out.' },
      STOCK_PERIOD_REFUSAL,
    ],
  },
};

export const inventoryUndoDeliveryCommand: CommandDefinition<typeof inventoryUndoDeliveryInput, UndoDeliveryResult> = {
  name: 'inventory.undodelivery', apiKeyScope: 'write:transactions',
  input: inventoryUndoDeliveryInput,
  roles: STOCK_ROLES,
  dated: 'date',
  async prepare(ctx, input: InventoryUndoDeliveryInput) {
    await prepareUndoDelivery(ctx.db, scopedInput(ctx, input));
  },
  async handler(ctx, tx, input: InventoryUndoDeliveryInput) {
    return undoDeliveryInTransaction(ctx.db, tx, scopedInput(ctx, input));
  },
  async preview(ctx, input: InventoryUndoDeliveryInput) {
    await prepareUndoDelivery(ctx.db, scopedInput(ctx, input, false));
    return {
      title: 'Undo a delivery',
      lines: [`Delivery ${input.deliveryId} of order ${input.orderId}`, 'Its entries are reversed and the units come back'],
    };
  },
  // the delivery / landed-cost service writes its own audit line in the same transaction
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Undo a delivery: its cost entries are reversed and the units come back; do not use it once the delivery has been invoiced.',
    example: { orderId: 'est_123', deliveryId: 'dlv_abcdef12', date: '2026-11-03' },
    refusals: [
      { code: 'NOT_FOUND', when: 'That delivery is not on this order.', next: 'Check the delivery id on the order.' },
      STOCK_PERIOD_REFUSAL,
    ],
  },
};

// --------------------------------------------------------------------------- inventory.transfer

export const inventoryTransferInput = z.object({
  ...legacyWorkspace,
  itemId: nonempty,
  from: trimmedText.max(200),
  to: trimmedText.max(200),
  quantity: positiveNumber.finite(),
  date: DAY,
  note: optionalText200,
}).strict();
type InventoryTransferInput = z.output<typeof inventoryTransferInput>;

type TransferResult = { moved: number; from: string; to: string };

export const inventoryTransferCommand: CommandDefinition<typeof inventoryTransferInput, TransferResult> = {
  name: 'inventory.transfer', apiKeyScope: 'write:transactions',
  input: inventoryTransferInput,
  roles: STOCK_ROLES,
  dated: 'date',
  async prepare(ctx, input: InventoryTransferInput) {
    await prepareTransferStock(ctx.db, scopedInput(ctx, input));
  },
  async handler(ctx, tx, input: InventoryTransferInput) {
    return transferStockInTransaction(ctx.db, tx, scopedInput(ctx, input));
  },
  async preview(ctx, input: InventoryTransferInput) {
    await prepareTransferStock(ctx.db, scopedInput(ctx, input, false));
    return {
      title: 'Move stock between locations',
      lines: [
        `${input.quantity} unit(s) of ${input.itemId}`,
        `From ${groupIdLike(input.from) || 'no location'} to ${groupIdLike(input.to) || 'no location'}`,
        ctx.workspace.stockMovesAccountId ? 'Its value moves too: out of Inventory at one location and into it at the other' : 'Nothing is posted: the same Inventory account holds both',
      ],
    };
  },
  // the transfer service writes its own audit line in the same transaction
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Move units of an item between two locations; the total on hand does not change, and the books change by location only when the owner chose that. Do not use it to add or remove stock — that is inventory.adjust.',
    example: { itemId: 'item_123', from: 'Warehouse', to: 'Shop', quantity: 3, date: '2026-11-01' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The quantity is not positive, or the two locations are the same.', next: 'Send a positive quantity and two different locations.' },
      { code: 'NOT_FOUND', when: 'The item is not in this workspace.', next: 'Use an item of this workspace.' },
      { code: 'CONFLICT', when: 'There are fewer units at the "from" location.', next: 'Check what is at that location first.' },
    ],
  },
};

// --------------------------------------------------------------------------- inventory.stockclosing

export const inventoryStockClosingInput = z.object({ asOf: DAY.optional() }).strict();
type InventoryStockClosingInput = z.output<typeof inventoryStockClosingInput>;

type StockClosingResult = { closing: Record<string, unknown> };

export const inventoryStockClosingCommand: CommandDefinition<typeof inventoryStockClosingInput, StockClosingResult> = {
  name: 'inventory.stockclosing', apiKeyScope: 'write:transactions',
  input: inventoryStockClosingInput,
  roles: OWNERS,
  // the stock closing itself decides whether its day is locked (409 from the service, with its own reason),
  // so the runner does not pre-empt it with the generic period-lock gate
  resolveDate() { return undefined; },
  async prepare(ctx) {
    await prepareStockClosing(ctx.db);
  },
  async handler(ctx, tx, input: InventoryStockClosingInput) {
    const closing = await writeStockClosingInTransaction(ctx.db, tx, { workspaceId: ctx.workspaceId, asOf: input.asOf, uid: ctx.actor });
    return { closing: { ...closing } };
  },
  async preview(ctx, input: InventoryStockClosingInput) {
    await prepareStockClosing(ctx.db);
    const lockDate = typeof ctx.workspace.lockDate === 'string' ? ctx.workspace.lockDate : '';
    return {
      title: 'Take the stock closing',
      lines: [
        `At ${input.asOf || lockDate || 'the lock date'}`,
        'The stock, its history and the books are checked against each other',
        'The period must already be locked through that day',
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'STOCK_CLOSING_TAKEN',
      entityType: 'stockClosings',
      entityId: String(result.closing.asOf || ''),
      description: `Took the stock closing at ${String(result.closing.asOf || '')}`,
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Take the stock closing of a locked period end, which checks the stock history against the books; do not use it before the period is locked.',
    example: { asOf: '2026-10-31' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The day is not YYYY-MM-DD.', next: 'Send the day as YYYY-MM-DD.' },
      { code: 'CONFLICT', when: 'The books are not locked through that day, or part of it was unlocked again.', next: 'Lock the period first.' },
      { code: 'FORBIDDEN', when: 'The caller is not an owner.', next: 'Ask an owner to take the closing.' },
    ],
  },
};

// --------------------------------------------------------------------------- inventory.landedcost

/** The legacy landed-cost body, minus the workspace (the runner's) and with the plan review optional. */
export const inventoryLandedCostInput = z.object({
  ...legacyWorkspace,
  charge: z.union([
    z.object({ kind: z.literal('bill'), billId: nonempty, line: integer.min(0) }).strict(),
    z.object({
      kind: z.literal('manual'), amountCents: positiveInt, accountId: nonempty,
      allocationId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/, 'allocationId: 8–80 letters, digits, - or _'), description: optionalTrimmedText200,
    }).strict(),
  ]),
  receiptBillIds: z.array(nonempty).min(1, 'Choose at least one bill whose goods were received').max(50),
  basis: z.enum(['value', 'quantity', 'weight']),
  weights: z.record(z.string(), z.number().nonnegative()).optional(),
  date: DAY.optional(),
  inventoryAccountId: optionalNonempty,
  cogsAccountId: optionalNonempty,
  expectedPlanHash: z.string().regex(/^[0-9a-f]{32}$/, 'expectedPlanHash: the planHash of the reviewed plan').optional(),
  dryRun: optionalBool,
}).strict();
type InventoryLandedCostInput = z.output<typeof inventoryLandedCostInput>;

export const inventoryLandedCostUndoInput = z.object({ entryId: nonempty }).strict();
type InventoryLandedCostUndoInput = z.output<typeof inventoryLandedCostUndoInput>;

const landedCostFor = (ctx: { workspaceId: string; actor: string; email?: string; user: { admin?: boolean } }, input: InventoryLandedCostInput): LandedCostInput => ({
  ...input,
  workspaceId: ctx.workspaceId,
  user: { uid: ctx.actor, email: ctx.email, admin: ctx.user.admin },
} as LandedCostInput);

export const inventoryLandedCostCommand: CommandDefinition<typeof inventoryLandedCostInput, Record<string, unknown>> = {
  name: 'inventory.landedcost', apiKeyScope: 'write:transactions',
  input: inventoryLandedCostInput,
  roles: ACCOUNTANTS,
  // a locked day is not a refusal here: the service moves the landing to today and says so (movedToOpenDay)
  resolveDate() { return undefined; },
  async prepare(ctx, input: InventoryLandedCostInput) {
    // Validate the request and stock-history readiness without holding a writer connection.
    await prepareLandedCost(ctx.db, landedCostFor(ctx, input));
  },
  async handler(ctx, tx, input: InventoryLandedCostInput) {
    const result = await landInTransaction(ctx.db, tx, landedCostFor(ctx, input));
    return { ...result };
  },
  async preview(ctx, input: InventoryLandedCostInput) {
    await prepareLandedCost(ctx.db, landedCostFor(ctx, input));
    return {
      title: 'Land a cost on received goods',
      lines: [
        input.charge.kind === 'manual' ? `${money(input.charge.amountCents, ctx.workspace.currency)} over ${input.receiptBillIds.length} bill(s)` : `A bill line over ${input.receiptBillIds.length} bill(s)`,
        `Spread by ${input.basis}`,
        input.expectedPlanHash ? 'The plan must still match the one reviewed' : 'The plan is worked out when it posts',
      ],
    };
  },
  // the landed-cost service writes its own audit line in the same transaction
  audit() { return null; },
  inverse(_input, result) {
    const entryId = String(result.entryId || '');
    return entryId ? { command: 'inventory.landedcostundo', input: { entryId } } : null;
  },
  risk: 'normal',
  describe: {
    sentence: 'Spread a freight, duty or other cost over the bills whose goods it brought in, raising those items\' cost; do not use it to pay the charge — that is a bill or a payment.',
    example: { charge: { kind: 'manual', amountCents: 12000, accountId: 'acc_freight', allocationId: 'alloc_20261101', description: 'Freight' }, receiptBillIds: ['bill_123'], basis: 'value' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The charge, the basis or the allocation id is malformed.', next: 'Fix the named field.' },
      { code: 'CONFLICT', when: 'The plan changed since it was reviewed, or there is nothing left to allocate.', next: 'Review the plan again and post it.' },
    ],
  },
};

export const inventoryLandedCostUndoCommand: CommandDefinition<typeof inventoryLandedCostUndoInput, Record<string, unknown>> = {
  name: 'inventory.landedcostundo', apiKeyScope: 'write:transactions',
  input: inventoryLandedCostUndoInput,
  roles: ACCOUNTANTS,
  async handler(ctx, tx, input: InventoryLandedCostUndoInput) {
    const undoInput: LandedCostUndoInput = { workspaceId: ctx.workspaceId, user: { uid: ctx.actor, email: ctx.email, admin: ctx.user.admin }, entryId: input.entryId };
    return { ...(await undoLandedCostInTransaction(ctx.db, tx, undoInput)) };
  },
  async preview(ctx, input: InventoryLandedCostUndoInput) {
    return {
      title: 'Undo a landed cost',
      lines: [`Entry ${input.entryId}`, 'Its entry and its stock moves are reversed together'],
    };
  },
  // the delivery / landed-cost service writes its own audit line in the same transaction
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Undo a landed cost, reversing its entry and its stock moves together; do not use it to undo an ordinary bill or journal entry.',
    example: { entryId: 'landed-cost-abc123' },
    refusals: [
      { code: 'NOT_FOUND', when: 'That entry is not a landed cost of this workspace.', next: 'Check the entry id.' },
    ],
  },
};

// --------------------------------------------------------------------------- inventory.consignmentMove

export const inventoryConsignmentMoveInput = z.object({
  workspaceId: optionalNonempty,
  direction: z.enum(['receive', 'return']),
  itemId: nonempty,
  locationId: trimmedId200,
  quantity: integer.positive('quantity must be a positive whole number.'),
  date: DAY.optional(),
  note: optionalText300,
}).strict();
type InventoryConsignmentMoveInput = z.output<typeof inventoryConsignmentMoveInput>;

export const inventoryConsignmentMoveCommand: CommandDefinition<
  typeof inventoryConsignmentMoveInput,
  Awaited<ReturnType<typeof consignmentMoveInTransaction>>
> = {
  name: 'inventory.consignmentmove',
  apiKeyScope: 'write:transactions',
  input: inventoryConsignmentMoveInput,
  roles: STOCK_ROLES,
  dated: 'date',
  async prepare(ctx, input: InventoryConsignmentMoveInput) {
    await prepareConsignmentMove(ctx.db, {
      workspaceId: ctx.workspaceId,
      uid: ctx.actor,
      email: ctx.email,
      direction: input.direction,
      itemId: input.itemId,
      locationId: input.locationId,
      quantity: input.quantity,
      date: input.date || todayIn(ctx.workspace),
      note: input.note,
    });
  },
  async handler(ctx, tx, input: InventoryConsignmentMoveInput) {
    return consignmentMoveInTransaction(ctx.db, tx, {
      workspaceId: ctx.workspaceId,
      uid: ctx.actor,
      email: ctx.email,
      direction: input.direction,
      itemId: input.itemId,
      locationId: input.locationId,
      quantity: input.quantity,
      date: input.date || todayIn(ctx.workspace),
      note: input.note,
    });
  },
  async preview(ctx, input: InventoryConsignmentMoveInput) {
    const day = input.date || todayIn(ctx.workspace);
    return {
      title: `${input.direction === 'receive' ? 'Receive' : 'Return'} ${input.quantity} consigned unit(s)`,
      lines: [
        `Item ${input.itemId} at ${input.locationId} on ${day}`,
        'Supplier-owned stock move only — zero GL postings and owned Inventory untouched',
      ],
    };
  },
  ...serviceAudited,
  risk: 'normal',
  describe: {
    sentence: 'Receive supplier-owned consigned units into a consignor location or return unsold consigned units to the supplier without posting to the general ledger.',
    example: { direction: 'receive', itemId: 'item_1', locationId: 'LOC-SUPP', quantity: 20, date: '2026-11-01' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The location is not marked as a supplier consignment location, or the item is a service.', next: 'Mark the Location value as held from a supplier first.' },
      { code: 'NOT_FOUND', when: 'The item is not in this workspace.', next: 'Choose an item of this workspace.' },
      { code: 'CONFLICT', when: 'Returning more consigned units than are currently held at that location.', next: 'Check the consigned quantity on hand at that location.' },
      { code: 'PERIOD_LOCKED', when: 'The movement date falls in a closed period.', next: 'Use a date in an open period.' },
    ],
  },
};

