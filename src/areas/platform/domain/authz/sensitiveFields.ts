/**
 * Pure loader and matcher for the sensitive-field registry (docs/security/sensitive-fields.json).
 * The data stays in the pinned file; this module only reads it.
 */

export interface SensitiveFieldEntry {
  group: string;
  label: string;
  paths: string[];
  writeAction: string;
  readAction: string | null;
  maskedRead: string;
}

export interface SensitiveFieldRegistry {
  schemaVersion: number;
  entries: readonly SensitiveFieldEntry[];
}

/** Validate the pinned registry data. Throws on a malformed file. */
export function parseSensitiveFieldRegistry(raw: unknown): SensitiveFieldRegistry {
  if (!raw || typeof raw !== 'object') throw new Error('Sensitive-field registry must be an object');
  const data = raw as { schemaVersion?: unknown; entries?: unknown };
  if (!Number.isInteger(data.schemaVersion)) throw new Error('Sensitive-field registry needs a schemaVersion');
  if (!Array.isArray(data.entries)) throw new Error('Sensitive-field registry needs entries');
  const entries: SensitiveFieldEntry[] = [];
  const groups = new Set<string>();
  for (const item of data.entries) {
    const entry = item as Partial<SensitiveFieldEntry>;
    if (!entry.group || typeof entry.group !== 'string') throw new Error('A sensitive-field entry needs a group');
    if (groups.has(entry.group)) throw new Error(`Duplicate sensitive-field group ${entry.group}`);
    groups.add(entry.group);
    if (!Array.isArray(entry.paths) || entry.paths.length === 0 || entry.paths.some(p => typeof p !== 'string' || !p.trim())) {
      throw new Error(`Sensitive-field group ${entry.group} needs field paths`);
    }
    if (typeof entry.writeAction !== 'string' || !entry.writeAction.trim()) {
      throw new Error(`Sensitive-field group ${entry.group} needs a write action`);
    }
    if (entry.readAction !== null && entry.readAction !== undefined && (typeof entry.readAction !== 'string' || !entry.readAction.trim())) {
      throw new Error(`Sensitive-field group ${entry.group} has an invalid read action`);
    }
    entries.push(Object.freeze({
      group: entry.group,
      label: typeof entry.label === 'string' ? entry.label : entry.group,
      paths: Object.freeze([...entry.paths]) as string[],
      writeAction: entry.writeAction,
      readAction: entry.readAction ?? null,
      maskedRead: typeof entry.maskedRead === 'string' ? entry.maskedRead : '',
    }));
  }
  return Object.freeze({ schemaVersion: data.schemaVersion as number, entries: Object.freeze(entries) });
}

function isAncestorPath(candidate: string, path: string): boolean {
  const candidateParts = candidate.split('.');
  const pathParts = path.split('.');
  if (candidateParts.length <= pathParts.length) return false;
  return pathParts.every((part, index) => candidateParts[index] === '*' || candidateParts[index] === part);
}

function patternMatches(pattern: string, path: string): boolean {
  const cleanPath = path.trim().replace(/^\.+/, '');
  if (!cleanPath) return false;
  const cleanPattern = pattern.trim();
  // A path may be full (vendors.bankDetails.accountNumber) or relative to its document (bankDetails.accountNumber).
  const candidates = [cleanPattern];
  const dot = cleanPattern.indexOf('.');
  if (dot > 0) candidates.push(cleanPattern.slice(dot + 1));
  const regexOf = (candidate: string) => new RegExp(
    `^${candidate.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`,
  );
  return candidates.some(candidate => (
    regexOf(candidate).test(cleanPath) || isAncestorPath(candidate, cleanPath)
  ));
}

/** Every registry entry a field path belongs to, including parent objects of sensitive paths. */
export function sensitiveEntriesForPath(registry: SensitiveFieldRegistry, path: string): SensitiveFieldEntry[] {
  return registry.entries.filter(entry => entry.paths.some(pattern => patternMatches(pattern, path)));
}

/** The registry entry a field path belongs to, or undefined when the path is ordinary data. */
export function sensitiveEntryForPath(registry: SensitiveFieldRegistry, path: string): SensitiveFieldEntry | undefined {
  return sensitiveEntriesForPath(registry, path)[0];
}

/** The field action a path needs for a write or unmasked read. */
export function fieldActionFor(
  registry: SensitiveFieldRegistry,
  path: string,
  effect: 'read' | 'write',
): { group: string; action: string } | undefined {
  const entry = sensitiveEntryForPath(registry, path);
  if (!entry) return undefined;
  return fieldActionOf(entry, effect);
}

/** Every field action a path needs for a write or unmasked read (all sensitive descendants of a parent object). */
export function fieldActionsFor(
  registry: SensitiveFieldRegistry,
  path: string,
  effect: 'read' | 'write',
): Array<{ group: string; action: string }> {
  return sensitiveEntriesForPath(registry, path).map(entry => fieldActionOf(entry, effect));
}

function fieldActionOf(entry: SensitiveFieldEntry, effect: 'read' | 'write'): { group: string; action: string } {
  return { group: entry.group, action: effect === 'read' ? entry.readAction ?? entry.writeAction : entry.writeAction };
}

/** Whether every sensitive path present in the declaration's fields registry is covered by the registry. */
export function unknownRegistryPaths(registry: SensitiveFieldRegistry, paths: readonly string[]): string[] {
  const known = new Set(registry.entries.flatMap(entry => entry.paths));
  return paths.filter(path => !known.has(path));
}
