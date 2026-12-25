import type { DimensionDefinition } from '../types';

/**
 * BUG-25 (#1671): the id of a label is written in small letters, and every report, closed month and required-label rule
 * looks it up that way. An app or an import may write "Branch". It gets the label's own id where the request comes in,
 * before anything is checked: put right any later, an entry could pass the check of a company's closed month as "World"
 * and then stand in that month as "world".
 */
const small = (id: string) => id.normalize('NFC').toLowerCase().trim();
const LABEL_MAPS = new Set(['dimensions', 'targetDimensions']);
/** What the form showed when it was opened, and notes: compared or kept as they are. */
const AS_SENT = new Set(['opened', 'metadata']);

const ONE_LABEL = 'dimensions.';

const isMap = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The same value with every map of labels under the labels' own ids; the very same object when there is nothing to change. */
export function withLabelIds<T>(value: T, workspace: { dimensions?: unknown } | null | undefined): T {
  // an older workspace may have a label whose id does hold capitals: what is saved under it keeps its name. Reports and rules
  // still look labels up in small letters, so such a label is not found by them; a new one cannot be made
  const own = new Set((Array.isArray(workspace?.dimensions) ? workspace.dimensions as Array<Partial<DimensionDefinition> | null> : []).map(label => label?.id));
  const idOf = (id: string) => (own.has(id) ? id : small(id));
  const map = (labels: Record<string, unknown>): Record<string, unknown> => {
    const ids = Object.keys(labels);
    if (ids.every(id => idOf(id) === id)) return labels;
    const out: Record<string, unknown> = {};
    for (const id of ids) if (idOf(id) === id) out[id] = labels[id];
    // the one written as the label is wins, unless it says nothing
    for (const id of ids) if (!String(out[idOf(id)] ?? '').trim()) out[idOf(id)] = labels[id];
    return out;
  };
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      const next = node.map(walk);
      return next.some((item, i) => item !== node[i]) ? next : node;
    }
    if (!isMap(node)) return node;
    let next: Record<string, unknown> | undefined;
    for (const [key, child] of Object.entries(node)) {
      if (AS_SENT.has(key)) continue;
      const changed = LABEL_MAPS.has(key) && isMap(child) ? map(child) : walk(child);
      if (changed !== child) (next ??= { ...node })[key] = changed;
      // one label of a record, as a partial update names it: "dimensions.World"
      if (key.startsWith(ONE_LABEL)) {
        const id = ONE_LABEL + idOf(key.slice(ONE_LABEL.length));
        if (id === key) continue;
        next ??= { ...node };
        delete next[key];
        if (!String(node[id] ?? '').trim()) next[id] = child;
      }
    }
    return next ?? node;
  };
  return walk(value) as T;
}

/** The input of a command under the labels' own ids, unless the command takes it as it was sent. */
export const commandLabelIds = <T>(command: { inputAsSent?: true }, input: T, workspace: { dimensions?: unknown } | null | undefined): T =>
  (command.inputAsSent ? input : withLabelIds(input, workspace));

/** A record as a partial update leaves it, where the update may name one label ("dimensions.world") instead of the whole map. */
export function withPartialLabels<T extends Record<string, unknown>>(stored: Record<string, unknown>, update: T): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...stored, ...update };
  for (const [key, value] of Object.entries(update)) {
    if (!key.startsWith(ONE_LABEL)) continue;
    delete merged[key];
    merged.dimensions = { ...(isMap(merged.dimensions) ? merged.dimensions : {}), [key.slice(ONE_LABEL.length)]: value };
  }
  return merged;
}
