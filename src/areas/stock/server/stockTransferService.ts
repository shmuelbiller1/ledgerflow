/**
 * Moving stock between locations (W-01): units of an item go from one location to another. The
 * item's quantity on hand does not change, and the same Inventory account holds both, so nothing is
 * posted unless the owner chose an account for it (`stockMovesAccountId`): then the units' carrying value
 * leaves Inventory at one location and enters it at the other, each side balanced on that account, which
 * ends at zero for the company. The history records the pair (moved out, moved in) with the quantity before and
 * after unchanged in total. More than is at the "from" location is refused; so is a date in a closed
 * period. Owners, accountants and bookkeepers; audited.
 */
import type { DocumentData, Firestore, Transaction } from '../../../server/db/firestore';
import { assertPeriodOpen, FieldValue } from '../../../server/db/firestore';
import { ledgerCreate } from '../../../server/services/ledgerDoor';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { inChartOrder, resolveAccountRole } from '../../../lib/accountUtils';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../../lib/bookCurrency';
import { isStandardizing, validStandardCost } from '../../../lib/standardCostSettings';
import { findAccount } from '../../../services/ledgerPost/postingCore';
import { WORLDS_UNKNOWN } from '../../../lib/periodLock';
import type { ChartAccount, DimensionNode } from '../../../types';
import { isConsignorLocationNode, resolveLocationNode } from '../../../lib/consignmentStock';
import { isStockMovesAccount, stockByLocation, transferProblem, type StockMove } from '../../../lib/stockMoves';
import { stockMovesReady, writeStockMoves } from '../../../server/services/stockMoveService';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { StockAdjustmentError } from './stockAdjustmentService';
import { unitCostMicroCentsOf, valueOfUnits } from '../../../lib/averageCost';

export interface StockTransferInput {
  workspaceId: string; uid: string; email?: string; itemId: string; from: string; to: string; quantity: number; date: string; note?: string;
}

/** The period and stock-history checks ahead of the write (read-only). */
export async function prepareTransferStock(db: Firestore, input: StockTransferInput): Promise<void> {
  await assertPeriodOpen(db, input.workspaceId, input.date, input.uid, WORLDS_UNKNOWN);
  // locations are known only from the stock history (W-02)
  if (!(await stockMovesReady(db))) throw new StockAdjustmentError(503, 'Stock locations need the stock history, which this server does not have yet. Ask the owner to apply the stock-moves database update.');
}

export async function transferStock(db: Firestore, input: StockTransferInput) {
  await prepareTransferStock(db, input);
  return db.runTransaction(t => transferStockInTransaction(db, t, input));
}

/** The entry of a move, when the owner asked for one. The value is what the books carry the units at: the standard, or the item's cost. */
async function postMovedValue(db: Firestore, t: Transaction, input: StockTransferInput, item: DocumentData): Promise<string | null> {
  const ws = (await t.get(db.collection('workspaces').doc(input.workspaceId))).data() || {};
  if (!ws.stockMovesAccountId) return null;
  const standard = isStandardizing(ws) ? validStandardCost(item.standardCostCents) : null;
  const value = standard !== null ? Math.round(input.quantity * standard) : valueOfUnits(input.quantity, unitCostMicroCentsOf(item));
  if (value === 0) return null;
  const accounts = inChartOrder((await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount));
  const between = accounts.find(a => a.id === ws.stockMovesAccountId && isStockMovesAccount(a));
  if (!between) throw new StockAdjustmentError(409, 'The account chosen for moved stock is no longer usable: choose another under Inventory, or move the units only');
  const inventory = findAccount(accounts, ws.defaultAccountMappings || {}, ['inventory', 'stock', 'inventory asset'], a => resolveAccountRole(a) === 'inventory' && !a.isArchived);
  if (!inventory) throw new StockAdjustmentError(400, 'Add an Inventory account (an asset) to the chart of accounts first');
  const currency = bookCurrencyFrom(ws);
  if (!currency) throw new StockAdjustmentError(409, BOOK_CURRENCY_MISSING);
  const line = (account: { id: string; name: string }, amountCents: number, location: string) => ({ accountId: account.id, accountName: account.name, amountCents, description: `${item.name || input.itemId}: ${input.quantity} moved`, ...(location ? { dimensions: { location } } : {}) });
  const entry = await TransactionValidator.validateAndPrepare({
    id: db.collection('transactions').doc().id, workspaceId: input.workspaceId, uid: input.uid, date: input.date,
    description: `Stock moved: ${input.quantity} of ${item.name || input.itemId} from ${input.from || 'no location'} to ${input.to || 'no location'}`,
    totalAmountCents: value, currency, exchangeRate: 1, type: 'journal', status: 'approved', createdAt: new Date().toISOString(),
    metadata: { type: 'stock-transfer', itemId: input.itemId, quantity: input.quantity },
    lines: [line(inventory, value, input.to), line(between, -value, input.to), line(between, value, input.from), line(inventory, -value, input.from)],
  }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: ws }, undefined, t);
  ledgerCreate(t, db.collection('transactions').doc(entry.id), { ...entry, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  return entry.id;
}

/** The write, inside a transaction the caller owns: the two history rows, and the entry when the owner asked for one. */
export async function transferStockInTransaction(db: Firestore, t: Transaction, input: StockTransferInput) {
  {
    const snap = await t.get(db.collection('inventory').doc(input.itemId));
    const item = snap.exists ? snap.data() : undefined;
    if (!item || item.workspaceId !== input.workspaceId) throw new StockAdjustmentError(404, `Item ${input.itemId} not found`);
    if (input.from || input.to) {
      const locNodes = (
        await t.get(db.collection('dimensionNodes').where('workspaceId', '==', input.workspaceId).where('dimensionId', '==', 'location'))
      ).docs.map(d => d.data() as unknown as DimensionNode);
      for (const side of [input.from, input.to]) {
        if (!side) continue;
        const resolved = resolveLocationNode(side, locNodes);
        if (isConsignorLocationNode(resolved)) {
          throw new StockAdjustmentError(
            400,
            `Location ${resolved.description || resolved.id} holds supplier-owned stock — consigned stock cannot be moved with an owned stock transfer.`,
          );
        }
      }
    }
    const history = (await t.get(db.collection('stockMoves').where('workspaceId', '==', input.workspaceId).where('itemId', '==', input.itemId))).docs.map(d => d.data() as StockMove);
    // an item without a history keeps all its stock at no location
    const at = history.length ? stockByLocation(history) : new Map([['', Number(item.quantityAtHand) || 0]]);
    const problem = transferProblem(input, at);
    if (problem) throw new StockAdjustmentError(400, problem);
    const total = Number(item.quantityAtHand) || 0;
    const unitCostCents = Number(item.unitCostCents) || 0;
    const valueCents = valueOfUnits(input.quantity, unitCostMicroCentsOf(item));
    const transactionId = await postMovedValue(db, t, input, item);
    const common = { workspaceId: input.workspaceId, itemId: input.itemId, itemName: String(item.name || ''), date: input.date, unitCostCents, transactionId, uid: input.uid };
    writeStockMoves(db, t, [
      { ...common, kind: 'transfer-out', quantity: -input.quantity, quantityBefore: total, quantityAfter: total - input.quantity, valueCents: -valueCents, ...(input.from ? { locationId: input.from } : {}) },
      { ...common, kind: 'transfer-in', quantity: input.quantity, quantityBefore: total - input.quantity, quantityAfter: total, valueCents, ...(input.to ? { locationId: input.to } : {}) },
    ]);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'STOCK_MOVED', entityType: 'inventory', entityId: input.itemId,
      details: { description: `Moved ${input.quantity} of ${item.name || input.itemId} from ${input.from || 'no location'} to ${input.to || 'no location'}${input.note ? `: ${input.note}` : ''}` },
    }, { db, tx: t });
    return { moved: input.quantity, from: input.from, to: input.to };
  }
}
