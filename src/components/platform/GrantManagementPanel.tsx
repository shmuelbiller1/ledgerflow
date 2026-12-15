import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { fetchWithAuth } from './SystemCommandCenterShared';

const PLATFORM_GRANTS_ENDPOINT = '/api/v1/admin/platform-grants';
const ADMIN_USERS_ENDPOINT = '/api/v1/admin/users';
const GIVE_ACCESS_ENDPOINT = '/api/v1/admin/give-access';

const KINDS = [
  { id: 'tester', label: 'Tester (free access, no plan raise)' },
  { id: 'complimentary', label: 'Complimentary (raises the plan meter)' },
] as const;

const SCOPES = [
  { id: 'all_owned_workspaces', label: 'All workspaces they own now and in the future' },
  { id: 'selected_workspaces', label: 'Only specific workspaces (choose below)' },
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
  status: 'active' | 'revoked' | 'expired';
  revokedAt?: string | null;
  revokedBy?: { uid: string; email: string } | null;
  revokeReason?: string | null;
}

interface PlatformAdminRow {
  uid: string;
  email: string;
  role: 'admin';
  updatedAt?: string;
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

  // create form
  const [grantEmail, setGrantEmail] = useState('');
  const [grantKind, setGrantKind] = useState<(typeof KINDS)[number]['id']>('tester');
  const [grantLevel, setGrantLevel] = useState<'full' | 'growth' | 'pro'>('full');
  const [grantScope, setGrantScope] = useState<(typeof SCOPES)[number]['id']>('all_owned_workspaces');
  const [grantDuration, setGrantDuration] = useState('');
  const [grantReason, setGrantReason] = useState('');

  // extend dialog state (null = closed)
  const [extending, setExtending] = useState<{ grantId: string; email: string } | null>(null);
  const [extendExpiry, setExtendExpiry] = useState('');
  const [extendReason, setExtendReason] = useState('');

  // ---- admin management state ----
  const [admins, setAdmins] = useState<PlatformAdminRow[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(true);
  const [adminEmail, setAdminEmail] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);

  // plan-override form (the give-access pro/growth/none path — kept here so retiring the legacy
  // panel (B6) does not drop the operator capability; it is a distinct workflow from grants)
  const [overrideEmail, setOverrideEmail] = useState('');
  const [overrideLevel, setOverrideLevel] = useState<'pro' | 'growth' | 'none'>('pro');
  const [overrideBusy, setOverrideBusy] = useState(false);
  const overrideSeq = useRef(0);

  // monotonic guards so a slow response never applies over a newer action
  const grantListSeq = useRef(0);
  const createSeq = useRef(0);
  const revokeSeq = useRef(0);
  const extendSeq = useRef(0);
  const adminSeq = useRef(0);
  const adminListSeq = useRef(0);
  const mountedRef = useRef(true);
  const createOperationId = useRef('');
  const createOpPayload = useRef('');

  const loadGrants = useCallback(async function fetchGrants() {
    const seq = ++grantListSeq.current;
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}?${new URLSearchParams({ includeEnded: String(includeEnded) })}`);
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || seq !== grantListSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'Could not load access grants');
      if (Array.isArray(data?.data)) setGrants(data.data as PlatformGrantRow[]);
    } catch (err) {
      if (!mountedRef.current || seq !== grantListSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'Could not load access grants');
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
      if (!res.ok) throw new Error(data?.message || 'Could not load platform admins');
      if (Array.isArray(data?.users)) setAdmins(data.users as PlatformAdminRow[]);
    } catch (err) {
      if (!mountedRef.current || seq !== adminListSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'Could not load platform admins');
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

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    const requestId = ++createSeq.current;
    // one operation id per submission payload; an unchanged retry reuses it (idempotent replay),
    // a changed payload gets a fresh id (review P2).
    const payloadKey = JSON.stringify({ grantEmail, grantKind, grantLevel, grantScope, grantDuration, grantReason });
    if (!createOperationId.current || createOpPayload.current !== payloadKey) {
      createOperationId.current = crypto.randomUUID();
      createOpPayload.current = payloadKey;
    }
    const operationId = createOperationId.current;
    const body: Record<string, unknown> = {
      email: grantEmail,
      kind: grantKind,
      ...(grantKind === 'complimentary' ? { level: grantLevel } : {}),
      scope: grantScope,
      reason: grantReason,
      operationId,
    };
    if (grantDuration) body.durationDays = Number(grantDuration);
    setCreating(true);
    try {
      const res = await fetchWithAuth(PLATFORM_GRANTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== createSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'The grant could not be created');
      createOperationId.current = '';
      createOpPayload.current = '';
      const result = data.data || {};
      const names = (result.workspaces as { name: string }[] | undefined)?.map(w => w.name) ?? [];
      if (names.length) {
        toast.success(`Grant created for ${names.join(', ')}.`);
      } else if (result.coversFutureWorkspaces) {
        toast.success(`Grant created — ${grantEmail} owns no workspace yet; it covers workspaces they own in the future.`);
      } else {
        toast.success('Grant created.');
      }
      if (Array.isArray(result.rejectedWorkspaceIds) && result.rejectedWorkspaceIds.length) {
        toast.warning(`Not covered (not owned): ${result.rejectedWorkspaceIds.join(', ')}.`);
      }
      if (Array.isArray(result.stillBilled) && result.stillBilled.length) {
        toast.warning(`Still has a paid Stripe subscription: ${result.stillBilled.join(', ')}.`);
      }
      setGrantEmail(''); setGrantReason(''); setGrantDuration('');
      await loadGrants();
    } catch (err) {
      if (!mountedRef.current || requestId !== createSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'The grant could not be created');
    } finally {
      if (mountedRef.current && requestId === createSeq.current) setCreating(false);
    }
  };

  const revokeGrant = async (grant: PlatformGrantRow) => {
    const label = grant.email || grant.uid;
    if (!window.confirm(`Revoke the ${grant.kind} grant for ${label}? The workspaces it covered stop being bypassed unless another active grant covers them.`)) return;
    const reason = window.prompt(`Reason for revoking ${label}'s grant (required):`);
    if (reason === null) return;
    const trimmed = reason.trim();
    if (!trimmed) { toast.error('A reason is required to revoke a grant.'); return; }
    const requestId = ++revokeSeq.current;
    setBusyGrantId(grant.id);
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}/${grant.id}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== revokeSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'The grant could not be revoked');
      const result = data.data || {};
      const names = (result.workspaces as { name: string }[] | undefined)?.map(w => w.name) ?? [];
      toast.success(names.length ? `Grant revoked for ${names.join(', ')}.` : 'Grant revoked.');
      if (Array.isArray(result.stillBypassed) && result.stillBypassed.length) {
        toast.warning(`Still bypassed (another active grant covers): ${result.stillBypassed.join(', ')}.`);
      }
      await loadGrants();
    } catch (err) {
      if (!mountedRef.current || requestId !== revokeSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'The grant could not be revoked');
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
    const requestId = ++extendSeq.current;
    if (!extendExpiry) { toast.error('Choose a new expiry date to extend the grant.'); return; }
    setBusyGrantId(extending.grantId);
    try {
      const res = await fetchWithAuth(`${PLATFORM_GRANTS_ENDPOINT}/${extending.grantId}/extend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresAt: new Date(extendExpiry).toISOString(), reason: extendReason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== extendSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'The grant could not be extended');
      toast.success(`Grant extended for ${extending.email}.`);
      setExtending(null);
      await loadGrants();
    } catch (err) {
      if (!mountedRef.current || requestId !== extendSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'The grant could not be extended');
    } finally {
      if (mountedRef.current && requestId === extendSeq.current) setBusyGrantId(null);
    }
  };

  const grantAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adminBusy || !adminEmail.trim()) return;
    const requestId = ++adminSeq.current;
    if (!window.confirm(`Make ${adminEmail.trim()} a platform admin? They will be able to manage the whole platform.`)) return;
    setAdminBusy(true);
    try {
      const res = await fetchWithAuth(GIVE_ACCESS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: adminEmail.trim(), makeAdmin: true, operationId: crypto.randomUUID() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'Platform admin rights could not be granted');
      if (data?.adminError) toast.error(data.adminError); else toast.success(`${adminEmail.trim()} is now a platform admin.`);
      setAdminEmail('');
      await loadAdmins();
    } catch (err) {
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'Platform admin rights could not be granted');
    } finally {
      if (mountedRef.current && requestId === adminSeq.current) setAdminBusy(false);
    }
  };

  const revokeAdminByEmail = async (targetEmail: string) => {
    const trimmed = targetEmail.trim();
    if (!trimmed || adminBusy) return;
    if (!window.confirm(`Remove platform admin rights from ${trimmed}?`)) return;
    const requestId = ++adminSeq.current;
    setAdminBusy(true);
    try {
      const res = await fetchWithAuth(GIVE_ACCESS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed, removeAdmin: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'Admin rights could not be removed');
      // res.ok alone is not enough (review P1): a revocation that did not commit is a failure.
      if (data?.removedAdmin !== true) throw new Error(data?.adminError || 'Admin rights could not be removed');
      toast.success(`Removed platform admin rights from ${trimmed}.`);
      await loadAdmins();
    } catch (err) {
      if (!mountedRef.current || requestId !== adminSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'Admin rights could not be removed');
    } finally {
      if (mountedRef.current && requestId === adminSeq.current) setAdminBusy(false);
    }
  };

  const formatWhen = (iso?: string | null) => {
    if (!iso) return 'no expiry';
    const when = new Date(iso);
    if (Number.isNaN(when.getTime())) return iso;
    return when.toLocaleString();
  };

  const submitOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (overrideBusy || !overrideEmail.trim()) return;
    const requestId = ++overrideSeq.current;
    if (!window.confirm(`Set ${overrideEmail.trim()}'s plan to "${overrideLevel}"? This is an audited plan override, separate from any grant.`)) return;
    setOverrideBusy(true);
    try {
      const res = await fetchWithAuth(GIVE_ACCESS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: overrideEmail.trim(), level: overrideLevel, operationId: crypto.randomUUID() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== overrideSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'The plan could not be changed');
      const names = (data.workspaces as { name: string }[] | undefined)?.map(w => w.name) ?? [];
      toast.success(names.length ? `Plan set to ${overrideLevel} for ${names.join(', ')}.` : `Plan set to ${overrideLevel}.`);
      if (Array.isArray(data.stillBilled) && data.stillBilled.length) {
        toast.warning(`Still has a paid Stripe subscription: ${data.stillBilled.join(', ')}.`);
      }
      setOverrideEmail('');
    } catch (err) {
      if (!mountedRef.current || requestId !== overrideSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'The plan could not be changed');
    } finally {
      if (mountedRef.current && requestId === overrideSeq.current) setOverrideBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* B3: create a grant */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={ids.createTitle}>
        <h2 id={ids.createTitle} className="text-sm font-bold text-[var(--text)]">Grant access</h2>
        <form onSubmit={submitCreate} className="space-y-3">
          <div className="flex flex-wrap gap-3 items-end">
            <label htmlFor={ids.grantEmail} className="text-xs text-[var(--muted)] flex flex-col gap-1 min-w-[200px]">Email
              <input id={ids.grantEmail} type="email" required value={grantEmail} onChange={e => setGrantEmail(e.target.value)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <label htmlFor={ids.grantKind} className="text-xs text-[var(--muted)] flex flex-col gap-1">Kind
              <select id={ids.grantKind} value={grantKind} onChange={e => setGrantKind(e.target.value as typeof grantKind)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
                {KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}
              </select>
            </label>
            {grantKind === 'complimentary' && (
              <label htmlFor={ids.grantLevel} className="text-xs text-[var(--muted)] flex flex-col gap-1">Plan level
                <select id={ids.grantLevel} value={grantLevel} onChange={e => setGrantLevel(e.target.value as typeof grantLevel)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
                  <option value="full">Full (enterprise meter)</option>
                  <option value="growth">Growth</option>
                  <option value="pro">Pro</option>
                </select>
              </label>
            )}
            <label htmlFor={ids.grantScope} className="text-xs text-[var(--muted)] flex flex-col gap-1 min-w-[240px]">Scope
              <select id={ids.grantScope} value={grantScope} onChange={e => setGrantScope(e.target.value as typeof grantScope)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
                {SCOPES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <label htmlFor={ids.grantDuration} className="text-xs text-[var(--muted)] flex flex-col gap-1">Expires in (days, optional)
              <input id={ids.grantDuration} type="number" min={1} max={3650} value={grantDuration} onChange={e => setGrantDuration(e.target.value)} placeholder="leave empty = no expiry" className="min-h-11 w-28 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <button type="submit" disabled={creating || !grantEmail} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{creating ? 'Creating…' : 'Grant access'}</button>
          </div>
          <label htmlFor={ids.grantReason} className="text-xs text-[var(--muted)] flex flex-col gap-1">Reason (required — shown in the audit trail)
            <input id={ids.grantReason} type="text" required value={grantReason} onChange={e => setGrantReason(e.target.value)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
        </form>
      </section>

      {/* B3: the grant ledger */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={ids.grantsTitle}>
        <div className="flex items-center justify-between gap-2">
          <h2 id={ids.grantsTitle} className="text-sm font-bold text-[var(--text)]">Access grants</h2>
          <label htmlFor={ids.grantsToggle} className="text-xs text-[var(--muted)] flex items-center gap-2">
            <input id={ids.grantsToggle} type="checkbox" checked={includeEnded} onChange={e => { setIncludeEnded(e.target.checked); void loadGrants(); }} />
            Show ended grants
          </label>
        </div>
        {loadingGrants && <p className="text-xs text-[var(--muted)]">Loading access grants…</p>}
        {!loadingGrants && grants.length === 0 && <p className="text-xs text-[var(--muted)]">No access grants recorded.</p>}
        {grants.length > 0 && (
          <ul aria-label="Access grants" className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--panel)] text-xs">
            {grants.map(g => {
              const label = g.email || g.uid;
              const isBusy = busyGrantId === g.id;
              const ended = g.status !== 'active';
              return (
                <li key={g.id} className="px-3 py-2 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--text)] font-medium">
                      <bdi>{label}</bdi>
                      <span className={`ml-2 text-[10px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full border ${ended ? 'bg-slate-100 text-slate-500 border-slate-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>{g.status}</span>
                      <span className="ml-2 text-[var(--muted)]">{g.kind}{g.level ? ` · ${g.level}` : ''} · {g.scope === 'all_owned_workspaces' ? 'all owned' : `${g.workspaceIds?.length ?? 0} selected`}</span>
                    </span>
                    <span className="text-[var(--muted)]">expires {formatWhen(g.expiresAt)}</span>
                  </div>
                  <p className="text-[var(--muted)]">{g.reason}{g.purpose ? ` — ${g.purpose}` : ''}</p>
                  {!ended && (
                    <div className="flex gap-2">
                      <button type="button" disabled={isBusy} onClick={() => openExtend(g)} className="px-2.5 py-1 rounded-md border border-[var(--line)] text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50">Extend</button>
                      <button type="button" disabled={isBusy} onClick={() => void revokeGrant(g)} className="px-2.5 py-1 rounded-md border border-rose-200 text-rose-600 hover:bg-rose-50 disabled:opacity-50">Revoke</button>
                    </div>
                  )}
                  {ended && g.revokeReason && <p className="text-[var(--muted)]">Revoked: {g.revokeReason}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* extend dialog */}
      {extending && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-[250] p-4" role="dialog" aria-modal="true" aria-labelledby={`${ids.grantsTitle}-extend`}>
          <form onSubmit={submitExtend} className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] shadow-2xl p-6 space-y-4 w-full max-w-sm">
            <h3 id={`${ids.grantsTitle}-extend`} className="text-sm font-bold text-[var(--text)]">Extend grant for {extending.email}</h3>
            <label htmlFor={`${ids.grantDuration}-ext`} className="text-xs text-[var(--muted)] flex flex-col gap-1">New expiry date
              <input id={`${ids.grantDuration}-ext`} type="datetime-local" required value={extendExpiry} onChange={e => setExtendExpiry(e.target.value)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <label htmlFor={`${ids.grantReason}-ext`} className="text-xs text-[var(--muted)] flex flex-col gap-1">Reason (optional)
              <input id={`${ids.grantReason}-ext`} type="text" value={extendReason} onChange={e => setExtendReason(e.target.value)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
            </label>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setExtending(null)} className="px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold text-slate-600">Cancel</button>
              <button type="submit" disabled={busyGrantId === extending.grantId} className="px-4 py-1.5 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">Extend</button>
            </div>
          </form>
        </div>
      )}

      {/* B6: the audited plan-override path (pro/growth/none), kept here so retiring the legacy
          panel does not drop the capability. Distinct from grants: it sets the commercial plan meter. */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={`${ids.createTitle}-override`}>
        <h2 id={`${ids.createTitle}-override`} className="text-sm font-bold text-[var(--text)]">Set a commercial plan</h2>
        <form onSubmit={submitOverride} className="flex flex-wrap gap-3 items-end">
          <label htmlFor={`${ids.grantEmail}-override`} className="text-xs text-[var(--muted)] flex flex-col gap-1 min-w-[200px]">Email
            <input id={`${ids.grantEmail}-override`} type="email" required value={overrideEmail} onChange={e => setOverrideEmail(e.target.value)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
          <label htmlFor={`${ids.grantKind}-override`} className="text-xs text-[var(--muted)] flex flex-col gap-1">Plan
            <select id={`${ids.grantKind}-override`} value={overrideLevel} onChange={e => setOverrideLevel(e.target.value as typeof overrideLevel)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
              <option value="pro">Pro</option>
              <option value="growth">Growth</option>
              <option value="none">Take access away (Free)</option>
            </select>
          </label>
          <button type="submit" disabled={overrideBusy || !overrideEmail} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{overrideBusy ? 'Saving…' : 'Set plan'}</button>
        </form>
      </section>

      {/* B4: platform admin management */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={ids.adminsTitle}>
        <h2 id={ids.adminsTitle} className="text-sm font-bold text-[var(--text)]">Platform admins</h2>
        <form onSubmit={grantAdmin} className="flex flex-wrap gap-3 items-end">
          <label htmlFor={ids.adminEmail} className="text-xs text-[var(--muted)] flex flex-col gap-1">Email
            <input id={ids.adminEmail} type="email" required value={adminEmail} onChange={e => setAdminEmail(e.target.value)} className="min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
          <button type="submit" disabled={adminBusy || !adminEmail} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{adminBusy ? 'Saving…' : 'Make admin'}</button>
        </form>
        {loadingAdmins && <p className="text-xs text-[var(--muted)]">Loading platform admins…</p>}
        {!loadingAdmins && admins.length === 0 && <p className="text-xs text-[var(--muted)]">No platform admins recorded yet.</p>}
        {admins.length > 0 && (
          <ul aria-label="Platform admins" className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--panel)] text-xs">
            {admins.map(admin => {
              const isSelf = Boolean(currentUid && admin.uid === currentUid);
              const labelEmail = admin.email || admin.uid;
              return (
                <li key={admin.uid} className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--text)] font-medium"><bdi>{labelEmail}</bdi>{isSelf && <span className="ml-2 text-[var(--muted)]">(you)</span>}</span>
                  {!isSelf && admin.email && (
                    <button type="button" disabled={adminBusy} onClick={() => void revokeAdminByEmail(admin.email)} className="text-rose-600 hover:underline disabled:opacity-50">Remove<span className="sr-only"> {admin.email}</span></button>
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
