/**
 * #1470 E18 (docs/PLAN.md §21): Flo's own recording switch in each set of books.
 *
 * The switch is stored on the workspace and uses the same shape and rule as a connected app's recording switch
 * (`recordMatchesOn` / `recordingLimitOn`). It is off at the start, and a missing group list means the default
 * everyday groups; an empty list means nothing is allowed.
 */
import { DEFAULT_RECORDING_GROUPS, RECORDING_GROUPS, type RecordingGroup } from './recordingRules';
import { recordingLimitOn, type RecordMatchesSwitchWithDaily, type RecordingLimit } from './scheduledWork';

export interface FloRecordingSettings {
  /** The same recording switch as §20 step 3: on only with who, when, an amount and the books' currency. */
  recordAlone?: RecordMatchesSwitchWithDaily;
  /** Groups Flo may record; missing means the default groups, and an empty list means nothing is allowed. */
  groups?: RecordingGroup[];
  /** What Flo already recorded on the current day, kept beside the switch. */
  daily?: { day: string; acceptedCents: number };
}

type WorkspaceRecording = { currency?: unknown; floRecording?: unknown } | null | undefined;

function settingsOf(workspace: WorkspaceRecording): FloRecordingSettings | undefined {
  const stored = workspace?.floRecording;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as FloRecordingSettings : undefined;
}

/** Flo's live recording limit for these books, or null when its switch is off or not whole. */
export function floRecordingLimit(workspace: WorkspaceRecording, home: string): RecordingLimit | null {
  return recordingLimitOn(settingsOf(workspace)?.recordAlone, home);
}

/** The groups Flo may record; missing means the default everyday groups, an empty list allows nothing. */
export function floRecordingGroups(workspace: WorkspaceRecording): readonly RecordingGroup[] {
  const groups = settingsOf(workspace)?.groups;
  if (!Array.isArray(groups)) return DEFAULT_RECORDING_GROUPS;
  return groups.filter((group): group is RecordingGroup => (RECORDING_GROUPS as readonly unknown[]).includes(group));
}

export function floRecordingDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function floRecordedTodayCents(workspace: WorkspaceRecording, now: number): number {
  const daily = settingsOf(workspace)?.daily;
  if (!daily || daily.day !== floRecordingDay(now) || !Number.isFinite(daily.acceptedCents)) return 0;
  return daily.acceptedCents;
}
