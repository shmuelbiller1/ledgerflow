import ReportSkeleton from '../reporting/ReportSkeleton';
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../../lib/utils';
import { SETTINGS_TABS_REGISTRY, SETTINGS_COMPONENTS } from '../../config/registry';
import { useUIStore } from '../../stores/useUIStore';
import { ViewErrorBoundary } from '../common/ViewErrorBoundary';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenText } from '../../lib/i18n/screenText';
import { SETTINGS_TEXT } from '../../lib/i18n/screens/settingsText';
import { settingsWords } from '../../locales/areas/settings';
import { menuRows } from '../../locales/both/menu';

const SETTINGS_GROUPS = [
  { get name() { return settingsWords.t('settings.workspace'); }, ids: ['appearance', 'team', 'security', 'connect-ai', 'billing', 'modules', 'groups', 'shortcuts'] },
  { get name() { return settingsWords.t('settings.accounting'); }, ids: ['defaults', 'tax-profiles', 'facts', 'entity-profiles', 'currencies', 'dimensions', 'tags', 'split-rules'] },
  { get name() { return settingsWords.t('settings.documentsSales'); }, ids: ['online-payments', 'templates', 'branding', 'branding-profiles', 'numbering', 'price-lists', 'price-list-import', 'custom-fields', 'sales-reps', 'stages'] },
  { get name() { return settingsWords.t('settings.automation'); }, ids: ['rules', 'rule', 'emails', 'schedule', 'incoming-events', 'scheduled-reports', 'alerts'] },
  { get name() { return settingsWords.t('settings.dataDeveloper'); }, ids: ['import', 'export', 'developer'] },
];

export default function Settings() {
  const [search, setSearch] = useState('');
  // A-235: several settings (defaults, numbering, tax profiles) read the chart of accounts
  const dataHealth = useScreenDataHealth(['accounts']);
  const language = useUIStore(state => state.language);
  const settingsText = useScreenText(SETTINGS_TEXT);
  const groupTitles: Record<string, string> = {
    Workspace: settingsText('settings.group.workspace', 'Workspace'),
    Accounting: settingsText('settings.group.accounting', 'Accounting'),
    'Documents & sales': settingsText('settings.group.documents', 'Documents & sales'),
    Automation: settingsText('settings.group.automation', 'Automation'),
    'Data & developer': settingsText('settings.group.data', 'Data & developer'),
  };
  const activeSubTab = useUIStore(state => state.activeSettingsTab || 'appearance');
  const setActiveSubTab = useUIStore(state => state.setActiveSettingsTab);

  const activeTabDef = SETTINGS_TABS_REGISTRY.find(t => t.id === activeSubTab);
  const ActiveComponent = activeTabDef ? SETTINGS_COMPONENTS[activeTabDef.componentName] : null;
  const activeTabLabel = activeTabDef ? (((activeTabDef.label as Record<string, string>)[language]) || activeTabDef.label.en) : settingsText('settings.title', 'Settings');

  // A section chosen from the shortcut grid is scrolled to and focused, so the buttons are not a
  // no-op when the panel is below the fold (#274). Opening Settings, restoring a saved section or
  // switching workspace changes `activeSubTab` without a request, and then the page stays put.
  const panelRef = useRef<HTMLDivElement>(null);
  const [revealRequest, setRevealRequest] = useState(0);
  const chooseSection = (tabId: string) => {
    setActiveSubTab(tabId);
    setRevealRequest(request => request + 1);
  };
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
  const groups = SETTINGS_GROUPS.map(group => ({ ...group, title: groupTitles[group.name] ?? group.name, tabs: SETTINGS_TABS_REGISTRY.filter(tab => group.ids.includes(tab.id) && (!term || `${group.name} ${groupTitles[group.name] ?? ''} ${tab.label.en} ${(tab.label as Record<string, string>)[language]} ${tab.id} ${menuSearchWords(tab)}`.toLocaleLowerCase().includes(term))) }));
  const matchCount = groups.reduce((count, group) => count + group.tabs.length, 0);

  return (
    <div className="sentence-case-controls w-full max-w-6xl mx-auto space-y-6 p-4 md:p-6 text-[var(--text)]">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{settingsText('settings.title', 'Settings')}</h1>
          <p className="text-sm text-[var(--muted)]">{settingsText('settings.description', 'Manage your workspace, appearance, backups and integrations.')}</p>
        </div>
        <div className="w-full md:w-72 shrink-0">
          <label htmlFor="settings-search" className="block text-sm font-medium mb-1">{settingsText('settings.searchLabel', 'Search settings')}</label>
          <input id="settings-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={settingsText('settings.searchPlaceholder', 'Find a setting')} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3" />
        </div>
      </header>
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={settingsText('settings.whatBooks', 'settings that read your books')} />
      <nav aria-label={settingsText('settings.sections', 'Settings sections')} className="space-y-3">
        {term && <p role="status" className="text-sm text-[var(--muted)]">{matchCount ? settingsText('settings.found', '{count} settings found', { count: matchCount }) : settingsText('settings.noMatch', 'No settings match your search.')} {settingsText('settings.pageStays', 'Your current page stays open.')}</p>}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {groups.filter(group => group.tabs.length).map(group => <section key={group.name} aria-label={group.title} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3">
            <h2 className="text-sm font-semibold mb-2">{group.title}</h2>
            <div className="flex flex-wrap gap-1">
              {group.tabs.map(tab => <button type="button" key={tab.id} aria-current={activeSubTab === tab.id ? 'page' : undefined} onClick={() => chooseSection(tab.id)} className={cn('option-state btn-quiet max-w-full justify-start px-3 text-sm text-start whitespace-normal', activeSubTab === tab.id ? '' : 'border-transparent text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]')}>
                <tab.icon size={16} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 break-words">{(tab.label as Record<string, string>)[language] || tab.label.en}</span>
              </button>)}
            </div>
          </section>)}
        </div>
        {term && <button type="button" onClick={() => setSearch('')} className="btn-quiet underline">{settingsText('settings.clearSearch', 'Clear search')}</button>}
      </nav>

      <div className="grid grid-cols-1 gap-6">
        <div
          ref={panelRef}
          id="settings-panel"
          role="region"
          aria-label={settingsText('settings.sectionRegion', '{section} settings', { section: activeTabLabel })}
          tabIndex={-1}
          className="space-y-6 scroll-mt-24 outline-none"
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
  );
}
