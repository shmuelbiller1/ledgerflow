import { useEffect, useState } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { loadDrafts, removeDraft, UNFINISHED_EVENT, type WorkspaceDraft } from '../../lib/unfinishedWork';
import { clearFormDraft, continueDraft, listFormDrafts, type ListedDraft } from '../../lib/formDrafts';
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
  const person = useAuthStore(s => s.user?.uid);
  const uid = person || 'guest';
  const workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  const [drafts, setDrafts] = useState<WorkspaceDraft[]>(() => loadDrafts(uid, workspaceId));
  const [forms, setForms] = useState<ListedDraft[]>(() => listFormDrafts(person, workspaceId));

  useEffect(() => {
    const reload = () => { setDrafts(loadDrafts(uid, workspaceId)); setForms(listFormDrafts(person, workspaceId)); };
    reload();
    window.addEventListener(UNFINISHED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(UNFINISHED_EVENT, reload); window.removeEventListener('storage', reload); };
  }, [uid, person, workspaceId]);

  const labelOf = (draft: WorkspaceDraft) => `${t(draft.kind === 'feedback' ? 'unfinished.feedback' : draft.kind === 'form' ? 'unfinished.form' : 'unfinished.filters')} · ${pageLabel(draft.page, language)}`;
  const formLabel = (draft: ListedDraft) => [t(draft.documentId ? 'draft.change' : 'draft.new', { form: t(`draft.${draft.form}`) }), draft.about].filter(Boolean).join(' · ');
  const closeOnPhone = () => { if (window.innerWidth < 1024 && useUIStore.getState().isSidebarOpen) useUIStore.getState().toggleSidebar(); };
  const resumeForm = (draft: ListedDraft) => {
    const ui = useUIStore.getState();
    // a saved document opens on its own page: "Edit" there offers what was typed
    if (draft.documentId && draft.record) ui.openRecord({ type: draft.record, id: draft.documentId });
    else { continueDraft(draft.key); ui.openNewRecord(draft.create); }
    closeOnPhone();
  };
  const resume = (draft: WorkspaceDraft) => {
    if (draft.kind === 'filters' && draft.data && typeof draft.data === 'object') {
      useUIStore.getState().setFilterCriteria(draft.data as FilterCriteria);
    }
    useUIStore.getState().goToPage(draft.page);
    if (draft.kind === 'feedback') window.dispatchEvent(new window.Event('ledgerflow:feedback'));
    closeOnPhone();
  };
  const discard = (draft: WorkspaceDraft) => {
    removeDraft(uid, workspaceId, draft.id);
    setDrafts(loadDrafts(uid, workspaceId));
  };

  const count = drafts.length + forms.length;
  const rows = [
    ...forms.map(draft => ({ id: draft.key, label: formLabel(draft), open: () => resumeForm(draft), discard: () => { clearFormDraft(draft.key); } })),
    ...drafts.map(draft => ({ id: draft.id, label: labelOf(draft), open: () => resume(draft), discard: () => discard(draft) })),
  ];

  return <section aria-label={t('unfinished.title')} className="min-w-0">
    <ExpandableSection title={`${t('unfinished.title')}${count ? ` (${count})` : ''}`} bodyClassName="px-2 pb-2 pt-2">
      {count === 0
        ? <p className="text-xs text-[var(--muted)]">{t('unfinished.empty')}</p>
        : <ul className="space-y-2">
          {rows.map(row => <li key={row.id} className="space-y-1">
            <p className="break-words text-xs font-medium text-[var(--text)]">{row.label}</p>
            <div className="flex flex-wrap gap-1">
              <button type="button" className="btn-tonal min-h-11" aria-label={t('unfinished.open', { name: row.label })} onClick={row.open}>{t('draft.continue')}</button>
              <button type="button" className="btn-quiet min-h-11" aria-label={t('unfinished.discard', { name: row.label })} onClick={row.discard}>{t('draft.discard')}</button>
            </div>
          </li>)}
        </ul>}
      <button type="button" className="btn-quiet mt-2 min-h-11" onClick={() => { requestSetupReopen(uid, workspaceId); useUIStore.getState().goToPage({ tab: 'dashboard' }); }}>{t('setup.reopen')}</button>
    </ExpandableSection>
  </section>;
}
