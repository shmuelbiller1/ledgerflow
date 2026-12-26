import React, { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { MoneyInput } from '../../../components/ui/MoneyInput';
import { usePartyRanking } from '../../../hooks/useBestFirst';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { useFormDraft } from '../../../hooks/useFormDraft';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { civilDateParts, workspaceToday } from '../../../lib/calendarDate';
import { isArchivedParty } from '../../../lib/contacts';
import { customFieldRequiredProblem, type CustomFieldDef } from '../../../lib/customFields';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../../lib/dimensionUtils';
import { taxCodeFromRate } from '../../../lib/taxCodes';
import { formatCurrency, formatDate } from '../../../lib/utils';
import { purchases } from '../../../locales/areas/purchases';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { isEmptyRow, looksLikeRow, MOST_ROWS, nextRow, rowProblem, withDate, withVendor, type BillRow, type BillRowBooks } from '../domain/manyBills';
import { useManyBills } from './useManyBills';

const isRows = (value: unknown): value is { rows: BillRow[] } => {
  const rows = (value as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) && rows.length > 0 && rows.every(row => typeof row?.id === 'string' && typeof row.operationId === 'string' && Number.isSafeInteger(row.amountCents));
};
const FIELD = 'w-full min-h-11 px-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]';

/** EASE P-8: twenty bills typed one under the other. Each row is saved as a bill of its own. */
export default function ManyBillsDialog({ onClose }: { onClose: () => void }) {
  const t = useArea(purchases);
  useLedgerCollections('bills', 'vendors');
  const home = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const { vendors, bills, accounts, taxRates, dimensionNodes } = useLedgerStore();
  const books: BillRowBooks = useMemo(() => ({
    vendors: (vendors || []).filter(v => !isArchivedParty(v)), bills: bills || [], home,
    accounts: (accounts || []).filter(a => !a.isArchived && (a.type === 'expense' || a.type === 'cost_of_goods' || a.type === 'asset')),
    axes: workspace?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS, nodes: dimensionNodes || [], rounding: workspace?.taxRounding || 'half_up',
    taxCodes: (taxRates || []).filter(r => r.type === 'Sales' && r.appliesTo !== 'sales').map(taxCodeFromRate),
  }), [vendors, bills, accounts, taxRates, dimensionNodes, workspace, home]);
  const ranked = usePartyRanking(books.vendors, books.bills, bill => bill.vendorId);
  const [rows, setRows] = useState<BillRow[]>(() => [nextRow(workspaceToday())]);
  const [checked, setChecked] = useState(false);
  const { saving, save } = useManyBills();
  const list = useRef<HTMLOListElement>(null);
  const typed = rows.filter(row => !isEmptyRow(row));
  const total = typed.reduce((sum, row) => sum + row.amountCents, 0);
  // a field of the owner's own that every bill must have is asked for in the bill window
  const missing = customFieldRequiredProblem((workspace?.customFields || []) as CustomFieldDef[], 'bill', {});

  const draft = useFormDraft({ form: 'bills', workspaceId: workspace?.id, open: true, dirty: typed.length > 0, value: { rows }, valid: isRows, restore: kept => setRows(kept.rows) });
  const close = useGuardedClose(typed.length > 0, t('manyBills.title'), () => { if (!saving) { draft.clear(); onClose(); } });
  const { dialogProps, titleId } = useDialog(() => { if (!saving) close(); });

  const change = (id: string, to: (row: BillRow) => BillRow) => setRows(all => all.map(row => (row.id === id ? { ...to(row), problem: undefined } : row)));
  const focusOn = (index: number, field: string) => setTimeout(() => list.current?.children[index]?.querySelector<HTMLElement>(`[data-field="${field}"] input, [data-field="${field}"] select`)?.focus(), 0);
  const add = (field: string) => {
    if (rows.length >= MOST_ROWS) return;
    setRows(all => [...all, nextRow(workspaceToday(), all[all.length - 1])]);
    focusOn(rows.length, field);
  };
  /** Enter goes to the same place one row down, from the amount to the start of that row, and makes the row when there is none. */
  const goDown = (index: number, field: string) => { if (index + 1 < rows.length) focusOn(index + 1, field); else add(field); };
  const down = (index: number, field: string) => (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    goDown(index, field);
  };
  const problemOf = (row: BillRow) => {
    if (row.problem) return row.problem;
    const problem = checked && !row.sent && !isEmptyRow(row) ? rowProblem(row, books) : null;
    return problem ? t(`manyBills.problem.${problem}`) : null;
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || missing || typed.length === 0) return;
    setChecked(true);
    const wrong = rows.findIndex(row => !isEmptyRow(row) && !row.sent && rowProblem(row, books));
    if (wrong >= 0) { const at = rowProblem(rows[wrong], books); focusOn(wrong, at === 'currency' || !at ? 'vendor' : at); return; }
    const saved = await save(typed, books, (row, done) => setRows(all => (done ? all.filter(r => r.id !== row.id) : all.map(r => (r.id === row.id ? row : r)))));
    if (saved > 0) toast.success(t('manyBills.saved', { count: saved }));
    if (saved === typed.length) { draft.clear(); onClose(); }
  };

  const field = (index: number, name: string, label: string, control: React.ReactNode) => (
    <label data-field={name} className="block min-w-0">
      <span className={`block text-xs font-semibold text-[var(--muted)] mb-1 ${index > 0 ? 'lg:sr-only' : ''}`}>{label}</span>
      {control}
    </label>
  );
  const columns = books.taxCodes.length > 0
    ? 'lg:grid-cols-[1.4fr_1fr_9.5rem_9.5rem_1.4fr_1.4fr_1fr_8rem_2.75rem]' : 'lg:grid-cols-[1.4fr_1fr_9.5rem_9.5rem_1.4fr_1.4fr_8rem_2.75rem]';

  return (
    <div {...dialogProps} className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 p-2 sm:p-4">
      <form onSubmit={event => { void submit(event); }} className="w-full max-w-7xl max-h-full flex flex-col rounded-xl bg-[var(--panel)] border border-[var(--line)] shadow-xl">
        <div className="p-4 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('manyBills.title')}</h2>
          <p className="text-sm text-[var(--muted)] mt-1">{t('manyBills.how', { currency: home })}</p>
          {missing && <p role="alert" className="text-sm text-[var(--neg)] mt-1">{t('manyBills.ownField', { problem: missing })}</p>}
        </div>
        {draft.banner}
        <ol ref={list} className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 lg:space-y-2">
          {rows.map((row, index) => {
            const problem = problemOf(row);
            const like = row.sent || isEmptyRow(row) ? null : looksLikeRow(row, rows, books);
            return (
              <li key={row.id}>
                <fieldset disabled={saving || Boolean(row.sent)} aria-label={t('manyBills.row', { number: index + 1 })} aria-describedby={problem ? `${row.id}-problem` : undefined}
                  className={`grid grid-cols-2 gap-2 items-end pb-4 lg:pb-0 border-b lg:border-0 border-[var(--line)] ${columns}`}>
                  {field(index, 'vendor', t('billModal.vendor'),
                    <select value={row.vendorId} onChange={event => change(row.id, r => withVendor(r, event.target.value, books))} className={`input-field ${FIELD}`}>
                      <option value="">{t('billModal.selectVendor')}</option>
                      {ranked.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>)}
                  {field(index, 'number', t('manyBills.number'), <input onKeyDown={down(index, 'number')} value={row.number} onChange={event => change(row.id, r => ({ ...r, number: event.target.value }))} placeholder={t('manyBills.nextNumber')} maxLength={80} autoComplete="off" className={`input-field ${FIELD}`} />)}
                  {field(index, 'date', t('billModal.billDate'), <input onKeyDown={down(index, 'date')} type="date" value={row.date} onChange={event => change(row.id, r => withDate(r, event.target.value, books))} className={`input-field ${FIELD}`} />)}
                  {field(index, 'due', t('billModal.dueDate'), <input onKeyDown={down(index, 'due')} type="date" value={row.dueDate} onChange={event => change(row.id, r => ({ ...r, dueDate: event.target.value, dueTyped: true }))} className={`input-field ${FIELD}`} />)}
                  {field(index, 'account', t('manyBills.account'),
                    <select value={row.accountId} onChange={event => change(row.id, r => ({ ...r, accountId: event.target.value, accountPicked: true }))} className={`input-field ${FIELD}`}>
                      <option value="">{t('manyBills.chooseAccount')}</option>
                      {books.accounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} – ${a.name}` : a.name}</option>)}
                    </select>)}
                  {field(index, 'description', t('manyBills.description'), <input onKeyDown={down(index, 'description')} value={row.description} onChange={event => change(row.id, r => ({ ...r, description: event.target.value }))} maxLength={500} autoComplete="off" className={`input-field ${FIELD}`} />)}
                  {books.taxCodes.length > 0 && field(index, 'tax', t('manyBills.tax'),
                    <select value={row.taxCodeId} onChange={event => change(row.id, r => ({ ...r, taxCodeId: event.target.value }))} className={`input-field ${FIELD}`}>
                      <option value="">{t('manyBills.noTax')}</option>
                      {books.taxCodes.map(code => <option key={code.id} value={code.id}>{code.name}</option>)}
                    </select>)}
                  {field(index, 'amount', t('manyBills.amount'), <MoneyInput value={row.amountCents} currency={home} emptyWhenZero onEnter={() => goDown(index, 'vendor')} onChange={amountCents => change(row.id, r => ({ ...r, amountCents }))} className={`input-field text-end tabular-nums ${FIELD}`} />)}
                  <button type="button" onClick={() => setRows(all => (all.length > 1 ? all.filter(r => r.id !== row.id) : [nextRow(workspaceToday())]))} aria-label={t('manyBills.remove', { number: index + 1 })} className="btn-icon justify-self-end col-span-2 lg:col-span-1"><X aria-hidden="true" className="w-4 h-4" /></button>
                </fieldset>
                {problem && <p id={`${row.id}-problem`} role="alert" className="text-xs text-[var(--neg)] mt-1">{problem}{row.sent ? ` ${t('manyBills.maybeSaved')}` : ''}</p>}
                {like && <p className="text-xs text-[var(--warn)] mt-1">{t('manyBills.like', { bill: civilDateParts(like) ? formatDate(like) : like })}</p>}
              </li>
            );
          })}
        </ol>
        <div className="p-4 border-t border-[var(--line)] flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => add('vendor')} disabled={saving || rows.length >= MOST_ROWS} className="btn-tonal">{t('manyBills.add')}</button>
          <p className="text-sm text-[var(--text)] tabular-nums" aria-live="polite">{t('manyBills.sum', { count: typed.length, total: formatCurrency(total, home) })}</p>
          <div className="ms-auto flex gap-3">
            <button type="button" onClick={close} disabled={saving} className="btn-quiet">{t('billApproval.cancel')}</button>
            <button type="submit" disabled={saving || typed.length === 0 || Boolean(missing)} className="btn-primary">{saving ? t('billModal.saving') : t('manyBills.save')}</button>
          </div>
        </div>
      </form>
    </div>
  );
}
