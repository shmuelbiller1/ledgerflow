import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { runNamedCommand } from '../../lib/commandByName';
import { scheduledWorkOn, type ScheduledWork } from '../../lib/scheduledWork';
import { guestSession } from '../../lib/db/guestDatabase';
import { scheduledWork } from '../../locales/areas/scheduled-work';
import { useArea } from '../../locales/useArea';

/** Daily work an owner turns on or off; everyone else sees which is on. The server holds the rule (`workspace.scheduledwork`). */
export default function ScheduledWorkSetting({ works }: { works: readonly ScheduledWork[] }) {
  const t = useArea(scheduledWork);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isOwner = useCurrentRole() === 'owner';
  const [saving, setSaving] = useState<ScheduledWork | null>(null);

  // the sample books have no server that works at night
  if (!workspace?.id || guestSession()) return null;

  const change = async (work: ScheduledWork, on: boolean) => {
    setSaving(work);
    try {
      await runNamedCommand('workspace.scheduledwork', { work, on }, { workspaceId: workspace.id });
      // patch the store as it is now: the person may have signed out or switched account meanwhile
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      if (latest.some(w => w.id === workspace.id)) {
        setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, scheduledWorkflows: { ...w.scheduledWorkflows, [work]: { enabled: on } } } : w)));
      }
      toast.success(on ? t('on') : t('off'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div>
      {works.map(work => (
        <label key={work} className={`flex min-h-11 items-start gap-3 py-2 text-sm ${isOwner ? 'cursor-pointer' : ''}`}>
          <input type="checkbox" className="mt-1" checked={scheduledWorkOn(workspace, work)} disabled={!isOwner || saving !== null}
            onChange={event => void change(work, event.target.checked)} />
          <span>
            <span className="block font-bold text-[var(--text)]">{t(`${work}.name`)}</span>
            <span className="block text-xs text-[var(--muted)]">{t(`${work}.what`)}</span>
          </span>
        </label>
      ))}
      {!isOwner && <p className="text-xs text-[var(--muted)]">{t('ownersChange')}</p>}
    </div>
  );
}
