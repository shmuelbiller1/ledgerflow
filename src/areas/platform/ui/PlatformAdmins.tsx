import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { fetchWithAuth } from '../../../components/platform/SystemCommandCenterShared';
import { adminWords } from '../../../locales/areas/admin';
import { serverAnswer } from '../../../locales/serverAnswer';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useOperationIds } from './useOperationIds';

const ADMIN_USERS_ENDPOINT = '/api/v1/admin/users';

interface PlatformAdminRow {
  uid: string;
  email: string;
  role: 'admin';
  updatedAt?: string;
}

/** The people who run the platform: who they are, adding one by email and taking the rights away. */
export default function PlatformAdmins() {
  const t = useArea(adminWords);
  const titleId = useId(), emailId = useId();
  const currentUid = useAuthStore(s => s.user?.uid);
  const [admins, setAdmins] = useState<PlatformAdminRow[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(true);
  const [adminEmail, setAdminEmail] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);
  // monotonic guards so a slow response never applies over a newer action
  const adminSeq = useRef(0);
  const adminListSeq = useRef(0);
  const mountedRef = useRef(true);
  const { operationIdFor, clearOperationId } = useOperationIds();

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
  }, []);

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

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby={titleId}>
      <h2 id={titleId} className="text-sm font-bold text-[var(--text)]">{t('grantManagementPanel.platformAdmins')}</h2>
      <form onSubmit={grantAdmin} className="flex flex-wrap gap-3 items-end">
        <label htmlFor={emailId} className="text-xs text-[var(--muted)] flex flex-col gap-1">{t('adminOperationsPanel.email')}
          <input id={emailId} type="email" required value={adminEmail} onChange={e => setAdminEmail(e.target.value)} className="input-field min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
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
  );
}
