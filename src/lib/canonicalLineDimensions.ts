/**
 * ARCH-2: one dimension representation. A journal line's labels live in its `dimensions` map, and only there. The older
 * top-level fields (`class`, `location`, `project`, `department`) are still accepted from a form, an import or the API and
 * still read on rows saved before 24 Dec 2026, but every entry the ledger door writes is stored without them: a second copy
 * is a second answer. Read a line's label with `lineLabel` (or `getLineDimension`), never the field itself;
 * `one-label-truth-guard.test.ts` fails on a new direct use.
 */
const LEGACY_FIELDS = ['class', 'location', 'project', 'department'] as const;
type LegacyField = typeof LEGACY_FIELDS[number];
type LineLike = Partial<Record<LegacyField, unknown>> & { dimensions?: Record<string, string>; splitAllocations?: unknown };

/** A label's id is in small letters everywhere it is looked up; an app or an import may write "Branch". */
const labelId = (id: string) => id.normalize('NFC').toLowerCase().trim();
/** The map with every label under its own id; one written that way already wins. The same map when nothing changes. */
function smallLetterIds<M extends Record<string, unknown> | undefined>(map: M): M {
  if (!map || Object.keys(map).every(id => id === labelId(id))) return map;
  const out: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(map)) if (id === labelId(id)) out[id] = value;
  for (const [id, value] of Object.entries(map)) if (!present(out[labelId(id)])) out[labelId(id)] = value;
  return out as M;
}

const present = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v !== 'Unassigned';

function withLabelIds<T extends LineLike>(line: T): T {
  const dimensions = smallLetterIds(line.dimensions);
  const parts = Array.isArray(line.splitAllocations) ? line.splitAllocations as Array<{ dimensions?: Record<string, unknown> } | null> : [];
  const splitAllocations = parts.map(part => {
    const own = smallLetterIds(part?.dimensions);
    return own === part?.dimensions ? part : { ...part, dimensions: own };
  });
  const partsChanged = splitAllocations.some((part, i) => part !== parts[i]);
  return dimensions === line.dimensions && !partsChanged ? line : { ...line, ...(dimensions ? { dimensions } : {}), ...(partsChanged ? { splitAllocations } : {}) };
}

/** The line with its map holding every label it carries, and without the older fields. The map's own value wins. */
export function canonicalLineDimensions<T extends LineLike>(given: T): T {
  const line = withLabelIds(given);
  const map: Record<string, string> = { ...(line.dimensions || {}) };
  if (!LEGACY_FIELDS.some(field => field in line)) return line;
  let moved = false;
  for (const field of LEGACY_FIELDS) {
    if (!present(map[field]) && present(line[field])) { map[field] = line[field]; moved = true; }
  }
  const { class: _class, location: _location, project: _project, department: _department, ...rest } = line;
  return (moved ? { ...rest, dimensions: map } : rest) as T;
}

/** The entry with every line canonical; entries without lines are returned as they are. */
export function canonicalEntryDimensions<T extends { lines?: unknown }>(entry: T): T {
  if (!Array.isArray(entry.lines)) return entry;
  const lines = (entry.lines as LineLike[]).map(canonicalLineDimensions);
  return lines.every((l, i) => l === (entry.lines as LineLike[])[i]) ? entry : { ...entry, lines };
}

/**
 * ARCH-2: a line's value for one label, read the one way: the map first, else the legacy field (old rows),
 * else undefined. Never the 'Unassigned' placeholder; use getLineDimension for tag and entry fallbacks.
 */
export function lineLabel(line: LineLike, id: string): string | undefined {
  const fromMap = line.dimensions?.[id];
  if (present(fromMap)) return fromMap;
  const legacy = (LEGACY_FIELDS as readonly string[]).includes(id) ? line[id as LegacyField] : undefined;
  return present(legacy) ? legacy : undefined;
}
