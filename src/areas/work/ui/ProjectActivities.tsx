import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { commandErrorMessage, runCommand } from '../../../lib/runCommand';
import { formatDuration, type TimeEntry } from '../../../lib/timeEntries';
import { safeConfirm } from '../../../lib/utils';
import { projectsWords } from '../../../locales/areas/projects';
import { useArea } from '../../../locales/useArea';
import type { Project } from '../../../types';
import { activitiesOf, activityNameTaken, activityTime, MAX_ACTIVITIES, MAX_ACTIVITY_NAME, withActivity, type Activity } from '../domain/activities';

const field = 'rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-[var(--text)]';
const MAX_PLANNED_HOURS = 100_000;
/** "" is none planned; null is not a number of hours */
const plannedMinutes = (text: string): number | null => {
  const hours = Number(text.trim().replace(',', '.'));
  return Number.isFinite(hours) && hours >= 0 && hours <= MAX_PLANNED_HOURS ? Math.round(hours * 60) : null;
};
const hoursText = (minutes: number) => (minutes ? String(Math.round((minutes / 60) * 100) / 100) : '');

/** CF-02, on a project: its kinds of work with the hours planned for each; who approves time also sees the hours logged and left. */
export default function ProjectActivities({ project, canWrite, onSave }: {
  project: Project; canWrite: boolean; onSave: (id: string, data: Partial<Project>, openedAs: Project) => Promise<unknown>;
}) {
  const t = useArea(projectsWords);
  const role = useCurrentRole();
  const seesAll = role === 'owner' || role === 'accountant';
  const activities = useMemo(() => activitiesOf(project), [project]);
  const [entries, setEntries] = useState<TimeEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState('');
  const [hours, setHours] = useState('');
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const { workspaceId } = project;
  const wanted = seesAll && activities.length > 0 && Boolean(workspaceId);

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    runCommand<{ entries?: TimeEntry[] }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/time`, method: 'GET' })
      .then(answer => { if (live) { setEntries(answer.entries ?? []); setFailed(false); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [wanted, workspaceId]);

  const { rows, otherMinutes } = useMemo(() => activityTime(project.id, activities, entries ?? []), [project.id, activities, entries]);
  const showLogged = wanted && entries !== null;
  // the server answers the 5,000 newest entries: an older project's sum would be too low
  const capped = (entries?.length ?? 0) >= 5000;

  const save = async (laborBuckets: NonNullable<Project['laborBuckets']>) => {
    setBusy(true);
    try { await onSave(project.id, { laborBuckets }, project); return true; } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); return false; } finally { setBusy(false); }
  };
  const add = async () => {
    const planned = plannedMinutes(hours);
    if (planned === null) { toast.error(t('projectActivities.badHours')); return; }
    if (activityNameTaken(activities, name)) { toast.error(t('projectActivities.nameTaken')); return; }
    if (await save(withActivity(project, { id: crypto.randomUUID(), name, plannedMinutes: planned }))) { setName(''); setHours(''); }
  };
  const plan = async (activity: Activity) => {
    const text = typed[activity.id];
    if (text === undefined) return;
    const planned = plannedMinutes(text);
    if (planned === null) { toast.error(t('projectActivities.badHours')); return; }
    if (planned === activity.plannedMinutes || await save(withActivity(project, { ...activity, plannedMinutes: planned }))) setTyped(({ [activity.id]: _done, ...rest }) => rest);
  };
  const remove = async (activity: Activity) => {
    if (!safeConfirm(t('projectActivities.removeQuestion', { name: activity.name }))) return;
    await save((project.laborBuckets ?? []).filter(row => row.id !== activity.id));
  };
  const left = (minutes: number | null) => {
    if (minutes === null) return '—';
    return minutes < 0 ? <span className="font-semibold text-[var(--warn)]">{t('projectActivities.over', { time: formatDuration(-minutes) })}</span> : <bdi dir="ltr">{formatDuration(minutes)}</bdi>;
  };

  return (
    <section aria-label={t('projectActivities.title')} className="mt-5 space-y-2 border-t border-[var(--line)] pt-4 text-xs">
      <h2 className="font-bold text-[var(--text)]">{t('projectActivities.title')}</h2>
      {rows.length === 0
        ? <p className="text-[var(--muted)]">{t('projectActivities.none')}</p>
        : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-start">
              <caption className="sr-only">{t('projectActivities.title')}</caption>
              <thead className="text-[var(--muted)]"><tr>
                <th scope="col" className="py-1 text-start font-normal">{t('projectActivities.name')}</th>
                <th scope="col" className="py-1 text-end font-normal">{t('projectActivities.planned')}</th>
                {showLogged && <th scope="col" className="ps-2 py-1 text-end font-normal">{t('projectActivities.logged')}</th>}
                {showLogged && <th scope="col" className="ps-2 py-1 text-end font-normal">{t('projectActivities.left')}</th>}
                {canWrite && <th scope="col"><span className="sr-only">{t('projectActivities.remove')}</span></th>}
              </tr></thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.id} className="border-t border-[var(--line)]">
                    <th scope="row" className="py-1.5 text-start font-medium text-[var(--text)] break-words"><bdi>{row.name}</bdi></th>
                    <td className="py-1.5 text-end">{canWrite
                      ? <input inputMode="decimal" placeholder="—" disabled={busy} aria-label={t('projectActivities.plannedOf', { name: row.name })} value={typed[row.id] ?? hoursText(row.plannedMinutes)}
                          onChange={e => setTyped({ ...typed, [row.id]: e.target.value })} onBlur={() => void plan(row)}
                          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} className={`input-field ${field} w-16 text-end`} />
                      : hoursText(row.plannedMinutes) || '—'}</td>
                    {showLogged && <td className="ps-2 py-1.5 text-end tabular-nums"><bdi dir="ltr">{formatDuration(row.loggedMinutes)}</bdi></td>}
                    {showLogged && <td className="ps-2 py-1.5 text-end tabular-nums">{left(row.leftMinutes)}</td>}
                    {canWrite && <td className="ps-2 text-end"><button type="button" disabled={busy} onClick={() => void remove(row)} className="min-h-8 text-[var(--neg)] hover:underline">{t('projectActivities.remove')}<span className="sr-only"> {row.name}</span></button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {showLogged && otherMinutes > 0 && <p className="text-[var(--muted)]">{t('projectActivities.other', { time: formatDuration(otherMinutes) })}</p>}
      {showLogged && capped && <p role="alert">{t('projectActivities.capped')}</p>}
      {failed && wanted && <p role="alert">{t('projectActivities.notRead')}</p>}
      {canWrite && activities.length < MAX_ACTIVITIES && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void add(); }}>
          <label className="flex min-w-32 flex-1 flex-col gap-1 text-[var(--muted)]">{t('projectActivities.newName')}<input value={name} maxLength={MAX_ACTIVITY_NAME} onChange={e => setName(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">{t('projectActivities.newHours')}<input inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} className={`input-field ${field} w-20`} /></label>
          <button type="submit" disabled={busy || !name.trim()} className="btn-quiet min-h-9">{t('projectActivities.add')}</button>
        </form>
      )}
    </section>
  );
}
