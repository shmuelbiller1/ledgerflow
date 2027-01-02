/** Action pinning helpers used by scripts/pins.ts and the permission map tests. */
import type { PinnedActionLine } from './collect';

export function pinExactNames(argv: readonly string[], flag: string): (id: string) => boolean {
  const at = argv.indexOf(flag);
  if (at < 0) return () => false;
  const names: string[] = [];
  for (let i = at + 1; i < argv.length && !argv[i].startsWith('--'); i += 1) names.push(argv[i]);
  return id => names.includes(id);
}

export interface PinnedActionComparison {
  actions: PinnedActionLine[];
  added: string[];
  removed: string[];
  changed: string[];
  accepted: string[];
}

/**
 * The pinned action lines after this change. A new action is added. A changed, removed or
 * re-added action is kept as it was unless a reviewer accepts that id by name.
 */
export function nextPinnedActions(
  pinned: readonly PinnedActionLine[],
  current: readonly PinnedActionLine[],
  accepted: (id: string) => boolean = () => false,
): PinnedActionComparison {
  const before = new Map(pinned.map(line => [line.id, line]));
  const now = new Map(current.map(line => [line.id, line]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const acceptedIds: string[] = [];
  const actions: PinnedActionLine[] = [];
  for (const line of current) {
    const was = before.get(line.id);
    if (!was) {
      added.push(line.id);
      actions.push(line);
    } else if (JSON.stringify(was) !== JSON.stringify(line)) {
      changed.push(line.id);
      if (accepted(line.id)) {
        acceptedIds.push(line.id);
        actions.push(line);
      } else {
        actions.push(was);
      }
    } else {
      actions.push(was);
    }
  }
  for (const line of pinned) {
    if (now.has(line.id)) continue;
    removed.push(line.id);
    if (!accepted(line.id)) actions.push(line);
  }
  actions.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { actions, added, removed, changed, accepted: acceptedIds };
}
