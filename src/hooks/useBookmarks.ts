import { useCallback, useEffect, useState } from 'react';
import { bookmarkStorageKey, parseBookmarks, validBookmark, type Bookmark, type BookmarkRegistry } from '../lib/bookmarks';
import { useAuthStore } from '../stores/useAuthStore';
import { APP_TABS, REPORT_TABS_REGISTRY, SETTINGS_TABS_REGISTRY } from '../config/registry';
import { FEATURE_ACTION_IDS } from '../lib/featureActions';

export const BOOKMARKS_EVENT = 'ledgerflow:bookmarks';

/** The one shared registry a bookmark may point at: pages plus vetted catalog actions. */
export const BOOKMARK_REGISTRY: BookmarkRegistry = {
  tabs: APP_TABS.map(t => t.id),
  reports: REPORT_TABS_REGISTRY.map(t => t.id),
  settings: SETTINGS_TABS_REGISTRY.map(t => t.id),
  actions: FEATURE_ACTION_IDS,
};

/**
 * One bookmark list per person and workspace, shared by the sidebar and feature search so both
 * write the same device-local value. Never sent to the server.
 */
export function useBookmarks() {
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  const storageKey = bookmarkStorageKey(uid, workspaceId);
  const [pages, setPages] = useState<Bookmark[]>(() => { try { return parseBookmarks(localStorage.getItem(storageKey), BOOKMARK_REGISTRY); } catch { return []; } });
  const [storageError, setStorageError] = useState(false);

  useEffect(() => {
    const reload = () => { try { setPages(parseBookmarks(localStorage.getItem(storageKey), BOOKMARK_REGISTRY)); } catch { setPages([]); } };
    reload();
    window.addEventListener(BOOKMARKS_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(BOOKMARKS_EVENT, reload); window.removeEventListener('storage', reload); };
  }, [storageKey]);

  const current = useCallback(() => (useAuthStore.getState().user?.uid || 'guest') === uid && (useAuthStore.getState().currentWorkspaceId || 'none') === workspaceId, [uid, workspaceId]);

  const save = useCallback((next: Bookmark[]) => {
    if (!current()) return false;
    setPages(next);
    setStorageError(false);
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, pages: next }));
      window.dispatchEvent(new window.Event(BOOKMARKS_EVENT));
    } catch { setStorageError(true); }
    return true;
  }, [current, storageKey]);

  const toggle = useCallback((target: Bookmark) => {
    const valid = validBookmark(target, BOOKMARK_REGISTRY);
    if (!valid) return false;
    const key = JSON.stringify([valid.tab, valid.sub || '', valid.action || '']);
    const exists = pages.some(page => JSON.stringify([page.tab, page.sub || '', page.action || '']) === key);
    return save(exists ? pages.filter(page => JSON.stringify([page.tab, page.sub || '', page.action || '']) !== key) : [...pages, valid]);
  }, [pages, save]);

  return { uid, workspaceId, pages, save, toggle, storageError, setStorageError };
}
