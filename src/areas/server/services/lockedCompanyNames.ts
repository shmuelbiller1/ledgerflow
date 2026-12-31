import { later, worldAxisIdOf, worldLockOf, type PeriodLockSettings, type WorldLockMap } from '../../lib/periodLock';
import { labelValueNodes, stableLabelValue, valuesSharingName } from '../../lib/dimensionUtils';
import { descendants } from '../../lib/labelTree';
import type { DimensionNode } from '../../types';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { workspaceIn } from '../db/oneSaving';
import { withLabelFamily } from '../../areas/accounting/server/labelFamilies';

/**
 * A company's own closed month (Path B) holds for every way an entry may name the company. The names are kept with the lock,
 * so each posting check, here and in the database, has them without reading the label's values. A name it no longer has
 * stays: entries written under it are still in the closed month. One that has since become another value's goes.
 */
const key = (value: string) => value.normalize('NFC').toLowerCase().trim();

export function namesOfLock(code: string, axis: string, nodes: readonly DimensionNode[], kept: readonly string[] = []): string[] {
  const found = labelValueNodes(code, axis, nodes);
  const self = found.byId || (found.byName.length === 1 ? found.byName[0] : null);
  const others = nodes.filter(node => node !== self);
  const codes = new Set(others.map(node => key(node.id)));
  const theirs = new Set(others.flatMap(node => [node.description, ...(node.aliases || [])]).filter(name => typeof name === 'string').map(key));
  const own = self ? [self.id, self.description, ...(self.aliases || [])] : [];
  const names = new Map([...own, ...kept.filter(name => !theirs.has(key(name)))]
    .filter(name => typeof name === 'string' && key(name) && key(name) !== key(code) && !codes.has(key(name))).map(name => [key(name), name.trim()] as const));
  return [...names.values()];
}

export const worldNodes = async (db: Firestore, t: Transaction, workspaceId: string, axis: string): Promise<DimensionNode[]> =>
  (await t.get(db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', axis))).docs.map(d => d.data() as unknown as DimensionNode);

/** The code a person means by a value's code or name; null when two values share the name. An existing lock keeps its own code. */
export const worldCode = (written: string, axis: string, nodes: readonly DimensionNode[], locks: WorldLockMap): string | null =>
  valuesSharingName(written, axis, nodes).length ? null : worldLockOf(locks, written)?.[0] ?? stableLabelValue(written, axis, nodes);

export interface LockScope { world: string; names: string[] }

/** Every value beneath this one, at any depth, each with the code its lock stands under and its names. */
export function valuesBeneath(code: string, axis: string, nodes: readonly DimensionNode[], locks: WorldLockMap): LockScope[] {
  return descendants(nodes, axis, stableLabelValue(code, axis, nodes)).map(node => {
    const world = worldLockOf(locks, node.id)?.[0] ?? node.id;
    return { world, names: namesOfLock(world, axis, nodes, locks?.[world]?.names) };
  });
}

/** Before values of any label are saved, each as it will stand: what the books' own record keeps of them learns the change. Call it ahead of the writes. */
export async function keepLabelNames(db: Firestore, t: Transaction, workspaceId: string, saved: readonly DimensionNode[]): Promise<void> {
  const taxProfiles = await withLabelFamily(db, t, workspaceId, await workspaceIn(db, t, workspaceId), saved);
  const worldPeriodLocks = await lockNames(db, t, workspaceId, saved);
  if (taxProfiles || worldPeriodLocks) t.update(db.collection('workspaces').doc(workspaceId), { ...(taxProfiles ? { taxProfiles } : {}), ...(worldPeriodLocks ? { worldPeriodLocks } : {}) });
}

/**
 * Before values of the world label are saved (each as it will stand): the locks learn the new names, and a value that comes
 * beneath one closed together with what is under it is closed as far. Reads first, so call it ahead of the writes.
 */
async function lockNames(db: Firestore, t: Transaction, workspaceId: string, saved: readonly DimensionNode[]): Promise<WorldLockMap | undefined> {
  const ws = await workspaceIn(db, t, workspaceId) as (DocumentData & PeriodLockSettings) | undefined;
  const axis = worldAxisIdOf(ws);
  const locks = Object.entries(ws?.worldPeriodLocks || {});
  const changed = saved.filter(node => node.dimensionId === axis);
  if (!axis || !locks.length || !changed.length) return undefined;
  const before = await worldNodes(db, t, workspaceId, axis);
  const nodes = new Map(before.map(node => [node.id, node]));
  for (const node of changed) nodes.set(node.id, node);
  const after = [...nodes.values()];
  const next: NonNullable<WorldLockMap> = Object.fromEntries(locks.map(([code, own]) => [code, { ...own, names: namesOfLock(code, axis, after, own.names) }]));
  for (const [code, { beneath }] of locks) {
    if (!beneath) continue;
    const had = new Set(valuesBeneath(code, axis, before, ws!.worldPeriodLocks).map(scope => scope.world));
    for (const { world, names } of valuesBeneath(code, axis, after, next)) {
      if (had.has(world)) continue;
      const [lockDate, softLockDate] = [later(next[world]?.lockDate, beneath.lockDate), later(next[world]?.softLockDate, beneath.softLockDate)];
      next[world] = { ...next[world], names, ...(lockDate ? { lockDate } : {}), ...(softLockDate ? { softLockDate } : {}) };
    }
  }
  return JSON.stringify(next) === JSON.stringify(ws!.worldPeriodLocks) ? undefined : next;
}
