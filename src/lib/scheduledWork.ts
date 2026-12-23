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

/**
 * The switch for recording alone, or null when it is off or not whole: without a person, an amount and the books' own
 * currency it counts as off. An amount set in another currency says nothing about these books.
 */
export function recordMatchesOn(workspace: { scheduledWorkflows?: unknown } | null | undefined, home: string): Required<RecordMatchesSwitch> | null {
  if (!scheduledWorkOn(workspace, RECORD_MATCHES)) return null;
  const { byUid, at, askAboveCents, currency } = (workspace!.scheduledWorkflows as ScheduledWorkflows)[RECORD_MATCHES]!;
  if (!byUid || !at || !Number.isSafeInteger(askAboveCents) || askAboveCents! <= 0 || !home || currency !== home) return null;
  return { enabled: true, byUid, at, askAboveCents: askAboveCents!, currency };
}
