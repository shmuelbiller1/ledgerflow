import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { fetchWithAuth } from './SystemCommandCenterShared';

const ADMIN_USERS_ENDPOINT = '/api/v1/admin/users';

const LEVELS = [
  { id: 'full', label: 'Full (free, no limits)' },
  { id: 'pro', label: 'Pro plan' },
  { id: 'growth', label: 'Growth plan' },
  { id: 'tester', label: 'Tester (free, no limits)' },
  { id: 'none', label: 'Take access away (Free plan)' },
] as const;

interface PlatformAdminRow {
  uid: string;
  email: string;
  role: 'admin';
  updatedAt?: string;
}

/**
 * ACC-1 & S-27: give a person access by email; every workspace they own changes, each with an audit
 * line. Also lists current platform admins and lets an admin grant or revoke platform-admin rights
 * by email (`POST /api/v1/admin/give-access`), audited strictly.
 */
export function GiveAccessPanel() {
  const ids = { email: useId(), level: useId(), admin: useId(), adminsTitle: useId() };
  const currentUid = useAuthStore(s => s.user?.uid);
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<(typeof LEVELS)[number]['id']>('full');
  const [makeAdmin, setMakeAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [admins, setAdmins] = useState<PlatformAdminRow[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(true);
  const [removingEmail, setRemovingEmail] = useState<string | null>(null);
  // the answer shown belongs to the latest press only
  const latestGrantRequest = useRef(0);
  const latestRevokeRequest = useRef(0);
  const latestAdminListSeq = useRef(0);
  // Stable operation identity for the grant submission (review P2): kept across retries of the
  // same submission so a lost response replays the committed grant; a fresh id after each success
  // so genuinely separate grants stay separate — and a fresh id whenever the payload CHANGES,
  // because replaying the retained id with a different grant would be answered with a 409 that
  // never clears (the ref only reset on success, leaving the form stuck until remount).
  const grantOperationId = useRef('');
  const grantOpPayload = useRef('');
  const mountedRef = useRef(true);
  const actionPending = busy || removingEmail !== null;

  const loadAdmins = useCallback(async function fetchPlatformAdmins() {
    const seq = ++latestAdminListSeq.current;
    try {
      const res = await fetchWithAuth(`${ADMIN_USERS_ENDPOINT}?${new URLSearchParams({ role: 'admin' })}`);
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || seq !== latestAdminListSeq.current) return;
      if (!res.ok) throw new Error(data?.message || 'Could not load platform admins');
      if (Array.isArray(data?.users)) {
        setAdmins(data.users as PlatformAdminRow[]);
      }
    } catch (err) {
      if (!mountedRef.current || seq !== latestAdminListSeq.current) return;
      toast.error(err instanceof Error ? err.message : 'Could not load platform admins');
    } finally {
      if (mountedRef.current && seq === latestAdminListSeq.current) {
        setLoadingAdmins(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    void fetchWithAuth(`${ADMIN_USERS_ENDPOINT}?${new URLSearchParams({ role: 'admin' })}`)
      .then(async res => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (active && ok && Array.isArray(data?.users)) {
          setAdmins(data.users as PlatformAdminRow[]);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadingAdmins(false);
      });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || removingEmail !== null) return;
    const requestId = ++latestGrantRequest.current;
    // The retained id belongs to ONE payload: an unchanged retry reuses it (idempotent replay),
    // a changed email/level/admin flag is a genuinely different operation (review P2).
    const payloadKey = JSON.stringify({ email: email.trim().toLowerCase(), level, makeAdmin });
    if (!grantOperationId.current || grantOpPayload.current !== payloadKey) {
      grantOperationId.current = crypto.randomUUID();
      grantOpPayload.current = payloadKey;
    }
    const operationId = grantOperationId.current;
    setBusy(true); setDone(null);
    try {
      const res = await fetchWithAuth('/api/v1/admin/give-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, level, makeAdmin, operationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== latestGrantRequest.current) return;
      if (!res.ok) throw new Error(data?.message || 'Access could not be given');
      grantOperationId.current = '';
      grantOpPayload.current = '';
      const names = (data.workspaces as { name: string }[]).map(w => w.name);
      setDone(
        names.length
          ? `Done for ${names.join(', ')}${data.madeAdmin ? '; now a platform admin' : ''}.`
          : `${email} owns no workspace yet${data.madeAdmin ? '; now a platform admin' : ''}.`,
      );
      if (data.adminError) toast.error(data.adminError); else toast.success('Access updated');
      if (Array.isArray(data.stillBilled) && data.stillBilled.length) {
        toast.warning(`Still has a paid Stripe subscription: ${data.stillBilled.join(', ')}. Cancel it in Stripe if they should stop paying.`);
      }
      if (data.madeAdmin) void loadAdmins();
    } catch (err) {
      if (!mountedRef.current || requestId !== latestGrantRequest.current) return;
      toast.error(err instanceof Error ? err.message : 'Access could not be given');
    } finally {
      if (mountedRef.current && requestId === latestGrantRequest.current) setBusy(false);
    }
  };

  const revokeAdminByEmail = async (targetEmail: string) => {
    const trimmed = targetEmail.trim();
    if (!trimmed || busy || removingEmail !== null) return;
    const requestId = ++latestRevokeRequest.current;
    setRemovingEmail(trimmed);
    setDone(null);
    try {
      const res = await fetchWithAuth('/api/v1/admin/give-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed, removeAdmin: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || requestId !== latestRevokeRequest.current) return;
      if (!res.ok) throw new Error(data?.message || 'Admin rights could not be removed');
      // res.ok alone is not enough (review P1): the server reports an admin change that did not
      // commit as an error, and a success toast must never claim rights were removed otherwise.
      if (data?.removedAdmin !== true) throw new Error(data?.adminError || 'Admin rights could not be removed');
      setDone(`Removed platform admin rights from ${trimmed}.`);
      toast.success('Platform admin removed');
      await loadAdmins();
    } catch (err) {
      if (!mountedRef.current || requestId !== latestRevokeRequest.current) return;
      toast.error(err instanceof Error ? err.message : 'Admin rights could not be removed');
    } finally {
      if (mountedRef.current && requestId === latestRevokeRequest.current) setRemovingEmail(null);
    }
  };

  return (
    <div className="mb-6 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-4">
      <form onSubmit={submit} aria-labelledby={`${ids.email}-title`} className="space-y-3">
        <h2 id={`${ids.email}-title`} className="text-sm font-bold text-[var(--text)]">Give access</h2>
        <div className="flex flex-wrap gap-3 items-end">
          <label htmlFor={ids.email} className="text-xs text-[var(--muted)] flex flex-col gap-1">Email
            <input id={ids.email} type="email" required value={email} onChange={e => setEmail(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          </label>
          <label htmlFor={ids.level} className="text-xs text-[var(--muted)] flex flex-col gap-1">Access
            <select id={ids.level} value={level} onChange={e => setLevel(e.target.value as typeof level)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
              {LEVELS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </label>
          <label htmlFor={ids.admin} className="text-xs text-[var(--text)] flex items-center gap-2 min-h-11">
            <input id={ids.admin} type="checkbox" checked={makeAdmin} onChange={e => setMakeAdmin(e.target.checked)} /> Also make a platform admin
          </label>
          <button type="submit" disabled={actionPending || !email} className="min-h-11 px-4 rounded-lg bg-[var(--text)] text-[var(--ink)] text-xs font-bold disabled:opacity-50">{busy ? 'Saving…' : 'Give access'}</button>
          <button
            type="button"
            disabled={actionPending || !email.trim()}
            onClick={() => void revokeAdminByEmail(email)}
            className="min-h-11 px-3 rounded-lg border border-[var(--line)] text-xs font-semibold text-[var(--neg)] hover:bg-[var(--elevated)] disabled:opacity-50"
          >
            {removingEmail === email.trim() ? 'Removing…' : 'Remove admin'}
          </button>
        </div>
        {done && <p role="status" className="text-xs text-[var(--text)]">{done}</p>}
      </form>

      <section aria-labelledby={ids.adminsTitle} className="border-t border-[var(--line)] pt-3 space-y-2">
        <h3 id={ids.adminsTitle} className="text-xs font-bold text-[var(--text)]">Platform admins</h3>
        {loadingAdmins && <p className="text-xs text-[var(--muted)]">Loading platform admins…</p>}
        {!loadingAdmins && admins.length === 0 && (
          <p className="text-xs text-[var(--muted)]">No platform admins recorded yet.</p>
        )}
        {admins.length > 0 && (
          <ul aria-label="Platform admins" className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--panel)] text-xs">
            {admins.map(admin => {
              const isSelf = Boolean(currentUid && admin.uid === currentUid);
              const labelEmail = admin.email || admin.uid;
              return (
                <li key={admin.uid} className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--text)] font-medium">
                    <bdi>{labelEmail}</bdi>
                    {isSelf && <span className="ml-2 text-[var(--muted)]">(you)</span>}
                  </span>
                  {!isSelf && admin.email && (
                    <button
                      type="button"
                      disabled={actionPending}
                      onClick={() => void revokeAdminByEmail(admin.email)}
                      className="text-[var(--neg)] hover:underline disabled:opacity-50"
                    >
                      Remove<span className="sr-only"> {admin.email}</span>
                    </button>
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
