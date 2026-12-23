import { useEffect, useState } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { loadDrafts, removeDraft, UNFINISHED_EVENT, type WorkspaceDraft } from '../../lib/unfinishedWork';
import { pageLabel } from '../../config/pageLabels';
import { requestSetupReopen } from '../../lib/setupReopen';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';
import ExpandableSection from '../ui/ExpandableSection';
import type { FilterCriteria } from '../../types';

/** One list of unfinished forms and filters for this person and workspace (EASY-6). */
export default function UnfinishedWorkPanel() {
  const t = useArea(featureSearch);
  const language = useUIStore(s => s.language);
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  const [drafts, setDrafts] = useState<WorkspaceDraft[]>(() => loadDrafts(uid, workspaceId));

  useEffect(() => {
    const reload = () => setDrafts(loadDrafts(uid, workspaceId));
    reload();
    window.addEventListener(UNFINISHED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(UNFINISHED_EVENT, reload); window.removeEventListener('storage', reload); };
  }, [uid, workspaceId]);

  const labelOf = (draft: WorkspaceDraft) => `${t(draft.kind === 'feedback' ? 'unfinished.feedback' : draft.kind === 'form' ? 'unfinished.form' : 'unfinished.filters')} · ${pageLabel(draft.page, language)}`;
  const resume = (draft: WorkspaceDraft) => {
    if (draft.kind === 'filters' && draft.data && typeof draft.data === 'object') {
      useUIStore.getState().setFilterCriteria(draft.data as FilterCriteria);
    }
    useUIStore.getState().goToPage(draft.page);
    if (draft.kind === 'feedback') window.dispatchEvent(new window.Event('ledgerflow:feedback'));
    if (window.innerWidth < 1024 && useUIStore.getState().isSidebarOpen) useUIStore.getState().toggleSidebar();
  };
  const discard = (draft: WorkspaceDraft) => {
    removeDraft(uid, workspaceId, draft.id);
    setDrafts(loadDrafts(uid, workspaceId));
  };

  return <section aria-label={t('unfinished.title')} className="min-w-0">
    <ExpandableSection title={`${t('unfinished.title')}${drafts.length ? ` (${drafts.length})` : ''}`} bodyClassName="px-2 pb-2 pt-2">
      {drafts.length === 0
        ? <p className="text-xs text-[var(--muted)]">{t('unfinished.empty')}</p>
        : <ul className="space-y-2">
          {drafts.map(draft => <li key={draft.id} className="space-y-1">
            <p className="break-words text-xs font-medium text-[var(--text)]">{labelOf(draft)}</p>
            <div className="flex flex-wrap gap-1">
              <button type="button" className="btn-tonal min-h-11" onClick={() => resume(draft)}>{t('unfinished.open', { name: labelOf(draft) })}</button>
              <button type="button" className="btn-quiet min-h-11" onClick={() => discard(draft)}>{t('unfinished.discard', { name: labelOf(draft) })}</button>
            </div>
          </li>)}
        </ul>}
      <button type="button" className="btn-quiet mt-2 min-h-11" onClick={() => { requestSetupReopen(uid, workspaceId); useUIStore.getState().goToPage({ tab: 'dashboard' }); }}>{t('setup.reopen')}</button>
    </ExpandableSection>
  </section>;
}
