import { useCallback } from 'react';
import { toast } from 'sonner';
import { auth } from '../firebase';
import { signOut } from '../lib/db/auth';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { runCommand, type CommandBody } from '../lib/runCommand';
import { runNamedCommand } from '../lib/commandByName';
import { loadCustomTemplates } from '../lib/customTemplates';
import { localAdd } from '../lib/db/localStore';
import { guestSession } from '../lib/db/guestDatabase';
import { actionsWords } from '../locales/areas/actions';

/** Provides workspace-level system actions including sign-out, template application, and workspace creation. */
export function useSystemActions() {
  const user = useAuthStore(s => s.user);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);

  const handleLoginPrompt = useCallback(() => {
    useAuthStore.getState().setIsGuest(false);
  }, []);

  const handleLogout = useCallback(() => {
    const wasGuest = useAuthStore.getState().isGuest;
    useAuthStore.getState().setIsGuest(false);
    localStorage.removeItem('ledgerflow_use_sandbox_mode');
    localStorage.removeItem('ledgerflow_identity_email');
    localStorage.removeItem('ledgerflow_identity_name');
    // Unsaved financial drafts (invoices, bills, journal entries) must not survive sign-out on a
    // shared device: they live under the DRAFT_PREFIX family (useFormDraft) and belong to the
    // person, not the browser (CodeRabbit #1136 quick win; DEF-082 evidence).
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const draftKey = localStorage.key(i);
      if (draftKey && draftKey.startsWith('lf_form_draft')) localStorage.removeItem(draftKey);
    }

    useAuthStore.getState().setUser(null);
    if (typeof useLedgerStore.getState().resetStore === 'function') {
      useLedgerStore.getState().resetStore();
    } else {
      useLedgerStore.setState({ 
        transactions: [], 
        accounts: [], 
        journalEntries: []
      });
    }
    
    if (!wasGuest) signOut(auth).catch((err) => { console.warn('[useSystemActions] Sign-out warning:', err); });
    toast.success(actionsWords.t('useSystemActions.returnedLoginScreen'));
  }, []);

  // Templates are applied by the server (POST /api/v1/workspaces/:id/apply-template): it writes the
  // accounts and, for built-in templates, the dashboard layout, which users may not write directly.
  const applyTemplate = useCallback(async (body: { templateId?: string; accounts?: unknown[] }) => {
    const data = await runCommand<CommandBody>({ path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId || '')}/apply-template`, method: 'POST', body }) ?? {};
    return data as { created: number; removed: number };
  }, [currentWorkspaceId]);

  const handleApplyAITemplate = useCallback(async (customBlueprint: { chartOfAccounts?: unknown[]; accounts?: unknown[] } | null) => {
    if (!user || !currentWorkspaceId || !customBlueprint) return;
    const loader = toast.loading(actionsWords.t('useSystemActions.applyingGeneratedChartAccounts'));
    try {
      const result = await applyTemplate({ accounts: customBlueprint.chartOfAccounts || customBlueprint.accounts || [] });
      toast.success(actionsWords.t('useSystemActions.chartAccountsAppliedAccountsAdded', { created: result.created }), { id: loader });
      useUIStore.getState().setAIBlueprintOpen(false);
      useUIStore.getState().setTemplateSelectorOpen(false);
      useUIStore.getState().setActiveTab('intelligence');
    } catch (error) {
      toast.error(actionsWords.t('useSystemActions.couldNotApplyChartAccounts', { reason: error instanceof Error ? error.message : String(error) }), { id: loader });
    }
  }, [user, currentWorkspaceId, applyTemplate]);

  const handleSelectTemplate = useCallback(async (templateId: string) => {
    if (!user || !currentWorkspaceId) return;
    // a template the person saved is not on the server's list of ready-made ones: its accounts are sent
    const saved = useLedgerStore.getState().customTemplates.find(template => template.id === templateId);
    let name = saved?.name;
    if (!saved) {
      try {
        const { BUSINESS_TEMPLATES } = await import('../lib/businessTemplates');
        name = BUSINESS_TEMPLATES[templateId]?.name;
      } catch (e) {
        console.error("Template catalog failed to load:", e);
        toast.error(actionsWords.t('useSystemActions.templatesCouldNotLoadCheck'));
        return;
      }
      if (!name) return;
    }
    const shown = name || actionsWords.t('useSystemActions.template');
    const loader = toast.loading(actionsWords.t('useSystemActions.settingUpChartAccounts', { name: shown }));
    try {
      await applyTemplate(saved ? { accounts: saved.accounts } : { templateId });
      useUIStore.getState().setTemplateSelectorOpen(false);
      useUIStore.getState().setActiveTab('ledger');
      toast.success(actionsWords.t('useSystemActions.chartAccountsSet', { name: shown }), { id: loader });
    } catch (e) {
      console.error("Template setup failed:", e);
      toast.error(actionsWords.t('useSystemActions.setupFailed', { reason: e instanceof Error ? e.message : String(e) }), { id: loader });
    }
  }, [user, currentWorkspaceId, applyTemplate]);

  const handleSaveCurrentTemplate = useCallback(async (name: string): Promise<boolean> => {
    if (!user || !currentWorkspaceId) return false;
    try {
      // the accounts are read on the server at the moment of the save, so a tab that has not seen the newest
      // account (or has not seen one archived) cannot capture the wrong chart
      await runNamedCommand('workspace.savetemplate', { name }, { workspaceId: currentWorkspaceId });
    } catch (e) {
      toast.error(actionsWords.t('useSystemActions.snapshotFailed'), { description: e instanceof Error ? e.message : undefined });
      return false;
    }
    toast.success(actionsWords.t('useSystemActions.templateSaved'));
    // the saved one shows in the list at once; when this reading fails it shows after the next sign-in
    await loadCustomTemplates(user.uid, () => useAuthStore.getState().user?.uid === user.uid).catch(e => console.error('Saved templates could not be read again:', e));
    return true;
  }, [user, currentWorkspaceId]);

  /** Opens new books in the currency the person chose. Overview then asks for the kind of business and the accounts. */
  const createWorkspace = useCallback(async (name: string, currency: string): Promise<boolean> => {
    if (!user) return false;
    try {
      // `workspace.create` mints the row and owns what it may contain. The sample company has no workspace on the
      // server, so its own copy is written in the tab.
      const created = guestSession()
        ? { id: await localAdd('workspaces', { uid: user.uid, name, type: 'business', currency, businessType: 'generic', createdAt: new Date().toISOString() }) }
        : (await runNamedCommand<{ workspace: { id: string } }>('workspace.create', { name, businessType: 'generic', currency })).workspace;
      useAuthStore.getState().setCurrentWorkspaceId(created.id);
      useUIStore.getState().setActiveTab('dashboard');
      toast.success(actionsWords.t('useSystemActions.workspaceCreatedPleaseChooseArchitectural', { name }));
      return true;
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error ? actionsWords.t('useSystemActions.failedCreateWorkspace', { reason: e.message }) : actionsWords.t('useSystemActions.failedCreateWorkspace2'));
      return false;
    }
  }, [user]);

  return {
    handleLoginPrompt,
    handleLogout,
    handleApplyAITemplate,
    handleSelectTemplate,
    handleSaveCurrentTemplate,
    createWorkspace
  };
}
