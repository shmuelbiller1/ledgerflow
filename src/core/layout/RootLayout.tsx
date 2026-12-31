import PinnedPagesBar from '../../components/layout/PinnedPagesBar';
import Breadcrumbs from '../../components/layout/Breadcrumbs';
import FirstPageHeader from '../../areas/reports/ui/FirstPageHeader';
import { useFirstPageTrialOpen } from '../../areas/reports/ui/useFirstPageTrialOpen';
import ScreenHelpHeader from '../../components/support/ScreenHelpHeader';
import { useMostUsedTracker } from '../../hooks/useMostUsedTracker';
import type { AppTab, FilterCriteria } from '../../types';
import React, { Suspense, useState } from 'react';
import { cn, getLocalDateISO } from '../../lib/utils';
import { createRetryableLazy } from '../../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../../components/ui/LazyOverlayBoundary';

import Sidebar from '../../components/layout/Sidebar';
import Header from '../../components/layout/Header';
import ModuleSubNav from '../../components/layout/ModuleSubNav';
import BottomNav from '../../components/layout/BottomNav';
import MainViewSwitcher from '../../components/layout/MainViewSwitcher';
import CommandPortal from '../../components/layout/CommandPortal';
import StatusBar from '../../components/layout/StatusBar';
import LedgerInterruptOverlay from '../../components/forensics/LedgerInterruptOverlay';
import ProductTour from '../../components/onboarding/tour/ProductTour';

import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';

import ConnectionBanner from '../../components/platform/ConnectionBanner';
import DataStatusBar from '../../components/layout/DataStatusBar';
import MovedBooksBanner from '../../components/layout/MovedBooksBanner';
import PendingDeletionBanner from '../../components/layout/PendingDeletionBanner';
import LedgerBackupReminder from '../../components/platform/LedgerBackupReminder';

import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { useServerOpeningSync } from '../../hooks/useServerOpening';
import { useTransactionActions } from '../../hooks/useTransactionActions';
import { useAIActions } from '../../hooks/useAIActions';

import { useSystemActions } from '../../hooks/useSystemActions';
import { useDialog } from '../../hooks/useDialog';

import { BRAND_NAME } from '../../config/brand';
import { useLayoutSync } from '../../lib/layoutSync';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
const CommandPalette = createRetryableLazy(() => import('../../components/layout/CommandPalette'));
const ShortcutOverlay = createRetryableLazy(() => import('../../components/layout/ShortcutOverlay'));
const DiagnosticConsole = createRetryableLazy(() => import('../../components/intelligence/DiagnosticConsole'));
const NewWorkspaceDialog = createRetryableLazy(() => import('../../components/layout/NewWorkspaceDialog'));
const FloatingAssistant = createRetryableLazy(() => import('../../components/intelligence/FloatingAssistant'));

/** Authenticated and guest workspace shell hosting navigation, views, and global overlays. */
export function RootLayout() {
  const t = useArea(layoutWords);
  const { handleAction } = useCommandDispatcher();
  useMostUsedTracker();
  useServerOpeningSync(); // L-123 step 3b: the server's balances behind computedAccounts
  const txActions = useTransactionActions();
  const ai = useAIActions();
  const { handleLoginPrompt, handleLogout, handleApplyAITemplate, handleSelectTemplate, handleSaveCurrentTemplate, createWorkspace } = useSystemActions();
  const [isNewWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const activeTab = useUIStore(state => state.activeTab);
  const setActiveTab = useUIStore(state => state.setActiveTab);
  const activeReportTab = useUIStore(state => state.activeReportTab);
  const firstPageOpen = useFirstPageTrialOpen();
  const firstPageFocused = firstPageOpen && activeTab === 'reports' && activeReportTab === 'my-pages';
  const [trialMenuOpen, setTrialMenuOpen] = React.useState(false);
  const closeTrialMenu = () => { setTrialMenuOpen(false); useUIStore.getState().setSidebarOpen(false); };
  const trialMenuDialog = useDialog(closeTrialMenu, firstPageFocused && trialMenuOpen);
  
  // #102: every dialog (statement importer, migration, entry tools) starts fresh on a book switch, so
  // rows parsed or read for one workspace can never be imported into another
  const dialogScope = useAuthStore(state => `${state.user?.uid ?? ''}:${state.currentWorkspaceId ?? ''}`);
  const canUseAssistant = useAuthStore(state => !!state.currentWorkspaceId && (state.isGuest ? !state.user : !!state.user && !state.user.isAnonymous && !state.isGuest));
  const workspaces = useAuthStore(state => state.workspaces);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  // the screen setup (button order, columns, bookmarks…) follows the person across sign-outs and devices
  useLayoutSync(useAuthStore(state => (state.user && !state.user.isAnonymous && !state.user.isGuest ? state.user.uid : null)));
  const projects = useLedgerStore(state => state.projects);

  const isSidebarOpen = useUIStore(state => state.isSidebarOpen);
  const toggleSidebar = useUIStore(state => state.toggleSidebar);
  const navigateFromSidebar = (tab: AppTab) => {
    if (firstPageFocused) {
      setTrialMenuOpen(false);
      useUIStore.getState().setSidebarOpen(false);
    }
    setActiveTab(tab);
    if (window.innerWidth < 1024) {
      useUIStore.getState().setSidebarOpen(false);
      // The selected button disappears on phones. Resume keyboard navigation on the page it opened.
      document.getElementById('main-content')?.focus();
    }
  };
  const isFocusMode = useUIStore(state => state.isFocusMode);

  // Modal States
  const isCommandPaletteOpen = useUIStore(state => state.isCommandPaletteOpen);
  const setCommandPaletteOpen = useUIStore(state => state.setCommandPaletteOpen);
  
  const isShortcutOverlayOpen = useUIStore(state => state.isShortcutOverlayOpen);
  const setShortcutOverlayOpen = useUIStore(state => state.setShortcutOverlayOpen);
  

  const isDiagnosticConsoleOpen = useUIStore(state => state.isDiagnosticConsoleOpen);
  const setDiagnosticConsoleOpen = useUIStore(state => state.setDiagnosticConsoleOpen);


  const modals = {
    commandPalette: useUIStore(state => state.isCommandPaletteOpen),
    quickEntry: useUIStore(state => state.isQuickEntryOpen),
    importer: useUIStore(state => state.isImporterOpen),
    qboMigration: useUIStore(state => state.isQBOMigrationOpen),
    template: useUIStore(state => state.isTemplateSelectorOpen),
    aiBlueprint: useUIStore(state => state.isAIBlueprintOpen),
    commandCenter: useUIStore(state => state.isCommandCenterOpen),
    converter: useUIStore(state => state.isConverterOpen),
    healthCheck: useUIStore(state => state.isHealthCheckOpen),
    entanglement: useUIStore(state => state.isEntanglementOpen),
  };

  const handlers = {
    closeCommandPalette: () => useUIStore.getState().setCommandPaletteOpen(false),
    closeQuickEntry: () => useUIStore.getState().setQuickEntryOpen(false),
    closeImporter: () => useUIStore.getState().setImporterOpen(false),
    closeQBOMigration: () => (useUIStore.getState() as ReturnType<typeof useUIStore.getState> & { setQBOMigrationOpen(value: boolean): void }).setQBOMigrationOpen(false),
    closeTemplate: () => useUIStore.getState().setTemplateSelectorOpen(false),
    closeAIBlueprint: () => useUIStore.getState().setAIBlueprintOpen(false),
    closeCommandCenter: () => useUIStore.getState().setCommandCenterOpen(false),
    closeConverter: () => useUIStore.getState().setConverterOpen(false),
    closeHealthCheck: () => useUIStore.getState().setHealthCheckOpen(false),
    closeEntanglement: () => useUIStore.getState().setEntanglementOpen(false),
    handleAction,
    txActions,
    handleQuickAdd: txActions?.handleQuickAdd,
    handleImportTransactions: txActions?.handleImportTransactions,
    handleOpenAIBlueprint: () => {
      useUIStore.getState().setTemplateSelectorOpen(false);
      useUIStore.getState().setAIBlueprintOpen(true);
    },
    handleAIQuery: async (q: string) => {
      if (ai?.handleAIQuery) return await ai.handleAIQuery(q);
      return { response: t('rootLayout.analyzedQuery', { q }) };
    },
    handleFilter: (filter: FilterCriteria) => {
      useUIStore.getState().setFilterCriteria(filter);
      useUIStore.getState().setActiveTab('transactions' as unknown as string);
      useUIStore.getState().setCommandCenterOpen(false);
    },
    handleSelectTemplate,
    handleSaveCurrentTemplate,
    handleApplyAITemplate
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {/* E-29: keyboard users skip the navigation */}
      {/* the address hash picks the screen, so this moves focus instead of changing the hash */}
      <a href="#main-content" onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus(); }} className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-[1000] focus:inline-flex focus:min-h-11 focus:items-center focus:px-3 focus:rounded-lg focus:border focus:border-[var(--line)] focus:bg-[var(--surface)] focus:text-[var(--text)] focus:shadow-lg">
        {t('rootLayout.skipContent')}
      </a>
      <div className="flex-1 flex overflow-hidden relative">
        {/* Mobile/Tablet Backdrop Dimmer */}
        {isSidebarOpen && !isFocusMode && (
          <div role="presentation" aria-hidden="true" 
            className="lg:hidden fixed inset-0 bg-[var(--contrast-bg)]/30 backdrop-blur-sm z-[95] transition-opacity duration-300 animate-fade-in"
            onClick={toggleSidebar}
          />
        )}

      {!firstPageFocused && <Sidebar 
        activeTab={activeTab} 
        setActiveTab={navigateFromSidebar}
        onLogout={handleLogout}
        onLoginPrompt={handleLoginPrompt}
        workspaces={workspaces}
        currentWorkspaceId={currentWorkspaceId}
        onSelectWorkspace={(id) => useAuthStore.getState().setCurrentWorkspaceId(id)}
        onNewWorkspace={() => setNewWorkspaceOpen(true)}
        projects={projects}
        onNewProject={() => setActiveTab('projects' as unknown as string)}
        onAction={handleAction}
      />}

      <main className={cn(
        "flex-1 flex flex-col overflow-hidden relative transition-all duration-300 bg-[var(--ink)] text-[var(--text)]",
        firstPageFocused ? "pb-0" : "pb-[calc(64px+env(safe-area-inset-bottom))] lg:pb-0" // Reserve the phone bar and the device safe area
      )}>
        <ConnectionBanner />
        {!firstPageFocused && <LedgerBackupReminder />}
        <PendingDeletionBanner />
        <MovedBooksBanner />
        <DataStatusBar />
        {firstPageFocused
          ? <FirstPageHeader onHelp={() => setTrialMenuOpen(false)} onMenu={() => { useUIStore.getState().setSidebarOpen(true); setTrialMenuOpen(true); }} />
          : !isFocusMode && <Header onLogout={handleLogout} onLoginPrompt={handleLoginPrompt} />}
        {!firstPageFocused && !isFocusMode && (
          <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-[var(--line)] bg-[var(--surface)] px-2 lg:px-4">
            <Breadcrumbs />
            <div className="ms-auto shrink-0">
              <ScreenHelpHeader activeTab={activeTab as string} />
            </div>
          </div>
        )}
        {/* Focus mode hides the header rows but keeps contextual Help reachable. */}
        {!firstPageFocused && isFocusMode && (
          <div className="flex min-h-11 shrink-0 items-center justify-end border-b border-[var(--line)] bg-[var(--surface)] px-2 lg:px-4">
            <ScreenHelpHeader activeTab={activeTab as string} />
          </div>
        )}
        {!firstPageFocused && !isFocusMode && <PinnedPagesBar />}
        {!firstPageFocused && !isFocusMode && <ModuleSubNav activeTab={activeTab as unknown as string} onTabChange={setActiveTab as unknown as (tabId: string) => void} />}
        
        {/* Main Content Area */}
        <div id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto overflow-x-hidden relative custom-scrollbar focus:outline-none">
          {/* A-17: printed at the top of every page of a printout (hidden on screen) */}
          <div className="print-only-title px-2 pb-2 text-sm font-semibold border-b border-[var(--line)] mb-3" aria-hidden="true">
            {workspaces.find(w => w.id === currentWorkspaceId)?.name || `${BRAND_NAME}`} · {getLocalDateISO()}
          </div>
          <MainViewSwitcher activeTab={activeTab as unknown as string} />
        </div>

      </main>

      </div>
      
      {/* Non-modal: keeps the current page mounted while the person asks for help. */}
      {canUseAssistant && !firstPageFocused && <LazyOverlayBoundary key={dialogScope} label={t('rootLayout.askFlo')}><FloatingAssistant /></LazyOverlayBoundary>}
      {/* In the trial first page, Menu opens the same navigation in a sheet over the one slim header. */}
      {firstPageFocused && trialMenuOpen && (
        <div {...trialMenuDialog.dialogProps} className="fixed inset-0 z-[120]">
          <h2 id={trialMenuDialog.titleId} className="sr-only">{t('sidebar.mainNavigation')}</h2>
          <div role="presentation" aria-hidden="true" className="absolute inset-0 bg-[var(--contrast-bg)]/30 backdrop-blur-sm" onClick={closeTrialMenu} />
          <div className="absolute inset-y-0 start-0 w-[260px] max-w-[85vw] shadow-2xl">
            <button
              type="button"
              aria-label={t('header.closeMenu')}
              onClick={closeTrialMenu}
              className="fixed top-9 end-3 lg:absolute lg:top-2 lg:end-2 z-[130] inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] shadow-lg"
            >
              <span aria-hidden="true" className="text-xl leading-none">×</span>
            </button>
            <Sidebar
              activeTab={activeTab}
              setActiveTab={navigateFromSidebar}
              onLogout={handleLogout}
              onLoginPrompt={handleLoginPrompt}
              workspaces={workspaces}
              currentWorkspaceId={currentWorkspaceId}
              onSelectWorkspace={(id) => useAuthStore.getState().setCurrentWorkspaceId(id)}
              onNewWorkspace={() => setNewWorkspaceOpen(true)}
              projects={projects}
              onNewProject={() => setActiveTab('projects' as unknown as string)}
              onAction={handleAction}
            />
          </div>
        </div>
      )}
      {/* Overlays & Global Components */}
      {!firstPageFocused && <BottomNav activeTab={activeTab as unknown as string} onTabChange={setActiveTab as unknown as (tabId: string) => void} />}
      {isCommandPaletteOpen && (
        <LazyOverlayBoundary
          label={t('commandPalette.commandPalette')}
          onDismiss={() => setCommandPaletteOpen(false)}
          onRetry={() => setCommandPaletteOpen(true)}
        >
          <CommandPalette isOpen={isCommandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} onAction={handleAction} />
        </LazyOverlayBoundary>
      )}
      <Suspense fallback={null}>
        <CommandPortal key={dialogScope} modals={modals} handlers={handlers as unknown as React.ComponentProps<typeof CommandPortal>['handlers']} />
      </Suspense>
      {isNewWorkspaceOpen && (
        <LazyOverlayBoundary label={t('newWorkspace.title')} onDismiss={() => setNewWorkspaceOpen(false)} onRetry={() => setNewWorkspaceOpen(true)}>
          <NewWorkspaceDialog onClose={() => setNewWorkspaceOpen(false)} onCreate={createWorkspace} />
        </LazyOverlayBoundary>
      )}
      {isShortcutOverlayOpen && (
        <LazyOverlayBoundary
          label={t('shortcutOverlay.keyboardShortcuts')}
          onDismiss={() => setShortcutOverlayOpen(false)}
          onRetry={() => setShortcutOverlayOpen(true)}
        >
          <ShortcutOverlay isOpen={isShortcutOverlayOpen} onClose={() => setShortcutOverlayOpen(false)} />
        </LazyOverlayBoundary>
      )}
      {isDiagnosticConsoleOpen && (
        <LazyOverlayBoundary
          label={t('rootLayout.diagnosticConsole')}
          onDismiss={() => setDiagnosticConsoleOpen(false)}
          onRetry={() => setDiagnosticConsoleOpen(true)}
        >
          <DiagnosticConsole isOpen={isDiagnosticConsoleOpen} onClose={() => setDiagnosticConsoleOpen(false)} />
        </LazyOverlayBoundary>
      )}

      <Suspense fallback={null}><LedgerInterruptOverlay /></Suspense>
      <ProductTour />
      {!firstPageFocused && <StatusBar />}
    </div>
  );
}
