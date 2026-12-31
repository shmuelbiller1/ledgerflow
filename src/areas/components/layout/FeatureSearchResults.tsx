import { ArrowRight, Pin, Star } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { featureCatalog, featureAreaLabel } from '../../lib/featureCatalog';
import { searchFeatures, type FeatureEntry, type FeatureSearchResult } from '../../lib/featureSearch';
import { canUseFeature, guidanceFor, runFeatureAction, actionDestinationTab } from '../../lib/featureActions';
import { useBookmarks } from '../../hooks/useBookmarks';
import { bookmarkKey } from '../../lib/bookmarks';
import { moduleOfTab, isModuleOn } from '../../lib/modules';
import { currentPage, pageKey } from '../../lib/pinnedPages';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';
import { cn } from '../../lib/utils';
import { topicLabelForTab } from '../../ui/toolTopics';

interface FeatureSearchResultsProps {
  query: string;
  language: string;
  onDone?: () => void;
  /** Only show these areas (All tools shows all; the palette groups its own list). */
  compact?: boolean;
  /** Optional no-match wording for menus with their own established message. */
  emptyText?: string;
  onAvailability?: (entry: FeatureEntry) => void;
}

/**
 * Shared rendering of feature search results (All tools, command palette, support feedback).
 * Clicking navigates through the same catalog and re-checks permission, module and role.
 */
export default function FeatureSearchResults({ query, language, onDone, compact = false, emptyText, onAvailability }: FeatureSearchResultsProps) {
  const developerMode = useUIStore(s => s.developerMode);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const isOwner = useAuthStore(s => s.isAdmin);
  const role = useCurrentRole();
  const pinned = useUIStore(s => s.pinnedPages);
  const togglePinnedPage = useUIStore(s => s.togglePinnedPage);
  const bookmarks = useBookmarks();
  const activeTab = useUIStore(s => s.activeTab);
  const activeReportTab = useUIStore(s => s.activeReportTab);
  const activeSettingsTab = useUIStore(s => s.activeSettingsTab);
  const t = useArea(featureSearch);
  const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
  const results = searchFeatures(query, catalog, { language });
  const currentKey = pageKey(currentPage({ activeTab, activeReportTab, activeSettingsTab }));

  const open = (result: FeatureSearchResult) => {
    const entry = result.entry;
    if (!canUseFeature(entry, { modules, isOwner, developerMode, role }, moduleOfTab, isModuleOn)) {
      const guidance = guidanceFor(entry);
      if (guidance) { useUIStore.getState().goToPage(guidance); onDone?.(); }
      else onAvailability?.(entry);
      return;
    }
    if (entry.actionId && runFeatureAction(entry.actionId)) { onDone?.(); return; }
    if (entry.page) { useUIStore.getState().goToPage(entry.page); onDone?.(); }
  };

  const pin = (entry: FeatureEntry) => {
    if (!entry.page) return;
    togglePinnedPage(entry.page);
  };

  if (!results.length) {
    return <p role="status" className="px-2 py-3 text-sm text-[var(--muted)]">{emptyText || t('search.noResults')}</p>;
  }

  return (
    <ul aria-label={t('search.group')} className={cn('space-y-1', compact && 'space-y-0.5')}>
      {results.map(result => {
        const entry = result.entry;
        const name = entry.labels[language] || entry.labels.en || entry.id;
        const description = entry.descriptions[language] || entry.descriptions.en || '';
        const unavailable = entry.availability !== 'available';
        const pinnedHere = Boolean(entry.page && pinned.some(page => pageKey(page) === pageKey(entry.page!)));
        const actionTarget = entry.actionId ? { tab: actionDestinationTab(entry.actionId), action: entry.actionId } : null;
        const bookmarked = Boolean(actionTarget && bookmarks.pages.some(page => bookmarkKey(page) === bookmarkKey(actionTarget)));
        const current = Boolean(entry.page && pageKey(entry.page) === currentKey);
        return (
          <li key={entry.id} className="flex items-start gap-2">
            <button
              type="button"
              onClick={() => open(result)}
              aria-current={current ? 'page' : undefined}
              className={cn(
                'option-state flex min-h-11 flex-1 items-start gap-3 rounded-lg border px-3 py-2 text-start',
                current ? '' : 'border-transparent hover:bg-[var(--elevated)]',
              )}
            >
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--brass-text)]"><ArrowRight size={16} className="rtl:rotate-180" /></span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium text-[var(--text)]">{name}</span>
                <span className="block text-xs text-[var(--muted)]">
                  {topicLabelForTab(entry.page?.tab, language) || featureAreaLabel(entry.area, language)}
                  {description ? ` · ${description}` : ''}
                </span>
                {unavailable && (
                  <span className="mt-0.5 block text-xs text-[var(--warn)]">
                    {entry.availability === 'module-off' ? t('search.moduleOff') : entry.availability === 'permission-limited' ? t('search.permissionLimited') : t('search.developerOnly')}
                  </span>
                )}
              </span>
            </button>
            {actionTarget && entry.availability === 'available' && (
              <button
                type="button"
                onClick={() => { if (bookmarks.toggle(actionTarget)) onAvailability?.(entry); }}
                aria-pressed={bookmarked}
                aria-label={bookmarked ? t('bookmark.actionRemove', { name }) : t('bookmark.action', { name })}
                title={bookmarked ? t('bookmark.actionRemove', { name }) : t('bookmark.action', { name })}
                className="btn-quiet btn-icon option-state shrink-0"
              >
                <Star aria-hidden="true" size={16} fill={bookmarked ? 'currentColor' : 'none'} />
              </button>
            )}
            {entry.page && entry.availability === 'available' && !actionTarget && (
              <button
                type="button"
                onClick={() => pin(entry)}
                aria-pressed={pinnedHere}
                aria-label={pinnedHere ? `${t('search.pinned')}: ${name}` : t('search.pin', { name })}
                title={pinnedHere ? t('search.pinned') : t('search.pin', { name })}
                className="btn-quiet btn-icon option-state shrink-0"
              >
                <Pin aria-hidden="true" size={16} fill={pinnedHere ? 'currentColor' : 'none'} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
