import { useEffect, useState } from 'react';
import { PageHeader } from './ui/PageHeader';
import NeedsAttentionCard from './dashboard/NeedsAttentionCard';
import CloseMonthCard from '../areas/accounting/ui/CloseMonthCard';
import BooksSafeCard from './dashboard/BooksSafeCard';
import InviteAccountantCard from './dashboard/InviteAccountantCard';
import { Plus } from 'lucide-react';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { TaxReserveWidget } from './finance/TaxReserveWidget';
import OnboardingView from './onboarding/OnboardingView';
import FirstHourGuide from './onboarding/FirstHourGuide';
import SetupWizard from './onboarding/SetupWizard';
import { useScreenDataHealth } from '../hooks/useScreenDataHealth';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { LoadingState } from './ui/LoadingState';
import { ScreenDataNotice } from './ui/ScreenDataNotice';
import SavedViewsBar from './ui/SavedViewsBar';
import DashboardWidgets from './dashboard/DashboardWidgets';
import FirstWeekChecklist from './dashboard/FirstWeekChecklist';
import { ConnectAiCard } from '../areas/connect-ai/ui/ConnectAiPrompt';
import ExpandableSection from './ui/ExpandableSection';

import { useShallow } from 'zustand/react/shallow';
import SinceLastVisitCard from './SinceLastVisitCard';
import WhatsNewPanel from './support/WhatsNewPanel';
import { useScreenText } from '../lib/i18n/screenText';
import { DASHBOARD_TEXT } from '../lib/i18n/screens/dashboardText';
import { useCurrentRole } from '../hooks/useCurrentRole';
import { pageAccessWords } from '../locales/areas/page-access';
import { useArea } from '../locales/useArea';

const DASHBOARD_COLLECTIONS = ['accounts', 'transactions', 'invoices', 'bills', 'bankLines'] as const;

export default function Dashboard() {
  const { 
    rawTransactions, 
    accounts
  } = useLedgerStore(useShallow(s => ({
    rawTransactions: s.transactions,
    accounts: s.accounts,
  })));
  const setQuickEntryOpen = useUIStore(s => s.setQuickEntryOpen);
  const dashText = useScreenText(DASHBOARD_TEXT);
  const role = useCurrentRole();
  const accessWords = useArea(pageAccessWords);
  const addEntryRefusal = role === 'viewer' ? accessWords('pageAccess.editRefused') : '';
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspaces = useAuthStore(s => s.workspaces);

  // Setup completion criteria:
  // Brand new workspace has 0 transactions AND 0 accounts.
  const isCompletelyEmpty = rawTransactions.length === 0 && accounts.length === 0;
  // First-run setup (L-19): a signed-in workspace not set up yet and without entries (once its
  // entries have loaded). The wizard stays until finished, even after it posts the first entry.
  const isGuest = useAuthStore(s => s.isGuest);
  const currentUserId = useAuthStore(s => s.user?.uid);
  const transactionsLoaded = useDataNeedsStore(s => Boolean(s.loaded.transactions));
  const accountsLoaded = useDataNeedsStore(s => Boolean(s.loaded.accounts));
  const loadedWorkspaceId = useDataNeedsStore(s => s.loadedWorkspaceId);
  const transactionsFailure = useDataNeedsStore(s => s.failed.transactions);
  const accountsFailure = useDataNeedsStore(s => s.failed.accounts);
  const retryCollection = useDataNeedsStore(s => s.retry);
  const dataHealth = useScreenDataHealth(DASHBOARD_COLLECTIONS);
  const loadFailure = transactionsFailure || accountsFailure;
  const workspaceForSetup = workspaces.find(w => w.id === currentWorkspaceId);
  const needsSetup = !isGuest && Boolean(workspaceForSetup) && !workspaceForSetup?.setupCompletedAt && rawTransactions.length === 0;
  // Setup activity belongs to one workspace. Switching books must not reuse another draft.
  const [setupStartedFor, setSetupStartedFor] = useState<string | null>(null);
  const [setupClosedFor, setSetupClosedFor] = useState<string | null>(null);
  const [checklistVisible, setChecklistVisible] = useState(true);
  const setupStarted = Boolean(currentWorkspaceId && setupStartedFor === currentWorkspaceId);
  const setupClosed = Boolean(currentWorkspaceId && setupClosedFor === currentWorkspaceId);
  const [setupReview, setSetupReview] = useState<{ id: string; workspaceId: string | null } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const id = params.get('setupReview')?.trim();
    return id ? { id, workspaceId: params.get('workspaceId')?.trim() || null } : null;
  });
  const reviewWorkspaceId = setupReview?.workspaceId ?? null;
  const reviewWorkspace = reviewWorkspaceId ? workspaces.find(w => w.id === reviewWorkspaceId) : undefined;
  const reviewUnavailable = Boolean(reviewWorkspaceId && !reviewWorkspace);
  const reviewSwitching = Boolean(reviewWorkspaceId && reviewWorkspace && currentWorkspaceId !== reviewWorkspaceId);
  useEffect(() => {
    if (reviewWorkspaceId && reviewWorkspace && currentWorkspaceId !== reviewWorkspaceId) {
      useAuthStore.getState().setCurrentWorkspaceId(reviewWorkspaceId);
    }
  }, [reviewWorkspaceId, reviewWorkspace, currentWorkspaceId]);
  const closeSetup = () => {
    setSetupReview(null);
    setSetupClosedFor(currentWorkspaceId);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.has('setupReview')) {
        url.searchParams.delete('setupReview');
        url.searchParams.delete('workspaceId');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    }
  };

  // Never interpret a cleared cache or an old workspace's ready flags as a new set of books.
  // Wait for the actual workspace and both core snapshots before choosing the first-run screen.
  if (!isGuest && !setupStarted && (
    !workspaceForSetup || loadedWorkspaceId !== currentWorkspaceId || !transactionsLoaded || !accountsLoaded
  )) {
    return loadFailure && loadedWorkspaceId === currentWorkspaceId
      ? <div role="alert" className="p-8 text-center text-sm text-[var(--text)]">
          <p>{dashText('dashboard.loadFailed', 'Could not load your books. Check your connection, then retry the failed collection.')}</p>
          <button type="button" onClick={() => {
            if (transactionsFailure) retryCollection('transactions');
            if (accountsFailure) retryCollection('accounts');
          }} className="btn-tonal mt-4 min-h-11">{dashText('dashboard.tryAgain', 'Try again')}</button>
        </div>
      : <LoadingState what={dashText('dashboard.whatBooks', 'your books')} rows={12} />;
  }

  if (reviewUnavailable && !setupClosed) {
    return <SetupWizard key={`${currentWorkspaceId}:review-unavailable`} reviewOnly reviewUnavailable onStarted={() => {}} onDone={closeSetup} />;
  }
  if (reviewSwitching && !setupClosed) {
    return <LoadingState what={dashText('dashboard.whatBooks', 'your books')} rows={12} />;
  }
  if ((setupReview || needsSetup || setupStarted) && !setupClosed) {
    return <SetupWizard key={currentWorkspaceId} reviewOnly={Boolean(setupReview)} onStarted={() => setSetupStartedFor(currentWorkspaceId)} onDone={closeSetup} />;
  }

  // Only guest/demo books show the generic welcome screen. Signed-in workspaces use
  // their persisted setupCompletedAt and do not become 'new' when their history is empty.
  if (isGuest && isCompletelyEmpty) {
    return <OnboardingView />;
  }

  return (
    <div className="w-full p-3 sm:p-6 lg:p-8 space-y-3 sm:space-y-6 max-w-[1360px] mx-auto text-[var(--text)]">
      {/* D-85: a short heading, then the numbers a shop owner opens the page for. */}
      <header className="pb-2 sm:pb-4 border-b border-[var(--line)]">
        <PageHeader title={dashText('dashboard.title', 'Dashboard')} description={dashText('dashboard.description', 'Cash, what customers owe you, what you owe, and profit for the selected period.')}>
          <button
            type="button"
            onClick={() => setQuickEntryOpen(true)}
            disabled={role === 'viewer'}
            title={addEntryRefusal || undefined}
            aria-label={addEntryRefusal ? `${dashText('dashboard.addEntry', 'Add Entry')}: ${addEntryRefusal}` : undefined}
            className="btn-tonal min-h-11 disabled:opacity-50"
          >
            <Plus size={15} aria-hidden="true" />
            {dashText('dashboard.addEntry', 'Add Entry')}
          </button>
        </PageHeader>
      </header>

      <ScreenDataNotice
        failedKeys={dataHealth.failedKeys}
        message={dataHealth.message}
        onRetry={dataHealth.retry}
        what={dashText('dashboard.whatOverview', 'your overview')}
      />

      {/* Q-4: what changed since the last release, once per person (signed-in only: a guest has no one to remember) */}
      {!isGuest && <WhatsNewPanel />}
      {/* EASY-4: one setup list. A guest looks at sample books, so there the guide only shows the way around. */}
      {isGuest
        ? <ExpandableSection title={dashText('dashboard.guide.title', 'First-hour bookkeeping guide')}><FirstHourGuide /></ExpandableSection>
        : <FirstWeekChecklist key={`${currentUserId || 'guest'}:${currentWorkspaceId || 'none'}`} onVisibilityChange={setChecklistVisible} />}
      {!isGuest && !checklistVisible && <ConnectAiCard />}
      <DashboardWidgets viewsBar={<SavedViewsBar />}>
        <SinceLastVisitCard />
        <CloseMonthCard />
        <NeedsAttentionCard />
        <BooksSafeCard />
        <InviteAccountantCard />
      </DashboardWidgets>
      <ExpandableSection title={dashText('dashboard.planner.title', 'Live tax and spending planning')}>
        <p className="text-sm text-[var(--muted)] mb-3">{dashText('dashboard.planner.help', 'From today\'s cash, the tax on this year\'s profit and the bills coming up. The dates chosen above do not change it.')}</p>
        <TaxReserveWidget />
      </ExpandableSection>
    </div>
  );
}
