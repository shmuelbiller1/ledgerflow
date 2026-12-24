/** The daily work an owner can turn on for a workspace. It prepares and points out; it never posts, pays, files or emails. */
export const SCHEDULED_WORK = ['prepareBills', 'utilityBills', 'bankMatching', 'receiptProcessing', 'monthEndChecklist'] as const;
export type ScheduledWork = (typeof SCHEDULED_WORK)[number];

/**
 * The one kind that does write to the books (docs/PLAN.md §20): a bank line that is certainly the payment of one open
 * invoice or bill is recorded without asking. It has its own place on the screen and always an amount above which it asks.
 */
export const RECORD_MATCHES = 'recordMatches';
export type SwitchedWork = ScheduledWork | typeof RECORD_MATCHES;

/** One switch: who last turned it, and when. Prepared bills are made in that person's name, from files added after it. */
export interface ScheduledWorkSwitch { enabled?: boolean; byUid?: string; at?: string }
export interface RecordMatchesSwitch extends ScheduledWorkSwitch { askAboveCents?: number; currency?: string }
export type ScheduledWorkflows = Partial<Record<ScheduledWork, ScheduledWorkSwitch>> & { [RECORD_MATCHES]?: RecordMatchesSwitch };

/** Anything but a stored `true` is off. */
export function scheduledWorkOn(workspace: { scheduledWorkflows?: unknown } | null | undefined, work: SwitchedWork): boolean {
  const stored = workspace?.scheduledWorkflows as ScheduledWorkflows | null | undefined;
  return stored?.[work]?.enabled === true;
}

export type RecordingLimit = Required<RecordMatchesSwitch>;

/**
 * The one rule for recording alone (docs/PLAN.md §20 step 3, §21 level 3, §22): on only with who turned it on, when,
 * an amount above zero and the books' own currency. Anything else is off. An amount set in another currency says
 * nothing about these books.
 */
export function recordingLimitOn(sw: RecordMatchesSwitch | null | undefined, home: string): RecordingLimit | null {
  if (!sw || sw.enabled !== true) return null;
  const { byUid, at, askAboveCents, currency } = sw;
  if (!byUid || !at || !Number.isSafeInteger(askAboveCents) || (askAboveCents as number) <= 0 || !home || currency !== home) return null;
  return { enabled: true, byUid, at, askAboveCents: askAboveCents!, currency: currency! };
}

/** The switch for recording clear bank matches alone, or null when it is off or not whole. */
export function recordMatchesOn(workspace: { scheduledWorkflows?: unknown } | null | undefined, home: string): RecordingLimit | null {
  const stored = workspace?.scheduledWorkflows as ScheduledWorkflows | null | undefined;
  return recordingLimitOn(stored?.[RECORD_MATCHES], home);
}
