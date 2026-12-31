import { askFor } from '../../areas/platform/ui/askFor';
import { useDialog } from '../../hooks/useDialog';
import { SystemCommandCenterView } from './SystemCommandCenterView';
import React, { useState, useEffect, useId, useRef } from 'react';
import type { DirectoryUserDetail } from '../../server/services/adminDirectoryService';

import { toast } from 'sonner';

import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';

import { useVisibilityPolling } from '../../hooks/useVisibilityPolling';

import { AdminUser, TenantTelemetry, TelemetryLog, CommandCenterTelemetry, errorMessage, fetchWithAuth } from './SystemCommandCenterShared';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';
// Workspace telemetry is sampled and includes derived balances. It is not a safe write snapshot.
const WORKSPACE_POLICY_WRITES_AVAILABLE = false;

function parseGlobalConfig(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const config = value as Record<string, unknown>;
  const { creditCostMultiplier, quotaCentsMultiplier, bypassBilling, customKeyCreditCharge, customKeyCentsCharge, maxRegistrationLimit, freeWorkspaceTxCap } = config;
  if (typeof bypassBilling !== 'boolean' ||
      ![creditCostMultiplier, quotaCentsMultiplier, customKeyCreditCharge, customKeyCentsCharge, maxRegistrationLimit, freeWorkspaceTxCap].every(value => typeof value === 'number' && Number.isFinite(value))) return null;
  return { creditCostMultiplier: creditCostMultiplier as number, quotaCentsMultiplier: quotaCentsMultiplier as number,
    bypassBilling, customKeyCreditCharge: customKeyCreditCharge as number, customKeyCentsCharge: customKeyCentsCharge as number,
    maxRegistrationLimit: maxRegistrationLimit as number, freeWorkspaceTxCap: freeWorkspaceTxCap as number };
}

/** B1 directory query: every value maps 1:1 to a GET /api/v1/admin/users query parameter. */
type UsersQuery = { role: string; status: string; grant: string; plan: string; search: string };
/**
 * The unfiltered first page. Module-level so `fetchUsersData`'s default argument reads no
 * component state — the mount effect can call it with an empty dependency list.
 */
const EMPTY_USERS_QUERY: UsersQuery = { role: '', status: '', grant: '', plan: '', search: '' };

/** Provides tenant telemetry, global billing controls, and tab-scoped polling for SystemCommandCenter. */
type WorkspacesQuery = { search: string; startAfter: string };

function useSystemCommandCenterModel() {
  const t = useArea(adminWords);
  const formId = useId();
  const [telemetry, setTelemetry] = useState<CommandCenterTelemetry | null>(null);
  const [loading, setLoading] = useState(true);
  const [telemetryError, setTelemetryError] = useState('');
  const [usersError, setUsersError] = useState('');
  useAuthStore(s => s.user);
  useAuthStore(s => s.userProfile);
  const lexiconOverrides = useUIStore(state => state.lexiconOverrides);
  const setLexiconOverride = useUIStore(state => state.setLexiconOverride);

  const [editingWorkspace, setEditingWorkspace] = useState<TenantTelemetry | null>(null);
  const { dialogProps: overlay1DialogProps, titleId: overlay1TitleId } = useDialog(() => setEditingWorkspace(null), !!editingWorkspace);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [activeFormTab, setActiveFormTab] = useState<'tier' | 'access' | 'credits' | 'rates' | 'roadmap'>('tier');

  // Advanced Simulation & Modeler variables
  const [simulatedQueries, setSimulatedQueries] = useState(250000);
  const [customKeyRatio, setCustomKeyRatio] = useState(30);
  const [simulatedLogs, setSimulatedLogs] = useState<TelemetryLog[]>([]);

  // Bulk deployment / Synchronization Engine
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [bulkSyncProgress, setBulkSyncProgress] = useState(0);
  const [bulkSyncTotal, setBulkSyncTotal] = useState(0);
  const [bulkSyncStatusText, setBulkSyncStatusText] = useState('');
  const [showBulkSuccess, setShowBulkSuccess] = useState(false);
  const { dialogProps: overlay2DialogProps, titleId: overlay2TitleId } = useDialog(() => setShowBulkSuccess(false), showBulkSuccess);

  // User Management Engine — B1: the landing owns its directory query (filters, server search,
  // keyset paging) so the grid shows exactly what GET /api/v1/admin/users returned, plus the
  // response's counts instead of a hardcoded "first 100" caveat.
  const [usersList, setUsersList] = useState<AdminUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [usersQuery, setUsersQuery] = useState<UsersQuery>({ role: '', status: '', grant: '', plan: '', search: '' });
  const [usersNextStartAfter, setUsersNextStartAfter] = useState<string | null>(null);
  // Whether the operator has loaded BEYOND the first page (review P2): a null cursor after the
  // final page means the source is exhausted, not that paging never happened — polling must not
  // treat those the same and replace the accumulated rows with page one.
  const [usersPaged, setUsersPaged] = useState(false);
  const [usersCounts, setUsersCounts] = useState<{ profiles: number; orphaned: number } | null>(null);
  // B2: one person's full directory detail (identity agreement, grants, workspaces, drift).
  const [userDetail, setUserDetail] = useState<DirectoryUserDetail | null>(null);
  const [userDetailError, setUserDetailError] = useState('');
  const [loadingUserDetail, setLoadingUserDetail] = useState(false);
  /** Monotonic id so a slow detail response can never overwrite a newer selection. */
  const detailSeq = useRef(0);
  // Directory query generation (review P2): a filter change supersedes every in-flight page, so a
  // slow older response may neither overwrite the list/cursor nor append stale rows.
  const usersFetchSeq = useRef(0);
  const telemetrySeq = useRef(0);
  // E14: the registry's own search and page, and the workspace whose detail is open below it
  const [workspacesQuery, setWorkspacesQuery] = useState<WorkspacesQuery>({ search: '', startAfter: '' });
  const workspacesQueryNow = useRef(workspacesQuery);
  const [openWorkspaceId, setOpenWorkspaceId] = useState<string | null>(null);
  /** The filter as it is now: a save that ends after the filter was changed re-reads the new one, not the one it began with. */
  const usersQueryNow = useRef(usersQuery);
  const [activeMainTab, setActiveMainTab] = useState<'workspaces' | 'users' | 'global' | 'lexicon' | 'audit' | 'flo' | 'email'>('workspaces');
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null);
  const [savingUser, setSavingUser] = useState(false);
  // #1335 E15: the editor only carries operations that are actually enforced (role; suspension and
  // reactivate live in handleSuspendUser/handleReactivateUser). The legacy per-user limit fields
  // were traced: PUT accepted them but nothing on the server ever read them, so editing them was
  // theatre and the presets silently wrote 1e9 or 1. Removed from the UI; the PUT schema still
  // accepts the fields for API compatibility.
  const [userFormState, setUserFormState] = useState({ role: 'client' });
  const [suspendingUid, setSuspendingUid] = useState<string | null>(null);
  /** Monotonic id so a slow suspend/reactivate response can never apply over a newer action. */
  const suspendSeq = useRef(0);

  const [formState, setFormState] = useState({
    plan: 'sandbox',
    concurrentUserLimit: 50,
    maxSeats: 3,
    computeCreditBalance: 100000,
    apiQuotaMonthlyLimitCents: 0,
    creditCostMultiplier: 1.0,
    quotaCentsMultiplier: 1.0,
    bypassBilling: false,
    customKeyCreditCharge: 10,
    customKeyCentsCharge: 0
  });

  const startEditing = (tenant: TenantTelemetry) => {
    if (!WORKSPACE_POLICY_WRITES_AVAILABLE) return;
    setEditingWorkspace(tenant);
    setActiveFormTab('tier'); // Reset to first tab on launch
    setFormState({
      plan: tenant.plan || 'sandbox',
      concurrentUserLimit: Number(tenant.concurrentUserLimit) || 50,
      maxSeats: Number(tenant.maxSeats) || 3,
      computeCreditBalance: typeof tenant.computeCreditBalance === 'number' ? Number(tenant.computeCreditBalance) : 100000,
      apiQuotaMonthlyLimitCents: Number(tenant.apiQuotaMonthlyLimitCents) || 0,
      creditCostMultiplier: typeof tenant.creditCostMultiplier === 'number' ? Number(tenant.creditCostMultiplier) : 1.0,
      quotaCentsMultiplier: typeof tenant.quotaCentsMultiplier === 'number' ? Number(tenant.quotaCentsMultiplier) : 1.0,
      bypassBilling: tenant.bypassBilling === true,
      customKeyCreditCharge: typeof tenant.customKeyCreditCharge === 'number' ? Number(tenant.customKeyCreditCharge) : 10,
      customKeyCentsCharge: typeof tenant.customKeyCentsCharge === 'number' ? Number(tenant.customKeyCentsCharge) : 0
    });
  };

  const handleSaveWorkspaceLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!WORKSPACE_POLICY_WRITES_AVAILABLE || !editingWorkspace) return;
    setSavingWorkspace(true);
    try {
      const res = await fetchWithAuth(`/api/v1/admin/workspaces/${editingWorkspace.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(formState)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'success') {
          // Re-fetch telemetry immediately to reflect updates cleanly
          await fetchTelemetry();
          setEditingWorkspace(open => (open?.id === editingWorkspace.id ? null : open));
        } else {
          throw new Error(serverAnswer(data.message) || t('systemCommandCenter.failedUpdateWorkspacePolicies'));
        }
      } else {
         throw new Error(t('systemCommandCenter.administrativeDatabaseReturnedNonSuccess'));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingWorkspace(false);
    }
  };

  // Bulk Apply baseline configuration to ALL workspaces sequentially
  const handleBulkApplyBaseline = async () => {
    if (!WORKSPACE_POLICY_WRITES_AVAILABLE) return;
    const list = telemetry?.tenants || [];
    if (list.length === 0) return;
    setBulkSyncing(true);
    setBulkSyncProgress(0);
    setBulkSyncTotal(list.length);
    setBulkSyncStatusText(t('systemCommandCenter.startingUpdate'));

    const notSaved: string[] = [];
    try {
      for (let i = 0; i < list.length; i++) {
        const tenant = list[i];
        setBulkSyncStatusText(t('systemCommandCenter.updatingWorkspace', { id: tenant.id }));

        const payload = {
          plan: tenant.plan || 'sandbox',
          concurrentUserLimit: Number(tenant.concurrentUserLimit) || 50,
          maxSeats: Number(tenant.maxSeats) || 3,
          computeCreditBalance: typeof tenant.computeCreditBalance === 'number' ? Number(tenant.computeCreditBalance) : 100000,
          apiQuotaMonthlyLimitCents: Number(tenant.apiQuotaMonthlyLimitCents) || 0,
          creditCostMultiplier: Number(globalConfig.creditCostMultiplier),
          quotaCentsMultiplier: Number(globalConfig.quotaCentsMultiplier),
          bypassBilling: globalConfig.bypassBilling,
          customKeyCreditCharge: Number(globalConfig.customKeyCreditCharge),
          customKeyCentsCharge: Number(globalConfig.customKeyCentsCharge)
        };

        const res = await fetchWithAuth(`/api/v1/admin/workspaces/${tenant.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        });
        // fetch only throws when there is no answer at all: a refusal has to be read
        if (!res.ok) notSaved.push(tenant.name || tenant.id);

        setBulkSyncProgress(i + 1);
      }

      setBulkSyncStatusText(t('systemCommandCenter.loadingSettingsAgain'));
      await fetchTelemetry();
      if (notSaved.length) toast.error(t('systemCommandCenter.workspacesNotUpdated', { failed: notSaved.length, total: list.length, names: `${notSaved.slice(0, 5).join(', ')}${notSaved.length > 5 ? '…' : ''}` }));
      else setShowBulkSuccess(true);
    } catch (error) {
      toast.error(t('systemCommandCenter.bulkSyncError', { errorMessage: errorMessage(error) }));
    } finally {
      setBulkSyncing(false);
    }
  };

  // Trigger System Diagnostic event directly in system telemetry logs
  const handleTriggerStressEvent = (type: 'db_timeout' | 'quota_low' | 'normal_gemini') => {
    const secureRandomInt = (maxExclusive: number) => {
      if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
        throw new Error(t('systemCommandCenter.maxexclusiveMustBePositiveInteger'));
      }

      const UINT32_RANGE = 0x100000000; // 2^32
      const acceptableUpperBound = UINT32_RANGE - (UINT32_RANGE % maxExclusive);
      const buffer = new Uint32Array(1);

      let randomValue: number;
      do {
        globalThis.crypto.getRandomValues(buffer);
        randomValue = buffer[0];
      } while (randomValue >= acceptableUpperBound);

      return randomValue % maxExclusive;
    };

    const freshLog: TelemetryLog = {
      timestamp: new Date().toISOString(),
      statusCode: type === 'db_timeout' ? 503 : type === 'quota_low' ? 429 : 200,
      method: type === 'normal_gemini' ? 'POST' : 'GET',
      path: type === 'normal_gemini' ? `/api/v1/workspace/gemini/summarize` : `/api/v1/transactions/ledger_audit`,
      ip: `10.244.31.${secureRandomInt(254)}`,
      apiKeyUsed: `test_sim_ws_${secureRandomInt(1000)}_key`,
      simulated: true
    };

    setSimulatedLogs(prev => [freshLog, ...prev]);
  };

  const [globalConfig, setGlobalConfig] = useState({
    creditCostMultiplier: 1.0,
    quotaCentsMultiplier: 1.0,
    bypassBilling: false,
    customKeyCreditCharge: 10,
    customKeyCentsCharge: 0,
    maxRegistrationLimit: 100,
    freeWorkspaceTxCap: 100
  });
  const [updatingGlobal, setUpdatingGlobal] = useState(false);
  const [globalConfigLoaded, setGlobalConfigLoaded] = useState(false);

  const startEditingUser = (u: AdminUser) => {
    setEditingUser(u);
    setUserFormState({ role: u.role || 'client' });
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingUser(true);
    try {
      // E15: role only — never silently write (or clear) limit fields nothing enforces.
      const payload = { role: userFormState.role as 'client' | 'admin' };

      const res = await fetchWithAuth(`/api/v1/admin/users/${editingUser.uid}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(serverAnswer(data.message) || t('systemCommandCenter.failedUpdateUser'));
      }

      toast.success(t('systemCommandCenter.userUpdatedSuccessfully'));

      // Re-fetch users instantly so the row shows the confirmed after-state.
      await fetchUsersData(usersQueryNow.current);
      // another person's form opened while this one was saving stays open
      setEditingUser(open => (open?.uid === editingUser.uid ? null : open));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingUser(false);
    }
  };

  // #1335 E15: the explicit account operations that replace the old "God Mode"/"Restrict" presets.
  // Each one confirms first, then reports the server's effective result (sessions revoked, sign-in
  // blocked) and refreshes the list so the before/after is visible on the row.
  const handleSuspendUser = async (u: AdminUser): Promise<boolean> => {
    // The busy guard runs BEFORE the sequence bump (AI #1): a refused request must not mark the
    // in-flight one stale, or its success would be dropped and the busy state never cleared.
    if (suspendingUid) return false;
    const trimmed = await askFor({
      title: t('systemCommandCenter.suspendTheirSessionsDeletedTheir', { email: u.email || u.uid }), button: t('systemUsersPanel.suspend'),
      least: { letters: 8, problem: t('systemCommandCenter.reasonLeast8CharactersRequired') },
    });
    if (trimmed === null) return false;
    const requestId = ++suspendSeq.current;
    setSuspendingUid(u.uid);
    try {
      const res = await fetchWithAuth(`/api/v1/admin/users/${u.uid}/suspend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmed })
      });
      const data = await res.json();
      if (!res.ok || !data || data.status !== 'success') {
        throw new Error(serverAnswer(data?.message) || t('systemCommandCenter.suspensionReturnedHttp', { status: res.status }));
      }
      // A newer suspend/reactivate started while this one was in flight: drop the stale tail.
      if (requestId !== suspendSeq.current) return false;
      const result = data.data || {};
      toast.success(
        t(result.sessionsRevoked ? result.authBanned ? 'systemCommandCenter.suspendedSessionsRevokedSignBlocked' : 'systemCommandCenter.suspendedSessionsRevokedSignBan' : result.authBanned ? 'systemCommandCenter.suspendedSessionsRevocationFailedSign' : 'systemCommandCenter.suspendedSessionsRevocationFailedSign2', { accountStatus: String(result.accountStatus || 'suspended'), enforcement: String(result.enforcement || 'complete') }));
      await fetchUsersData(usersQueryNow.current);
      if (userDetail?.user.uid === u.uid) void openUserDetail(u.uid);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      if (requestId === suspendSeq.current) setSuspendingUid(null);
    }
  };

  const handleReactivateUser = async (u: AdminUser): Promise<boolean> => {
    if (suspendingUid) return false;
    const requestId = ++suspendSeq.current;
    if (!window.confirm(t('systemCommandCenter.reactivateTheirAccountCanSign', { email: u.email || u.uid }))) return false;
    setSuspendingUid(u.uid);
    try {
      const res = await fetchWithAuth(`/api/v1/admin/users/${u.uid}/reactivate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok || !data || data.status !== 'success') {
        throw new Error(serverAnswer(data?.message) || t('systemCommandCenter.reactivationReturnedHttp', { status: res.status }));
      }
      if (requestId !== suspendSeq.current) return false;
      const result = data.data || {};
      toast.success(t('systemCommandCenter.reactivatedAccountstatusEnforcement', { accountStatus: String(result.accountStatus || 'active'), enforcement: String(result.enforcement || 'complete') }));
      await fetchUsersData(usersQueryNow.current);
      if (userDetail?.user.uid === u.uid) void openUserDetail(u.uid);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      if (requestId === suspendSeq.current) setSuspendingUid(null);
    }
  };

  const handleSaveGlobalConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!globalConfigLoaded) return;
    setUpdatingGlobal(true);
    try {
      const res = await fetchWithAuth('/api/v1/admin/global-config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(globalConfig)
      });
      if (res.ok) {
        const data = await res.json();
        const updatedConfig = parseGlobalConfig(data.data);
        if (data.status === 'success' && updatedConfig) {
          // anything typed while this was saving is kept, so it is not lost and can be saved next
          setGlobalConfig(now => (now === globalConfig ? updatedConfig : now));
          toast.success(t('systemCommandCenter.globalPricingUpdated'));
        } else {
          throw new Error(serverAnswer(data.message) || t('systemCommandCenter.failedUpdateGlobalPricingFormulas'));
        }
      } else {
        throw new Error(t('systemCommandCenter.serverReturnedNonSuccessResponse'));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUpdatingGlobal(false);
    }
  };

    // The page being looked at: a refresh reads the same page again instead of jumping back to the first.
    const fetchTelemetry = async (query: WorkspacesQuery = workspacesQueryNow.current) => {
      // only the newest read may show: a slow older answer (or its failure) must not replace it
      const request = ++telemetrySeq.current;
      try {
        const params = new URLSearchParams();
        if (query.search) params.set('search', query.search);
        if (query.startAfter) params.set('startAfter', query.startAfter);
        const res = await fetchWithAuth(`/api/v1/admin/telemetry${params.size ? `?${params}` : ''}`);
        if (!res.ok) throw new Error(adminWords.t('systemCommandCenter.adminTelemetryReturnedHttp', { status: res.status }));
        const data: unknown = await res.json();
        if (!data || typeof data !== 'object' || !('status' in data) || data.status !== 'success' ||
            !('tenants' in data) || !Array.isArray(data.tenants) || !('liveLogs' in data) || !Array.isArray(data.liveLogs)) {
          throw new Error(adminWords.t('systemCommandCenter.adminTelemetryResponseWasNot'));
        }
        if (request !== telemetrySeq.current) return;
        setTelemetry(data as CommandCenterTelemetry);
        setTelemetryError('');
      } catch (error) {
        if (request !== telemetrySeq.current) return;
        setTelemetry(null);
        setTelemetryError(errorMessage(error));
      } finally {
        setLoading(false);
      }
    };

    const showWorkspaces = (query: WorkspacesQuery) => {
      workspacesQueryNow.current = query;
      setWorkspacesQuery(query);
      void fetchTelemetry(query);
    };

    const fetchUsersData = async (query: UsersQuery = EMPTY_USERS_QUERY, opts: { startAfter?: string; append?: boolean } = {}) => {
      const append = opts.append === true;
      // Every call supersedes the ones before it (review P2): only the newest generation may
      // touch the list, the cursor or the error state — a slow unfiltered response must not
      // overwrite a completed filtered query, and an old load-more must not append stale rows.
      const generation = ++usersFetchSeq.current;
      if (!append) setLoadingUsers(true);
      try {
        // No params until a filter is set: the server's default page is the landing's first page.
        const params = new URLSearchParams();
        if (query.role) params.set('role', query.role);
        if (query.status) params.set('status', query.status);
        if (query.grant === 'tester' || query.grant === 'complimentary') params.set('kind', query.grant);
        else if (query.grant) params.set('grant', query.grant);
        if (query.plan) params.set('plan', query.plan);
        if (query.search) params.set('search', query.search);
        if (opts.startAfter) params.set('startAfter', opts.startAfter);
        const qs = params.toString();
        const res = await fetchWithAuth(`/api/v1/admin/users${qs ? `?${qs}` : ''}`);
        if (!res.ok) throw new Error(adminWords.t('systemCommandCenter.adminUsersReturnedHttp', { status: res.status }));
        const data: unknown = await res.json();
        if (!data || typeof data !== 'object' || !('status' in data) || data.status !== 'success' ||
            !('users' in data) || !Array.isArray(data.users)) throw new Error(adminWords.t('systemCommandCenter.adminUsersResponseWasNot'));
        const payload = data as { users: AdminUser[]; orphaned?: AdminUser[]; counts?: { profiles: number; orphaned: number }; nextStartAfter?: string };
        if (generation !== usersFetchSeq.current) return; // superseded while in flight
        // Orphaned auth identities are already labelled with their explicit state — never silently
        // omitted (E1). They also fill a page after profiles end, so skip any row already shown in
        // `users` or on an earlier appended page.
        const orphaned = Array.isArray(payload.orphaned) ? payload.orphaned : [];
        setUsersList(prev => {
          const shown = new Set((append ? prev : []).map(user => user.uid));
          const next = append ? [...prev] : [];
          for (const user of [...payload.users, ...orphaned]) {
            if (shown.has(user.uid)) continue;
            shown.add(user.uid);
            next.push(user);
          }
          return next;
        });
        setUsersNextStartAfter(payload.nextStartAfter ?? null);
        setUsersCounts(payload.counts ?? null);
        setUsersError('');
      } catch (error) {
        if (generation !== usersFetchSeq.current) return; // superseded while in flight
        if (!append) {
          setUsersList([]);
          setUsersNextStartAfter(null);
          setUsersCounts(null);
        }
        setUsersError(errorMessage(error));
      } finally {
        if (generation === usersFetchSeq.current && !append) setLoadingUsers(false);
      }
    };

    /** B1: apply a filter/search change — always a fresh first page, never a stale merge. */
    const setUsersFilter = (patch: Partial<UsersQuery>) => {
      const next: UsersQuery = { ...usersQuery, ...patch };
      usersQueryNow.current = next;
      setUsersQuery(next);
      setUsersPaged(false); // a new query starts back at the un-paged view
      void fetchUsersData(next);
    };

    /** B1: keyset "load more" — appends the next directory page for the current query. */
    const loadMoreUsers = () => {
      if (!usersNextStartAfter) return;
      setUsersPaged(true);
      void fetchUsersData(usersQuery, { startAfter: usersNextStartAfter, append: true });
    };

    /** B2: open one person's canonical detail — identity, grants, workspaces and drift. */
    const openUserDetail = async (uid: string) => {
      const requestId = ++detailSeq.current;
      setLoadingUserDetail(true);
      setUserDetailError('');
      try {
        const res = await fetchWithAuth(`/api/v1/admin/users/${uid}`);
        if (!res.ok) throw new Error(t('systemCommandCenter.directoryDetailReturnedHttp', { status: res.status }));
        const data: unknown = await res.json();
        if (!data || typeof data !== 'object' || (data as { status?: string }).status !== 'success' ||
            !('data' in data)) throw new Error(t('systemCommandCenter.directoryDetailResponseWasNot'));
        // A newer selection started while this one was in flight: drop the stale tail.
        if (requestId !== detailSeq.current) return;
        setUserDetail((data as { data: DirectoryUserDetail }).data);
      } catch (err) {
        if (requestId === detailSeq.current) setUserDetailError(errorMessage(err));
      } finally {
        if (requestId === detailSeq.current) setLoadingUserDetail(false);
      }
    };

    const closeUserDetail = () => {
      detailSeq.current += 1;
      setUserDetail(null);
      setUserDetailError('');
    };

    const fetchGlobalConfig = async () => {
      try {
        const res = await fetchWithAuth('/api/v1/admin/global-config');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const config = parseGlobalConfig(data?.globalAdminConfig);
        if (data?.status !== 'success' || !config) {
          throw new Error(adminWords.t('systemCommandCenter.invalidGlobalConfiguration'));
        }
        setGlobalConfig(config);
        setGlobalConfigLoaded(true);
      } catch (e) {
        setGlobalConfigLoaded(false);
        console.warn('Global billing configuration unavailable:', e);
      }
    };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchTelemetry();
      void fetchGlobalConfig();
      void fetchUsersData();
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, []);

  useVisibilityPolling(() => fetchTelemetry(), 15_000, {
    enabled: activeMainTab === 'workspaces' || activeMainTab === 'audit',
  });
  useVisibilityPolling(() => {
    // While the operator has paged past the first page, an auto-refresh would collapse their
    // place in the directory back to page one (review P2): a null cursor after the LAST page must
    // not re-enable polling — only the never-paged first-page view refreshes in place.
    if (!usersNextStartAfter && !usersPaged) void fetchUsersData(usersQuery);
  }, 15_000, {
    enabled: activeMainTab === 'users',
  });

  // #1335 E14: simulated stress-test events are local test fixtures, never mixed into live
  // telemetry counts or drills. The panel lists them separately with a simulated label.
  const liveLogs = telemetry?.liveLogs || [];
  const totalErrors = liveLogs.filter((l) => l.statusCode >= 500).length;
  const liveErrors = liveLogs.filter((l) => l.statusCode >= 400);

  useAuthStore(s => s.isAdmin);

  return { workspacesQuery, showWorkspaces, openWorkspaceId, setOpenWorkspaceId, overlay1DialogProps, overlay1TitleId, overlay2DialogProps, overlay2TitleId, formatPlatformUsdQuota, formId, telemetry, loading, telemetryError, usersError, workspacePolicyWritesAvailable: WORKSPACE_POLICY_WRITES_AVAILABLE, lexiconOverrides, setLexiconOverride, editingWorkspace, setEditingWorkspace, savingWorkspace, activeFormTab, setActiveFormTab, simulatedQueries, setSimulatedQueries, customKeyRatio, setCustomKeyRatio, simulatedLogs, setSimulatedLogs, bulkSyncing, bulkSyncProgress, bulkSyncTotal, bulkSyncStatusText, showBulkSuccess, setShowBulkSuccess, usersList, activeMainTab, setActiveMainTab, editingUser, setEditingUser, savingUser, userFormState, setUserFormState, formState, setFormState, startEditing, handleSaveWorkspaceLimits, handleBulkApplyBaseline, handleTriggerStressEvent, globalConfig, setGlobalConfig, globalConfigLoaded, updatingGlobal, startEditingUser, handleSaveUser, handleSaveGlobalConfig, totalErrors, liveErrors, suspendingUid, handleSuspendUser, handleReactivateUser, usersQuery, setUsersFilter, usersNextStartAfter, usersCounts, loadMoreUsers, loadingUsers, userDetail, userDetailError, loadingUserDetail, openUserDetail, closeUserDetail };
}

export type SystemCommandCenterModel = ReturnType<typeof useSystemCommandCenterModel>;

export default function SystemCommandCenter() {
 return <SystemCommandCenterView {...useSystemCommandCenterModel()} />;
}

/** Platform quotas are billed in USD, independent of workspace currency. */
function formatPlatformUsdQuota(cents: number): string {
 // currency-fixed: USD (platform quotas are billed in US dollars)
 return `$${(cents / 100).toFixed(2)}`;
}
