import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runNamedCommand } from '../../../lib/commandByName';
import { runCommand } from '../../../lib/runCommand';
import { guestSession } from '../../../lib/db/guestDatabase';
import { DAILY_ROUND, scheduledWorkOn, type DailyRoundSwitch } from '../../../lib/scheduledWork';
import { RESERVED_TURN_CREDITS } from '../../../lib/aiCredits';
import { formatDate } from '../../../lib/utils';
import { scheduledWork } from '../../../locales/areas/scheduled-work';
import { useArea } from '../../../locales/useArea';
import {
  DAILY_ROUND_DEFAULT_DAYS, DAILY_ROUND_DEFAULT_TIME, DAILY_ROUND_DAYS, booksTimezone, dailyRoundSchedule,
  dailyRoundState, nextDailyRoundAt,
} from '../domain/dailyRound';

/**
 * Settings → Schedule: the one daily round, at the owner's chosen time in the books' time zone and
 * on the owner's days. Off at the start. It says what a round by Flo costs before it is turned on,
 * and that a connected-AI round costs no credits. The server holds the rule.
 */
export default function DailyRoundSetting() {
  const t = useArea(scheduledWork);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isOwner = useCurrentRole() === 'owner';
  const stored = workspace?.scheduledWorkflows?.[DAILY_ROUND] as DailyRoundSwitch | undefined;
  const savedSchedule = dailyRoundSchedule(workspace);
  const on = scheduledWorkOn(workspace, DAILY_ROUND);
  const [time, setTime] = useState(savedSchedule?.time ?? stored?.time ?? DAILY_ROUND_DEFAULT_TIME);
  const [days, setDays] = useState<number[]>(savedSchedule?.days ?? stored?.days ?? [...DAILY_ROUND_DEFAULT_DAYS]);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastMessage, setLastMessage] = useState<string | null>(null);

  if (!workspace?.id || guestSession()) return null;

  const timezone = booksTimezone(workspace as { timezone?: unknown });
  const state = dailyRoundState(workspace as { scheduledWorkflows?: unknown });
  const next = on && savedSchedule ? nextDailyRoundAt(new Date(), savedSchedule) : null;
  const dirty = time !== (savedSchedule?.time ?? stored?.time ?? DAILY_ROUND_DEFAULT_TIME)
    || days.join(',') !== (savedSchedule?.days ?? stored?.days ?? [...DAILY_ROUND_DEFAULT_DAYS]).join(',');
  const last = state.last;

  const patchStore = (nextSwitch: DailyRoundSwitch, nextState?: unknown) => {
    const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
    if (!latest.some(w => w.id === workspace.id)) return;
    setWorkspaces(latest.map(w => (w.id === workspace.id ? {
      ...w,
      scheduledWorkflows: {
        ...w.scheduledWorkflows,
        [DAILY_ROUND]: nextSwitch,
        ...(nextState ? { dailyRoundState: nextState } : {}),
      },
    } : w)));
  };

  const save = async (nextOn: boolean) => {
    if (nextOn && days.length === 0) {
      toast.error(t('round.needDays'));
      return;
    }
    setSaving(true);
    try {
      if (nextOn) {
        await runNamedCommand('workspace.scheduledwork', { work: DAILY_ROUND, on: true, time, days }, { workspaceId: workspace.id });
      } else {
        await runNamedCommand('workspace.scheduledwork', { work: DAILY_ROUND, on: false }, { workspaceId: workspace.id });
      }
      patchStore({
        ...(stored ?? {}), enabled: nextOn, time, days, timezone,
        ...(nextOn ? { byUid: useAuthStore.getState().user?.uid, at: new Date().toISOString() } : {}),
      });
      toast.success(nextOn ? t('round.saved') : t('round.turnedOff'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const runNow = async () => {
    setRunning(true);
    try {
      const result = await runCommand<{ message?: string; completedAt?: string }>({
        path: `/api/v1/workspaces/${workspace.id}/daily-round/run`, method: 'POST',
      });
      setLastMessage(result.message || '');
      if (result.completedAt) {
        patchStore(
          { ...(stored ?? {}), enabled: on, time, days, timezone },
          { ...state, lastCompletedAt: result.completedAt },
        );
      }
      toast.success(t('round.ran'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const toggleDay = (day: number) => {
    if (!isOwner || saving) return;
    setDays(current => (current.includes(day) ? current.filter(item => item !== day) : [...current, day].sort((a, b) => a - b)));
  };

  return (
    <div className="rounded-lg border border-[var(--line)] p-3" data-testid="daily-round-setting">
      <label className={`flex min-h-11 items-start gap-3 py-2 text-sm ${isOwner ? 'cursor-pointer' : ''}`}>
        <input
          type="checkbox" className="mt-1" data-testid="daily-round-toggle"
          checked={on} disabled={!isOwner || saving}
          onChange={event => void save(event.target.checked)}
        />
        <span className="font-bold text-[var(--text)]">
          {t('round.title')}
          <span className="block text-xs font-normal text-[var(--muted)]">{t('round.what')}</span>
        </span>
      </label>

      <div className="mt-1 space-y-2">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="daily-round-time" className="block text-xs font-bold text-[var(--text)]">{t('round.time')}</label>
            <input
              id="daily-round-time" type="time" value={time} disabled={!isOwner || saving}
              onChange={event => setTime(event.target.value)}
              className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
            />
          </div>
          <div>
            <span className="block text-xs font-bold text-[var(--text)]">{t('round.days')}</span>
            <div className="flex flex-wrap gap-1" role="group" aria-label={t('round.days')}>
              {DAILY_ROUND_DAYS.map(day => (
                <button
                  key={day} type="button" aria-pressed={days.includes(day)} disabled={!isOwner || saving}
                  onClick={() => toggleDay(day)}
                  className={`rounded-md border px-2 py-1 text-xs ${days.includes(day)
                    ? 'border-[var(--accent)] bg-[var(--accent)]/10 font-bold text-[var(--text)]'
                    : 'border-[var(--line)] text-[var(--muted)]'}`}
                >
                  {t(`round.day.${day}`)}
                </button>
              ))}
            </div>
          </div>
          {isOwner && (
            <button type="button" className="btn-tonal" disabled={saving || (on && !dirty) || days.length === 0} onClick={() => void save(true)}>
              {on ? t('round.save') : t('round.turnOn')}
            </button>
          )}
          {isOwner && on && (
            <button type="button" className="btn-quiet" disabled={saving} onClick={() => void save(false)}>{t('round.turnOff')}</button>
          )}
          {isOwner && (
            <button type="button" className="btn-quiet" disabled={running || saving} onClick={() => void runNow()}>
              {running ? t('round.running') : t('round.runNow')}
            </button>
          )}
        </div>

        <p className="text-xs text-[var(--muted)]">{t('round.timezone', { timezone })}</p>
        {on && next && (
          <p className="text-xs font-semibold text-[var(--text)]" data-testid="daily-round-next">
            {t('round.next', { date: formatDate(next.dueAt.toISOString()), time: savedSchedule?.time ?? time })}
          </p>
        )}
        {last?.completedAt && (
          <p className="text-xs text-[var(--muted)]" data-testid="daily-round-last">
            {t('round.last', { date: formatDate(last.completedAt) })}
            {last.message ? ` ${last.message}` : ` ${t('round.nothingToSay')}`}
          </p>
        )}
        {lastMessage && <p className="text-xs text-[var(--muted)]">{lastMessage || t('round.nothingToSay')}</p>}
        <p className="text-xs text-[var(--muted)]" data-testid="daily-round-cost">{t('round.cost', { credits: RESERVED_TURN_CREDITS })}</p>
        {!isOwner && <p className="text-xs text-[var(--muted)]">{t('ownersChange')}</p>}
      </div>
    </div>
  );
}
