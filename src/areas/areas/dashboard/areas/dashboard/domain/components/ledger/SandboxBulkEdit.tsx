import React, { useState } from 'react';
import { useAssistantText } from '../intelligence/assistantText';
import type { ReviewBulkPatch, ReviewStep } from '../../lib/sandboxReviewContract';
import { LabelSelects } from './SandboxLabelSelects';
import { useLabelAxes } from './useLabelAxes';

interface NamedRecord { id: string; name?: string; code?: string }
const label = 'block text-xs text-[var(--muted)] mb-1';
/** Names listed before the rest is only counted: a whole draft can be selected at once. */
const NAMED = 6;

/** One change to every chosen bill, to its labels or its category. The server applies all of it or none. */
export default function SandboxBulkEdit({ eligible, excluded, projects, projectName, accounts, disabled, onApply }: {
  eligible: ReviewStep[]; excluded: ReviewStep[]; projects: NamedRecord[]; projectName: string; accounts: NamedRecord[];
  disabled: boolean; onApply: (patch: ReviewBulkPatch) => Promise<boolean>;
}) {
  const t = useAssistantText();
  const titles = (steps: ReviewStep[]) => {
    const names = steps.slice(0, NAMED).map(step => `${step.position}. ${step.preview.title}`).join(', ');
    return steps.length > NAMED ? t('{names} and {count} more', { names, count: steps.length - NAMED }) : names;
  };
  const axes = useLabelAxes();
  const [projectId, setProjectId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [labels, setLabels] = useState<Record<string, string>>({});
  const chosen = Object.fromEntries(Object.entries(labels).filter(([, value]) => value));
  const patch: ReviewBulkPatch = {
    ...(projectId ? { projectId } : {}), ...(accountId ? { accountId } : {}), ...(Object.keys(chosen).length > 0 ? { dimensions: chosen } : {}),
  };
  const apply = async () => {
    if (await onApply(patch)) { setProjectId(''); setAccountId(''); setLabels({}); }
  };
  return (
    <div role="group" className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2" aria-label={t('Bulk edit')}>
      <h4 className="text-sm font-semibold text-[var(--text)]">{t('Bulk edit')}</h4>
      <p className="text-xs text-[var(--muted)]">{t('Selected rows will change')}: {titles(eligible)}</p>
      {excluded.length > 0 && <p className="text-xs text-[var(--muted)]">{t('Excluded from this edit')}: {titles(excluded)}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor="bulk-project" className={label}>{projectName}</label>
          <select id="bulk-project" className="input-field text-sm min-h-9 py-1" value={projectId} onChange={e => setProjectId(e.target.value)} disabled={disabled}>
            <option value="">—</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name || project.id}</option>)}
          </select>
        </div>
        <LabelSelects axes={axes} idPrefix="bulk-label" values={labels} disabled={disabled} className="text-sm min-h-9 py-1" labelClassName={label}
          onChange={(axis, value) => setLabels(now => ({ ...now, [axis]: value }))} />
        <div>
          <label htmlFor="bulk-account" className={label}>{t('Category')}</label>
          <select id="bulk-account" className="input-field text-sm min-h-9 py-1" value={accountId} onChange={e => setAccountId(e.target.value)} disabled={disabled}>
            <option value="">—</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{[account.code, account.name || account.id].filter(Boolean).join(' ')}</option>)}
          </select>
        </div>
        <button type="button" className="btn-tonal text-xs min-h-9 px-2.5" disabled={disabled || Object.keys(patch).length === 0} onClick={() => void apply()}>{t('Apply to selected ({count})', { count: eligible.length })}</button>
      </div>
    </div>
  );
}
