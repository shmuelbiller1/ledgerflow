import React, { useState } from 'react';
import { Rocket } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { ROLLOUT_CONTROLS, rolloutOn, type RolloutControl, type RolloutControls } from '../../../lib/rolloutControls';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';

/**
 * H04 (#1470): five independent rollout switches. Each kind of work is off by default. Only an
 * owner changes one; turning one off stops only that kind and leaves reads and receipts available.
 */
export default function RolloutSettings() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const role = useCurrentRole();
  const canChange = role === 'owner';
  const [saving, setSaving] = useState<RolloutControl | null>(null);
  if (!workspace) return null;

  const label: Record<RolloutControl, string> = {
    review: t('modulesSettings.rolloutReview'),
    ingestion: t('modulesSettings.rolloutIngestion'),
    jobs: t('modulesSettings.rolloutJobs'),
    externalClient: t('modulesSettings.rolloutExternalClient'),
    bulkApproval: t('modulesSettings.rolloutBulkApproval'),
  };
  const about: Record<RolloutControl, string> = {
    review: t('modulesSettings.rolloutReviewAbout'),
    ingestion: t('modulesSettings.rolloutIngestionAbout'),
    jobs: t('modulesSettings.rolloutJobsAbout'),
    externalClient: t('modulesSettings.rolloutExternalClientAbout'),
    bulkApproval: t('modulesSettings.rolloutBulkApprovalAbout'),
  };

  const change = async (control: RolloutControl, on: boolean) => {
    setSaving(control);
    try {
      const data = await runCommand<{ control: RolloutControl; on: boolean; rolloutControls?: RolloutControls }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/rollout`,
        method: 'PUT',
        body: { control, on },
      });
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, rolloutControls: data.rolloutControls ?? w.rolloutControls } : w)));
      toast.success(on ? t('modulesSettings.rolloutNowOn', { name: label[control] }) : t('modulesSettings.rolloutNowOff', { name: label[control] }));
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setSaving(null);
    }
  };

  return (
    <section aria-labelledby="rollout-title" className="space-y-4">
      <div>
        <h2 id="rollout-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><Rocket className="w-5 h-5" aria-hidden="true" /> {t('modulesSettings.rolloutControls')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('modulesSettings.rolloutIntro')}</p>
        {!canChange && <p className="text-sm text-[var(--muted)]">{t('modulesSettings.rolloutOwnersOnly')}</p>}
      </div>
      <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
        {ROLLOUT_CONTROLS.map(control => {
          const on = rolloutOn(workspace as unknown as Record<string, unknown>, control);
          return (
            <li key={control} className="p-4">
              <label htmlFor={`rollout-${control}`} className="flex items-start gap-3 text-sm text-[var(--text)]">
                <input id={`rollout-${control}`} aria-label={label[control]} type="checkbox" className="mt-1" checked={on} disabled={!canChange || saving !== null} onChange={e => void change(control, e.target.checked)} />
                <span>
                  <span className="font-semibold">{label[control]}</span>
                  <span className="block text-xs text-[var(--muted)]">{about[control]}</span>
                  <span className="block text-xs text-[var(--muted)]">{on ? t('modulesSettings.rolloutOn') : t('modulesSettings.rolloutOff')}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
