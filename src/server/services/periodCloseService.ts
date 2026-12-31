import { booksCurrency } from '../../lib/bookCurrency';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { CLOSE_ROLES, dayBefore, isLockedDate, isLockOf, later, monthCloseState, monthEnd, workspaceRole, worldAxisIdOf, worldValuesOfEntry } from '../../lib/periodLock';
import { valuesBeneath, namesOfLock, worldCode, worldNodes, type LockScope } from './lockedCompanyNames';
import type { LockException, PeriodLockSettings, WorldPeriodLockSettings } from '../../lib/periodLock';
import crypto from 'crypto';
import { CLOSE_ITEM_IDS } from '../../lib/closeChecklist';
import { closeStepsProblem, STEP_PREFIX, type CloseStep } from '../../lib/closeSteps';
import { addDaysYMD, addToDateISO, formatTzDate } from '../../lib/calendarDate';
import { dayNumber } from '../../lib/fiscalCalendar';
import { writeServerAuditLog } from './auditLogService';
import { mergeSavedList } from './savedListMerge';
import { rebuildSnapshots } from './balanceService';
import { supersedeClosings } from './periodClosingService';
import { balancesAsOf, snapshotChanges, takeClosingSnapshot, type ClosingSnapshot } from '../../lib/closingSnapshot';
import type { ChartAccount, Transaction as LedgerEntry } from '../../types';

/**
 * Closing the books (R-02 sign-offs, R-03 soft/hard close, R-08 drafts, R-10 roles, BA-15 partial
 * unlock). All changes to the lock dates go through here: role-checked, one database
 * transaction each, and written to the audit log. The rule itself is src/lib/periodLock.ts.
 *
 * - Close (owner/accountant): soft = only owners and accountants post in the month from now on;
 *   hard = nobody does. Lock dates are cumulative, so closing March also closes what is before.
 *   Refused while drafts are dated in the days being closed (they could never be changed); closing opened days again too.
 * - Reopen: moves the lock back to before the month (so later months reopen too). A hard-closed
 *   month needs the owner; a soft-closed one owner or accountant. A reason is required.
 * - Partial unlock: opens a date range inside the closed period until it is closed again.
 * - Sign-off: a writer records that a checklist item was reviewed (not in a hard-closed month).
 */

export class PeriodCloseError extends Error {
  readonly code?: string;

  constructor(readonly status: number, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'PeriodCloseError';
    this.code = status === 400 ? 'INVALID_INPUT'
      : status === 403 ? 'ROLE_REQUIRED'
        : status === 404 ? 'WORKSPACE_NOT_FOUND'
          : status === 409 ? 'CONFLICT'
            : undefined;
  }
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DRAFT_COLLECTIONS = ['transactions', 'journalEntries', 'invoices', 'bills', 'payments', 'creditNotes', 'vendorCredits'];
const WRITER_ROLES = ['owner', 'accountant', 'bookkeeper'];

interface Actor {
  workspaceId: string;
  uid: string;
  email?: string;
  /** Path B: close/reopen one world value only; omit to close the whole workspace. */
  world?: string;
  /** With `world`, on closing and reopening: also every value beneath it. The person's choice; without it only the value itself. */
  beneath?: boolean;
}

function validateWorldInput(world: unknown): string | undefined {
  if (world === undefined || world === null || world === '') return undefined;
  if (typeof world !== 'string' || !world.trim() || world.trim().length > 120) {
    throw new PeriodCloseError(400, 'Choose one world value (at most 120 characters) or leave it empty to close the whole workspace');
  }
  return world.trim();
}

/** The value to close: its code whatever name was given, and every name its lock must hold for; with `beneath`, then each value under it. */
async function worldScopes(db: Firestore, t: Transaction, ws: PeriodLockSettings, workspaceId: string, written: string, beneath = false): Promise<LockScope[]> {
  const axis = worldAxisIdOf(ws);
  if (!axis) throw new PeriodCloseError(400, 'This workspace has no world axis (a dimension with isWorld: true); add one before closing a single world.');
  const nodes = await worldNodes(db, t, workspaceId, axis);
  const world = worldCode(written, axis, nodes, ws.worldPeriodLocks);
  if (!world) throw new PeriodCloseError(400, `More than one value is called ${written}. Choose it by its code.`);
  return [{ world, names: namesOfLock(world, axis, nodes, ws.worldPeriodLocks?.[world]?.names) }, ...(beneath ? valuesBeneath(world, axis, nodes, ws.worldPeriodLocks) : [])];
}

function worldLockMap(ws: Record<string, unknown>): Record<string, WorldPeriodLockSettings> {
  const value = ws.worldPeriodLocks;
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, WorldPeriodLockSettings>) } : {};
}

/** A draft without a world label could belong to any world, so it blocks every per-world close in its month. */
function draftTouchesWorld(doc: Record<string, unknown>, ws: PeriodLockSettings, world: string, names: string[]): boolean {
  const values = worldValuesOfEntry(doc, ws);
  return values.length === 0 || values.some(written => isLockOf(world, { names }, written));
}

const periodRef = (db: Firestore, workspaceId: string, month: string) => db.collection('periods').doc(`${workspaceId}_${month}`);

function inTransaction<T>(db: Firestore, tx: Transaction | undefined, work: (transaction: Transaction) => Promise<T>): Promise<T> {
  return tx ? work(tx) : db.runTransaction(work);
}

export function validatePeriodMonth(month: string): void {
  if (!MONTH.test(month)) throw new PeriodCloseError(400, 'Month must be YYYY-MM');
}

export function validateClosePeriodInput(input: { month: string; mode: string; world?: string }): void {
  validatePeriodMonth(input.month);
  if (input.mode !== 'soft' && input.mode !== 'hard') throw new PeriodCloseError(400, 'Choose a soft or hard close');
  validateWorldInput(input.world);
}

export function validateReopenPeriodInput(input: { month: string; reason: string; world?: string }): string {
  validatePeriodMonth(input.month);
  validateWorldInput(input.world);
  const reason = String(input.reason || '').trim();
  if (reason.length < 5) throw new PeriodCloseError(400, 'Say why the period is reopened (at least 5 characters)');
  return reason;
}

export function validatePartialUnlockInput(input: { fromDate: string; toDate: string; reason: string; world?: string }): string {
  if (!DAY.test(input.fromDate) || !DAY.test(input.toDate) || input.fromDate > input.toDate) {
    throw new PeriodCloseError(400, 'Choose a date range (from ≤ to)');
  }
  validateWorldInput(input.world);
  const reason = String(input.reason || '').trim();
  if (reason.length < 5) throw new PeriodCloseError(400, 'Say why the dates are unlocked (at least 5 characters)');
  return reason;
}

export function validateSignOffInput(input: { month: string; itemId: string }): boolean {
  validatePeriodMonth(input.month);
  const isStep = input.itemId.startsWith(STEP_PREFIX);
  if (!CLOSE_ITEM_IDS.includes(input.itemId) && !isStep) throw new PeriodCloseError(400, 'Unknown checklist item');
  return isStep;
}

export function validateCloseSteps(steps: unknown): void {
  const problem = closeStepsProblem(steps);
  if (problem) throw new PeriodCloseError(400, problem);
}

async function loadWorkspace(db: Firestore, t: Transaction, actor: Actor, roles: readonly string[], action: string) {
  const ref = db.collection('workspaces').doc(actor.workspaceId);
  const ws = (await t.get(ref)).data() as (DocumentData & PeriodLockSettings) | undefined;
  if (!ws) throw new PeriodCloseError(404, 'Workspace not found');
  const role = workspaceRole(ws, actor.uid);
  if (!roles.includes(role)) throw new PeriodCloseError(403, `Only ${roles.join(' or ')} can ${action}`);
  return { ref, ws, role };
}


/**
 * The workspace's accounts and its entries dated up to `asOfDate` (CA-06). Dates may carry a time,
 * so the query asks for everything before the next day and the snapshot rule cuts at the date.
 */
async function ledgerThrough(db: Firestore, workspaceId: string, asOfDate: string, t?: Transaction) {
  const accountsQuery = db.collection('chartAccounts').where('workspaceId', '==', workspaceId);
  const entriesQuery = db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '<', addToDateISO(asOfDate, { days: 1 }));
  const [accounts, entries] = t
    ? [await t.get(accountsQuery), await t.get(entriesQuery)]
    : [await accountsQuery.get(), await entriesQuery.get()];
  return {
    accounts: accounts.docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id })),
    entries: entries.docs.map(d => ({ ...(d.data() as LedgerEntry), id: d.id })),
  };
}

function audit(db: Firestore, t: Transaction, actor: Actor, action: string, description: string, details: Record<string, unknown>) {
  return writeServerAuditLog({
    workspaceId: actor.workspaceId, uid: actor.uid, email: actor.email, action,
    entityType: 'period', entityId: actor.workspaceId, details: { description, ...details },
  }, { db, tx: t });
}

/** Days about to be shut, for the whole books or for one company: those after `after` up to `through`, and those open again until now. */
interface DaysShut { after: string; through: string; open?: LockException | null; world?: string; names?: string[] }

type Closed = { lockDate?: string | null; softLockDate?: string | null };
/**
 * The last of the opened days that is closed once they are shut again and everything `through` is closed. A month reopened
 * since can leave days open further than the books are closed; those stay open.
 */
const shutAgainThrough = (open: LockException, lock: Closed, through = '') => {
  const closed = later(later(lock.lockDate, lock.softLockDate), through);
  return open.toDate < closed ? open.toDate : closed;
};

/** The days that were open again, when shutting through this day shuts them too. */
export const openUntilNow = (lock: (Closed & { lockException?: LockException | null }) | undefined, through: string): LockException | null =>
  (lock?.lockException?.fromDate && lock.lockException.fromDate <= through ? { ...lock.lockException, toDate: shutAgainThrough(lock.lockException, lock, through) } : null);

/**
 * The drafts that shutting these days would leave nobody able to post, change or delete (at most the first 25 or so).
 * PC-01: a document's date may carry a time, so the search asks for everything before the day after and compares days.
 */
export async function draftsStuckBy(db: Firestore, t: Transaction, workspaceId: string, ws: PeriodLockSettings, shut: DaysShut[]) {
  const drafts: Array<{ collection: string; id: string; date: string; label: string }> = [];
  if (!shut.length) return drafts;
  const until = shut.reduce((last, s) => later(last, later(s.through, s.open?.toDate)), '');
  // '' reads from the very first day
  const earlier = (a: string, b: string) => (a < b ? a : b);
  const from = shut.reduce((first, s) => earlier(first, earlier(s.after ? addDaysYMD(s.after, 1) : '', s.open?.fromDate ?? first)), '9999-12-31');
  const stuck = (doc: DocumentData) => {
    const day = String(doc.date || '').slice(0, 10);
    return shut.some(s => {
      const now = (day > s.after && day <= s.through) || Boolean(s.open && day >= s.open.fromDate && day <= s.open.toDate);
      if (!now || !s.world) return now;
      // Path B: a draft tagged only to another world stays open, and one the whole books already shut is not this company's to free
      return !isLockedDate(day, ws.lockDate, ws.lockException) && draftTouchesWorld(doc, ws, s.world, s.names || []);
    });
  };
  for (const collection of DRAFT_COLLECTIONS) {
    let q = db.collection(collection).where('workspaceId', '==', workspaceId).where('status', '==', 'draft').where('date', '<', addDaysYMD(until, 1));
    if (from) q = q.where('date', '>=', from);
    for (const d of (await t.get(q)).docs) {
      const doc = d.data() || {};
      if (stuck(doc)) drafts.push({ collection, id: d.id, date: String(doc.date || ''), label: String(doc.number || doc.description || doc.reference || d.id) });
    }
    if (drafts.length >= 25) break;
  }
  return drafts;
}

async function refuseStuckDrafts(db: Firestore, t: Transaction, workspaceId: string, ws: PeriodLockSettings, shut: DaysShut[]) {
  const drafts = await draftsStuckBy(db, t, workspaceId, ws, shut);
  if (drafts.length) {
    throw new PeriodCloseError(409, `${drafts.length} draft${drafts.length === 1 ? ' is' : 's are'} dated in the period being closed. Post, re-date or delete ${drafts.length === 1 ? 'it' : 'them'} first.`, drafts);
  }
}

export async function closePeriod(db: Firestore, input: Actor & { month: string; mode: 'soft' | 'hard' }, tx?: Transaction) {
  validateClosePeriodInput(input);
  const end = monthEnd(input.month);
  const written = validateWorldInput(input.world);

  return inTransaction(db, tx, async (t) => {
    const { ref, ws } = await loadWorkspace(db, t, input, CLOSE_ROLES, 'close a period');
    const scopes = written ? await worldScopes(db, t, ws, input.workspaceId, written, input.beneath) : [];
    const world = scopes[0]?.world;
    const today = formatTzDate(new Date(), typeof ws.timezone === 'string' ? ws.timezone : 'UTC');
    if (end > today) throw new PeriodCloseError(400, `${input.month} hasn't ended yet (today is ${today})`);
    const locks = world ? worldLockMap(ws) : {};
    // A whole-workspace lock always applies; a per-world close also counts its own lock and the book lock.
    const through = (own: WorldPeriodLockSettings = {}) => input.mode === 'hard'
      ? later(ws.lockDate, own.lockDate)
      : later(later(ws.lockDate, ws.softLockDate), later(own.lockDate, own.softLockDate));
    // what is closed that far already stays as it is
    const closing = scopes.map(scope => ({ ...scope, closedThrough: through(locks[scope.world]) })).filter(scope => scope.closedThrough < end);
    const closedThrough = closing.length ? closing.reduce((first, scope) => (scope.closedThrough < first ? scope.closedThrough : first), end) : through(world ? locks[world] : {});
    if (closedThrough >= end) {
      const label = world ? `${input.month} for world ${world}` : input.month;
      throw new PeriodCloseError(409, `${label} is already ${input.mode === 'hard' ? 'hard-' : ''}closed (through ${closedThrough})`);
    }

    // Drafts dated in the days this close shuts would be stuck: refuse, and list them. Days opened again before are shut too.
    await refuseStuckDrafts(db, t, input.workspaceId, ws, world
      ? closing.map(scope => ({ ...scope, after: scope.closedThrough, through: end, open: openUntilNow(locks[scope.world], end) }))
      : [{ after: closedThrough, through: end, open: openUntilNow(ws, end) }]);

    const now = new Date().toISOString();
    if (world) {
      const worldPeriodLocks = { ...locks };
      const closed = (was: { lockDate?: string | null; softLockDate?: string | null } = {}) => ({ softLockDate: later(was.softLockDate, end), ...(input.mode === 'hard' ? { lockDate: later(was.lockDate, end) } : {}) });
      for (const scope of closing) {
        const own = locks[scope.world] || {};
        worldPeriodLocks[scope.world] = {
          ...own, names: scope.names, ...closed(own),
          ...(own.lockException?.fromDate && own.lockException.fromDate <= end ? { lockException: null } : {}),
          updatedAt: now,
          closedBy: input.email || input.uid,
        };
      }
      if (input.beneath) worldPeriodLocks[world] = { names: scopes[0].names, ...worldPeriodLocks[world], beneath: { ...worldPeriodLocks[world]?.beneath, ...closed(worldPeriodLocks[world]?.beneath || {}) } };
      t.update(ref, { worldPeriodLocks, updatedAt: now });
      for (const { world: value } of closing) await audit(db, t, input, 'PERIOD_CLOSED', `${input.mode === 'hard' ? 'Hard' : 'Soft'}-closed ${input.month} for world ${value} (through ${end})`, { month: input.month, mode: input.mode, world: value });
      const nextOwn = worldPeriodLocks[world];
      return {
        month: input.month, mode: input.mode, world, worlds: closing.map(scope => scope.world),
        lockDate: nextOwn.lockDate ?? (ws.lockDate || null),
        softLockDate: nextOwn.softLockDate as string,
        worldPeriodLocks,
      };
    }

    // CA-06: every account's balance on the last day, kept with the period to compare with later
    const ledger = await ledgerThrough(db, input.workspaceId, end, t);
    const closingSnapshot = takeClosingSnapshot(ledger.accounts, ledger.entries, end, now, booksCurrency(ws as DocumentData));
    const update: DocumentData = { softLockDate: later(ws.softLockDate, end), updatedAt: now };
    if (input.mode === 'hard') update.lockDate = end;
    const ex = ws.lockException;
    if (ex?.fromDate && ex.fromDate <= end) update.lockException = null;
    t.update(ref, update);
    t.set(periodRef(db, input.workspaceId, input.month), {
      workspaceId: input.workspaceId, periodId: input.month, startDate: `${input.month}-01`, endDate: end,
      status: input.mode === 'hard' ? 'closed' : 'soft_closed', closeMode: input.mode,
      closedAt: now, closedBy: input.email || input.uid, closedByUid: input.uid, updatedAt: now,
      closingSnapshot,
    }, { merge: true });
    await audit(db, t, input, 'PERIOD_CLOSED', `${input.mode === 'hard' ? 'Hard' : 'Soft'}-closed ${input.month} (through ${end})`, { month: input.month, mode: input.mode });
    return { month: input.month, mode: input.mode, lockDate: update.lockDate ?? (ws.lockDate || null), softLockDate: update.softLockDate as string };
  });
}

/**
 * CA-06: the balances on the closed month's last day, worked out again from the whole ledger and
 * compared with the snapshot taken when it was closed. Read only. `snapshot: null` when the month
 * was never closed (or was closed before snapshots were kept).
 */
export async function closingBalanceCheck(db: Firestore, input: Actor & { month: string }) {
  validatePeriodMonth(input.month);
  const period = (await periodRef(db, input.workspaceId, input.month).get()).data();
  const snapshot = period?.closingSnapshot as ClosingSnapshot | undefined;
  if (!snapshot?.asOfDate || !Array.isArray(snapshot.accounts)) return { snapshot: null, changes: [] };
  const ledger = await ledgerThrough(db, input.workspaceId, snapshot.asOfDate);
  const homeCurrency = booksCurrency((await db.collection('workspaces').doc(input.workspaceId).get()).data());
  const now = balancesAsOf(ledger.accounts, ledger.entries, snapshot.asOfDate, { openingAsStored: snapshot.openingRule !== 'own-direction', homeCurrency });
  return {
    snapshot: { asOfDate: snapshot.asOfDate, takenAt: snapshot.takenAt, entries: snapshot.entries, accounts: snapshot.accounts.length },
    entriesNow: now.entries,
    changes: snapshotChanges(snapshot, now, ledger.accounts),
  };
}

export async function reopenPeriod(db: Firestore, input: Actor & { month: string; reason: string }, tx?: Transaction) {
  const reason = validateReopenPeriodInput(input);
  const written = validateWorldInput(input.world);

  return inTransaction(db, tx, async (t) => {
    const { ref, ws, role } = await loadWorkspace(db, t, input, CLOSE_ROLES, 'reopen a period');
    const scopes = written ? await worldScopes(db, t, ws, input.workspaceId, written, input.beneath) : [];
    const world = scopes[0]?.world;
    const before = dayBefore(`${input.month}-01`);
    const ownLocks = world ? worldLockMap(ws) : {};
    const under = scopes.slice(1).map(scope => scope.world).filter(value => later(ownLocks[value]?.lockDate, ownLocks[value]?.softLockDate) > before);
    const state = monthCloseState(input.month, { ...ws, lockException: null }, world);
    if (state === 'open' && !under.length) throw new PeriodCloseError(409, `${world ? `${input.month} for world ${world}` : input.month} is not closed`);
    // a company's own month is open: it is the whole books that are closed, and opening the company would change nothing
    if (world && !under.length && later(ownLocks[world]?.lockDate, ownLocks[world]?.softLockDate) <= before) {
      throw new PeriodCloseError(409, `${input.month} is closed for the whole books, not for world ${world} alone. Reopen it for the whole books.`);
    }
    // #1493 review: decide the owner-only hard-close guard from the lock dates without any exception,
    // so a partial unlock (whole book or the selected world) cannot turn a hard reopen into a soft one.
    const ownForAuth = world ? (worldLockMap(ws)[world] || {}) : undefined;
    const authSettings: PeriodLockSettings = world
      ? {
          ...ws, lockException: null,
          worldPeriodLocks: { ...(ws.worldPeriodLocks || {}), [world!]: { ...ownForAuth, lockException: null } },
        }
      : { ...ws, lockException: null };
    const authState = monthCloseState(input.month, authSettings, world);
    if ((authState === 'hard' || under.some(value => later(ownLocks[value].lockDate, '') > before)) && role !== 'owner') throw new PeriodCloseError(403, 'Only the owner can reopen a hard-closed period');

    const now = new Date().toISOString();
    if (world) {
      const worldPeriodLocks = { ...ownLocks };
      const opened = <T extends { lockDate?: string | null; softLockDate?: string | null }>(own: T): T => ({
        ...own, ...(own.lockDate && own.lockDate > before ? { lockDate: before } : {}), ...(own.softLockDate && own.softLockDate > before ? { softLockDate: before } : {}),
      });
      const opening = [...(state === 'open' ? [] : [world]), ...under];
      for (const value of opening) worldPeriodLocks[value] = { ...opened(ownLocks[value] || {}), updatedAt: now };
      const own = worldPeriodLocks[world];
      if (input.beneath && own?.beneath) worldPeriodLocks[world] = { ...own, beneath: opened(own.beneath) };
      const nextOwn = worldPeriodLocks[world] || {};
      t.update(ref, { worldPeriodLocks, updatedAt: now });
      for (const value of opening) await audit(db, t, input, 'PERIOD_REOPENED', `Reopened ${input.month} for world ${value}: ${reason}`, { month: input.month, reason, world: value, previousLockDate: ownLocks[value]?.lockDate || null, previousSoftLockDate: ownLocks[value]?.softLockDate || null });
      return { month: input.month, world, worlds: opening, lockDate: nextOwn.lockDate ?? (ws.lockDate || null), softLockDate: nextOwn.softLockDate ?? (ws.softLockDate || null), worldPeriodLocks };
    }

    const update: DocumentData = { updatedAt: now };
    if (ws.lockDate && ws.lockDate > before) update.lockDate = before;
    if (ws.softLockDate && ws.softLockDate > before) update.softLockDate = before;
    // the months after it are open again too, so their own records say so
    const laterMonths = (await t.get(db.collection('periods').where('workspaceId', '==', input.workspaceId))).docs
      .filter(d => String(d.data()?.periodId || '') > input.month && ['closed', 'soft_closed'].includes(String(d.data()?.status)));
    // EG-3: a year end now after the lock is open again, so its closing document is superseded
    await supersedeClosings(db, t, { workspaceId: input.workspaceId, lockDate: (update.lockDate ?? ws.lockDate) || null, by: input.email || input.uid, reason: `Reopened ${input.month}: ${reason}`, at: now });
    t.update(ref, update);
    const reopened = { status: 'open', reopenedAt: now, reopenedBy: input.email || input.uid, reopenedByUid: input.uid, reopenReason: reason, updatedAt: now };
    t.set(periodRef(db, input.workspaceId, input.month), { workspaceId: input.workspaceId, periodId: input.month, ...reopened }, { merge: true });
    for (const month of laterMonths) t.update(month.ref, reopened);
    const reopenedThrough = later(ws.lockDate, ws.softLockDate);
    await audit(db, t, input, 'PERIOD_REOPENED', `Reopened ${input.month}${reopenedThrough > monthEnd(input.month) ? ` and the months after it (through ${reopenedThrough})` : ''}: ${reason}`, { month: input.month, reason, previousLockDate: ws.lockDate || null, previousSoftLockDate: ws.softLockDate || null });
    return { month: input.month, lockDate: (update.lockDate ?? ws.lockDate) || null, softLockDate: (update.softLockDate ?? ws.softLockDate) || null };
  });
}

export async function partialUnlock(db: Firestore, input: Actor & { fromDate: string; toDate: string; reason: string }, tx?: Transaction) {
  const reason = validatePartialUnlockInput(input);
  const written = validateWorldInput(input.world);

  return inTransaction(db, tx, async (t) => {
    const { ref, ws, role } = await loadWorkspace(db, t, input, CLOSE_ROLES, 'unlock a closed period');
    const world = written ? (await worldScopes(db, t, ws, input.workspaceId, written))[0].world : undefined;
    const locks = world ? worldLockMap(ws) : {};
    const own = world ? (locks[world] || {}) : {};
    const closedThrough = world ? later(own.lockDate, own.softLockDate) : later(ws.lockDate, ws.softLockDate);
    if (!closedThrough || input.fromDate > closedThrough) throw new PeriodCloseError(400, 'Those dates are not closed');
    const toDate = input.toDate > closedThrough ? closedThrough : input.toDate;
    const hardLock = world ? own.lockDate : ws.lockDate;
    if (hardLock && input.fromDate <= hardLock && role !== 'owner') throw new PeriodCloseError(403, 'Only the owner can unlock hard-closed dates');
    if (dayNumber(toDate) - dayNumber(input.fromDate) > 92) throw new PeriodCloseError(400, 'Unlock at most three months at a time');

    // one stretch of days is open at a time: the days that were open until now close again, except those opened now
    const was = world ? own.lockException : ws.lockException;
    if (was?.fromDate) {
      const shut = (from: string, through: string): DaysShut[] => (from <= through ? [{ after: dayBefore(from), through, ...(world ? { world, names: own.names } : {}) }] : []);
      await refuseStuckDrafts(db, t, input.workspaceId, ws, [
        ...shut(was.fromDate, was.toDate < input.fromDate ? was.toDate : dayBefore(input.fromDate)),
        ...shut(was.fromDate > toDate ? was.fromDate : addDaysYMD(toDate, 1), shutAgainThrough(was, world ? own : ws)),
      ]);
    }

    const now = new Date().toISOString();
    const lockException = { fromDate: input.fromDate, toDate, reason, by: input.email || input.uid, byUid: input.uid, at: now };
    if (world) {
      const worldPeriodLocks = { ...locks, [world]: { ...own, lockException, updatedAt: now } };
      t.update(ref, { worldPeriodLocks, updatedAt: now });
      await audit(db, t, input, 'PERIOD_PARTIAL_UNLOCK', `Unlocked ${input.fromDate} to ${toDate} for world ${world}: ${reason}`, { fromDate: input.fromDate, toDate, reason, world });
      return { lockException, world, worldPeriodLocks };
    }
    t.update(ref, { lockException, updatedAt: now });
    await audit(db, t, input, 'PERIOD_PARTIAL_UNLOCK', `Unlocked ${input.fromDate} to ${toDate}: ${reason}`, { fromDate: input.fromDate, toDate, reason });
    return { lockException };
  });
}

export async function relock(db: Firestore, input: Actor & { world?: string }, tx?: Transaction) {
  const written = validateWorldInput(input.world);
  const result = await inTransaction(db, tx, async (t) => {
    const { ref, ws } = await loadWorkspace(db, t, input, CLOSE_ROLES, 'lock the period again');
    if (written) {
      const [{ world }] = await worldScopes(db, t, ws, input.workspaceId, written);
      const locks = worldLockMap(ws);
      const own = locks[world] || {};
      if (!own.lockException) throw new PeriodCloseError(409, 'Nothing is unlocked');
      await refuseStuckDrafts(db, t, input.workspaceId, ws, [{ after: dayBefore(own.lockException.fromDate), through: shutAgainThrough(own.lockException, own), world, names: own.names }]);
      const worldPeriodLocks = { ...locks, [world]: { ...own, lockException: null, updatedAt: new Date().toISOString() } };
      t.update(ref, { worldPeriodLocks, updatedAt: new Date().toISOString() });
      await audit(db, t, input, 'PERIOD_RELOCKED', `Closed ${own.lockException.fromDate} to ${own.lockException.toDate} again for world ${world}`, { fromDate: own.lockException.fromDate, toDate: own.lockException.toDate, world });
      return { lockException: null as null, world, worldPeriodLocks };
    }
    if (!ws.lockException) throw new PeriodCloseError(409, 'Nothing is unlocked');
    await refuseStuckDrafts(db, t, input.workspaceId, ws, [{ after: dayBefore(ws.lockException.fromDate), through: shutAgainThrough(ws.lockException, ws) }]);
    t.update(ref, { lockException: null, updatedAt: new Date().toISOString() });
    await audit(db, t, input, 'PERIOD_RELOCKED', `Closed ${ws.lockException.fromDate} to ${ws.lockException.toDate} again`, { fromDate: ws.lockException.fromDate, toDate: ws.lockException.toDate });
    return { lockException: null as null };
  });
  // L-123: standalone callers rebuild after their own transaction; command callers schedule this after commit.
  if (!tx) {
    await rebuildSnapshots(db, input.workspaceId, input.uid).catch(err => console.warn('[balances] rebuilding after the relock failed:', err instanceof Error ? err.message : err));
  }
  return result;
}

export async function signOff(db: Firestore, input: Actor & { month: string; itemId: string; note?: string; remove?: boolean }, tx?: Transaction) {
  const isStep = validateSignOffInput(input);
  const note = String(input.note || '').trim().slice(0, 500);

  return inTransaction(db, tx, async (t) => {
    const { ws } = await loadWorkspace(db, t, input, WRITER_ROLES, 'sign off checklist items');
    // the client's own steps (BD-10): only one of this workspace's; a removed step's sign-off may still be taken back
    const steps = Array.isArray(ws.closeSteps) ? (ws.closeSteps as CloseStep[]) : [];
    if (isStep && !input.remove && !steps.some(s => `${STEP_PREFIX}${s.id}` === input.itemId)) throw new PeriodCloseError(400, 'Unknown checklist item');
    const world = validateWorldInput(input.world);
    if (monthCloseState(input.month, { ...ws, lockException: null }, world) === 'hard') throw new PeriodCloseError(409, `${input.month} is hard-closed; its sign-offs are final`);
    const ref = periodRef(db, input.workspaceId, input.month);
    const existing = (await t.get(ref)).data();
    const signOffs = { ...((existing?.signOffs as Record<string, unknown>) || {}) };
    const now = new Date().toISOString();
    if (input.remove) delete signOffs[input.itemId];
    else signOffs[input.itemId] = { by: input.email || input.uid, byUid: input.uid, at: now, ...(note ? { note } : {}) };
    t.set(ref, {
      workspaceId: input.workspaceId, periodId: input.month, startDate: `${input.month}-01`, endDate: monthEnd(input.month),
      ...(existing?.status ? {} : { status: 'open' }), signOffs, updatedAt: now,
    }, { merge: true });
    await audit(db, t, input, 'PERIOD_SIGN_OFF', `${input.remove ? 'Removed the sign-off of' : 'Signed off'} "${input.itemId}" for ${input.month}${note ? `: ${note}` : ''}`, { month: input.month, itemId: input.itemId });
    return { signOffs };
  });
}

/**
 * A checklist per client (BD-10): owners and accountants keep the workspace's own month-end steps.
 * The whole list is sent; new steps get an id here. Sign-offs already given stay with their months.
 */
export async function saveCloseSteps(db: Firestore, input: Actor & { steps: Array<{ id?: string; title: string; frequency: string }>; opened?: unknown }, tx?: Transaction) {
  validateCloseSteps(input.steps);
  return inTransaction(db, tx, async (t) => {
    const { ref, ws } = await loadWorkspace(db, t, input, CLOSE_ROLES, 'change the month-end steps');
    const before = Array.isArray(ws.closeSteps) ? (ws.closeSteps as CloseStep[]) : [];
    const next = mergeSavedList(input.opened, before, input.steps);
    validateCloseSteps(next);
    const steps: CloseStep[] = next.map(s => ({
      id: s.id || `cs_${crypto.randomBytes(6).toString('hex')}`,
      title: String(s.title).trim(),
      frequency: s.frequency as CloseStep['frequency'],
    }));
    const added = steps.filter(s => !before.some(b => b.id === s.id)).map(s => s.title);
    const removed = before.filter(b => !steps.some(s => s.id === b.id)).map(b => b.title);
    t.update(ref, { closeSteps: steps, updatedAt: new Date().toISOString() });
    const what = [added.length ? `added ${added.map(a => `"${a}"`).join(', ')}` : '', removed.length ? `removed ${removed.map(r => `"${r}"`).join(', ')}` : ''].filter(Boolean).join('; ');
    await audit(db, t, input, 'CLOSE_STEPS_SAVED', `Month-end steps saved (${steps.length})${what ? `: ${what}` : ''}`, { count: steps.length });
    return { closeSteps: steps };
  });
}
