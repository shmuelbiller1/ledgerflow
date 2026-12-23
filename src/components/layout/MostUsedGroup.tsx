import { useEffect, useState } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { featureCatalog } from '../../lib/featureCatalog';
import { loadMostUsed, mostUsedStorageKey, MOST_USED_EVENT, setMostUsedEnabled, topMostUsedPages, type MostUsedState } from '../../lib/mostUsedPages';
import { pageKey } from '../../lib/pinnedPages';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';
import ExpandableSection from '../ui/ExpandableSection';

/** "Most used" (EASY-2): its own closed section, off by default, never mixed with bookmarks. */
export default function MostUsedGroup({ expanded }: { expanded: boolean }) {
  const t = useArea(featureSearch);
  const language = useUIStore(s => s.language);
  const developerMode = useUIStore(s => s.developerMode);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const isOwner = useAuthStore(s => s.isAdmin);
  const role = useCurrentRole();
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  const [state, setState] = useState<MostUsedState>(() => loadMostUsed(uid, workspaceId));

  useEffect(() => {
    const reload = () => setState(loadMostUsed(uid, workspaceId));
    reload();
    window.addEventListener(MOST_USED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(MOST_USED_EVENT, reload); window.removeEventListener('storage', reload); };
  }, [uid, workspaceId]);

  if (!expanded) return null;
  const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
  const allowed = new Map(catalog.flatMap(entry => entry.availability === 'available' && entry.page ? [[pageKey(entry.page), entry.page] as const] : []));
  const top = topMostUsedPages(state, allowed);
  function toggle() {
    setMostUsedEnabled(uid, workspaceId, !state.enabled);
    setState(loadMostUsed(uid, workspaceId));
  }
  return <section aria-label={t('mostUsed.title')} className="min-w-0 space-y-1">
    <div className="flex min-h-11 items-center justify-between gap-2 px-1">
      <h2 className="text-xs font-bold">{t('mostUsed.title')}</h2>
      <button type="button" aria-pressed={state.enabled} onClick={toggle} className="btn-quiet option-state min-h-11 px-2 text-xs">
        {state.enabled ? t('mostUsed.disable') : t('mostUsed.enable')}
      </button>
    </div>
    {state.enabled && <ExpandableSection title={t('mostUsed.title')} bodyClassName="px-2 pb-2 pt-2">
      {top.length === 0
        ? <p className="text-xs text-[var(--muted)]">{t('mostUsed.empty')}</p>
        : <ol className="space-y-1">
          {top.map(item => <li key={item.key}>
            <button type="button" onClick={() => { useUIStore.getState().goToPage(item.page); if (window.innerWidth < 1024 && useUIStore.getState().isSidebarOpen) useUIStore.getState().toggleSidebar(); }}
              className="min-h-11 w-full rounded-lg px-2 text-start text-xs link-affordance">
              {item.page && (item.page.tab === 'reports' && item.page.sub
                ? catalog.find(entry => entry.kind === 'page' && entry.page?.tab === 'reports' && entry.page?.sub === item.page!.sub)?.labels[language]
                : item.page.tab === 'settings' && item.page.sub
                  ? catalog.find(entry => entry.kind === 'page' && entry.page?.tab === 'settings' && entry.page?.sub === item.page!.sub)?.labels[language]
                  : catalog.find(entry => entry.kind === 'page' && entry.page?.tab === item.page!.tab)?.labels[language]) || item.key}
            </button>
          </li>)}
        </ol>}
      <p className="sr-only" data-testid="most-used-storage-key">{mostUsedStorageKey(uid, workspaceId)}</p>
    </ExpandableSection>}
  </section>;
}
