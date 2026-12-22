import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { runNamedCommand } from '../../lib/commandByName';
import { BUDGET_EDITORS, budgetEditorsOf, type BudgetEditors } from '../../lib/budgetEditors';
import { guestSession } from '../../lib/db/guestDatabase';
import { planning } from '../../locales/areas/planning';
import { useArea } from '../../locales/useArea';

/** Who may edit budgets. An owner chooses; everyone else sees the choice. The server holds the rule (`workspace.budgeteditors`). */
export default function BudgetEditorsSetting() {
  const id = useId();
  const t = useArea(planning);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isOwner = useCurrentRole() === 'owner';
  const stored = budgetEditorsOf(workspace);
  // the choice being saved; otherwise the stored value is shown
  const [pending, setPending] = useState<BudgetEditors | null>(null);
  const label: Record<BudgetEditors, string> = {
    owners: t('budgetEditors.owners'),
    bookkeepers: t('budgetEditors.bookkeepers'),
  };

  // the sample books have one person and no server to keep the choice
  if (guestSession()) return null;

  const change = async (next: BudgetEditors) => {
    if (!workspace?.id || next === stored) return;
    setPending(next);
    try {
      await runNamedCommand('workspace.budgeteditors', { budgetEditors: next }, { workspaceId: workspace.id });
      // patch the store as it is now: the person may have signed out or switched account meanwhile
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      if (latest.some(w => w.id === workspace.id)) {
        setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, budgetEditors: next } : w)));
      }
      toast.success(t('budgetEditors.saved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
      <label htmlFor={id} className="font-semibold">{t('budgetEditors.label')}</label>
      <select id={id} value={pending ?? stored} disabled={!isOwner || pending !== null} onChange={e => change(e.target.value as BudgetEditors)}
        className="input-field max-w-full px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]">
        {BUDGET_EDITORS.map(value => <option key={value} value={value}>{label[value]}</option>)}
      </select>
      {!isOwner && <span className="text-[var(--muted)]">{t('budgetEditors.ownersChange')}</span>}
    </div>
  );
}
