import React, { useState } from 'react';
import { toast } from 'sonner';
import type { Estimate } from '../../types';
import { formatDate } from '../../lib/utils';
import { milestonesProblem, nextMilestone, type Milestone } from '../../lib/milestones';
import { saveEstimate } from '../../lib/recordWrites';
import { useAuthStore } from '../../stores/useAuthStore';
import { estimatesWords } from '../../locales/areas/estimates';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

const field = 'px-2 py-1 text-xs bg-[var(--ink)] border border-[var(--line)] rounded text-[var(--text)]';
const newId = () => globalThis.crypto.randomUUID().slice(0, 8);

/**
 * The order's milestone schedule (V-09) in its Invoice dialog: the milestones with what is done,
 * "Invoice the next milestone" (fills its percentage), and changing the schedule (writers).
 */
export function MilestoneSchedule({ estimate, milestones, canWrite, onPick, onSaved }: {
  estimate: Pick<Estimate, 'id' | 'updatedAt'>;
  milestones: Milestone[];
  canWrite: boolean;
  onPick: (m: Milestone) => void;
  onSaved: (list: Milestone[]) => void;
}) {
  const t = useArea(estimatesWords);
  // the open workspace: a milestone write names the workspace it belongs to, not the one the tab last saw
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const [editing, setEditing] = useState<Array<Milestone & { percentText: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const next = nextMilestone(milestones);
  const draft = editing?.map(({ percentText, ...m }) => ({ ...m, percent: Number(percentText.replace(',', '.')) })) || [];
  const problem = editing ? milestonesProblem(draft) : null;

  const save = async () => {
    setBusy(true);
    try {
      const list = draft.map(m => ({ id: m.id, label: m.label.trim(), percent: m.percent, ...(m.due ? { due: m.due } : {}), ...(m.invoicedAt ? { invoicedAt: m.invoicedAt } : {}) }));
      await saveEstimate(workspaceId, { id: estimate.id, milestones: list }, { updatedAt: estimate.updatedAt, milestones });
      onSaved(list);
      setEditing(null);
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const set = (i: number, change: Partial<Milestone & { percentText: string }>) => setEditing(list => list && list.map((m, j) => (j === i ? { ...m, ...change } : m)));

  if (editing) {
    return (
      <fieldset disabled={busy} className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <legend className="text-xs font-semibold text-[var(--muted)]">{t('milestoneSchedule.milestones')}</legend>
        {editing.map((m, i) => (
          <div key={m.id} className="flex flex-wrap items-center gap-2">
            <input aria-label={t('milestoneSchedule.milestoneName', { i: i + 1 })} value={m.label} disabled={Boolean(m.invoicedAt)} onChange={e => set(i, { label: e.target.value })} placeholder={t('milestoneSchedule.halfway')} className={['input-field', field].filter(Boolean).join(' ')} />
            <input aria-label={t('milestoneSchedule.milestonePercentage', { i: i + 1 })} inputMode="decimal" value={m.percentText} disabled={Boolean(m.invoicedAt)} onChange={e => set(i, { percentText: e.target.value })} className={`input-field ${field} w-16 text-right`} />%
            <input aria-label={t('milestoneSchedule.milestoneDate', { i: i + 1 })} type="date" value={m.due || ''} disabled={Boolean(m.invoicedAt)} onChange={e => set(i, { due: e.target.value || undefined })} className={['input-field', field].filter(Boolean).join(' ')} />
            {m.invoicedAt ? <span className="text-xs text-[var(--muted)]">{t('milestoneSchedule.invoiced')}</span> : <button type="button" onClick={() => setEditing(list => list && list.filter((_, j) => j !== i))} className="text-xs text-[var(--neg)] hover:underline">{t('milestoneSchedule.removeMilestone', { i: i + 1 })}</button>}
          </div>
        ))}
        <button type="button" onClick={() => setEditing(list => [...(list || []), { id: newId(), label: '', percent: 0, percentText: '' }])} className="text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">{t('milestoneSchedule.addMilestone')}</button>
        {problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
        <div className="flex gap-2">
          <button type="button" disabled={Boolean(problem)} onClick={() => void save()} className="rounded bg-[var(--brass)] px-2.5 py-1 text-xs font-semibold text-[var(--on-brass)] disabled:opacity-50">{t('milestoneSchedule.saveMilestones')}</button>
          <button type="button" onClick={() => setEditing(null)} className="text-xs text-[var(--muted)] hover:underline">{t('estimateDepositDialog.cancel')}</button>
        </div>
      </fieldset>
    );
  }

  return (
    <div className="space-y-1 text-xs">
      {milestones.length > 0 && (
        <ul className="space-y-0.5">
          {milestones.map(m => <li key={m.id} className={m.invoicedAt ? 'text-[var(--muted)] line-through' : 'text-[var(--text)]'}><bdi>{m.label}</bdi>: {m.percent}%{m.due ? `, ${formatDate(m.due)}` : ''}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-3">
        {next && <button type="button" onClick={() => onPick(next)} className="font-semibold text-[var(--pos)] hover:underline">{fillNodes(t('milestoneSchedule.invoiceNextMilestone'), { label: <bdi>{next.label}</bdi>, percent: next.percent })}</button>}
        {canWrite && <button type="button" onClick={() => setEditing(milestones.map(m => ({ ...m, percentText: String(m.percent) })))} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">{milestones.length ? t('milestoneSchedule.changeMilestones') : t('milestoneSchedule.setMilestones')}</button>}
      </div>
    </div>
  );
}
