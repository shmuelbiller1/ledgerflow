/**
 * EG-6 (BF-04): posting landed cost. Freight, duty or another charge (a line of a posted bill, or a manual amount
 * against an offset account) is spread over the items received on one or more bills, by value, quantity or weight
 * (the A-63 spread, src/lib/landedCostPreview.ts), and posted in ONE database transaction:
 *   - Inventory +X for each received line, with the line's labels (dimensions);
 *   - the charge account −X (the bill line's account and labels, or the manual offset account);
 *   - a value-only `landed-cost` stock move per line (quantity 0) that raises the item's average cost.
 *
 * Units already sold (decided here, not left to the repost queue): the share of a line that belongs to units of the
 * item no longer on hand goes to cost of goods sold, with the line's labels, and only the share of the units still
 * on hand goes to Inventory and the average. Why: the posting is dated on or after the item's last stock move (a
 * landed cost dated before a later move is refused), so the lf_repost_mark trigger never marks it, and a repost
 * replay only revalues sales dated after a backdated change; the sold units would never be corrected. Putting their
 * share to COGS now keeps Inventory = units on hand × average, in the same entry, with nothing left pending.
 * Which units are "sold" (review 4361811480): from the item's history in date order, each depletion after the line's
 * purchase takes its part of the pool then on hand (moving average), so stock on hand before the receipt shares the
 * sales: 100 on hand + 10 received = 110, 50 sold → 60/110 of the line's share stays in Inventory, 50/110 is COGS.
 *
 * - Idempotent: the entry id is fixed by the allocation (`landed-cost-bill-{hash of workspace, bill, line}-{n}`, or
 *   `landed-cost-manual-{hash of workspace, allocationId}-{n}`; n counts earlier undone postings; the stored charge is
 *   compared on replay). A retry
 *   finds the live entry and posts nothing (`replayed: true`). A charge line can be landed once (until undone).
 * - Dating (as `reversalDate`): the requested day (default today) when open, else today.
 * - Undo (`undoLandedCost`): reverses the entry and its stock moves together, refused once any of the items has moved
 *   since. The generic edit, void, delete and reverse paths refuse both entries (revaluationEntryLock).
 * - Home currency only: the charge (a bill in another currency is refused) and the stock values are in it.
 */
import { formatMoney } from '../../../lib/moneyFormat';
import { workspaceIn } from '../../../server/db/oneSaving';
import crypto from 'crypto';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../../lib/bookCurrency';
import { FieldValue } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { postingLock, worldValuesOfEntry } from '../../../lib/periodLock';
import { isPostable } from '../../../lib/txFilters';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { formatTzDate } from '../../../lib/calendarDate';
import { spreadCents, type SpreadBasis } from '../domain/landedCostPreview';
import { datedMoves, ownedStockMoves, type StockMove } from '../../../lib/stockMoves';
import { isStandardizing } from '../../../lib/standardCostSettings';
import { claimableTaxCents, type PurchaseTaxBooks } from '../../../lib/tax/purchaseTax';
import { shareOverLines } from '../../../kernel/templates/TransactionTemplates';
import { directoryAuthorityOf } from '../../platform/server/platformAdminDirectory';
import type { ChartAccount } from '../../../types';
import { averageAfter, unitCostMicroCentsOf } from '../../../lib/averageCost';
import { canonicalJson } from '../../../lib/auditHashChain';
import { ledgerWrite } from '../../../server/services/ledgerDoor';
import { stockMovesReady, writeStockMoves } from '../../../server/services/stockMoveService';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { budgetWarningsFor, enforceBudgetControl } from '../../../server/services/budgetGuard';
import { byCodeUnit } from '../../../lib/codeUnitOrder';

export const LANDED_COST_TYPE = 'landed-cost';
export const LANDED_COST_UNDO_TYPE = 'landed-cost-undo';
const DEAD_BILL = ['draft', 'void', 'cancelled', 'rejected'];
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const text = (v: unknown) => (typeof v === 'string' && v ? v : '');
const hash = (...parts: string[]) => crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex');
const TRANSFER_KINDS = ['transfer-in', 'transfer-out'];

/**
 * The books' currency, or a refusal. A landed cost revalues Inventory in the book's own money, so a
 * workspace that never set one cannot take one; the message says what to set.
 */
function landedCostCurrency(ws: DocumentData): string {
  const code = bookCurrencyFrom(ws);
  if (!code) throw new LandedCostError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class LandedCostError extends Error {
  constructor(readonly status: number, message: string, readonly plan?: LandedCostResult) {
    super(message);
    this.name = 'LandedCostError';
  }
}

export type LandedCharge =
  | { kind: 'bill'; billId: string; line: number }
  | { kind: 'manual'; amountCents: number; accountId: string; allocationId: string; description?: string };

export interface LandedCostInput {
  workspaceId: string;
  user: import('../../platform/server/platformAdminDirectory').DirectoryAdminUser & { email?: string; developerWorkspaceId?: string };
  charge: LandedCharge;
  receiptBillIds: string[];
  basis: SpreadBasis;
  /** for a spread by weight: each line's weight, by `{billId}:{line}` */
  weights?: Record<string, number>;
  date?: string;
  inventoryAccountId?: string;
  cogsAccountId?: string;
  /** the planHash of the plan the person reviewed: when the plan now differs, nothing is posted (409 with the new plan) */
  expectedPlanHash?: string;
  dryRun?: boolean;
}

export interface LandedCostLinePlan {
  key: string;
  billId: string;
  line: number;
  itemId: string;
  itemName: string;
  quantity: number;
  goodsCents: number;
  allocatedCents: number;
  inventoryCents: number;
  cogsCents: number;
  unitCostBeforeCents: number;
  unitCostAfterCents: number;
  dimensions?: Record<string, string>;
}

export interface LandedCostResult {
  entryId: string;
  date: string;
  movedToOpenDay: boolean;
  chargeCents: number;
  chargeAccountId: string;
  inventoryAccountId: string;
  cogsAccountId: string | null;
  lines: LandedCostLinePlan[];
  entryLines: Array<{ accountId: string; accountName?: string; amountCents: number; description: string; dimensions?: Record<string, string> }>;
  posted: boolean;
  replayed: boolean;
  dryRun: boolean;
  /** a hash of what posts (id, date, lines, unit costs): sent back as expectedPlanHash to post exactly what was reviewed */
  planHash: string;
}

type Doc = Record<string, unknown>;
type Split = { amountCents?: number; accountId?: string; description?: string; itemId?: string; quantity?: number; landedCost?: boolean; dimensions?: Record<string, string> };

/** EG-6 review: a hash of the exact charge (and workspace), so no two charges share an id; the stored charge is checked on replay. */
export const landedCostBaseId = (workspaceId: string, charge: LandedCharge) =>
  charge.kind === 'bill' ? `landed-cost-bill-${hash(workspaceId, charge.billId, String(charge.line)).slice(0, 32)}` : `landed-cost-manual-${hash(workspaceId, charge.allocationId).slice(0, 32)}`;
function sameCharge(a: LandedCharge | undefined, b: LandedCharge): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === 'bill' && b.kind === 'bill') return a.billId === b.billId && a.line === b.line;
  return a.kind === 'manual' && b.kind === 'manual' && a.allocationId === b.allocationId;
}
export const landedCostUndoId = (entryId: string) => `${entryId}-undo`;

/** The allocation's entry id for this attempt: the live one (a retry), or the next free one. */
async function allocationEntryId(db: Firestore, t: DbTransaction, base: string): Promise<{ id: string; live: Doc | null }> {
  for (let n = 0; n < 50; n++) {
    const id = `${base}-${n}`;
    const [entry, undo] = await t.getAll(db.collection('transactions').doc(id), db.collection('transactions').doc(landedCostUndoId(id)));
    if (!entry.exists) return { id, live: null };
    if (!undo.exists) return { id, live: entry.data() || {} };
  }
  throw new LandedCostError(409, 'This charge has been landed and undone too many times; enter it as a manual amount');
}

async function accountsOf(db: Firestore, t: DbTransaction, workspaceId: string): Promise<ChartAccount[]> {
  return (await t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs
    .map(d => ({ ...d.data(), id: d.id }) as ChartAccount).filter(a => !a.isArchived);
}

/**
 * EG-6 review: the account for a role, as the posting code finds it: the one asked for, else the workspace's mapping
 * (defaultAccountMappings, the keys billPosting and invoicePosting use), else the only account of that role. With
 * several and no mapping the caller must choose, rather than taking whichever sorts first.
 */
function roleAccount(accounts: ChartAccount[], mappings: Record<string, string>, role: 'inventory' | 'cogs', keys: string[], asked: string | undefined, what: string): ChartAccount {
  const ofRole = accounts.filter(a => resolveAccountRole(a) === role);
  if (asked) {
    const acc = ofRole.find(a => a.id === asked);
    if (!acc) throw new LandedCostError(400, `Choose ${what} from this workspace`);
    return acc;
  }
  for (const key of keys) {
    const acc = ofRole.find(a => a.id === mappings[key]);
    if (acc) return acc;
  }
  if (ofRole.length === 1) return ofRole[0];
  throw new LandedCostError(400, ofRole.length ? `This workspace has several ${what}s and none is mapped: choose one` : `Add ${what} to the chart of accounts`);
}
const INVENTORY_KEYS = ['inventory', 'stock', 'inventory asset'];
const COGS_KEYS = ['cogs', 'cost of goods sold', 'direct costs'];

/**
 * The share of a received line's units still on hand. The line's units r follow the item's history in date order
 * (datedMoves: the pool before and after each move as dated, not as written): each depletion takes its part of the
 * pool then on hand (r × out / pool); a sale's reversal or a customer's return gives back what that sale line took
 * (per unit, by the invoice line it names); the line's own reversal or return to the vendor takes its units out.
 * Share = r / the units the line brought in net.
 * Round 2 review: 10 in, 5 sold, the sale reversed → 1.0; 10 in 10-01, 10 in 10-02 (written later), 5 sold 10-03 → 0.75.
 */
export function remainingShare(moves: Array<StockMove & { id?: string }>, billId: string, line: number): number {
  const sorted = datedMoves(moves);
  const own = (m: StockMove) => Number(m.documentLine) === line && ((m.documentType === 'bill' && m.documentId === billId) || m.sourceBillId === billId);
  const start = sorted.findIndex(m => m.kind === 'purchase' && own(m));
  if (start < 0) return 0;
  const saleKey = (m: StockMove) => text(m.documentLineId) || `${text(m.documentType)}:${text(m.documentId)}`;
  const taken = new Map<string, { units: number; share: number }>();
  let r = 0;
  let received = 0;
  for (const m of sorted.slice(start)) {
    const q = Number(m.quantity) || 0;
    if (q === 0 || TRANSFER_KINDS.includes(m.kind)) continue;
    if (own(m)) { r = Math.max(0, r + q); received += q; continue; }
    const pool = Number(m.quantityBefore) || 0;
    if (q < 0) {
      const out = pool <= 0 ? r : Math.min(r, r * -q / pool);
      r -= out;
      if (m.kind === 'sale') {
        const was = taken.get(saleKey(m)) || { units: 0, share: 0 };
        taken.set(saleKey(m), { units: was.units - q, share: was.share + out });
      }
    } else if (m.kind === 'sale-reversal' || m.kind === 'return') {
      const was = taken.get(saleKey(m));
      if (was && was.units > 0) {
        const units = Math.min(q, was.units);
        const back = was.share * units / was.units;
        r += back;
        taken.set(saleKey(m), { units: was.units - units, share: was.share - back });
      }
    }
  }
  return received <= 0 ? 0 : Math.min(1, Math.max(0, r / received));
}

/** What the charge is: its amount, account and labels. */
async function readCharge(db: Firestore, t: DbTransaction, input: LandedCostInput, accounts: ChartAccount[], currency: string, books: PurchaseTaxBooks) {
  const c = input.charge;
  if (c.kind === 'manual') {
    if (!Number.isSafeInteger(c.amountCents) || c.amountCents <= 0) throw new LandedCostError(400, 'The amount to land is whole cents above zero');
    const acc = accounts.find(a => a.id === c.accountId);
    if (!acc) throw new LandedCostError(400, 'Choose the offset account from this workspace');
    return { cents: c.amountCents, account: acc, dimensions: undefined, label: text(c.description) || 'Landed cost' };
  }
  const snap = await t.get(db.collection('bills').doc(c.billId));
  const bill = snap.exists ? snap.data() || {} : null;
  if (!bill || bill.workspaceId !== input.workspaceId) throw new LandedCostError(404, `Bill ${c.billId} not found`);
  if (DEAD_BILL.includes(String(bill.status))) throw new LandedCostError(400, `Bill ${text(bill.number) || c.billId} is ${bill.status}: only a posted bill's charge can be landed`);
  if (String(bill.currency || currency).toUpperCase() !== currency.toUpperCase()) throw new LandedCostError(400, `Bill ${text(bill.number) || c.billId} is in ${bill.currency}: land a charge in ${currency} (enter it as a manual amount in ${currency})`);
  const split = ((bill.splits as Split[] | undefined) || [])[c.line];
  if (!split) throw new LandedCostError(400, `Bill ${text(bill.number) || c.billId} has no line ${c.line + 1}`);
  if (split.itemId || split.landedCost) throw new LandedCostError(400, `Line ${c.line + 1} of bill ${text(bill.number) || c.billId} is ${split.itemId ? 'an item line' : 'already spread over that bill\'s items'}: choose a freight, duty or other charge line`);
  // round 2 review: the line's net expense as the bill posting booked it (buildBillLines: amount − tax, spread over the
  // lines by their amounts), so a tax-inclusive 120.00 with 20.00 tax lands 100.00 and the tax stays reclaimable
  const splits = (bill.splits as Split[] | undefined) || [];
  const net = Math.round(Number(bill.amountCents) || 0) - Math.round(claimableTaxCents(books, bill as never) || 0);
  const cents = shareOverLines(net, splits.map(x => Math.round(Number(x.amountCents) || 0)))[c.line] || 0;
  if (cents <= 0) throw new LandedCostError(400, 'The charge line has no amount to land');
  // EG-6 review: a live posting is one that is neither a reversal, nor marked reversed, nor reversed by another entry
  const postings = (await t.get(db.collection('transactions').where('workspaceId', '==', input.workspaceId).where('metadata.billId', '==', c.billId))).docs
    .map(d => ({ id: d.id, data: d.data() })).filter(d => isPostable(d.data as never));
  const reversedIds = new Set(postings.map(d => text(d.data.metadata?.reversesTxId)).filter(Boolean));
  const posted = postings.some(d => !d.data.metadata?.reversesTxId && !d.data.reversalEventId && !reversedIds.has(d.id));
  if (!posted) throw new LandedCostError(400, `Bill ${text(bill.number) || c.billId} is not in the books yet: post it first`);
  const acc = accounts.find(a => a.id === split.accountId);
  if (!acc) throw new LandedCostError(400, 'The charge line\'s account is not in this workspace');
  return { cents, account: acc, dimensions: split.dimensions, label: `${text(split.description) || 'Charge'} (bill ${text(bill.number) || c.billId})` };
}

/** Works out (and unless a dry run, writes) one allocation in the transaction `t`. Every read is made again per attempt. */
export async function landInTransaction(db: Firestore, t: DbTransaction, input: LandedCostInput): Promise<LandedCostResult> {
  const { workspaceId, user } = input;
  const ws = await workspaceIn(db, t, workspaceId) || {};
  // landed cost posts an entry into these books: the amounts are in the book's currency, never a guessed one
  const currency = landedCostCurrency(ws);
  const today = formatTzDate(new Date(), text(ws.timezone) || 'UTC');
  // M-21 step 2: a landed cost raises Inventory and the item's actual cost with no variance line. Under
  // standard-cost posting the books carry the stock at the standard, so a landed cost would put Inventory out
  // of step with the standard-valued stock. It was not converted to the standard basis, so it is refused while
  // the setting is on.
  if (isStandardizing(ws as Record<string, unknown>)) {
    throw new LandedCostError(409, 'This workspace posts at the standard cost. Landed cost posts Inventory at the actual cost with no variance line, which is not supported while standard-cost posting is on: turn it off, or land the cost before enabling it.');
  }
  const { id: entryId, live } = await allocationEntryId(db, t, landedCostBaseId(workspaceId, input.charge));
  if (live) {
    const m = (live.metadata || {}) as Doc;
    if (live.workspaceId !== workspaceId || !sameCharge(m.charge as LandedCharge | undefined, input.charge)) throw new LandedCostError(409, 'This allocation id was used for another charge; send a new one');
    return {
      entryId, date: String(live.date), movedToOpenDay: Boolean(m.movedToOpenDay), chargeCents: Number(m.chargeCents) || 0, chargeAccountId: text(m.chargeAccountId),
      inventoryAccountId: text(m.inventoryAccountId), cogsAccountId: text(m.cogsAccountId) || null, lines: (m.allocation as LandedCostLinePlan[]) || [],
      entryLines: ((live.lines as LandedCostResult['entryLines']) || []), posted: false, replayed: true, dryRun: Boolean(input.dryRun), planHash: text(m.planHash),
    };
  }
  const accounts = await accountsOf(db, t, workspaceId);
  const charge = await readCharge(db, t, input, accounts, currency, ws);
  if (resolveAccountRole(charge.account) === 'inventory') throw new LandedCostError(400, 'The charge cannot come from an Inventory account');
  const mappings = (ws.defaultAccountMappings || {}) as Record<string, string>;
  const inventoryAcc = roleAccount(accounts, mappings, 'inventory', INVENTORY_KEYS, input.inventoryAccountId, 'an Inventory account');

  // the received lines: each item line of the chosen bills, at what its stock moves brought in (net of reversals)
  const recv: Array<Omit<LandedCostLinePlan, 'allocatedCents' | 'inventoryCents' | 'cogsCents' | 'unitCostBeforeCents' | 'unitCostAfterCents' | 'itemName'> & { weight: number }> = [];
  for (const billId of [...new Set(input.receiptBillIds)]) {
    const snap = await t.get(db.collection('bills').doc(billId));
    const bill = snap.exists ? snap.data() || {} : null;
    if (!bill || bill.workspaceId !== workspaceId) throw new LandedCostError(404, `Bill ${billId} not found`);
    if (DEAD_BILL.includes(String(bill.status))) throw new LandedCostError(400, `Bill ${text(bill.number) || billId} is ${bill.status}: its goods are not in stock`);
    const moves = (await t.get(db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('documentId', '==', billId))).docs.map(d => d.data());
    const splits = (bill.splits as Split[] | undefined) || [];
    splits.forEach((s, line) => {
      if (!s.itemId || s.landedCost || !(Number(s.quantity) > 0)) return;
      const mine = moves.filter(m => m.documentType === 'bill' && m.itemId === s.itemId && Number(m.documentLine) === line && ['purchase', 'purchase-reversal'].includes(String(m.kind)));
      const quantity = round6(mine.reduce((sum, m) => sum + (Number(m.quantity) || 0), 0));
      if (quantity <= 0) throw new LandedCostError(400, `Line ${line + 1} of bill ${text(bill.number) || billId} has not brought its goods into stock: post the bill first`);
      const key = `${billId}:${line}`;
      const weight = Number(input.weights?.[key]);
      if (input.basis === 'weight' && !(weight >= 0 && Number.isFinite(weight))) throw new LandedCostError(400, `Give the weight of line ${line + 1} of bill ${text(bill.number) || billId}`);
      recv.push({ key, billId, line, itemId: s.itemId, quantity, goodsCents: mine.reduce((sum, m) => sum + (Number(m.valueCents) || 0), 0), weight: weight || 0, ...(s.dimensions && Object.keys(s.dimensions).length ? { dimensions: { ...s.dimensions } } : {}) });
    });
  }
  if (!recv.length) throw new LandedCostError(400, 'Choose at least one bill whose items were received');
  const weights = recv.map(r => (input.basis === 'value' ? r.goodsCents : Math.round((input.basis === 'weight' ? r.weight : r.quantity) * 1e6)));
  if (!(weights.reduce((s, w) => s + w, 0) > 0)) throw new LandedCostError(400, `The goods have no ${input.basis} to spread by; choose another basis`);
  const allocated = spreadCents(charge.cents, weights);

  // the items, their stock now, and the day of their last move
  const itemIds = [...new Set(recv.map(r => r.itemId))];
  const items = new Map<string, Doc>();
  const history = new Map<string, Array<StockMove & { id: string }>>();
  let lastMove = '';
  let seqMark = '';
  for (const itemId of itemIds) {
    const snap = await t.get(db.collection('inventory').doc(itemId));
    if (!snap.exists || snap.data()?.workspaceId !== workspaceId) throw new LandedCostError(404, `Item ${itemId} not found`);
    items.set(itemId, snap.data() || {});
    const moves = ownedStockMoves(
      (await t.get(db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('itemId', '==', itemId))).docs.map(d => ({ ...d.data(), id: d.id }) as StockMove & { id: string }),
    );
    history.set(itemId, moves);
    for (const m of moves) {
      const day = String(m.date || '').slice(0, 10);
      if (day > lastMove) lastMove = day;
      if (String(m.seq || '') > seqMark) seqMark = String(m.seq || '');
    }
  }
  let date = (input.date || today).slice(0, 10);
  if (date > today) throw new LandedCostError(400, `A landed cost cannot be dated after today (${today}): it changes the cost of stock on hand now`);
  const lock = postingLock(date, ws as never, user.uid, worldValuesOfEntry({ lines: recv.map(r => ({ dimensions: r.dimensions })) }, ws as never));
  if (lock) date = today;
  if (lastMove > date) throw new LandedCostError(400, `The stock of these items changed on ${lastMove}, after ${date}: date the landed cost on or after that day`);

  const lines: LandedCostLinePlan[] = [];
  const afterMicroByItem = new Map<string, number>();
  const beforeMicroByItem = new Map<string, number>();
  for (const itemId of itemIds) {
    const item = items.get(itemId) || {};
    const onHand = Number(item.quantityAtHand) || 0;
    const beforeMicro = unitCostMicroCentsOf(item);
    const before = Math.round(Number(item.unitCostCents) || 0);
    beforeMicroByItem.set(itemId, beforeMicro);
    const mine = recv.map((r, i) => ({ r, cents: allocated[i] })).filter(x => x.r.itemId === itemId);
    const plans = mine.map(({ r, cents }): LandedCostLinePlan => {
      // EG-6 review: the sold share comes from the history (the pool each later sale took its part of), so stock
      // that was on hand before the receipt shares the sales with it
      const inventoryCents = onHand <= 0 ? 0 : Math.round(cents * remainingShare(history.get(itemId) || [], r.billId, r.line));
      return { key: r.key, billId: r.billId, line: r.line, itemId, quantity: r.quantity, goodsCents: r.goodsCents, ...(r.dimensions ? { dimensions: r.dimensions } : {}), itemName: String(item.name || itemId), allocatedCents: cents, inventoryCents, cogsCents: cents - inventoryCents, unitCostBeforeCents: before, unitCostAfterCents: before };
    });
    const into = plans.reduce((s, p) => s + p.inventoryCents, 0);
    // OPEN-126: average in micro-cents (matching cogsStockService / repostService) so small landed
    // costs on large quantities never round to zero or wipe out the exact micro-cent average.
    const afterMicro = averageAfter(onHand, beforeMicro, 0, into);
    const after = Math.round(afterMicro / 1_000_000);
    afterMicroByItem.set(itemId, afterMicro);
    for (const p of plans) lines.push({ ...p, unitCostAfterCents: after });
  }
  lines.sort((a, b) => recv.findIndex(r => r.key === a.key) - recv.findIndex(r => r.key === b.key));
  const cogsAcc = lines.some(l => l.cogsCents !== 0) ? roleAccount(accounts, mappings, 'cogs', COGS_KEYS, input.cogsAccountId, 'a Cost of Goods Sold account') : undefined;

  const entryLines: LandedCostResult['entryLines'] = [];
  for (const l of lines) {
    const dims = l.dimensions ? { dimensions: { ...l.dimensions } } : {};
    if (l.inventoryCents) entryLines.push({ accountId: inventoryAcc.id, accountName: inventoryAcc.name, amountCents: l.inventoryCents, description: `${l.itemName}: landed cost`, ...dims });
    if (l.cogsCents && cogsAcc) entryLines.push({ accountId: cogsAcc.id, accountName: cogsAcc.name, amountCents: l.cogsCents, description: `${l.itemName}: landed cost of units already sold`, ...dims });
  }
  // a bill's charge comes off the labels of its own line; an amount typed in has none, so it carries those of the goods it
  // landed on, and each warehouse's books stay in balance
  const from = new Map<string, { cents: number; dimensions?: Record<string, string> }>();
  for (const l of input.charge.kind === 'bill' ? [{ dimensions: charge.dimensions, allocatedCents: charge.cents }] : lines) {
    const dimensions = l.dimensions && Object.keys(l.dimensions).length ? { ...l.dimensions } : undefined;
    const key = canonicalJson(dimensions || {});
    from.set(key, { cents: (from.get(key)?.cents || 0) + l.allocatedCents, ...(dimensions ? { dimensions } : {}) });
  }
  for (const { cents, ...labels } of from.values()) if (cents) entryLines.push({ accountId: charge.account.id, accountName: charge.account.name, amountCents: -cents, description: charge.label, ...labels });
  const result: LandedCostResult = {
    entryId, date, movedToOpenDay: Boolean(lock), chargeCents: charge.cents, chargeAccountId: charge.account.id, inventoryAccountId: inventoryAcc.id,
    cogsAccountId: cogsAcc?.id || null, lines, entryLines, posted: false, replayed: false, dryRun: Boolean(input.dryRun), planHash: '',
  };
  result.planHash = hash(JSON.stringify({ entryId, date, entryLines, lines: lines.map(l => [l.key, l.allocatedCents, l.inventoryCents, l.cogsCents, l.unitCostBeforeCents, l.unitCostAfterCents, afterMicroByItem.get(l.itemId) ?? 0]) })).slice(0, 32);
  if (input.dryRun) return result;
  // EG-6 review: post only what was reviewed
  if (input.expectedPlanHash && input.expectedPlanHash !== result.planHash) throw new LandedCostError(409, 'What would post has changed since it was reviewed (stock, costs or the date moved): review it again', { ...result, dryRun: true });

  const ref = db.collection('transactions').doc(entryId);
  const tx = await TransactionValidator.validateAndPrepare({
    id: entryId, workspaceId, uid: user.uid, date, currency, exchangeRate: 1, type: 'journal', status: 'completed',
    description: `Landed cost: ${charge.label}`, totalAmountCents: charge.cents, createdAt: new Date().toISOString(),
    metadata: {
      type: LANDED_COST_TYPE, charge: input.charge, ...(input.charge.kind === 'bill' ? { chargeBillId: input.charge.billId } : {}),
      receiptBillIds: [...new Set(input.receiptBillIds)], basis: input.basis, chargeCents: charge.cents, chargeAccountId: charge.account.id,
      inventoryAccountId: inventoryAcc.id, cogsAccountId: cogsAcc?.id || null, movedToOpenDay: Boolean(lock), requestedDate: input.date || null,
      itemIds, allocation: lines, planHash: result.planHash, seqMark,
      costBefore: Object.fromEntries(itemIds.map(id => [id, Math.round(Number(items.get(id)?.unitCostCents) || 0)])),
      costMicroBefore: Object.fromEntries(itemIds.map(id => [id, beforeMicroByItem.get(id) ?? unitCostMicroCentsOf(items.get(id))])),
    },
    lines: entryLines.map((l, i) => ({ id: `line-${i + 1}`, ...l })),
  }, { workspaceId, user: directoryAuthorityOf(user), wsData: ws as never }, undefined, t);
  // The final journal reflects stock changes and the actual posting date on every retry.
  enforceBudgetControl(ws, await budgetWarningsFor(db, workspaceId, ws, [tx], t));
  // not metadata.billId: that names a bill's own posting (billPosting.ts), which this entry is not
  await ledgerWrite(t, ref, { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() } as never);
  // one move per item and warehouse (its lines together), so each one's history is worth what its Inventory says
  const placeOf = (l: LandedCostLinePlan) => l.dimensions?.location || '';
  writeStockMoves(db, t, itemIds.flatMap(itemId => [...new Set(lines.filter(l => l.itemId === itemId).map(placeOf))].map(locationId => {
    const mine = lines.filter(l => l.itemId === itemId && placeOf(l) === locationId);
    const valueCents = mine.reduce((s, l) => s + l.inventoryCents, 0);
    const onHand = Number(items.get(itemId)?.quantityAtHand) || 0;
    const one = mine.length === 1 ? mine[0] : null;
    const bills = [...new Set(mine.map(l => l.billId))];
    return {
      workspaceId, itemId, itemName: mine[0].itemName, date, kind: 'landed-cost' as const, quantity: 0, quantityBefore: onHand, quantityAfter: onHand,
      unitCostCents: mine[0].unitCostAfterCents, valueCents, transactionId: entryId, documentType: 'bill' as const,
      ...(bills.length === 1 ? { documentId: bills[0] } : {}), ...(one ? { documentLine: one.line } : {}), ...(one?.dimensions ? { labels: { ...one.dimensions } } : {}), ...(locationId ? { locationId } : {}), uid: user.uid,
    };
  })).filter(m => m.valueCents !== 0));
  for (const itemId of itemIds) {
    const afterMicro = afterMicroByItem.get(itemId);
    const beforeMicro = beforeMicroByItem.get(itemId);
    const after = lines.find(l => l.itemId === itemId)?.unitCostAfterCents;
    if (after !== undefined && afterMicro !== undefined && (afterMicro !== beforeMicro || after !== Math.round(Number(items.get(itemId)?.unitCostCents) || 0))) {
      t.update(db.collection('inventory').doc(itemId), { unitCostCents: after, unitCostMicroCents: afterMicro, updatedAt: FieldValue.serverTimestamp() });
    }
  }
  await writeServerAuditLog({
    workspaceId, uid: user.uid, email: user.email, action: 'landed-cost', entityType: 'transaction', entityId: entryId,
    details: { description: `Landed cost ${formatMoney(charge.cents, currency)} (${charge.label}) by ${input.basis} over ${lines.length} line(s)`, date, movedToOpenDay: Boolean(lock), lines: lines.map(l => ({ key: l.key, itemId: l.itemId, allocatedCents: l.allocatedCents, inventoryCents: l.inventoryCents, cogsCents: l.cogsCents, unitCostBeforeCents: l.unitCostBeforeCents, unitCostAfterCents: l.unitCostAfterCents })) },
  }, { db, tx: t });
  return { ...result, posted: true };
}

/** POST /api/v1/inventory/landed-cost: the allocation's plan (dryRun) or its posting, in one transaction. */
export async function postLandedCost(db: Firestore, input: LandedCostInput): Promise<LandedCostResult> {
  await prepareLandedCost(db, input);
  return db.runTransaction(t => landInTransaction(db, t, input));
}


/** Read-only plan used by policy preflights; actual posting recalculates and validates its plan hash. */
export async function previewLandedCostPlan(db: Firestore, input: LandedCostInput): Promise<LandedCostResult> {
  await prepareLandedCost(db, input);
  return db.runTransaction(t => landInTransaction(db, t, { ...input, dryRun: true }));
}

/** The input and stock-history checks ahead of the write (read-only). */
export async function prepareLandedCost(db: Firestore, input: LandedCostInput): Promise<void> {
  if (!['value', 'quantity', 'weight'].includes(input.basis)) throw new LandedCostError(400, 'Spread the costs by value, by quantity or by weight');
  if (input.charge.kind === 'manual' && !/^[A-Za-z0-9_-]{8,80}$/.test(input.charge.allocationId)) throw new LandedCostError(400, 'A manual landed cost needs an allocation id (8–80 letters, digits, - or _)');
  await stockMovesReady(db);
}

export interface LandedCostUndoResult { entryId: string; undoEntryId: string; date: string; movedToOpenDay: boolean; replayed: boolean }

/** POST /api/v1/inventory/landed-cost/:entryId/undo: reverses the entry and its stock moves together. */
export interface LandedCostUndoInput { workspaceId: string; user: LandedCostInput['user']; entryId: string }

export async function undoLandedCost(db: Firestore, input: LandedCostUndoInput): Promise<LandedCostUndoResult> {
  await stockMovesReady(db);
  return db.runTransaction(t => undoLandedCostInTransaction(db, t, input));
}

/**
 * Live (not undone) landed-cost entries that reference `billId` either as the charge bill
 * (`metadata.chargeBillId`) or as one of the receipt bills (`metadata.receiptBillIds`).
 * Used by bill mutation guards so a bill already landed cannot be voided, deleted, or repriced.
 */
export async function liveLandedCostsForBill(
  db: Firestore,
  workspaceId: string,
  billId: string,
  reader?: Pick<DbTransaction, 'get'>,
): Promise<Array<{ id: string; role: 'charge' | 'receipt' }>> {
  const getQuery = (q: ReturnType<ReturnType<Firestore['collection']>['where']>) =>
    reader ? reader.get(q) : q.get();
  const [landedSnap, undoSnap] = await Promise.all([
    getQuery(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', LANDED_COST_TYPE)),
    getQuery(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', LANDED_COST_UNDO_TYPE)),
  ]);
  const undone = new Set<string>();
  for (const d of undoSnap.docs) {
    const meta = (d.data()?.metadata || {}) as Record<string, unknown>;
    if (typeof meta.undoesLandedCost === 'string') undone.add(meta.undoesLandedCost);
    if (typeof meta.reversesTxId === 'string') undone.add(meta.reversesTxId);
  }
  const hits: Array<{ id: string; role: 'charge' | 'receipt' }> = [];
  for (const d of landedSnap.docs) {
    if (undone.has(d.id)) continue;
    const data = d.data() || {};
    if (data.reversalEventId) continue;
    const meta = (data.metadata || {}) as Record<string, unknown>;
    if (meta.chargeBillId === billId) hits.push({ id: d.id, role: 'charge' });
    else if (Array.isArray(meta.receiptBillIds) && meta.receiptBillIds.includes(billId)) hits.push({ id: d.id, role: 'receipt' });
  }
  return hits;
}

/** The write, inside a transaction the caller owns. */
export async function undoLandedCostInTransaction(db: Firestore, t: DbTransaction, input: LandedCostUndoInput): Promise<LandedCostUndoResult> {
  const { workspaceId, user, entryId } = input;
  {
    const ref = db.collection('transactions').doc(entryId);
    const undoRef = db.collection('transactions').doc(landedCostUndoId(entryId));
    const [snap, undoSnap] = await t.getAll(ref, undoRef);
    const entry = snap.exists ? snap.data() || {} : null;
    if (!entry || entry.workspaceId !== workspaceId || entry.metadata?.type !== LANDED_COST_TYPE) throw new LandedCostError(404, 'Landed cost entry not found');
    const ws = await workspaceIn(db, t, workspaceId) || {};
    const today = formatTzDate(new Date(), text(ws.timezone) || 'UTC');
    if (undoSnap.exists) return { entryId, undoEntryId: undoRef.id, date: String(undoSnap.data()?.date), movedToOpenDay: Boolean(undoSnap.data()?.metadata?.movedToOpenDay), replayed: true };
    const meta = entry.metadata as Doc;
    const itemIds = (meta.itemIds as string[]) || [];
    const own: Doc[] = [];
    const items = new Map<string, Doc>();
    for (const itemId of itemIds) {
      const moves = ownedStockMoves(
        (await t.get(db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('itemId', '==', itemId))).docs.map(d => d.data() as StockMove & Doc),
      );
      const mine = moves.filter(m => m.transactionId === entryId);
      own.push(...mine);
      // EG-6 review: against the posting's own mark (the item's last move when it posted), so a landed cost that put
      // everything to COGS (and so wrote no move) can still be undone
      const mark = text(meta.seqMark) || mine.map(m => String(m.seq || '')).sort(byCodeUnit).pop() || '';
      const later = moves.filter(m => m.transactionId !== entryId && String(m.seq || '') > mark);
      const name = String(mine[0]?.itemName || itemId);
      if (later.length) throw new LandedCostError(409, `${name} has moved since the landed cost was posted (${String(later[0].kind)} on ${String(later[0].date).slice(0, 10)}): it can no longer be undone as a whole; post a correcting landed cost instead`);
      const itemSnap = await t.get(db.collection('inventory').doc(itemId));
      items.set(itemId, itemSnap.data() || {});
    }
    const original = String(entry.date || today).slice(0, 10);
    const lock = postingLock(original, ws as never, user.uid, worldValuesOfEntry(entry as never, ws as never));
    const date = lock ? today : original;
    const lines = ((entry.lines as Array<Doc>) || []).map((l, i) => ({
      id: `line-${i + 1}`, accountId: String(l.accountId), ...(l.accountName ? { accountName: String(l.accountName) } : {}), amountCents: -Number(l.amountCents),
      description: `Undo: ${String(l.description || '')}`, ...(l.dimensions ? { dimensions: l.dimensions as Record<string, string> } : {}),
    }));
    const tx = await TransactionValidator.validateAndPrepare({
      id: undoRef.id, workspaceId, uid: user.uid, date, currency: landedCostCurrency({ ...ws, currency: String(entry.currency || ws.currency || '') }), exchangeRate: 1, type: 'journal', status: 'completed',
      description: `Undo of ${String(entry.description || 'landed cost')}`, totalAmountCents: Number(entry.totalAmountCents) || 0, createdAt: new Date().toISOString(),
      metadata: { type: LANDED_COST_UNDO_TYPE, reversesTxId: entryId, undoesLandedCost: entryId, entryDate: original, movedToOpenDay: Boolean(lock), itemIds },
      lines,
    }, { workspaceId, user: directoryAuthorityOf(user), wsData: ws as never }, undefined, t);
    await ledgerWrite(t, undoRef, { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() } as never);
    const back = new Map<string, number>();
    writeStockMoves(db, t, own.map(m => {
      const itemId = String(m.itemId);
      const item = items.get(itemId) || {};
      const onHand = Number(item.quantityAtHand) || 0;
      back.set(itemId, (back.get(itemId) || 0) + (Number(m.valueCents) || 0));
      return {
        workspaceId, itemId, itemName: String(m.itemName || ''), date, kind: 'landed-cost' as const, quantity: 0, quantityBefore: onHand, quantityAfter: onHand,
        unitCostCents: Math.round(Number(item.unitCostCents) || 0), valueCents: -(Number(m.valueCents) || 0), transactionId: undoRef.id,
        documentType: 'bill' as const, ...(m.documentId ? { documentId: String(m.documentId) } : {}), ...(m.documentLine !== undefined ? { documentLine: Number(m.documentLine) } : {}),
        ...(m.labels ? { labels: m.labels as Record<string, string> } : {}), ...(m.locationId ? { locationId: String(m.locationId) } : {}), correctsTxId: entryId, uid: user.uid,
      };
    }));
    // EG-6 review: nothing has moved since, so the cost goes back exactly to what it was before (not a rounded inverse)
    const costBefore = (meta.costBefore || {}) as Record<string, number>;
    const costMicroBefore = (meta.costMicroBefore || {}) as Record<string, number>;
    for (const itemId of itemIds) {
      const item = items.get(itemId) || {};
      const currentMicro = unitCostMicroCentsOf(item);
      const wasMicro = Number.isSafeInteger(costMicroBefore[itemId]) ? costMicroBefore[itemId]
        : Number.isSafeInteger(costBefore[itemId]) ? costBefore[itemId] * 1_000_000
          : averageAfter(Number(item.quantityAtHand) || 0, currentMicro, 0, -(back.get(itemId) || 0));
      const was = Math.round(wasMicro / 1_000_000);
      if (wasMicro !== currentMicro || was !== Math.round(Number(item.unitCostCents) || 0)) {
        t.update(db.collection('inventory').doc(itemId), { unitCostCents: was, unitCostMicroCents: wasMicro, updatedAt: FieldValue.serverTimestamp() });
      }
    }
    await writeServerAuditLog({
      workspaceId, uid: user.uid, email: user.email, action: 'landed-cost-undo', entityType: 'transaction', entityId: entryId,
      details: { description: `Landed cost ${entryId} undone (${undoRef.id})`, date, movedToOpenDay: Boolean(lock) },
    }, { db, tx: t });
    return { entryId, undoEntryId: undoRef.id, date, movedToOpenDay: Boolean(lock), replayed: false };
  }
}
