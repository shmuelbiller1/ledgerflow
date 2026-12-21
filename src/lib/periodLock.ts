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
}

export interface PeriodLockSettings {
  uid?: unknown;
  roles?: unknown;
  lockDate?: string | null;
  softLockDate?: string | null;
  lockException?: LockException | null;
  /** Path B: per-world lock dates inside one workspace, keyed by the world value (dimension node id). */
  worldPeriodLocks?: Record<string, WorldPeriodLockSettings> | null;
  dimensions?: unknown;
}

/** Roles that close and reopen periods and may post into a soft-closed period. */
export const CLOSE_ROLES: readonly string[] = ['owner', 'accountant'];

export function workspaceRole(ws: Pick<PeriodLockSettings, 'uid' | 'roles'> | null | undefined, uid: string): string {
  if (!ws) return 'viewer';
  if (ws.uid === uid) return 'owner';
  const role = (ws.roles as Record<string, unknown> | undefined)?.[uid];
  return typeof role === 'string' ? role : 'viewer';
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
  kind: 'hard' | 'soft';
  through: string;
  /** The world value whose own lock refused the posting, when a per-world lock (not the whole book) did. */
  world?: string;
}

export type WorldLockMap = Record<string, WorldPeriodLockSettings> | null | undefined;

/** The workspace's world axis id (the first dimension marked isWorld, preferring id `world`), or null. */
export function worldAxisIdOf(ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): string | null {
  const dims = Array.isArray(ws?.dimensions) ? ws!.dimensions as Array<{ id?: unknown; isWorld?: unknown }> : [];
  const worlds = dims.filter(d => d && typeof d === 'object' && d.isWorld === true);
  if (!worlds.length) return null;
  return String((worlds.find(d => String(d.id || '') === 'world') || worlds[0]).id || '') || null;
}

/** The world value ids an entry carries on its header or its lines (empty when untagged or no world axis). */
export function worldValuesOfEntry(entry: { dimensions?: Record<string, unknown>; lines?: Array<{ dimensions?: Record<string, unknown> }> } | null | undefined, ws: Pick<PeriodLockSettings, 'dimensions'> | null | undefined): string[] {
  // (line dimensions are the source of truth; the header map is included for header-only drafts)
  const axis = worldAxisIdOf(ws);
  if (!entry || !axis) return [];
  const values = new Set<string>();
  const add = (dims: Record<string, unknown> | undefined) => {
    const raw = dims?.[axis];
    if (typeof raw === 'string' && raw.trim() && raw.trim() !== 'Unassigned') values.add(raw.trim());
  };
  add(entry.dimensions as Record<string, unknown> | undefined);
  for (const line of entry.lines || []) add(line?.dimensions as Record<string, unknown> | undefined);
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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
export function postingLock(date: string | null | undefined, ws: PeriodLockSettings | null | undefined, uid: string, worlds?: readonly string[] | string | null): PostingLock | null {
  if (!ws) return null;
  const bookLock = lockForSettings(date, ws, uid);
  if (bookLock) return bookLock;
  const list = Array.isArray(worlds) ? worlds : worlds ? [worlds] : [];
  if (!list.length || !ws.worldPeriodLocks || typeof ws.worldPeriodLocks !== 'object') return null;
  for (const world of [...new Set(list)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const own = ws.worldPeriodLocks[world];
    if (!own || typeof own !== 'object') continue;
    // Carries the workspace's owner/roles: a per-world soft close blocks bookkeepers/viewers, not owners/accountants.
    const lock = lockForSettings(date, { ...own, uid: ws.uid, roles: ws.roles }, uid);
    if (lock) return { ...lock, world };
  }
  return null;
}

export function lockMessage(date: string | null | undefined, lock: PostingLock): string {
  const when = date ? `${date.slice(0, 10)} is` : 'The date is';
  const where = lock.world ? ` for world ${lock.world}` : '';
  return lock.kind === 'hard'
    ? `Period Locked: ${when} in a closed period${where} (closed through ${lock.through}).`
    : `Period Locked: ${when} in a soft-closed period${where} (through ${lock.through}); only owners and accountants can post there.`;
}

/** Throws the "Period Locked" error when the date is closed for this user (and any named world). */
export function assertPostingOpen(date: string | null | undefined, ws: PeriodLockSettings | null | undefined, uid: string, worlds?: readonly string[] | string | null): void {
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
  const own = ws.worldPeriodLocks?.[world];
  if (!own || typeof own !== 'object') return book;
  const local = stateOf(month, own as PeriodLockSettings);
  if (book === 'hard' || local === 'hard') return 'hard';
  if (book === 'partly-open' || local === 'partly-open') return 'partly-open';
  if (book === 'soft' || local === 'soft') return 'soft';
  return 'open';
}
