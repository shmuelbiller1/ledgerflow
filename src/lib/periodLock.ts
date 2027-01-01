/**
 * Closed periods (R-03 soft vs hard close, R-10 lock by role, BA-15 partial unlock): which dates
 * are closed for whom. Used by the server posting checks and the screens; the database has the
 * same rule in lf_period_open (supabase/migrations), so keep the two in step.
 *
 * - lockDate: hard close. Nobody posts on or before it.
 * - softLockDate: soft close. Owners and accountants may still post (adjusting entries) on or
 *   before it; bookkeepers may not.
 * - lockException: a partial unlock, a date range inside the closed period that is open again
 *   until it is closed again.
 */
import { labelKey } from './canonicalLineDimensions';
import { workspaceRole as sharedWorkspaceRole } from '../areas/platform/domain/workspaceMembership';

export interface LockException {
  fromDate: string;
  toDate: string;
  reason?: string;
  by?: string;
  at?: string;
}

export interface WorldPeriodLockSettings {
  lockDate?: string | null;
  softLockDate?: string | null;
  lockException?: LockException | null;
  updatedAt?: string;
  closedBy?: string;
  /** What else this value is or was called: an entry may name a company by any of them (lockedCompanyNames.ts keeps the list). */
  names?: string[];
  /** How far the values beneath this one were closed with it, when whoever closed it chose that. A value that comes under it later is closed as far. */
  beneath?: { lockDate?: string | null; softLockDate?: string | null } | null;
}

export interface PeriodLockSettings {
  uid?: unknown;
  roles?: unknown;
  members?: unknown;
  admins?: unknown;
  lockDate?: string | null;
  softLockDate?: string | null;
  lockException?: LockException | null;
  /** Path B: per-world lock dates inside one workspace, keyed by the world value (dimension node id). */
  worldPeriodLocks?: Record<string, WorldPeriodLockSettings> | null;
  dimensions?: unknown;
  /** These books were moved to another home currency (#1319 ANY-8 b): nothing more is recorded in them. Server-only. */
  movedTo?: { workspaceId?: string; currency?: string; date?: string } | null;
}

/** Roles that close and reopen periods and may post into a soft-closed period. */
export const CLOSE_ROLES: readonly string[] = ['owner', 'accountant'];

export function workspaceRole(ws: Pick<PeriodLockSettings, 'uid' | 'roles' | 'members' | 'admins'> | null | undefined, uid: string): string {
  return sharedWorkspaceRole(ws, uid);
}

/** The last closed date for this user (hard close, or the soft close when they may not post past it). */
export function effectiveLockDate(ws: PeriodLockSettings | null | undefined, uid: string): string | null {
  if (!ws) return null;
  const hard = ws.lockDate || '';
  const soft = CLOSE_ROLES.includes(workspaceRole(ws, uid)) ? '' : (ws.softLockDate || '');
  const latest = hard > soft ? hard : soft;
  return latest || null;
}

/** Whether a date is closed, given the user's lock date and the partial unlock (if any). */
export function isLockedDate(date: string | null | undefined, lockDate: string | null | undefined, exception?: LockException | null): boolean {
  if (!lockDate) return false;
  const day = date ? date.slice(0, 10) : '';
  if (day && exception?.fromDate && exception?.toDate && day >= exception.fromDate && day <= exception.toDate) return false;
  return !day || day <= lockDate;
}

export interface PostingLock {
  kind: 'hard' | 'soft' | 'world-unknown' | 'moved';
  through: string;
  /** The world value whose own lock refused the posting, when a per-world lock (not the whole book) did. */
  world?: string;
}

/**
 * A caller that has only a date and cannot tell which world an entry belongs to must pass this
 * sentinel. In a workspace with per-world locks, such a posting is refused (never treated as open).
 */
export const WORLDS_UNKNOWN = Symbol('worlds-unknown');
export type PostingWorlds = readonly string[] | string | null | undefined | typeof WORLDS_UNKNOWN;

export type WorldLockMap = Record<string, WorldPeriodLockSettings> | null | undefined;

/** The workspace's world axis id (the first dimension marked isWorld, preferring id `world`), or null. */
export function worldAxisIdOf(ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): string | null {
  const dims = Array.isArray(ws?.dimensions) ? ws!.dimensions as Array<{ id?: unknown; isWorld?: unknown }> : [];
  const worlds = dims.filter(d => d && typeof d === 'object' && d.isWorld === true);
  if (!worlds.length) return null;
  return String((worlds.find(d => String(d.id || '') === 'world') || worlds[0]).id || '') || null;
}

const OLDER_FIELDS = ['class', 'location', 'project', 'department'];

/**
 * What one record says for the world axis, read as a report reads a label (storedLineDimension): its map, else its older
 * field, else a "label:value" tag. A shared line also says what each share says.
 */
function worldsSaid(record: unknown, axis: string): string[] {
  if (!record || typeof record !== 'object') return [];
  const row = record as Record<string, unknown>;
  const dims = row.dimensions as Record<string, unknown> | null | undefined;
  const label = labelKey(axis);
  // every other spelling, so an empty one does not hide the one that says something
  const written = Object.keys(dims ?? {}).filter(id => labelKey(id) === label && id !== label && id !== axis).map(id => dims?.[id]);
  const tag = (Array.isArray(row.tags) ? row.tags : []).find(t => typeof t === 'string' && t.includes(':') && labelKey(t.split(':')[0]) === label) as string | undefined;
  const own = [dims?.[axis], dims?.[label], ...written, ...(OLDER_FIELDS.includes(label) ? [row[label], row[`${label}Id`]] : []), tag?.slice(tag.indexOf(':') + 1)]
    .find((v): v is string => typeof v === 'string' && v.trim() !== '' && v.trim() !== 'Unassigned');
  const shares = Array.isArray(row.splitAllocations) ? row.splitAllocations : [];
  return [...(own ? [own.trim()] : []), ...shares.flatMap(share => worldsSaid(share, axis))];
}

const inOrder = (values: Iterable<string>) => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The world values an entry names on its header, lines, items or splits, as written (empty when untagged or no world axis). */
export function worldValuesOfEntry(entry: { dimensions?: unknown; tags?: unknown; lines?: unknown; items?: unknown; splits?: unknown } | null | undefined, ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): string[] {
  // (line dimensions are the source of truth; the header map is included for header-only drafts)
  const axis = worldAxisIdOf(ws);
  if (!entry || !axis) return [];
  return inOrder([entry, ...[entry.lines, entry.items, entry.splits].flatMap(list => (Array.isArray(list) ? list : []))].flatMap(row => worldsSaid(row, axis)));
}

/**
 * World values from a request or command payload. Returns WORLDS_UNKNOWN when the payload carries
 * no entry-like object, so the caller refuses the posting in a workspace with per-world locks.
 * This is for prechecks and other callers that do not yet hold the final journal entry.
 */
export function worldValuesOfPayload(value: unknown, ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): readonly string[] | typeof WORLDS_UNKNOWN {
  const axis = worldAxisIdOf(ws);
  if (!axis) return [];
  const values = new Set<string>();
  let sawEntry = false;
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if ('dimensions' in obj) sawEntry = true;
    for (const world of worldsSaid(obj, axis)) values.add(world);
    for (const key of ['lines', 'items', 'splits'] as const) {
      if (Array.isArray(obj[key])) {
        sawEntry = true;
        for (const line of obj[key] as unknown[]) visit(line, depth + 1);
      }
    }
    for (const key of ['entry', 'transaction', 'invoice', 'bill', 'creditNote', 'vendorCredit', 'payment', 'document', 'rows', 'entries', 'transactions', 'allocations', 'documents', 'credits'] as const) {
      if (key in obj) visit(obj[key], depth + 1);
    }
  };
  visit(value, 0);
  return sawEntry ? inOrder(values) : WORLDS_UNKNOWN;
}

/**
 * For a check that comes before the entry is made: the worlds the request itself names, or none. Only where the entry is
 * checked again with its own labels before it is saved. A payment never says which company it is for; the invoices it pays do.
 */
export function namedWorlds(value: unknown, ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): readonly string[] {
  const said = worldValuesOfPayload(value, ws);
  return said === WORLDS_UNKNOWN ? [] : said;
}

/** What a command's request says before its entry is made (`checksOwnWorlds`: its service checks the entry itself). */
export const commandWorlds = (command: { checksOwnWorlds?: true }, input: unknown, ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): PostingWorlds =>
  (command.checksOwnWorlds ? namedWorlds(input, ws) : worldValuesOfPayload(input, ws));

const spelled = (value: string) => value.normalize('NFC').toLowerCase().trim();

/** Whether a value as written is the one this lock is for: its code or any of its names, in any case. */
export const isLockOf = (code: string, own: WorldPeriodLockSettings | null | undefined, written: string): boolean =>
  [code, ...(own?.names || [])].some(name => spelled(name) === spelled(written));

/** The lock of one world value, found by its code or any of its names: [code, settings]. */
export function worldLockOf(locks: WorldLockMap, written: string): [string, WorldPeriodLockSettings] | undefined {
  const all = Object.entries(locks || {}).filter(([, own]) => own && typeof own === 'object');
  return all.find(([code]) => code === written) || all.find(([code, own]) => isLockOf(code, own, written));
}

function lockForSettings(date: string | null | undefined, settings: PeriodLockSettings, uid: string): PostingLock | null {
  if (settings.lockDate && isLockedDate(date, settings.lockDate, settings.lockException)) return { kind: 'hard', through: settings.lockDate };
  const lockDate = effectiveLockDate(settings, uid);
  if (lockDate && isLockedDate(date, lockDate, settings.lockException)) return { kind: 'soft', through: lockDate };
  return null;
}

/**
 * Why this user may not post on this date, or null when the date is open for them.
 *
 * Path B: pass the entry's world values as `worlds`. The whole-book lock always applies; in addition
 * each named world value's own lock (workspace.worldPeriodLocks[world]) applies to any entry that
 * touches that world. An entry with no world values is checked against the whole-book lock only.
 */
export function postingLock(date: string | null | undefined, ws: PeriodLockSettings | null | undefined, uid: string, worlds: PostingWorlds): PostingLock | null {
  if (!ws) return null;
  if (ws.movedTo) return { kind: 'moved', through: ws.movedTo.date || '' };
  const bookLock = lockForSettings(date, ws, uid);
  if (bookLock) return bookLock;
  const locks = ws.worldPeriodLocks && typeof ws.worldPeriodLocks === 'object' ? ws.worldPeriodLocks : null;
  const hasWorldLocks = Boolean(locks && Object.keys(locks).length > 0);
  const unknown = worlds === WORLDS_UNKNOWN;
  const list = Array.isArray(worlds) ? worlds : worlds && !unknown ? [worlds] : [];
  if ((!list.length && !unknown) || !hasWorldLocks) return null;
  // every lock the entry touches, by the value's code or any of its names; two values may share a name, and then both hold
  for (const world of inOrder(Object.keys(locks!))) {
    const own = locks![world];
    if (!own || typeof own !== 'object' || (!unknown && !list.some(written => isLockOf(world, own, written)))) continue;
    // Carries the workspace's owner/roles: a per-world soft close blocks bookkeepers/viewers, not owners/accountants.
    const lock = lockForSettings(date, { ...own, uid: ws.uid, roles: ws.roles, members: ws.members, admins: ws.admins }, uid);
    // not said which world: refused only on a day that is closed for one of them
    if (lock) return unknown ? { kind: 'world-unknown', through: lock.through, world } : { ...lock, world };
  }
  return null;
}

/** Books that moved to another home currency stay readable; the new ones are where the work goes on. */
export const MOVED_BOOKS = 'These books are read only: the business moved to another home currency. Record it in the new books.';

export function lockMessage(date: string | null | undefined, lock: PostingLock): string {
  if (lock.kind === 'world-unknown') {
    return `Period Locked: ${date ? `${date.slice(0, 10)} is` : 'the date is'} in a closed period for world ${lock.world} (closed through ${lock.through}), and this does not say which world it is for. Say which, choose a later date, or ask an owner to reopen that world.`;
  }
  if (lock.kind === 'moved') return MOVED_BOOKS;
  const when = date ? `${date.slice(0, 10)} is` : 'The date is';
  const where = lock.world ? ` for world ${lock.world}` : '';
  return lock.kind === 'hard'
    ? `Period Locked: ${when} in a closed period${where} (closed through ${lock.through}).`
    : `Period Locked: ${when} in a soft-closed period${where} (through ${lock.through}); only owners and accountants can post there.`;
}

/** Throws the "Period Locked" error when the date is closed for this user (and any named world). */
export function assertPostingOpen(date: string | null | undefined, ws: PeriodLockSettings | null | undefined, uid: string, worlds: PostingWorlds): void {
  const lock = postingLock(date, ws, uid, worlds);
  if (lock) throw new Error(lockMessage(date, lock));
}

/** Last day of a YYYY-MM month (integer maths, no time zones). */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return `${month}-${String(days).padStart(2, '0')}`;
}

/** The day before a YYYY-MM-DD date (integer maths). */
export function dayBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (d > 1) return `${y}-${String(m).padStart(2, '0')}-${String(d - 1).padStart(2, '0')}`;
  if (m > 1) return monthEnd(`${y}-${String(m - 1).padStart(2, '0')}`);
  return `${y - 1}-12-31`;
}

/** The later of two dates, either of which may be missing. */
export const later = (a?: string | null, b?: string | null) => ((a || '') > (b || '') ? a || '' : b || '');

export type MonthCloseState = 'open' | 'soft' | 'hard' | 'partly-open';

function stateOf(month: string, settings: PeriodLockSettings): MonthCloseState {
  const end = monthEnd(month);
  const state: MonthCloseState = settings.lockDate && settings.lockDate >= end ? 'hard' : settings.softLockDate && settings.softLockDate >= end ? 'soft' : 'open';
  const ex = settings.lockException;
  if (state !== 'open' && ex?.fromDate && ex?.toDate && ex.fromDate <= end && ex.toDate >= `${month}-01`) return 'partly-open';
  return state;
}

/** How a month looks under the current lock settings (the lock dates are cumulative); with `world`, includes that world's own lock. */
export function monthCloseState(month: string, ws: PeriodLockSettings | null | undefined, world?: string | null): MonthCloseState {
  if (!ws) return 'open';
  const book = stateOf(month, ws);
  if (!world) return book;
  const own = worldLockOf(ws.worldPeriodLocks, world)?.[1];
  if (!own) return book;
  const local = stateOf(month, own as PeriodLockSettings);
  if (book === 'hard' || local === 'hard') return 'hard';
  if (book === 'partly-open' || local === 'partly-open') return 'partly-open';
  if (book === 'soft' || local === 'soft') return 'soft';
  return 'open';
}
