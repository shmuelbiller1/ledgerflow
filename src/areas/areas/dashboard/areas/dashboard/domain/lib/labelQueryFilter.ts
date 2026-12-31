/**
 * EU-E9: `?label.<name>=<value>` on the transactions API. The name is a workspace label (by id or by its name, any
 * case); the value is a label value id. An entry matches when one of its lines carries every value asked for (a
 * value set on the entry counts for each line that has none of its own), so "North + Maintenance" never matches
 * a bill whose North line is electricity and whose maintenance line is South (ARCH-5). An unknown label name
 * is refused with a message, never ignored.
 */
import { labelIn } from './canonicalLineDimensions';
import type { Transaction, TransactionLine } from '../types';
import { getLineDimension } from './dimensionUtils';
import { recordShared } from '../locales/areas/record-shared';

export interface LabelDef { id: string; name?: string }

export class LabelFilterError extends Error {}

/** The `label.*` query keys as { labelId: valueId }; throws for a name the workspace does not have. */
export function parseLabelFilters(query: Record<string, unknown>, labels: readonly LabelDef[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(query)) {
    if (!key.startsWith('label.')) continue;
    const name = key.slice('label.'.length).trim().toLowerCase();
    const label = labels.find(l => l.id.toLowerCase() === name || (l.name || '').trim().toLowerCase() === name);
    if (!label) throw new LabelFilterError(recordShared.t('labelQueryFilter.unknownLabelLabelsWorkspace', { key: key.slice('label.'.length), labels: labels.map(l => l.name || l.id).join(', ') || 'none' }));
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || !value.trim()) throw new LabelFilterError(recordShared.t('labelQueryFilter.giveValue', { key }));
    out[label.id] = value.trim();
  }
  return out;
}

interface Taggable { dimensions?: Record<string, string> | null; lines?: Array<{ dimensions?: Record<string, string> | null; accountId?: string }> | null }

/** The entry's own value for a label: its dimensions, else the older fields (projectId, classId, locationId). */
function entryValue(tx: Taggable, id: string): string {
  const own = labelIn(tx.dimensions, id);
  if (own) return own;
  const legacy = tx as Record<string, unknown>;
  const field = id === 'project' ? legacy.projectId ?? legacy.project : id === 'class' ? legacy.classId ?? legacy.class : id === 'location' ? legacy.locationId : undefined;
  return typeof field === 'string' ? field : '';
}

/** A line's value: the shared rule every report uses (getLineDimension: the line's own label, aliases, else the entry's). */
const lineValue = (line: object, tx: Taggable, id: string) => {
  const v = getLineDimension(line as TransactionLine, tx as Transaction, id);
  return v === 'Unassigned' ? '' : v; // the helper's word for "none"
};

/**
 * ARCH-5: every filter is met by one and the same line (its own value, else the entry's), and when `accountId` is
 * given that line is on that account. An entry without lines matches by its own values, and never by an account.
 */
export function matchesLabelFilters(tx: Taggable, filters: Record<string, string>, accountId?: string): boolean {
  const wanted = Object.entries(filters);
  const lines = tx.lines || [];
  if (lines.length === 0) return !accountId && wanted.every(([id, value]) => entryValue(tx, id) === value);
  return lines.some(line => (!accountId || line.accountId === accountId)
    && wanted.every(([id, value]) => (lineValue(line, tx, id) || entryValue(tx, id)) === value));
}

/**
 * EU-E9: label columns for an export — one per workspace label (category is its own column), each cell the value's
 * description (the entry's own value, else the first line that carries one; several different line values are
 * joined with " | ").
 */
export function labelExportColumns(labels: readonly LabelDef[], nodes: readonly { id: string; dimensionId: string; description: string }[]) {
  const own = labels.filter(l => l.id !== 'category');
  const describe = (labelId: string, valueId: string) => nodes.find(n => n.dimensionId === labelId && n.id === valueId)?.description || valueId;
  return {
    headers: own.map(l => l.name || l.id),
    cells: (tx: Taggable): string[] => own.map(l => {
      // A line's own label overrides the entry label. Export each effective allocation,
      // using the entry label only when no lines are present.
      const values = tx.lines?.length
        ? [...new Set(tx.lines.map(line => lineValue(line, tx, l.id) || entryValue(tx, l.id)).filter((v): v is string => Boolean(v)))]
        : [entryValue(tx, l.id)].filter(Boolean);
      return values.map(v => describe(l.id, v)).join(' | ');
    }),
  };
}
