import { useEffect, useState } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { featureCatalog } from '../../lib/featureCatalog';
import { loadMostUsed, mostUsedStorageKey, MOST_USED_EVENT, topMostUsedPages, type MostUsedState } from '../../lib/mostUsedPages';
import { pageKey } from '../../lib/pinnedPages';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';
import ExpandableSection from '../ui/ExpandableSection';

/**
 * "Most used" (EASY-2): its own closed section, off by default, never mixed with bookmarks.
 * The on/off switch lives in Settings → Appearance; the sidebar shows the list only when it is
 * turned on and has at least one permitted page.
 */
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

  if (!expanded || !state.enabled) return null;
  const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
  const allowed = new Map(catalog.flatMap(entry => entry.availability === 'available' && entry.page ? [[pageKey(entry.page), entry.page] as const] : []));
  const top = topMostUsedPages(state, allowed);
  if (top.length === 0) return null;
  return <section aria-label={t('mostUsed.title')} className="min-w-0 space-y-1">
    <ExpandableSection title={t('mostUsed.title')} bodyClassName="px-2 pb-2 pt-2">
      <ol className="space-y-1">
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
      </ol>
      <p className="sr-only" data-testid="most-used-storage-key">{mostUsedStorageKey(uid, workspaceId)}</p>
    </ExpandableSection>
  </section>;
}
