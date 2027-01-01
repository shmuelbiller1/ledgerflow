/**
 * #1319 Path A bulk cross-workspace operations for one group of books.
 *
 * - `groupCloseStatus`: one read of every member's close state for a month, using the same
 *   `monthCloseState` and lock fields the close itself uses. Members the caller cannot open stay
 *   out (state null, name hidden), exactly as the group reports do.
 * - `closeGroupPeriods`: closes a month across selected member workspaces, one workspace at a
 *   time through `closePeriod` (the single authoritative close), each in its own database
 *   transaction. Every workspace is authorized on its own (owner/accountant there), its own
 *   drafts/locks are checked, and its own audit row is written. One refusal does not silently
 *   close another; results are reported per workspace.
 */
import type { Firestore } from '../db/firestore';
import { canReadGroup, openable, WorkspaceGroupError } from './workspaceGroupService';
import { closePeriod, PeriodCloseError } from './periodCloseService';
import { CLOSE_ROLES, monthCloseState, monthEnd, workspaceRole, type MonthCloseState, type PeriodLockSettings } from '../../lib/periodLock';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface GroupCloseStatusRow {
  workspaceId: string;
  name: string;
  state: MonthCloseState | null;
  closedThrough: string;
  canClose: boolean;
  reason?: string;
}

export interface GroupCloseStatusResult {
  group: { id: string; name: string };
  month: string;
  rows: GroupCloseStatusRow[];
  closed: number;
  softClosed: number;
  open: number;
  notOpen: number;
}

const later = (a?: string | null, b?: string | null) => ((a || '') > (b || '') ? a || '' : b || '');

/** The month's state across the whole book and every world lock, so a world close is never shown as open. */
function fullCloseState(month: string, ws: PeriodLockSettings): MonthCloseState {
  let state = monthCloseState(month, ws);
  for (const world of Object.keys(ws.worldPeriodLocks || {})) {
    if (!ws.worldPeriodLocks?.[world]) continue;
    const own = monthCloseState(month, ws, world);
    if (own === 'hard') return 'hard';
    if (own === 'partly-open' && state !== 'hard') state = 'partly-open';
    else if (own === 'soft' && state === 'open') state = 'soft';
  }
  return state;
}

/** The latest lock date across the whole book and every world lock. */
function fullClosedThrough(ws: PeriodLockSettings): string {
  let through = later(ws.lockDate, ws.softLockDate);
  for (const own of Object.values(ws.worldPeriodLocks || {})) {
    if (!own || typeof own !== 'object') continue;
    through = later(through, later(own.lockDate, own.softLockDate));
  }
  return through;
}

async function readGroup(db: Firestore, uid: string, groupId: string): Promise<{ id: string; name: string; workspaceIds: string[]; raw: Record<string, unknown> }> {
  const raw = (await db.collection('workspaceGroups').doc(groupId).get()).data();
  if (!raw || !canReadGroup(raw, uid)) throw new WorkspaceGroupError(404, 'Group not found');
  const workspaceIds = Array.isArray(raw.workspaceIds) ? raw.workspaceIds as string[] : [];
  return { id: groupId, name: String(raw.name || ''), workspaceIds, raw };
}

function validateMonth(month: string): void {
  if (!MONTH.test(month)) throw new WorkspaceGroupError(400, 'Month must be YYYY-MM');
}

export async function groupCloseStatus(db: Firestore, input: { uid: string; groupId: string; month: string }): Promise<GroupCloseStatusResult> {
  validateMonth(input.month);
  const group = await readGroup(db, input.uid, input.groupId);
  const open = await openable(db, input.uid);
  const visibleIds = group.workspaceIds.filter(id => open.has(id));
  const snaps = visibleIds.length ? await db.getAll(...visibleIds.map(id => db.collection('workspaces').doc(id))) : [];
  const byId = new Map<string, Record<string, unknown>>();
  snaps.forEach((snap, index) => {
    if (snap.exists && snap.data()) byId.set(visibleIds[index], snap.data() as Record<string, unknown>);
  });
  const rows: GroupCloseStatusRow[] = group.workspaceIds.map(id => {
    const data = byId.get(id);
    if (!data || !open.has(id)) {
      return { workspaceId: id, name: '', state: null, closedThrough: '', canClose: false, reason: 'not_open' };
    }
    const ws = data as PeriodLockSettings;
    const state = fullCloseState(input.month, ws);
    const closedThrough = fullClosedThrough(ws);
    const role = workspaceRole(ws, input.uid);
    const canClose = CLOSE_ROLES.includes(role) && state !== 'hard';
    return {
      workspaceId: id,
      name: String(data.name || id),
      state,
      closedThrough,
      canClose,
      ...(canClose ? {} : { reason: !CLOSE_ROLES.includes(role) ? 'role' : 'already_closed' }),
    };
  });
  return {
    group: { id: group.id, name: group.name },
    month: input.month,
    rows,
    closed: rows.filter(r => r.state === 'hard').length,
    softClosed: rows.filter(r => r.state === 'soft' || r.state === 'partly-open').length,
    open: rows.filter(r => r.state === 'open').length,
    notOpen: rows.filter(r => r.state === null).length,
  };
}

export interface GroupCloseOutcome {
  workspaceId: string;
  status: 'closed' | 'refused';
  lockDate?: string | null;
  softLockDate?: string | null;
  code?: string;
  reason?: string;
}

export interface GroupClosePeriodsResult {
  group: { id: string; name: string };
  month: string;
  mode: 'soft' | 'hard';
  results: GroupCloseOutcome[];
  closed: number;
  refused: number;
}

export async function closeGroupPeriods(db: Firestore, input: {
  uid: string; email?: string; groupId: string; month: string; mode: 'soft' | 'hard'; workspaceIds?: string[];
}): Promise<GroupClosePeriodsResult> {
  validateMonth(input.month);
  if (input.mode !== 'soft' && input.mode !== 'hard') throw new WorkspaceGroupError(400, 'Choose a soft or hard close');
  const group = await readGroup(db, input.uid, input.groupId);
  const targets = input.workspaceIds && input.workspaceIds.length ? [...new Set(input.workspaceIds)] : group.workspaceIds;
  if (!targets.length) throw new WorkspaceGroupError(400, 'Choose at least one member workspace to close');
  const results: GroupCloseOutcome[] = [];
  for (const workspaceId of targets) {
    if (!group.workspaceIds.includes(workspaceId)) {
      results.push({ workspaceId, status: 'refused', code: 'NOT_IN_GROUP', reason: 'This workspace is not a member of the chosen group.' });
      continue;
    }
    try {
      // One authoritative close per workspace: it re-checks membership and close role in that
      // workspace, drafts, the lock, and writes that workspace's audit row.
      const result = await closePeriod(db, {
        workspaceId, uid: input.uid, ...(input.email ? { email: input.email } : {}),
        month: input.month, mode: input.mode,
      });
      results.push({ workspaceId, status: 'closed', lockDate: result.lockDate ?? null, softLockDate: result.softLockDate ?? null });
    } catch (error) {
      if (error instanceof PeriodCloseError) {
        results.push({ workspaceId, status: 'refused', code: error.code || (error.status === 403 ? 'ROLE_REQUIRED' : error.status === 409 ? 'CONFLICT' : 'INVALID_INPUT'), reason: error.message });
      } else {
        results.push({ workspaceId, status: 'refused', code: 'ERROR', reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return {
    group: { id: group.id, name: group.name },
    month: input.month,
    mode: input.mode,
    results,
    closed: results.filter(r => r.status === 'closed').length,
    refused: results.filter(r => r.status === 'refused').length,
  };
}

/** Whether a month has ended before today in UTC (a light pre-check for status displays). */
export function monthEnded(month: string, today = new Date().toISOString().slice(0, 10)): boolean {
  return monthEnd(month) <= today;
}
