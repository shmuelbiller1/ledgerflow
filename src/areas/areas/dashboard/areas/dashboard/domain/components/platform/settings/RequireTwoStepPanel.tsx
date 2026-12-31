import { runCommand } from '../../../lib/runCommand';
import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';

/**
 * Two-step login for everyone in this workspace (Y-30), for owners. Once on, anyone in the workspace
 * who has not set up an authenticator app is asked to before they can open the books, and everyone
 * signs in with a code. Turning it on needs the owner's own two-step login first (the server checks
 * the session), so an owner cannot lock themselves out.
 */
export default function RequireTwoStepPanel() {
  const t = useArea(settingsAccessWords);
  const id = useId();
  const role = useCurrentRole();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!workspace || role !== 'owner') return null;
  const required = workspace.requireTwoStep === true;

  const change = async (next: boolean) => {
    setBusy(true);
    setError('');
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/security/two-step`,
        method: 'PUT',
        body: { required: next },
      });
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, requireTwoStep: next } : w)));
      toast.success(next ? t('requireTwoStepPanel.everyoneWorkspaceNowSignsTwo') : t('requireTwoStepPanel.twoStepLoginNoLonger'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby={`${id}-title`} className="ledger-card p-6 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl space-y-3">
      <h2 id={`${id}-title`} className="text-lg font-black text-[var(--text)]">{t('requireTwoStepPanel.signRuleWorkspace')}</h2>
      <label className="flex items-start gap-3 text-sm text-[var(--text)]">
        <input type="checkbox" className="mt-1" checked={required} disabled={busy} onChange={e => void change(e.target.checked)} />
        <span>{t('requireTwoStepPanel.everyoneMustUseTwoStep', { name: workspace.name || t('requireTwoStepPanel.workspace') })}</span>
      </label>
      <p className="text-xs text-[var(--muted)]">{t('requireTwoStepPanel.turnTwoStepLoginYour')}</p>
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
    </section>
  );
}
