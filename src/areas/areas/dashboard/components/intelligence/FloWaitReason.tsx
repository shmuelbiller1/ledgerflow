import React, { useState } from 'react';
import { toast } from 'sonner';
import type { FloRecordingReport } from '../../lib/floRecording';
import { RECORDING_GROUPS } from '../../lib/recordingRules';
import { useFloRecording } from '../../hooks/useFloRecording';
import { useKeptState } from '../../hooks/useKeptState';
import { useArea } from '../../locales/useArea';
import { recordingAloneWords } from '../../locales/areas/recording-alone';
import { commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';

/**
 * Beside a change Flo did not record by itself: why it waits and, for an owner, the one press that changes that (#1470
 * E19). A kind of work is offered on one change at a time, and "Not now" ends the offer for that kind.
 */
export default function FloWaitReason({ wait, offer, onOpenSettings }: { wait: FloRecordingReport['waiting'][number]; offer: boolean; onOpenSettings?: () => void }) {
  const t = useArea(recordingAloneWords);
  const flo = useFloRecording();
  const [answered, setAnswered] = useKeptState(`flo-may-record:${wait.group ?? ''}`, '');
  const [saving, setSaving] = useState(false);
  if (!flo) return null;
  const { on, isOwner } = flo;
  const group = wait.group;
  const allowed = Boolean(group && on?.groups.includes(group));
  const allow = async () => {
    if (!on || !group) return;
    setSaving(true);
    try {
      await flo.save({ enabled: true, askAboveCents: on.limit.askAboveCents, groups: RECORDING_GROUPS.filter(row => row === group || on.groups.includes(row)) });
      toast.success(t('wait.let.saved'));
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
    finally { setSaving(false); }
  };
  const quiet = 'inline-flex min-h-11 items-center px-2 text-sm underline';
  if (wait.code === 'kind_off' && allowed) return <p className="text-xs text-[var(--muted)]">{t('wait.let.saved')}</p>;
  return <div className="text-xs text-[var(--muted)]">
    <p>{wait.code === 'kind_off' && !isOwner ? t('wait.kindOffOthers') : t(`wait.${wait.code}`)}</p>
    {isOwner && on && wait.code === 'kind_off' && offer && !answered && <p>
      <button type="button" className={`${quiet} text-[var(--text)]`} disabled={saving} aria-busy={saving} onClick={() => void allow()}>{saving ? t('wait.saving') : t('wait.let')}</button>
      <button type="button" className={quiet} disabled={saving} aria-busy={saving} onClick={() => setAnswered('no')}>{saving ? t('wait.saving') : t('wait.notNow')}</button></p>}
    {isOwner && (wait.code === 'amount' || wait.code === 'day_total') && offer && onOpenSettings
      && <button type="button" className={`${quiet} text-[var(--text)]`} onClick={onOpenSettings}>{t('wait.change')}</button>}
  </div>;
}
