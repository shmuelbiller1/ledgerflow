import { useCallback } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { useEntityOperations } from './useEntityOperations';
import { useTransactionActions } from './useTransactionActions';
import { VIEW_COMPONENTS, APP_TABS } from '../config/registry';
import { actionsWords } from '../locales/areas/actions';

export function useCommandDispatcher() {
  const setQuickEntryOpen = useUIStore(state => state.setQuickEntryOpen);
  const setImporterOpen = useUIStore(state => state.setImporterOpen);
  const setCommandPaletteOpen = useUIStore(state => state.setCommandPaletteOpen);
  const setTemplateSelectorOpen = useUIStore(state => state.setTemplateSelectorOpen);
  const setConverterOpen = useUIStore(state => state.setConverterOpen);
  const setGuideOpen = useUIStore(state => state.setGuideOpen);
  const setCommandCenterOpen = useUIStore(state => state.setCommandCenterOpen);
  const setActiveTab = useUIStore(state => state.setActiveTab);
  const setFilterCriteria = useUIStore(state => state.setFilterCriteria);
  const activeTab = useUIStore(state => state.activeTab);
  const { updateEntity } = useEntityOperations();

  const txActions = useTransactionActions();

  type CommandDetails = { entityType: string; id: string; updates: Parameters<typeof updateEntity>[2]; tab: string; channel?: string; subTab?: string; projectId?: string };

  const handleAction = useCallback((action: string, details?: unknown): boolean | void => {
    const actionMap: Record<string, () => boolean | void> = {
      'open-converter': () => setConverterOpen(true),
      'open-health-check': () => useUIStore.getState().setHealthCheckOpen(true),
      'open-guide': () => setGuideOpen(true),
      'open-command-palette': () => setCommandPaletteOpen(true),
      'open-shortcuts': () => useUIStore.getState().setShortcutOverlayOpen(true),
      'quick-entry': () => setQuickEntryOpen(true),
      'new-entry': () => setQuickEntryOpen(true),
      'update': () => { void updateEntity((details as CommandDetails)?.entityType, (details as CommandDetails)?.id, (details as CommandDetails)?.updates); },
      'export': () => {
        const url = new URL(window.location.href);
        url.searchParams.set('exportDialog', '1');
        window.history.replaceState(null, '', url);
        useUIStore.getState().goToPage({ tab: 'settings', sub: 'export' });
        window.dispatchEvent(new Event('ledgerflow:open-export'));
      },
      'reset-workspace': () => { void txActions.handleResetWorkspace(); },
      'select-architecture': () => setTemplateSelectorOpen(true),
      'settings': () => setActiveTab('settings'),
      'reports': () => setActiveTab('reports'),
      'switch-tab': () => {
        const opened = setActiveTab((details as CommandDetails)?.tab);
        if (!opened) return false;
        if ((details as CommandDetails)?.channel) {
           useUIStore.getState().setActiveIntelChannel((details as { channel: string }).channel);
        }
        if ((details as CommandDetails)?.subTab) {
           useUIStore.getState().setActiveSettingsTab((details as { subTab: string }).subTab);
        }
        return true;
      },
      'drill-down': () => {
        setFilterCriteria(details as import("../types").FilterCriteria);
        if (activeTab !== 'intelligence' && activeTab !== 'situation' && activeTab !== 'forecaster') {
          return setActiveTab('transactions');
        }
      },
      'start-reconciliation': () => setActiveTab('reconciliation'),
      'paste-statement': () => setImporterOpen(true),
      'import_bank_csv': () => { void txActions.handleImportTransactions(details as Parameters<typeof txActions.handleImportTransactions>[0]); },
      'open-command-center': () => setCommandCenterOpen(true),
      'toggle-focus-mode': () => useUIStore.getState().toggleFocusMode(),
    };

    if (action.startsWith('select-template:')) {
       // Currently delegated inside App or via specific component. We will handle select template as a specific callback separately or inject it.
      return;
    }

    if (actionMap[action]) {
      return actionMap[action]() !== false;
    } else if (VIEW_COMPONENTS[action] || APP_TABS.some(t => t.id === action)) {
      const opened = setActiveTab(action as unknown as string);
      if (opened && (details as CommandDetails)?.channel) {
        useUIStore.getState().setActiveIntelChannel((details as { channel: string }).channel);
      }
      return opened;
    } else if (action === 'print') {
      window.print();
    } else if (action === 'generate') {
      toast.success(actionsWords.t('useSystemContext.reportUpdatedSuccessfully'));
    } else if (action === 'filter_project') {
      if ((details as CommandDetails)?.projectId) {
        useAuthStore.setState({ currentProjectId: (details as { projectId: string }).projectId });
        toast.info(actionsWords.t('useSystemContext.filteredViewSelectedProject'));
      }
    } else {
      console.warn(`Unmapped command received: ${action}`);
    }
    return true;
  }, [
    setConverterOpen, setGuideOpen, setCommandPaletteOpen,
    setQuickEntryOpen, txActions, setTemplateSelectorOpen,
    setActiveTab, setFilterCriteria, activeTab, setImporterOpen, setCommandCenterOpen, updateEntity,
  ]);

  return { handleAction };
}

