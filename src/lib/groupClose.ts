/**
 * #1319 Trust (line 90): each company's close state for a month, for the month-end close across a group of books
 * (src/components/ledger/GroupCloseStatus.tsx). It reads the same workspace lock fields and `monthCloseState` the
 * close itself uses, so the two cannot disagree.
 */
import { byCodeUnit } from './codeUnitOrder';
import { monthCloseState, type MonthCloseState } from './periodLock';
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

/** How many distinct values of the world label the loaded entries use (lines included). */
export function worldValuesInUse(transactions: readonly Transaction[], worldId: string): number {
  const values = new Set<string>();
  for (const tx of transactions) {
    const own = tx.dimensions?.[worldId];
    if (own) values.add(own);
    for (const line of tx.lines || []) {
      const value = (line as { dimensions?: Record<string, string> }).dimensions?.[worldId];
      if (value) values.add(value);
    }
  }
  return values.size;
}
