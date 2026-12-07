import { useCallback, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import {
  MAX_SAVED_LIST_FILTERS,
  listSavedFiltersKey,
  parseListSavedFilters,
  pruneFilterPayload,
  saveListFilterEntry,
  serializeListSavedFilters,
  type ListSavedFilter,
  type SaveListFilterResult,
} from '../lib/listSavedFilters';

function readKey(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * C-66: the saved filters behind one list screen, keyed by user + workspace + list.
 * The list is read from storage on every change of that key (a counter, not an effect), so
 * switching books or people never leaks the previous session's names into the next one.
 */
export function useListSavedFilters(listId: string): {
  filters: ListSavedFilter[];
  save: (name: string, payload: Record<string, string>) => SaveListFilterResult;
  remove: (name: string) => boolean;
} {
  const userId = useAuthStore(s => s.user?.uid ?? 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId ?? 'default');
  const key = listSavedFiltersKey(userId, workspaceId, listId);
  const [revision, setRevision] = useState(0);
  const filters = useMemo(() => {
    void revision; // re-read whenever a save or delete bumps the revision
    return parseListSavedFilters(readKey(key));
  }, [key, revision]);

  /** Writes the next file; false means nothing was stored, so the caller must not announce success. */
  const persist = useCallback((next: ListSavedFilter[]): boolean => {
    try {
      if (typeof localStorage === 'undefined') return false;
      localStorage.setItem(key, serializeListSavedFilters(next));
    } catch {
      return false; // Intentional: a full or refused storage writes nothing — the caller reports it
    }
    setRevision(value => value + 1);
    return true;
  }, [key]);

  const save = useCallback((name: string, payload: Record<string, string>): SaveListFilterResult => {
    const current = parseListSavedFilters(readKey(key));
    const check = saveListFilterEntry(current, name, payload);
    if (!check.ok) return check;
    const trimmed = name.trim();
    const stored = persist([
      { name: trimmed, payload: pruneFilterPayload(payload), createdAt: new Date().toISOString() },
      ...current,
    ]);
    return stored ? { ok: true } : { ok: false, reason: 'storage' };
  }, [key, persist]);

  const remove = useCallback((name: string): boolean => {
    const current = parseListSavedFilters(readKey(key));
    return persist(current.filter(filter => filter.name !== name));
  }, [key, persist]);

  return { filters, save, remove };
}

export { MAX_SAVED_LIST_FILTERS };
