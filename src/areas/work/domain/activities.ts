/**
 * CF-02: the kinds of work of a project ("Design", "Site visit"), each with the hours planned for it. Time logged on the
 * project can name one; its hourly rate is kept with the other rates (`TimeRates.activities`), which not everybody may see.
 * Kept in the project's `laborBuckets`.
 */
import type { Project } from '../../../model/operations';
import type { TimeEntry } from '../../../lib/timeEntries';

export interface Activity { id: string; name: string; plannedMinutes: number }

export const MAX_ACTIVITIES = 50;
export const MAX_ACTIVITY_NAME = 80;

/** the key a kind of work has among the rates: two projects may each have their own "Design" */
export const activityKey = (projectId: string, activityId: string) => `${projectId}/${activityId}`;

export function activitiesOf(project: Pick<Project, 'laborBuckets'> | undefined): Activity[] {
  const rows: unknown = project?.laborBuckets;
  if (!Array.isArray(rows)) return [];
  return (rows as Array<Record<string, unknown> | null>).flatMap(row => {
    const id = typeof row?.id === 'string' ? row.id : '', name = typeof row?.name === 'string' ? row.name.trim() : '';
    const planned = Math.round(Number(row?.estimatedHours) * 60);
    return id && name ? [{ id, name, plannedMinutes: planned > 0 ? planned : 0 }] : [];
  });
}

/** The project's list with one kind of work added or changed; what else the others hold stays. */
export function withActivity(project: Pick<Project, 'laborBuckets'>, activity: Activity): NonNullable<Project['laborBuckets']> {
  const rows = project.laborBuckets ?? [];
  const next = { id: activity.id, name: activity.name.trim(), estimatedHours: activity.plannedMinutes / 60 };
  return rows.some(row => row.id === activity.id) ? rows.map(row => (row.id === activity.id ? { ...row, ...next } : row)) : [...rows, next];
}

/** Whether another kind of work of this project has the name already. */
export const activityNameTaken = (activities: readonly Activity[], name: string, id = '') =>
  activities.some(a => a.id !== id && a.name.toLowerCase() === name.trim().toLowerCase());

export function activityName(projects: ReadonlyArray<Pick<Project, 'id' | 'laborBuckets'>>, entry: { projectId?: string; activityId?: string }): string {
  return entry.activityId ? activitiesOf(projects.find(p => p.id === entry.projectId)).find(a => a.id === entry.activityId)?.name ?? '' : '';
}

export interface ActivityTime extends Activity { loggedMinutes: number; leftMinutes: number | null }

/** Planned and logged for each kind of work, and the project's time that names none (or one taken off the list since). */
export function activityTime(projectId: string, activities: readonly Activity[], entries: ReadonlyArray<Pick<TimeEntry, 'projectId' | 'activityId' | 'minutes'>>): { rows: ActivityTime[]; otherMinutes: number } {
  const logged = new Map<string, number>();
  let otherMinutes = 0;
  for (const entry of entries) {
    if (entry.projectId !== projectId) continue;
    if (entry.activityId && activities.some(a => a.id === entry.activityId)) logged.set(entry.activityId, (logged.get(entry.activityId) ?? 0) + entry.minutes);
    else otherMinutes += entry.minutes;
  }
  return {
    otherMinutes,
    rows: activities.map(a => {
      const loggedMinutes = logged.get(a.id) ?? 0;
      return { ...a, loggedMinutes, leftMinutes: a.plannedMinutes ? a.plannedMinutes - loggedMinutes : null };
    }),
  };
}
