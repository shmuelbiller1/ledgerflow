import { labelIn } from './canonicalLineDimensions';
import type { DimensionDefinition, DimensionNode } from '../model/ledger';

export interface NamedLabel { dimensionId: string; dimension: string; valueId: string; value: string }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const plain = (value: unknown) => text(value).toLowerCase().replace(/\s+/g, ' ');
const namesOf = (node: DimensionNode) => [node.id, node.description, ...(Array.isArray(node.aliases) ? node.aliases : [])].map(plain);

/**
 * The label values a document names, by code, name or alias, as whole words. A label is left out when the document names
 * more than one of its values. A cue for a person: nothing is labelled from it. `except` is a name to look past (the
 * supplier's own).
 */
export function labelsNamedIn(content: string, nodes: readonly DimensionNode[], dimensions: readonly DimensionDefinition[], except = ''): NamedLabel[] {
  let rest = plain(content);
  if (plain(except)) rest = rest.replaceAll(plain(except), ' | ');
  const byName = new Map<string, DimensionNode[]>();
  for (const node of nodes) {
    if (node.status === 'archived') continue;
    // a short code or a bare number is found in any document
    for (const name of new Set(namesOf(node))) {
      if (name.length >= 3 && /\p{L}/u.test(name) && name !== 'unassigned') byName.set(name, [...(byName.get(name) ?? []), node]);
    }
  }
  const found = new Map<string, Map<string, DimensionNode>>();
  // the longest name first: "harbour shop" is not also "harbour"
  for (const [name, named] of [...byName].sort(([a], [b]) => b.length - a.length)) {
    const word = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu');
    const left = rest.replace(word, ' | ');
    if (left === rest) continue;
    rest = left;
    for (const node of named) found.set(node.dimensionId, (found.get(node.dimensionId) ?? new Map()).set(node.id, node));
  }
  return [...found].filter(([, values]) => values.size === 1).map(([dimensionId, values]) => {
    const [node] = values.values();
    const dimension = dimensions.find(row => row.id === dimensionId);
    return { dimensionId, dimension: text(dimension?.label) || text(dimension?.name) || dimensionId, valueId: node.id, value: text(node.description) || node.id };
  });
}

/** The first label on which a record says something else than the document; a record without that label says nothing. */
export function labelThatDiffers(record: Record<string, unknown>, named: readonly NamedLabel[], nodes: readonly DimensionNode[]): { named: NamedLabel; value: string } | undefined {
  const rows = [record, ...[record.splits, record.items, record.lines].flatMap(list => (Array.isArray(list) ? list : []))] as Array<{ dimensions?: Record<string, unknown> } | null>;
  for (const label of named) {
    const values = rows.map(row => plain(labelIn(row?.dimensions, label.dimensionId))).filter(value => value && value !== 'unassigned');
    const nodeOf = (value: string) => nodes.find(node => node.dimensionId === label.dimensionId && namesOf(node).includes(value));
    if (values.length === 0 || values.some(value => nodeOf(value)?.id === label.valueId)) continue;
    const other = nodeOf(values[0]);
    return { named: label, value: text(other?.description) || other?.id || values[0] };
  }
  return undefined;
}
