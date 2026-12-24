import RecordingChoice from './RecordingChoice';
import { useFloRecording } from '../../../hooks/useFloRecording';
import { useArea } from '../../../locales/useArea';
import { recordingAloneWords } from '../../../locales/areas/recording-alone';

/** Flo's own switch (#1470 E18, E19): in Settings and inside the chat, one setting behind both. */
export default function FloRecordingSetting() {
  const t = useArea(recordingAloneWords);
  const flo = useFloRecording();
  if (!flo) return null;
  const whole = flo.stored.enabled === true && Boolean(flo.stored.askAboveCents) && flo.stored.currency === flo.home;
  return (
    <section className="space-y-3 rounded-lg border border-[var(--line)] p-3" aria-label={t('flo.title')}>
      <div>
        <h3 className="text-sm font-bold text-[var(--text)]">{t('flo.title')}</h3>
        <p className="max-w-2xl text-xs text-[var(--muted)]">{t('flo.what')}</p>
      </div>
      <RecordingChoice key={flo.workspaceId} stored={flo.stored} groups={flo.stored.groups} home={flo.home} active={Boolean(flo.on)} stopped={whole && !flo.on} isOwner={flo.isOwner} save={flo.save} />
    </section>
  );
}
