import { runCommand } from '../../../lib/runCommand';
import { commonWords } from '../../../locales/areas/common';

import React, { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { formatDate, getLocalDateISO } from '../../../lib/utils';
import { delegationProblem, type ApprovalDelegate } from '../../../lib/approvalDelegation';
import { useHandOvers } from '../../collaboration/useHandOvers';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const field = 'min-h-11 px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/**
 * "While I'm away" (BG-07) under Invoice approval: an owner or accountant names someone to approve
 * invoices over the limit in their place until a date, or takes it back. Whoever is approving in
 * someone's place sees until when.
 */
export default function ApprovalDelegatePanel({ captureSession }: { captureSession: () => () => boolean }) {
  const t = useArea(settingsAccessWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const uid = useAuthStore(s => s.user?.uid) || '';
  const role = useCurrentRole();
  const { people } = useHandOvers();
  const [to, setTo] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  if (!workspace) return null;
  const today = getLocalDateISO();
  const live = (workspace.approvalDelegates || []).filter(d => d.until >= today);
  const mine = live.find(d => d.from === uid);
  const forMe = live.filter(d => d.to === uid);
  const nameOf = (id: string) => people.find(p => p.uid === id)?.email || t('approvalDelegatePanel.teammate');
  const canHand = role === 'owner' || role === 'accountant';
  const problem = delegationProblem(workspace, uid, { to, until }, today);

  const save = async (body: Record<string, unknown>) => {
    if (!canHand || pending.current) return;
    const sameSession = captureSession();
    pending.current = true;
    setBusy(true);
    try {
      const data = await runCommand<{ approvalDelegates?: ApprovalDelegate[] }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/approval-delegate`,
        method: 'PUT',
        body,
      });
      if (!sameSession()) return;
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, approvalDelegates: data.approvalDelegates || [] } : w)));
      toast.success(body.clear ? t('approvalDelegatePanel.youApproveYourInvoicesAgain') : t('approvalDelegatePanel.approvesYourPlaceUntil', { nameOf: nameOf(String(body.to)), date: formatDate(String(body.until)) }));
      setTo(''); setUntil('');
    } catch (err) { if (sameSession()) toast.error(err instanceof Error ? err.message : String(err)); } finally { pending.current = false; if (sameSession()) setBusy(false); }
  };

  return (
    <div className="space-y-2 text-sm">
      {forMe.map(d => <p key={d.from} className="text-[var(--text)]">{t('approvalDelegatePanel.youApproveInvoicesPlaceUntil', { nameOf: nameOf(d.from), date: formatDate(d.until) })}</p>)}
      {canHand && (mine ? (
        <p className="text-[var(--text)]">{fillNodes(t('approvalDelegatePanel.approvesYourPlaceUntil2'), { nameOf: nameOf(mine.to), date: formatDate(mine.until), link: <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void save({ clear: true })} className="min-h-11 min-w-11 text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance">{busy ? commonWords.t('saving') : t('approvalDelegatePanel.takeBack')}</button> })}</p>
      ) : (
        <fieldset disabled={busy} className="flex flex-wrap items-end gap-2">
          <legend className="mb-1 text-xs font-semibold text-[var(--muted)]">{t('approvalDelegatePanel.whileYouAwaySomeoneApproves')}</legend>
          <label className="flex flex-col gap-1 text-[var(--muted)]">{t('approvalDelegatePanel.who')}
            <select value={to} onChange={e => setTo(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
              <option value="">{t('approvalDelegatePanel.choose')}</option>
              {people.filter(p => p.uid !== uid && p.role !== 'viewer').map(p => <option key={p.uid} value={p.uid}>{p.email || t('approvalDelegatePanel.teammate2', { role: p.role })}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">{t('approvalDelegatePanel.untilDayIncluded')}<input type="date" value={until} onChange={e => setUntil(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} /></label>
          <button type="button" disabled={busy || Boolean(problem)} aria-busy={busy || undefined} onClick={() => void save({ to, until })} className="min-h-11 min-w-11 rounded-lg border border-[var(--line)] px-3 py-1.5 font-semibold text-[var(--text)] disabled:opacity-50">{busy ? commonWords.t('saving') : t('approvalDelegatePanel.handOver')}</button>
          {to && until && problem && <p role="status" className="w-full text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
        </fieldset>
      ))}
    </div>
  );
}
