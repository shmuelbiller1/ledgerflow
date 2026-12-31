import type { DimensionNode, Invoice } from '../../../types';
import { labelIn, lineLabel } from '../../../lib/canonicalLineDimensions';

/**
 * Step 9: the customer's usual Location, read from the books, and one value for one shop.
 * Nothing is guessed: a shop that is not one of the workspace's own Location values, or a last
 * invoice with two different Locations, fills nothing.
 */
const LOCATION = 'location';

const norm = (value: string) => value.normalize('NFC').trim().toLowerCase();

function activeLocations(nodes: readonly DimensionNode[]): DimensionNode[] {
  return nodes.filter(node => node.dimensionId.toLowerCase() === LOCATION && node.status !== 'archived');
}

/** The canonical active Location value for a name or value; a shop saved under two values maps to one. */
export function canonicalLocationNodeId(nodes: readonly DimensionNode[], raw: string): string | undefined {
  const text = (raw || '').trim();
  if (!text) return undefined;
  const active = activeLocations(nodes);
  const exactId = active.find(node => norm(node.id) === norm(text));
  if (exactId) return exactId.id;
  const matches = active.filter(node => norm(node.description) === norm(text) || (node.aliases || []).some(alias => norm(alias) === norm(text)));
  if (!matches.length) return undefined;
  return [...matches].sort((a, b) => a.id.localeCompare(b.id))[0].id;
}

/** The Location value a line carries, from its dimensions map first, then the legacy field. */
export function lineLocationValue(line: { dimensions?: Record<string, string>; location?: string }): string {
  return (lineLabel(line, LOCATION) || '').trim();
}

/** A line with its Location value set (or removed when empty), keeping every other label. */
export function withLineLocation<T extends { dimensions?: Record<string, string> }>(line: T, value: string | undefined): T {
  const dimensions = { ...(line.dimensions || {}) };
  const key = Object.keys(dimensions).find(name => name.toLowerCase() === LOCATION) || LOCATION;
  if (!value) {
    if (!(key in dimensions)) return line;
    const remaining = Object.fromEntries(Object.entries(dimensions).filter(([name]) => name !== key));
    const { dimensions: _drop, ...rest } = line;
    return (Object.keys(remaining).length ? { ...rest, dimensions: remaining } : rest) as T;
  }
  if (labelIn(line.dimensions, LOCATION) === value) return line;
  return { ...line, dimensions: { ...dimensions, [key]: value } };
}

/** Replaces a typed Location name that has several workspace values with the one canonical value. */
export function canonicalLocationValue(dimensions: Record<string, string> | undefined, nodes: readonly DimensionNode[]): Record<string, string> | undefined {
  if (!dimensions) return dimensions;
  const current = labelIn(dimensions, LOCATION);
  if (!current) return dimensions;
  const canonical = canonicalLocationNodeId(nodes, current);
  if (!canonical || canonical === current) return dimensions;
  const key = Object.entries(dimensions).find(([name]) => name.toLowerCase() === LOCATION)?.[0] || LOCATION;
  return { ...dimensions, [key]: canonical };
}

/**
 * The usual Location of a customer from their invoices: the newest non-void invoice that has lines
 * with a Location fills it when every located line agrees and the value is one of the workspace's
 * own Location values. An invoice with two different Locations, or a value the workspace no longer
 * holds, stops the guess and returns undefined.
 */
export function usualLocationFor(invoices: readonly Invoice[], customerId: string, nodes: readonly DimensionNode[]): string | undefined {
  if (!customerId) return undefined;
  const mine = invoices
    .filter(invoice => invoice.customerId === customerId && invoice.status !== 'void' && (invoice.items?.length || 0) > 0)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  for (const invoice of mine) {
    const values = (invoice.items || []).map(lineLocationValue).filter(Boolean);
    if (!values.length) continue;
    const ids = values.map(value => canonicalLocationNodeId(nodes, value));
    if (ids.some(id => !id)) continue;
    return ids.every(id => id === ids[0]) ? ids[0] : undefined;
  }
  return undefined;
}

/** The workspace's own Location values, each shop once, sorted by name. */
export function locationChoices(nodes: readonly DimensionNode[]): Array<{ id: string; description: string }> {
  const byName = new Map<string, DimensionNode>();
  for (const node of activeLocations(nodes)) {
    const key = norm(node.description || node.id);
    const existing = byName.get(key);
    if (!existing || node.id.localeCompare(existing.id) < 0) byName.set(key, node);
  }
  return [...byName.values()]
    .map(node => ({ id: node.id, description: node.description || node.id }))
    .sort((a, b) => a.description.localeCompare(b.description));
}
