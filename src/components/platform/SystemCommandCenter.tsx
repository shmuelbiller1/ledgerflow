import { useDialog } from '../../hooks/useDialog';
import { SystemCommandCenterView } from './SystemCommandCenterView';
import React, { useState, useEffect, useId, useRef } from 'react';

import { toast } from 'sonner';

import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';

import { useVisibilityPolling } from '../../hooks/useVisibilityPolling';

import { AdminUser, TenantTelemetry, TelemetryLog, CommandCenterTelemetry, errorMessage, fetchWithAuth } from './SystemCommandCenterShared';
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

/** Provides tenant telemetry, global billing controls, and tab-scoped polling for SystemCommandCenter. */
function useSystemCommandCenterModel() {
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

  // User Management Engine
  const [usersList, setUsersList] = useState<AdminUser[]>([]);
  const [, setLoadingUsers] = useState(false);
  const [activeMainTab, setActiveMainTab] = useState<'workspaces' | 'users' | 'global' | 'lexicon' | 'audit'>('workspaces');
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
      computeCreditBalance: tenant.computeCreditBalance !== undefined ? Number(tenant.computeCreditBalance) : 100000,
      apiQuotaMonthlyLimitCents: Number(tenant.apiQuotaMonthlyLimitCents) || 0,
      creditCostMultiplier: tenant.creditCostMultiplier !== undefined ? Number(tenant.creditCostMultiplier) : 1.0,
      quotaCentsMultiplier: tenant.quotaCentsMultiplier !== undefined ? Number(tenant.quotaCentsMultiplier) : 1.0,
      bypassBilling: tenant.bypassBilling === true,
      customKeyCreditCharge: tenant.customKeyCreditCharge !== undefined ? Number(tenant.customKeyCreditCharge) : 10,
      customKeyCentsCharge: tenant.customKeyCentsCharge !== undefined ? Number(tenant.customKeyCentsCharge) : 0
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
          setEditingWorkspace(null);
        } else {
          throw new Error(data.message || 'Failed to update workspace policies');
        }
      } else {
         throw new Error('Administrative database returned non-success code.');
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
    setBulkSyncStatusText('Commencing ledger re-alignment...');

    try {
      for (let i = 0; i < list.length; i++) {
        const tenant = list[i];
        setBulkSyncStatusText(`Re-deploying system multipliers to tenant: ${tenant.id}...`);

        const payload = {
          plan: tenant.plan || 'sandbox',
          concurrentUserLimit: Number(tenant.concurrentUserLimit) || 50,
          maxSeats: Number(tenant.maxSeats) || 3,
          computeCreditBalance: tenant.computeCreditBalance !== undefined ? Number(tenant.computeCreditBalance) : 100000,
          apiQuotaMonthlyLimitCents: Number(tenant.apiQuotaMonthlyLimitCents) || 0,
          creditCostMultiplier: Number(globalConfig.creditCostMultiplier),
          quotaCentsMultiplier: Number(globalConfig.quotaCentsMultiplier),
          bypassBilling: globalConfig.bypassBilling,
          customKeyCreditCharge: Number(globalConfig.customKeyCreditCharge),
          customKeyCentsCharge: Number(globalConfig.customKeyCentsCharge)
        };

        await fetchWithAuth(`/api/v1/admin/workspaces/${tenant.id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        });

        setBulkSyncProgress(i + 1);
      }

      setBulkSyncStatusText('Refreshing global configurations...');
      await fetchTelemetry();
      setShowBulkSuccess(true);
    } catch (error) {
      toast.error(`Bulk Sync Error: ${errorMessage(error)}`);
    } finally {
      setBulkSyncing(false);
    }
  };

  // Trigger System Diagnostic event directly in system telemetry logs
  const handleTriggerStressEvent = (type: 'db_timeout' | 'quota_low' | 'normal_gemini') => {
    const secureRandomInt = (maxExclusive: number) => {
      if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
        throw new Error('maxExclusive must be a positive integer');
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
        throw new Error(data.message || 'Failed to update user');
      }

      toast.success('User updated successfully');

      // Re-fetch users instantly so the row shows the confirmed after-state.
      await fetchUsersData();
      setEditingUser(null);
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
    const requestId = ++suspendSeq.current;
    if (suspendingUid) return false;
    const reason = window.prompt(
      `Suspend ${u.email || u.uid}? Their sessions are deleted and their sign-in tokens stop working immediately. ` +
      'Enter a reason (at least 8 characters); books and data are never touched.');
    if (reason === null) return false;
    const trimmed = reason.trim();
    if (trimmed.length < 8) {
      toast.error('A reason of at least 8 characters is required to suspend an account.');
      return false;
    }
    setSuspendingUid(u.uid);
    try {
      const res = await fetchWithAuth(`/api/v1/admin/users/${u.uid}/suspend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmed })
      });
      const data = await res.json();
      if (!res.ok || !data || data.status !== 'success') {
        throw new Error(data?.message || `Suspension returned HTTP ${res.status}.`);
      }
      // A newer suspend/reactivate started while this one was in flight: drop the stale tail.
      if (requestId !== suspendSeq.current) return false;
      const result = data.data || {};
      toast.success(
        `Suspended — sessions ${result.sessionsRevoked ? 'revoked' : 'revocation FAILED'}, ` +
        `sign-in ${result.authBanned ? 'blocked' : 'ban FAILED'} (accountStatus: ${result.accountStatus || 'suspended'})`);
      await fetchUsersData();
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      if (requestId === suspendSeq.current) setSuspendingUid(null);
    }
  };

  const handleReactivateUser = async (u: AdminUser): Promise<boolean> => {
    const requestId = ++suspendSeq.current;
    if (suspendingUid) return false;
    if (!window.confirm(`Reactivate ${u.email || u.uid}? Their account can sign in again; grants and roles are unchanged.`)) return false;
    setSuspendingUid(u.uid);
    try {
      const res = await fetchWithAuth(`/api/v1/admin/users/${u.uid}/reactivate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok || !data || data.status !== 'success') {
        throw new Error(data?.message || `Reactivation returned HTTP ${res.status}.`);
      }
      if (requestId !== suspendSeq.current) return false;
      const result = data.data || {};
      toast.success(`Reactivated — accountStatus: ${result.accountStatus || 'active'}`);
      await fetchUsersData();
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
          setGlobalConfig(updatedConfig);
          toast.success('Global pricing updated');
        } else {
          throw new Error(data.message || 'Failed to update global pricing formulas');
        }
      } else {
        throw new Error('Server returned non-success response code.');
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUpdatingGlobal(false);
    }
  };

    const fetchTelemetry = async () => {
      try {
        const res = await fetchWithAuth('/api/v1/admin/telemetry');
        if (!res.ok) throw new Error(`Admin telemetry returned HTTP ${res.status}.`);
        const data: unknown = await res.json();
        if (!data || typeof data !== 'object' || !('status' in data) || data.status !== 'success' ||
            !('tenants' in data) || !Array.isArray(data.tenants) || !('liveLogs' in data) || !Array.isArray(data.liveLogs)) {
          throw new Error('The admin telemetry response was not readable.');
        }
        setTelemetry(data as CommandCenterTelemetry);
        setTelemetryError('');
      } catch (error) {
        setTelemetry(null);
        setTelemetryError(errorMessage(error));
      } finally {
        setLoading(false);
      }
    };

    const fetchUsersData = async () => {
      setLoadingUsers(true);
      try {
        const res = await fetchWithAuth('/api/v1/admin/users');
        if (!res.ok) throw new Error(`Admin users returned HTTP ${res.status}.`);
        const data: unknown = await res.json();
        if (!data || typeof data !== 'object' || !('status' in data) || data.status !== 'success' ||
            !('users' in data) || !Array.isArray(data.users)) throw new Error('The admin users response was not readable.');
        setUsersList(data.users as AdminUser[]);
        setUsersError('');
      } catch (error) {
        setUsersList([]);
        setUsersError(errorMessage(error));
      } finally {
        setLoadingUsers(false);
      }
    };

    const fetchGlobalConfig = async () => {
      try {
        const res = await fetchWithAuth('/api/v1/admin/global-config');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const config = parseGlobalConfig(data?.globalAdminConfig);
        if (data?.status !== 'success' || !config) {
          throw new Error('Invalid global configuration');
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

  useVisibilityPolling(fetchTelemetry, 15_000, {
    enabled: activeMainTab === 'workspaces' || activeMainTab === 'audit',
  });
  useVisibilityPolling(fetchUsersData, 15_000, {
    enabled: activeMainTab === 'users',
  });

  const allLogsCombined = [...simulatedLogs, ...(telemetry?.liveLogs || [])];
  const totalErrors = allLogsCombined.filter((l) => l.statusCode >= 500).length;
  const liveErrors = allLogsCombined.filter((l) => l.statusCode >= 400);

  useAuthStore(s => s.isAdmin);

  return { overlay1DialogProps, overlay1TitleId, overlay2DialogProps, overlay2TitleId, formatPlatformUsdQuota, formId, telemetry, loading, telemetryError, usersError, workspacePolicyWritesAvailable: WORKSPACE_POLICY_WRITES_AVAILABLE, lexiconOverrides, setLexiconOverride, editingWorkspace, setEditingWorkspace, savingWorkspace, activeFormTab, setActiveFormTab, simulatedQueries, setSimulatedQueries, customKeyRatio, setCustomKeyRatio, simulatedLogs, setSimulatedLogs, bulkSyncing, bulkSyncProgress, bulkSyncTotal, bulkSyncStatusText, showBulkSuccess, setShowBulkSuccess, usersList, activeMainTab, setActiveMainTab, editingUser, setEditingUser, savingUser, userFormState, setUserFormState, formState, setFormState, startEditing, handleSaveWorkspaceLimits, handleBulkApplyBaseline, handleTriggerStressEvent, globalConfig, setGlobalConfig, globalConfigLoaded, updatingGlobal, startEditingUser, handleSaveUser, handleSaveGlobalConfig, totalErrors, liveErrors, suspendingUid, handleSuspendUser, handleReactivateUser };
}

export type SystemCommandCenterModel = ReturnType<typeof useSystemCommandCenterModel>;

export default function SystemCommandCenter() {
 return <SystemCommandCenterView {...useSystemCommandCenterModel()} />;
}

/** Platform quotas are billed in USD, independent of workspace currency. */
function formatPlatformUsdQuota(cents: number): string {
 return `$${(cents / 100).toFixed(2)}`;
}
