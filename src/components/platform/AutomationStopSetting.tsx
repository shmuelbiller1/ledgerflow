import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { runNamedCommand } from '../../lib/commandByName';
import { guestSession } from '../../lib/db/guestDatabase';
import { ALL_STOPPED, automationStopped } from '../../lib/scheduledWork';
import { formatDate } from '../../lib/utils';
import { scheduledWork } from '../../locales/areas/scheduled-work';
import { useArea } from '../../locales/useArea';

/** One button for an owner: stop all assistants and automatic work, or let them go on. Everyone else sees which it is. */
export default function AutomationStopSetting() {
  const t = useArea(scheduledWork);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid);
  const isOwner = useCurrentRole() === 'owner';
  const [saving, setSaving] = useState(false);

  // nothing works by itself in the sample books
  if (!workspace?.id || guestSession()) return null;

  const stored = workspace.scheduledWorkflows?.[ALL_STOPPED];
  const stopped = automationStopped(workspace);
  const change = async () => {
    setSaving(true);
    try {
      await runNamedCommand('workspace.automationstop', { stopped: !stopped }, { workspaceId: workspace.id });
      // patch the store as it is now: the person may have signed out or switched account meanwhile
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      const next = { enabled: !stopped, byUid: uid, at: new Date().toISOString() };
      if (latest.some(w => w.id === workspace.id)) setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, scheduledWorkflows: { ...w.scheduledWorkflows, [ALL_STOPPED]: next } } : w)));
      toast.success(stopped ? t('stop.ended') : t('stop.done'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`rounded-lg border p-3 ${stopped ? 'border-[var(--neg)]/30 bg-[var(--neg)]/10' : 'border-[var(--line)]'}`}>
      <h3 className="text-sm font-bold text-[var(--text)]">{stopped ? t('stop.isStopped') : t('stop.title')}</h3>
      <p className="max-w-2xl text-xs text-[var(--muted)]">{t('stop.what')} {t('stop.goesOn')}</p>
      {stopped && stored?.at && <p className="mt-1 text-xs text-[var(--muted)]">{t('stop.since', { who: stored.byUid === uid ? t('alone.you') : t('alone.otherOwner'), date: formatDate(stored.at) })}</p>}
      {isOwner
        ? <button type="button" disabled={saving} onClick={() => void change()}
          className="mt-3 min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm font-semibold text-[var(--text)] disabled:opacity-50">
          {stopped ? t('stop.end') : t('stop.start')}
        </button>
        : <p className="mt-1 text-xs text-[var(--muted)]">{t('ownersChange')}</p>}
    </div>
  );
}
