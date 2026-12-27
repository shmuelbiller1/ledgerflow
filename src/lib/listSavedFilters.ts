/**
 * C-66: named saved filters for the list screens (invoices, bills, payments). A list's own
 * filter fields — a search term, a toggle — are stored as short strings under one key per
 * user, workspace and list, so two people sharing a browser never see each other's filters.
 * No row, amount or identity data belongs in a saved filter.
 */
export interface ListSavedFilter {
  name: string;
  payload: Record<string, string>;
  createdAt: string;
}

export const MAX_SAVED_LIST_FILTERS = 20;
/** Two browsers that were joined (layoutPreferences.ts) may hold more: all are read, and nothing is added until fewer are left. */
const MAX_KEPT = 5 * MAX_SAVED_LIST_FILTERS;

const MAX_NAME = 60;
const MAX_KEYS = 12;
const MAX_VALUE = 200;
/** Storage keys are camelCase (`heldOnly`), so letters of both cases are allowed. */
const KEY_PATTERN = /^[a-z][A-Za-z0-9]{0,30}$/;

// 'storage' is raised by the hook, not this validator: the write itself was refused (quota/blocked)
export type SaveListFilterFailure = 'empty-name' | 'duplicate' | 'empty' | 'full' | 'storage';

export type SaveListFilterResult = { ok: true } | { ok: false; reason: SaveListFilterFailure };

/** The one storage key per user + workspace + list; the list id is a plain slug. */
export function listSavedFiltersKey(user: string, workspace: string, list: string): string {
  return JSON.stringify(['lf_list_filters_v1', user, workspace, list]);
}

/** Drops values that carry nothing (an unset search, a false toggle) and keys the schema forbids. */
export function pruneFilterPayload(payload: Record<string, string>): Record<string, string> {
  const pruned: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (KEY_PATTERN.test(key) && typeof value === 'string' && value && value.length <= MAX_VALUE) {
      pruned[key] = value;
    }
  }
  return pruned;
}

/** Reads a stored file defensively: anything malformed, overlong or duplicated is dropped. */
export function parseListSavedFilters(raw: string | null): ListSavedFilter[] {
  try {
    const value: unknown = JSON.parse(raw || 'null');
    if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== 1) return [];
    const filters = (value as { filters?: unknown }).filters;
    if (!Array.isArray(filters)) return [];
    const names = new Set<string>();
    const parsed: ListSavedFilter[] = [];
    for (const item of filters) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Partial<ListSavedFilter>;
      if (typeof row.name !== 'string') continue;
      const name = row.name.trim();
      const lower = name.toLowerCase();
      if (!name || name.length > MAX_NAME || names.has(lower)) continue;
      if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) continue;
      const payload: Record<string, string> = {};
      for (const [key, value] of Object.entries(row.payload as Record<string, unknown>)) {
        if (!KEY_PATTERN.test(key) || typeof value !== 'string' || !value || value.length > MAX_VALUE) continue;
        if (Object.keys(payload).length >= MAX_KEYS) break;
        payload[key] = value;
      }
      // a filter with nothing left in it cannot be reused, so it is not kept
      if (!Object.keys(payload).length) continue;
      names.add(lower);
      parsed.push({
        name,
        payload,
        createdAt: typeof row.createdAt === 'string' && row.createdAt.length <= 40 ? row.createdAt : '',
      });
      if (parsed.length === MAX_KEPT) break;
    }
    return parsed;
  } catch {
    return [];
  }
}

export function serializeListSavedFilters(filters: ListSavedFilter[]): string {
  return JSON.stringify({ version: 1, filters: filters.slice(0, MAX_KEPT) });
}

/** One save attempt's validation: a name, a non-empty payload, no duplicate, room left. */
export function saveListFilterEntry(
  existing: ListSavedFilter[],
  name: string,
  payload: Record<string, string>,
): SaveListFilterResult {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_NAME) return { ok: false, reason: 'empty-name' };
  const pruned = pruneFilterPayload(payload);
  if (!Object.keys(pruned).length) return { ok: false, reason: 'empty' };
  if (existing.some(filter => filter.name.toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, reason: 'duplicate' };
  }
  if (existing.length >= MAX_SAVED_LIST_FILTERS) return { ok: false, reason: 'full' };
  return { ok: true };
}
