import { useEffect, useState, type ReactNode } from 'react';
import { APP_TABS, isTabVisible } from '../../config/registry';
import { cn } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useButtonOrder } from '../../hooks/useButtonOrder';
import { useDragReorder } from '../../hooks/useDragReorder';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import ButtonOrderNote from '../ui/ButtonOrderNote';
import ExpandableSection from '../ui/ExpandableSection';
import { layoutWords } from '../../locales/areas/layout';
import FeatureSearchResults from './FeatureSearchResults';
import { featureCatalog, featureAreaLabel, areaForPage, featureIdForPage } from '../../lib/featureCatalog';
import { searchFeatures } from '../../lib/featureSearch';
import { featureSearch } from '../../locales/areas/featureSearch';
import { useArea } from '../../locales/useArea';
import { PRIMARY_TOOL_IDS, TOOL_TOPICS, TOPIC_ICONS, topicForTab, topicLabel, type ToolTopic, type ToolTopicId } from '../../ui/toolTopics';

/** The product's own order of every tool; each person may drag the list into their own. */
const ALL_TOOL_IDS = APP_TABS.map(tab => tab.id);
const OPEN_TOPICS_KEY = 'ledgerflow:all-tools-topics:v1';

type Tab = (typeof APP_TABS)[number];

function savedOpenTopics(): Set<ToolTopicId> | null {
  try {
    const raw = localStorage.getItem(OPEN_TOPICS_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const known = new Set(TOOL_TOPICS.map(topic => topic.id));
    return new Set(parsed.filter((id): id is ToolTopicId => typeof id === 'string' && known.has(id as ToolTopicId)));
  } catch {
    return null;
  }
}

function PrimaryToolItems({ tabs, activeTab, onSelect, order, labelOf, language, onStatus }: {
  tabs: Tab[]; activeTab?: string; onSelect: (id: string) => void;
  order: ReturnType<typeof useButtonOrder>; labelOf: (id: string) => string; language: string;
  onStatus: (status: string) => void;
}) {
  const ids = tabs.map(tab => tab.id);
  const reorder = useDragReorder({ ids, labelFor: labelOf, onMove: order.move, onStep: (id, delta) => order.step(id, delta, ids) });
  useEffect(() => { onStatus(reorder.status); }, [reorder.status, onStatus]);
  return <ul data-testid="menu-primary" className="space-y-1">
    {tabs.map(tab => {
      const isActive = activeTab === tab.id;
      const TabIcon = tab.icon;
      return <li key={tab.id}>
        <button type="button" {...reorder.itemProps(tab.id)} data-testid={`nav-${tab.id}`} aria-current={isActive ? 'page' : undefined} title={tab.label[language] || tab.label.en}
          className={cn('option-state w-full min-h-11 flex items-center gap-2.5 rounded-lg border border-transparent px-3 py-2 text-start text-sm focus-visible:outline-2 focus-visible:outline-[var(--focus)]', isActive ? '' : 'hover:bg-[var(--elevated)]')}
          onClick={() => onSelect(tab.id)}>
          {TabIcon && <TabIcon aria-hidden="true" size={16} className="shrink-0 text-[var(--muted)]" />}
          <span className="min-w-0 break-words leading-snug">{tab.label[language] || tab.label.en}</span>
        </button>
      </li>;
    })}
  </ul>;
}

function ToolTopicSection({ topic, tabs, open, onOpenChange, activeTab, onSelect, order, labelOf, language, onStatus }: {
  topic: ToolTopic; tabs: Tab[]; open: boolean; onOpenChange: (open: boolean) => void;
  activeTab?: string; onSelect: (id: string) => void;
  order: ReturnType<typeof useButtonOrder>; labelOf: (id: string) => string; language: string;
  onStatus: (status: string) => void;
}) {
  const ids = tabs.map(tab => tab.id);
  const Icon = TOPIC_ICONS[topic.id];
  const reorder = useDragReorder({
    ids, labelFor: labelOf, onMove: order.move,
    onStep: (id, delta) => order.step(id, delta, ids),
  });
  useEffect(() => { onStatus(reorder.status); }, [reorder.status, onStatus]);
  return <ExpandableSection
    title={<span className="flex min-w-0 items-center gap-2.5"><Icon aria-hidden="true" size={18} className="shrink-0 text-[var(--muted)]" /><span className="min-w-0 break-words leading-snug">{topicLabel(topic.id, language)}</span></span>}
    open={open} onOpenChange={onOpenChange}
    className={cn('overflow-hidden', open ? 'border-[var(--line)] bg-[var(--surface)] shadow-sm' : 'border-transparent bg-transparent')}
    summaryClassName={cn('px-3', open && 'rounded-b-none')}
    bodyClassName="border-t border-[var(--line)] px-0 py-0">
    <ul className="divide-y divide-[var(--line)]">
      {tabs.map(tab => {
        const isActive = activeTab === tab.id;
        const TabIcon = tab.icon;
        return <li key={tab.id}>
          <button type="button" {...reorder.itemProps(tab.id)} data-testid={`nav-${tab.id}`} aria-current={isActive ? 'page' : undefined} title={tab.label[language] || tab.label.en}
            className={cn('option-state w-full min-h-11 flex items-center gap-2.5 rounded-lg border border-transparent px-3 py-2 text-start text-sm focus-visible:outline-2 focus-visible:outline-[var(--focus)]', isActive ? '' : 'hover:bg-[var(--elevated)]')}
            onClick={() => onSelect(tab.id)}>
            {TabIcon && <TabIcon aria-hidden="true" size={16} className="shrink-0 text-[var(--muted)]" />}
            <span className="min-w-0 break-words leading-snug">{tab.label[language] || tab.label.en}</span>
          </button>
        </li>;
      })}
    </ul>
  </ExpandableSection>;
}

/** The one categorized menu. It lists every permitted tool and keeps the person's own order. */
export default function AllToolsMenu({ onSelect, activeTab, topSlot }: { onSelect: (id: string) => void; /** the page that is open, so its button shows it */ activeTab?: string; topSlot?: ReactNode }) {
  const w = useArea(layoutWords);
  const [query, setQuery] = useState('');
  const t = useArea(featureSearch);
  const isOwner = useAuthStore(s => s.isAdmin);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const developerMode = useUIStore(s => s.developerMode);
  const language = useUIStore(s => s.language);
  const role = useCurrentRole();
  // The person's own order (dragging, or Alt+↑/↓) only sorts the list: what is listed is still
  // decided by the permission and module checks and the shared feature search below.
  const order = useButtonOrder('sidebar.all', ALL_TOOL_IDS);
  const activeTopic = topicForTab(activeTab);
  const [openTopics, setOpenTopics] = useState<Set<ToolTopicId>>(() => {
    const saved = savedOpenTopics();
    if (saved) {
      const next = new Set(saved);
      if (activeTopic) next.add(activeTopic);
      return next;
    }
    if (activeTab && (PRIMARY_TOOL_IDS as readonly string[]).includes(activeTab)) return new Set();
    if (!activeTopic) return new Set(TOOL_TOPICS.map(topic => topic.id));
    return new Set([activeTopic]);
  });
  const [openTopicFor, setOpenTopicFor] = useState<ToolTopicId | null>(activeTopic);
  if (activeTopic !== openTopicFor) {
    setOpenTopicFor(activeTopic);
    if (activeTopic && !openTopics.has(activeTopic)) setOpenTopics(new Set(openTopics).add(activeTopic));
  }
  const [orderStatus, setOrderStatus] = useState('');
  const changeTopic = (id: ToolTopicId, open: boolean) => {
    if (!open && id === activeTopic) return;
    setOpenTopics(previous => {
      const next = new Set(previous);
      if (open) next.add(id); else next.delete(id);
      try { localStorage.setItem(OPEN_TOPICS_KEY, JSON.stringify([...next])); } catch { /* ignore storage error: keep the change for this visit */ }
      return next;
    });
  };
  const labelOf = (id: string) => { const tab = APP_TABS.find(tab => tab.id === id); return tab?.label[language] || tab?.label.en || id; };
  const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
  const matchedIds = query.trim()
    ? new Set(searchFeatures(query, catalog.filter(entry => entry.kind === 'page' && entry.availability === 'available'), { language, limit: 200 })
      .map(result => result.entry.page ? featureIdForPage(result.entry.page) : '').filter(Boolean))
    : null;
  const tools = order.orderedIds.flatMap(id => {
    const tab = APP_TABS.find(t => t.id === id);
    if (!tab || !isTabVisible(tab, { isOwner, modules, developerMode, isProMode: false, showAll: true })) return [];
    if (matchedIds && !matchedIds.has(featureIdForPage({ tab: id }))) return [];
    return [tab];
  });
  const primaryTabs = order.orderedIds.flatMap(id => {
    if (!(PRIMARY_TOOL_IDS as readonly string[]).includes(id)) return [];
    const tab = APP_TABS.find(t => t.id === id);
    return tab && isTabVisible(tab, { isOwner, modules, developerMode, isProMode: false, showAll: true }) ? [tab] : [];
  });
  const toolIds = tools.map(tab => tab.id);
  const searchReorder = useDragReorder({ ids: query.trim() ? toolIds : [], labelFor: labelOf, onMove: order.move, onStep: (id, delta) => order.step(id, delta, toolIds) });
  const topicSections = TOOL_TOPICS.flatMap(topic => {
    const tabs = order.orderedIds.flatMap(id => {
      if (!topic.tabs.includes(id)) return [];
      const tab = APP_TABS.find(t => t.id === id);
      if (!tab || !isTabVisible(tab, { isOwner, modules, developerMode, isProMode: false, showAll: true })) return [];
      return [tab];
    });
    return tabs.length ? [{ topic, tabs }] : [];
  });
  const areaHeading = (id: string) => featureAreaLabel(areaForPage({ tab: id }), language);
  const finishSearch = () => {
    setQuery('');
    if (window.innerWidth < 1024) {
      useUIStore.getState().setSidebarOpen(false);
      document.getElementById('main-content')?.focus();
    }
  };
  return <div className="space-y-2">
    <label className="block text-xs px-1">{w('allToolsMenu.findTool')}
      <input type="search" className="input-field mt-1 w-full min-w-0 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('search.placeholder')} />
    </label>
    {topSlot}
    <div role="navigation" aria-label={w('allToolsMenu.allTools')} className="space-y-2">
      {query.trim() ? (
        <div className="space-y-1">
          {tools.map(tab => {
            const isActive = activeTab === tab.id;
            const heading = areaHeading(tab.id);
            const TabIcon = tab.icon;
            return <div key={tab.id}>
              <p className="px-2 pt-2 text-xs font-semibold text-[var(--muted)]">{heading}</p>
              <button type="button" {...searchReorder.itemProps(tab.id)} data-testid={`nav-${tab.id}`} aria-current={isActive ? 'page' : undefined} title={tab.label[language] || tab.label.en}
                className={cn('option-state w-full min-h-11 flex items-center gap-2.5 rounded-lg border border-transparent px-3 py-2 text-start text-sm focus-visible:outline-2 focus-visible:outline-[var(--focus)]', isActive ? '' : 'hover:bg-[var(--elevated)]')}
                onClick={() => onSelect(tab.id)}>
                {TabIcon && <TabIcon aria-hidden="true" size={16} className="shrink-0 text-[var(--muted)]" />}
                <span className="min-w-0 break-words leading-snug">{tab.label[language] || tab.label.en}</span>
              </button>
            </div>;
          })}
        </div>
      ) : <>
        {primaryTabs.length > 0 && <PrimaryToolItems tabs={primaryTabs} activeTab={activeTab} onSelect={onSelect}
          order={order} labelOf={labelOf} language={language} onStatus={setOrderStatus} />}
        {topicSections.map(({ topic, tabs }) =>
          <ToolTopicSection key={topic.id} topic={topic} tabs={tabs} open={openTopics.has(topic.id) || topic.id === activeTopic}
            onOpenChange={open => changeTopic(topic.id, open)} activeTab={activeTab} onSelect={onSelect}
            order={order} labelOf={labelOf} language={language} onStatus={setOrderStatus} />,
        )}
      </>}
    </div>
    <ButtonOrderNote listName={w('allToolsMenu.allTools2')} isCustom={order.isCustom} onReset={order.reset}
      status={query.trim() ? searchReorder.status : orderStatus} storageError={order.storageError} />
    {!tools.length && !query.trim() && <p role="status" className="text-xs px-1">{t('search.noToolsMatched')}</p>}
    {query.trim() && <section aria-label={t('search.group')} className="pt-1">
      <p className="px-2 pb-1 text-xs font-semibold text-[var(--muted)]">{t('search.group')}</p>
      <FeatureSearchResults query={query} language={language} onDone={finishSearch} compact emptyText={t('search.noToolsMatched')} />
    </section>}
  </div>;
}
