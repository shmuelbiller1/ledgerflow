import { runCommand } from '../../../lib/runCommand';
import React, { useState } from 'react';
import { UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { salesRepsProblem, type SalesRep } from '../../../lib/salesReps';
import InlineEdit from '../../ui/InlineEdit';

const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

interface GroupRateRow { rowId: string; group: string; percent: string }

/** A rep being edited: the percentage and optional item-group overrides as typed. */
interface Draft { id?: string; name: string; percent: string; customerIds: string[]; groupRows: GroupRateRow[] }

let nextGroupRowSeq = 0;
const makeGroupRowId = () => `gr_${++nextGroupRowSeq}`;

const toDraft = (r: SalesRep): Draft => ({
  id: r.id,
  name: r.name,
  percent: String(r.commissionPercent),
  customerIds: [...(r.customerIds || [])],
  groupRows: Object.entries(r.groupRates || {}).map(([group, rate]) => ({
    rowId: makeGroupRowId(),
    group,
    percent: String(rate),
  })),
});

const draftGroupDuplicateProblem = (d: Draft): string | null => {
  const seen = new Set<string>();
  for (const row of d.groupRows) {
    const key = row.group.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
    if (!key) return `"${d.name.trim() || 'Sales rep'}": each item group name must be 1 to 80 characters`;
    if (seen.has(key)) return `"${d.name.trim() || 'Sales rep'}": "${row.group.trim()}" is in the item-group rates twice`;
    seen.add(key);
  }
  return null;
};

const fromDraft = (d: Draft) => {
  const groupRates = d.groupRows.length > 0
    ? Object.fromEntries(d.groupRows.map(row => [
        row.group.trim(),
        row.percent.trim() === '' ? Number.NaN : Number(row.percent.replace(',', '.')),
      ]))
    : undefined;
  return {
    ...(d.id ? { id: d.id } : {}),
    name: d.name,
    commissionPercent: d.percent.trim() === '' ? Number.NaN : Number(d.percent.replace(',', '.')),
    ...(d.customerIds.length ? { customerIds: d.customerIds } : {}),
    ...(groupRates ? { groupRates } : {}),
  };
};

/**
 * Settings → Sales reps (P-13): each rep's commission percentage and the customers they look after
 * (one rep per customer). Commission is worked out from what those customers pay (Reports → Sales
 * commission); nothing is posted. Owners and accountants keep them (saved by the server,
 * salesRepService.ts).
 */
export default function SalesRepsSettings() {
  useLedgerCollections('customers');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const customers = useLedgerStore(s => s.customers);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const [editing, setEditing] = useState<{ index: number | null; draft: Draft } | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  if (!workspace) return null;
  const reps = workspace.salesReps || [];
  const customerName = (id: string) => (customers || []).find(c => c.id === id)?.name || id;

  // `rethrow`: an in-place change (I-22) rejects on a refusal, so InlineEdit reopens with what was typed
  const save = async (next: Array<ReturnType<typeof fromDraft> | SalesRep>, done: string, rethrow = false) => {
    setBusy(true);
    try {
      const data = await runCommand<{ reps?: SalesRep[] }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/sales-reps`,
        method: 'PUT',
        body: { reps: next },
      });
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, salesReps: data.reps || [] } : w)));
      toast.success(done);
      setEditing(null);
    } catch (err) {
      if (rethrow) throw err;
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  /** I-22: one rep changed in place (name or commission), checked with the server's rules before saving. */
  const withRep = (index: number, change: Partial<SalesRep>) => reps.map((r, i) => (i === index ? { ...r, ...change } : r));
  const readPercent = (text: string | number) => {
    const typed = String(text).trim().replace(',', '.').replace(/%$/, '');
    return typed === '' ? Number.NaN : Number(typed);
  };

  const draft = editing?.draft;
  const nextReps = (d: Draft) => {
    const list: Array<ReturnType<typeof fromDraft> | SalesRep> = [...reps];
    if (editing?.index === null || editing?.index === undefined) list.push(fromDraft(d)); else list[editing.index] = fromDraft(d);
    return list;
  };
  const problem = draft ? (draftGroupDuplicateProblem(draft) || salesRepsProblem(nextReps(draft))) : null;
  const set = (change: Partial<Draft>) => setEditing(e => e && ({ ...e, draft: { ...e.draft, ...change } }));
  const otherRep = (customerId: string) => reps.find((r, i) => i !== editing?.index && (r.customerIds || []).includes(customerId));
  const shownCustomers = (customers || []).filter(c => !search.trim() || c.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100);

  return (
    <section aria-labelledby="sales-reps-title" className="space-y-4">
      <div>
        <h2 id="sales-reps-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><UserCheck className="w-5 h-5" aria-hidden="true" /> Sales reps</h2>
        <p className="text-sm text-[var(--muted)]">Who looks after which customers, and their commission: a percentage of what those customers pay, before tax. The Sales commission report works it out for any period.</p>
        {!canChange && <p className="text-sm text-[var(--muted)]">Owners and accountants keep the sales reps.</p>}
      </div>
      <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
        {reps.length === 0 && <li className="p-4 text-sm text-[var(--muted)]">No sales reps yet.</li>}
        {reps.map((r, index) => {
          const groupEntries = Object.entries(r.groupRates || {});
          return (
            <li key={r.id} className="p-4 flex flex-wrap items-start justify-between gap-2 text-sm">
              <div>
                <p className="font-semibold text-[var(--text)]">
                  <InlineEdit
                    value={r.name}
                    display={<bdi>{r.name}</bdi>}
                    label={`Name of sales rep ${r.name}`}
                    canEdit={canChange && !busy && !draft}
                    validate={next => salesRepsProblem(withRep(index, { name: String(next).trim() }))}
                    onSave={next => save(withRep(index, { name: String(next).trim() }), `Sales rep renamed to ${String(next).trim()}`, true)}
                  />
                  {' · '}
                  <InlineEdit
                    value={String(r.commissionPercent)}
                    display={`${r.commissionPercent}%`}
                    label={`Commission of ${r.name}, %`}
                    canEdit={canChange && !busy && !draft}
                    validate={next => salesRepsProblem(withRep(index, { commissionPercent: readPercent(next) }))}
                    onSave={next => save(withRep(index, { commissionPercent: readPercent(next) }), `${r.name}: ${readPercent(next)}% commission`, true)}
                  />
                  {groupEntries.length > 0 && (
                    <span className="font-normal text-[var(--muted)]"> ({groupEntries.map(([g, p]) => `${g}: ${p}%`).join(', ')})</span>
                  )}
                </p>
                <p className="text-xs text-[var(--muted)]">
                  {(r.customerIds || []).length === 0 ? 'no customers yet' : `for ${(r.customerIds || []).slice(0, 3).map(customerName).join(', ')}${(r.customerIds || []).length > 3 ? ` and ${(r.customerIds || []).length - 3} more` : ''}`}
                </p>
              </div>
              {canChange && (
                <div className="flex gap-2 text-xs">
                  <button type="button" disabled={busy} onClick={() => setEditing({ index, draft: toDraft(r) })} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">Change<span className="sr-only"> {r.name}</span></button>
                  <button type="button" disabled={busy} onClick={() => void save(reps.filter((_, i) => i !== index), `Sales rep ${r.name} removed`)} className="text-[var(--neg)] hover:underline">Remove<span className="sr-only"> {r.name}</span></button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {canChange && draft && (
        <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
          <legend className="px-1 font-semibold text-[var(--text)]">{editing?.index === null ? 'New sales rep' : 'Change the sales rep'}</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-[var(--muted)]">Name<input value={draft.name} onChange={e => set({ name: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">Commission, %<input inputMode="decimal" value={draft.percent} onChange={e => set({ percent: e.target.value })} className={`input-field ${field} w-28`} /></label>
          </div>
          <div role="group" aria-label="Item-group rates" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-[var(--muted)]">Item-group rates (optional overrides by inventory category):</p>
              <button
                type="button"
                onClick={() => set({ groupRows: [...draft.groupRows, { rowId: makeGroupRowId(), group: '', percent: '' }] })}
                className="text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline"
              >
                Add item-group rate
              </button>
            </div>
            {draft.groupRows.map(row => (
              <div key={row.rowId} className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                  Item group
                  <input
                    value={row.group}
                    placeholder="e.g. Hardware"
                    onChange={e => set({ groupRows: draft.groupRows.map(r => r.rowId === row.rowId ? { ...r, group: e.target.value } : r) })}
                    className={['input-field', field].filter(Boolean).join(' ')}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                  Group rate, %
                  <input
                    inputMode="decimal"
                    value={row.percent}
                    onChange={e => set({ groupRows: draft.groupRows.map(r => r.rowId === row.rowId ? { ...r, percent: e.target.value } : r) })}
                    className={`input-field ${field} w-28`}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => set({ groupRows: draft.groupRows.filter(r => r.rowId !== row.rowId) })}
                  className="text-xs text-[var(--neg)] hover:underline py-1.5"
                >
                  Remove group rate
                </button>
              </div>
            ))}
          </div>
          <div role="group" aria-label="Their customers" className="space-y-1">
            <p className="text-xs text-[var(--muted)]">Their customers ({draft.customerIds.length}); a customer has one rep at most:</p>
            <input aria-label="Find a customer" value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a customer" className={['input-field', field].filter(Boolean).join(' ')} />
            <div className="max-h-48 overflow-y-auto space-y-0.5">
              {shownCustomers.map(c => {
                const other = otherRep(c.id);
                return (
                  <label key={c.id} className="flex items-center gap-2 text-[var(--text)]">
                    <input type="checkbox" checked={draft.customerIds.includes(c.id)} onChange={e => set({ customerIds: e.target.checked ? [...draft.customerIds, c.id] : draft.customerIds.filter(x => x !== c.id) })} />
                    <bdi>{c.name}</bdi>{other && <span className="text-xs text-[var(--muted)]">(now <bdi>{other.name}</bdi>)</span>}
                  </label>
                );
              })}
            </div>
          </div>
          {problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={Boolean(problem)} onClick={() => void save(nextReps(draft), `Sales rep ${draft.name.trim()} saved`)} className="rounded-lg bg-[var(--brass)] px-3 py-1.5 font-semibold text-[var(--on-brass)] disabled:opacity-50">Save sales rep</button>
            <button type="button" onClick={() => setEditing(null)} className="text-[var(--muted)] hover:underline">Cancel</button>
          </div>
        </fieldset>
      )}
      {canChange && !draft && (
        <button type="button" onClick={() => setEditing({ index: null, draft: { name: '', percent: '', customerIds: [], groupRows: [] } })}
          className="rounded-lg border border-[var(--line)] px-3 py-1.5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)]">New sales rep</button>
      )}
    </section>
  );
}
