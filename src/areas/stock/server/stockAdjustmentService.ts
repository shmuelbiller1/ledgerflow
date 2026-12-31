import { workspaceIn } from '../../../server/db/oneSaving';
import { booksCurrency } from '../../../lib/bookCurrency';
import { ledgerWrite } from '../../../server/services/ledgerDoor';
import Decimal from 'decimal.js';
import { averageAfter, costFields, unitCostMicroCentsOf, valueOfUnits } from '../../../lib/averageCost';
import { FieldValue } from '../../../server/db/firestore';
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { assertPeriodOpen, validateWorkspaceAccounts } from '../../../server/db/firestore';
import { WORLDS_UNKNOWN } from '../../../lib/periodLock';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import type { ValidationContext } from '../../../kernel/validation/TransactionValidator';
import { stockMovesReady, writeStockMoves } from '../../../server/services/stockMoveService';
import { stockByLocation, type StockMove } from '../../../lib/stockMoves';
import { isConsignorLocationNode, resolveLocationNode } from '../../../lib/consignmentStock';
import type { DimensionNode } from '../../../types';
import { isStandardizing, validStandardCost } from '../../../lib/standardCostSettings';
import { budgetWarningsFor, enforceBudgetControl, type BudgetWarning } from '../../../server/services/budgetGuard';
import type { Transaction as LedgerTransaction } from '../../../types';
import { directoryAuthorityOf, type DirectoryAdminUser } from '../../platform/server/platformAdminDirectory';

type WorkspaceData = ValidationContext['wsData'] & { currency?: string };

/**
 * Changing stock with the books (K-13 BA-04 W-04 W-05): every change of an item's quantity on hand
 * posts the same value to the Inventory account against an offset account (a variance / shrinkage
 * expense for losses and counts, equity for opening stock, cash or payables for a purchase), and
 * both are written in one database transaction. A stock count adjusts many items in one entry.
 * Quantities never go below zero; values are in the workspace currency at each item's cost.
 */

export class StockAdjustmentError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'StockAdjustmentError';
  }
}

export interface StockChange {
  itemId: string;
  /** Units added (positive) or removed (negative); for a count, computed from the counted quantity. */
  quantityChange?: number;
  /** Count only: the quantity found. */
  counted?: number;
  /** Cost per unit for added stock (a purchase); otherwise the item's own cost. */
  unitCostCents?: number;
}

export interface StockAdjustmentInput {
  workspaceId: string;
  user: DirectoryAdminUser & { developerWorkspaceId?: string };
  wsData: WorkspaceData;
  date: string;
  inventoryAccountId: string;
  offsetAccountId: string;
  /** purchase recalculates the average cost; opening, adjustment and count keep it. */
  kind: 'purchase' | 'opening' | 'adjustment' | 'count';
  reason?: string;
  changes: StockChange[];
  /** W-01: where the change happened (a Location label value); none = no location */
  locationId?: string;
}

export interface StockAdjustmentResult {
  transactionId: string | null;
  valueCents: number;
  items: Array<{ itemId: string; name: string; before: number; after: number; valueCents: number; unitCostCents: number }>;
}

const ENTRY_KIND = { purchase: 'stock-purchase', opening: 'stock-opening', adjustment: 'stock-adjustment', count: 'stock-count' } as const;
const KIND_LABEL = { purchase: 'Stock purchase', opening: 'Opening stock', adjustment: 'Stock adjustment', count: 'Stock count' } as const;

/** What one unit changes hands at: the price given for a purchase, else the item's exact average. */
const unitMicroOf = (kind: StockAdjustmentInput['kind'], change: StockChange, item: { unitCostCents?: unknown; unitCostMicroCents?: unknown }) =>
  (kind === 'purchase' && change.unitCostCents !== undefined ? change.unitCostCents * 1_000_000 : unitCostMicroCentsOf(item));

export interface StockAdjustmentAccounts {
  inventoryAcc: { id: string; name: string };
  offsetAcc: { id: string; name: string };
  currency: string;
  /** W-02: whether the stock history is set up (a count at a location needs it). */
  historyKept: boolean;
  budgetWarnings?: BudgetWarning[];
}

/** The checks and reads ahead of the write (read-only); the command runner and `adjustStock` share them. */
export async function prepareAdjustStock(db: Firestore, input: StockAdjustmentInput): Promise<StockAdjustmentAccounts> {
  const { workspaceId, date } = input;
  if (input.inventoryAccountId === input.offsetAccountId) throw new StockAdjustmentError(400, 'Choose an offset account other than the Inventory account');
  await assertPeriodOpen(db, workspaceId, date, input.user.uid, WORLDS_UNKNOWN);
  const accounts = await validateWorkspaceAccounts(db, workspaceId, [input.inventoryAccountId, input.offsetAccountId]);
  const inventoryAcc = accounts.get(input.inventoryAccountId);
  const offsetAcc = accounts.get(input.offsetAccountId);
  if (!inventoryAcc || !offsetAcc) throw new StockAdjustmentError(400, 'Choose accounts from this workspace');
  const historyKept = await stockMovesReady(db);
  let budgetWarnings: BudgetWarning[] = [];
  // A location count needs its location-specific opening quantity; defer that uncommon plan to
  // the posting's established stock-history check rather than budget against the total item count.
  if (!(input.kind === 'count' && input.locationId)) {
    const itemDocs = await Promise.all(input.changes.map(change => db.collection('inventory').doc(change.itemId).get()));
    const changes = input.changes.flatMap((change, i) => {
      const item = itemDocs[i].data();
      if (!item || item.workspaceId !== workspaceId) return [];
      const before = Number(item.quantityAtHand) || 0;
      const delta = input.kind === 'count' ? Number(change.counted) - before : Number(change.quantityChange) || 0;
      const valueCents = valueOfUnits(delta, unitMicroOf(input.kind, change, item));
      return valueCents ? [{ accountId: inventoryAcc.id, amountCents: valueCents }, { accountId: offsetAcc.id, amountCents: -valueCents }] : [];
    });
    if (changes.length) {
      const planned = { id: 'stock-adjustment-budget-preview', workspaceId, uid: input.user.uid, date, status: 'completed', type: 'journal', currency: String(input.wsData?.currency || ''), totalAmountCents: Math.abs(changes.filter(x => x.amountCents > 0).reduce((a, x) => a + x.amountCents, 0)), lines: changes } as unknown as LedgerTransaction;
      budgetWarnings = await budgetWarningsFor(db, workspaceId, input.wsData as Record<string, unknown>, [planned]);
    }
  }
  return { inventoryAcc: { id: inventoryAcc.id, name: inventoryAcc.name }, offsetAcc: { id: offsetAcc.id, name: offsetAcc.name }, currency: booksCurrency(input.wsData), historyKept, budgetWarnings };
}

export async function adjustStock(db: Firestore, input: StockAdjustmentInput): Promise<StockAdjustmentResult> {
  const prepared = await prepareAdjustStock(db, input);
  return db.runTransaction(t => adjustStockInTransaction(db, t, input, prepared));
}

/** The write, inside a transaction the caller owns: quantities, the entry and the history together. */
export async function adjustStockInTransaction(db: Firestore, t: Transaction, input: StockAdjustmentInput, prepared: StockAdjustmentAccounts): Promise<StockAdjustmentResult> {
  const { workspaceId, date, kind } = input;
  const { inventoryAcc, offsetAcc, currency, historyKept } = prepared;
  // M-21 step 2: while the workspace posts at the standard, the stock is carried at quantity × standard in the
  // books, so an adjust/count/manual-purchase that posts Inventory at the item's actual cost (unitCostCents)
  // would leave the account out of step with the standard-valued stock. These paths were not converted to the
  // standard basis, so they are refused for standard items until they are.
  const ws = await workspaceIn(db, t, workspaceId) as Record<string, unknown> | undefined;
  const standardizing = isStandardizing(ws);
  if (input.locationId) {
    const locNodes = (
      await t.get(db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', 'location'))
    ).docs.map(d => ({ ...d.data(), id: d.id }) as unknown as DimensionNode);
    const resolved = resolveLocationNode(input.locationId, locNodes);
    if (isConsignorLocationNode(resolved)) {
      throw new StockAdjustmentError(
        400,
        `Location ${resolved.description || resolved.id} holds supplier-owned stock — use Consignment receive or return instead of Adjust stock.`,
      );
    }
  }
  {
    const refs = input.changes.map(c => db.collection('inventory').doc(c.itemId));
    const snaps = await Promise.all(refs.map(r => t.get(r)));
    // W-01: a count at one location is compared with what is there, not with the item's total
    const atLocation = new Map<string, number>();
    if (kind === 'count' && input.locationId && historyKept) {
      for (const change of input.changes) {
        const history = (await t.get(db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('itemId', '==', change.itemId))).docs.map(d => d.data() as StockMove);
        atLocation.set(change.itemId, stockByLocation(history).get(input.locationId) || 0);
      }
    }
    const moves: StockAdjustmentResult['items'] = [];
    const updates: Array<{ ref: typeof refs[number]; data: Record<string, unknown> }> = [];

    input.changes.forEach((change, i) => {
      const snap = snaps[i];
      const item = snap.exists ? snap.data() || {} : null;
      // another workspace's item answers like a missing one
      if (!item || item.workspaceId !== workspaceId) throw new StockAdjustmentError(404, `Item ${change.itemId} not found`);
      // M-21 step 2: refuse standard items while the workspace posts at the standard (see above)
      if (standardizing && validStandardCost(item.standardCostCents) !== null) {
        throw new StockAdjustmentError(409, `${item.name || change.itemId} is valued at its standard cost and this workspace posts at the standard. Stock counts, adjustments and manual purchases post at the standard carrying basis (with the variance to the variance account), which is not supported yet: turn standard-cost posting off, or change the item's standard to none.`);
      }
      const before = new Decimal(Number(item.quantityAtHand) || 0);
      const countedFrom = kind === 'count' && input.locationId ? new Decimal(atLocation.get(change.itemId) || 0) : before;
      const delta = kind === 'count' ? new Decimal(Number(change.counted)).minus(countedFrom) : new Decimal(Number(change.quantityChange) || 0);
      if (delta.isZero()) return;
      const after = before.plus(delta);
      if (after.lt(0)) throw new StockAdjustmentError(400, `${item.name || change.itemId}: only ${before.toNumber()} on hand, cannot remove ${delta.abs().toNumber()}`);
      const unitMicro = unitMicroOf(kind, change, item);
      if (unitMicro <= 0 && kind !== 'count') throw new StockAdjustmentError(400, `${item.name || change.itemId} has no cost; set its unit cost first`);
      const valueCents = valueOfUnits(delta.toNumber(), unitMicro);
      const average = averageAfter(before.toNumber(), unitCostMicroCentsOf(item), delta.toNumber(), valueCents);
      const data: Record<string, unknown> = { quantityAtHand: after.toNumber(), ...costFields(average), updatedAt: FieldValue.serverTimestamp() };
      moves.push({ itemId: change.itemId, name: String(item.name || change.itemId), before: before.toNumber(), after: after.toNumber(), valueCents, unitCostCents: costFields(unitMicro).unitCostCents });
      updates.push({ ref: refs[i], data });
    });

    if (moves.length === 0) throw new StockAdjustmentError(400, 'Nothing to change: the quantities are already right');
    const valueCents = moves.reduce((s, m) => s + m.valueCents, 0);
    let transactionId: string | null = null;

    if (moves.some(m => m.valueCents !== 0)) {
      const label = KIND_LABEL[kind];
      // W-01: both sides carry the place, so its own books balance and its Inventory is what stands in it
      const place = input.locationId ? { dimensions: { location: input.locationId } } : {};
      const lines = moves.filter(m => m.valueCents !== 0).map((m, n) => ({
        id: `line-${n + 1}`,
        accountId: inventoryAcc.id,
        accountName: inventoryAcc.name,
        amountCents: m.valueCents,
        description: `${m.name}: ${m.before} → ${m.after}`,
        ...place,
      }));
      lines.push({ id: `line-${lines.length + 1}`, accountId: offsetAcc.id, accountName: offsetAcc.name, amountCents: -valueCents, description: input.reason ? `${label}: ${input.reason}` : label, ...place });
      const planned = {
        id: 'stock-adjustment-budget-plan', workspaceId, uid: input.user.uid, date, status: 'completed', type: 'journal', currency,
        totalAmountCents: Math.abs(valueCents), lines,
      } as unknown as LedgerTransaction;
      const warnings = await budgetWarningsFor(db, workspaceId, ws, [planned], t);
      enforceBudgetControl(ws, warnings);
      const tx = await TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id,
        workspaceId,
        uid: input.user.uid,
        date,
        description: moves.length === 1 ? `${label}: ${moves[0].name} (${moves[0].after - moves[0].before > 0 ? '+' : ''}${moves[0].after - moves[0].before})` : `${label}: ${moves.length} items`,
        totalAmountCents: Math.abs(valueCents),
        currency,
        type: 'journal',
        status: 'approved',
        createdAt: new Date().toISOString(),
        metadata: { type: ENTRY_KIND[kind], reason: input.reason || null, items: moves.map(m => ({ itemId: m.itemId, before: m.before, after: m.after })) },
        lines,
      }, { workspaceId, user: directoryAuthorityOf(input.user), wsData: input.wsData }, undefined, t);
      transactionId = tx.id;
      await ledgerWrite(t, db.collection('transactions').doc(tx.id), { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    }
    for (const u of updates) t.update(u.ref, u.data);
    // W-02: the history of each item changed, with the entry it belongs to
    writeStockMoves(db, t, moves.map(m => ({
      workspaceId, itemId: m.itemId, itemName: m.name, date, kind,
      quantity: Number(new Decimal(m.after).minus(m.before)), quantityBefore: m.before, quantityAfter: m.after,
      unitCostCents: m.unitCostCents, valueCents: m.valueCents, transactionId, documentType: 'adjustment' as const,
      uid: input.user.uid, ...(input.locationId ? { locationId: input.locationId } : {}),
      // DIM-2 phase 3: why, as written with the adjustment
      ...(typeof input.reason === 'string' && input.reason.trim() ? { purpose: input.reason.trim().slice(0, 200) } : {}),
    })));
    return { transactionId, valueCents, items: moves };
  }
}
