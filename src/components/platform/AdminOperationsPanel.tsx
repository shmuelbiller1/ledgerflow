/**
 * #1335 admin operations panel (E4, E6, E7, E9–E13). One place for support timeline, operational
 * overview, read-only billing facts, tester cohort lifecycle, staff invitations and roles, data
 * rights and audited notes. Everything is served by `/api/v1/admin/operations/*`; the panel never
 * computes entitlements or changes billing facts on its own.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { fetchWithAuth } from './SystemCommandCenterShared';
import { Labelled } from '../ui/Labelled';
import ExpandableSection from '../ui/ExpandableSection';

const BASE = '/api/v1/admin/operations';
const RESET_CONFIRMATION = 'RESET TEST ENVIRONMENT';

interface Me { platformAdmin: boolean; roles: string[]; capabilities: string[]; matrix: Array<{ id: string; label: string; description: string; capabilities: string[] }> }
interface Overview {
  checkedAt: string;
  schedules: Array<{ id: string; path: string; schedule: string }>;
  jobs: Array<{ id: string; cron: string }>;
  lastDailyRun: { finishedAt: string | null; status: string | null; failedJobs: string[] } | null;
  metrics: Record<string, { value: number | null; note?: string }>;
  unavailable: string[];
}
interface CohortRow {
  uid: string; email: string; lifecycle: string; liveAccount: boolean;
  grant: { id: string; purpose: string | null; reason: string; grantedAt: string; expiresAt: string | null };
  workspaces: Array<{ id: string; name: string; environment: string | null; liveAccount: boolean; resetEligible: boolean; resetBlockedReason: string | null }>;
  feedback: Array<{ id: string; outcome: string; message: string; createdAt: string }>;
}
interface Invitation { id: string; email: string; role: string; status: string; createdAt: string; expiresAt: string }
interface Note { id: string; targetType: string; targetId: string; body: string; reason: string; authorEmail: string; createdAt: string }
interface BillingOps {
  uid: string; found: boolean; checkedAt: string; note: string;
  grants: Array<{ id: string; kind: string; effectiveStatus: string; expiresAt: string | null; reason: string }>;
  workspaces: Array<{ id: string; name: string; effectivePlan: string; planSource: string; stillBilled: boolean; tester: boolean;
    subscription: { subscriptionIdMasked: string | null; status: string | null }; discrepancies: string[] }>;
}
interface TimelineEntry { id: string; at: string; kind: string; title: string; detail: string; actor: string | null }
interface TimelineResult { entries: TimelineEntry[]; sourcesUnavailable: string[] }
interface DataRequest { id: string; subjectUid: string; type: string; status: string; reason: string; createdAt: string; identityVerification?: { method: string; reference: string } }
interface StaffRow { uid: string; email: string; roles: string[]; updatedAt: string; reason: string }

type Tab = 'overview' | 'cohort' | 'invitations' | 'notes' | 'billing' | 'timeline' | 'data' | 'staff';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'cohort', label: 'Tester cohort' },
  { id: 'invitations', label: 'Invitations' },
  { id: 'data', label: 'Data rights' },
  { id: 'notes', label: 'Notes' },
  { id: 'billing', label: 'Billing ops' },
  { id: 'timeline', label: 'Support timeline' },
  { id: 'staff', label: 'Staff roles' },
];

async function api<T>(path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const res = await fetchWithAuth(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  let body: Record<string, unknown> = {};
  try { body = await res.json() as Record<string, unknown>; } catch { /* intentional: an empty or non-JSON error body is handled from the status below */ }
  if (!res.ok) return { ok: false, status: res.status, error: typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : `Request failed (${res.status})` };
  return { ok: true, status: res.status, data: body.data as T };
}

function Field({ label, children }: { label: string; children: React.ReactElement }) {
  return <Labelled label={<span className="text-xs font-bold text-[var(--muted)]">{label}</span>} labelClassName="block space-y-1">{children}</Labelled>;
}
const inputCls = 'w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm';
const btnCls = 'min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50';
const primaryCls = 'min-h-11 rounded-lg bg-[var(--text)] px-4 text-sm font-semibold text-[var(--surface)] disabled:opacity-50';

export function AdminOperationsPanel() {
  const ids = { tab: useId(), email: useId(), role: useId(), invReason: useId(), noteTarget: useId(), noteId: useId(), noteReason: useId(), noteBody: useId() };
  const [tab, setTab] = useState<Tab>('overview');
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const [overview, setOverview] = useState<Overview | null>(null);
  const [cohort, setCohort] = useState<CohortRow[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [billing, setBilling] = useState<BillingOps | null>(null);
  const [timeline, setTimeline] = useState<TimelineResult | null>(null);
  const [dataRequests, setDataRequests] = useState<DataRequest[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const requestSeq = useRef(0);

  const [invEmail, setInvEmail] = useState('');
  const [invRole, setInvRole] = useState('support_viewer');
  const [invReason, setInvReason] = useState('');
  const [noteType, setNoteType] = useState<'user' | 'workspace'>('user');
  const [noteTarget, setNoteTarget] = useState('');
  const [noteReason, setNoteReason] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [feedbackDraft, setFeedbackDraft] = useState<Record<string, { outcome: 'positive' | 'neutral' | 'issue'; message: string }>>({});
  const [resetDraft, setResetDraft] = useState<Record<string, { reason: string; confirmation: string }>>({});
  const [billingQuery, setBillingQuery] = useState('');
  const [timelineKind, setTimelineKind] = useState<'userId' | 'workspaceId'>('userId');
  const [timelineId, setTimelineId] = useState('');
  const [dataSubject, setDataSubject] = useState('');
  const [dataType, setDataType] = useState('export');
  const [dataReason, setDataReason] = useState('');
  const [dataIdentityMethod, setDataIdentityMethod] = useState<'signed_in_session' | 'verified_email' | 'support_ticket'>('signed_in_session');
  const [dataIdentityReference, setDataIdentityReference] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [staffUid, setStaffUid] = useState('');
  const [staffRoles, setStaffRoles] = useState('support_viewer');
  const [staffReason, setStaffReason] = useState('');

  const run = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setError('');
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : 'Request failed'); } finally { setBusy(''); }
  }, []);

  const loadOverview = useCallback(async () => {
    const r = await api<Overview>('/overview');
    if (r.ok && r.data) setOverview(r.data); else setError(r.error || 'Could not load the overview');
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const meRes = await api<Me>('/me');
      if (cancelled) return;
      if (meRes.ok && meRes.data) setMe(meRes.data);
      await loadOverview();
    })();
    return () => { cancelled = true; };
  }, [loadOverview]);

  const selectTab = (next: Tab) => {
    setTab(next);
    setError('');
    const requestId = ++requestSeq.current;
    void run(`load-${next}`, async () => {
      if (next === 'cohort') { const r = await api<CohortRow[]>('/cohort'); if (requestId !== requestSeq.current) return; if (r.ok && r.data) setCohort(r.data); else throw new Error(r.error); }
      if (next === 'invitations') { const r = await api<Invitation[]>('/invitations'); if (requestId !== requestSeq.current) return; if (r.ok && r.data) setInvitations(r.data); else throw new Error(r.error); }
      if (next === 'data') { const r = await api<DataRequest[]>('/data-rights'); if (requestId !== requestSeq.current) return; if (r.ok && r.data) setDataRequests(r.data); else throw new Error(r.error); }
      if (next === 'staff') { const r = await api<{ staff: StaffRow[]; matrix: Me['matrix'] }>('/staff'); if (requestId !== requestSeq.current) return; if (r.ok && r.data) { setStaff(r.data.staff); setMe(prev => prev ? { ...prev, matrix: r.data!.matrix } : prev); } else throw new Error(r.error); }
      if (next === 'overview') { await loadOverview(); }
    });
  };

  const createInvitation = () => run('create-invitation', async () => {
    const r = await api<Invitation>('/invitations', { method: 'POST', body: JSON.stringify({ email: invEmail, role: invRole, reason: invReason, operationId: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setInvitations(prev => [r.data!, ...prev]);
    setInvEmail(''); setInvReason(''); toast.success(`Invitation held for ${r.data.email}`);
  });

  const revokeInvitation = (id: string) => run(`revoke-${id}`, async () => {
    const r = await api<Invitation>(`/invitations/${id}/revoke`, { method: 'POST', body: JSON.stringify({ reason: invReason || 'Revoked by operator' }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setInvitations(prev => prev.map(i => (i.id === id ? r.data! : i))); toast.success('Invitation revoked');
  });

  const recordFeedback = (uid: string) => run(`feedback-${uid}`, async () => {
    const draft = feedbackDraft[uid] || { outcome: 'neutral', message: '' };
    const r = await api(`/cohort/feedback`, { method: 'POST', body: JSON.stringify({ uid, outcome: draft.outcome, message: draft.message }) });
    if (!r.ok) throw new Error(r.error);
    setFeedbackDraft(prev => ({ ...prev, [uid]: { outcome: draft.outcome, message: '' } }));
    const refreshed = await api<CohortRow[]>('/cohort'); if (refreshed.ok && refreshed.data) setCohort(refreshed.data);
    toast.success('Feedback recorded');
  });

  const previewReset = (uid: string, workspaceId: string) => run(`preview-${workspaceId}`, async () => {
    const r = await api<{ eligible: boolean; blockedReason: string | null; totalRows: number }>('/cohort/reset/preview', { method: 'POST', body: JSON.stringify({ uid, workspaceId }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    toast.message(r.data.eligible ? `Preview: ${r.data.totalRows} test-environment row(s) would be removed` : (r.data.blockedReason || 'Reset refused'));
  });

  const confirmReset = (uid: string, workspaceId: string) => run(`reset-${workspaceId}`, async () => {
    const draft = resetDraft[workspaceId] || { reason: '', confirmation: '' };
    const r = await api<{ totalDeleted: number }>('/cohort/reset', { method: 'POST', body: JSON.stringify({ uid, workspaceId, reason: draft.reason, confirmation: draft.confirmation }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setResetDraft(prev => ({ ...prev, [workspaceId]: { reason: '', confirmation: '' } }));
    const refreshed = await api<CohortRow[]>('/cohort'); if (refreshed.ok && refreshed.data) setCohort(refreshed.data);
    toast.success(`Reset removed ${r.data.totalDeleted} test row(s)`);
  });

  const addNote = () => run('add-note', async () => {
    const r = await api<Note>('/notes', { method: 'POST', body: JSON.stringify({ targetType: noteType, targetId: noteTarget, reason: noteReason, body: noteBody }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setNotes(prev => [r.data!, ...prev]); setNoteBody(''); setNoteReason(''); toast.success('Note saved');
  });

  const loadNotes = () => run('load-notes', async () => {
    const r = await api<Note[]>(`/notes?targetType=${encodeURIComponent(noteType)}&targetId=${encodeURIComponent(noteTarget)}`);
    if (!r.ok || !r.data) throw new Error(r.error);
    setNotes(r.data);
  });

  const loadBilling = () => run('load-billing', async () => {
    const q = billingQuery.includes('@') ? `email=${encodeURIComponent(billingQuery)}` : `uid=${encodeURIComponent(billingQuery)}`;
    const r = await api<BillingOps>(`/billing?${q}`);
    if (!r.ok || !r.data) throw new Error(r.error);
    setBilling(r.data);
  });

  const loadTimeline = () => run('load-timeline', async () => {
    const r = await api<TimelineResult>(`/timeline?${timelineKind}=${encodeURIComponent(timelineId)}&limit=100`);
    if (!r.ok || !r.data) throw new Error(r.error);
    setTimeline(r.data);
  });

  const createDataRequest = () => run('create-data', async () => {
    const r = await api<DataRequest>('/data-rights', { method: 'POST', body: JSON.stringify({ subjectUid: dataSubject, type: dataType, reason: dataReason, identityVerification: { method: dataIdentityMethod, reference: dataIdentityReference.trim() } }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setDataRequests(prev => [r.data!, ...prev]); setDataSubject(''); setDataReason(''); setDataIdentityReference(''); toast.success('Data-rights request opened');
  });

  const runExport = (id: string) => run(`export-${id}`, async () => {
    const r = await api(`/data-rights/${id}/export`, { method: 'POST', body: JSON.stringify({ confirmation: confirmText }) });
    if (!r.ok) throw new Error(r.error);
    toast.success('Personal-data export ran and the request closed');
    const refreshed = await api<DataRequest[]>('/data-rights'); if (refreshed.ok && refreshed.data) setDataRequests(refreshed.data);
  });

  const runDeletion = (id: string) => run(`delete-${id}`, async () => {
    const r = await api(`/data-rights/${id}/delete-account`, { method: 'POST', body: JSON.stringify({ confirmation: confirmText }) });
    if (!r.ok) throw new Error(r.error);
    toast.success('Account deletion executed');
    const refreshed = await api<DataRequest[]>('/data-rights'); if (refreshed.ok && refreshed.data) setDataRequests(refreshed.data);
  });

  const assignStaff = () => run('assign-staff', async () => {
    const roles = staffRoles.split(',').map(s => s.trim()).filter(Boolean);
    const r = await api<StaffRow>(`/staff/${encodeURIComponent(staffUid)}`, { method: 'PUT', body: JSON.stringify({ roles, reason: staffReason }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setStaff(prev => [...prev.filter(s => s.uid !== r.data!.uid), r.data!]); setStaffUid(''); setStaffReason(''); toast.success('Support roles assigned');
  });

  return (
    <section aria-label="Platform operations" className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs p-4 md:p-6 space-y-4" data-testid="admin-operations-panel">
      <header className="space-y-1">
        <h2 className="text-lg font-bold">Platform operations</h2>
        <p className="text-sm text-[var(--muted)]">Support timeline, invitations, tester cohort, data rights, notes and read-only billing facts. No billing action runs here.</p>
        {me && <p className="text-xs text-[var(--muted)]" data-testid="admin-ops-capabilities">{me.platformAdmin ? 'Platform admin' : (me.roles.length ? me.roles.join(', ') : 'No support roles')} · {me.capabilities.join(', ') || 'read only'}</p>}
      </header>
      <div role="tablist" aria-label="Operations sections" className="flex flex-wrap gap-2 border-b border-[var(--line)] pb-3">
        {TABS.map(t => (
          <button key={t.id} id={`${ids.tab}-${t.id}`} role="tab" aria-selected={tab === t.id} type="button" onClick={() => selectTab(t.id)}
            className={`option-state ${tab === t.id ? 'bg-[var(--brass)] text-[var(--ink)]' : 'bg-[var(--surface)] text-[var(--muted)]'} min-h-11 rounded-lg px-3 text-xs font-bold uppercase tracking-wider border border-[var(--line)]`}>
            {t.label}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

      {tab === 'overview' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-overview`}>
          <div className="flex items-center justify-between"><h3 className="font-semibold">Operational overview</h3><button type="button" className={btnCls} disabled={busy !== ''} onClick={() => selectTab('overview')}>Refresh</button></div>
          {!overview ? <p className="text-sm text-[var(--muted)]">Loading…</p> : (
            <>
              <dl className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {Object.entries(overview.metrics).map(([key, m]) => (
                  <div key={key} className="rounded-lg border border-[var(--line)] p-3">
                    <dt className="text-xs text-[var(--muted)] break-all">{key}</dt>
                    <dd className="text-lg font-bold">{m.value === null ? 'Unavailable' : m.value}</dd>
                    {m.note && <dd className="text-xs text-[var(--muted)]">{m.note}</dd>}
                  </div>
                ))}
              </dl>
              {overview.unavailable.length > 0 && <p className="text-xs text-[var(--warn)]">Unavailable sources: {overview.unavailable.join(', ')}</p>}
              <p className="text-sm">Last daily run: {overview.lastDailyRun?.finishedAt ? `${overview.lastDailyRun.status || 'unknown'} at ${overview.lastDailyRun.finishedAt}` : 'No run recorded'}</p>
              <p className="text-xs text-[var(--muted)]">{overview.jobs.length} scheduled job(s) in {overview.schedules.length} schedule(s). Checked {overview.checkedAt}.</p>
            </>
          )}
        </div>
      )}

      {tab === 'cohort' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-cohort`}>
          <h3 className="font-semibold">Tester cohort</h3>
          {cohort.length === 0 && <p className="text-sm text-[var(--muted)]">No tester grants found.</p>}
          {cohort.map(row => (
            <article key={row.grant.id} className="rounded-lg border border-[var(--line)] p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <strong className="break-all">{row.email || row.uid}</strong>
                <span className="rounded-full border border-[var(--line)] px-2 text-xs">{row.lifecycle}</span>
                <span className="rounded-full border border-[var(--line)] px-2 text-xs">{row.liveAccount ? 'Live account' : 'Isolated test environment'}</span>
                <span className="text-xs text-[var(--muted)]">Granted {row.grant.grantedAt}{row.grant.expiresAt ? ` · ends ${row.grant.expiresAt}` : ''}</span>
              </div>
              <p className="text-xs text-[var(--muted)]">Purpose: {row.grant.purpose || 'not recorded'} — {row.grant.reason}</p>
              {row.workspaces.map(ws => {
                const draft = resetDraft[ws.id] || { reason: '', confirmation: '' };
                return (
                  <div key={ws.id} className="rounded-lg bg-[var(--ink)] p-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm"><span>{ws.name}</span><span className="text-xs text-[var(--muted)]">environment: {ws.environment || 'not marked'}</span></div>
                    {ws.resetEligible ? (
                      <div className="grid gap-2 md:grid-cols-3">
                        <Field label={`Reset reason for ${ws.name}`}><input className={`input-field ${inputCls}`} aria-label={`Reset reason for ${ws.name}`} value={draft.reason} onChange={e => setResetDraft(prev => ({ ...prev, [ws.id]: { ...draft, reason: e.target.value } }))} /></Field>
                        <Field label={`Reset confirmation for ${ws.name}`}><input className={`input-field ${inputCls}`} aria-label={`Reset confirmation for ${ws.name}`} placeholder={RESET_CONFIRMATION} value={draft.confirmation} onChange={e => setResetDraft(prev => ({ ...prev, [ws.id]: { ...draft, confirmation: e.target.value } }))} /></Field>
                        <div className="flex items-end gap-2">
                          <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => previewReset(row.uid, ws.id)}>Preview reset</button>
                          <button type="button" className={primaryCls} disabled={busy !== '' || draft.confirmation !== RESET_CONFIRMATION || draft.reason.trim().length < 8} onClick={() => confirmReset(row.uid, ws.id)}>Reset test environment</button>
                        </div>
                      </div>
                    ) : <p className="text-xs text-[var(--muted)]">Reset unavailable: {ws.resetBlockedReason || 'not an isolated test workspace'}</p>}
                  </div>
                );
              })}
              <div className="grid gap-2 md:grid-cols-3">
                <Field label={`Feedback outcome for ${row.email || row.uid}`}>
                  <select className={`input-field ${inputCls}`} aria-label={`Feedback outcome for ${row.email || row.uid}`} value={(feedbackDraft[row.uid]?.outcome) || 'neutral'} onChange={e => setFeedbackDraft(prev => ({ ...prev, [row.uid]: { outcome: e.target.value as 'positive' | 'neutral' | 'issue', message: prev[row.uid]?.message || '' } }))}>
                    <option value="positive">Positive</option><option value="neutral">Neutral</option><option value="issue">Issue</option>
                  </select>
                </Field>
                <Field label={`Feedback message for ${row.email || row.uid}`}>
                  <input className={`input-field ${inputCls}`} aria-label={`Feedback message for ${row.email || row.uid}`} value={feedbackDraft[row.uid]?.message || ''} onChange={e => setFeedbackDraft(prev => ({ ...prev, [row.uid]: { outcome: prev[row.uid]?.outcome || 'neutral', message: e.target.value } }))} />
                </Field>
                <div className="flex items-end"><button type="button" className={btnCls} disabled={busy !== '' || !(feedbackDraft[row.uid]?.message || '').trim()} onClick={() => recordFeedback(row.uid)}>Record feedback</button></div>
              </div>
              {row.feedback.length > 0 && <ul className="text-xs text-[var(--muted)] space-y-1">{row.feedback.slice(0, 3).map(f => <li key={f.id}>{f.outcome}: {f.message}</li>)}</ul>}
            </article>
          ))}
        </div>
      )}

      {tab === 'invitations' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-invitations`}>
          <h3 className="font-semibold">Staff invitations</h3>
          <div className="grid gap-3 md:grid-cols-3 items-end">
            <Field label="Email"><input id={ids.email} className={`input-field ${inputCls}`} type="email" value={invEmail} onChange={e => setInvEmail(e.target.value)} /></Field>
            <Field label="Role">
              <select id={ids.role} className={`input-field ${inputCls}`} value={invRole} onChange={e => setInvRole(e.target.value)}>
                {(me?.matrix || []).map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                {me?.platformAdmin && <option value="platform_admin">Platform administrator</option>}
              </select>
            </Field>
            <Field label="Invitation reason"><input id={ids.invReason} className={`input-field ${inputCls}`} value={invReason} onChange={e => setInvReason(e.target.value)} /></Field>
          </div>
          <button type="button" className={primaryCls} disabled={busy !== '' || !invEmail || invReason.trim().length < 8} onClick={createInvitation}>Send invitation</button>
          <ul className="space-y-2 text-sm">
            {invitations.map(inv => (
              <li key={inv.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] p-2">
                <span className="break-all">{inv.email}</span><span className="text-xs">{inv.role}</span><span className="text-xs text-[var(--muted)]">{inv.status}</span>
                {inv.status === 'pending' && <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => revokeInvitation(inv.id)}>Revoke</button>}
              </li>
            ))}
          </ul>
          {me && <ExpandableSection title="Support role matrix" className="text-xs text-[var(--muted)] p-3"><ul className="space-y-1">{me.matrix.map(r => <li key={r.id}><strong>{r.label}</strong>: {r.capabilities.join(', ')} — {r.description}</li>)}</ul></ExpandableSection>}
        </div>
      )}

      {tab === 'notes' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-notes`}>
          <h3 className="font-semibold">Admin notes</h3>
          <div className="grid gap-3 md:grid-cols-4 items-end">
            <Field label="Note target type"><select id={ids.noteTarget} className={`input-field ${inputCls}`} value={noteType} onChange={e => setNoteType(e.target.value as 'user' | 'workspace')}><option value="user">User</option><option value="workspace">Workspace</option></select></Field>
            <Field label="Note target id"><input id={ids.noteId} className={`input-field ${inputCls}`} value={noteTarget} onChange={e => setNoteTarget(e.target.value)} /></Field>
            <Field label="Note reason"><input id={ids.noteReason} className={`input-field ${inputCls}`} value={noteReason} onChange={e => setNoteReason(e.target.value)} /></Field>
            <button type="button" className={btnCls} disabled={busy !== '' || !noteTarget} onClick={loadNotes}>Load notes</button>
          </div>
          <Field label="Note body"><textarea id={ids.noteBody} rows={3} className={`input-field ${inputCls} py-2`} value={noteBody} onChange={e => setNoteBody(e.target.value)} /></Field>
          <button type="button" className={primaryCls} disabled={busy !== '' || !noteTarget || noteReason.trim().length < 3 || !noteBody.trim()} onClick={addNote}>Add note</button>
          <ul className="space-y-2 text-sm">{notes.map(n => <li key={n.id} className="rounded-lg border border-[var(--line)] p-2"><p className="whitespace-pre-wrap break-words">{n.body}</p><p className="text-xs text-[var(--muted)]">{n.authorEmail} · {n.createdAt} · {n.reason}</p></li>)}</ul>
        </div>
      )}

      {tab === 'billing' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-billing`}>
          <h3 className="font-semibold">Billing operations (read-only)</h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="User id or email"><input className={`input-field ${inputCls}`} aria-label="Billing user id or email" value={billingQuery} onChange={e => setBillingQuery(e.target.value)} /></Field>
            <button type="button" className={primaryCls} disabled={busy !== '' || !billingQuery.trim()} onClick={loadBilling}>Load billing facts</button>
          </div>
          {billing && (
            <div className="space-y-2 text-sm">
              <p className="text-xs text-[var(--muted)]">{billing.note} Checked {billing.checkedAt}.</p>
              {!billing.found && <p className="text-sm text-[var(--muted)]">No profile row for this user id.</p>}
              <ul className="space-y-2">
                {billing.workspaces.map(w => (
                  <li key={w.id} className="rounded-lg border border-[var(--line)] p-3">
                    <div className="flex flex-wrap gap-2"><strong>{w.name}</strong><span>{w.effectivePlan}</span><span className="text-xs text-[var(--muted)]">{w.planSource}</span>{w.stillBilled && <span className="text-xs text-[var(--warn)]">Still billed by Stripe</span>}{w.tester && <span className="text-xs">Tester</span>}</div>
                    <p className="text-xs text-[var(--muted)]">Subscription: {w.subscription.subscriptionIdMasked || 'none'} · {w.subscription.status || 'no Stripe status'}</p>
                    {w.discrepancies.length > 0 && <p className="text-xs text-[var(--warn)]">Drift: {w.discrepancies.join('; ')}</p>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-[var(--muted)]">Grants: {billing.grants.length === 0 ? 'none' : billing.grants.map(g => `${g.kind} · ${g.effectiveStatus}`).join('; ')}</p>
            </div>
          )}
        </div>
      )}

      {tab === 'timeline' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-timeline`}>
          <h3 className="font-semibold">Support timeline</h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Timeline target"><select className={`input-field ${inputCls}`} aria-label="Timeline target type" value={timelineKind} onChange={e => setTimelineKind(e.target.value as 'userId' | 'workspaceId')}><option value="userId">User</option><option value="workspaceId">Workspace</option></select></Field>
            <Field label="Target id"><input className={`input-field ${inputCls}`} aria-label="Timeline target id" value={timelineId} onChange={e => setTimelineId(e.target.value)} /></Field>
            <button type="button" className={primaryCls} disabled={busy !== '' || !timelineId.trim()} onClick={loadTimeline}>Load timeline</button>
          </div>
          {timeline && (
            <>
              {timeline.sourcesUnavailable.length > 0 && <p className="text-xs text-[var(--warn)]">Unavailable sources: {timeline.sourcesUnavailable.join(', ')}</p>}
              <ol className="space-y-2 text-sm">{timeline.entries.map(e => <li key={e.id} className="rounded-lg border border-[var(--line)] p-2"><span className="text-xs text-[var(--muted)]">{e.at} · {e.kind}</span><p className="font-semibold break-words">{e.title}</p><p className="text-xs break-words">{e.detail}</p>{e.actor && <p className="text-xs text-[var(--muted)]">{e.actor}</p>}</li>)}</ol>
            </>
          )}
        </div>
      )}

      {tab === 'data' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-data`}>
          <h3 className="font-semibold">Data rights</h3>
          <div className="grid gap-3 md:grid-cols-4 items-end">
            <Field label="Subject user id"><input className={`input-field ${inputCls}`} aria-label="Data rights subject user id" value={dataSubject} onChange={e => setDataSubject(e.target.value)} /></Field>
            <Field label="Request type"><select className={`input-field ${inputCls}`} aria-label="Data rights request type" value={dataType} onChange={e => setDataType(e.target.value)}><option value="export">Export</option><option value="access">Access</option><option value="deletion">Deletion</option><option value="rectification">Rectification</option></select></Field>
            <Field label="Request reason"><input className={`input-field ${inputCls}`} aria-label="Data rights request reason" value={dataReason} onChange={e => setDataReason(e.target.value)} /></Field>
            <Field label="Identity verification method"><select className={`input-field ${inputCls}`} aria-label="Identity verification method" value={dataIdentityMethod} onChange={e => setDataIdentityMethod(e.target.value as typeof dataIdentityMethod)}><option value="signed_in_session">Signed-in session</option><option value="verified_email">Verified email</option><option value="support_ticket">Support ticket</option></select></Field>
            <Field label="Identity verification reference"><input className={`input-field ${inputCls}`} aria-label="Identity verification reference" placeholder="Session, email or ticket reference" value={dataIdentityReference} onChange={e => setDataIdentityReference(e.target.value)} /></Field>
            <button type="button" className={primaryCls} disabled={busy !== '' || !dataSubject || dataReason.trim().length < 8 || !dataIdentityReference.trim()} onClick={createDataRequest}>Open request</button>
          </div>
          <p className="text-xs text-[var(--muted)]">Record how the requester&apos;s identity was checked before opening the request; the method and reference are saved in the request and audit trail.</p>
          <Field label="Exact confirmation phrase for export or account deletion"><input className={`input-field ${inputCls}`} aria-label="Data rights confirmation" value={confirmText} onChange={e => setConfirmText(e.target.value)} /></Field>
          <ul className="space-y-2 text-sm">
            {dataRequests.map(r => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] p-2">
                <span className="break-all">{r.subjectUid}</span><span className="text-xs">{r.type}</span><span className="text-xs text-[var(--muted)]">{r.status}</span>
                {r.identityVerification && <span className="text-xs text-[var(--muted)]">identity: {r.identityVerification.method}</span>}
                {(r.type === 'export' || r.type === 'access') && r.status !== 'completed' && <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => runExport(r.id)}>Run export</button>}
                {r.type === 'deletion' && r.status !== 'completed' && me?.platformAdmin && <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => runDeletion(r.id)}>Delete account</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {tab === 'staff' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-staff`}>
          <h3 className="font-semibold">Support roles</h3>
          <div className="grid gap-3 md:grid-cols-3 items-end">
            <Field label="User id"><input className={`input-field ${inputCls}`} aria-label="Staff user id" value={staffUid} onChange={e => setStaffUid(e.target.value)} /></Field>
            <Field label="Roles (comma separated)"><input className={`input-field ${inputCls}`} aria-label="Staff roles" value={staffRoles} onChange={e => setStaffRoles(e.target.value)} /></Field>
            <Field label="Assignment reason"><input className={`input-field ${inputCls}`} aria-label="Staff assignment reason" value={staffReason} onChange={e => setStaffReason(e.target.value)} /></Field>
          </div>
          <button type="button" className={primaryCls} disabled={busy !== '' || !staffUid || staffRoles.trim().length === 0 || staffReason.trim().length < 8} onClick={assignStaff}>Assign support roles</button>
          <ul className="space-y-2 text-sm">{staff.map(s => <li key={s.uid} className="rounded-lg border border-[var(--line)] p-2"><strong>{s.email || s.uid}</strong> · {s.roles.join(', ')} <span className="text-xs text-[var(--muted)]">({s.reason})</span></li>)}</ul>
          {me && <ul className="text-xs text-[var(--muted)] space-y-1">{me.matrix.map(r => <li key={r.id}><strong>{r.label}</strong> — {r.capabilities.join(', ')}. {r.description}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}
