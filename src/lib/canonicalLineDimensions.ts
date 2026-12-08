/**
 * ARCH-2: one dimension representation. A journal line's labels live in its `dimensions` map; the older
 * top-level fields (`class`, `location`, `project`, `department`) are kept only as mirrors for readers that
 * have not moved yet. When a line is written, a legacy field fills the map if the map has no value for it,
 * and the map's value then overwrites the legacy field, so the two can never disagree on a stored line.
 */
const LEGACY_FIELDS = ['class', 'location', 'project', 'department'] as const;
type LegacyField = typeof LEGACY_FIELDS[number];
type LineLike = Partial<Record<LegacyField, unknown>> & { dimensions?: Record<string, string> };

const present = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v !== 'Unassigned';

/** The line with its map holding every label it carries, and its legacy fields mirroring the map. */
export function canonicalLineDimensions<T extends LineLike>(line: T): T {
  const map: Record<string, string> = { ...(line.dimensions || {}) };
  let touched = false;
  for (const field of LEGACY_FIELDS) {
    if (!present(map[field]) && present(line[field])) { map[field] = line[field]; touched = true; }
  }
  const mirrors: Partial<Record<LegacyField, string>> = {};
  for (const field of LEGACY_FIELDS) {
    if (present(map[field]) && line[field] !== undefined && line[field] !== map[field]) { mirrors[field] = map[field]; touched = true; }
  }
  if (!touched) return line;
  return { ...line, ...mirrors, dimensions: map };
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
