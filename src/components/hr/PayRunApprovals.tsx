/**
 * Payroll approval (U-10) on Payroll → Pay runs. Owners turn on "an owner approves pay runs that
 * others prepare", and see the runs waiting with what each pays and costs: Approve posts exactly
 * those amounts; Send back keeps nothing posted and tells whoever prepared it why. Whoever prepared
 * a run can withdraw it while it waits. With the two-person rule (P-05) every run waits, an accountant
 * may decide too, and nobody approves a run they prepared. The server decides who may do what
 * (src/server/services/payRunService.ts); this panel only asks.
 */
import { runCommand } from '../../lib/runCommand';
import ExpandableSection from '../ui/ExpandableSection';
import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency, formatDate, safeConfirm } from '../../lib/utils';
import { mayApprove, twoPersonOn } from '../../lib/twoPersonRule';
import type { PayRun } from '../../types';
import { hrWords } from '../../locales/areas/hr';
import { serverWords } from '../../locales/serverAnswer';
import { useArea } from '../../locales/useArea';
import { payFrequencyWord } from '../../areas/payroll/ui/payFrequencyWord';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

async function call(workspaceId: string, path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
  return runCommand<{ transactionId?: string; required?: boolean }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/pay-runs${path}`,
    method: method as 'POST' | 'PUT',
    body,
  });
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export default function PayRunApprovals() {
  const t = useArea(hrWords);
  const id = useId();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const uid = useAuthStore(s => s.user?.uid);
  const role = useCurrentRole();
  const payRuns = useLedgerStore(s => (s.payRuns || []) as PayRun[]);
  const setPayRuns = useLedgerStore(s => s.setPayRuns);
  useLedgerCollections('payRuns');
  const [busy, setBusy] = useState('');
  const [sendingBack, setSendingBack] = useState('');
  const [note, setNote] = useState('');

  if (!workspace) return null;
  const isOwner = role === 'owner';
  const required = workspace.payrollApproval === true;
  const twoPerson = twoPersonOn(workspace);
  const canDecide = isOwner || (twoPerson && role === 'accountant');
  const waiting = payRuns.filter(r => r.status === 'awaiting_approval').sort((a, b) => a.date.localeCompare(b.date));
  const currency = workspace.currency || openBooksCurrency();
  const change = (runId: string, patch: Partial<PayRun>) => setPayRuns(payRuns.map(r => (r.id === runId ? { ...r, ...patch } : r)));

  const posting = workspace.payrollPosting === true;
  // PY-01: pay runs are estimates; an owner decides whether they may be posted at all
  const togglePosting = async (next: boolean) => {
    if (busy) return;
    if (next && !safeConfirm(t('payRunApprovals.payRunsHereEstimatesFederal'))) return;
    setBusy('setting');
    try {
      await call(workspace.id, '/posting', 'PUT', { enabled: next });
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, payrollPosting: next } : w)));
      toast.success(next ? t('payRunApprovals.estimatedPayRunsCanNow') : t('payRunApprovals.estimatedPayRunsNoLonger'));
    } catch (err) { toast.error(errorText(err)); } finally { setBusy(''); }
  };

  const toggle = async (next: boolean) => {
    if (busy) return;
    setBusy('setting');
    try {
      await call(workspace.id, '/approval', 'PUT', { required: next });
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, payrollApproval: next } : w)));
      toast.success(next ? t('payRunApprovals.payRunsPreparedOthersNow') : t('payRunApprovals.payRunsNoLongerNeed'));
    } catch (err) { toast.error(errorText(err)); } finally { setBusy(''); }
  };

  const approve = async (run: PayRun, again = false): Promise<void> => {
    if (busy === run.id) return;
    setBusy(run.id);
    try {
      const data = await call(workspace.id, `/${encodeURIComponent(run.id)}/approve`, 'POST', again ? { again } : {});
      change(run.id, { status: 'processed', transactionId: data.transactionId, approvedBy: uid, approvedAt: new Date().toISOString() });
      toast.success(t('payRunApprovals.payRunApprovedPosted', { date: formatDate(run.date) }));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 409 && !again && /already posted/.test(serverWords(errorText(err))) && safeConfirm(t('payRunApprovals.approvePostOneAsWell', { errorText: errorText(err) }))) {
        setBusy('');
        return approve(run, true);
      }
      toast.error(errorText(err));
    } finally { setBusy(''); }
  };

  const sendBack = async (run: PayRun) => {
    if (busy === run.id) return;
    setBusy(run.id);
    try {
      await call(workspace.id, `/${encodeURIComponent(run.id)}/reject`, 'POST', note.trim() ? { note: note.trim() } : {});
      change(run.id, { status: 'rejected', rejectionNote: note.trim(), rejectedAt: new Date().toISOString() });
      setSendingBack('');
      setNote('');
      toast.success(t('payRunApprovals.payRunSentBackNothing', { date: formatDate(run.date) }));
    } catch (err) { toast.error(errorText(err)); } finally { setBusy(''); }
  };

  const withdraw = async (run: PayRun) => {
    if (busy === run.id) return;
    if (!safeConfirm(t('payRunApprovals.withdrawPayRunNothingWas', { date: formatDate(run.date) }))) return;
    setBusy(run.id);
    try {
      await call(workspace.id, `/${encodeURIComponent(run.id)}`, 'DELETE');
      change(run.id, { status: 'withdrawn', withdrawnAt: new Date().toISOString() });
      toast.success(t('payRunApprovals.payRunWithdrawn'));
    } catch (err) { toast.error(errorText(err)); } finally { setBusy(''); }
  };

  if (!isOwner && waiting.length === 0) {
    if (twoPerson) return <p className="text-xs text-[var(--muted)]">{t('payRunApprovals.payRunsWaitSomeoneOther')}</p>;
    return required ? <p className="text-xs text-[var(--muted)]">{t('payRunApprovals.payRunsYouPrepareWait')}</p> : null;
  }

  return (
    <section aria-labelledby={`${id}-title`} className="bg-[var(--panel)] border border-[var(--line)] rounded-lg p-4 space-y-3">
      <h2 id={`${id}-title`} className="text-sm font-bold text-[var(--text)]">{t('payRunApprovals.approval')}</h2>
      {isOwner && (
        <label className="flex items-start gap-2 text-xs text-[var(--text)]">
          <input type="checkbox" className="mt-0.5" checked={posting} disabled={busy === 'setting'} onChange={e => void togglePosting(e.target.checked)} />
          <span>{t('payRunApprovals.postEstimatedPayRunsLedger')}</span>
        </label>
      )}
      {isOwner && (
        <label className="flex items-start gap-2 text-xs text-[var(--text)]">
          <input type="checkbox" className="mt-0.5" checked={required} disabled={busy === 'setting'} onChange={e => void toggle(e.target.checked)} />
          <span>{t('payRunApprovals.ownerApprovesPayRunsOthers')}</span>
        </label>
      )}
      {waiting.length === 0 ? (
        <p className="text-xs text-[var(--muted)]">{t('payRunApprovals.noPayRunWaitingApproval')}</p>
      ) : (
        <ul className="space-y-2" aria-label={t('payRunApprovals.payRunsWaitingApproval')}>
          {waiting.map(run => {
            const mine = run.uid === uid;
            return (
              <li key={run.id} className="border border-[var(--warn-line)] bg-[var(--warn-soft)] rounded-lg p-3 text-xs space-y-2">
                <p className="font-semibold text-[var(--text)]">
                  {t(run.employeeCount === 1 ? 'payRunApprovals.payRun1Person' : 'payRunApprovals.payRunPeople', { date: formatDate(run.date), value: run.schedule && run.schedule !== 'all' ? ` (${payFrequencyWord(run.schedule)})` : '', employeeCount: run.employeeCount })}
                </p>
                <p className="text-[var(--text)]">
                  {run.submittedByEmail ? t('payRunApprovals.grossPaidOutCostsPrepared', { amount: formatCurrency(run.grossCents || 0, currency), amount2: formatCurrency(run.netCents || 0, currency), amount3: formatCurrency(run.totalAmountCents, currency), submittedByEmail: run.submittedByEmail }) : t('payRunApprovals.grossPaidOutCosts', { amount: formatCurrency(run.grossCents || 0, currency), amount2: formatCurrency(run.netCents || 0, currency), amount3: formatCurrency(run.totalAmountCents, currency) })}
                </p>
                <ExpandableSection title={t('payRunApprovals.whoPaid')} className="border-[var(--warn-line)] bg-[var(--warn-soft)]">
                  <ul className="mt-1 space-y-0.5">
                    {(run.employees || []).map(e => (
                      <li key={e.employeeId}>{t('payRunApprovals.net', { name: e.name, amount: formatCurrency(e.netCents, currency), amount2: formatCurrency(e.grossCents, currency) })}</li>
                    ))}
                  </ul>
                </ExpandableSection>
                <div className="flex flex-wrap gap-2">
                  {canDecide && (
                    <>
                      {mayApprove(twoPerson, uid, run.uid) ? (
                        <button type="button" disabled={busy === run.id} aria-busy={busy === run.id} onClick={() => void approve(run)} className="min-h-11 btn-primary px-3 text-xs font-semibold disabled:opacity-50">
                          {busy === run.id ? t('payroll.working') : t('payRunApprovals.approvePost')}<span className="sr-only"> {t('payRunApprovals.payRun', { date: formatDate(run.date) })}</span>
                        </button>
                      ) : <span className="self-center text-[var(--muted)]">{t('payRunApprovals.someoneElseApprovesTwoPerson')}</span>}
                      <button type="button" disabled={busy === run.id} aria-busy={busy === run.id} aria-expanded={sendingBack === run.id} onClick={() => { setSendingBack(sendingBack === run.id ? '' : run.id); setNote(''); }} className="min-h-11 btn-tonal px-3 text-xs font-semibold disabled:opacity-50">
                        {busy === run.id ? t('payroll.working') : t('payRunApprovals.sendBack')}<span className="sr-only"> {t('payRunApprovals.payRun', { date: formatDate(run.date) })}</span>
                      </button>
                    </>
                  )}
                  {(mine || isOwner) && (
                    <button type="button" disabled={busy === run.id} aria-busy={busy === run.id} onClick={() => void withdraw(run)} className="min-h-11 btn-quiet px-3 text-xs font-semibold disabled:opacity-50 link-affordance">
                      {busy === run.id ? t('payroll.working') : t('payRunApprovals.withdraw')}<span className="sr-only link-affordance"> {t('payRunApprovals.payRun', { date: formatDate(run.date) })}</span>
                    </button>
                  )}
                </div>
                {sendingBack === run.id && (
                  <div className="space-y-2">
                    <label className="block text-[var(--text)]" htmlFor={`${id}-note-${run.id}`}>{t('payRunApprovals.whyWhoeverPreparedTold')}</label>
                    <textarea id={`${id}-note-${run.id}`} maxLength={500} value={note} onChange={e => setNote(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] p-2" rows={2} />
                    <button type="button" disabled={busy === run.id} aria-busy={busy === run.id} onClick={() => void sendBack(run)} className="btn-danger min-h-11 px-3 text-xs font-semibold disabled:opacity-50">
                      {busy === run.id ? t('payroll.working') : t('payRunApprovals.sendBack2')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
