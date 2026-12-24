import type { Firestore, Transaction } from '../db/firestore';
import { monthCloseState, worldAxisIdOf, type PeriodLockSettings, type WorldPeriodLockSettings } from '../../lib/periodLock';
import type { DimensionNode } from '../../types';

/** What a save changes when a closed company's former name becomes another company's name. */
export interface FormerNameImpact {
  formerNames: string[];
  entries: number;
  months: string[];
}

type LockWithNames = WorldPeriodLockSettings & { names?: unknown };

const keyOf = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').toLowerCase().trim() : '');

function namesOf(node: DimensionNode | undefined, kept: readonly unknown[] = []): Map<string, string> {
  const raw = [...kept, ...(node ? [node.id, node.description, ...(Array.isArray(node.aliases) ? node.aliases : [])] : [])];
  const names = new Map<string, string>();
  for (const value of raw) {
    const key = keyOf(value);
    if (key && !names.has(key)) names.set(key, String(value).trim());
  }
  return names;
}

function recordNames(record: unknown, axis: string): string[] {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return [];
  const row = record as Record<string, unknown>;
  const out: string[] = [];
  const axisKey = keyOf(axis);
  const dims = row.dimensions;
  if (dims && typeof dims === 'object' && !Array.isArray(dims)) {
    for (const [name, value] of Object.entries(dims as Record<string, unknown>)) {
      if (keyOf(name) === axisKey && typeof value === 'string' && value.trim() && value.trim() !== 'Unassigned') out.push(value);
    }
  }
  for (const [name, value] of Object.entries(row)) {
    if (typeof value !== 'string' || !value.trim() || value.trim() === 'Unassigned') continue;
    const field = keyOf(name);
    if (field === axisKey || field === `${axisKey}id`) out.push(value);
  }
  if (Array.isArray(row.tags)) {
    for (const tag of row.tags) {
      if (typeof tag !== 'string') continue;
      const at = tag.indexOf(':');
      if (at > 0 && keyOf(tag.slice(0, at)) === axisKey) {
        const value = tag.slice(at + 1).trim();
        if (value && value !== 'Unassigned') out.push(value);
        break;
      }
    }
  }
  return out;
}

function entryMentions(entry: unknown, axis: string, nameKey: string): boolean {
  const seen = new Set<object>();
  const visit = (record: unknown): boolean => {
    if (!record || typeof record !== 'object' || Array.isArray(record) || seen.has(record)) return false;
    seen.add(record);
    const row = record as Record<string, unknown>;
    for (const raw of recordNames(row, axis)) {
      const key = keyOf(raw);
      if (key === nameKey || key.startsWith(`${nameKey}/`)) return true;
    }
    for (const field of ['lines', 'items', 'splits', 'splitAllocations']) {
      const list = row[field];
      if (Array.isArray(list) && list.some(visit)) return true;
    }
    return false;
  };
  return visit(entry);
}

async function nodesOnAxis(db: Firestore, tx: Transaction | undefined, workspaceId: string, axis: string): Promise<DimensionNode[]> {
  const query = db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', axis);
  const snap = await (tx ? tx.get(query) : query.get());
  return snap.docs.map(doc => {
    const data = doc.data() as Record<string, unknown>;
    return { ...data, id: typeof data.id === 'string' ? data.id : doc.id } as unknown as DimensionNode;
  });
}

/**
 * SF-06: saving can take a former name of a company with a closed month and give it to another company. Old entries
 * written under that name then count for the other company. Returns the names, entry count and months affected so the
 * command can warn and wait for confirmation; null when the save does not move such a name.
 */
export async function formerNameMoveImpact(
  db: Firestore,
  workspaceId: string,
  workspace: PeriodLockSettings | Record<string, unknown> | undefined,
  saved: readonly DimensionNode[],
  tx?: Transaction,
): Promise<FormerNameImpact | null> {
  const settings = workspace as PeriodLockSettings | undefined;
  const axis = worldAxisIdOf(settings);
  if (!axis) return null;
  const changed = saved.filter(node => node && node.dimensionId === axis);
  if (!changed.length) return null;
  const worldLocks = settings?.worldPeriodLocks && typeof settings.worldPeriodLocks === 'object' && !Array.isArray(settings.worldPeriodLocks)
    ? settings.worldPeriodLocks as Record<string, WorldPeriodLockSettings>
    : {};
  // A whole-book close is inherited by every company through monthCloseState; a company can also have its own lock.
  const isClosedCompany = (code: string, own: WorldPeriodLockSettings | undefined) =>
    [own?.lockDate, own?.softLockDate, settings?.lockDate, settings?.softLockDate]
      .filter((date): date is string => typeof date === 'string' && /^\d{4}-\d{2}/.test(date))
      .some(date => monthCloseState(date.slice(0, 7), settings, code) !== 'open');

  const before = await nodesOnAxis(db, tx, workspaceId, axis);
  const beforeById = new Map(before.map(node => [node.id, node]));
  const afterById = new Map(beforeById);
  for (const node of changed) afterById.set(node.id, { ...beforeById.get(node.id), ...node });

  const moved: Array<{ name: string; key: string }> = [];
  const companyCodes = new Set<string>([...beforeById.keys(), ...Object.keys(worldLocks)]);
  for (const code of companyCodes) {
    const own = (worldLocks[code] && typeof worldLocks[code] === 'object' ? worldLocks[code] : undefined) as LockWithNames | undefined;
    if (!isClosedCompany(code, own)) continue;
    const lockedBefore = beforeById.get(code);
    const kept = Array.isArray(own?.names) ? own.names : [];
    const beforeNames = namesOf(lockedBefore, kept);
    const otherBefore = [...beforeById.values()].filter(node => node.id !== code);
    const otherAfter = [...afterById.values()].filter(node => node.id !== code);
    // Only names another company already owned before this save are not a move; a code created by this save does not own one yet.
    const otherBeforeCodes = new Set(otherBefore.map(node => keyOf(node.id)));
    const otherBeforeNames = new Set(otherBefore.flatMap(node => [...namesOf(node).keys()]));
    const targets = otherAfter.map(node => ({ node, names: namesOf(node) }));
    for (const [key, name] of beforeNames) {
      if (key === keyOf(code) || otherBeforeCodes.has(key) || otherBeforeNames.has(key)) continue;
      if (!targets.some(target => target.names.has(key))) continue;
      if (!moved.some(item => item.key === key)) moved.push({ name, key });
    }
  }
  if (!moved.length) return null;

  const snap = await (tx ? tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId))
    : db.collection('transactions').where('workspaceId', '==', workspaceId).get());
  let entries = 0;
  const months = new Set<string>();
  for (const doc of snap.docs) {
    const row = doc.data() as Record<string, unknown>;
    if (!moved.some(item => entryMentions(row, axis, item.key))) continue;
    entries += 1;
    const month = typeof row.date === 'string' ? row.date.slice(0, 7) : '';
    if (/^\d{4}-\d{2}$/.test(month)) months.add(month);
  }
  if (!entries) return null;
  return { formerNames: moved.map(item => item.name), entries, months: [...months].sort((a, b) => a.localeCompare(b)) };
}
