import { runCommand } from '../../../lib/runCommand';
import { commonWords } from '../../../locales/areas/common';

import React, { useEffect, useState } from 'react';
import { FolderTree } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { groupProblem, structureProblem, type WorkspaceGroup } from '../../../lib/workspaceGroups';
import { useCollection } from '../../../hooks/useCollection';
import type { ChartAccount } from '../../../types';
import GroupDashboardView from '../../reporting/GroupDashboardView';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

interface Editing { id: string | null; name: string; workspaceIds: string[]; parentId: string; shares: Record<string, string>; investments: Record<string, string>; acquired: Record<string, string> }

/** Z-16: for each company the parent owns, the parent's asset account holding that investment (read from the parent's chart). */
function InvestmentAccounts({ editing, nameOf, onChange, onBought }: { editing: Editing; nameOf: (id: string) => string; onChange: (id: string, accountId: string) => void; onBought: (id: string, day: string) => void }) {
  const t = useArea(settingsRulesWords);
  const { data: accounts } = useCollection<ChartAccount>('chartAccounts', { workspaceId: editing.parentId, where: [{ field: 'type', op: '==', value: 'asset' }], limit: 1000 });
  const live = accounts.filter(a => !a.isArchived).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div role="group" aria-label={t('groupsSettings.parentsInvestmentEachCompany')} className="space-y-1">
      <p className="text-xs text-[var(--muted)]">{t('groupsSettings.whereKeepsItsInvestmentEach', { nameOf: nameOf(editing.parentId) })}</p>
      {editing.workspaceIds.filter(id => id !== editing.parentId).map(id => (
        <label key={id} className="flex items-center gap-2 text-[var(--text)]">
          <bdi className="min-w-[8rem]">{nameOf(id)}</bdi>
          <select aria-label={t('groupsSettings.investment', { nameOf: nameOf(id) })} value={editing.investments[id] || ''} onChange={e => onChange(id, e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
            <option value="">{t('groupsSettings.notTakenOut')}</option>
            {live.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} ` : ''}{a.name}</option>)}
          </select>
          {editing.investments[id] && (
            <input type="date" aria-label={t('groupsSettings.dayWasBought', { nameOf: nameOf(id) })} value={editing.acquired[id] || ''} onChange={e => onBought(id, e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
          )}
        </label>
      ))}
    </div>
  );
}

/** DA-01: share one of your groups by email, and stop sharing; the people it is shared with only read it. */
function SharePanel({ group, onChanged }: { group: WorkspaceGroup; onChanged: () => void }) {
  const t = useArea(settingsRulesWords);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const run = async (what: () => Promise<unknown>, done: string, action: string) => {
    if (busy) return;
    setBusy(true);
    setWorking(action);
    try {
      await what();
      toast.success(done);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setWorking(null);
    }
  };
  return (
    <div className="mt-2 space-y-1 text-xs">
      {(group.sharedWith || []).map(p => (
        <p key={p.uid} className="flex items-center gap-2 text-[var(--muted)]">
          {fillNodes(t('groupsSettings.shared'), { email: <bdi>{p.email}</bdi>, link: <button type="button" disabled={busy} aria-busy={working === `stop:${p.uid}` || undefined} onClick={() => void run(() => call(`/${encodeURIComponent(group.id)}/share/${encodeURIComponent(p.uid)}`, 'DELETE'), t('groupsSettings.noLongerShared', { name: group.name, email: p.email }), `stop:${p.uid}`)} className="text-[var(--neg)] link-affordance">
            {working === `stop:${p.uid}` ? t('rememberedChoices.working') : t('groupsSettings.stopSharing')}<span className="sr-only link-affordance"> {t('groupsSettings.with', { name: group.name, email: p.email })}</span>
          </button> })}
        </p>
      ))}
      <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (busy || !email.trim()) return; void run(async () => { await call(`/${encodeURIComponent(group.id)}/share`, 'POST', { email }); setEmail(''); }, t('groupsSettings.shared2', { name: group.name, email: email.trim() }), 'share'); }}>
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={t('groupsSettings.theirSignEmail')} aria-label={t('groupsSettings.shareEmail', { name: group.name })} className={`input-field ${field} w-56`} />
        <button type="submit" disabled={busy || !email.trim()} aria-busy={working === 'share' || undefined} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance disabled:opacity-50">{working === 'share' ? t('rememberedChoices.working') : t('groupsSettings.share')}<span className="sr-only"> {group.name}</span></button>
        <span className="text-[var(--muted)]">{t('groupsSettings.theySeeGroupItsSummary')}</span>
      </form>
    </div>
  );
}

async function call(path: string, method: string, body?: unknown) {
  const data = await runCommand<Record<string, unknown>>({
    path: `/api/v1/account/groups${path}`,
    method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
    body,
  });
  return data as { groups?: WorkspaceGroup[]; group?: WorkspaceGroup };
}

/**
 * Settings → Groups of books (DA-01): your own groups of the workspaces you can open, e.g. a holding
 * and its companies, or clients by kind. Belonging to a group changes nothing in a workspace. A group
 * can be shared by email: the people it is shared with read it (each company only if they can open it
 * themselves) and can leave it; only you change it. Saved by the server (workspaceGroupService.ts).
 */
export default function GroupsSettings() {
  const t = useArea(settingsRulesWords);
  const workspaces = useAuthStore(s => s.workspaces);
  const myUid = useAuthStore(s => s.user?.uid);
  const [groups, setGroups] = useState<WorkspaceGroup[] | null>(null);
  const [error, setError] = useState('');
  // Z-16: the parent and the share it owns of each other member, typed as text until saved
  const [editing, setEditing] = useState<Editing | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const busy = working !== null;
  const nameOf = (id: string) => workspaces.find(w => w.id === id)?.name || id;

  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    call('', 'GET')
      .then(data => { if (live) { setGroups(data.groups || []); setError(''); } })
      .catch(err => { if (live) { setError(err instanceof Error ? err.message : String(err)); setGroups([]); } });
    return () => { live = false; };
  }, [reload]);
  const load = () => setReload(n => n + 1);

  const investments = (e: Editing) => (e.parentId ? Object.fromEntries(e.workspaceIds.filter(id => id !== e.parentId && e.investments[id]).map(id => [id, e.investments[id]])) : {});
  const acquired = (e: Editing) => (e.parentId ? Object.fromEntries(e.workspaceIds.filter(id => id !== e.parentId && e.investments[id] && e.acquired[id]).map(id => [id, e.acquired[id]])) : {});
  const ownership = (e: Editing) => e.parentId
    ? Object.fromEntries(e.workspaceIds.filter(id => id !== e.parentId && (e.shares[id] ?? '').trim() !== '').map(id => [id, Number(e.shares[id])]))
    : {};
  const problem = editing
    ? (groupProblem(editing) || (editing.workspaceIds.length === 0 ? t('groupsSettings.chooseLeastOneWorkspace') : null)
      || structureProblem({ workspaceIds: editing.workspaceIds, parentId: editing.parentId || null, ownership: ownership(editing), investments: investments(editing), acquired: acquired(editing) }))
    : null;
  const edit = (g: WorkspaceGroup) => setEditing({
    id: g.id, name: g.name, workspaceIds: g.workspaceIds, parentId: g.parentId || '',
    shares: Object.fromEntries(Object.entries(g.ownership || {}).map(([id, n]) => [id, String(n)])), investments: { ...(g.investments || {}) }, acquired: { ...(g.acquired || {}) },
  });
  const save = async () => {
    if (!editing || problem || busy) return;
    setWorking('save');
    try {
      const body = { name: editing.name, workspaceIds: editing.workspaceIds, parentId: editing.parentId || null, ownership: ownership(editing), investments: investments(editing), acquired: acquired(editing) };
      if (editing.id) await call(`/${encodeURIComponent(editing.id)}`, 'PUT', body); else await call('', 'POST', body);
      toast.success(t(editing.id ? 'groupsSettings.saved' : 'groupsSettings.groupMade', { name: editing.name.trim() }));
      setEditing(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(null);
    }
  };
  const remove = async (group: WorkspaceGroup) => {
    if (busy) return;
    setWorking(`remove:${group.id}`);
    try {
      await call(`/${encodeURIComponent(group.id)}`, 'DELETE');
      toast.success(t('groupsSettings.groupRemovedItsWorkspacesUntouched', { name: group.name }));
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(null);
    }
  };
  const leave = async (group: WorkspaceGroup) => {
    if (busy || !myUid) return;
    setWorking(`leave:${group.id}`);
    try {
      await call(`/${encodeURIComponent(group.id)}/share/${encodeURIComponent(myUid)}`, 'DELETE');
      toast.success(t('groupsSettings.youLeftItsWorkspacesUntouched', { name: group.name }));
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(null);
    }
  };
  const toggle = (id: string, on: boolean) => setEditing(e => e && ({
    ...e, workspaceIds: on ? [...e.workspaceIds, id] : e.workspaceIds.filter(x => x !== id), parentId: !on && e.parentId === id ? '' : e.parentId,
  }));
  const shareText = (g: WorkspaceGroup) => g.parentId
    ? `Parent: ${nameOf(g.parentId)}${g.workspaceIds.filter(id => id !== g.parentId).map(id => `; ${nameOf(id)} ${g.ownership?.[id] ?? 100}%`).join('')}`
    : '';

  return (
    <section aria-labelledby="groups-title" className="space-y-4">
      <div>
        <h2 id="groups-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><FolderTree className="w-5 h-5" aria-hidden="true" /> {t('groupsSettings.groupsBooks')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('groupsSettings.groupWorkspacesYouCanOpen')}</p>
      </div>
      <GroupDashboardView />
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{t('groupsSettings.yourGroupsCouldNotBe', { error })}</p>}
      {groups === null ? <p className="text-sm text-[var(--muted)]">{t('groupsSettings.loading')}</p> : (
        <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
          {groups.length === 0 && <li className="p-4 text-sm text-[var(--muted)]">{t('groupsSettings.noGroupsYet')}</li>}
          {groups.map(g => (
            <li key={g.id} className="p-4 flex flex-wrap items-start justify-between gap-2 text-sm">
              <div>
                <p className="font-semibold text-[var(--text)]"><bdi>{g.name}</bdi></p>
                <p className="text-xs text-[var(--muted)]">{g.workspaceIds.length ? g.workspaceIds.map(nameOf).join(', ') : t('groupsSettings.noWorkspacesYouCanOpen')}</p>
                {g.parentId && <p className="text-xs text-[var(--muted)]">{shareText(g)}</p>}
                {g.mine === false ? <p className="text-xs text-[var(--muted)]">{fillNodes(t('groupsSettings.sharedYou'), { sharedBy: <bdi>{g.sharedBy}</bdi> })}</p> : <SharePanel group={g} onChanged={load} />}
              </div>
              {g.mine === false ? (
                <div className="flex gap-2 text-xs">
                  <button type="button" disabled={busy || !myUid} aria-busy={working === `leave:${g.id}` || undefined} onClick={() => void leave(g)} className="text-[var(--neg)] link-affordance">
                    {working === `leave:${g.id}` ? t('rememberedChoices.working') : t('groupsSettings.leave')}<span className="sr-only link-affordance"> {g.name}</span>
                  </button>
                </div>
              ) : (
                <div className="flex gap-2 text-xs">
                  <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => edit(g)} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance" title={busy ? commonWords.t('loading') : undefined}>
                    {t('allocationRulesSettings.change')}<span className="sr-only link-affordance"> {g.name}</span>
                    
                  </button>
                  <button type="button" disabled={busy} aria-busy={working === `remove:${g.id}` || undefined} onClick={() => void remove(g)} className="text-[var(--neg)] link-affordance">
                    {working === `remove:${g.id}` ? t('rememberedChoices.working') : t('allocationRulesSettings.remove')}<span className="sr-only link-affordance"> {g.name}</span>
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
          <legend className="px-1 font-semibold text-[var(--text)]">{editing.id ? t('groupsSettings.changeGroup') : t('groupsSettings.newGroup')}</legend>
          <label className="flex flex-col gap-1 text-[var(--muted)]">{t('allocationRulesSettings.name')}
            <input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
          </label>
          <div role="group" aria-label={t('groupsSettings.workspacesGroup')} className="grid gap-1 sm:grid-cols-2">
            {workspaces.map(w => (
              <label key={w.id} className="flex items-center gap-2 text-[var(--text)]">
                <input type="checkbox" checked={editing.workspaceIds.includes(w.id)} onChange={e => toggle(w.id, e.target.checked)} />
                <bdi>{w.name || w.id}</bdi>
              </label>
            ))}
          </div>
          {editing.workspaceIds.length > 1 && (
            <div className="space-y-2">
              <label className="flex flex-col gap-1 text-[var(--muted)]">{t('groupsSettings.parentCompanyOptional')}
                <select value={editing.parentId} onChange={e => setEditing({ ...editing, parentId: e.target.value, investments: {}, acquired: {} })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('groupsSettings.noneJustListBooks')}</option>
                  {editing.workspaceIds.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
                </select>
              </label>
              {editing.parentId && (
                <div role="group" aria-label={t('groupsSettings.shareParentOwns')} className="space-y-1">
                  <p className="text-xs text-[var(--muted)]">{t('groupsSettings.shareParentOwnsEachCompany')}</p>
                  {editing.workspaceIds.filter(id => id !== editing.parentId).map(id => (
                    <label key={id} className="flex items-center gap-2 text-[var(--text)]">
                      <bdi className="min-w-[8rem]">{nameOf(id)}</bdi>
                      <input inputMode="decimal" placeholder="100" aria-label={t('groupsSettings.shareOwnedPercent', { nameOf: nameOf(id) })} value={editing.shares[id] ?? ''}
                        onChange={e => setEditing({ ...editing, shares: { ...editing.shares, [id]: e.target.value } })} className={`input-field ${field} w-24`} />%
                    </label>
                  ))}
                </div>
              )}
              {editing.parentId && (
                <InvestmentAccounts editing={editing} nameOf={nameOf} onChange={(id, accountId) => setEditing({ ...editing, investments: { ...editing.investments, [id]: accountId } })}
                  onBought={(id, day) => setEditing({ ...editing, acquired: { ...editing.acquired, [id]: day } })} />
              )}
            </div>
          )}
          {problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => void save()} disabled={Boolean(problem) || busy} aria-busy={working === 'save' || undefined} className="rounded-lg bg-[var(--brass)] px-3 py-1.5 font-semibold text-[var(--on-brass)] disabled:opacity-50 link-affordance">{working === 'save' ? t('rememberedChoices.working') : t('groupsSettings.saveGroup')}</button>
            <button type="button" onClick={() => setEditing(null)} className="text-[var(--muted)] link-affordance">{t('allocationRulesSettings.cancel')}</button>
          </div>
        </fieldset>
      ) : (
        <button type="button" onClick={() => setEditing({ id: null, name: '', workspaceIds: [], parentId: '', shares: {}, investments: {}, acquired: {} })} className="rounded-lg border border-[var(--line)] px-3 py-1.5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)]">{t('groupsSettings.newGroup')}</button>
      )}
    </section>
  );
}
