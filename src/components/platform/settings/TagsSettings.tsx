import { getIdToken } from '../../../firebase';
import { runCommand } from '../../../lib/runCommand';
import React, { useEffect, useMemo, useState } from 'react';
import { Tag } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { safeConfirm } from '../../../lib/utils';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

/**
 * Settings → Tags (K-15): every tag in use in the workspace — on customers, vendors, projects,
 * documents and entries — with how many records carry it, and renaming one everywhere at once
 * (typing the name of another tag merges the two) or removing it from every record. Tags ignore case,
 * as the tag filters do. Only the tags change; nothing is re-posted.
 */
interface TagUse { tag: string; total: number; byKind: Record<string, number> }

const KIND: Record<string, string> = {
  customers: 'customers', vendors: 'vendors', projects: 'projects', invoices: 'invoices', bills: 'bills',
  get creditNotes() { return settingsRulesWords.t('tagsSettings.creditNotes'); }, get vendorCredits() { return settingsRulesWords.t('tagsSettings.vendorCredits'); }, transactions: 'entries', get journalEntries() { return settingsRulesWords.t('tagsSettings.journalEntries'); },
};
const field = 'px-2 py-1 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

async function api(workspaceId: string, path: string, body?: unknown): Promise<{ tags?: TagUse[]; changed?: number }> {
  const token = await getIdToken().catch(() => null);
  const data = await runCommand<{ tags?: TagUse[]; changed?: number }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tags${path}`,
    method: body ? 'POST' : 'GET',
    token,
    ...(body ? { body } : {}),
  });
  // the tags routes answer `{ data: { … } }`
  return (data as { data?: { tags?: TagUse[]; changed?: number } }).data || {};
}

export default function TagsSettings() {
  const words = useArea(settingsRulesWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const [tags, setTags] = useState<TagUse[] | null>(null);
  const [error, setError] = useState('');
  const [asked, setAsked] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    void (async () => {
      try {
        const data = await api(workspaceId, '');
        if (!live) return;
        setTags(data.tags || []);
        setError('');
      } catch (err) {
        if (!live) return;
        setError(err instanceof Error ? err.message : String(err));
        setTags([]);
      }
    })();
    return () => { live = false; };
  }, [workspaceId, asked]);

  const shown = useMemo(() => (tags || []).filter(t => t.tag.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [tags, search]);
  const existing = (value: string) => (tags || []).find(t => t.tag.toLocaleLowerCase() === value.trim().toLocaleLowerCase());

  const change = async (from: string, to: string | null) => {
    setBusy(true);
    try {
      const { changed = 0 } = await api(workspaceId, '/change', { from, to });
      toast.success(to === null ? words('tagsSettings.removedFromRecords', { from, changed }) : words('tagsSettings.nowRecords', { from, to, changed }));
      setEditing(null);
      setAsked(n => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="tags-title" className="space-y-4">
      <div>
        <h2 id="tags-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><Tag className="w-5 h-5" aria-hidden="true" /> {words('tagsSettings.tags')}</h2>
        <p className="text-xs text-[var(--muted)]">{words('dimensionsSettings.labelsGroupLineAmountsReports')}</p>
        <p className="text-sm text-[var(--muted)]">{words('tagsSettings.everyTagUsedWorkspaceWhere')}</p>
      </div>
      <input type="search" aria-label={words('tagsSettings.findTag')} value={search} onChange={e => setSearch(e.target.value)} placeholder={words('tagsSettings.findTag')} className={`input-field ${field} w-64`} dir="auto" />
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      {tags === null ? (
        <p className="text-sm text-[var(--muted)]">{words('groupsSettings.loading')}</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{tags.length === 0 ? words('tagsSettings.noTagsYetTagsTyped') : words('tagsSettings.noTagMatches')}</p>
      ) : (
        <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">
          {shown.map(t => {
            const merging = editing === t.tag && name.trim() && existing(name) && existing(name)!.tag !== t.tag ? existing(name)!.tag : null;
            return (
              <li key={t.tag} className="p-3 text-sm space-y-1">
                <div className="flex items-center gap-3">
                  <bdi className="font-semibold text-[var(--text)]">{t.tag}</bdi>
                  <span className="text-xs text-[var(--muted)] flex-1">
                    {Object.entries(t.byKind).map(([kind, n]) => `${n} ${KIND[kind] || kind}`).join(' · ')}
                  </span>
                  {canChange && editing !== t.tag && (
                    <>
                      <button type="button" onClick={() => { setEditing(t.tag); setName(t.tag); }} className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline" aria-label={words('tagsSettings.rename', { tag: t.tag })}>{words('tagsSettings.rename2')}</button>
                      <button type="button" disabled={busy} onClick={() => { if (safeConfirm(words('tagsSettings.removeTagFromRecords', { tag: t.tag, total: t.total }))) void change(t.tag, null); }}
                        className="text-xs text-[var(--muted)] hover:text-[var(--neg)]" aria-label={words('tagsSettings.remove', { tag: t.tag })}>{words('allocationRulesSettings.remove')}</button>
                    </>
                  )}
                </div>
                {editing === t.tag && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input aria-label={words('tagsSettings.newName', { tag: t.tag })} value={name} onChange={e => setName(e.target.value)} maxLength={50} className={['input-field', field].filter(Boolean).join(' ')} dir="auto" />
                    <button type="button" disabled={busy || !name.trim() || name.trim() === t.tag} onClick={() => void change(t.tag, merging || name.trim())}
                      className="px-2 py-1 text-xs rounded bg-[var(--brass)] text-[var(--on-brass)] font-semibold disabled:opacity-50">
                      {merging ? words('tagsSettings.mergeInto', { merging }) : words('tagsSettings.renameEverywhere')}
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className="text-xs text-[var(--muted)] hover:underline">{words('allocationRulesSettings.cancel')}</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
