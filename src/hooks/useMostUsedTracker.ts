import { useEffect } from 'react';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { currentPage, pageKey } from '../lib/pinnedPages';
import { loadScroll, saveScroll, saveDraft, removeDraft, draftData } from '../lib/unfinishedWork';
import { recordMostUsedPage } from '../lib/mostUsedPages';
import type { FilterCriteria } from '../types';

/**
 * Keeps Most used counts and unfinished work for the current person and workspace:
 * permitted page visits, scroll position and the last transaction filters.
 */
export function useMostUsedTracker() {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  useEffect(() => {
    // Restore the unfinished filter draft of this workspace (never another person's or workspace's).
    const savedFilters = draftData<FilterCriteria>(uid, workspaceId, 'filters');
    if (savedFilters && typeof savedFilters === 'object') useUIStore.getState().setFilterCriteria(savedFilters);
    const container = typeof document !== 'undefined' ? document.getElementById('main-content') : null;
    const initialPage = currentPage(useUIStore.getState());
    const initialTop = loadScroll(uid, workspaceId, initialPage);
    if (container && initialTop > 0) requestAnimationFrame(() => { const el = document.getElementById('main-content'); if (el) el.scrollTop = initialTop; });
    let lastPage = pageKey(initialPage);
    let previousFilters = useUIStore.getState().filterCriteria;
    const unsubscribe = useUIStore.subscribe((state, previous) => {
      const page = currentPage(state);
      const key = pageKey(page);
      if (key !== lastPage) {
        const el = typeof document !== 'undefined' ? document.getElementById('main-content') : null;
        if (el) saveScroll(uid, workspaceId, currentPage(previous), el.scrollTop);
        lastPage = key;
        recordMostUsedPage(uid, workspaceId, page);
        const top = loadScroll(uid, workspaceId, page);
        if (el && top > 0) requestAnimationFrame(() => { const currentEl = document.getElementById('main-content'); if (currentEl) currentEl.scrollTop = top; });
      }
      if (state.filterCriteria !== previousFilters) {
        previousFilters = state.filterCriteria;
        if (state.filterCriteria) saveDraft(uid, workspaceId, { id: 'filters', kind: 'filters', page: { tab: 'transactions' }, data: state.filterCriteria });
        else removeDraft(uid, workspaceId, 'filters');
      }
    });
    return () => unsubscribe();
  }, [uid, workspaceId]);
}
