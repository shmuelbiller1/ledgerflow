import ReportSkeleton from '../reporting/ReportSkeleton';
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowLeft } from 'lucide-react';
import { cn } from '../../lib/utils';
import { SETTINGS_TABS_REGISTRY, SETTINGS_COMPONENTS } from '../../config/registry';
import { useUIStore } from '../../stores/useUIStore';
import { ViewErrorBoundary } from '../common/ViewErrorBoundary';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import ExpandableSection from '../ui/ExpandableSection';
import { useScreenText } from '../../lib/i18n/screenText';
import { SETTINGS_TEXT } from '../../lib/i18n/screens/settingsText';
import { settingsWords } from '../../locales/areas/settings';
import { menuRows } from '../../locales/both/menu';

type SettingsGroupId = 'workspace' | 'accounting' | 'documents' | 'automation' | 'data';

const SETTINGS_GROUPS: Array<{
  id: SettingsGroupId;
  aboutKey: 'settings.workspaceAbout' | 'settings.accountingAbout' | 'settings.documentsSalesAbout' | 'settings.automationAbout' | 'settings.dataDeveloperAbout';
  ids: string[];
  moreIds: string[];
}> = [
  {
    id: 'workspace',
    aboutKey: 'settings.workspaceAbout',
    ids: ['appearance', 'team', 'security', 'connect-ai', 'billing', 'modules', 'groups', 'shortcuts'],
    moreIds: [],
  },
  {
    id: 'accounting',
    aboutKey: 'settings.accountingAbout',
    ids: ['defaults', 'tax-profiles', 'facts', 'entity-profiles', 'currencies', 'dimensions', 'tags', 'split-rules'],
    moreIds: [],
  },
  {
    id: 'documents',
    aboutKey: 'settings.documentsSalesAbout',
    ids: ['online-payments', 'templates', 'branding', 'branding-profiles', 'numbering', 'price-lists', 'custom-fields', 'sales-reps'],
    moreIds: ['price-list-import', 'stages'],
  },
  {
    id: 'automation',
    aboutKey: 'settings.automationAbout',
    ids: ['rules', 'rule', 'emails', 'schedule', 'incoming-events', 'scheduled-reports', 'alerts'],
    moreIds: [],
  },
  {
    id: 'data',
    aboutKey: 'settings.dataDeveloperAbout',
    ids: ['import', 'export', 'developer'],
    moreIds: [],
  },
];

const findTab = (id: string) => SETTINGS_TABS_REGISTRY.find(tab => tab.id === id);
const groupOfTab = (id: string) => SETTINGS_GROUPS.find(group => group.ids.includes(id) || group.moreIds.includes(id));
type SettingsTab = NonNullable<ReturnType<typeof findTab>>;
type SettingsGroup = {
  id: SettingsGroupId;
  aboutKey: string;
  title: string;
  about: string;
  tabs: SettingsTab[];
  moreTabs: SettingsTab[];
};

/** On a computer the groups stand beside the open page; only the page's own group starts open. */
function SettingsSideGroups({ groups, activeSubTab, renderTab, label }: {
  groups: SettingsGroup[];
  activeSubTab: string;
  renderTab: (tab: SettingsTab, compact?: boolean) => React.ReactNode;
  label: string;
}) {
  const ownGroup = groupOfTab(activeSubTab);
  const [openGroupId, setOpenGroupId] = useState<string | null>(ownGroup?.id ?? null);
  const [openMore, setOpenMore] = useState<Set<string>>(() => new Set(ownGroup?.moreIds.includes(activeSubTab) ? [ownGroup.id] : []));
  const setMoreOpen = (groupId: string, open: boolean) => setOpenMore(previous => {
    const next = new Set(previous);
    if (open) next.add(groupId);
    else next.delete(groupId);
    return next;
  });
  return (
    <nav aria-label={label} className="hidden lg:block space-y-2">
      {groups.map(group => (
        <ExpandableSection
          key={group.id}
          id={`settings-group-${group.id}`}
          dataTestId={`settings-group-${group.id}`}
          open={openGroupId === group.id}
          onOpenChange={open => setOpenGroupId(open ? group.id : null)}
          title={(
            <span className="min-w-0">
              <span className="block">{group.title}</span>
              <span className="mt-0.5 block text-xs font-normal leading-snug text-[var(--muted)]">{group.about}</span>
            </span>
          )}
          bodyClassName="px-2 py-2"
        >
          <div className="grid grid-cols-1 gap-1">{group.tabs.map(tab => renderTab(tab, true))}</div>
          {group.moreTabs.length > 0 && (
            <ExpandableSection
              className="mt-2"
              dataTestId={`settings-more-${group.id}`}
              open={openMore.has(group.id)}
              onOpenChange={open => setMoreOpen(group.id, open)}
              title={<span className="text-sm font-semibold">{settingsWords.t('settings.more')}</span>}
              bodyClassName="px-1 pb-1 pt-2"
            >
              <div className="grid grid-cols-1 gap-1">{group.moreTabs.map(tab => renderTab(tab, true))}</div>
            </ExpandableSection>
          )}
        </ExpandableSection>
      ))}
    </nav>
  );
}

export default function Settings() {
  const [search, setSearch] = useState('');
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [openMore, setOpenMore] = useState<Set<string>>(new Set());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [focusGroupsRequest, setFocusGroupsRequest] = useState(0);
  // A-235: several settings (defaults, numbering, tax profiles) read the chart of accounts
  const dataHealth = useScreenDataHealth(['accounts']);
  const language = useUIStore(state => state.language);
  const settingsText = useScreenText(SETTINGS_TEXT);
  const groupTitles: Record<SettingsGroupId, string> = {
    workspace: settingsText('settings.group.workspace', 'Workspace'),
    accounting: settingsText('settings.group.accounting', 'Accounting'),
    documents: settingsText('settings.group.documents', 'Documents and sales'),
    automation: settingsText('settings.group.automation', 'Automation'),
    data: settingsText('settings.group.data', 'Data and developer'),
  };
  const activeSubTab = useUIStore(state => state.activeSettingsTab);
  const setActiveSubTab = useUIStore(state => state.setActiveSettingsTab);

  const activeTabDef = SETTINGS_TABS_REGISTRY.find(t => t.id === activeSubTab);
  const ActiveComponent = activeTabDef ? SETTINGS_COMPONENTS[activeTabDef.componentName] : null;
  const activeTabLabel = activeTabDef ? (((activeTabDef.label as Record<string, string>)[language]) || activeTabDef.label.en) : settingsText('settings.title', 'Settings');
  const pageOpen = Boolean(activeTabDef);

  // A section chosen from a group is scrolled to and focused, so the buttons are not a no-op
  // when the page is below the fold (#274). Opening Settings, restoring a saved section or
  // switching workspace changes `activeSubTab` without a request, and then the page stays put.
  const panelRef = useRef<HTMLDivElement>(null);
  const [revealRequest, setRevealRequest] = useState(0);
  const chooseSection = (tabId: string) => {
    const group = groupOfTab(tabId);
    setSearch('');
    setOpenGroups(new Set());
    setOpenMore(new Set(group?.moreIds.includes(tabId) ? [group.id] : []));
    setActiveSubTab(tabId);
    setRevealRequest(request => request + 1);
  };
  const backToGroups = () => {
    setSearch('');
    setOpenGroups(new Set());
    setOpenMore(new Set());
    setActiveSubTab('');
    setFocusGroupsRequest(request => request + 1);
  };
  useEffect(() => {
    if (pageOpen || !focusGroupsRequest) return;
    headingRef.current?.focus({ preventScroll: true });
  }, [pageOpen, focusGroupsRequest]);
  useEffect(() => {
    if (!revealRequest) return;
    const panel = panelRef.current;
    if (!panel) return;
    // Either the app's own setting (Appearance → Reduced motion) or the operating system's.
    const appReduceMotion = useUIStore.getState().reduceMotion;
    const systemReduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.scrollIntoView?.({ block: 'start', behavior: appReduceMotion || systemReduceMotion ? 'auto' : 'smooth' });
    panel.focus({ preventScroll: true });
  }, [revealRequest]);

  const term = search.trim().toLocaleLowerCase();
  const menuSearchWords = (tab: { id: string }) => {
    const row = (menuRows as unknown as Record<string, Record<string, string> | undefined>)[`registry.${tab.id}.searchWords`];
    return row ? `${row.en || ''} ${row[language] || ''}` : '';
  };
  const setGroupOpen = (groupId: string, open: boolean) => setOpenGroups(previous => {
    const next = new Set(previous);
    if (open) next.add(groupId);
    else next.delete(groupId);
    return next;
  });
  const setMoreOpen = (groupId: string, open: boolean) => setOpenMore(previous => {
    const next = new Set(previous);
    if (open) next.add(groupId);
    else next.delete(groupId);
    return next;
  });

  const groups = SETTINGS_GROUPS.map(group => {
    const title = groupTitles[group.id];
    const about = settingsWords.t(group.aboutKey);
    const tokens = term.split(/\s+/).filter(Boolean);
    const matches = (tab: { id: string; label: Record<string, string> | string; labelEn?: string }) => {
      if (!term) return true;
      const labels = typeof tab.label === 'string' ? tab.label : `${tab.label.en || ''} ${tab.label[language] || ''}`;
      const haystack = `${title} ${about} ${labels} ${tab.id} ${menuSearchWords(tab)}`.toLocaleLowerCase();
      return tokens.every(token => haystack.includes(token));
    };
    if (term) {
      const tabs = [...group.ids, ...group.moreIds].map(findTab).filter((tab): tab is NonNullable<ReturnType<typeof findTab>> => Boolean(tab) && matches(tab as { id: string; label: Record<string, string> | string }));
      return { ...group, title, about, tabs, moreTabs: [] as typeof tabs };
    }
    const tabs = group.ids.map(findTab).filter((tab): tab is NonNullable<ReturnType<typeof findTab>> => Boolean(tab));
    const moreTabs = group.moreIds.map(findTab).filter((tab): tab is NonNullable<ReturnType<typeof findTab>> => Boolean(tab));
    return { ...group, title, about, tabs, moreTabs };
  });
  const searchMatches = groups.reduce((count, group) => count + group.tabs.length, 0);

  const tabButton = (tab: NonNullable<ReturnType<typeof findTab>>, compact = false) => (
    <button
      type="button"
      key={tab.id}
      data-setting-id={tab.id}
      aria-current={activeSubTab === tab.id ? 'page' : undefined}
      onClick={() => chooseSection(tab.id)}
      className={cn(
        'option-state btn-quiet min-h-11 max-w-full justify-start gap-2 rounded-lg px-2.5 text-sm text-start whitespace-normal',
        compact && 'w-full',
        activeSubTab === tab.id ? '' : 'border-transparent text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]',
      )}
    >
      <tab.icon size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 break-words">{(tab.label as Record<string, string>)[language] || tab.label.en}</span>
    </button>
  );

  const groupSection = (
    group: (typeof groups)[number],
    options: { open: boolean; onOpenChange: (open: boolean) => void; compact?: boolean },
  ) => (
    <ExpandableSection
      key={group.id}
      id={`settings-group-${group.id}`}
      dataTestId={`settings-group-${group.id}`}
      open={options.open}
      onOpenChange={options.onOpenChange}
      title={(
        <span className="min-w-0">
          <span className="block">{group.title}</span>
          <span className="mt-0.5 block text-xs font-normal leading-snug text-[var(--muted)]">{group.about}</span>
        </span>
      )}
      bodyClassName="px-2 py-2"
    >
      <div className={cn('grid grid-cols-1 gap-1', !options.compact && 'sm:grid-cols-2')}>
        {group.tabs.map(tab => tabButton(tab, Boolean(options.compact)))}
      </div>
      {group.moreTabs.length > 0 && (
        <ExpandableSection
          className="mt-2"
          dataTestId={`settings-more-${group.id}`}
          open={openMore.has(group.id)}
          onOpenChange={open => setMoreOpen(group.id, open)}
          title={<span className="text-sm font-semibold">{settingsWords.t('settings.more')}</span>}
          bodyClassName="px-1 pb-1 pt-2"
        >
          <div className={cn('grid grid-cols-1 gap-1', !options.compact && 'sm:grid-cols-2')}>
            {group.moreTabs.map(tab => tabButton(tab, Boolean(options.compact)))}
          </div>
        </ExpandableSection>
      )}
    </ExpandableSection>
  );

  return (
    <div className="sentence-case-controls w-full max-w-6xl mx-auto space-y-6 p-4 md:p-6 text-[var(--text)]">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold outline-none">{settingsText('settings.title', 'Settings')}</h1>
          <p className="text-sm text-[var(--muted)]">{settingsText('settings.description', 'Manage your workspace, appearance, backups and integrations.')}</p>
        </div>
        <div className="w-full md:w-72 shrink-0">
          <label htmlFor="settings-search" className="block text-sm font-medium mb-1">{settingsText('settings.searchLabel', 'Search settings')}</label>
          <input id="settings-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={settingsText('settings.searchPlaceholder', 'Find a setting')} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3" />
        </div>
      </header>
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={settingsText('settings.whatBooks', 'settings that read your books')} />

      {term && (
        <nav aria-label={settingsText('settings.sections', 'Settings sections')} className="space-y-3">
          <p role="status" className="text-sm text-[var(--muted)]">{searchMatches ? settingsText('settings.found', '{count} settings found', { count: searchMatches }) : settingsText('settings.noMatch', 'No settings match your search.')} {settingsText('settings.pageStays', 'Your current page stays open.')}</p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {groups.filter(group => group.tabs.length).map(group => (
              <section key={group.id} aria-label={group.title} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3">
                <h2 className="text-sm font-semibold mb-2">{group.title}</h2>
                <div className="flex flex-wrap gap-1">{group.tabs.map(tab => tabButton(tab))}</div>
              </section>
            ))}
          </div>
          <button type="button" onClick={() => setSearch('')} className="btn-quiet underline">{settingsText('settings.clearSearch', 'Clear search')}</button>
        </nav>
      )}

      {!term && !pageOpen && (
        <nav aria-label={settingsText('settings.sections', 'Settings sections')} className="space-y-2">
          {groups.map(group => groupSection(group, {
            compact: true,
            open: openGroups.has(group.id),
            onOpenChange: open => setGroupOpen(group.id, open),
          }))}
        </nav>
      )}

      {pageOpen && (
        <div className={cn('grid grid-cols-1 gap-6', !term && 'lg:grid-cols-[18rem_minmax(0,1fr)]')}>
          {!term && (
            <SettingsSideGroups
              key={activeSubTab}
              groups={groups}
              activeSubTab={activeSubTab}
              renderTab={tabButton}
              label={settingsText('settings.sections', 'Settings sections')}
            />
          )}
          <div className="min-w-0">
            <button
              type="button"
              data-testid="settings-back"
              onClick={backToGroups}
              className="btn-quiet inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-[var(--brass-text)]"
            >
              <ArrowLeft aria-hidden="true" size={16} className="rtl:rotate-180" />
              {settingsWords.t('settings.backToGroups')}
            </button>
            <div
              ref={panelRef}
              id="settings-panel"
              role="region"
              aria-label={settingsText('settings.sectionRegion', '{section} settings', { section: activeTabLabel })}
              tabIndex={-1}
              className="mt-4 space-y-6 scroll-mt-24 outline-none"
            >
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeSubTab}
                  data-settings-section={activeSubTab}
                  initial={{ x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 20 }}
                  className="space-y-10"
                >
                  {ActiveComponent && (
                    <Suspense fallback={<ReportSkeleton rows={10} label={settingsText('settings.loading', 'Loading settings…')} />}>
                      <ViewErrorBoundary viewName={(activeTabDef as typeof activeTabDef & { name?: string })?.label?.en || activeSubTab}>
                        <ActiveComponent />
                      </ViewErrorBoundary>
                    </Suspense>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
