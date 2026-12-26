import { familyOf } from '../domain/labelFamily';
import type { TaxProfiles } from '../../../lib/tax/profile';
import type { DimensionNode } from '../../../types';
import type { DocumentData, Firestore, Transaction } from '../../../server/db/firestore';

const HOLDERS = ['taxProfiles', 'factSources', 'brandingProfiles'] as const;

/**
 * The tax profiles as they are to be kept: with the family (../domain/labelFamily.ts) of every value that has a profile, facts
 * or a look of its own. `workspace` and `saved` are the books and the label values as they will stand. Reads, so call it
 * ahead of the writes. Undefined when nothing changes.
 */
export async function withLabelFamily(db: Firestore, t: Transaction, workspaceId: string, workspace: DocumentData | undefined, saved: readonly DimensionNode[] = []): Promise<TaxProfiles | undefined> {
  const holders = HOLDERS.flatMap(field => Object.keys((workspace?.[field] as { labels?: Record<string, unknown> } | undefined)?.labels ?? {}));
  const kept = workspace?.taxProfiles as TaxProfiles | undefined;
  const labels = new Set(holders.map(holder => holder.slice(0, holder.indexOf(':'))));
  if (saved.length && !saved.some(node => labels.has(node.dimensionId))) return undefined;
  if (!labels.size && !kept?.family) return undefined;
  const nodes = new Map<string, DimensionNode>();
  for (const dimensionId of labels) {
    const rows = await t.get(db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', dimensionId));
    for (const row of rows.docs) { const node = row.data() as unknown as DimensionNode; nodes.set(`${dimensionId}:${node.id}`, node); }
  }
  for (const node of saved) nodes.set(`${node.dimensionId}:${node.id}`, node);
  const family = familyOf(holders, [...nodes.values()]), { family: before, ...profiles } = kept ?? {};
  if (JSON.stringify(sorted(before ?? {})) === JSON.stringify(sorted(family))) return undefined;
  return { ...profiles, ...(Object.keys(family).length ? { family } : {}) };
}

const sorted = (family: Record<string, string>) => Object.entries(family).sort(([a], [b]) => (a < b ? -1 : 1));
