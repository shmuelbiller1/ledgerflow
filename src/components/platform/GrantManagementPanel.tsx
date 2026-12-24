import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { fetchWithAuth } from './SystemCommandCenterShared';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';
import { serverAnswer } from '../../locales/serverAnswer';
import { stateWord } from '../../lib/stateWord';

const PLATFORM_GRANTS_ENDPOINT = '/api/v1/admin/platform-grants';
const ADMIN_USERS_ENDPOINT = '/api/v1/admin/users';
const PLAN_OVERRIDES_ENDPOINT = '/api/v1/admin/plan-overrides';
const KINDS = [
  { id: 'tester', get label() { return adminWords.t('grantManagementPanel.testerFreeAccessNoPlan'); } },
  { id: 'complimentary', get label() { return adminWords.t('grantManagementPanel.complimentaryRaisesPlanMeter'); } },
] as const;
const SCOPES = [
  { id: 'all_owned_workspaces', get label() { return adminWords.t('grantManagementPanel.allWorkspacesTheyOwnNow'); } },
  { id: 'selected_workspaces', get label() { return adminWords.t('grantManagementPanel.onlySpecificWorkspacesChooseBelow'); } },
] as const;
interface PlatformGrantRow {
  id: string;
  uid: string;
  email?: string;
  kind: 'tester' | 'complimentary';
  level?: 'full' | 'growth' | 'pro';
  scope: 'all_owned_workspaces' | 'selected_workspaces';
  workspaceIds?: string[];
  reason: string;
  purpose?: string;
  grantedBy: { uid: string; email: string };
  grantedAt: string;
  expiresAt?: string | null;
  status: 'active' | 'revoked' | 'expired' | 'waiting';
  revokedAt?: string | null;
  revokedBy?: { uid: string; email: string } | null;
  revokeReason?: string | null; durationDays?: number;
}

interface PlatformAdminRow {
  uid: string;
  email: string;
  role: 'admin';
  updatedAt?: string;
}
interface GrantPreviewResult {
  ok: boolean;
  previewId: string;
  blockingReason: string | null;
  coversFutureWorkspaces: boolean; noAccountYet?: boolean;
  rejectedWorkspaceIds: string[];
  stillBilled: string[];
  expiresAt: string | null;
  aiCredits?: { grant: number; month: string; appliesTo: string };
  workspaces: Array<{
    id: string;
    name: string;
    before: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean; aiCreditsGranted?: number };
    after: { effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean; aiCreditsGranted?: number };
    stillBilled: boolean;
  }>;
}
interface GrantableWorkspace {
  id: string;
  name: string;
  plan?: string;
  relationship: 'owner' | 'member';
  entitlement?: { effectivePlan?: string; planSource?: string };
  subscription?: { subscriptionStatus?: string; paymentStatus?: string };
}
/**
 * #1335 B3/B4/B6: the one consolidated access-management panel.
 *
 * Replaces the legacy GiveAccessPanel's grant/admin sections with the canonical workflows the
 * server already implements:
 *  - B3: the grant ledger — list, create (explicit kind/scope/expiry/reason), revoke, extend.
 *    Every action reports the server's own outcome (covered workspaces, rejected workspaces,
 *    still-billed subscriptions, still-bypassed after revoke) instead of a blanket success.
 *  - B4: platform-admin grant/revoke with explicit confirmation, self-removal refused, and the
 *    server's fail-closed answer (a revocation that did not commit is an error, never a success).
 *  - B6: the redundant legacy grant/admin presets are retired in favour of these canonical actions;
 *    the give-access plan-override path stays available as a separate, clearly-labelled form so
 *    existing operators are not left without it.
 *
 * Every write carries a stable operation id so a lost response replays the committed result
 * instead of creating a duplicate (review P2).
 */
export function GrantManagementPanel() {
  const t = useArea(adminWords);
  const ids = {
    createTitle: useId(),
    grantEmail: useId(),
    grantKind: useId(),
    grantLevel: useId(),
    grantScope: useId(),
    grantDuration: useId(),
    grantReason: useId(),
    grantCreate: useId(),
    grantsTitle: useId(),
    grantsToggle: useId(),
    adminsTitle: useId(),
    adminEmail: useId(),
    adminGrant: useId(),
  };
  const currentUid = useAuthStore(s => s.user?.uid);
  // ---- grant ledger state ----
  const [grants, setGrants] = useState<PlatformGrantRow[]>([]);
  const [loadingGrants, setLoadingGrants] = useState(true);
  const [includeEnded, setIncludeEnded] = useState(false);
  const [busyGrantId, setBusyGrantId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<{ key: string; result: GrantPreviewResult } | null>(null);

  // create form
  const [grantEmail, setGrantEmail] = useState('');
  const [grantKind, setGrantKind] = useState<(typeof KINDS)[number]['id']>('tester');
  const [grantLevel, setGrantLevel] = useState<'full' | 'growth' | 'pro'>('full');
  const [grantScope, setGrantScope] = useState<(typeof SCOPES)[number]['id']>('all_owned_workspaces');
  const [grantDuration, setGrantDuration] = useState('');
  const [grantAiCredits, setGrantAiCredits] = useState('');
  const [grantReason, setGrantReason] = useState('');
  const [workspaceOptions, setWorkspaceOptions] = useState<GrantableWorkspace[]>([]);
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = useState<string[]>([]);
  const [workspaceLookupEmail, setWorkspaceLookupEmail] = useState('');
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(false);

  // extend dialog state (null = closed)
  const [extending, setExtending] = useState<{ grantId: string; email: string } | null>(null);
  const [extendExpiry, setExtendExpiry] = useState('');
  const [extendReason, setExtendReason] = useState('');

  // ---- admin management state ----
  const [admins, setAdmins] = useState<PlatformAdminRow[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(true);
  const [adminEmail, setAdminEmail] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);

  // plan-override form (canonical audited endpoint; replaces the retired give-access preset)
  const [overrideEmail, setOverrideEmail] = useState('');
  const [overrideLevel, setOverrideLevel] = useState<'pro' | 'growth' | 'none'>('pro');
  const [overrideBusy, setOverrideBusy] = useState(false);
  const overrideSeq = useRef(0);

  // monotonic guards so a slow response never applies over a newer action
  const grantListSeq = useRef(0);
  const createSeq = useRef(0);
  const previewSeq = useRef(0);
  const revokeSeq = useRef(0);
  const extendSeq = useRef(0);
  const workspaceLookupSeq = useRef(0);
  const adminSeq = useRef(0);
  const adminListSeq = useRef(0);
  const mountedRef = useRef(true);
  const operationIds = useRef(new Map<string, { payload: string; id: string }>());
  const operationIdFor = (key: string, payload: unknown) => {
    const fingerprint = JSON.stringify(payload);
    const previous = operationIds.current.get(key);
    if (previous?.payload === fingerprint) return previous.id;
    const id = crypto.randomUUID();
    operationIds.current.set(key, { payload: fingerprint, id });
    return id;
  };
  const clearOperationId = (key: string) => { operationIds.current.delete(key); };

  const loadGrants = useCallback(async function fetchGrants() {
    const seq = ++grantListSeq.current;
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}?${new URLSearchParams({ includeEnded: String(includeEnded) })}`);
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || seq !== grantListSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || adminWords.t('grantManagementPanel.couldNotLoadAccessGrants'));
      if (Array.isArray(data?.data)) setGrants(data.data as PlatformGrantRow[]);
    } catch (err) {
      if (!mountedRef.current || seq !== grantListSeq.current) return;
      toast.error(err instanceof Error ? err.message : adminWords.t('grantManagementPanel.couldNotLoadAccessGrants'));
    } finally {
      if (mountedRef.current && seq === grantListSeq.current) setLoadingGrants(false);
    }
  }, [includeEnded]);

  const loadAdmins = useCallback(async function fetchPlatformAdmins() {
    const seq = ++adminListSeq.current;
    try {
      const res = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}?${new URLSearchParams({ role: 'admin' })}`);
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || seq !== adminListSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || adminWords.t('grantManagementPanel.couldNotLoadPlatformAdmins'));
      if (Array.isArray(data?.users)) setAdmins(data.users as PlatformAdminRow[]);
    } catch (err) {
      if (!mountedRef.current || seq !== adminListSeq.current) return;
      toast.error(err instanceof Error ? err.message : adminWords.t('grantManagementPanel.couldNotLoadPlatformAdmins'));
    } finally {
      if (mountedRef.current && seq === adminListSeq.current) setLoadingAdmins(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    // Initial load: inline (async .then chain) so the effect body itself never calls setState
    // synchronously — the same shape the retired GiveAccessPanel used.
    void fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}?${new URLSearchParams({ includeEnded: String(includeEnded) })}`)
      .then(async res => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (active && ok && Array.isArray(data?.data)) setGrants(data.data as PlatformGrantRow[]);
      })
      .catch(() => undefined)
      .finally(() => { if (active) setLoadingGrants(false); });
    void fetchWithAuth(`${ADMIN_USERS_ENDPOINT}?${new URLSearchParams({ role: 'admin' })}`)
      .then(async res => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (active && ok && Array.isArray(data?.users)) setAdmins(data.users as PlatformAdminRow[]);
      })
      .catch(() => undefined)
      .finally(() => { if (active) setLoadingAdmins(false); });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [includeEnded]);

  const loadOwnedWorkspaces = async () => {
    const email = grantEmail.trim().toLowerCase();
    if (!email) { toast.error(t('grantManagementPanel.enterAccountEmailFirst')); return; }
    const requestId = ++workspaceLookupSeq.current;
    setLoadingWorkspaces(true);
    try {
      // Use the canonical directory to resolve the verified account, then its existing safe detail
      // projection. No customer transactions or other private bookkeeping data are requested.
      const listRes = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}?${new URLSearchParams({ search: email, limit: '100' })}`);
      const listData = await listRes.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== workspaceLookupSeq.current) return;
      if (!listRes.ok) throw new Error(listData?.message || t('grantManagementPanel.couldNotFindAccount'));
      const candidates = [...(Array.isArray(listData?.users) ? listData.users : []), ...(Array.isArray(listData?.orphaned) ? listData.orphaned : [])] as Array<{ uid: string; email?: string | null }>;
      const target = candidates.find(user => user.email?.trim().toLowerCase() === email);
      if (!target?.uid) throw new Error(t('grantManagementPanel.noExactAccountMatchWas'));
      const detailRes = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}/${encodeURIComponent(target.uid)}`);
      const detailData = await detailRes.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== workspaceLookupSeq.current) return;
      if (!detailRes.ok) throw new Error(detailData?.message || t('grantManagementPanel.couldNotLoadAccountWorkspaces'));
      const workspaces = (Array.isArray(detailData?.data?.workspaces) ? detailData.data.workspaces : []) as GrantableWorkspace[];
      setWorkspaceOptions(workspaces.filter(workspace => workspace.relationship === 'owner'));
      setSelectedWorkspaceIds([]);
      setWorkspaceLookupEmail(email);
    } catch (err) {
      if (!mountedRef.current || requestId !== workspaceLookupSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.couldNotLoadAccountWorkspaces'));
    } finally {
      if (mountedRef.current && requestId === workspaceLookupSeq.current) setLoadingWorkspaces(false);
    }
  };

  const previewPayload = (): Record<string, unknown> | null => {
    const normalizedEmail = grantEmail.trim().toLowerCase();
    if (!normalizedEmail) { toast.error(t('grantManagementPanel.enterAccountEmailFirst')); return null; }
    if (grantScope === 'selected_workspaces' && (workspaceLookupEmail !== normalizedEmail || selectedWorkspaceIds.length === 0)) {
      toast.error(t('grantManagementPanel.loadAccountsWorkspacesSelectLeast'));
      return null;
    }
    return {
      email: normalizedEmail,
      kind: grantKind,
      ...(grantKind === 'complimentary' ? { level: grantLevel } : {}),
      scope: grantScope,
      ...(grantScope === 'selected_workspaces' ? { workspaceIds: selectedWorkspaceIds } : {}),
      ...(grantDuration ? { durationDays: Number(grantDuration) } : {}),
      ...(grantAiCredits.trim() ? { aiCredits: Number(grantAiCredits) } : {}),
    };
  };

  const formPreviewKey = JSON.stringify({
    email: grantEmail.trim().toLowerCase(), kind: grantKind,
    level: grantKind === 'complimentary' ? grantLevel : undefined,
    scope: grantScope,
    workspaceIds: grantScope === 'selected_workspaces' ? [...selectedWorkspaceIds].sort((a, b) => a.localeCompare(b)) : [],
    durationDays: grantDuration ? Number(grantDuration) : undefined,
    aiCredits: grantAiCredits.trim() ? Number(grantAiCredits) : undefined,
  });

  const submitPreview = async () => {
    if (previewing) return;
    const body = previewPayload();
    if (!body) return;
    const requestId = ++previewSeq.current;
    const previewKey = formPreviewKey;
    setPreviewing(true);
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== previewSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.grantEffectCouldNotBe'));
      const result = (data?.data || null) as GrantPreviewResult | null;
      setPreview(result ? { key: previewKey, result } : null);
    } catch (err) {
      if (!mountedRef.current || requestId !== previewSeq.current) return;
      setPreview(null);
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.grantEffectCouldNotBe'));
    } finally {
      if (mountedRef.current && requestId === previewSeq.current) setPreviewing(false);
    }
  };

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    const normalizedEmail = grantEmail.trim().toLowerCase();
    const currentPreview = preview && preview.key === formPreviewKey ? preview.result : null;
    if (!currentPreview?.ok) { toast.error(t('grantManagementPanel.previewGrantEffectFirstConfirm')); return; }
    if (grantReason.trim().length < 8) { toast.error(t('grantManagementPanel.reasonLeast8CharactersRequired')); return; }
    if (grantScope === 'selected_workspaces' && (workspaceLookupEmail !== normalizedEmail || selectedWorkspaceIds.length === 0)) { toast.error(t('grantManagementPanel.loadAccountsWorkspacesSelectLeast2')); return; }
    const requestId = ++createSeq.current;
    // One operation id per submission payload; an unchanged retry reuses it, while a changed
    // payload gets a fresh id. The id is cleared only after a committed response.
    const body: Record<string, unknown> = {
      email: normalizedEmail,
      kind: grantKind,
      ...(grantKind === 'complimentary' ? { level: grantLevel } : {}),
      scope: grantScope,
      ...(grantScope === 'selected_workspaces' ? { workspaceIds: selectedWorkspaceIds } : {}),
      reason: grantReason.trim(),
    };
    if (grantDuration) body.durationDays = Number(grantDuration);
    if (grantAiCredits.trim()) body.aiCredits = Number(grantAiCredits);
    body.previewId = currentPreview.previewId;
    body.operationId = operationIdFor('grant-create', body);
    setCreating(true);
    try {
      const res = await fetchWithAuth(PLATFORM_GRANTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== createSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.grantCouldNotBeCreated'));
      clearOperationId('grant-create');
      const result = data.data || {};
      const names = (result.workspaces as { name: string }[] | undefined)?.map(w => w.name) ?? [];
      if (names.length) {
        toast.success(t('grantManagementPanel.grantCreated', { names: names.join(', ') }));
      } else if (result.coversFutureWorkspaces) {
        toast.success(t(result.noAccountYet ? 'grantManagementPanel.accessWaits' : 'grantManagementPanel.grantCreatedOwnsNoWorkspace', { grantEmail }));
      } else {
        toast.success(t('grantManagementPanel.grantCreated2'));
      }
      if (Array.isArray(result.rejectedWorkspaceIds) && result.rejectedWorkspaceIds.length) {
        toast.warning(t('grantManagementPanel.notCoveredNotOwned', { rejectedWorkspaceIds: String(result.rejectedWorkspaceIds.join(', ')) }));
      }
      if (Array.isArray(result.stillBilled) && result.stillBilled.length) {
        toast.warning(t('grantManagementPanel.stillHasPaidStripeSubscription', { stillBilled: String(result.stillBilled.join(', ')) }));
      }
      setPreview(null);
      setGrantEmail(''); setGrantReason(''); setGrantDuration(''); setGrantAiCredits('');
      setWorkspaceOptions([]); setSelectedWorkspaceIds([]); setWorkspaceLookupEmail('');
      await loadGrants();
    } catch (err) {
      if (!mountedRef.current || requestId !== createSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.grantCouldNotBeCreated'));
    } finally {
      if (mountedRef.current && requestId === createSeq.current) setCreating(false);
    }
  };

  const revokeGrant = async (grant: PlatformGrantRow) => {
    const label = grant.email || grant.uid;
    if (!window.confirm(t('grantManagementPanel.revokeGrantWorkspacesCoveredStop', { kind: grant.kind, label }))) return;
    const reason = window.prompt(t('grantManagementPanel.reasonRevokingSGrantRequired', { label }));
    if (reason === null) return;
    const trimmed = reason.trim();
    if (trimmed.length < 8) { toast.error(t('grantManagementPanel.reasonLeast8CharactersRequired2')); return; }
    const requestId = ++revokeSeq.current;
    const operationKey = `grant-revoke:${grant.id}`;
    const payload = { reason: trimmed };
    setBusyGrantId(grant.id);
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}/${grant.id}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, operationId: operationIdFor(operationKey, payload) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== revokeSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.grantCouldNotBeRevoked'));
      clearOperationId(operationKey);
      const result = data.data || {};
      const names = (result.workspaces as { name: string }[] | undefined)?.map(w => w.name) ?? [];
      toast.success(names.length ? t('grantManagementPanel.grantRevoked', { names: names.join(', ') }) : t('grantManagementPanel.grantRevoked2'));
      if (Array.isArray(result.stillBypassed) && result.stillBypassed.length) {
        toast.warning(t('grantManagementPanel.stillBypassedAnotherActiveGrant', { stillBypassed: String(result.stillBypassed.join(', ')) }));
      }
      await loadGrants();
    } catch (err) {
      if (!mountedRef.current || requestId !== revokeSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.grantCouldNotBeRevoked'));
    } finally {
      if (mountedRef.current && requestId === revokeSeq.current) setBusyGrantId(null);
    }
  };

  const openExtend = (grant: PlatformGrantRow) => {
    setExtending({ grantId: grant.id, email: grant.email || grant.uid });
    setExtendExpiry('');
    setExtendReason('');
  };

  const submitExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extending) return;
    const grantBeingExtended = extending;
    if (!extendExpiry) { toast.error(t('grantManagementPanel.chooseNewExpiryDateExtend')); return; }
    const reason = extendReason.trim();
    if (reason.length < 8) { toast.error(t('grantManagementPanel.reasonLeast8CharactersRequired')); return; }
    const expiry = new Date(extendExpiry);
    if (!Number.isFinite(expiry.getTime())) {
      toast.error(t('grantManagementPanel.chooseValidExpiryDateServer'));
      return;
    }
    const requestId = ++extendSeq.current;
    const operationKey = `grant-extend:${grantBeingExtended.grantId}`;
    const payload = { expiresAt: expiry.toISOString(), reason };
    setBusyGrantId(grantBeingExtended.grantId);
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}/${grantBeingExtended.grantId}/extend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, operationId: operationIdFor(operationKey, payload) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== extendSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.grantCouldNotBeExtended'));
      clearOperationId(operationKey);
      toast.success(t('grantManagementPanel.grantExtended', { email: grantBeingExtended.email }));
      setExtending(null);
      await loadGrants();
    } catch (err) {
      if (!mountedRef.current || requestId !== extendSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.grantCouldNotBeExtended'));
    } finally {
      if (mountedRef.current && requestId === extendSeq.current) setBusyGrantId(null);
    }
  };

  const grantAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = adminEmail.trim().toLowerCase();
    if (adminBusy || !targetEmail) return;
    if (!window.confirm(t('grantManagementPanel.makePlatformAdminTheyWill', { targetEmail }))) return;
    const requestId = ++adminSeq.current;
    const operationKey = 'platform-admin-grant';
    const payload = { email: targetEmail, role: 'admin' };
    setAdminBusy(true);
    try {
      // canonical admin role path: resolve the verified account, then PUT .../users/:uid/role
      const listRes = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}?${new URLSearchParams({ search: targetEmail, limit: '100' })}`);
      const listData = await listRes.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      if (!listRes.ok) throw new Error(listData?.message || t('grantManagementPanel.couldNotFindAccount'));
      const candidates = [...(Array.isArray(listData?.users) ? listData.users : []), ...(Array.isArray(listData?.orphaned) ? listData.orphaned : [])] as Array<{ uid: string; email?: string | null }>;
      const target = candidates.find(u => u.email?.trim().toLowerCase() === targetEmail);
      if (!target?.uid) throw new Error(t('grantManagementPanel.noExactAccountMatchWas'));
      const res = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}/${encodeURIComponent(target.uid)}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Operation-Id': operationIdFor(operationKey, payload) },
        body: JSON.stringify({ role: 'admin' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.platformAdminRightsCouldNot'));
      if (data?.data?.madeAdmin !== true) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.platformAdminRightsCouldNot'));
      clearOperationId(operationKey);
      toast.success(t('grantManagementPanel.nowPlatformAdmin', { targetEmail }));
      setAdminEmail('');
      await loadAdmins();
    } catch (err) {
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.platformAdminRightsCouldNot'));
    } finally {
      if (mountedRef.current && requestId === adminSeq.current) setAdminBusy(false);
    }
  };

  const revokeAdminByEmail = async (admin: PlatformAdminRow) => {
    const trimmed = admin.email.trim();
    if (!trimmed || adminBusy) return;
    if (!window.confirm(t('grantManagementPanel.removePlatformAdminRightsFrom', { trimmed }))) return;
    const requestId = ++adminSeq.current;
    const operationKey = `platform-admin-revoke:${trimmed.toLowerCase()}`;
    const payload = { uid: admin.uid, email: trimmed, role: 'client' };
    setAdminBusy(true);
    try {
      const res = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}/${encodeURIComponent(admin.uid)}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Operation-Id': operationIdFor(operationKey, payload) },
        body: JSON.stringify({ role: 'client' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      if (!res.ok) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.adminRightsCouldNotBe'));
      // res.ok alone is not enough (review P1): a revocation that did not commit is a failure.
      if (data?.data?.removedAdmin !== true) throw new Error(serverAnswer(data?.message) || t('grantManagementPanel.adminRightsCouldNotBe'));
      clearOperationId(operationKey);
      toast.success(t('grantManagementPanel.removedPlatformAdminRightsFrom', { trimmed }));
      await loadAdmins();
    } catch (err) {
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.adminRightsCouldNotBe'));
    } finally {
      if (mountedRef.current && requestId === adminSeq.current) setAdminBusy(false);
    }
  };

  const formatWhen = (iso?: string | null) => {
    if (!iso) return t('grantManagementPanel.noExpiry');
    const when = new Date(iso);
    if (Number.isNaN(when.getTime())) return iso;
    return when.toLocaleString(screenLocale());
  };

  const submitOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = overrideEmail.trim().toLowerCase();
    const level = overrideLevel;
    if (overrideBusy || !targetEmail) return;
    if (!window.confirm(t('grantManagementPanel.setSPlanAuditedPlan', { targetEmail, level }))) return;
    const reason = window.prompt(t('grantManagementPanel.reasonChangingSCommercialPlan', { targetEmail }));
    if (reason === null) return;
    if (reason.trim().length < 8) { toast.error(t('grantManagementPanel.reasonLeast8CharactersRequired')); return; }
    const requestId = ++overrideSeq.current;
    const operationKey = 'commercial-plan-override';
    const payload = { email: targetEmail, level, reason: reason.trim() };
    setOverrideBusy(true);
    try {
      const res = await fetchWithAuth(PLAN_OVERRIDES_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, operationId: operationIdFor(operationKey, payload) }),
      });
      const raw = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== overrideSeq.current) return;
      if (!res.ok) throw new Error(raw?.message || t('grantManagementPanel.planCouldNotBeChanged'));
      clearOperationId(operationKey);
      const data = raw?.data || raw;
      const names = (data.workspaces as { name: string }[] | undefined)?.map(w => w.name) ?? [];
      if (names.length) toast.success(t('grantManagementPanel.planSet', { level, names: names.join(', ') }));
      else toast.warning(t('grantManagementPanel.noOwnedWorkspacesWereChanged', { targetEmail }));
      if (Array.isArray(data.stillBilled) && data.stillBilled.length) {
        toast.warning(t('grantManagementPanel.paidStripeSubscriptionsWereNot', { stillBilled: String(data.stillBilled.join(', ')) }));
      }
      setOverrideEmail('');
    } catch (err) {
      if (!mountedRef.current || requestId !== overrideSeq.current) return;
      toast.error(err instanceof Error ? err.message : t('grantManagementPanel.planCouldNotBeChanged'));
    } finally {
      if (mountedRef.current && requestId === overrideSeq.current) setOverrideBusy(false);
    }
  };

  const activePreview = preview && preview.key === formPreviewKey ? preview.result : null;
  return (
    <div className="space-y-6">
      {/* B3: create a grant */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={ids.createTitle}>
        <h2 id={ids.createTitle} className="text-sm font-bold text-[var(--text)]">{t('grantManagementPanel.grantAccess')}</h2>
        <form onSubmit={submitCreate} className="space-y-3">
          <div className="flex flex-wrap gap-3 items-end">
            <label htmlFor={ids.grantEmail} className="text-xs text-[var(--muted)] flex flex-col gap-1 min-w-[200px]">{t('adminOperationsPanel.email')}
              <input id={ids.grantEmail} type="email" required value={grantEmail} onChange={e => {
                setGrantEmail(e.target.value);
                workspaceLookupSeq.current += 1;
                setWorkspaceOptions([]); setSelectedWorkspaceIds([]); setWorkspaceLookupEmail(''); setLoadingWorkspaces(false);
              }} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <label htmlFor={ids.grantKind} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.kind')}
              <select id={ids.grantKind} value={grantKind} onChange={e => setGrantKind(e.target.value as typeof grantKind)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
                {KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}
              </select>
            </label>
            {grantKind === 'complimentary' && (
              <label htmlFor={ids.grantLevel} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.planLevel')}
                <select id={ids.grantLevel} value={grantLevel} onChange={e => setGrantLevel(e.target.value as typeof grantLevel)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
                  <option value="full">{t('grantManagementPanel.fullEnterpriseMeter')}</option>
                  <option value="growth">{t('grantManagementPanel.growth')}</option>
                  <option value="pro">{t('grantManagementPanel.pro')}</option>
                </select>
              </label>
            )}
            <label htmlFor={ids.grantScope} className="text-xs text-[var(--muted)] flex flex-col gap-1 min-w-[240px]">{t('grantManagementPanel.scope')}
              <select id={ids.grantScope} value={grantScope} onChange={e => { setGrantScope(e.target.value as typeof grantScope); setSelectedWorkspaceIds([]); }} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
                {SCOPES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <label htmlFor={ids.grantDuration} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.expiresDaysOptional')}
              <input id={ids.grantDuration} type="number" min={1} max={3650} value={grantDuration} onChange={e => setGrantDuration(e.target.value)} placeholder={t('grantManagementPanel.leaveEmptyNoExpiry')} className="input-field min-h-11 w-28 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <label htmlFor={`${ids.grantDuration}-credits`} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.aiCreditsOptionalOneMonth')}
              <input id={`${ids.grantDuration}-credits`} type="number" min={1} max={10000000} step={1} value={grantAiCredits} onChange={e => setGrantAiCredits(e.target.value)} placeholder={t('grantManagementPanel.emptyNone')} className="input-field min-h-11 w-36 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <button type="button" onClick={() => void submitPreview()} disabled={previewing || creating || !grantEmail} className="min-h-11 px-4 rounded-lg border border-[var(--line)] text-[var(--text)] text-xs font-bold disabled:opacity-50">{previewing ? t('grantManagementPanel.previewing') : t('grantManagementPanel.previewEffect')}</button>
            <button type="submit" disabled={creating || !grantEmail || !activePreview?.ok} title={!activePreview?.ok ? t('grantManagementPanel.previewGrantEffectFirst') : undefined} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{creating ? t('grantManagementPanel.creating') : t('grantManagementPanel.grantAccess')}</button>
          </div>
          {activePreview && (
            <div role="region" aria-label={t('grantManagementPanel.grantEffectPreview')} className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2 text-xs">
              <p className="font-bold text-[var(--text)]">{t('grantManagementPanel.beforeAfterGrant')}</p>
              {!activePreview.ok && <p role="alert" className="text-[var(--neg)]">{activePreview.blockingReason || t('grantManagementPanel.grantWouldChangeNothing')}</p>}
              {activePreview.coversFutureWorkspaces && <p className="text-[var(--muted)]">{t('grantManagementPanel.coversAllWorkspacesPersonOwns')}</p>}
              {activePreview.rejectedWorkspaceIds.length > 0 && <p className="text-[var(--warn)]">{t('grantManagementPanel.notOwnedNotCovered', { rejectedWorkspaceIds: activePreview.rejectedWorkspaceIds.join(', ') })}</p>}
              {activePreview.workspaces.length === 0 && activePreview.ok && <p className="text-[var(--muted)]">{t(activePreview.noAccountYet ? 'grantManagementPanel.noAccountYet' : 'grantManagementPanel.theyOwnNoWorkspaceYet')}</p>}
              {activePreview.workspaces.length > 0 && (
                <ul className="space-y-1">
                  {activePreview.workspaces.map(w => (
                    <li key={w.id}>
                      <span className="font-bold">{w.name}</span>:{' '}
                      {w.before.effectivePlan} ({w.before.planSource}){w.before.billingBypassed && <>{t('grantManagementPanel.billingBypassed')}</>} →{' '}
                      {w.after.effectivePlan} ({w.after.planSource}){w.after.billingBypassed && <>{t('grantManagementPanel.billingBypassed')}</>}
                      {w.after.tester && !w.before.tester && <>{t('grantManagementPanel.testerLabel')}</>}
                      {(typeof w.before.aiCreditsGranted === 'number' || typeof w.after.aiCreditsGranted === 'number')
                        && <>{t('grantManagementPanel.aiCredits', { aiCreditsGranted: w.before.aiCreditsGranted ?? 0, aiCreditsGranted2: w.after.aiCreditsGranted ?? 0 })}</>}
                    </li>
                  ))}
                </ul>
              )}
              {activePreview.aiCredits && activePreview.aiCredits.grant > 0 && (
                <p className="text-[var(--muted)]"><bdi>{activePreview.aiCredits.grant.toLocaleString(screenLocale())}</bdi> {t('grantManagementPanel.aiCreditsEachCoveredWorkspace', { month: activePreview.aiCredits.month, appliesTo: activePreview.aiCredits.appliesTo })}</p>
              )}
              {activePreview.stillBilled.length > 0 && <p className="text-[var(--warn)]">{t('grantManagementPanel.stripeSubscriptionsStayActiveStill', { stillBilled: activePreview.stillBilled.join(', ') })}</p>}
              {activePreview.expiresAt && !activePreview.noAccountYet && <p className="text-[var(--muted)]">{t('grantManagementPanel.ends', { when: formatWhen(activePreview.expiresAt) })}</p>}
            </div>
          )}
          {grantScope === 'selected_workspaces' && (
            <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void loadOwnedWorkspaces()} disabled={loadingWorkspaces || !grantEmail.trim()} className="min-h-11 px-3 rounded-lg border border-[var(--line)] text-xs font-bold text-[var(--text)] disabled:opacity-50">
                  {loadingWorkspaces ? t('grantManagementPanel.loadingWorkspaces') : t('grantManagementPanel.loadOwnedWorkspaces')}
                </button>
                {workspaceLookupEmail && <span className="text-xs text-[var(--muted)]">{t('grantManagementPanel.loaded', { workspaceLookupEmail })}</span>}
              </div>
              {workspaceLookupEmail === grantEmail.trim().toLowerCase() && workspaceOptions.length === 0 && !loadingWorkspaces && (
                <p className="text-xs text-[var(--muted)]">{t('grantManagementPanel.noOwnedWorkspacesFoundUse')}</p>
              )}
              <div className="space-y-2">
                {workspaceOptions.map(workspace => (
                  <label key={workspace.id} className="flex items-start gap-2 text-xs text-[var(--text)]">
                    <input
                      type="checkbox"
                      aria-label={t('grantManagementPanel.select', { name: workspace.name, id: workspace.id })}
                      checked={selectedWorkspaceIds.includes(workspace.id)}
                      onChange={e => setSelectedWorkspaceIds(current => e.target.checked ? [...current, workspace.id] : current.filter(id => id !== workspace.id))}
                      className="mt-1"
                    />
                    <span>
                      <span className="font-bold">{workspace.name}</span> <span className="font-mono text-[var(--muted)]">{workspace.id}</span>
                      <span className="block text-[var(--muted)]">
                        {t('grantManagementPanel.currentMeterPaidSubscription', { effectivePlan: workspace.entitlement?.effectivePlan || workspace.plan || t('grantManagementPanel.unknown'), value: workspace.entitlement?.planSource ? ` (${workspace.entitlement.planSource})` : '', subscriptionStatus: workspace.subscription?.subscriptionStatus || t('grantManagementPanel.noneReported'), value2: workspace.subscription?.paymentStatus ? ` / ${workspace.subscription.paymentStatus}` : '' })}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <label htmlFor={ids.grantReason} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.reasonRequiredLeast8Characters')}
            <input id={ids.grantReason} type="text" required minLength={8} value={grantReason} onChange={e => setGrantReason(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
        </form>
      </section>

      {/* E7: active tester cohort — purpose, dates and environment label, separate from real customer / paid status */}

      {grants.some(g => g.kind === 'tester' && g.status === 'active') && (
        <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2" aria-labelledby={`${ids.grantsTitle}-cohort`}>
          <h2 id={`${ids.grantsTitle}-cohort`} className="text-sm font-bold text-[var(--text)]">{t('adminOperationsPanel.testerCohort')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('grantManagementPanel.testerGrantsApplyPersonsLive')}</p>
          <ul aria-label={t('grantManagementPanel.activeTesterCohort')} className="space-y-1 text-xs text-[var(--text)]">
            {grants.filter(g => g.kind === 'tester' && g.status === 'active').map(g => (
              <li key={g.id}>
                <bdi>{g.purpose ? t('grantManagementPanel.startedEndsPurposeLiveAccount', { email: g.email || g.uid, when: formatWhen(g.grantedAt), when2: formatWhen(g.expiresAt), purpose: g.purpose }) : t('grantManagementPanel.startedEndsNoPurposeRecorded', { email: g.email || g.uid, when: formatWhen(g.grantedAt), when2: formatWhen(g.expiresAt) })}</bdi>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* B3: the grant ledger */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={ids.grantsTitle}>
        <div className="flex items-center justify-between gap-2">
          <h2 id={ids.grantsTitle} className="text-sm font-bold text-[var(--text)]">{t('grantManagementPanel.accessGrants')}</h2>
          <label htmlFor={ids.grantsToggle} className="text-xs text-[var(--muted)] flex items-center gap-2">
            <input id={ids.grantsToggle} type="checkbox" checked={includeEnded} onChange={e => { setIncludeEnded(e.target.checked); void loadGrants(); }} />
            {t('grantManagementPanel.showEndedGrants')}
          </label>
        </div>
        {loadingGrants && <p className="text-xs text-[var(--muted)]">{t('grantManagementPanel.loadingAccessGrants')}</p>}
        {!loadingGrants && grants.length === 0 && <p className="text-xs text-[var(--muted)]">{t('grantManagementPanel.noAccessGrantsRecorded')}</p>}
        {grants.length > 0 && (
          <ul aria-label={t('grantManagementPanel.accessGrants')} className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--panel)] text-xs">
            {grants.map(g => {
              const label = g.email || g.uid;
              const isBusy = busyGrantId === g.id;
              const ended = g.status !== 'active' && g.status !== 'waiting';
              return (
                <li key={g.id} className="px-3 py-2 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--text)] font-medium">
                      <bdi>{label}</bdi>
                      <span className={`ml-2 text-xs font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full border ${ended ? 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)]' : 'bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30'}`}>{stateWord(g.status)}</span>
                      <span className="ml-2 text-[var(--muted)]">{g.scope === 'all_owned_workspaces' ? t('grantManagementPanel.allOwned', { kind: g.kind, value: g.level ? ` · ${g.level}` : '' }) : t('grantManagementPanel.selected', { kind: g.kind, value: g.level ? ` · ${g.level}` : '', count: g.workspaceIds?.length ?? 0 })}</span>
                    </span>
                    <span className="text-[var(--muted)]">{g.status === 'waiting' && g.durationDays ? t('grantManagementPanel.daysFromAccount', { days: g.durationDays }) : t('grantManagementPanel.expires', { when: formatWhen(g.expiresAt) })}</span>
                  </div>
                  <p className="text-[var(--muted)]">{g.reason}{g.purpose ? ` — ${g.purpose}` : ''}</p>
                  {!ended && (
                    <div className="flex gap-2">
                      <button type="button" hidden={g.status === 'waiting'} disabled={isBusy} onClick={() => openExtend(g)} className="px-2.5 py-1 rounded-md border border-[var(--line)] text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50">{t('grantManagementPanel.extend')}</button>
                      <button type="button" disabled={isBusy} onClick={() => void revokeGrant(g)} className="px-2.5 py-1 rounded-md border border-[var(--neg)]/30 text-[var(--neg)] hover:bg-[var(--neg)]/10 disabled:opacity-50">{t('adminOperationsPanel.revoke')}</button>
                    </div>
                  )}
                  {ended && g.revokeReason && <p className="text-[var(--muted)]">{t('grantManagementPanel.revoked', { revokeReason: g.revokeReason })}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* extend dialog */}
      {extending && (
        <div className="fixed inset-0 bg-[var(--surface)]/60 flex items-center justify-center z-[250] p-4" role="dialog" aria-modal="true" aria-labelledby={`${ids.grantsTitle}-extend`}>
          <form onSubmit={submitExtend} className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] shadow-2xl p-6 space-y-4 w-full max-w-sm">
            <h3 id={`${ids.grantsTitle}-extend`} className="text-sm font-bold text-[var(--text)]">{t('grantManagementPanel.extendGrant', { email: extending.email })}</h3>
            <label htmlFor={`${ids.grantDuration}-ext`} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.newExpiryDate')}
              <input id={`${ids.grantDuration}-ext`} type="datetime-local" required value={extendExpiry} onChange={e => setExtendExpiry(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <label htmlFor={`${ids.grantReason}-ext`} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.reasonRequiredLeast8Characters2')}
              <input id={`${ids.grantReason}-ext`} type="text" required minLength={8} value={extendReason} onChange={e => setExtendReason(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setExtending(null)} className="px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold text-[var(--muted)]">{t('grantManagementPanel.cancel')}</button>
              <button type="submit" disabled={busyGrantId === extending.grantId} className="px-4 py-1.5 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{t('grantManagementPanel.extend')}</button>
            </div>
          </form>
        </div>
      )}

      {/* B6: the audited plan-override path (pro/growth/none), kept here so retiring the legacy
          panel does not drop the capability. Distinct from grants: it sets the commercial plan meter. */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={`${ids.createTitle}-override`}>
        <h2 id={`${ids.createTitle}-override`} className="text-sm font-bold text-[var(--text)]">{t('grantManagementPanel.setCommercialPlan')}</h2>
        <form onSubmit={submitOverride} className="flex flex-wrap gap-3 items-end">
          <label htmlFor={`${ids.grantEmail}-override`} className="text-xs text-[var(--muted)] flex flex-col gap-1 min-w-[200px]">{t('adminOperationsPanel.email')}
            <input id={`${ids.grantEmail}-override`} type="email" required value={overrideEmail} onChange={e => setOverrideEmail(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
          <label htmlFor={`${ids.grantKind}-override`} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('grantManagementPanel.plan')}
            <select id={`${ids.grantKind}-override`} value={overrideLevel} onChange={e => setOverrideLevel(e.target.value as typeof overrideLevel)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
              <option value="pro">{t('grantManagementPanel.pro')}</option>
              <option value="growth">{t('grantManagementPanel.growth')}</option>
              <option value="none">{t('grantManagementPanel.takeAccessAwayFree')}</option>
            </select>
          </label>
          <button type="submit" disabled={overrideBusy || !overrideEmail} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{overrideBusy ? t('grantManagementPanel.saving') : t('grantManagementPanel.setPlan')}</button>
        </form>
      </section>

      {/* B4: platform admin management */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={ids.adminsTitle}>
        <h2 id={ids.adminsTitle} className="text-sm font-bold text-[var(--text)]">{t('grantManagementPanel.platformAdmins')}</h2>
        <form onSubmit={grantAdmin} className="flex flex-wrap gap-3 items-end">
          <label htmlFor={ids.adminEmail} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('adminOperationsPanel.email')}
            <input id={ids.adminEmail} type="email" required value={adminEmail} onChange={e => setAdminEmail(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
          <button type="submit" disabled={adminBusy || !adminEmail} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{adminBusy ? t('grantManagementPanel.saving') : t('grantManagementPanel.makeAdmin')}</button>
        </form>
        {loadingAdmins && <p className="text-xs text-[var(--muted)]">{t('grantManagementPanel.loadingPlatformAdmins')}</p>}
        {!loadingAdmins && admins.length === 0 && <p className="text-xs text-[var(--muted)]">{t('grantManagementPanel.noPlatformAdminsRecordedYet')}</p>}
        {admins.length > 0 && (
          <ul aria-label={t('grantManagementPanel.platformAdmins')} className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--panel)] text-xs">
            {admins.map(admin => {
              const isSelf = Boolean(currentUid && admin.uid === currentUid);
              const labelEmail = admin.email || admin.uid;
              return (
                <li key={admin.uid} className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--text)] font-medium"><bdi>{labelEmail}</bdi>{isSelf && <span className="ml-2 text-[var(--muted)]">{t('grantManagementPanel.you')}</span>}</span>
                  {!isSelf && admin.email && (
                    <button type="button" disabled={adminBusy} onClick={() => void revokeAdminByEmail(admin)} className="text-[var(--neg)] hover:underline disabled:opacity-50">{t('grantManagementPanel.remove')}<span className="sr-only"> {admin.email}</span></button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
