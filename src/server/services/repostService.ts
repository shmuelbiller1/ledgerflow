/**
 * EG-1 step 1 (docs/design/EG-1-repost-engine.md): the repost run for `stock-cost`. For each item marked in
 * `repostQueue` (the lf_repost_mark trigger on stockMoves), ONE database transaction reads the item's history,
 * replays it in date order (ties: the order written) with the same moving-average formula as the posting
 * (averageAfter), and works out what each live sale (invoice or delivery cost of goods) and each customer
 * return (credit-return-auto, which comes back at its sale's cost) should have been valued at. An entry whose value
 * differs from what is in the books for it (the entry plus every live earlier correction of it) gets ONE adjustment
 * entry for the remaining difference, on the entry's own accounts and labels (each line scaled by the difference,
 * with its dimensions), `metadata.type: 'repost-cogs-adjust'`, no quantity, so no units move. A zero-quantity
 * `cost-repost` stock move keeps the stock ledger equal to the Inventory account; the item's cost becomes the
 * replayed average; the queue row is set clean and the audit row written, all in that same transaction.
 *
 * - Ids are deterministic (`repost-stock-cost-{item}-{entry}-{n}`, n = earlier corrections of that entry).
 * - Dating (as `reversalDate`): the corrected entry's day when it is open (or inside a lock exception), else today.
 *   With `strictLock` the key is refused instead (`blocked`, `blockedBy` = the lock date) and nothing is posted.
 * - An item whose kept history does not start from nothing (stock from before the history was kept, so no known
 *   opening average) is not repaired: refused as "history incomplete", nothing posted.
 * - Sales below zero (no meaningful average) are not corrected; they are listed for a stock count. So are returns
 *   whose sale is not in the replay, and other returns (after a delivery).
 * - One audit row per key (before, after and every correction) and one summary row per run.
 * - `dryRun` computes the same answer in a transaction that writes nothing.
 * Open-question defaults of the design are used: run on request only; the entry's day; leave below-zero sales;
 * move to today unless strictLock; adjustment entries; owners and accountants.
 */
import { formatMoney } from '../../lib/moneyFormat';
import { workspaceIn } from '../db/oneSaving';
import type { Firestore, Transaction as DbTransaction } from '../db/firestore';
import { FieldValue } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { isPostable } from '../../lib/txFilters';
import { formatTzDate } from '../../lib/calendarDate';
import type { RequestUser } from '../auth/requestUser';
import { INVOICE_COGS_TYPE } from '../../services/invoiceCogs';
import { DELIVERY_COGS_TYPE } from '../../lib/deliveries';
import { SALES_RETURN_TYPE } from '../../lib/salesReturns';
import { compareMoves, ownedStockMoves, type StockMove } from '../../lib/stockMoves';
import type { Transaction } from '../../types';
import { averageAfter, costFields, unitCostMicroCentsOf, valueOfUnits } from '../../lib/averageCost';
import { ledgerWrite } from './ledgerDoor';
import { stockMovesReady, writeStockMoves } from './stockMoveService';
import { writeServerAuditLog } from './auditLogService';
import { REPOST_COGS_TYPE, REPOST_QUEUE, STOCK_COST_KIND, repostQueueReady, type RepostQueueRow } from './repostMarker';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';

export { REPOST_COGS_TYPE };

export const HISTORY_INCOMPLETE = 'history-incomplete';
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** The books' currency, or a refusal: these amounts are kept in it, so there is no dollar default. */
function bookCurrency(workspace: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new RepostError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class RepostError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'RepostError';
  }
}

export const repostEntryId = (kind: string, key: string, correctsTxId: string, n: number) => `repost-${kind}-${key}-${correctsTxId}-${n}`;

export interface RepostCorrection {
  entryId: string;
  correctsTxId: string;
  /** what the corrected entry is: a sale's cost, or a customer return's */
  of: 'sale' | 'return' | 'adjustment';
  entryDate: string;
  date: string;
  movedToOpenDay: boolean;
  /** the account on the other side of Inventory (cost of goods, or an adjustment's offset) */
  account: string;
  /** +1 when the corrected move put value into Inventory, −1 when it took value out */
  direction: number;
  beforeCents: number;
  afterCents: number;
  deltaCents: number;
  /** the correction's lines: the corrected entry's lines (accounts and labels), each scaled by the difference */
  lines: Array<{ accountId: string; accountName?: string; amountCents: number; dimensions?: Record<string, string> }>;
}

export interface RepostState { unitCostCents: number; quantityAtHand: number; inventoryValueCents: number }

export interface RepostKeyResult {
  kind: string;
  key: string;
  name: string;
  fromDate: string;
  status: 'clean' | 'blocked' | 'refused';
  reason?: string;
  lockDate: string | null;
  blockedBy: string | null;
  movedToOpenDay: boolean;
  corrections: RepostCorrection[];
  /** entries not corrected and why (a sale below zero, a return whose sale is not known): for a stock count */
  notCorrected: Array<{ transactionId: string; date: string; reason: string }>;
  state: { before: RepostState; after: RepostState };
  posted: number;
}

export interface RepostRunInput {
  workspaceId: string;
  user: RequestUser;
  runId: string;
  dryRun?: boolean;
  strictLock?: boolean;
  keys?: string[];
  kinds?: string[];
}

export interface RepostRunResult {
  runId: string;
  dryRun: boolean;
  keys: RepostKeyResult[];
  posted: number;
  blocked: number;
  refused: number;
  /** set when every key committed but the run's summary audit row could not be written */
  summaryAuditError?: string;
}

type Entry = Transaction & { id: string };
type Move = StockMove & { id: string };

const text = (v: unknown) => (typeof v === 'string' && v ? v : '');

/** Stock changes valued at the average of their day and corrected with it: sales, customer returns, and the moves
 * an owner records on Inventory (adjustments, counts, manual cost of goods). Opening stock is a basis, like a purchase. */
const ADJUST_KINDS = ['adjustment', 'count', 'manual-cogs'];

/** What the books say beside the moves: what earlier corrections put into the stock's value per entry, the entries posted at a
 * standard cost, and the pairs of an entry and its reversal on the same day: together they are nothing. */
export interface ReplayBooks { corrected: Map<string, number>; standard: Set<string>; undone?: Set<string> }

/**
 * The replay of one item's history: the average, and what each sale, return or adjustment should have been valued at.
 * Like the posting, every move takes its value along (src/lib/averageCost.ts): the corrected one, or what is in the books
 * where nothing is corrected. So at the end the units on hand × the average is what the corrected books carry.
 */
export function replay(moves: Move[], entries: Map<string, Entry>, fromDate: string, books?: ReplayBooks) {
  const replayBooks = books ?? { corrected: new Map<string, number>(), standard: new Set<string>() };
  const byDate = [...moves].sort(compareMoves);
  const undoneLanded = new Set(moves.filter(m => m.kind === 'landed-cost' && m.correctsTxId).map(m => String(m.correctsTxId)));
  let qty = 0;
  // INV-02: the replay's average runs in micro-cent precision like the posting (the item's
  // unitCostMicroCents carries a fractional average a cent-rounded replay would lose)
  let cost = 0;
  const sales = new Map<string, { quantity: number; cents: number; back: number; backCents: number }>();
  const valued: Array<{ entry: Entry; move: Move; of: RepostCorrection['of']; date: string; cents: number }> = [];
  const notCorrected: RepostKeyResult['notCorrected'] = [];
  let refuse = '';
  for (const m of byDate) {
    const q = Number(m.quantity) || 0;
    const day = String(m.date).slice(0, 10);
    if (m.kind === 'cost-repost' || replayBooks.undone?.has(String(m.transactionId || ''))) continue;
    if (m.kind === 'revaluation') {
      // its entry revalued the quantity of that day at the old average: both may now be wrong
      if (day >= fromDate && !refuse) refuse = `it was revalued on ${day}, after the change: revalue it again instead`;
      cost = Math.round(Number(m.unitCostCents) || 0) * 1_000_000;
      continue;
    }
    if (m.kind === 'landed-cost') {
      // EG-6: a landed cost split its charge between the units on hand and those sold, as the history stood when it
      // posted. A change before it (a backdated sale or purchase) changes that split, which a cost replay cannot redo:
      // the item is refused, to be undone and landed again. An undone landed cost (both moves) changes nothing.
      if (undoneLanded.has(String(m.transactionId || '')) || m.correctsTxId) continue;
      const value = Number(m.valueCents) || 0;
      if (day >= fromDate && !refuse) refuse = `a landed cost was posted on ${day}, after the change: undo it (Landed cost → Undo) and land it again`;
      else if (qty > 0) cost = averageAfter(qty, cost, 0, value);
      else if (value !== 0 && !refuse) refuse = `a landed cost on ${day} has no stock on hand to go to in the replay: undo it and land it again`;
      continue;
    }
    const after = round6(qty + q);
    // M-21 step 2: a receipt under standard-cost posting carries its actual cost beside the standard value
    // it posted at; the replay's average keeps the actual basis (the books carry the stock at the standard)
    let value = (Number(m.actualValueCents ?? m.valueCents) || 0) + (replayBooks.corrected.get(String(m.transactionId || '')) || 0);
    const entry = m.transactionId ? entries.get(m.transactionId) : undefined;
    const meta = (entry?.metadata || {}) as Record<string, unknown>;
    if (entry && m.kind === 'sale') {
      // M-21 step 2: a sale posted at the standard carries its COGS at quantity × standard, not the moving
      // average; a backdated receipt must not reprice it. Leave standard-posted sales alone (no correction),
      // and value their returns at the standard too (set below from the move's own standard value).
      if (meta.standard === true) {
        if (day >= fromDate && !refuse) refuse = `a sale on ${day} was posted at the standard cost: the cost replay does not reprice standard-posted entries, so it cannot correct them. Revalue the stock or undo the backdated change instead.`;
        qty = after;
        continue;
      }
      if (day >= fromDate) {
        if (after < 0) notCorrected.push({ transactionId: entry.id, date: day, reason: 'sold below zero: count the stock' });
        else {
          value = valueOfUnits(q, cost);
          valued.push({ entry, move: m, of: 'sale', date: day, cents: -value });
        }
      }
      sales.set(`${text(meta.invoiceId)}|${text(meta.cogsForLineId)}`, { quantity: -q, cents: -value, back: 0, backCents: 0 });
    } else if (entry && m.kind === 'return') {
      const sale = meta.type === SALES_RETURN_TYPE ? sales.get(`${text(meta.invoiceId)}|${text(meta.returnForLineId)}`) : undefined;
      if (meta.standard === true) {
        // M-21 step 2: a return of a standard-posted sale comes back at the standard, not the average
        if (day >= fromDate && !refuse) refuse = `a return on ${day} was posted at the standard cost: the cost replay does not reprice standard-posted entries, so it cannot correct them. Revalue the stock or undo the backdated change instead.`;
        qty = after;
        continue;
      }
      if (sale) {
        // as the credit note posts it (salesReturns.ts): the line's share so far, less what came back before
        sale.back = round6(sale.back + q);
        if (day >= fromDate) {
          value = Math.max(0, (sale.back >= sale.quantity ? sale.cents : Math.round(sale.cents * sale.back / sale.quantity)) - sale.backCents);
          valued.push({ entry, move: m, of: 'return', date: day, cents: value });
        }
        sale.backCents += value;
      } else if (day >= fromDate) notCorrected.push({ transactionId: entry.id, date: day, reason: 'a return whose sale is not in the replay' });
    } else if (ADJUST_KINDS.includes(m.kind) && q !== 0 && day >= fromDate) {
      if (meta.standard === true) {
        // M-21 step 2: an adjustment posted at the standard is left alone, like a standard-posted sale
        if (!refuse) refuse = `its ${m.kind} on ${day} was posted at the standard cost: the cost replay does not reprice standard-posted entries, so it cannot correct them. Revalue the stock or undo the backdated change instead.`;
        qty = after;
        continue;
      }
      if (!entry) { if (!refuse) refuse = `its ${m.kind} on ${day} has no entry in the books to correct`; }
      else {
        value = valueOfUnits(q, cost);
        valued.push({ entry, move: m, of: 'adjustment', date: day, cents: Math.abs(value) });
      }
    }
    // a transfer moves nothing in or out; what was sold at a standard leaves the average (the actual cost) alone
    if (!m.kind.startsWith('transfer-') && !replayBooks.standard.has(String(m.transactionId || ''))) cost = averageAfter(qty, cost, q, value);
    qty = after;
  }
  // `cost` stays in whole cents for callers and reports; the exact micro-cent average rides beside it
  return { valued, notCorrected, cost: costFields(cost).unitCostCents, costMicroCents: cost, qty, refuse };
}

/** The entries that a reversal on the same day took back in full, with that reversal: kept in the replay, the goods would leave
 * and come back, and what their leaving left behind at zero on hand would be lost. */
function undonePairs(moves: Move[], reverses: Map<string, string>): Set<string> {
  const of = (id: string) => moves.filter(m => m.transactionId === id && m.kind !== 'cost-repost');
  const undone = new Set<string>();
  for (const [id, original] of reverses) {
    const pair = original ? [...of(original), ...of(id)] : [];
    if (of(original).length && new Set(pair.map(m => String(m.date).slice(0, 10))).size === 1 && !round6(pair.reduce((s, m) => s + (Number(m.quantity) || 0), 0))) undone.add(id).add(original);
  }
  return undone;
}

/** Reads, replays and (unless a dry run or refused) writes one key, in the transaction `t`. */
async function repostStockCost(db: Firestore, t: DbTransaction, input: RepostRunInput, row: RepostQueueRow, queueId: string): Promise<RepostKeyResult> {
  const { workspaceId, user } = input;
  const itemId = row.key;
  const ws = await workspaceIn(db, t, workspaceId) || {};
  const itemSnap = await t.get(db.collection('inventory').doc(itemId));
  const item = itemSnap.exists ? itemSnap.data() || {} : null;
  const lockDate = typeof ws.lockDate === 'string' && ws.lockDate ? ws.lockDate : null;
  const quantity = Number(item?.quantityAtHand) || 0;
  const oldCost = Math.round(Number(item?.unitCostCents) || 0);
  const now: RepostState = { unitCostCents: oldCost, quantityAtHand: quantity, inventoryValueCents: Math.round(quantity * oldCost) };
  const result: RepostKeyResult = {
    kind: STOCK_COST_KIND, key: itemId, name: String(item?.name || itemId), fromDate: row.fromDate, status: 'clean', lockDate, blockedBy: null,
    movedToOpenDay: false, corrections: [], notCorrected: [], state: { before: now, after: now }, posted: 0,
  };
  const queueRef = db.collection(REPOST_QUEUE).doc(queueId);
  const stamp = () => ({ runId: input.runId, lastRunAt: new Date().toISOString() });
  if (!item || item.workspaceId !== workspaceId) {
    if (!input.dryRun) t.set(queueRef, { status: 'clean', blockedBy: null, ...stamp() }, { merge: true });
    return result;
  }

  const moves = ownedStockMoves(
    (await t.get(db.collection('stockMoves').where('workspaceId', '==', workspaceId).where('itemId', '==', itemId))).docs
      .map(d => ({ ...d.data(), id: d.id }) as Move),
  );
  // no opening basis: the first move kept starts from stock whose average is not in the history (finding 6)
  const first = [...moves].sort((a, b) => compareMoves({ ...a, date: '' }, { ...b, date: '' }))[0];
  if (first && round6(Number(first.quantityBefore) || 0) !== 0) {
    result.status = 'refused';
    result.reason = `${result.name}: its stock history starts at ${first.quantityBefore} units already on hand, with no opening average, so the cost cannot be replayed (history incomplete). Count and revalue the stock instead.`;
    if (!input.dryRun) t.set(queueRef, { status: 'blocked', blockedBy: HISTORY_INCOMPLETE, ...stamp() }, { merge: true });
    return result;
  }
  const ids = [...new Set(moves.filter(m => (/^(sale|return)|-reversal$/.test(m.kind) || ADJUST_KINDS.includes(m.kind)) && m.transactionId).map(m => String(m.transactionId)))];
  const adjustIds = new Set(moves.filter(m => ADJUST_KINDS.includes(m.kind)).map(m => String(m.transactionId || '')));
  const snaps = ids.length ? await t.getAll(...ids.map(id => db.collection('transactions').doc(id))) : [];
  const reversed = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const snap = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.reversesTxId', 'in', ids.slice(i, i + 100)));
    snap.docs.filter(d => isPostable(d.data() as Transaction)).forEach(d => reversed.add(String(d.data().metadata?.reversesTxId)));
  }
  const entries = new Map<string, Entry>();
  const standard = new Set(snaps.filter(s => s.data()?.metadata?.standard === true).map(s => s.id));
  for (const s of snaps) if (standard.has(String(s.data()?.metadata?.reversesTxId || ''))) standard.add(s.id);
  for (const s of snaps) {
    const e = s.exists ? ({ ...s.data(), id: s.id } as Entry) : null;
    const type = e?.metadata?.type;
    if (!e || e.workspaceId !== workspaceId || (!adjustIds.has(e.id) && ![INVOICE_COGS_TYPE, DELIVERY_COGS_TYPE, SALES_RETURN_TYPE].includes(String(type)))) continue;
    if (!isPostable(e) || e.reversalEventId || reversed.has(e.id)) continue;
    entries.set(e.id, e);
  }
  const undone = undonePairs(moves, new Map(snaps.map(s => [s.id, text(s.data()?.metadata?.reversesTxId)])));
  // the live corrections already posted for this item, per corrected entry (finding 3: post only what remains)
  const earlier = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.repostKey', '==', itemId))).docs
    .map(d => ({ ...d.data(), id: d.id }) as Entry).filter(e => e.metadata?.repostKind === STOCK_COST_KIND);
  const earlierReversed = new Set<string>();
  for (let i = 0; i < earlier.length; i += 100) {
    const snap = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.reversesTxId', 'in', earlier.slice(i, i + 100).map(e => e.id)));
    snap.docs.filter(d => isPostable(d.data() as Transaction)).forEach(d => earlierReversed.add(String(d.data().metadata?.reversesTxId)));
  }
  const correctedBy = new Map<string, { cents: number; count: number }>();
  const corrected = new Map<string, number>();
  for (const e of earlier) {
    const target = String(e.metadata?.correctsTxId || '');
    const was = correctedBy.get(target) || { cents: 0, count: 0 };
    const live = isPostable(e) && !e.reversalEventId && !earlierReversed.has(e.id);
    if (live) corrected.set(target, (corrected.get(target) || 0) + (Number(e.metadata?.stockValueCents) || 0));
    correctedBy.set(target, { cents: was.cents + (live ? Number(e.metadata?.deltaCents) || 0 : 0), count: was.count + 1 });
  }

  const replayed = replay(moves, entries, row.fromDate, { corrected, standard, undone });
  if (replayed.refuse) {
    result.status = 'refused';
    result.reason = `${result.name}: ${replayed.refuse}. Nothing was posted for it.`;
    if (!input.dryRun) t.set(queueRef, { status: 'blocked', blockedBy: 'not-repairable', ...stamp() }, { merge: true });
    return result;
  }
  result.notCorrected = replayed.notCorrected;
  result.state.after = { unitCostCents: replayed.cost, quantityAtHand: quantity, inventoryValueCents: Math.round(quantity * replayed.costMicroCents / 1_000_000) };
  const today = formatTzDate(new Date(), text(ws.timezone) || 'UTC');
  for (const v of replayed.valued) {
    const prior = correctedBy.get(v.entry.id) || { cents: 0, count: 0 };
    // what the move put in or took out of Inventory (an adjustment entry may hold several items), plus earlier corrections
    const moved = Number(v.move.valueCents) || 0;
    const beforeCents = Math.abs(moved) + prior.cents;
    const deltaCents = v.cents - beforeCents;
    if (deltaCents === 0) continue;
    const original = v.entry.lines || [];
    // the Inventory line is the one that moved the item's value; the other side is the line on another account (a count of
    // several items has more than one Inventory line, and its difference can have either sign)
    const stockLine = original.find(l => Number(l.amountCents) === moved && moved !== 0);
    const offsetLine = stockLine && [...original].reverse().find(l => l.accountId !== stockLine.accountId);
    if (!stockLine || !offsetLine) {
      result.status = 'refused';
      result.reason = `${result.name}: the entry ${v.entry.id} does not show which lines moved its value, so it cannot be corrected. Nothing was posted for it.`;
      if (!input.dryRun) t.set(queueRef, { status: 'blocked', blockedBy: 'not-repairable', ...stamp() }, { merge: true });
      return result;
    }
    // review finding 8: the correction keeps the entry's accounts and labels
    const line = (l: typeof stockLine, cents: number) => ({
      accountId: l.accountId, ...(l.accountName ? { accountName: l.accountName } : {}), amountCents: cents,
      ...(l.dimensions && Object.keys(l.dimensions).length ? { dimensions: { ...l.dimensions } } : {}),
    });
    const sign = Math.sign(moved);
    // in the entry's own line order
    const lines = original.filter(l => l === stockLine || l === offsetLine).map(l => line(l, (l === stockLine ? sign : -sign) * deltaCents));
    const lock = postingLock(v.date, ws as never, user.uid, worldValuesOfEntry(v.entry as never, ws as never));
    result.corrections.push({
      entryId: repostEntryId(STOCK_COST_KIND, itemId, v.entry.id, prior.count), correctsTxId: v.entry.id, of: v.of, entryDate: v.date,
      date: lock ? today : v.date, movedToOpenDay: Boolean(lock),
      account: offsetLine.accountId, direction: sign, beforeCents, afterCents: v.cents, deltaCents, lines,
    });
  }
  result.movedToOpenDay = result.corrections.some(c => c.movedToOpenDay);
  if (input.strictLock && result.movedToOpenDay) {
    result.status = 'blocked';
    result.blockedBy = lockDate || today;
    if (!input.dryRun) t.set(queueRef, { status: 'blocked', blockedBy: result.blockedBy, ...stamp() }, { merge: true });
    return result;
  }
  if (input.dryRun) return result;

  // a retried chunk finds its entries already there
  const refs = result.corrections.map(c => db.collection('transactions').doc(c.entryId));
  const taken = new Set((refs.length ? await t.getAll(...refs) : []).filter(s => s.exists).map(s => s.id));
  const currency = bookCurrency(ws);
  const prepared: Array<{ c: RepostCorrection; tx: Transaction; meta: Record<string, unknown> }> = [];
  for (const c of result.corrections.filter(x => !taken.has(x.entryId))) {
    const meta = (entries.get(c.correctsTxId)?.metadata || {}) as Record<string, unknown>;
    const keep = Object.fromEntries(['invoiceId', 'deliveryId', 'creditNoteId', 'customerId', 'locationId'].filter(k => text(meta[k])).map(k => [k, meta[k]]));
    const tx = await TransactionValidator.validateAndPrepare({
      id: c.entryId, workspaceId, uid: user.uid, date: c.date, currency, exchangeRate: 1, type: 'journal', status: 'completed',
      description: `Cost of goods corrected after a backdated change: ${result.name} (${formatMoney(c.beforeCents, currency)} → ${formatMoney(c.afterCents, currency)})`,
      totalAmountCents: Math.abs(c.deltaCents), createdAt: new Date().toISOString(),
      metadata: {
        type: REPOST_COGS_TYPE, repostRunId: input.runId, repostKind: STOCK_COST_KIND, repostKey: itemId, correctsTxId: c.correctsTxId, correctsKind: c.of,
        beforeCents: c.beforeCents, afterCents: c.afterCents, deltaCents: c.deltaCents, stockValueCents: c.direction * c.deltaCents, entryDate: c.entryDate, movedToOpenDay: c.movedToOpenDay,
        itemId, itemName: result.name, ...keep,
      },
      lines: c.lines.map((l, i) => ({ id: `line-${i + 1}`, ...l, description: `${result.name}: cost of goods corrected` })),
    }, { workspaceId, user: directoryAuthorityOf(user), wsData: ws as never }, undefined, t);
    prepared.push({ c, tx, meta });
  }
  // writes
  const writtenMoves = [];
  for (const { c, tx, meta } of prepared) {
    await ledgerWrite(t, db.collection('transactions').doc(c.entryId), { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() } as never);
    const doc = text(meta.creditNoteId) ? { documentType: 'credit-note' as const, documentId: text(meta.creditNoteId) }
      : text(meta.invoiceId) ? { documentType: 'invoice' as const, documentId: text(meta.invoiceId) }
        : text(meta.deliveryId) ? { documentType: 'delivery' as const, documentId: text(meta.deliveryId) } : {};
    writtenMoves.push({
      workspaceId, itemId, itemName: result.name, date: c.date, kind: 'cost-repost' as const, quantity: 0, quantityBefore: quantity, quantityAfter: quantity,
      unitCostCents: replayed.cost, valueCents: c.direction * c.deltaCents, transactionId: c.entryId, correctsTxId: c.correctsTxId, ...doc,
      // the warehouse whose Inventory the correction changes
      ...(c.lines[0]?.dimensions?.location ? { locationId: c.lines[0].dimensions.location } : {}), uid: user.uid,
    });
  }
  writeStockMoves(db, t, writtenMoves);
  result.posted = prepared.length;
  if (replayed.cost !== oldCost || replayed.costMicroCents !== unitCostMicroCentsOf(item)) t.update(db.collection('inventory').doc(itemId), { ...costFields(replayed.costMicroCents), updatedAt: FieldValue.serverTimestamp() });
  t.set(queueRef, { status: 'clean', blockedBy: null, ...stamp() }, { merge: true });
  await writeServerAuditLog({
    workspaceId, uid: user.uid, email: user.email, action: 'repost', entityType: STOCK_COST_KIND, entityId: itemId,
    details: {
      description: `Repost of ${result.name} from ${row.fromDate}: ${prepared.length} cost of goods correction(s), cost ${formatMoney(oldCost, currency)} → ${formatMoney(replayed.cost, currency)}`,
      runId: input.runId, fromDate: row.fromDate, cause: row.cause || [], lockDate, movedToOpenDay: result.movedToOpenDay,
      corrections: result.corrections.map(c => ({ entryId: c.entryId, correctsTxId: c.correctsTxId, of: c.of, date: c.date, account: c.account, beforeCents: c.beforeCents, afterCents: c.afterCents, deltaCents: c.deltaCents })),
      notCorrected: result.notCorrected, state: result.state,
    },
  }, { db, tx: t });
  return result;
}

/** The rows of a workspace's queue (all members may read it: the banner). */
export async function repostQueueOf(db: Firestore, workspaceId: string): Promise<Array<RepostQueueRow & { id: string }>> {
  if (!(await repostQueueReady(db))) return [];
  return (await db.collection(REPOST_QUEUE).where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...(d.data() as RepostQueueRow), id: d.id }));
}

/** POST /api/v1/repost: every open row (or the chosen keys), one database transaction per key. */
export async function runRepost(db: Firestore, input: RepostRunInput): Promise<RepostRunResult> {
  // The live dirty-mark trigger does not run on the overlay. A draft repost needs its own queue first.
  if (db.sandboxId) throw new RepostError(409, 'Repost is not available in a sandbox yet');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(input.runId)) throw new RepostError(400, 'A repost run needs a run id (8–80 letters, digits, - or _)');
  if ((input.keys && input.keys.length === 0) || (input.kinds && input.kinds.length === 0)) throw new RepostError(400, 'Choose at least one item (keys) or kind, or leave the list out to run every open row');
  if (input.kinds && input.kinds.some(k => k !== STOCK_COST_KIND)) throw new RepostError(400, `Only ${STOCK_COST_KIND} can be reposted so far`);
  if (!(await repostQueueReady(db))) throw new RepostError(503, 'The repost queue is not set up on this database yet (migration 20261023010000_repost_queue.sql)');
  await stockMovesReady(db);
  const rows = (await repostQueueOf(db, input.workspaceId))
    .filter(r => r.kind === STOCK_COST_KIND && (input.keys === undefined || input.keys.includes(r.key)))
    .filter(r => r.status !== 'clean')
    .sort((a, b) => a.id.localeCompare(b.id));
  const keys: RepostKeyResult[] = [];
  for (const r of rows) {
    const one = await db.runTransaction(async t => {
      // per attempt: everything is read again (SERIALIZABLE retries)
      const snap = await t.get(db.collection(REPOST_QUEUE).doc(r.id));
      const row = snap.exists ? (snap.data() as RepostQueueRow) : null;
      if (!row || row.workspaceId !== input.workspaceId || row.status === 'clean') return null;
      return repostStockCost(db, t, input, row, r.id);
    });
    if (one) keys.push(one);
  }
  const posted = keys.reduce((s, k) => s + k.posted, 0);
  const blocked = keys.filter(k => k.status === 'blocked').length;
  const refused = keys.filter(k => k.status === 'refused').length;
  let summaryAuditError = '';
  if (!input.dryRun && keys.length > 0) {
    const moved: Record<string, number> = {};
    for (const c of keys.filter(k => k.status === 'clean').flatMap(k => k.corrections)) {
      for (const l of c.lines) moved[l.accountId] = (moved[l.accountId] || 0) + l.amountCents;
    }
    // review: the keys are committed already; a failed summary write is reported with the result, not as a failure
    // (each key's own audit row was written in its transaction)
    try {
      await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.user.uid, email: input.user.email, action: 'repost', entityType: 'repostRun', entityId: input.runId,
      details: { description: `Repost run: ${keys.length} key(s), ${posted} entr${posted === 1 ? 'y' : 'ies'} posted, ${blocked} refused for a locked period, ${refused} not repairable`, keys: keys.map(k => `${k.kind}/${k.key}`), posted, blocked, refused, movedByAccount: moved },
      }, { db });
    } catch (err) {
      summaryAuditError = err instanceof Error ? err.message : String(err);
      console.error('[repost] the run summary audit row was not written; the keys above are committed', summaryAuditError);
    }
  }
  return { runId: input.runId, dryRun: Boolean(input.dryRun), keys, posted, blocked, refused, ...(summaryAuditError ? { summaryAuditError } : {}) };
}
