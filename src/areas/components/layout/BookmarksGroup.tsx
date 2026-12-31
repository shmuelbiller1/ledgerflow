import React, { useState } from 'react';
import { Star } from 'lucide-react';
import { APP_TABS, isTabVisible } from '../../config/registry';
import { pageLabel } from '../../config/pageLabels';
import { currentPage } from '../../lib/pinnedPages';
import { BOOKMARK_RECORDS, bookmarkKey, bookmarkStorageKey, MAX_BOOKMARKS, recordBookmark, reorderBookmark, validBookmark } from '../../lib/bookmarks';
import type { Bookmark, BookmarkRecord } from '../../lib/bookmarks';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useBookmarks, BOOKMARK_REGISTRY } from '../../hooks/useBookmarks';
import { featureCatalog } from '../../lib/featureCatalog';
import { resolveBookmarkTarget } from '../../lib/featureActions';
import type { FeatureActionId } from '../../lib/featureSearch';
import { useDragReorder } from '../../hooks/useDragReorder';
import ButtonOrderNote from '../ui/ButtonOrderNote';
import { DisclosureChevron } from '../ui/ExpandableSection';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

const registry = BOOKMARK_REGISTRY;

export default function BookmarksGroup({ expanded }: { expanded: boolean }) {
  const uid = useAuthStore(s => s.user?.uid || 'guest'), workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  return <ScopedBookmarks key={bookmarkStorageKey(uid, workspaceId)} uid={uid} workspaceId={workspaceId} expanded={expanded} />;
}

function ScopedBookmarks({ uid, workspaceId, expanded }: { uid: string; workspaceId: string; expanded: boolean }) {
  const words = useArea(layoutWords);
  const { pages, save, storageError, setStorageError } = useBookmarks();
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState(true);
  const activeTab = useUIStore(s => s.activeTab), activeReportTab = useUIStore(s => s.activeReportTab), activeSettingsTab = useUIStore(s => s.activeSettingsTab);
  const language = useUIStore(s => s.language);
  const isAdmin = useAuthStore(s => s.isAdmin), developerMode = useUIStore(s => s.developerMode);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const t = useArea(featureSearch);
  const shownRecord = useUIStore(s => s.shownRecord);
  const invoices = useLedgerStore(s => s.invoices), bills = useLedgerStore(s => s.bills), customers = useLedgerStore(s => s.customers), vendors = useLedgerStore(s => s.vendors);
  // a name needs its list, so only the kinds that are bookmarked are asked for: nobody else's start gets slower
  const kinds = new Set(expanded ? pages.map(p => p.record && `${p.record.type}s`) : []);
  useLedgerCollections(...(['invoices', 'bills', 'customers', 'vendors'] as const).filter(list => kinds.has(list)));
  // the name comes from the open books, never from what the browser kept; until the list is read it says only what it is
  const recordName = ({ type, id }: BookmarkRecord) => {
    const name = type === 'invoice' ? invoices?.find(i => i.id === id)?.number : type === 'bill' ? bills?.find(b => b.id === id)?.number
      : (type === 'customer' ? customers : vendors)?.find(p => p.id === id)?.name;
    return [t(`record.${type}`), name].filter(Boolean).join(' ');
  };
  const recordPage = shownRecord && (BOOKMARK_RECORDS as readonly string[]).includes(shownRecord.type) ? validBookmark(recordBookmark(shownRecord as BookmarkRecord), registry) : null;
  const page = recordPage || validBookmark(currentPage({ activeTab, activeReportTab, activeSettingsTab }), registry);
  const starred = page && pages.some(p => bookmarkKey(p) === bookmarkKey(page));
  const catalog = featureCatalog({ language, modules, isOwner: isAdmin, developerMode });
  const labelFor = (target: Bookmark) => {
    if (target.record) return recordName(target.record);
    if (target.action) {
      const entry = catalog.find(item => item.actionId === target.action);
      return entry?.labels[language] || entry?.labels.en || target.action;
    }
    return pageLabel(target, language);
  };
  const canOpen = (target: Bookmark) => {
    if (target.action) {
      const tab = target.tab;
      const appTab = APP_TABS.find(t => t.id === tab);
      return Boolean(appTab && isTabVisible(appTab, { isOwner: isAdmin, isProMode: false, developerMode, modules, showAll: true }));
    }
    const tab = APP_TABS.find(t => t.id === target.tab);
    return Boolean(tab && isTabVisible(tab, { isOwner: isAdmin, isProMode: false, developerMode, modules, showAll: true }));
  };
  const current = () => (useAuthStore.getState().user?.uid || 'guest') === uid && (useAuthStore.getState().currentWorkspaceId || 'none') === workspaceId;
  function openTarget(target: Bookmark) {
    if (!current() || !canOpen(target)) return;
    if (target.action) {
      resolveBookmarkTarget({ actionId: target.action as FeatureActionId });
      if (window.innerWidth < 1024 && useUIStore.getState().isSidebarOpen) useUIStore.getState().toggleSidebar();
      return;
    }
    if (target.record) {
      useUIStore.getState().openRecord(target.record);
      if (window.innerWidth < 1024 && useUIStore.getState().isSidebarOpen) useUIStore.getState().toggleSidebar();
      return;
    }
    if (target.tab === 'reports' && target.sub) {
      const url = new URL(window.location.href);
      url.searchParams.set('report', target.sub);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
    const state = useUIStore.getState();
    state.goToPage(target);
    if (window.innerWidth < 1024 && state.isSidebarOpen) state.toggleSidebar();
  }
  function move(key: string, delta: -1 | 1, button: HTMLButtonElement, name: string) {
    if (!current()) return;
    save(reorderBookmark(pages, key, delta)); setNotice(delta === -1 ? words('bookmarksGroup.movedUp', { name }) : words('bookmarksGroup.movedDown', { name }));
    requestAnimationFrame(() => {
      if (!current() || !button.isConnected) return;
      if (button.disabled) button.closest('li')?.querySelector<HTMLButtonElement>('button')?.focus();
      else button.focus();
    });
  }
  function moveTo(id: string, targetId: string, position: 'before' | 'after') {
    if (!current() || id === targetId) return;
    const moving = pages.find(p => bookmarkKey(p) === id);
    if (!moving) return;
    const without = pages.filter(p => bookmarkKey(p) !== id);
    const at = without.findIndex(p => bookmarkKey(p) === targetId);
    if (at < 0) return;
    const next = [...without];
    next.splice(at + (position === 'after' ? 1 : 0), 0, moving);
    save(next);
  }
  function toggle() {
    if (!page) return;
    if (starred) save(pages.filter(p => bookmarkKey(p) !== bookmarkKey(page)));
    else if (pages.length < MAX_BOOKMARKS) save([...pages, page]);
    else setStorageError(true);
  }
  const visible = pages.filter(canOpen);
  const visibleIds = visible.map(bookmarkKey);
  const labelOf = (key: string) => { const target = pages.find(p => bookmarkKey(p) === key); return target ? labelFor(target) : key; };
  const reorder = useDragReorder({
    ids: visibleIds, labelFor: labelOf, onMove: moveTo,
    onStep: (id, delta) => { const next = reorderBookmark(pages, id, delta); if (next === pages) return false; save(next); return true; },
  });
  const label = page ? labelFor(page) : '';
  const actionLabel = (target: Bookmark) => labelFor(target);
  const targetIcon = (target: Bookmark) => APP_TABS.find(tab => tab.id === target.tab)?.icon || Star;
  const starLabel = expanded
    ? words(starred ? 'bookmarksGroup.bookmarkedPage' : 'bookmarksGroup.bookmarkThisPage', { label })
    : words(starred ? 'bookmarksGroup.removeBookmarkFor' : 'bookmarksGroup.bookmarkNamed', { label });

  if (!expanded) return <section aria-label={words('bookmarksGroup.bookmarks')} className="min-w-0">
    <button type="button" disabled={!page} aria-label={starLabel} aria-pressed={Boolean(starred)} onClick={toggle} className="option-state min-h-11 w-full flex items-center justify-center rounded-lg border border-[var(--line)] text-[var(--text)]" title={label}><Star size={18} aria-hidden="true" fill={starred ? 'currentColor' : 'none'} /></button>
    {storageError && <p role="alert" className="text-xs break-words text-[var(--neg)]">{words('bookmarksGroup.upBookmarksBrowserStorageUnavailable', { count: MAX_BOOKMARKS })}</p>}<p role="status" className="sr-only">{notice}</p>
  </section>;

  return <section aria-label={words('bookmarksGroup.bookmarks')} className="min-w-0">
    <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-sm">
      <div className="flex items-center gap-1 px-2 py-1">
        <button type="button" disabled={!page} aria-label={starLabel} aria-pressed={Boolean(starred)} onClick={toggle} title={label} className="option-state btn-quiet btn-icon border-0 text-[var(--text)]"><Star size={18} aria-hidden="true" fill={starred ? 'currentColor' : 'none'} /></button>
        <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} className="flex min-h-11 flex-1 items-center gap-2 rounded-lg px-1 text-start text-sm font-semibold text-[var(--text)]">
          <span className="min-w-0 flex-1 break-words leading-snug">{words('bookmarksGroup.bookmarks')}</span>
          <DisclosureChevron open={open} size={18} className="shrink-0 text-[var(--muted)]" />
        </button>
      </div>
      {open && <div className="border-t border-[var(--line)]">
        {pages.length === 0 && <p className="px-3 py-2 text-xs text-[var(--muted)]">{words('bookmarksGroup.starPageReturnHere')}</p>}
        {pages.length > 0 && <ol className="divide-y divide-[var(--line)]">
          {visible.map(target => { const key = bookmarkKey(target), name = actionLabel(target), index = pages.findIndex(p => bookmarkKey(p) === key); const TargetIcon = targetIcon(target); return <li key={key} className="min-w-0 px-2 py-1">
            <div className="flex items-center gap-1">
              <button type="button" {...reorder.itemProps(key)} onClick={() => openTarget(target)} className="min-h-11 min-w-0 flex-1 flex items-center gap-2.5 text-start text-sm break-words link-affordance rounded-lg px-1" aria-label={words('bookmarksGroup.openBookmark', { name })}><TargetIcon aria-hidden="true" size={16} className="shrink-0 text-[var(--muted)]" /><span className="min-w-0 break-words">{name}</span></button>
              <button type="button" onClick={() => save(pages.filter(p => bookmarkKey(p) !== key))} aria-label={words('bookmarksGroup.removeBookmark', { name })} title={words('bookmarksGroup.removeBookmark', { name })} className="btn-quiet btn-icon border-0 text-[var(--brass-text)] shrink-0"><Star size={17} aria-hidden="true" fill="currentColor" /></button>
            </div>
            <div className="flex gap-1 ps-6"><button type="button" disabled={index === 0} onClick={event => move(key, -1, event.currentTarget, name)} aria-label={words('bookmarksGroup.moveUp', { name })} className="btn-quiet btn-icon border border-[var(--line)]">↑</button><button type="button" disabled={index === pages.length - 1} onClick={event => move(key, 1, event.currentTarget, name)} aria-label={words('bookmarksGroup.moveDown', { name })} className="btn-quiet btn-icon border border-[var(--line)]">↓</button></div>
          </li>; })}
        </ol>}
      </div>}
    </div>
    {pages.length > 0 && <ButtonOrderNote listName={words('bookmarksGroup.bookmarks2')} isCustom={false} onReset={() => {}} status={reorder.status} storageError={false} />}
    {storageError && <p role="alert" className="text-xs break-words text-[var(--neg)]">{words('bookmarksGroup.upBookmarksBrowserStorageUnavailable', { count: MAX_BOOKMARKS })}</p>}<p role="status" className="sr-only">{notice}</p>
  </section>;
}
