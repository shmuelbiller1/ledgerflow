import React from 'react';
import { LogOut, Command, LayoutGrid, ShieldCheck, Compass, ArrowUpRight, MessageSquare, Download } from 'lucide-react';
import { cn, formatCurrency } from '../../lib/utils';
import { AppTab } from '../../types';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { APP_TABS, isTabVisible } from '../../config/registry';
import { DAILY_TOOL_IDS, DAILY_TOOL_LABELS } from '../../config/businessNavigation';
import AllToolsMenu from './AllToolsMenu';
import { loadDrafts, UNFINISHED_EVENT } from '../../lib/unfinishedWork';
import { stateWord } from '../../lib/stateWord';
import { listFormDrafts } from '../../lib/formDrafts';
import BookmarksGroup from './BookmarksGroup';
import DraftsToReview from './DraftsToReview';
import { createRetryableLazy } from '../../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../ui/LazyOverlayBoundary';

const MostUsedGroup = createRetryableLazy(() => import('./MostUsedGroup'));
const UnfinishedWorkPanel = createRetryableLazy(() => import('./UnfinishedWorkPanel'));
import { isViewOnlyMember } from '../../lib/guestActor';
import WorkspaceSwitcher from './WorkspaceSwitcher';
import ButtonOrderNote from '../ui/ButtonOrderNote';
import { useButtonOrder } from '../../hooks/useButtonOrder';
import { useDragReorder } from '../../hooks/useDragReorder';

import { BRAND_NAME } from '../../config/brand';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { businessKinds } from '../../lib/businessKinds';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
interface SidebarProps {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  onLogout: () => void;
  onLoginPrompt?: () => void;
  projects: import("../../types").Project[];
  onNewProject: () => void;
  workspaces: import("../../types").Workspace[];
  currentWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onNewWorkspace: () => void;
  onAction: (action: string) => void;
}

const SERIES_COLORS = [
  'var(--w-personal)',
  'var(--w-charity)',
  'var(--w-book)',
  'var(--w-estate)'
];

/** The product's own order of the tools Pro mode can recommend; each person may rearrange them. */
const ADVANCED_TOOL_IDS = APP_TABS.filter(tab => tab.isAdvanced).map(tab => tab.id);
/** "cost_of_goods" reads as "Cost of goods" in the sidebar (D-92: names people recognise). */
function accountTypeName(type: string): string {
  const plain = stateWord(type.toLowerCase());
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

const Sidebar = React.memo(({ 
  activeTab, 
  setActiveTab, 
  onLogout, 
  onLoginPrompt,
  workspaces,
  currentWorkspaceId,
  onSelectWorkspace,
  onNewWorkspace,
  onAction 
}: SidebarProps) => {
  const words = useArea(layoutWords);
  const bookCurrency = useBookCurrency();
  const uiStore = useUIStore();
  const { isInstallable, promptInstall } = usePWAInstall();
  const user = useAuthStore(s => s.user);
  const isGuest = useAuthStore(s => s.isGuest);
  useAuthStore(s => s.userProfile);
  const isAdmin = useAuthStore(s => s.isAdmin);
  const viewOnly = useAuthStore(isViewOnlyMember);
  const realProjects = useLedgerStore(s => s.projects);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const accounts = computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;

  const businessType = businessKinds(useAuthStore(s => s.getCurrentWorkspace()));
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const visibility = { isOwner: isAdmin, isProMode: uiStore.isProMode, developerMode: uiStore.developerMode, modules, businessType };
  // Each person can drag these buttons into their own order (kept on this device). The order only
  // sorts: which buttons exist is still decided here, by the same permission and module checks.
  const dailyOrder = useButtonOrder('sidebar.daily', DAILY_TOOL_IDS);
  const recommendedOrder = useButtonOrder('sidebar.recommended', ADVANCED_TOOL_IDS);
  // The sandbox assistant requires a signed-in person; the sample company can still find its sign-in explanation through All tools.
  const dailyTabs = dailyOrder.orderedIds.flatMap(id => { const tab = APP_TABS.find(t => t.id === id); return tab && !(id === 'copilot' && (isGuest || !user || user.isAnonymous)) && isTabVisible(tab, visibility) ? [tab] : []; });
  const recommendations = uiStore.isProMode ? recommendedOrder.orderedIds.flatMap(id => { const tab = APP_TABS.find(t => t.id === id); return tab && isTabVisible(tab, visibility) ? [tab] : []; }) : [];
  const dailyLabel = (id: string) => DAILY_TOOL_LABELS[id]?.[uiStore.language] || DAILY_TOOL_LABELS[id]?.en || id;
  const toolLabel = (id: string) => { const tab = APP_TABS.find(t => t.id === id); return tab?.label[uiStore.language] || tab?.label.en || id; };
  const dailyIds = dailyTabs.map(tab => tab.id);
  const recommendedIds = recommendations.map(tab => tab.id);
  const dailyReorder = useDragReorder({ ids: dailyIds, labelFor: dailyLabel, onMove: dailyOrder.move, onStep: (id, delta) => dailyOrder.step(id, delta, dailyIds) });
  const recommendedReorder = useDragReorder({ ids: recommendedIds, labelFor: toolLabel, onMove: recommendedOrder.move, onStep: (id, delta) => recommendedOrder.step(id, delta, recommendedIds) });
  const [hasUnfinished, setHasUnfinished] = React.useState(false);
  React.useEffect(() => {
    const reload = () => setHasUnfinished(loadDrafts(uid, currentWorkspaceId || 'none').length > 0 || listFormDrafts(user?.uid, currentWorkspaceId).length > 0);
    reload();
    window.addEventListener(UNFINISHED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(UNFINISHED_EVENT, reload); window.removeEventListener('storage', reload); };
  }, [uid, user?.uid, currentWorkspaceId]);

  // D-92: the old "Worlds" box mixed two different things. It now says what it shows —
  // your projects when there are any, otherwise the balance of each account type — and it
  // explains the figure instead of leaving the reader to guess.
  const summary = React.useMemo(() => {
    if (realProjects && realProjects.length > 0) {
      return {
        kind: 'projects' as const,
        title: words('sidebar.projects'),
        hint: words('sidebar.budgetYouSetEachProject'),
        items: realProjects.slice(0, 4).map((project, index) => ({
          id: project.id,
          name: project.name,
          color: (project as typeof project & { color?: string }).color || SERIES_COLORS[index % SERIES_COLORS.length],
          amount: formatCurrency(project.budgetCents || (project as typeof project & { spentCents?: number }).spentCents || 0, bookCurrency),
        })),
      };
    }

    const typeTotals: Record<string, number> = {};
    accounts.forEach(account => {
      const type = account.type.toUpperCase();
      typeTotals[type] = (typeTotals[type] || 0) + Math.abs(account.balanceCents || 0);
    });

    if (Object.keys(typeTotals).length > 0) {
      return {
        kind: 'accountTypes' as const,
        title: words('sidebar.balancesAccountType'),
        hint: words('sidebar.totalEveryAccountEachType'),
        items: Object.entries(typeTotals).slice(0, 4).map(([type, total], index) => ({
          id: type,
          name: accountTypeName(type),
          color: SERIES_COLORS[index % SERIES_COLORS.length],
          amount: formatCurrency(total, bookCurrency),
        })),
      };
    }

    return {
      kind: 'accountTypes' as const,
      title: words('sidebar.balancesAccountType'),
      hint: words('sidebar.totalEveryAccountEachType'),
      items: [{ id: 'main', name: words('sidebar.mainLedger'), color: SERIES_COLORS[0], amount: formatCurrency(0, bookCurrency) }],
    };
  }, [realProjects, accounts, bookCurrency, words]);

  React.useEffect(() => {
    if (!uiStore.isSidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (typeof window !== 'undefined' && window.innerWidth >= 1024) return;
      const state = useUIStore.getState();
      if (state.isCommandPaletteOpen || state.isShortcutOverlayOpen || document.querySelector('[role="dialog"]')) {
        return;
      }
      state.setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uiStore.isSidebarOpen]);

  return (
    <div 
      id="app-sidebar"
      role="navigation"
      aria-label={words('sidebar.mainNavigation')}
      data-mobile-sheet={uiStore.isSidebarOpen ? "open" : "closed"}
      className={cn(
        "bg-[var(--surface)] text-[var(--text)] flex flex-col z-[100] shrink-0 transition-all duration-300",
        "fixed inset-x-0 bottom-0 max-h-[calc(100dvh-1.75rem)] rounded-t-2xl border-t border-[var(--line)] shadow-2xl",
        // beside the page, not over it: a dialog (z-50) covers the menu
        "lg:z-40 lg:sticky lg:top-0 lg:bottom-auto lg:inset-x-auto lg:start-0 lg:h-full lg:max-h-none lg:rounded-none lg:border-t-0 lg:border-e lg:shadow-none",
        uiStore.isSidebarOpen
          ? "w-full lg:w-[240px] translate-y-0 lg:translate-x-0 opacity-100"
          : "hidden border-0 lg:flex lg:border-e lg:w-[70px]"
      )}
    >
      {/* F-19: phone bottom-sheet drag indicator (hidden on desktop rail; span keeps nav > div indices stable) */}
      <span aria-hidden="true" data-testid="mobile-sheet-handle" className="lg:hidden flex justify-center py-1.5 shrink-0">
        <span className="h-1 w-10 rounded-full bg-[var(--line)]" />
      </span>

      {/* Brand & Workspace Switcher */}
      <div className="min-h-14 lg:min-h-16 flex items-center px-4 py-2 shrink-0 border-b border-[var(--line)]">
        {uiStore.isSidebarOpen ? (
          // K-34: type to find a workspace, arrows and Enter, the most recent first
          <WorkspaceSwitcher onSelect={onSelectWorkspace} onNewWorkspace={onNewWorkspace} />
        ) : (
          <div className="flex items-center justify-center w-full">
            <div className="w-8 h-8 rounded-lg bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)] shrink-0 shadow-sm" title={workspaces.find(w => w.id === currentWorkspaceId)?.name || `${BRAND_NAME}`}>
              <Compass aria-hidden="true" size={18} className="animate-spin-slow" />
            </div>
          </div>
        )}
      </div>

      {/* Navigation Groups */}
      <div role="region" aria-label={words('sidebar.mainNavigation')} tabIndex={0} className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-4 mt-1">
         <BookmarksGroup expanded={uiStore.isSidebarOpen} />
         <LazyOverlayBoundary quiet label="Most used"><MostUsedGroup expanded={uiStore.isSidebarOpen} /></LazyOverlayBoundary>
         <nav aria-label={words('sidebar.dailyTools')} className="space-y-1">
           {dailyTabs.map(tab => {
             const Icon = tab.icon;
             const label = dailyLabel(tab.id);
             const isActive = activeTab === tab.id;
             return <button type="button" key={tab.id} aria-label={label} title={label} data-testid={`nav-${tab.id}`} aria-current={isActive ? 'page' : undefined}
               {...dailyReorder.itemProps(tab.id)}
               onClick={() => setActiveTab(tab.id)}
                                className={cn("option-state w-full min-h-11 flex items-center gap-3 px-3 py-2 rounded-lg text-[0.8125rem] font-medium border", isActive ? "" : "text-[var(--muted)] border-transparent hover:bg-[var(--elevated)]")}>
               <Icon aria-hidden="true" size={16} className="shrink-0" />
               {uiStore.isSidebarOpen && <span>{label}</span>}
             </button>;
           })}
         </nav>
         {currentWorkspaceId && user && !isGuest && !user.isAnonymous && !viewOnly && <DraftsToReview key={`${user.uid}:${currentWorkspaceId}`} workspaceId={currentWorkspaceId} uid={user.uid}
           label={toolLabel('sandbox-review')} expanded={uiStore.isSidebarOpen} active={activeTab === 'sandbox-review'} onOpen={() => setActiveTab('sandbox-review')} />}
         <ButtonOrderNote listName={words('sidebar.dailyTools2')} isCustom={dailyOrder.isCustom} onReset={dailyOrder.reset} status={dailyReorder.status} storageError={dailyOrder.storageError} compact={!uiStore.isSidebarOpen} />
         {uiStore.isSidebarOpen && <>
           <label className="flex items-center gap-2 min-h-11 px-2 text-xs"><input type="checkbox" checked={uiStore.isProMode} onChange={event => uiStore.setProMode(event.target.checked)} />{words('sidebar.proMode')}</label>
           {recommendations.length > 0 && <nav aria-label={words('sidebar.recommendedTools')} className="space-y-1">
             <p className="text-xs text-[var(--muted)] px-2">{words('sidebar.moreToolsBusiness')}</p>
             {recommendations.map(tab => {
               const isActive = activeTab === tab.id;
               return <button key={tab.id} type="button" {...recommendedReorder.itemProps(tab.id)}
                                   className={cn("option-state w-full min-h-11 rounded-lg border px-3 text-start text-sm", isActive ? "" : "border-transparent hover:bg-[var(--elevated)]")}
                 onClick={() => setActiveTab(tab.id)} aria-current={isActive ? 'page' : undefined}>{toolLabel(tab.id)}</button>;
             })}
           </nav>}
           {recommendations.length > 0 && <ButtonOrderNote listName={words('sidebar.recommendedTools2')} isCustom={recommendedOrder.isCustom} onReset={recommendedOrder.reset} status={recommendedReorder.status} storageError={recommendedOrder.storageError} />}
           <AllToolsMenu key={`all:${uid}:${currentWorkspaceId}`} onSelect={setActiveTab} activeTab={activeTab} />
           {hasUnfinished && <LazyOverlayBoundary quiet key={`unfinished:${uid}:${currentWorkspaceId}`} label="Unfinished work"><UnfinishedWorkPanel /></LazyOverlayBoundary>}
         </>}
         {!uiStore.isSidebarOpen && <button type="button" aria-label={words('allToolsMenu.showAllTools')} title={words('allToolsMenu.showAllTools')} className="min-h-11 w-full rounded-lg" onClick={() => uiStore.setDesktopSidebarOpen(true)}><LayoutGrid aria-hidden="true" size={16} /></button>}

         {/* D-92: projects or account-type balances, named and explained (the old "Worlds" box) */}
         {uiStore.isSidebarOpen && (
           <div className="pt-2 border-t border-[var(--line)]" data-testid="sidebar-balances">
              <h2 className="font-mono text-xs uppercase tracking-widest text-[var(--faint)] px-2 mb-0.5 font-semibold" title={summary.hint}>
                {summary.title}
              </h2>
              <p className="px-2 mb-2 text-xs leading-snug text-[var(--faint)]">{summary.hint}</p>
              <ul className="space-y-1">
                 {summary.items.map(item => (
                   <li
                     key={item.id || item.name}
                     className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-md text-xs"
                   >
                     <span className="flex min-w-0 items-center gap-2.5">
                        <span className="w-2 h-2 rounded-full shrink-0" aria-hidden="true" style={{ backgroundColor: item.color }} />
                        <span className="truncate text-[var(--text)]" title={item.name}>{item.name}</span>
                     </span>
                     <span className="font-mono text-xs text-[var(--muted)] tabular-nums shrink-0">{item.amount}</span>
                   </li>
                 ))}
              </ul>
              <button
                type="button"
                onClick={() => {
                  if (summary.kind === 'projects') {
                    setActiveTab('projects' as unknown as string);
                  } else {
                    useUIStore.getState().setActiveReportTab('balance-sheet');
                    setActiveTab('reports' as unknown as string);
                  }
                }}
                className="mt-1.5 w-full min-h-11 flex items-center justify-between gap-2 px-3 rounded-md text-xs font-medium text-[var(--muted)] hover:bg-[var(--elevated)] hover:text-[var(--text)] transition-colors"
              >
                <span>{summary.kind === 'projects' ? words('sidebar.openProjects') : words('sidebar.openBalanceSheet')}</span>
                <ArrowUpRight size={13} aria-hidden="true" className="shrink-0 text-[var(--faint)]" />
              </button>
           </div>
         )}
      </div>

      {/* Bottom Actions */}
      <div className="p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] lg:p-3 lg:pb-3 border-t border-[var(--line)] shrink-0 space-y-1 bg-[var(--surface)]">
         <button
            onClick={() => onAction('open-command-palette')}
           className={cn(
             "w-full min-h-11 min-w-11 flex items-center px-3 py-2 rounded-lg text-xs font-medium text-[var(--muted)] hover:bg-[var(--elevated)] hover:text-[var(--text)] transition-all group",
             uiStore.isSidebarOpen ? "justify-between" : "justify-center"
           )}
           title={words('sidebar.searchPagesCtrlK')}
           aria-label={uiStore.isSidebarOpen ? undefined : words('sidebar.searchPages')}
           aria-keyshortcuts="Control+K Meta+K"
         >
           <span className="flex items-center gap-2.5">
             <Command aria-hidden="true" size={16} className="shrink-0 text-[var(--faint)] group-hover:text-[var(--text)] transition-colors" />
             {uiStore.isSidebarOpen && <span>{words('sidebar.searchPages')}</span>}
           </span>
           {uiStore.isSidebarOpen && <kbd aria-hidden="true" className="text-xs font-mono text-[var(--faint)] border border-[var(--line)] rounded px-1">⌘K</kbd>}
         </button>
         <button
           type="button"
           onClick={() => window.dispatchEvent(new window.Event('ledgerflow:feedback'))}
           className={cn(
             "w-full min-h-11 min-w-11 flex items-center px-3 py-2 rounded-lg text-xs font-medium text-[var(--muted)] border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--elevated)] hover:text-[var(--text)] transition-all group",
             uiStore.isSidebarOpen ? "gap-2.5" : "justify-center"
           )}
           title={words('sidebar.sendFeedback')}
           aria-label={uiStore.isSidebarOpen ? undefined : words('sidebar.sendFeedback')}
         >
           <MessageSquare aria-hidden="true" size={16} className="shrink-0 text-[var(--faint)] group-hover:text-[var(--text)] transition-colors" />
           {uiStore.isSidebarOpen && <span>{words('sidebar.sendFeedback')}</span>}
         </button>
         
         {isAdmin && (
           <button
             onClick={() => setActiveTab('system-command-center' as unknown as string)}
             className={cn(
               "flex items-center gap-2.5 px-3 py-2 text-xs font-semibold text-[var(--warn)] bg-[var(--warn)]/10 hover:bg-[var(--warn)]/20 border border-[var(--warn-line)]/30 rounded-lg transition-all w-full group mb-1 shadow-sm cursor-pointer",
               uiStore.isSidebarOpen ? "justify-between" : "justify-center",
               activeTab === 'system-command-center' && "bg-[var(--warn)]/25 border-[var(--warn-line)] text-[var(--warn)]"
             )}
             title={uiStore.isSidebarOpen ? undefined : words('sidebar.adminControlPanel')}
           >
             <div className="flex items-center gap-2.5">
               <ShieldCheck aria-hidden="true" size={16} className="shrink-0 text-[var(--warn)] group-hover:scale-110 transition-transform" />
               {uiStore.isSidebarOpen && <span>{words('sidebar.adminPanel')}</span>}
             </div>
             {uiStore.isSidebarOpen && (
               <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[var(--warn)]/20 text-[var(--warn)] font-bold uppercase tracking-wider">
                 {words('sidebar.admin')}
               </span>
             )}
           </button>
         )}

         {isInstallable && (
           <button
             onClick={promptInstall}
             className={cn(
               "flex items-center gap-2.5 px-3 py-2 text-xs font-semibold text-[var(--pos)] bg-[var(--pos)]/10 hover:bg-[var(--pos)]/20 border border-[var(--pos)]/30/25 rounded-lg transition-all w-full group mb-1 shadow-sm",
               uiStore.isSidebarOpen ? "justify-between" : "justify-center"
             )}
             title={uiStore.isSidebarOpen ? undefined : words('sidebar.installApp')}
            aria-label={words('sidebar.installApp')}>
             <div className="flex items-center gap-2.5">
               <Download aria-hidden="true" size={16} className="shrink-0 text-[var(--pos)] group-hover:scale-110 transition-transform" />
               {uiStore.isSidebarOpen && <span>{words('sidebar.installApp')}</span>}
             </div>
             {uiStore.isSidebarOpen && (
               <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[var(--pos)]/20 text-[var(--pos)] font-medium">
                 {words('sidebar.app')}
               </span>
             )}
           </button>
         )}
         <button
           onClick={user ? onLogout : (onLoginPrompt || onLogout)}
           className={cn(
             "flex min-h-11 items-center gap-2.5 px-3 py-2 text-xs font-medium text-[var(--muted)] hover:text-[var(--neg)] rounded-lg hover:bg-[var(--neg)]/10 transition-all w-full group",
             !uiStore.isSidebarOpen && "justify-center"
           )}
           title={uiStore.isSidebarOpen ? undefined : (user ? words('sidebar.logOut') : words('sidebar.exitGuestSign'))}
          aria-label={user ? words('sidebar.logOut') : words('sidebar.exitGuestSign')}>
           <LogOut aria-hidden="true" size={16} className="shrink-0 text-[var(--faint)] group-hover:text-[var(--neg)] transition-colors" />
           {uiStore.isSidebarOpen && <span>{user ? words('sidebar.logOut') : words('sidebar.exitGuestSign')}</span>}
         </button>
      </div>
    </div>
  );
});

Sidebar.displayName = 'Sidebar';
export default Sidebar;

