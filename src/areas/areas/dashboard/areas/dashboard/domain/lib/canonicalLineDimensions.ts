/**
 * ARCH-2: one dimension representation. A journal line's labels live in its `dimensions` map, and only there. The older
 * top-level fields (`class`, `location`, `project`, `department`) are still accepted from a form, an import or the API and
 * still read on rows saved before 24 Dec 2026, but every entry the ledger door writes is stored without them: a second copy
 * is a second answer. Read a line's label with `lineLabel` (or `getLineDimension`), never the field itself;
 * `one-label-truth-guard.test.ts` fails on a new direct use.
 */
const LEGACY_FIELDS = ['class', 'location', 'project', 'department'] as const;
type LegacyField = typeof LEGACY_FIELDS[number];
type LineLike = Partial<Record<LegacyField, unknown>> & { dimensions?: Record<string, string> };

const present = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v !== 'Unassigned';

/** A label's id as every report looks for it: in small letters. */
export const labelKey = (id: string): string => id.normalize('NFC').toLowerCase().trim();

type Labels = Record<string, string>;
/** The map under those ids: "Branch" from an app or an import is "branch". A value already under the plain id wins. */
function plainKeys<M extends Labels | undefined>(map: M): M {
  if (!map || typeof map !== 'object' || Object.keys(map).every(id => id === labelKey(id))) return map;
  const plain: Labels = {};
  for (const [id, value] of Object.entries(map)) if (id === labelKey(id)) plain[id] = value;
  for (const [id, value] of Object.entries(map)) if (!present(plain[labelKey(id)])) plain[labelKey(id)] = value;
  return plain as M;
}

/** Whether a map's value says something: not empty, and not the placeholder for no label. */
const says = (value: unknown) => (typeof value === 'string' ? present(value) : Boolean(value));

/**
 * A map's value for a label, however either of them writes its id: a row saved before 25 Dec 2026 may say "Branch", and so
 * may the books' own list of labels. As when an entry is saved, a spelling that says nothing does not hide one that does.
 */
export function labelIn<V>(map: Record<string, V> | null | undefined, id: string): V | undefined {
  if (!map) return undefined;
  const plain = labelKey(id);
  const own = Object.hasOwn(map, id) ? map[id] : undefined;
  let empty = own || undefined;
  if (says(own)) return own;
  for (const key in map) {
    if (key === id || labelKey(key) !== plain) continue;
    if (says(map[key])) return map[key];
    empty ||= map[key] || undefined;
  }
  return empty;
}

type Labelled = { dimensions?: Labels; splitAllocations?: Array<{ dimensions?: Labels }> };
/** A line, or one share of it, with the ids of its labels as reports look for them; the same object when they are. */
export function withPlainKeys<T extends Labelled>(part: T): T {
  const dimensions = plainKeys(part.dimensions);
  const shares = Array.isArray(part.splitAllocations) ? part.splitAllocations : [];
  const plain = shares.map(share => (share ? withPlainKeys(share) : share));
  const shared = plain.some((share, i) => share !== shares[i]);
  if (dimensions === part.dimensions && !shared) return part;
  return { ...part, ...(dimensions === part.dimensions ? {} : { dimensions }), ...(shared ? { splitAllocations: plain } : {}) };
}

/** The entry with the ids of its labels, on the heading, the lines and their shares, as reports look for them; the same object when they are. */
export function entryWithLabelKeys<T extends { lines?: unknown }>(entry: T): T {
  const headed = withPlainKeys(entry as Labelled) as T;
  if (!Array.isArray(entry.lines)) return headed;
  const from = entry.lines as Labelled[], lines = from.map(withPlainKeys);
  return lines.every((line, i) => line === from[i]) ? headed : { ...headed, lines };
}

/** The line with its map holding every label it carries, and without the older fields. The map's own value wins. */
export function canonicalLineDimensions<T extends LineLike>(line: T): T {
  const map: Record<string, string> = { ...(line.dimensions || {}) };
  if (!LEGACY_FIELDS.some(field => field in line)) return line;
  let moved = false;
  for (const field of LEGACY_FIELDS) {
    if (!present(map[field]) && present(line[field])) { map[field] = line[field]; moved = true; }
  }
  const { class: _class, location: _location, project: _project, department: _department, ...rest } = line;
  return (moved ? { ...rest, dimensions: map } : rest) as T;
}

/** The entry with every line canonical, its labels under their plain ids. */
export function canonicalEntryDimensions<T extends { lines?: unknown }>(raw: T): T {
  const entry = entryWithLabelKeys(raw);
  if (!Array.isArray(entry.lines)) return entry;
  const lines = (entry.lines as LineLike[]).map(canonicalLineDimensions);
  return lines.every((l, i) => l === (entry.lines as LineLike[])[i]) ? entry : { ...entry, lines };
}

/**
 * ARCH-2: a line's value for one label, read the one way: the map first, else the legacy field (old rows),
 * else undefined. Never the 'Unassigned' placeholder; use getLineDimension for tag and entry fallbacks.
 */
export function lineLabel(line: LineLike, id: string): string | undefined {
  const fromMap = labelIn(line.dimensions, id);
  if (present(fromMap)) return fromMap;
  const legacy = (LEGACY_FIELDS as readonly string[]).includes(id) ? line[id as LegacyField] : undefined;
  return present(legacy) ? legacy : undefined;
}
