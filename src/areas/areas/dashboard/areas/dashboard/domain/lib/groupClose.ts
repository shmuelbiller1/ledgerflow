/**
 * #1319 Trust (line 90): each company's close state for a month, for the month-end close across a group of books
 * (src/components/ledger/GroupCloseStatus.tsx). It reads the same workspace lock fields and `monthCloseState` the
 * close itself uses, so the two cannot disagree.
 */
import { labelIn } from './canonicalLineDimensions';
import { byCodeUnit } from './codeUnitOrder';
import { monthCloseState, worldLockOf, type MonthCloseState, type PeriodLockSettings } from './periodLock';
import type { WorkspaceGroup } from './workspaceGroups';
import type { Transaction } from '../types';

export interface GroupCloseRow { workspaceId: string; name: string; state: MonthCloseState | null; closedThrough: string }

/** The group's members and their state for the month; `state: null` when this person cannot open the member. */
export function groupCloseRows(group: WorkspaceGroup, month: string, workspaces: ReadonlyArray<{ id: string; name?: string; lockDate?: string | null; softLockDate?: string | null; lockException?: { fromDate: string; toDate: string } | null }>): GroupCloseRow[] {
  return group.workspaceIds.map(id => {
    const ws = workspaces.find(w => w.id === id);
    if (!ws) return { workspaceId: id, name: '', state: null, closedThrough: '' };
    const closedThrough = [ws.lockDate || '', ws.softLockDate || ''].sort(byCodeUnit).pop() || '';
    return { workspaceId: id, name: ws.name || id, state: monthCloseState(month, ws), closedThrough };
  });
}

/** All distinct values of the world label used by loaded entries (lines included) plus any per-world locks. */
export function worldValues(transactions: readonly Transaction[], worldId: string, ws?: Pick<PeriodLockSettings, 'worldPeriodLocks'>): string[] {
  const values = new Set<string>();
  for (const tx of transactions) {
    const own = labelIn(tx.dimensions, worldId);
    if (own) values.add(own);
    for (const line of tx.lines || []) {
      const value = labelIn((line as { dimensions?: Record<string, string> }).dimensions, worldId);
      if (value) values.add(value);
    }
  }
  for (const value of Object.keys(ws?.worldPeriodLocks || {})) if (value) values.add(value);
  return [...values].sort(byCodeUnit);
}

/** How many distinct values of the world label the loaded entries use (lines included). */
export function worldValuesInUse(transactions: readonly Transaction[], worldId: string): number {
  return new Set(transactions.flatMap(tx => {
    const own = labelIn(tx.dimensions, worldId);
    const lines = (tx.lines || []).map(line => labelIn((line as { dimensions?: Record<string, string> }).dimensions, worldId));
    return [own, ...lines].filter(Boolean);
  })).size;
}

export interface WorldCloseRow { worldId: string; state: MonthCloseState; closedThrough: string }

/** Path B: each world value's own close state for the month (the book lock counts for every value). */
export function worldCloseRows(
  ws: Pick<PeriodLockSettings, 'lockDate' | 'softLockDate' | 'worldPeriodLocks'>,
  month: string,
  worldId: string,
  transactions: readonly Transaction[],
): WorldCloseRow[] {
  return worldValues(transactions, worldId, ws).map(worldIdValue => {
    const own = worldLockOf(ws.worldPeriodLocks, worldIdValue)?.[1];
    const closedThrough = [ws.lockDate || '', ws.softLockDate || '', own?.lockDate || '', own?.softLockDate || ''].sort(byCodeUnit).pop() || '';
    return { worldId: worldIdValue, state: monthCloseState(month, ws as PeriodLockSettings, worldIdValue), closedThrough };
  });
}
