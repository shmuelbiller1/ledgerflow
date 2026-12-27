import { bookCurrencyFrom } from './bookCurrency';
import { workspaceRole } from './periodLock';
import { automationStopped, recordingLimitOn, type RecordingLimit, type RecordMatchesSwitchWithDaily } from './scheduledWork';
import { RECORDING_GROUPS, recordingGroupsOf, type RecordingGroup, type RecordingWaitCode } from './recordingRules';

/** Where Flo's own switch lives inside `workspace.scheduledWorkflows` (#1470 E18, E19). Written only by the server. */
export const FLO_RECORDING = 'floRecording';

/** The owner's switch for Flo: the same amounts as for a connected app, the kinds of work, and today's total. */
export interface FloRecordingSwitch extends RecordMatchesSwitchWithDaily {
  groups?: RecordingGroup[];
  daily?: { day: string; acceptedCents: number };
}
type Books = { scheduledWorkflows?: unknown; uid?: unknown; roles?: unknown; currency?: string; baseCurrency?: string };

export function floRecordingSwitch(workspace: Pick<Books, 'scheduledWorkflows'> | null | undefined): FloRecordingSwitch {
  const stored = (workspace?.scheduledWorkflows as Record<string, unknown> | null | undefined)?.[FLO_RECORDING];
  return stored && typeof stored === 'object' ? stored as FloRecordingSwitch : {};
}

/** What Flo may record without asking, or null. It stops the moment the person who turned it on is no longer an owner, or an owner stops all of it. */
export function floRecordingOn(workspace: Books | null | undefined): { limit: RecordingLimit; groups: readonly RecordingGroup[] } | null {
  if (!workspace || automationStopped(workspace)) return null;
  const stored = floRecordingSwitch(workspace);
  const limit = recordingLimitOn(stored, bookCurrencyFrom(workspace) ?? '');
  if (!limit || workspaceRole(workspace, limit.byUid) !== 'owner') return null;
  return { limit, groups: recordingGroupsOf(stored.groups) };
}

/** What one answer of Flo recorded alone, and why its other new steps wait. */
export interface FloRecordingReport {
  recorded: Array<{ stepId: string; title: string }>;
  waiting: Array<{ stepId: string; code: RecordingWaitCode; group: RecordingGroup | null }>;
}

const WAIT_CODES: readonly RecordingWaitCode[] = ['kind_off', 'amount', 'day_total', 'rule', 'unsure'];

/** The report as it came over the network; anything else is left out. */
export function safeFloRecording(raw: unknown): FloRecordingReport | undefined {
  const { recorded, waiting } = (raw && typeof raw === 'object' ? raw : {}) as Partial<FloRecordingReport>;
  if (!Array.isArray(recorded) || !Array.isArray(waiting)) return undefined;
  return {
    recorded: recorded.filter(row => typeof row?.stepId === 'string' && typeof row.title === 'string'),
    waiting: waiting.filter(row => typeof row?.stepId === 'string' && WAIT_CODES.includes(row.code))
      .map(row => ({ stepId: row.stepId, code: row.code, group: RECORDING_GROUPS.find(group => group === row.group) ?? null })),
  };
}
