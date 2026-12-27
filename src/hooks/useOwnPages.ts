import { useCallback, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { ownPagesKey, parseOwnPages, serializeOwnPages, type OwnPage } from '../lib/ownPages';

const read = (key: string): string | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(key); } catch { return null; }
};

/** The person's own pages in these books. The browser keeps them; layoutSync.ts copies them to the person's profile. */
export function useOwnPages(): { pages: OwnPage[]; store: (pages: readonly OwnPage[]) => boolean; scope: string } {
  const uid = useAuthStore(s => s.user?.uid ?? 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId ?? 'none');
  const key = ownPagesKey(uid, workspaceId);
  const [revision, setRevision] = useState(0);
  const pages = useMemo(() => { void revision; return parseOwnPages(read(key)); }, [key, revision]);
  /** false: the browser refused it, so nothing was kept */
  const store = useCallback((next: readonly OwnPage[]): boolean => {
    try { localStorage.setItem(key, serializeOwnPages(next)); } catch { return false; }
    setRevision(n => n + 1);
    return true;
  }, [key]);
  return { pages, store, scope: key };
}
