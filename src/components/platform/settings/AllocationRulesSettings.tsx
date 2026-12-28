import { runCommand } from '../../../lib/runCommand';
import React, { useId, useState } from 'react';
import { Split } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { allocationRulesProblem, type AllocationRule } from '../../../lib/allocationRules';
import InlineEdit from '../../ui/InlineEdit';
import { suggestionsFrom } from '../../../lib/inlineEdit';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/** A rule being edited: percentages as typed. */
interface Draft { id?: string; name: string; match: string; shares: Array<{ key: string; percent: string; accountId: string; labels: Record<string, string> }> }

const newKey = () => globalThis.crypto.randomUUID();

const toDraft = (r: AllocationRule): Draft => ({ id: r.id, name: r.name, match: r.match, shares: r.shares.map(s => ({ key: newKey(), percent: String(s.percent), accountId: s.accountId || '', labels: { ...(s.labels || {}) } })) });
const fromDraft = (d: Draft) => ({
  ...(d.id ? { id: d.id } : {}), name: d.name, match: d.match,
  shares: d.shares.map(s => {
    const labels = Object.fromEntries(Object.entries(s.labels).filter(([, v]) => v));
    return { percent: Number(s.percent), ...(s.accountId ? { accountId: s.accountId } : {}), ...(Object.keys(labels).length ? { labels } : {}) };
  }),
});

/**
 * Settings → Split rules (Q-05): saved ways to split a cost, e.g. a shared bill 60/40 between two locations,
 * projects or departments. A rule is suggested on a bill whose vendor or description contains its text, and only
 * changes the lines on screen when applied; nothing is posted by a rule. Owners and accountants keep
 * them (saved by the server, allocationRuleService.ts); others see them.
 */
export default function AllocationRulesSettings() {
  const t = useArea(settingsRulesWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const accounts = useLedgerStore(s => s.accounts);
  // I-23: a rule matches the vendor or the description, so the vendors' names are offered while typing
  useLedgerCollections('vendors');
  const vendors = useLedgerStore(s => s.vendors);
  const vendorNames = suggestionsFrom(vendors || [], v => v.name, 200);
  const matchListId = useId();
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const [editing, setEditing] = useState<{ index: number | null; draft: Draft; shown: AllocationRule[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingAction, setSavingAction] = useState<string | null>(null);
  if (!workspace) return null;
  const rules = workspace.allocationRules || [];
  const dimensions = workspace.dimensions || [];
  const live = (accounts || []).filter(a => !a.isArchived).sort((a, b) => a.name.localeCompare(b.name));
  const nameOf = (id: string) => live.find(a => a.id === id)?.name || id;

  // `rethrow`: an in-place change (I-22) rejects on a refusal, so InlineEdit reopens with what was typed
  const save = async (next: Array<ReturnType<typeof fromDraft> | AllocationRule>, done: string, rethrow = false, opened: AllocationRule[] = rules, action: string | null = null) => {
    setBusy(true);
    setSavingAction(action);
    try {
      const data = await runCommand<{ rules?: AllocationRule[] }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/allocation-rules`,
        method: 'PUT',
        body: { rules: next, opened },
      });
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, allocationRules: data.rules || [] } : w)));
      toast.success(done);
      setEditing(null);
    } catch (err) {
      if (rethrow) throw err;
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setSavingAction(null);
    }
  };

  /** I-22: one rule's name or matching text changed in place; checked with the server's own rules first. */
  const withRule = (index: number, change: Partial<AllocationRule>) => rules.map((r, i) => (i === index ? { ...r, ...change } : r));
  const draft = editing?.draft;
  const nextRules = (d: Draft) => {
    const list: Array<ReturnType<typeof fromDraft> | AllocationRule> = [...(editing?.shown ?? rules)];
    if (editing?.index === null || editing?.index === undefined) list.push(fromDraft(d)); else list[editing.index] = fromDraft(d);
    return list;
  };
  const problem = draft ? allocationRulesProblem(nextRules(draft)) : null;
  const setShare = (i: number, change: Partial<Draft['shares'][number]>) => setEditing(e => e && ({ ...e, draft: { ...e.draft, shares: e.draft.shares.map((s, j) => (j === i ? { ...s, ...change } : s)) } }));

  return (
    <section aria-labelledby="split-rules-title" className="space-y-4">
      <div>
        <h2 id="split-rules-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><Split className="w-5 h-5" aria-hidden="true" /> {t('allocationRulesSettings.splitRules')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('allocationRulesSettings.savedWaysSplitCostE')}</p>
        {!canChange && <p className="text-sm text-[var(--muted)]">{t('allocationRulesSettings.ownersAccountantsKeepSplitRules')}</p>}
      </div>
      <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
        {rules.length === 0 && <li className="p-4 text-sm text-[var(--muted)]">{t('allocationRulesSettings.noSplitRulesYet')}</li>}
        {rules.map((r, index) => (
          <li key={r.id} className="p-4 flex flex-wrap items-start justify-between gap-2 text-sm">
            <div>
              <p className="font-semibold text-[var(--text)]">
                <InlineEdit
                  value={r.name}
                  display={<bdi>{r.name}</bdi>}
                  label={t('allocationRulesSettings.nameSplitRule', { name: r.name })}
                  canEdit={canChange && !busy && !draft}
                  validate={next => allocationRulesProblem(withRule(index, { name: String(next).trim() }))}
                  onSave={next => save(withRule(index, { name: String(next).trim() }), t('allocationRulesSettings.ruleRenamed', { next: String(next).trim() }), true)}
                />
              </p>
              <p className="text-xs text-[var(--muted)]">{t('allocationRulesSettings.whenVendorDescriptionContains')}<InlineEdit
                  value={r.match}
                  display={<bdi>{r.match}</bdi>}
                  label={t('allocationRulesSettings.textRuleMatches', { name: r.name })}
                  suggestions={vendorNames}
                  canEdit={canChange && !busy && !draft}
                  validate={next => allocationRulesProblem(withRule(index, { match: String(next).trim() }))}
                  onSave={next => save(withRule(index, { match: String(next).trim() }), t('allocationRulesSettings.nowMatches', { name: r.name, next: String(next).trim() }), true)}
                />”: {r.shares.map(s => `${s.percent}%${s.accountId ? ` to ${nameOf(s.accountId)}` : ''}${s.labels ? ` (${Object.values(s.labels).join(', ')})` : ''}`).join(' · ')}</p>
            </div>
            {canChange && (
              <div className="flex gap-2 text-xs">
                <button type="button" disabled={busy} aria-busy={false} onClick={() => setEditing({ index, shown: rules, draft: toDraft(r) })} className="btn-quiet min-h-11 px-2 text-xs font-semibold text-[var(--brass-text)] hover:text-[var(--brass-text)]">{t('allocationRulesSettings.change')}<span className="sr-only"> {r.name}</span></button>
                <button type="button" disabled={busy} aria-busy={savingAction === `remove:${r.id}` || false} aria-label={`${t('allocationRulesSettings.remove')} ${r.name}`} onClick={() => void save(rules.filter((_, i) => i !== index), t('allocationRulesSettings.ruleRemoved', { name: r.name }), false, rules, `remove:${r.id}`)} className="btn-quiet min-h-11 px-2 text-xs font-semibold text-[var(--neg)] hover:text-[var(--neg)]">{savingAction === `remove:${r.id}` ? t('allocationRulesSettings.saving') : t('allocationRulesSettings.remove')}<span className="sr-only"> {r.name}</span></button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {canChange && draft && (
        <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
          <legend className="px-1 font-semibold text-[var(--text)]">{editing?.index === null ? t('allocationRulesSettings.newSplitRule') : t('allocationRulesSettings.changeRule')}</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('allocationRulesSettings.name')}
              <input value={draft.name} onChange={e => setEditing(x => x && ({ ...x, draft: { ...x.draft, name: e.target.value } }))} className={['input-field', field].filter(Boolean).join(' ')} />
            </label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('allocationRulesSettings.vendorDescriptionContains')}
              <input value={draft.match} list={vendorNames.length ? matchListId : undefined} onChange={e => setEditing(x => x && ({ ...x, draft: { ...x.draft, match: e.target.value } }))} className={['input-field', field].filter(Boolean).join(' ')} />
              {vendorNames.length > 0 && <datalist id={matchListId}>{vendorNames.map(n => <option key={n} value={n} />)}</datalist>}
            </label>
          </div>
          <div role="group" aria-label={t('allocationRulesSettings.shares')} className="space-y-2">
            {draft.shares.map((s, i) => (
              <div key={s.key} className="flex flex-wrap items-center gap-2">
                <input inputMode="decimal" aria-label={t('allocationRulesSettings.sharePercentage', { i: i + 1 })} value={s.percent} onChange={e => setShare(i, { percent: e.target.value })} className={`input-field ${field} w-20 text-right`} />%
                <select aria-label={t('allocationRulesSettings.shareAccount', { i: i + 1 })} value={s.accountId} onChange={e => setShare(i, { accountId: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('allocationRulesSettings.linesOwnAccount')}</option>
                  {live.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                {dimensions.map(d => (
                  <select key={d.id} aria-label={t('allocationRulesSettings.share', { i: i + 1, name: d.name })} value={s.labels[d.id] || ''} onChange={e => setShare(i, { labels: { ...s.labels, [d.id]: e.target.value } })} className={['input-field', field].filter(Boolean).join(' ')}>
                    <option value="">{t('allocationRulesSettings.no', { name: d.name })}</option>
                    {(nodes || []).filter(n => n.dimensionId === d.id && n.status !== 'archived').map(n => <option key={n.id} value={n.id}>{n.description || n.id}</option>)}
                  </select>
                ))}
                {draft.shares.length > 2 && (
                  <button type="button" onClick={() => setEditing(x => x && ({ ...x, draft: { ...x.draft, shares: x.draft.shares.filter((_, j) => j !== i) } }))} className="btn-quiet min-h-11 px-2 text-xs text-[var(--neg)] hover:text-[var(--neg)]">{t('allocationRulesSettings.removeShare', { i: i + 1 })}</button>
                )}
              </div>
            ))}
            <button type="button" onClick={() => setEditing(x => x && ({ ...x, draft: { ...x.draft, shares: [...x.draft.shares, { key: newKey(), percent: '', accountId: '', labels: {} }] } }))} className="btn-quiet min-h-11 px-2 text-xs text-[var(--brass-text)] hover:text-[var(--brass-text)]">{t('allocationRulesSettings.addShare')}</button>
          </div>
          {problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={Boolean(problem)} aria-busy={savingAction === 'save' || undefined} aria-label={t('allocationRulesSettings.saveRule')} onClick={() => void save(nextRules(draft), t('allocationRulesSettings.ruleSaved', { name: draft.name.trim() }), false, editing?.shown, 'save')} className="btn-primary text-xs font-semibold">{savingAction === 'save' ? t('allocationRulesSettings.saving') : t('allocationRulesSettings.saveRule')}</button>
            <button type="button" onClick={() => setEditing(null)} className="btn-quiet text-xs">{t('allocationRulesSettings.cancel')}</button>
          </div>
        </fieldset>
      )}
      {canChange && !draft && (
        <button type="button" onClick={() => setEditing({ index: null, shown: rules, draft: { name: '', match: '', shares: [{ key: newKey(), percent: '50', accountId: '', labels: {} }, { key: newKey(), percent: '50', accountId: '', labels: {} }] } })}
          className="btn-tonal text-sm font-semibold">{t('allocationRulesSettings.newSplitRule')}</button>
      )}
    </section>
  );
}
