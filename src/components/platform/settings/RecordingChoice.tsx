import React, { useId, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { toast } from 'sonner';
import { useArea } from '../../../locales/useArea';
import { recordingAloneWords } from '../../../locales/areas/recording-alone';
import { RECORDING_GROUPS, recordingGroupsOf, type RecordingGroup } from '../../../lib/recordingRules';
import type { RecordMatchesSwitchWithDaily } from '../../../lib/scheduledWork';
import type { RecordingChange } from '../../../hooks/useFloRecording';
import { formatCurrency } from '../../../lib/moneyFormat';
import { commandErrorMessage } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { MoneyInput } from '../../ui/MoneyInput';

const FIELD = 'w-40 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]';

/**
 * The owner's switch for recording without asking, for Flo and for a connected app (#1470 E14, E18, E19): the amount
 * above which it always asks, an amount for one day if they want one, and the kinds of work. Everybody else sees it.
 */
export default function RecordingChoice({ stored, groups, home, active, stopped, isOwner = true, busy = false, save }: {
  stored: RecordMatchesSwitchWithDaily | null; groups?: unknown; home: string;
  /** on, whole, and set by somebody who is still an owner */
  active: boolean;
  /** turned on, but the person who did is no longer an owner */
  stopped?: boolean;
  isOwner?: boolean; busy?: boolean; save: (change: RecordingChange) => Promise<void>;
}) {
  const t = useArea(recordingAloneWords);
  const id = useId();
  const [typed, setTyped] = useState<number | null>(null);
  const [typedDay, setTypedDay] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const sameCurrency = stored?.currency === home;
  const cents = typed ?? (sameCurrency ? stored?.askAboveCents ?? 0 : 0);
  const day = typedDay ?? (sameCurrency ? stored?.askAbovePerDayCents ?? 0 : 0);
  const chosen = recordingGroupsOf(groups);
  const locked = saving || busy;

  const send = async (change: RecordingChange, message: string) => {
    if (running.current || busy) return;
    running.current = true; setSaving(true);
    try { await save(change); setTyped(null); setTypedDay(null); toast.success(message); }
    catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
    finally { running.current = false; setSaving(false); }
  };
  const amounts = { askAboveCents: cents, askAbovePerDayCents: day > 0 ? day : null };
  const status = active && stored?.askAboveCents
    ? stored.askAbovePerDayCents ? t('onDay', { amount: formatCurrency(stored.askAboveCents, home), day: formatCurrency(stored.askAbovePerDayCents, home) }) : t('on', { amount: formatCurrency(stored.askAboveCents, home) })
    : stopped ? t('stopped') : stored?.enabled && !sameCurrency ? t('currency') : t('off');
  const unchanged = active && cents === stored?.askAboveCents && day === (stored?.askAbovePerDayCents ?? 0);

  return (
    <div className="space-y-3">
      <p className={`text-sm font-semibold ${active ? 'text-[var(--pos)]' : 'text-[var(--text)]'}`} data-testid="recording-state">{status}</p>
      {!isOwner && <p className="text-xs text-[var(--muted)]">{t('ownersChange')}</p>}
      {isOwner && home && (
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor={`${id}-above`} className="block text-xs font-bold text-[var(--text)]">{t('above', { home })}</label>
            <MoneyInput id={`${id}-above`} value={cents} currency={home} emptyWhenZero disabled={locked} onChange={setTyped} className={FIELD} />
          </div>
          <div>
            <label htmlFor={`${id}-day`} className="block text-xs font-bold text-[var(--text)]">{t('aboveDay', { home })}</label>
            <MoneyInput id={`${id}-day`} value={day} currency={home} emptyWhenZero disabled={locked} onChange={setTypedDay} className={FIELD} />
          </div>
          <button type="button" className="btn-tonal min-h-11 px-4 text-sm" disabled={locked || cents <= 0 || unchanged} aria-busy={saving} onClick={() => void send({ enabled: true, ...amounts }, t('saved'))}>{saving ? t('wait.saving') : active ? t('save') : t('turnOn')}</button>
          {stored?.enabled && <button type="button" className="btn-quiet min-h-11 px-3 text-sm" disabled={locked} aria-busy={saving} onClick={() => void send({ enabled: false }, t('turnedOff'))}>{saving ? t('wait.saving') : t('turnOff')}</button>}
        </div>
      )}
      <p className="max-w-2xl text-xs text-[var(--muted)]">{t('waits')}</p>
      {active && stored?.askAboveCents && (
        <fieldset disabled={!isOwner || locked} aria-busy={saving}>
          <legend className="text-xs font-bold text-[var(--text)]">{t('kinds')}</legend>
          {RECORDING_GROUPS.map(group => (
            <label key={group} className="flex min-h-11 items-center gap-3 text-sm text-[var(--text)]">
              <input type="checkbox" className="h-5! min-h-0! w-5! min-w-0! shrink-0" checked={chosen.includes(group)}
                onChange={() => void send({ enabled: true, askAboveCents: stored.askAboveCents, groups: toggled(chosen, group) }, t('saved'))} />
              <span>{t(`kind.${group}`)}</span>
            </label>
          ))}
          <p className="mt-1 flex max-w-2xl items-start gap-3 text-xs text-[var(--muted)]"><Lock aria-hidden="true" size={16} className="mx-0.5 shrink-0" />{t('locked')}</p>
        </fieldset>
      )}
    </div>
  );
}

const toggled = (chosen: readonly RecordingGroup[], group: RecordingGroup): RecordingGroup[] =>
  RECORDING_GROUPS.filter(row => (row === group ? !chosen.includes(row) : chosen.includes(row)));
