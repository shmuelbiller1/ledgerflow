import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { formatDate, getLocalDateISO } from '../../../lib/utils';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useAuthStore } from '../../../stores/useAuthStore';
import { crmWords } from '../../../locales/areas/crm';
import { useArea } from '../../../locales/useArea';
import { EmptyState } from '../../../components/ui/EmptyState';
import { guestSession } from '../../../lib/db/guestDatabase';
import type { Deal, Lead } from '../model';

interface Task { id: string; title: string; note?: string; assignee: string; createdBy: string; due?: string; status: string; record?: { type: string; id: string; label: string } }
interface Person { uid: string; role: string; email?: string }

/** "What to do today": open follow-up tasks about leads and deals that are due today or late. */
export default function CrmToday({ workspaceId, deals, leads, canWrite, onOpenDeal, onOpenLead }: {
  workspaceId: string; deals: Deal[]; leads: Lead[]; canWrite: boolean; onOpenDeal: (id: string) => void; onOpenLead: (id: string) => void;
}) {
  const t = useArea(crmWords);
  const uid = String(useAuthStore(s => s.user?.uid) || '');
  const role = useCurrentRole();
  const guest = Boolean(guestSession());
  // who may tick a task off: the same people as on the Tasks page, a viewer with a task of their own too
  const mayTick = (task: Task) => role === 'owner' || task.assignee === uid || task.createdBy === uid;
  const [tasks, setTasks] = useState<Task[] | null>(guest ? [] : null);
  const [people, setPeople] = useState<Person[]>([]);
  const [failed, setFailed] = useState('');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [draft, setDraft] = useState({ title: '', due: getLocalDateISO(), about: '' });
  const [busy, setBusy] = useState(false);
  const today = getLocalDateISO();

  const fetchTasks = useCallback(async () => guest ? { tasks: [], people: [] } : runCommand<{ tasks?: Task[]; people?: Person[] }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks`, method: 'GET' }), [workspaceId, guest]);
  const load = useCallback(async () => {
    try {
      const data = await fetchTasks();
      setTasks(data.tasks || []); setPeople(data.people || []); setFailed('');
    } catch (error) { setFailed(error instanceof Error ? error.message : String(error)); }
  }, [fetchTasks]);
  useEffect(() => {
    if (guest) return undefined;
    let active = true;
    void fetchTasks().then(data => {
      if (!active) return;
      setTasks(data.tasks || []); setPeople(data.people || []); setFailed('');
    }).catch((error: unknown) => { if (active) setFailed(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [fetchTasks, guest]);

  const options = useMemo(() => [
    ...deals.map(deal => ({ key: `deal:${deal.id}`, type: 'deal' as const, id: deal.id, label: deal.title })),
    ...leads.map(lead => ({ key: `lead:${lead.id}`, type: 'lead' as const, id: lead.id, label: lead.name })),
  ], [deals, leads]);
  const shown = (tasks || []).filter(task => task.status === 'open'
    && (task.record?.type === 'deal' || task.record?.type === 'lead')
    && Boolean(task.due) && String(task.due) <= today
    && (scope === 'all' || task.assignee === uid))
    .sort((a, b) => String(a.due).localeCompare(String(b.due)));

  const add = async () => {
    if (!canWrite || guest) return;
    const title = draft.title.trim();
    const picked = options.find(option => option.key === draft.about);
    if (title.length < 3 || !picked) { toast.error(t('titleRequired')); return; }
    setBusy(true);
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks`, method: 'POST', body: {
        title, due: draft.due, assignee: uid, record: { type: picked.type, id: picked.id, label: picked.label },
      } });
      setDraft({ title: '', due: today, about: '' });
      toast.success(t('taskSaved'));
      await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };
  const tick = async (task: Task) => {
    if (guest) return;
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(task.id)}`, method: 'PATCH', body: { status: 'done' } });
      await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };
  const nameOf = (id: string) => {
    const person = people.find(entry => entry.uid === id) as { uid: string; name?: string; email?: string } | undefined;
    return person?.name || person?.email || id;
  };

  return (
    <div className="space-y-4 text-sm">
      <h2 className="text-lg font-semibold text-[var(--text)]">{t('todayTitle')}</h2>
      {guest && <p role="note" className="text-sm text-[var(--muted)]">{t('tasksNeedWorkspace')}</p>}
      {canWrite && !guest && (
        <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 flex flex-wrap items-end gap-3">
          <legend className="px-1 text-xs text-[var(--muted)]">{t('addTask')}</legend>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)] flex-1 min-w-48">{t('taskTitle')}<input className="input-field text-sm" maxLength={200} value={draft.title} onChange={event => setDraft(d => ({ ...d, title: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('taskDue')}<input className="input-field text-sm" type="date" value={draft.due} onChange={event => setDraft(d => ({ ...d, due: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('taskAbout')}
            <select className="input-field text-sm" value={draft.about} onChange={event => setDraft(d => ({ ...d, about: event.target.value }))}>
              <option value="">{t('none')}</option>
              {options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
            </select>
          </label>
          <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void add()} className="btn-primary">{busy ? t('saving') : t('addTask')}</button>
        </fieldset>
      )}
      <div className="flex gap-2" role="group" aria-label={t('todayTitle')}>
        {(['mine', 'all'] as const).map(item => (
          <button key={item} type="button" aria-pressed={scope === item} onClick={() => setScope(item)} className={`option-state min-h-11 px-3 rounded-lg border ${scope === item ? '' : 'border-[var(--line)] text-[var(--muted)]'}`}>{t(item === 'mine' ? 'onlyMine' : 'everyone')}</button>
        ))}
      </div>
      {failed && <p role="alert" className="text-[var(--neg)]">{failed}</p>}
      {!tasks && !failed && <p role="status" className="text-[var(--muted)]">{t('loading')}</p>}
      {tasks && shown.length === 0 && <EmptyState title={t('todayEmpty')} description={t('subtitle')} />}
      {shown.length > 0 && (
        <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
          {shown.map(task => (
            <li key={task.id} className="p-3 flex flex-wrap items-start gap-3">
              <input type="checkbox" checked={false} disabled={!mayTick(task)} aria-label={`${t('tickDone')}: ${task.title}`} onChange={() => void tick(task)} className="mt-1" />
              <div className="flex-1 min-w-0 space-y-1">
                <p className="font-semibold text-[var(--text)]"><bdi>{task.title}</bdi></p>
                <p className="text-xs text-[var(--muted)]">{task.due ? formatDate(task.due) : ''} · {nameOf(task.assignee)}</p>
                {task.record && (
                  <button type="button" onClick={() => { const record = task.record!; if (record.type === 'deal') onOpenDeal(record.id); else onOpenLead(record.id); }} className="text-xs link-affordance"><bdi>{task.record.label}</bdi></button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
