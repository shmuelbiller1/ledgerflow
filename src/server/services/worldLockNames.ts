import { worldAxisIdOf, worldLockOf, type PeriodLockSettings, type WorldLockMap } from '../../lib/periodLock';
import { labelValueNodes, stableLabelValue, valuesSharingName } from '../../lib/dimensionUtils';
import type { DimensionNode } from '../../types';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { workspaceIn } from '../db/oneSaving';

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

/** Before values of the world label are saved (each as it will stand): the locks learn the new names. Reads first, so call it ahead of the writes. */
export async function keepLockNames(db: Firestore, t: Transaction, workspaceId: string, saved: readonly DimensionNode[]): Promise<void> {
  const ws = await workspaceIn(db, t, workspaceId) as (DocumentData & PeriodLockSettings) | undefined;
  const axis = worldAxisIdOf(ws);
  const locks = Object.entries(ws?.worldPeriodLocks || {});
  const changed = saved.filter(node => node.dimensionId === axis);
  if (!axis || !locks.length || !changed.length) return;
  const nodes = new Map((await worldNodes(db, t, workspaceId, axis)).map(node => [node.id, node]));
  for (const node of changed) nodes.set(node.id, node);
  const next = Object.fromEntries(locks.map(([code, own]) => [code, { ...own, names: namesOfLock(code, axis, [...nodes.values()], own.names) }]));
  if (JSON.stringify(next) !== JSON.stringify(ws!.worldPeriodLocks)) t.update(db.collection('workspaces').doc(workspaceId), { worldPeriodLocks: next });
}
