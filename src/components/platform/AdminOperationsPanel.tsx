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
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';
import { stateWord } from '../../lib/stateWord';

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
  { id: 'overview', get label() { return adminWords.t('adminOperationsPanel.overview'); } },
  { id: 'cohort', get label() { return adminWords.t('adminOperationsPanel.testerCohort'); } },
  { id: 'invitations', get label() { return adminWords.t('adminOperationsPanel.invitations'); } },
  { id: 'data', get label() { return adminWords.t('adminOperationsPanel.dataRights'); } },
  { id: 'notes', get label() { return adminWords.t('adminOperationsPanel.notes'); } },
  { id: 'billing', get label() { return adminWords.t('adminOperationsPanel.billingOps'); } },
  { id: 'timeline', get label() { return adminWords.t('adminOperationsPanel.supportTimeline'); } },
  { id: 'staff', get label() { return adminWords.t('adminOperationsPanel.staffRoles'); } },
];

async function api<T>(path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const res = await fetchWithAuth(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  let body: Record<string, unknown> = {};
  try { body = await res.json() as Record<string, unknown>; } catch { /* intentional: an empty or non-JSON error body is handled from the status below */ }
  if (!res.ok) return { ok: false, status: res.status, error: serverAnswer(body.message) || serverAnswer(body.error) || adminWords.t('adminOperationsPanel.requestFailed', { status: res.status }) };
  return { ok: true, status: res.status, data: body.data as T };
}

function Field({ label, children }: { label: string; children: React.ReactElement }) {
  return <Labelled label={<span className="text-xs font-bold text-[var(--muted)]">{label}</span>} labelClassName="block space-y-1">{children}</Labelled>;
}
const inputCls = 'w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm';
const btnCls = 'min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50';
const primaryCls = 'min-h-11 rounded-lg bg-[var(--text)] px-4 text-sm font-semibold text-[var(--surface)] disabled:opacity-50';

export function AdminOperationsPanel() {
  const words = useArea(adminWords);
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
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : words('auditLogViewer.requestFailed')); } finally { setBusy(''); }
  }, [words]);

  const loadOverview = useCallback(async () => {
    const r = await api<Overview>('/overview');
    if (r.ok && r.data) setOverview(r.data); else setError(r.error || adminWords.t('adminOperationsPanel.couldNotLoadOverview'));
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
    setInvEmail(''); setInvReason(''); toast.success(words('adminOperationsPanel.invitationHeld', { email: r.data.email }));
  });

  const revokeInvitation = (id: string) => run(`revoke-${id}`, async () => {
    const r = await api<Invitation>(`/invitations/${id}/revoke`, { method: 'POST', body: JSON.stringify({ reason: invReason || 'Revoked by operator' }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setInvitations(prev => prev.map(i => (i.id === id ? r.data! : i))); toast.success(words('adminOperationsPanel.invitationRevoked'));
  });

  const recordFeedback = (uid: string) => run(`feedback-${uid}`, async () => {
    const draft = feedbackDraft[uid] || { outcome: 'neutral', message: '' };
    const r = await api(`/cohort/feedback`, { method: 'POST', body: JSON.stringify({ uid, outcome: draft.outcome, message: draft.message }) });
    if (!r.ok) throw new Error(r.error);
    setFeedbackDraft(prev => ({ ...prev, [uid]: { outcome: draft.outcome, message: '' } }));
    const refreshed = await api<CohortRow[]>('/cohort'); if (refreshed.ok && refreshed.data) setCohort(refreshed.data);
    toast.success(words('adminOperationsPanel.feedbackRecorded'));
  });

  const previewReset = (uid: string, workspaceId: string) => run(`preview-${workspaceId}`, async () => {
    const r = await api<{ eligible: boolean; blockedReason: string | null; totalRows: number }>('/cohort/reset/preview', { method: 'POST', body: JSON.stringify({ uid, workspaceId }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    toast.message(r.data.eligible ? words('adminOperationsPanel.previewTestEnvironmentRowS', { totalRows: r.data.totalRows }) : (r.data.blockedReason || words('adminOperationsPanel.resetRefused')));
  });

  const confirmReset = (uid: string, workspaceId: string) => run(`reset-${workspaceId}`, async () => {
    const draft = resetDraft[workspaceId] || { reason: '', confirmation: '' };
    const r = await api<{ totalDeleted: number }>('/cohort/reset', { method: 'POST', body: JSON.stringify({ uid, workspaceId, reason: draft.reason, confirmation: draft.confirmation }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setResetDraft(prev => ({ ...prev, [workspaceId]: { reason: '', confirmation: '' } }));
    const refreshed = await api<CohortRow[]>('/cohort'); if (refreshed.ok && refreshed.data) setCohort(refreshed.data);
    toast.success(words('adminOperationsPanel.resetRemovedTestRowS', { totalDeleted: r.data.totalDeleted }));
  });

  const addNote = () => run('add-note', async () => {
    const r = await api<Note>('/notes', { method: 'POST', body: JSON.stringify({ targetType: noteType, targetId: noteTarget, reason: noteReason, body: noteBody }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setNotes(prev => [r.data!, ...prev]); setNoteBody(''); setNoteReason(''); toast.success(words('adminOperationsPanel.noteSaved'));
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
    setDataRequests(prev => [r.data!, ...prev]); setDataSubject(''); setDataReason(''); setDataIdentityReference(''); toast.success(words('adminOperationsPanel.dataRightsRequestOpened'));
  });

  const runExport = (id: string) => run(`export-${id}`, async () => {
    const r = await api(`/data-rights/${id}/export`, { method: 'POST', body: JSON.stringify({ confirmation: confirmText }) });
    if (!r.ok) throw new Error(r.error);
    toast.success(words('adminOperationsPanel.personalDataExportRanRequest'));
    const refreshed = await api<DataRequest[]>('/data-rights'); if (refreshed.ok && refreshed.data) setDataRequests(refreshed.data);
  });

  const runDeletion = (id: string) => run(`delete-${id}`, async () => {
    const r = await api(`/data-rights/${id}/delete-account`, { method: 'POST', body: JSON.stringify({ confirmation: confirmText }) });
    if (!r.ok) throw new Error(r.error);
    toast.success(words('adminOperationsPanel.accountDeletionExecuted'));
    const refreshed = await api<DataRequest[]>('/data-rights'); if (refreshed.ok && refreshed.data) setDataRequests(refreshed.data);
  });

  const assignStaff = () => run('assign-staff', async () => {
    const roles = staffRoles.split(',').map(s => s.trim()).filter(Boolean);
    const r = await api<StaffRow>(`/staff/${encodeURIComponent(staffUid)}`, { method: 'PUT', body: JSON.stringify({ roles, reason: staffReason }) });
    if (!r.ok || !r.data) throw new Error(r.error);
    setStaff(prev => [...prev.filter(s => s.uid !== r.data!.uid), r.data!]); setStaffUid(''); setStaffReason(''); toast.success(words('adminOperationsPanel.supportRolesAssigned'));
  });

  return (
    <section aria-label={words('adminOperationsPanel.platformOperations')} className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs p-4 md:p-6 space-y-4" data-testid="admin-operations-panel">
      <header className="space-y-1">
        <h2 className="text-lg font-bold">{words('adminOperationsPanel.platformOperations')}</h2>
        <p className="text-sm text-[var(--muted)]">{words('adminOperationsPanel.supportTimelineInvitationsTesterCohort')}</p>
        {me && <p className="text-xs text-[var(--muted)]" data-testid="admin-ops-capabilities">{me.platformAdmin ? words('adminOperationsPanel.platformAdmin') : me.roles.length ? me.roles.join(', ') : words('adminOperationsPanel.noSupportRoles')}{` · ${me.capabilities.join(', ') || words('adminOperationsPanel.readOnly')}`}</p>}
      </header>
      <div role="tablist" aria-label={words('adminOperationsPanel.operationsSections')} className="flex flex-wrap gap-2 border-b border-[var(--line)] pb-3">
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
          <div className="flex items-center justify-between"><h3 className="font-semibold">{words('adminOperationsPanel.operationalOverview')}</h3><button type="button" className={btnCls} disabled={busy !== ''} onClick={() => selectTab('overview')}>{words('adminOperationsPanel.refresh')}</button></div>
          {!overview ? <p className="text-sm text-[var(--muted)]">{words('adminOperationsPanel.loading')}</p> : (
            <>
              <dl className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {Object.entries(overview.metrics).map(([key, m]) => (
                  <div key={key} className="rounded-lg border border-[var(--line)] p-3">
                    <dt className="text-xs text-[var(--muted)] break-all">{key}</dt>
                    <dd className="text-lg font-bold">{m.value === null ? words('adminOperationsPanel.unavailable') : m.value}</dd>
                    {m.note && <dd className="text-xs text-[var(--muted)]">{m.note}</dd>}
                  </div>
                ))}
              </dl>
              {overview.unavailable.length > 0 && <p className="text-xs text-[var(--warn)]">{words('adminOperationsPanel.unavailableSources', { unavailable: overview.unavailable.join(', ') })}</p>}
              <p className="text-sm">{overview.lastDailyRun?.finishedAt ? words('adminOperationsPanel.lastDailyRun', { status: overview.lastDailyRun.status || words('grantManagementPanel.unknown'), finishedAt: overview.lastDailyRun.finishedAt }) : words('adminOperationsPanel.lastDailyRunNoRun')}</p>
              <p className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.scheduledJobSScheduleS', { count: overview.jobs.length, count2: overview.schedules.length, checkedAt: overview.checkedAt })}</p>
            </>
          )}
        </div>
      )}

      {tab === 'cohort' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-cohort`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.testerCohort')}</h3>
          {cohort.length === 0 && <p className="text-sm text-[var(--muted)]">{words('adminOperationsPanel.noTesterGrantsFound')}</p>}
          {cohort.map(row => (
            <article key={row.grant.id} className="rounded-lg border border-[var(--line)] p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <strong className="break-all">{row.email || row.uid}</strong>
                <span className="rounded-full border border-[var(--line)] px-2 text-xs">{row.lifecycle}</span>
                <span className="rounded-full border border-[var(--line)] px-2 text-xs">{row.liveAccount ? words('adminOperationsPanel.liveAccount') : words('adminOperationsPanel.isolatedTestEnvironment')}</span>
                <span className="text-xs text-[var(--muted)]">{row.grant.expiresAt ? words('adminOperationsPanel.grantedEnds', { grantedAt: row.grant.grantedAt, expiresAt: row.grant.expiresAt }) : words('adminOperationsPanel.granted', { grantedAt: row.grant.grantedAt })}</span>
              </div>
              <p className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.purpose', { purpose: row.grant.purpose || words('adminOperationsPanel.notRecorded'), reason: row.grant.reason })}</p>
              {row.workspaces.map(ws => {
                const draft = resetDraft[ws.id] || { reason: '', confirmation: '' };
                return (
                  <div key={ws.id} className="rounded-lg bg-[var(--ink)] p-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm"><span>{ws.name}</span><span className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.environment', { environment: ws.environment || words('adminOperationsPanel.notMarked') })}</span></div>
                    {ws.resetEligible ? (
                      <div className="grid gap-2 md:grid-cols-3">
                        <Field label={words('adminOperationsPanel.resetReason', { name: ws.name })}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.resetReason', { name: ws.name })} value={draft.reason} onChange={e => setResetDraft(prev => ({ ...prev, [ws.id]: { ...draft, reason: e.target.value } }))} /></Field>
                        <Field label={words('adminOperationsPanel.resetConfirmation', { name: ws.name })}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.resetConfirmation', { name: ws.name })} placeholder={RESET_CONFIRMATION} value={draft.confirmation} onChange={e => setResetDraft(prev => ({ ...prev, [ws.id]: { ...draft, confirmation: e.target.value } }))} /></Field>
                        <div className="flex items-end gap-2">
                          <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => previewReset(row.uid, ws.id)}>{words('adminOperationsPanel.previewReset')}</button>
                          <button type="button" className={primaryCls} disabled={busy !== '' || draft.confirmation !== RESET_CONFIRMATION || draft.reason.trim().length < 8} onClick={() => confirmReset(row.uid, ws.id)}>{words('adminOperationsPanel.resetTestEnvironment')}</button>
                        </div>
                      </div>
                    ) : <p className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.resetUnavailable', { resetBlockedReason: ws.resetBlockedReason || words('adminOperationsPanel.notIsolatedTestWorkspace') })}</p>}
                  </div>
                );
              })}
              <div className="grid gap-2 md:grid-cols-3">
                <Field label={words('adminOperationsPanel.feedbackOutcome', { email: row.email || row.uid })}>
                  <select className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.feedbackOutcome', { email: row.email || row.uid })} value={(feedbackDraft[row.uid]?.outcome) || 'neutral'} onChange={e => setFeedbackDraft(prev => ({ ...prev, [row.uid]: { outcome: e.target.value as 'positive' | 'neutral' | 'issue', message: prev[row.uid]?.message || '' } }))}>
                    <option value="positive">{words('adminOperationsPanel.positive')}</option><option value="neutral">{words('adminOperationsPanel.neutral')}</option><option value="issue">{words('adminOperationsPanel.issue')}</option>
                  </select>
                </Field>
                <Field label={words('adminOperationsPanel.feedbackMessage', { email: row.email || row.uid })}>
                  <input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.feedbackMessage', { email: row.email || row.uid })} value={feedbackDraft[row.uid]?.message || ''} onChange={e => setFeedbackDraft(prev => ({ ...prev, [row.uid]: { outcome: prev[row.uid]?.outcome || 'neutral', message: e.target.value } }))} />
                </Field>
                <div className="flex items-end"><button type="button" className={btnCls} disabled={busy !== '' || !(feedbackDraft[row.uid]?.message || '').trim()} onClick={() => recordFeedback(row.uid)}>{words('adminOperationsPanel.recordFeedback')}</button></div>
              </div>
              {row.feedback.length > 0 && <ul className="text-xs text-[var(--muted)] space-y-1">{row.feedback.slice(0, 3).map(f => <li key={f.id}>{f.outcome}: {f.message}</li>)}</ul>}
            </article>
          ))}
        </div>
      )}

      {tab === 'invitations' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-invitations`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.staffInvitations')}</h3>
          <div className="grid gap-3 md:grid-cols-3 items-end">
            <Field label={words('adminOperationsPanel.email')}><input id={ids.email} className={`input-field ${inputCls}`} type="email" value={invEmail} onChange={e => setInvEmail(e.target.value)} /></Field>
            <Field label={words('adminOperationsPanel.role')}>
              <select id={ids.role} className={`input-field ${inputCls}`} value={invRole} onChange={e => setInvRole(e.target.value)}>
                {(me?.matrix || []).map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                {me?.platformAdmin && <option value="platform_admin">{words('adminOperationsPanel.platformAdministrator')}</option>}
              </select>
            </Field>
            <Field label={words('adminOperationsPanel.invitationReason')}><input id={ids.invReason} className={`input-field ${inputCls}`} value={invReason} onChange={e => setInvReason(e.target.value)} /></Field>
          </div>
          <button type="button" className={primaryCls} disabled={busy !== '' || !invEmail || invReason.trim().length < 8} onClick={createInvitation}>{words('adminOperationsPanel.sendInvitation')}</button>
          <ul className="space-y-2 text-sm">
            {invitations.map(inv => (
              <li key={inv.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] p-2">
                <span className="break-all">{inv.email}</span><span className="text-xs">{stateWord(inv.role)}</span><span className="text-xs text-[var(--muted)]">{stateWord(inv.status)}</span>
                {inv.status === 'pending' && <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => revokeInvitation(inv.id)}>{words('adminOperationsPanel.revoke')}</button>}
              </li>
            ))}
          </ul>
          {me && <ExpandableSection title={words('adminOperationsPanel.supportRoleMatrix')} className="text-xs text-[var(--muted)] p-3"><ul className="space-y-1">{me.matrix.map(r => <li key={r.id}><strong>{r.label}</strong>: {r.capabilities.join(', ')} — {r.description}</li>)}</ul></ExpandableSection>}
        </div>
      )}

      {tab === 'notes' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-notes`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.adminNotes')}</h3>
          <div className="grid gap-3 md:grid-cols-4 items-end">
            <Field label={words('adminOperationsPanel.noteTargetType')}><select id={ids.noteTarget} className={`input-field ${inputCls}`} value={noteType} onChange={e => setNoteType(e.target.value as 'user' | 'workspace')}><option value="user">{words('adminOperationsPanel.user')}</option><option value="workspace">{words('adminOperationsPanel.workspace')}</option></select></Field>
            <Field label={words('adminOperationsPanel.noteTargetId')}><input id={ids.noteId} className={`input-field ${inputCls}`} value={noteTarget} onChange={e => setNoteTarget(e.target.value)} /></Field>
            <Field label={words('adminOperationsPanel.noteReason')}><input id={ids.noteReason} className={`input-field ${inputCls}`} value={noteReason} onChange={e => setNoteReason(e.target.value)} /></Field>
            <button type="button" className={btnCls} disabled={busy !== '' || !noteTarget} onClick={loadNotes}>{words('adminOperationsPanel.loadNotes')}</button>
          </div>
          <Field label={words('adminOperationsPanel.noteBody')}><textarea id={ids.noteBody} rows={3} className={`input-field ${inputCls} py-2`} value={noteBody} onChange={e => setNoteBody(e.target.value)} /></Field>
          <button type="button" className={primaryCls} disabled={busy !== '' || !noteTarget || noteReason.trim().length < 3 || !noteBody.trim()} onClick={addNote}>{words('adminOperationsPanel.addNote')}</button>
          <ul className="space-y-2 text-sm">{notes.map(n => <li key={n.id} className="rounded-lg border border-[var(--line)] p-2"><p className="whitespace-pre-wrap break-words">{n.body}</p><p className="text-xs text-[var(--muted)]">{n.authorEmail} · {n.createdAt} · {n.reason}</p></li>)}</ul>
        </div>
      )}

      {tab === 'billing' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-billing`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.billingOperationsReadOnly')}</h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field label={words('adminOperationsPanel.userIdEmail')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.billingUserIdEmail')} value={billingQuery} onChange={e => setBillingQuery(e.target.value)} /></Field>
            <button type="button" className={primaryCls} disabled={busy !== '' || !billingQuery.trim()} onClick={loadBilling}>{words('adminOperationsPanel.loadBillingFacts')}</button>
          </div>
          {billing && (
            <div className="space-y-2 text-sm">
              <p className="text-xs text-[var(--muted)]">{billing.note} {words('adminOperationsPanel.checked', { checkedAt: billing.checkedAt })}</p>
              {!billing.found && <p className="text-sm text-[var(--muted)]">{words('adminOperationsPanel.noProfileRowUserId')}</p>}
              <ul className="space-y-2">
                {billing.workspaces.map(w => (
                  <li key={w.id} className="rounded-lg border border-[var(--line)] p-3">
                    <div className="flex flex-wrap gap-2"><strong>{w.name}</strong><span>{w.effectivePlan}</span><span className="text-xs text-[var(--muted)]">{w.planSource}</span>{w.stillBilled && <span className="text-xs text-[var(--warn)]">{words('adminOperationsPanel.stillBilledStripe')}</span>}{w.tester && <span className="text-xs">{words('adminOperationsPanel.tester')}</span>}</div>
                    <p className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.subscription', { subscriptionIdMasked: w.subscription.subscriptionIdMasked || words('adminOperationsPanel.none'), status: w.subscription.status || words('adminOperationsPanel.noStripeStatus') })}</p>
                    {w.discrepancies.length > 0 && <p className="text-xs text-[var(--warn)]">{words('adminOperationsPanel.drift', { discrepancies: w.discrepancies.join('; ') })}</p>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-[var(--muted)]">{billing.grants.length === 0 ? words('adminOperationsPanel.grantsNone') : words('adminOperationsPanel.grants', { grants: billing.grants.map(g => `${g.kind} · ${g.effectiveStatus}`).join('; ') })}</p>
            </div>
          )}
        </div>
      )}

      {tab === 'timeline' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-timeline`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.supportTimeline')}</h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field label={words('adminOperationsPanel.timelineTarget')}><select className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.timelineTargetType')} value={timelineKind} onChange={e => setTimelineKind(e.target.value as 'userId' | 'workspaceId')}><option value="userId">{words('adminOperationsPanel.user')}</option><option value="workspaceId">{words('adminOperationsPanel.workspace')}</option></select></Field>
            <Field label={words('adminOperationsPanel.targetId')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.timelineTargetId')} value={timelineId} onChange={e => setTimelineId(e.target.value)} /></Field>
            <button type="button" className={primaryCls} disabled={busy !== '' || !timelineId.trim()} onClick={loadTimeline}>{words('adminOperationsPanel.loadTimeline')}</button>
          </div>
          {timeline && (
            <>
              {timeline.sourcesUnavailable.length > 0 && <p className="text-xs text-[var(--warn)]">{words('adminOperationsPanel.unavailableSources2', { sourcesUnavailable: timeline.sourcesUnavailable.join(', ') })}</p>}
              <ol className="space-y-2 text-sm">{timeline.entries.map(e => <li key={e.id} className="rounded-lg border border-[var(--line)] p-2"><span className="text-xs text-[var(--muted)]">{e.at} · {e.kind}</span><p className="font-semibold break-words">{e.title}</p><p className="text-xs break-words">{e.detail}</p>{e.actor && <p className="text-xs text-[var(--muted)]">{e.actor}</p>}</li>)}</ol>
            </>
          )}
        </div>
      )}

      {tab === 'data' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-data`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.dataRights')}</h3>
          <div className="grid gap-3 md:grid-cols-4 items-end">
            <Field label={words('adminOperationsPanel.subjectUserId')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.dataRightsSubjectUserId')} value={dataSubject} onChange={e => setDataSubject(e.target.value)} /></Field>
            <Field label={words('adminOperationsPanel.requestType')}><select className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.dataRightsRequestType')} value={dataType} onChange={e => setDataType(e.target.value)}><option value="export">{words('adminOperationsPanel.export')}</option><option value="access">{words('adminOperationsPanel.access')}</option><option value="deletion">{words('adminOperationsPanel.deletion')}</option><option value="rectification">{words('adminOperationsPanel.rectification')}</option></select></Field>
            <Field label={words('adminOperationsPanel.requestReason')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.dataRightsRequestReason')} value={dataReason} onChange={e => setDataReason(e.target.value)} /></Field>
            <Field label={words('adminOperationsPanel.identityVerificationMethod')}><select className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.identityVerificationMethod')} value={dataIdentityMethod} onChange={e => setDataIdentityMethod(e.target.value as typeof dataIdentityMethod)}><option value="signed_in_session">{words('adminOperationsPanel.signedSession')}</option><option value="verified_email">{words('adminOperationsPanel.verifiedEmail')}</option><option value="support_ticket">{words('adminOperationsPanel.supportTicket')}</option></select></Field>
            <Field label={words('adminOperationsPanel.identityVerificationReference')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.identityVerificationReference')} placeholder={words('adminOperationsPanel.sessionEmailTicketReference')} value={dataIdentityReference} onChange={e => setDataIdentityReference(e.target.value)} /></Field>
            <button type="button" className={primaryCls} disabled={busy !== '' || !dataSubject || dataReason.trim().length < 8 || !dataIdentityReference.trim()} onClick={createDataRequest}>{words('adminOperationsPanel.openRequest')}</button>
          </div>
          <p className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.recordHowRequestersIdentityWas')}</p>
          <Field label={words('adminOperationsPanel.exactConfirmationPhraseExportAccount')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.dataRightsConfirmation')} value={confirmText} onChange={e => setConfirmText(e.target.value)} /></Field>
          <ul className="space-y-2 text-sm">
            {dataRequests.map(r => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] p-2">
                <span className="break-all">{r.subjectUid}</span><span className="text-xs">{stateWord(r.type)}</span><span className="text-xs text-[var(--muted)]">{stateWord(r.status)}</span>
                {r.identityVerification && <span className="text-xs text-[var(--muted)]">{words('adminOperationsPanel.identity', { method: r.identityVerification.method })}</span>}
                {(r.type === 'export' || r.type === 'access') && r.status !== 'completed' && <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => runExport(r.id)}>{words('adminOperationsPanel.runExport')}</button>}
                {r.type === 'deletion' && r.status !== 'completed' && me?.platformAdmin && <button type="button" className={btnCls} disabled={busy !== ''} onClick={() => runDeletion(r.id)}>{words('adminOperationsPanel.deleteAccount')}</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {tab === 'staff' && (
        <div className="space-y-4" role="tabpanel" aria-labelledby={`${ids.tab}-staff`}>
          <h3 className="font-semibold">{words('adminOperationsPanel.supportRoles')}</h3>
          <div className="grid gap-3 md:grid-cols-3 items-end">
            <Field label={words('adminOperationsPanel.userId')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.staffUserId')} value={staffUid} onChange={e => setStaffUid(e.target.value)} /></Field>
            <Field label={words('adminOperationsPanel.rolesCommaSeparated')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.staffRoles')} value={staffRoles} onChange={e => setStaffRoles(e.target.value)} /></Field>
            <Field label={words('adminOperationsPanel.assignmentReason')}><input className={`input-field ${inputCls}`} aria-label={words('adminOperationsPanel.staffAssignmentReason')} value={staffReason} onChange={e => setStaffReason(e.target.value)} /></Field>
          </div>
          <button type="button" className={primaryCls} disabled={busy !== '' || !staffUid || staffRoles.trim().length === 0 || staffReason.trim().length < 8} onClick={assignStaff}>{words('adminOperationsPanel.assignSupportRoles')}</button>
          <ul className="space-y-2 text-sm">{staff.map(s => <li key={s.uid} className="rounded-lg border border-[var(--line)] p-2"><strong>{s.email || s.uid}</strong> · {s.roles.join(', ')} <span className="text-xs text-[var(--muted)]">({s.reason})</span></li>)}</ul>
          {me && <ul className="text-xs text-[var(--muted)] space-y-1">{me.matrix.map(r => <li key={r.id}><strong>{r.label}</strong> — {r.capabilities.join(', ')}. {r.description}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}
