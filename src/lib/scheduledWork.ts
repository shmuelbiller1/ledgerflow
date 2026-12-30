/** The daily work an owner can turn on for a workspace. It prepares and points out; it never posts, pays, files or emails. */
export const SCHEDULED_WORK = ['prepareBills', 'utilityBills', 'bankMatching', 'receiptProcessing', 'monthEndChecklist'] as const;
export type ScheduledWork = (typeof SCHEDULED_WORK)[number];

/**
 * The one kind that does write to the books (docs/PLAN.md §20): a bank line that is certainly the payment of one open
 * invoice or bill is recorded without asking. It has its own place on the screen and always an amount above which it asks.
 */
export const RECORD_MATCHES = 'recordMatches';
/** The one round that brings the daily work together at an owner-chosen time (SETUP-FILES-ROUND part 3). */
export const DAILY_ROUND = 'dailyRound';
export type SwitchedWork = ScheduledWork | typeof RECORD_MATCHES | typeof DAILY_ROUND;

/** One switch: who last turned it, and when. Prepared bills are made in that person's name, from files added after it. */
export interface ScheduledWorkSwitch { enabled?: boolean; byUid?: string; at?: string }
export interface RecordMatchesSwitch extends ScheduledWorkSwitch { askAboveCents?: number; currency?: string }
export interface DailyRoundSwitch extends ScheduledWorkSwitch {
  /** local wall-clock time HH:MM in the books' time zone */
  time?: string;
  /** days of the week, 0 = Sunday .. 6 = Saturday */
  days?: number[];
  /** the books' time zone when the owner chose the time */
  timezone?: string;
}
/** A recording switch may also carry an optional day total (E14/E16). */
export interface RecordMatchesSwitchWithDaily extends RecordMatchesSwitch { askAbovePerDayCents?: number }
/** The owner's stop for everything that works by itself (#1470 H04, H06). It turns nothing off: whatever was on goes on when it ends. */
export const ALL_STOPPED = 'allStopped';
export type ScheduledWorkflows = Partial<Record<ScheduledWork | typeof ALL_STOPPED | typeof DAILY_ROUND, ScheduledWorkSwitch>> & {
  [RECORD_MATCHES]?: RecordMatchesSwitch;
  [DAILY_ROUND]?: DailyRoundSwitch;
  /** internal to the round service: unfinished steps and the last message, kept with the switches */
  dailyRoundState?: unknown;
};

/** The one question every assistant, app and nightly job asks before it does something by itself in these books. */
export function automationStopped(workspace: { scheduledWorkflows?: unknown } | null | undefined): boolean {
  return (workspace?.scheduledWorkflows as ScheduledWorkflows | null | undefined)?.[ALL_STOPPED]?.enabled === true;
}

/**
 * Books that wait to be deleted, are administratively frozen (`concurrentUserLimit === 0`), or that moved to
 * another home currency and live on in new books. A person can still read them where allowed, but nothing works
 * by itself in them: no repeating invoice, no reminder, no digest, no onboarding mail, no metering, no outbox sweep.
 */
export function booksAtRest(
  workspace: { deletedAt?: unknown; status?: unknown; movedTo?: unknown; concurrentUserLimit?: unknown } | null | undefined,
): boolean {
  return Boolean(
    workspace && (
      workspace.deletedAt ||
      workspace.status === 'pending_deletion' ||
      workspace.movedTo ||
      workspace.concurrentUserLimit === 0
    ),
  );
}

/** Anything but a stored `true` is off. */
export function scheduledWorkOn(workspace: { scheduledWorkflows?: unknown } | null | undefined, work: SwitchedWork): boolean {
  const stored = workspace?.scheduledWorkflows as ScheduledWorkflows | null | undefined;
  return stored?.[work]?.enabled === true;
}

export type RecordingLimit = Required<RecordMatchesSwitch> & { askAbovePerDayCents?: number };

/**
 * The one rule for recording alone (docs/PLAN.md §20 step 3, §21 level 3, §22): on only with who turned it on, when,
 * an amount above zero and the books' own currency. Anything else is off. An amount set in another currency says
 * nothing about these books.
 */
export function recordingLimitOn(sw: RecordMatchesSwitchWithDaily | null | undefined, home: string): RecordingLimit | null {
  if (!sw || sw.enabled !== true) return null;
  const { byUid, at, askAboveCents, currency } = sw;
  if (!byUid || !at || !Number.isSafeInteger(askAboveCents) || (askAboveCents as number) <= 0 || !home || currency !== home) return null;
  const perDay = Number.isSafeInteger(sw.askAbovePerDayCents) && (sw.askAbovePerDayCents as number) > 0 ? sw.askAbovePerDayCents : undefined;
  return { enabled: true, byUid, at, askAboveCents: askAboveCents!, currency: currency!, ...(perDay ? { askAbovePerDayCents: perDay } : {}) };
}

/** The switch for recording clear bank matches alone, or null when it is off or not whole. */
export function recordMatchesOn(workspace: { scheduledWorkflows?: unknown } | null | undefined, home: string): RecordingLimit | null {
  const stored = workspace?.scheduledWorkflows as ScheduledWorkflows | null | undefined;
  return recordingLimitOn(stored?.[RECORD_MATCHES], home);
}
