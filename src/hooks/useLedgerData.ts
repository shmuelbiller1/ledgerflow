import { useEffect, useRef } from 'react';
import { 
  collection, 
  query, 
  where, 
  onSnapshot, 
  doc, 
  limit,
  orderBy,
  getDocs
} from '../lib/db/firestore';
import { db } from '../firebase';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import type { Transaction, ChartAccount, RecurringTransaction, Workspace, UserProfile, DimensionNode } from '../types';
import { Scenario, useScenarioStore } from '../lib/scenarioStore';
import { startGuestDatabase, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { notifyGuestSetupError } from '../lib/guestSessionLifecycle';
import { migrateWorkspaceDimensionNodesToCollection } from '../lib/migrations/dimensionNodesMigration';

import { handleFirestoreError, OperationType } from '../lib/firebaseUtils';

import { safeAsync } from "../lib/utils";
import { useDataNeedsStore } from "../stores/useDataNeedsStore";
import { useUIStore } from "../stores/useUIStore";
import { LEDGER_COLLECTIONS, closedThroughFrom, entryListPartial, keysToStart } from "../lib/ledgerCollections";
import type { LedgerCollectionSpec, LedgerKey } from "../lib/ledgerCollections";
import { effectiveLockDate } from '../lib/periodLock';
import { isWorkspaceMember as isStoredWorkspaceMember, type WorkspaceMembership } from '../areas/platform/domain/workspaceMembership';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { runCommand, type CommandBody } from '../lib/runCommand';
import { runNamedCommand } from '../lib/commandByName';
import { loadCustomTemplates } from '../lib/customTemplates';
import { isViewOnlyMember } from '../lib/guestActor';
import { startupWords } from '../locales/areas/startup';
import { UNNAMED_BOOKS_CURRENCY } from '../lib/currencyMinorUnits';

type LedgerState = ReturnType<typeof useLedgerStore.getState>;
type AnalyticalPattern = LedgerState['analyticalPatternCache'][string];

/** Subscribes to workspace metadata, user profile, and on-demand ledger collections for the active session. */
/** Owner, a listed member/legacy role, or an explicit additional owner. */
export function isWorkspaceMember(w: WorkspaceMembership, uid: string): boolean {
  return isStoredWorkspaceMember(w, uid);
}

export function useLedgerData() {
  const user = useAuthStore(s => s.user);
  const userUid = user?.uid;
  const isGuest = useAuthStore(s => s.isGuest);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const setCurrentWorkspaceId = useAuthStore(s => s.setCurrentWorkspaceId);
  const setUserProfile = useAuthStore(s => s.setUserProfile);

  useEffect(() => {
    useDataNeedsStore.setState({ loaderActive: true });
    return () => { useDataNeedsStore.setState({ loaderActive: false }); };
  }, []);
  
  // The sample has its own local transport and no authenticated identity/subscriptions.
  useEffect(() => {
    if (user || !isGuest) return;
    startGuestDatabase();
    if (currentWorkspaceId !== SAMPLE_WORKSPACE_ID) {
      setCurrentWorkspaceId(SAMPLE_WORKSPACE_ID);
      return;
    }
    useDataNeedsStore.getState().resetLoaded(SAMPLE_WORKSPACE_ID);
    // The sample company's data (a whole business year) loads only when the sample is opened, not at every
    // start (the startup file has a size budget, src/tests/stage6-footprint-optimization.test.ts).
    let closed = false;
    let stop: (() => void) | undefined;
    void import('../lib/guestCompany').then(({ loadGuestCompany, subscribeGuestCompany }) => {
      if (closed) return;
      // Subscribe before loading: if initialization fails, the visible Retry path can recover and
      // later sample writes still refresh the same store snapshots.
      stop = subscribeGuestCompany();
      loadGuestCompany();
    }).catch((error: unknown) => { if (!closed) notifyGuestSetupError(error); });
    return () => { closed = true; stop?.(); };
  }, [user, isGuest, currentWorkspaceId, setCurrentWorkspaceId]);


  const userEmail = user?.email || '';

  // 1. Workspaces
  useEffect(() => {
    if (!userUid) return;
    // Books the user owns AND books they were invited into (roles / admins). The database's row rules
    // already limit what can be read; the old `uid == me` filter dropped every invited book, so opening one
    // bounced the user back to their own book on the next update (the screen emptied and redrew).
    const q = query(collection(db, 'workspaces'));
    return onSnapshot(q, async (snapshot) => {
      const fetched = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Workspace)).filter(w => isWorkspaceMember(w, userUid));
      setWorkspaces(fetched);

      if (fetched.length === 0) {
        // Create Default Workspace
        const defaultWorkspace: Partial<Workspace> = {
          uid: userUid,
          name: 'Personal Workspace',
          businessType: 'personal',
          createdAt: new Date().toISOString(),
          currency: 'USD'
        };
        // One workspace, whichever tab opened first: the personal workspace is one fixed row per person, so the
        // second tab's command reads the row the first one wrote and answers with it. A deleted workspace is
        // created again, because the answer is the row and not a replay of an earlier request.
        await safeAsync(
          runNamedCommand('workspace.create', {
            name: defaultWorkspace.name,
            businessType: defaultWorkspace.businessType,
            currency: defaultWorkspace.currency,
            personal: true,
          }),
          OperationType.CREATE,
          'workspaces',
          { userId: userUid }
        );
      } else {
        // Validation: Ensure current selection is still valid without tearing down channel on switch
        const selectedWorkspaceId = useAuthStore.getState().currentWorkspaceId;
        const isCurrentValid = fetched.some(w => w.id === selectedWorkspaceId);
        if (!selectedWorkspaceId || !isCurrentValid) {
          setCurrentWorkspaceId(fetched[0].id);
        }
      }
    }, (err) => handleFirestoreError(err, OperationType.LIST, 'workspaces'));
  }, [userUid, setCurrentWorkspaceId, setWorkspaces]);

  // 2. User Profile
  useEffect(() => {
    if (!userUid) return;
    let signedIn = false;
    return onSnapshot(doc(db, 'users', userUid), async (snap) => {
      const first = !signedIn;
      signedIn = true;
      if (snap.exists()) {
        const data = snap.data() as UserProfile;
        setUserProfile(data);
        // Once per visit: access that waited for this address becomes this person's, also when the profile was
        // there before (the address changed, or the first try did not finish). Not reaching it loses nothing.
        if (first) await runNamedCommand('user.provision', {}).catch((err: unknown) => console.warn('Sign-in check not finished', err));
      } else {
        // The command returns the row it kept: an existing profile is never overwritten, and the screen shows
        // the stored one rather than the one this tab guessed.
        const [provisioned] = await safeAsync(
          runNamedCommand<{ profile: UserProfile }>('user.provision', {}),
          OperationType.CREATE,
          `users/${userUid}`
        );
        if (provisioned) setUserProfile(provisioned.profile);
      }
    }, (err) => handleFirestoreError(err, OperationType.GET, `users/${userUid}`));
  }, [userUid, userEmail, setUserProfile]);

  // Sync workspace-level settings (currency, lockDate, and matchingThreshold) to the ledger store
  const workspaces = useAuthStore(state => state.workspaces);
  const baseCurrency = useLedgerStore(state => state.baseCurrency);
  const lockDate = useLedgerStore(state => state.lockDate);
  const matchingThreshold = useLedgerStore(state => state.matchingThreshold);
  const setBaseCurrency = useLedgerStore(state => state.setBaseCurrency);
  const setLockDate = useLedgerStore(state => state.setLockDate);
  const setLockException = useLedgerStore(state => state.setLockException);
  const setMatchingThreshold = useLedgerStore(state => state.setMatchingThreshold);

  useEffect(() => {
    const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
    if (currentWorkspace) {
      const targetCurrency = currentWorkspace.currency || UNNAMED_BOOKS_CURRENCY; // never the books that were open before
      // Closed through this date for this user (soft close applies to bookkeepers only)
      const targetLockDate = effectiveLockDate(currentWorkspace, user?.uid || '');
      setLockException(currentWorkspace.lockException || null);
      const targetThreshold = typeof currentWorkspace.matchingThreshold === 'number' ? currentWorkspace.matchingThreshold : 0.85;
      if (baseCurrency !== targetCurrency) {
        setBaseCurrency(targetCurrency);
      }
      if (lockDate !== targetLockDate) {
        setLockDate(targetLockDate);
      }
      if (matchingThreshold !== targetThreshold) {
        setMatchingThreshold(targetThreshold);
      }
    }
  }, [currentWorkspaceId, workspaces, user?.uid, baseCurrency, lockDate, matchingThreshold, setBaseCurrency, setLockDate, setLockException, setMatchingThreshold]);

  // Main Entities (Workspace Scoped)
  useEffect(() => {
    if (!userUid || !currentWorkspaceId) return;

    // Workspace open (server-authoritative: writes loginAudits workspace_opened and workspace auditLogs WORKSPACE_OPENED)
    const sessionLoginKey = `workspace_opened_${currentWorkspaceId}_${userUid}`;
    if (!sessionStorage.getItem(sessionLoginKey)) {
      sessionStorage.setItem(sessionLoginKey, 'true');
      // fire and forget: an audit line that cannot be written must never hold up the screen
      void runCommand({ path: '/api/v1/auth/audit', method: 'POST', body: { event: 'workspace_opened', workspaceId: currentWorkspaceId } })
        .catch(err => console.error('Failed to write workspace open audit:', err));
    }

    // Clear data immediately to prevent ghosting between workspaces
    useDataNeedsStore.getState().resetLoaded(currentWorkspaceId);
    useUIStore.getState().loadHiddenTabs(currentWorkspaceId);
    useLedgerStore.setState({
      ...Object.fromEntries(Object.keys(LEDGER_COLLECTIONS).filter(k => k !== 'scenarios').map(k => [k, []])),
      truncatedCollections: {},
      isDataTruncated: false,
      runningBalances: {
        totalIncome: 0,
        totalExpense: 0,
        totalBalance: 0,
        categoryMetrics: {}
      }
    });

    // Reference lists read once per workspace
    const filter = [where('workspaceId', '==', currentWorkspaceId)];
    // #100: a read started for one workspace never fills the store after the user switched books
    let cancelled = false;
    const stillHere = () => !cancelled && useAuthStore.getState().currentWorkspaceId === currentWorkspaceId && useAuthStore.getState().user?.uid === userUid;
    let nodesSettled = false;
    const loadReferenceData = async () => {
      try {
        await loadCustomTemplates(userUid, stillHere);
        if (!stillHere()) return;

        const snapPartners = await getDocs(query(collection(db, 'partners'), ...filter, limit(500)));
        if (!stillHere()) return;
        useLedgerStore.getState().setCollectionTruncated('partners', snapPartners.docs.length >= 500);
        useLedgerStore.getState().setPartners(snapPartners.docs.map(d => ({ id: d.id, ...d.data() })));

        const snapRulePatterns = await getDocs(query(collection(db, 'rulePatterns'), ...filter, limit(2000)));
        if (!stillHere()) return;
        useLedgerStore.getState().setCollectionTruncated('rulePatterns', snapRulePatterns.docs.length >= 2000);
        const cache: LedgerState['analyticalPatternCache'] = {};
        snapRulePatterns.docs.forEach(d => {
          const data = d.data();
          cache[(data.description || '').toLowerCase().trim()] = data as AnalyticalPattern;
        });
        useLedgerStore.getState().setAnalyticalPatternCache(cache);

        const snapDimensionNodes = await getDocs(query(collection(db, 'dimensionNodes'), ...filter, limit(10000)));
        if (!stillHere()) return;
        useLedgerStore.getState().setCollectionTruncated('dimensionNodes', snapDimensionNodes.docs.length >= 10000);
        let nodes = snapDimensionNodes.docs.map(d => ({ ...d.data() } as DimensionNode));
        if (snapDimensionNodes.empty) {
          const currentWorkspace = useAuthStore.getState().workspaces.find(w => w.id === currentWorkspaceId);
          // older workspaces kept their dimension tree on the workspace document
          const legacyNodes = (currentWorkspace as { dimensionNodes?: DimensionNode[] } | undefined)?.dimensionNodes;
          if (legacyNodes && legacyNodes.length > 0) {
            nodes = legacyNodes;
            if (db && currentWorkspaceId) {
              void migrateWorkspaceDimensionNodesToCollection(db, currentWorkspaceId).catch(e => {
                console.warn('[Ledger] Background dimension migration error:', e);
              });
            }
          }
        }
        useLedgerStore.getState().setDimensionNodes(nodes);
        nodesSettled = true;
      } catch (err) {
        console.warn('[Ledger] Error loading reference data:', err);
        // the dimension labels never arrived: mark them incomplete (as a capped list is) so the screens that read them
        // say so and the reports that need them ask the server, instead of reading an empty list as complete
        if (!nodesSettled && stillHere()) useLedgerStore.getState().setCollectionTruncated('dimensionNodes', true);
      }
    };
    void loadReferenceData();
    return () => { cancelled = true; };
  }, [userUid, currentWorkspaceId]);

  // Live collections (src/lib/ledgerCollections.ts): the core ones as soon as a workspace opens,
  // the others the first time a screen asks for them (useLedgerCollections). Each stays live until
  // the workspace changes, so no screen sees a stale copy; changes are fetched incrementally.
  const asked = useDataNeedsStore(s => s.asked);
  const failed = useDataNeedsStore(s => s.failed);
  const trouble = useDataNeedsStore(s => s.trouble);
  const active = useRef(new Map<string, () => void>());
  useEffect(() => {
    const subscriptions = active.current;
    const evictedWorkspaceId = currentWorkspaceId;
    return () => {
      subscriptions.forEach(unsubscribe => unsubscribe());
      subscriptions.clear();
      if (evictedWorkspaceId) {
        LedgerEngine.clearNormalizationCache(evictedWorkspaceId);
      }
    };
  }, [userUid, currentWorkspaceId]);
  // a view-only member reads vendors without bank account numbers (src/lib/db/viewOnlyReads.ts): a changed role reads again
  const viewOnly = useAuthStore(isViewOnlyMember);
  useEffect(() => {
    active.current.get('vendors')?.();
    active.current.delete('vendors');
  }, [viewOnly]);
  useEffect(() => {
    if (!viewOnly) return;
    // RC-12 pre-migration guard: the browser does not subscribe to auditLogs for a view-only member.
    active.current.get('auditLogs')?.();
    active.current.delete('auditLogs');
    useDataNeedsStore.getState().markLoaded('auditLogs');
  }, [viewOnly]);
  useEffect(() => {
    if (!userUid || !currentWorkspaceId) return;
    // a failed collection waits for "Try again" (useDataNeedsStore.retry) before starting over
    const skip = new Set([...active.current.keys(), ...Object.keys(failed)]);
    for (const key of keysToStart(asked, skip)) {
      if (key === 'auditLogs' && viewOnly) {
        useDataNeedsStore.getState().markLoaded('auditLogs');
        continue;
      }
      const subscriptions = active.current;
      let unsub: (() => void) | null = null;
      let failedSynchronously = false;
      unsub = subscribeLedgerCollection(key, currentWorkspaceId, () => {
        if (!unsub) {
          failedSynchronously = true;
          return;
        }
        if (subscriptions.get(key) === unsub) {
          unsub();
          subscriptions.delete(key);
        }
      });
      if (failedSynchronously) {
        unsub();
      } else {
        subscriptions.set(key, unsub);
      }
    }
  }, [userUid, currentWorkspaceId, asked, failed, viewOnly]);

  // A collection that failed on connection trouble is tried again on its own (src/lib/collectionRetry.ts,
  // #96): at the scheduled time, and at once when the browser reports it is online again or the tab
  // becomes visible. A permission refusal is left for the person ("Try again"); nothing is retried
  // for another workspace, because a switch clears these records (resetLoaded).
  useEffect(() => {
    if (!userUid || !currentWorkspaceId) return;
    const retryNow = () => useDataNeedsStore.getState().retryTransientFailures(Date.now());
    const timers: ReturnType<typeof setTimeout>[] = [];
    const now = Date.now();
    for (const plan of Object.values(trouble)) {
      if (!plan || plan.nextRetryAt === null) continue;
      timers.push(setTimeout(retryNow, Math.max(0, plan.nextRetryAt - now)));
    }
    // Back on the network, or back at the screen: a fresh bounded cycle, even if the earlier
    // attempts were used up (the person is looking at the page again and would otherwise be told
    // to press "Try again" for trouble that may be over).
    const onOnline = () => useDataNeedsStore.getState().retryAfterReconnect();
    const onVisible = () => { if (document.visibilityState === 'visible') useDataNeedsStore.getState().retryAfterReconnect(); };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userUid, currentWorkspaceId, trouble]);

  return null;
}

type StoredRow = { id: string } & Record<string, unknown>;

function toStore(key: LedgerKey, rows: StoredRow[]): void {
  const store = useLedgerStore.getState();
  switch (key) {
    case 'transactions': store.setTransactions(rows as unknown as Transaction[]); return;
    case 'accounts': store.setAccounts(rows as unknown as ChartAccount[]); return;
    case 'recurring':
      store.setRecurring(rows.map(row => {
        const data = row as StoredRow & Partial<RecurringTransaction> & { lastTriggeredAt?: string; template?: { payee?: string } };
        return {
          ...data,
          status: data.status || (data.isActive ? 'active' : 'paused'),
          payee: data.payee || data.template?.payee || '',
          lastOccurrence: data.lastOccurrence || data.lastTriggeredAt || ''
        } as RecurringTransaction;
      }));
      return;
    case 'scenarios': {
      const scenarios = rows as unknown as Scenario[];
      useScenarioStore.getState().setScenarios(scenarios.length > 0 ? scenarios : [{
        id: 'default-scenario',
        name: startupWords.t('useLedgerData.baseEvolution'),
        description: startupWords.t('useLedgerData.naturalTrajectoryCurrentOperations'),
        ghosts: [],
        isActive: true
      }]);
      return;
    }
    default: {
      const setter = (store as unknown as Record<string, unknown>)[`set${key.charAt(0).toUpperCase()}${key.slice(1)}`];
      if (typeof setter === 'function') (setter as (data: unknown[]) => void)(rows);
    }
  }
}

/** One live collection of one workspace into the store; `onFailed` stops it after an error. */
function subscribeLedgerCollection(key: LedgerKey, workspaceId: string, onFailed: () => void): () => void {
  if (key !== 'transactions') return subscribeLedgerQuery(key, workspaceId, null, onFailed);
  // L-123 step 4: entries of closed years stay on the server (its year-end snapshot sums them); load the ones after
  let stop: (() => void) | null = null;
  let cancelled = false;
  let current: string | null | undefined;
  // the snapshot goes stale when an entry in a closed year changes (from any session): ask again now and then and
  // restart the list on a new day, so the opening and the loaded entries follow it
  const start = () => closedThroughDay(workspaceId).then(day => {
    if (cancelled || useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
    // no answer: keep the list as it is (on the first ask, load every entry, as before)
    if (day === undefined && current !== undefined) return;
    const next = day ?? null;
    if (next === current) return;
    current = next;
    stop?.();
    useLedgerStore.getState().setEntriesClosedThrough(next);
    stop = subscribeLedgerQuery(key, workspaceId, next, onFailed);
  });
  const recheck = setInterval(() => { void start().catch((err) => { console.warn('[useLedgerData] Closed-through recheck failed:', err); }); }, CLOSED_THROUGH_RECHECK_MS);
  void start().catch(err => {
    // a subscription that could not start is a failed load, with "Try again" in the data status bar
    if (cancelled || useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
    useDataNeedsStore.getState().markFailed(key, err instanceof Error ? err.message : String(err), err);
    onFailed();
  });
  return () => { cancelled = true; clearInterval(recheck); stop?.(); };
}

/** How often the loader asks whether the closed-through day changed (a snapshot made stale elsewhere). */
const CLOSED_THROUGH_RECHECK_MS = 5 * 60 * 1000;

/** The newest fresh year-end snapshot's day; null when there is none; undefined when there is no answer (offline, a guest). */
async function closedThroughDay(workspaceId: string): Promise<string | null | undefined> {
  try {
    // best-effort: runCommand throws on a refusal, which the catch below already treats as "unknown"
    return closedThroughFrom(await runCommand<CommandBody>({ path: `/api/v1/balances/closed-through?${new URLSearchParams({ workspaceId })}` }));
  } catch {
    return undefined;
  }
}

function subscribeLedgerQuery(key: LedgerKey, workspaceId: string, closedThrough: string | null, onFailed: () => void): () => void {
  const spec: LedgerCollectionSpec = LEDGER_COLLECTIONS[key];
  const constraints = [where('workspaceId', '==', workspaceId)];
  if (closedThrough && spec.newestFirstBy) constraints.push(where(spec.newestFirstBy, '>', closedThrough));
  if (spec.newestFirstBy) constraints.push(orderBy(spec.newestFirstBy, 'desc'));
  constraints.push(limit(spec.cap));
  return onSnapshot(query(collection(db, spec.collection), ...constraints), (snap) => {
    if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
    useLedgerStore.getState().setCollectionTruncated(spec.collection, entryListPartial(snap.docs.length, spec.cap, closedThrough));
    toStore(key, snap.docs.map(d => ({ id: d.id, ...d.data() })));
    useDataNeedsStore.getState().markLoaded(key);
  }, (err) => {
    if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
    useDataNeedsStore.getState().markFailed(key, err instanceof Error ? err.message : String(err), err);
    onFailed();
    try {
      handleFirestoreError(err, OperationType.LIST, spec.collection);
    } catch {
      // reported in the data status bar with "Try again"
    }
  });
}
