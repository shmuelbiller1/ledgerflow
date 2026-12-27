import { runCommand } from '../../../lib/runCommand';
import { commonWords } from '../../../locales/areas/common';

import React, { useEffect, useRef, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { formatDate, getLocalDateISO } from '../../../lib/utils';
import { useRecordChoices } from '../../../components/collaboration/recordChoices';
import WatchingPanel from '../../../components/collaboration/WatchingPanel';
import { EmptyState } from '../../../components/ui/EmptyState';
import { isLate, MAX_TASK_NOTE, MAX_TASK_TITLE, sortTasks, TASK_RECORD_TYPES, taskProblem, type Task } from '../domain/tasks';
import type { RecordType } from '../../../lib/recordLinks';
import { collaborationWords } from '../../../locales/areas/collaboration';
import { useArea } from '../../../locales/useArea';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

interface Person { uid: string; role: string; email?: string }
type Show = 'mine' | 'open' | 'done';
const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

interface TasksAnswer {
  tasks?: Task[];
  task?: Task;
  people?: Person[];
}

async function call(workspaceId: string, path: string, method = 'GET', body?: unknown) {
  return runCommand<TasksAnswer>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks${path}`,
    method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
    body,
  });
}


/**
 * Tasks (BG-02 assign a record, BG-03 task list): what each person in the workspace has to do, the
 * late ones flagged. Owners, accountants and bookkeepers give a task to anyone here, optionally
 * about one record, which opens from the list. The person given it is told; ticking it done tells
 * whoever made it (src/lib/tasks.ts, src/server/services/taskService.ts).
 */
export default function TasksView() {
  const words = useArea(collaborationWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid) || '';
  const role = useCurrentRole();
  const openRecord = useUIStore(s => s.openRecord);
  const canGive = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [failed, setFailed] = useState('');
  const [show, setShow] = useState<Show>('mine');
  const [draft, setDraft] = useState({ title: '', note: '', assignee: '', due: '', recordType: '' as RecordType | '', recordId: '' });
  const [busy, setBusy] = useState(false);
  const [taskBusy, setTaskBusy] = useState('');
  const givePending = useRef(false);
  const taskPending = useRef(false);
  const workspaceId = workspace?.id || '';
  const choices = useRecordChoices(draft.recordType, workspace?.currency || openBooksCurrency());
  const today = getLocalDateISO();

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    call(workspaceId, '')
      .then(data => { if (live) { setTasks(data.tasks || []); setPeople(data.people || []); setFailed(''); } })
      .catch(err => { if (live) setFailed(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [workspaceId]);

  if (!workspace) return <div className="p-6 md:p-8"><h1 className="text-2xl font-bold text-[var(--text)]">{words('tasksView.tasks')}</h1><p className="text-sm text-[var(--muted)]">{words('tasksView.openWorkspaceSeeItsTasks')}</p></div>;
  const nameOf = (id: string) => (id === uid ? words('handOver.you') : people.find(p => p.uid === id)?.email || words('tasksView.teammate', { id: id.slice(0, 6) }));
  const record = draft.recordType && draft.recordId ? { type: draft.recordType, id: draft.recordId, label: choices.find(c => c.id === draft.recordId)?.label || draft.recordId } : undefined;
  const input = { title: draft.title, assignee: draft.assignee || uid, ...(draft.note.trim() ? { note: draft.note } : {}), ...(draft.due ? { due: draft.due } : {}), ...(record ? { record } : {}) };
  const problem = taskProblem(input);
  const all = sortTasks(tasks || []);
  const shown = all.filter(t => (show === 'mine' ? t.status === 'open' && t.assignee === uid : t.status === show));

  const give = async () => {
    if (busy || givePending.current) return;
    givePending.current = true;
    setBusy(true);
    try {
      const data = await call(workspaceId, '', 'POST', input);
      if (data.task) setTasks(list => [...(list || []), data.task as Task]);
      setDraft({ title: '', note: '', assignee: '', due: '', recordType: '', recordId: '' });
      toast.success(input.assignee === uid ? words('tasksView.taskAddedYourList') : words('tasksView.taskGiven', { nameOf: nameOf(input.assignee) }));
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { givePending.current = false; setBusy(false); }
  };
  const change = async (task: Task, status: 'open' | 'done') => {
    if (taskPending.current) return;
    taskPending.current = true;
    setTaskBusy(task.id);
    try {
      const data = await call(workspaceId, `/${encodeURIComponent(task.id)}`, 'PATCH', { status });
      setTasks(list => (list || []).map(t => (t.id === task.id && data.task ? data.task : t)));
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { taskPending.current = false; setTaskBusy(''); }
  };
  const remove = async (task: Task) => {
    if (taskPending.current) return;
    taskPending.current = true;
    setTaskBusy(task.id);
    try {
      await call(workspaceId, `/${encodeURIComponent(task.id)}`, 'DELETE');
      setTasks(list => (list || []).filter(t => t.id !== task.id));
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { taskPending.current = false; setTaskBusy(''); }
  };
  const count = (s: Show) => all.filter(t => (s === 'mine' ? t.status === 'open' && t.assignee === uid : t.status === s)).length;
  const LABELS: Record<Show, string> = { mine: words('tasksView.me'), open: words('tasksView.allOpen'), done: words('tasksView.done') };

  return (
    <div role="region" aria-label={words('tasksView.tasks')} tabIndex={0} className="h-full overflow-auto p-6 md:p-8">
      <div className="max-w-4xl mx-auto space-y-5">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold text-[var(--text)] flex items-center gap-2"><ListChecks className="w-6 h-6" aria-hidden="true" /> {words('tasksView.tasks')}</h1>
          <p className="text-sm text-[var(--muted)]">{words('tasksView.whatEachPersonHereHas')}</p>
        </header>
        {canGive && (
          <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
            <legend className="px-1 font-semibold text-[var(--text)]">{words('tasksView.newTask')}</legend>
            <div className="flex flex-wrap gap-3">
              <label className="flex flex-col gap-1 text-[var(--muted)] flex-1 min-w-60">{words('tasksView.whatBeDone')}<input value={draft.title} maxLength={MAX_TASK_TITLE} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')} /></label>
              <label className="flex flex-col gap-1 text-[var(--muted)]">{words('tasksView.whoDoes')}
                <select value={draft.assignee || uid} onChange={e => setDraft(d => ({ ...d, assignee: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')}>
                  {[...people].sort((a, b) => (a.uid === uid ? -1 : b.uid === uid ? 1 : nameOf(a.uid).localeCompare(nameOf(b.uid)))).map(p => <option key={p.uid} value={p.uid}>{p.uid === uid ? words('tasksView.me2', { role: p.role }) : `${nameOf(p.uid)} (${p.role})`}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[var(--muted)]">{words('tasksView.by')}<input type="date" value={draft.due} onChange={e => setDraft(d => ({ ...d, due: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            </div>
            <div className="flex flex-wrap gap-3">
              <label className="flex flex-col gap-1 text-[var(--muted)]">{words('tasksView.about')}
                <select value={draft.recordType} onChange={e => setDraft(d => ({ ...d, recordType: e.target.value as RecordType | '', recordId: '' }))} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{words('tasksView.nothingParticular')}</option>
                  {TASK_RECORD_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </label>
              {draft.recordType && (
                <label className="flex flex-col gap-1 text-[var(--muted)] flex-1 min-w-60">{words('tasksView.whichOne')}
                  <select value={draft.recordId} onChange={e => setDraft(d => ({ ...d, recordId: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')}>
                    <option value="">{words('tasksView.choose')}</option>
                    {choices.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
              )}
            </div>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{words('tasksView.noteOptional')}<textarea rows={2} placeholder={words('tasksView.writeNameTheirEmailBefore')} maxLength={MAX_TASK_NOTE} value={draft.note} onChange={e => setDraft(d => ({ ...d, note: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            {draft.title && problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
            <button type="button" disabled={Boolean(problem) || (Boolean(draft.recordType) && !draft.recordId) || busy} aria-busy={busy || undefined} onClick={() => void give()} className="rounded-lg bg-[var(--brass)] px-3 py-1.5 font-semibold text-[var(--on-brass)] disabled:opacity-50">{busy ? words('tasksView.giving') : words('tasksView.giveTask')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          </fieldset>
        )}
        <WatchingPanel />
        <div role="group" aria-label={words('tasksView.showTasks')} className="flex flex-wrap gap-2">
          {(['mine', 'open', 'done'] as Show[]).map(s => (
            <button key={s} type="button" aria-pressed={show === s} onClick={() => setShow(s)}
              className={`option-state min-h-11 px-3 py-1.5 rounded-lg border text-sm ${show === s ? '' : 'border-[var(--line)] text-[var(--muted)]'}`}>{LABELS[s]} ({count(s)})</button>
          ))}
        </div>
        {failed && <p role="alert" className="text-sm text-[var(--neg)]">{failed}</p>}
        {!tasks && !failed && <p role="status" className="text-sm text-[var(--muted)]">{words('tasksView.loading')}</p>}
        {tasks && (
          <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
            {shown.length === 0 && (
              <li>
                <EmptyState
                  title={show === 'mine' ? words('tasksView.nothingYouDo') : show === 'open' ? words('tasksView.noOpenTasks') : words('tasksView.noFinishedTasksYet')}
                  description={words('tasksView.taskAsksSomeoneWorkspaceDo')}
                />
              </li>
            )}
            {shown.map(t => (
              <li key={t.id} className="p-4 flex flex-wrap items-start gap-3 text-sm">
                <input type="checkbox" checked={t.status === 'done'} aria-label={`${t.status === 'done' ? words('tasksView.openAgain') : words('tasksView.done')}: ${t.title}`}
                  disabled={!(role === 'owner' || t.assignee === uid || t.createdBy === uid) || taskBusy === t.id} aria-busy={taskBusy === t.id || undefined} onChange={e => void change(t, e.target.checked ? 'done' : 'open')} className="mt-1" />
                <div className="flex-1 min-w-0">
                  <p className={`font-semibold text-[var(--text)] ${t.status === 'done' ? 'line-through' : ''}`}><bdi>{t.title}</bdi></p>
                  <p className="text-xs text-[var(--muted)]">
                    {words(t.createdBy === uid ? 'tasksView.fromYou' : 'tasksView.from', { nameOf: nameOf(t.assignee), createdByEmail: t.createdByEmail || nameOf(t.createdBy) })}
                    {t.due ? <> · <span className={isLate(t, today) ? 'font-semibold text-[var(--neg)]' : ''}>{words(isLate(t, today) ? 'tasksView.lateWasDue' : 'tasksView.by2', { date: formatDate(t.due) })}</span></> : ''}
                    {t.status === 'done' && t.doneAt ? ` ${words('tasksView.done2', { date: formatDate(t.doneAt.slice(0, 10)) })}` : ''}
                  </p>
                  {t.record && <button type="button" onClick={() => openRecord({ type: t.record!.type, id: t.record!.id })} className="text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance"><bdi>{t.record.label}</bdi></button>}
                  {t.note && <p className="mt-1 whitespace-pre-line text-xs text-[var(--text)]"><bdi>{t.note}</bdi></p>}
                </div>
                {(role === 'owner' || t.createdBy === uid) && <button type="button" disabled={taskBusy === t.id} aria-busy={taskBusy === t.id || undefined} onClick={() => void remove(t)} className="text-xs text-[var(--neg)] link-affordance disabled:opacity-50">{taskBusy === t.id ? words('tasksView.removing') : words('tasksView.remove')}<span className="sr-only"> {t.title}</span>{taskBusy === t.id && <span className="sr-only">{commonWords.t('loading')}</span>}</button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
