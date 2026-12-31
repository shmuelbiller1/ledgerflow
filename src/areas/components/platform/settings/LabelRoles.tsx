import { displayDimensionName } from '../../../lib/dimensionUtils';
/**
 * Label roles (DIM-3) in Settings → Dimensions: for each label (Project, Location, Property…), whether it is only
 * informational, fully attributed (every line needs a value) or self-balancing (and each value balances in every
 * entry). Owners and accountants change it; it saves at once. Entries that do not meet a role are listed in Data
 * Health; nothing is refused. The rules are src/lib/labelRoles.ts.
 */
import React, { useState } from 'react';
import { toast } from 'sonner';
import { saveWorkspaceAxes } from '../../../lib/workspaceSettingsSave';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../../lib/dimensionUtils';
import { LABEL_ROLES, labelRole, withLabelRole, type LabelRole } from '../../../lib/labelRoles';
import type { DimensionDefinition } from '../../../types';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

export function LabelRoles({ dimensions, onSaved }: { dimensions: DimensionDefinition[]; onSaved: (saved: DimensionDefinition[]) => void }) {
  const t = useArea(settingsRulesWords);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const axes = dimensions.filter(d => d.id !== 'category');

  const save = async (axis: DimensionDefinition, next: LabelRole, change: Pick<DimensionDefinition, 'enforceOnPost' | 'onlyWhereUsed'> = {}) => {
    if (!workspace) return;
    const saved = workspace.dimensions || DEFAULT_WORKSPACE_DIMENSIONS;
    if (!saved.some(d => d.id === axis.id)) { setError(t('labelRoles.saveLabelsFirstThenSet', { displayDimensionName: displayDimensionName(axis) })); return; }
    setBusy(axis.id);
    setError('');
    try {
      const updated = withLabelRole(saved, axis.id, next).map(d => d.id === axis.id ? { ...d, ...change } : d);
      await saveWorkspaceAxes(workspace.id, updated, saved);
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, dimensions: updated } : w)));
      onSaved(updated);
      toast.success(t('labelRoles.now', { displayDimensionName: displayDimensionName(axis), name: LABEL_ROLES[next].name.toLowerCase() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  return (
    <section aria-labelledby="label-roles-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-3">
      <h3 id="label-roles-title" className="text-sm font-bold text-[var(--text)]">{t('labelRoles.labelRoles')}</h3>
      <p className="text-xs text-[var(--muted)]">
        {t('labelRoles.chooseHowMuchEachLabel')}
      </p>
      {error && <p role="alert" className="text-xs text-[var(--neg)]">{error}</p>}
      <ul className="space-y-2">
        {axes.map(axis => (
          <li key={axis.id} className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-[var(--text)] min-w-24"><bdi>{displayDimensionName(axis)}</bdi></span>
            {canChange ? (
              <select aria-label={t('labelRoles.role', { displayDimensionName: displayDimensionName(axis) })} value={labelRole(axis)} disabled={busy === axis.id}
                onChange={e => { void save(axis, e.target.value as LabelRole); }}
                className="input-field px-2 py-1 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)]">
                {(Object.keys(LABEL_ROLES) as LabelRole[]).map(r => <option key={r} value={r}>{LABEL_ROLES[r].name}</option>)}
              </select>
            ) : <span>{LABEL_ROLES[labelRole(axis)].name}</span>}
            <span className="text-[var(--muted)]">{LABEL_ROLES[labelRole(axis)].hint}</span>
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" aria-label={t('labelRoles.enforcePost', { displayDimensionName: displayDimensionName(axis) })} checked={Boolean(axis.enforceOnPost)} disabled={!canChange || busy === axis.id} onChange={e => { void save(axis, labelRole(axis), { enforceOnPost: e.target.checked }); }} />{t('labelRoles.strictlyEnforcePosting')}</label>
            {labelRole(axis) !== 'informational' && <label className="inline-flex items-center gap-1.5"><input type="checkbox" aria-label={t('labelRoles.askOnlyWhereUsed', { displayDimensionName: displayDimensionName(axis) })} checked={Boolean(axis.onlyWhereUsed)} disabled={!canChange || busy === axis.id} onChange={e => { void save(axis, labelRole(axis), { onlyWhereUsed: e.target.checked }); }} />{t('labelRoles.onlyOnEntriesThatUse')}</label>}
          </li>
        ))}
      </ul>
    </section>
  );
}
