/**
 * The daily round (docs/prompts/SETUP-FILES-ROUND.md part 3): one owner-chosen time in the books'
 * time zone and on the owner's days. Everything here is pure and browser-safe so the server job,
 * the connected-AI door and the Settings screen use the same rules.
 */
import { addDaysYMD, formatTzDate, weekdayYMD } from '../../../lib/calendarDate';
import type { DailyRoundSwitch } from '../../../lib/scheduledWork';

export const DAILY_ROUND = 'dailyRound' as const;
export const DAILY_ROUND_STATE = 'dailyRoundState' as const;
export const DAILY_ROUND_STEPS = ['fetch', 'readFiles', 'match', 'record', 'prepare', 'monthEnd'] as const;
export type DailyRoundStepName = (typeof DAILY_ROUND_STEPS)[number];
export const DAILY_ROUND_DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export const DAILY_ROUND_DEFAULT_TIME = '07:00';
/** Monday to Friday, the safe default until the owner chooses other days. */
export const DAILY_ROUND_DEFAULT_DAYS = [1, 2, 3, 4, 5] as const;
export const DAILY_ROUND_MAX_QUESTIONS = 6;

export type DailyRoundTrigger = 'schedule' | 'connected-ai' | 'flo' | 'screen';

export interface DailyRoundQuestion {
  id: string;
  question: string;
  proposedAnswer: string;
}

export interface DailyRoundStepResult {
  at: string;
  ok: boolean;
  data: Record<string, unknown>;
}

export interface DailyRoundCurrent {
  roundId: string;
  slot: string;
  trigger: DailyRoundTrigger;
  startedAt: string;
  since: string;
  actorUid: string;
  steps: Partial<Record<DailyRoundStepName, DailyRoundStepResult>>;
  pausedAt?: string;
  leaseUntil?: string;
  /** the company a company-limited assistant started this round for; never resume another scope */
  companyScope?: string;
}

export interface DailyRoundSummary {
  roundId: string;
  slot: string;
  trigger: DailyRoundTrigger;
  startedAt: string;
  completedAt: string;
  since: string;
  steps: Partial<Record<DailyRoundStepName, DailyRoundStepResult>>;
  failures: string[];
  questions: DailyRoundQuestion[];
  message: string;
  notifiedAt?: string;
}

export interface DailyRoundState {
  current?: DailyRoundCurrent;
  last?: DailyRoundSummary;
  lastCompletedAt?: string;
  /** the last scheduled local slot that finished, so another trigger cannot make the timer repeat it */
  scheduledSlot?: string;
}

export function isValidDailyRoundTime(time: unknown): time is string {
  return typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function isValidTimezone(timezone: unknown): timezone is string {
  if (typeof timezone !== 'string' || !timezone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone.trim() }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function normalizeDailyRoundDays(days: unknown): number[] | null {
  if (!Array.isArray(days) || days.length === 0 || days.length > 7) return null;
  const unique = new Set<number>();
  for (const day of days) {
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) return null;
    unique.add(day);
  }
  return [...unique].sort((a, b) => a - b);
}

/** The time zone of the books, or UTC when the books have none that is valid. */
export function booksTimezone(workspace: { timezone?: unknown } | null | undefined): string {
  return isValidTimezone(workspace?.timezone) ? workspace.timezone.trim() : 'UTC';
}

function localParts(instant: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value ?? 0);
  return { year: value('year'), month: value('month'), day: value('day'), hour: value('hour'), minute: value('minute'), second: value('second') };
}

const twoDigits = (value: number) => String(value).padStart(2, '0');
const localEpoch = (parts: ReturnType<typeof localParts>) => Date.parse(`${String(parts.year).padStart(4, '0')}-${twoDigits(parts.month)}-${twoDigits(parts.day)}T${twoDigits(parts.hour)}:${twoDigits(parts.minute)}:${twoDigits(parts.second)}Z`);

/**
 * The instant of a wall-clock time in a time zone. A repeated fall-back time uses its first
 * occurrence. A nonexistent spring-forward time runs at the next valid local instant (the
 * transition moment), never earlier than the chosen time.
 */
export function timezoneInstant(day: string, time: string, timezone: string): Date {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  if (!Number.isFinite(wanted)) return new Date(Number.NaN);
  const offsets = new Set<number>();
  for (const hours of [-48, -24, 0, 24, 48]) {
    const probe = wanted + hours * 3_600_000;
    offsets.add(localEpoch(localParts(new Date(probe), timezone)) - probe);
  }
  const candidates = [...offsets].map(offset => wanted - offset);
  const localAt = (instant: number) => localEpoch(localParts(new Date(instant), timezone));
  const valid = candidates.filter(instant => localAt(instant) === wanted);
  if (valid.length) return new Date(Math.min(...valid));
  const before = candidates.filter(instant => localAt(instant) < wanted).sort((a, b) => a - b);
  const after = candidates.filter(instant => localAt(instant) >= wanted).sort((a, b) => a - b);
  let low = before[before.length - 1] ?? Math.min(...candidates) - 3_600_000;
  let high = after[0] ?? Math.max(...candidates) + 3_600_000;
  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2000) * 1000;
    if (localAt(mid) >= wanted) high = mid;
    else low = mid;
  }
  return new Date(high);
}

export function localTimeInTimezone(instant: Date, timezone: string): string {
  const parts = localParts(instant, timezone);
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

/** The latest scheduled slot that is due at `now` and started after the switch was turned on. */
export function mostRecentDailyRoundSlot(
  now: Date,
  schedule: { time: string; days: number[]; timezone: string; at?: string },
): { slot: string; dueAt: Date } | null {
  if (!isValidDailyRoundTime(schedule.time) || !isValidTimezone(schedule.timezone)) return null;
  const days = normalizeDailyRoundDays(schedule.days);
  if (!days) return null;
  const after = schedule.at ? Date.parse(schedule.at) : Number.NEGATIVE_INFINITY;
  const today = formatTzDate(now, schedule.timezone);
  for (let back = 0; back <= 8; back++) {
    const slot = addDaysYMD(today, -back);
    if (!days.includes(weekdayYMD(slot))) continue;
    const dueAt = timezoneInstant(slot, schedule.time, schedule.timezone);
    if (dueAt.getTime() <= now.getTime() && dueAt.getTime() > after) return { slot, dueAt };
  }
  return null;
}

export function nextDailyRoundAt(
  now: Date,
  schedule: { time: string; days: number[]; timezone: string; at?: string },
): { slot: string; dueAt: Date } | null {
  if (!isValidDailyRoundTime(schedule.time) || !isValidTimezone(schedule.timezone)) return null;
  const days = normalizeDailyRoundDays(schedule.days);
  if (!days) return null;
  const after = schedule.at ? Date.parse(schedule.at) : Number.NEGATIVE_INFINITY;
  const today = formatTzDate(now, schedule.timezone);
  for (let ahead = 0; ahead <= 8; ahead++) {
    const slot = addDaysYMD(today, ahead);
    if (!days.includes(weekdayYMD(slot))) continue;
    const dueAt = timezoneInstant(slot, schedule.time, schedule.timezone);
    if (dueAt.getTime() > now.getTime() && dueAt.getTime() > after) return { slot, dueAt };
  }
  return null;
}

/** A valid stored round switch, or null while off or incomplete. */
export function dailyRoundSchedule(workspace: { scheduledWorkflows?: unknown; timezone?: unknown } | null | undefined): (Required<Pick<DailyRoundSwitch, 'time' | 'days' | 'timezone' | 'byUid' | 'at'>>) | null {
  const stored = (workspace?.scheduledWorkflows as { dailyRound?: DailyRoundSwitch } | null | undefined)?.dailyRound;
  if (!stored || stored.enabled !== true) return null;
  const days = normalizeDailyRoundDays(stored.days);
  if (!isValidDailyRoundTime(stored.time) || !days || !stored.byUid || !stored.at) return null;
  const timezone = isValidTimezone(stored.timezone) ? stored.timezone : booksTimezone(workspace as { timezone?: unknown });
  return { time: stored.time, days, timezone, byUid: stored.byUid, at: stored.at };
}

export function dailyRoundState(workspace: { scheduledWorkflows?: unknown } | null | undefined): DailyRoundState {
  const state = (workspace?.scheduledWorkflows as { dailyRoundState?: DailyRoundState } | null | undefined)?.dailyRoundState;
  return state && typeof state === 'object' ? state : {};
}

/** The round id is stable for a scheduled slot and unique for an outside/manual round. */
export function dailyRoundIdFor(trigger: DailyRoundTrigger, slot: string, now: Date): string {
  return trigger === 'schedule' ? `schedule:${slot}` : `${trigger}:${slot}:${now.toISOString()}`;
}
