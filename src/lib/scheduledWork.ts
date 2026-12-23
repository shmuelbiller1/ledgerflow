/** The daily work an owner can turn on for a workspace. It prepares and points out; it never posts, pays, files or emails. */
export const SCHEDULED_WORK = ['prepareBills', 'utilityBills', 'bankMatching', 'receiptProcessing', 'monthEndChecklist'] as const;
export type ScheduledWork = (typeof SCHEDULED_WORK)[number];

/** One switch: who last turned it, and when. Prepared bills are made in that person's name, from files added after it. */
export interface ScheduledWorkSwitch { enabled?: boolean; byUid?: string; at?: string }
export type ScheduledWorkflows = Partial<Record<ScheduledWork, ScheduledWorkSwitch>>;

/** Anything but a stored `true` is off. */
export function scheduledWorkOn(workspace: { scheduledWorkflows?: unknown } | null | undefined, work: ScheduledWork): boolean {
  const stored = workspace?.scheduledWorkflows as ScheduledWorkflows | null | undefined;
  return stored?.[work]?.enabled === true;
}
