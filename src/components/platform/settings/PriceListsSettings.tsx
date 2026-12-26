import React, { useId, useMemo, useState } from 'react';
import { BadgePercent } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { saveWorkspacePriceLists } from '../../../services/workspacePriceLists';
import InlineEdit from '../../ui/InlineEdit';
import { guestSession } from '../../../lib/db/guestDatabase';
import { formatCurrency, formatDecimal, readAmountCents } from '../../../lib/utils';
import { formatDate } from '../../../lib/utils';
import { listCurrency, priceListsProblem, type PriceList } from '../../../lib/priceLists';
import { WORLD_CURRENCIES } from '../../../lib/exchangeRates';
import { addUse, rankStrings, todayKey, type Uses } from '../../../lib/suggestionRanking';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/** A list being edited: amounts as typed. */
interface Draft { id?: string; name: string; currency: string; discount: string; prices: Array<{ key: string; itemId: string; price: string }>; customerIds: string[]; everyone: boolean; from: string; until: string; code: string; steps: Array<{ key: string; quantity: string; discount: string }> }

const newKey = () => globalThis.crypto.randomUUID();
// MU-01: a list's prices are in its own currency's minor units (the books' when it names none): whole yen,
// three-decimal dinars. A typed comma is a decimal point, as before.
const toCents = (text: string, currency: string) => readAmountCents(text.replace(',', '.'), { currency }) ?? Number.NaN;
const typedNumber = (text: string) => (text.trim() === '' ? Number.NaN : Number(text.trim().replace(',', '.').replace(/%$/, '')));
const toDraft = (l: PriceList, bookCurrency: string): Draft => ({
  id: l.id, name: l.name, currency: l.currency || '', discount: l.discountPercent ? String(l.discountPercent) : '', customerIds: [...(l.customerIds || [])],
  everyone: Boolean(l.everyone), from: l.from || '', until: l.until || '', code: l.code || '',
  steps: (l.steps || []).map(step => ({ key: newKey(), quantity: String(step.quantity), discount: String(step.discountPercent) })),
  prices: Object.entries(l.prices || {}).map(([itemId, cents]) => ({ key: newKey(), itemId, price: formatDecimal(cents, listCurrency(l, bookCurrency)) })),
});
const fromDraft = (d: Draft, bookCurrency: string) => ({
  ...(d.id ? { id: d.id } : {}), name: d.name,
  ...(d.currency.trim() ? { currency: d.currency.trim().toUpperCase() } : {}),
  ...(d.discount.trim() ? { discountPercent: Number(d.discount.replace(',', '.')) } : {}),
  ...(d.prices.some(p => p.itemId) ? { prices: Object.fromEntries(d.prices.filter(p => p.itemId).map(p => [p.itemId, p.price.trim() === '' ? Number.NaN : toCents(p.price, d.currency.trim().toUpperCase() || bookCurrency)])) } : {}),
  ...(d.everyone ? { everyone: true as const } : d.customerIds.length ? { customerIds: d.customerIds } : {}),
  ...(d.from ? { from: d.from } : {}), ...(d.until ? { until: d.until } : {}), ...(d.code.trim() ? { code: d.code.trim() } : {}),
  ...(d.steps.length ? { steps: d.steps.map(step => ({ quantity: typedNumber(step.quantity), discountPercent: typedNumber(step.discount) })) } : {}),
});

/**
 * Settings → Price lists (M-11): named prices for some customers, e.g. "Wholesale": 10% off every
 * item, and its own price for some items; for every customer, between two days or from a quantity (CA-21). On their invoices and
 * estimates, picking an item fills the list's price (it can still be changed on the line); nothing
 * posted changes. Owners and accountants keep them (saved by the server, priceListService.ts).
 */
export default function PriceListsSettings() {
  const t = useArea(settingsWords);
  useLedgerCollections('customers', 'inventory');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const customers = useLedgerStore(s => s.customers);
  const items = useLedgerStore(s => s.inventory);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const [editing, setEditing] = useState<{ index: number | null; draft: Draft; shown: PriceList[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const currencyListId = useId();
  // KBD-2: the books' currency, then the ones other price lists use, then the rest
  const bookCode = workspace?.currency ?? '';
  const otherLists = workspace?.priceLists;
  const currencyChoices = useMemo(() => {
    const uses: Uses = new Map();
    for (const l of otherLists ?? []) addUse(uses, l.currency?.toUpperCase(), null, todayKey());
    return rankStrings([bookCode, ...WORLD_CURRENCIES], uses, bookCode);
  }, [otherLists, bookCode]);
  if (!workspace) return null;
  const lists = workspace.priceLists || [];
  const currency = workspace.currency || openBooksCurrency();
  const itemName = (id: string) => (items || []).find(i => i.id === id)?.name || id;
  const customerName = (id: string) => (customers || []).find(c => c.id === id)?.name || id;

  // `rethrow`: an in-place change (I-22) rejects on a refusal, so InlineEdit reopens with what was typed
  const save = async (next: Array<ReturnType<typeof fromDraft> | PriceList>, done: string, rethrow = false, opened: PriceList[] = lists) => {
    setBusy(true);
    try {
      const sampleSession = guestSession();
      const lists = await saveWorkspacePriceLists(workspace.id, next, opened);
      if (useAuthStore.getState().currentWorkspaceId !== workspace.id || guestSession() !== sampleSession) return;
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, priceLists: lists } : w)));
      toast.success(done);
      setEditing(null);
    } catch (err) {
      if (rethrow) throw err;
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  /** I-22: one list changed in place (its name or discount); refused before saving when the lists would not be valid. */
  const withList = (index: number, change: Partial<PriceList>) => lists.map((l, i) => {
    if (i !== index) return l;
    const next: PriceList = { ...l, ...change };
    if (change.discountPercent === undefined && 'discountPercent' in change) delete next.discountPercent;
    return next;
  });
  const readDiscount = (text: string | number): number | undefined => {
    const typed = String(text).trim().replace(',', '.').replace(/%$/, '');
    return typed === '' || typed === '0' ? undefined : Number(typed);
  };

  const draft = editing?.draft;
  const nextLists = (d: Draft) => {
    const list: Array<ReturnType<typeof fromDraft> | PriceList> = [...(editing?.shown ?? lists)];
    if (editing?.index === null || editing?.index === undefined) list.push(fromDraft(d, currency)); else list[editing.index] = fromDraft(d, currency);
    return list;
  };
  const problem = draft ? priceListsProblem(nextLists(draft), currency) : null;
  const set = (change: Partial<Draft>) => setEditing(e => e && ({ ...e, draft: { ...e.draft, ...change } }));
  const setPrice = (i: number, change: Partial<Draft['prices'][number]>) => setEditing(e => e && ({ ...e, draft: { ...e.draft, prices: e.draft.prices.map((p, j) => (j === i ? { ...p, ...change } : p)) } }));
  const liveItems = (items || []).filter(i => !(i as { isArchived?: boolean }).isArchived).sort((a, b) => a.name.localeCompare(b.name));
  const setStep = (i: number, change: Partial<Draft['steps'][number]>) => setEditing(e => e && ({ ...e, draft: { ...e.draft, steps: e.draft.steps.map((s, j) => (j === i ? { ...s, ...change } : s)) } }));
  /** who, when and from how many, in words */
  const whoWhen = (l: PriceList) => [
    ...(l.steps || []).map(step => t('priceListsSettings.offFrom', { quantity: step.quantity, discountPercent: step.discountPercent })),
    ...(l.from && l.until ? [t('priceListsSettings.fromUntil', { from: formatDate(l.from), until: formatDate(l.until) })] : l.from ? [t('priceListsSettings.fromDay', { from: formatDate(l.from) })] : l.until ? [t('priceListsSettings.untilDay', { until: formatDate(l.until) })] : []),
    ...(l.code ? [t('priceListsSettings.withCode', { code: l.code })] : []),
    ...(l.everyone ? [t('priceListsSettings.forEveryone')] : []),
  ].map(part => ` · ${part}`).join('');
  const shownCustomers = (customers || []).filter(c => !search.trim() || c.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100);

  return (
    <section aria-labelledby="price-lists-title" className="space-y-4">
      <div>
        <h2 id="price-lists-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><BadgePercent className="w-5 h-5" aria-hidden="true" /> {t('priceListsSettings.priceLists')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('priceListsSettings.pricesSomeCustomersEG')}</p>
        {!canChange && <p className="text-sm text-[var(--muted)]">{t('priceListsSettings.ownersAccountantsKeepPriceLists')}</p>}
      </div>
      <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
        {lists.length === 0 && <li className="p-4 text-sm text-[var(--muted)]">{t('priceListsSettings.noPriceListsYet')}</li>}
        {lists.map((l, index) => {
          const listCur = listCurrency(l, currency);
          return (
            <li key={l.id} className="p-4 flex flex-wrap items-start justify-between gap-2 text-sm">
              <div>
                <p className="font-semibold text-[var(--text)]">
                  <InlineEdit
                    value={l.name}
                    display={<bdi>{l.name}</bdi>}
                    label={t('priceListsSettings.namePriceList', { name: l.name })}
                    canEdit={canChange && !busy && !draft}
                    validate={next => priceListsProblem(withList(index, { name: String(next).trim() }), currency)}
                    onSave={next => save(withList(index, { name: String(next).trim() }), t('priceListsSettings.priceListRenamed', { next: String(next).trim() }), true)}
                  />
                  {l.currency ? <span className="ml-2 text-xs font-mono text-[var(--muted)]">({listCur})</span> : null}
                </p>
                <p className="text-xs text-[var(--muted)]">
                  <InlineEdit
                    value={l.discountPercent ? String(l.discountPercent) : ''}
                    display={l.discountPercent ? t('priceListsSettings.offEveryItem', { discountPercent: l.discountPercent }) : undefined}
                    placeholder={t('priceListsSettings.addDiscount')}
                    label={t('priceListsSettings.discountPriceList', { name: l.name })}
                    canEdit={canChange && !busy && !draft}
                    validate={next => priceListsProblem(withList(index, { discountPercent: readDiscount(next) }), currency)}
                    onSave={next => save(withList(index, { discountPercent: readDiscount(next) }), t(readDiscount(next) === undefined ? 'priceListsSettings.noDiscount' : 'priceListsSettings.offEveryItem2', { name: l.name, readDiscount: String(readDiscount(next)) }), true)}
                  />
                  {Object.keys(l.prices || {}).length > 5 ? t('priceListsSettings.more', { value: Object.keys(l.prices || {}).length > 0 ? ' · ' : '', entries: Object.entries(l.prices || {}).slice(0, 5).map(([id, cents]) => `${itemName(id)} ${formatCurrency(cents, listCur)}`).join(' · '), count: Object.keys(l.prices || {}).length - 5 }) : `${Object.keys(l.prices || {}).length > 0 ? ' · ' : ''}${Object.entries(l.prices || {}).slice(0, 5).map(([id, cents]) => `${itemName(id)} ${formatCurrency(cents, listCur)}`).join(' · ')}`}{whoWhen(l)}{l.everyone ? '' : (l.customerIds || []).length === 0 ? ` ${t('priceListsSettings.noCustomersYet')}` : (l.customerIds || []).length > 3 ? ` ${t('priceListsSettings.more2', { customerIds: (l.customerIds || []).slice(0, 3).map(customerName).join(', '), count: (l.customerIds || []).length - 3 })}` : ` ${t('priceListsSettings.for', { customerIds: (l.customerIds || []).slice(0, 3).map(customerName).join(', ') })}`}
                </p>
              </div>
              {canChange && (
                <div className="flex gap-2 text-xs">
                  <button type="button" disabled={busy} onClick={() => setEditing({ index, shown: lists, draft: toDraft(l, currency) })} className="btn-quiet min-h-11 px-2 text-xs font-semibold text-[var(--brass-text)] hover:text-[var(--brass-text)]">{t('priceListsSettings.change')}<span className="sr-only"> {l.name}</span></button>
                  <button type="button" disabled={busy} onClick={() => void save(lists.filter((_, i) => i !== index), t('priceListsSettings.priceListRemoved', { name: l.name }))} className="btn-quiet min-h-11 px-2 text-xs font-semibold text-[var(--neg)] hover:text-[var(--neg)]">{t('priceListsSettings.remove')}<span className="sr-only"> {l.name}</span></button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {canChange && draft && (
        <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
          <legend className="px-1 font-semibold text-[var(--text)]">{editing?.index === null ? t('priceListsSettings.newPriceList') : t('priceListsSettings.changePriceList')}</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('customerGroupsSettings.name')}<input value={draft.name} onChange={e => set({ name: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('currenciesSettings.currency')}<input aria-label={t('currenciesSettings.currency')} list={currencyListId} value={draft.currency} onChange={e => set({ currency: e.target.value.toUpperCase() })} placeholder={currency} maxLength={3} className={`input-field ${field} w-24 uppercase`} /><datalist id={currencyListId}>{currencyChoices.map(c => <option key={c} value={c} data-suggested={c === bookCode ? 'true' : undefined} />)}</datalist></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('priceListsSettings.discountEveryItem')}<input inputMode="decimal" value={draft.discount} onChange={e => set({ discount: e.target.value })} placeholder={t('priceListsSettings.none')} className={`input-field ${field} w-28`} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('priceListsSettings.firstDay')}<input type="date" value={draft.from} onChange={e => set({ from: e.target.value })} className={['input-field', field].join(' ')} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('priceListsSettings.lastDay')}<input type="date" value={draft.until} onChange={e => set({ until: e.target.value })} className={['input-field', field].join(' ')} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('priceListsSettings.onlyWithCode')}<input value={draft.code} maxLength={40} autoComplete="off" onChange={e => set({ code: e.target.value })} placeholder={t('priceListsSettings.none')} className={`input-field ${field} w-40 uppercase`} /></label>
          </div>
          <div role="group" aria-label={t('priceListsSettings.lowerFromQuantity')} className="space-y-2">
            <p className="text-xs text-[var(--muted)]">{t('priceListsSettings.lowerPriceMany')}</p>
            {draft.steps.map((step, i) => (
              <div key={step.key} className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('priceListsSettings.fromQuantity', { i: i + 1 })}<input inputMode="decimal" value={step.quantity} onChange={e => setStep(i, { quantity: e.target.value })} className={`input-field ${field} w-28`} /></label>
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('priceListsSettings.quantityDiscount', { i: i + 1 })}<input inputMode="decimal" value={step.discount} onChange={e => setStep(i, { discount: e.target.value })} className={`input-field ${field} w-28`} /></label>
                <button type="button" onClick={() => set({ steps: draft.steps.filter((_, j) => j !== i) })} className="btn-quiet min-h-11 px-2 text-xs text-[var(--neg)] hover:text-[var(--neg)]">{t('priceListsSettings.removeQuantity', { i: i + 1 })}</button>
              </div>
            ))}
            <button type="button" onClick={() => set({ steps: [...draft.steps, { key: newKey(), quantity: '', discount: '' }] })} className="btn-quiet min-h-11 px-2 text-xs text-[var(--brass-text)] hover:text-[var(--brass-text)]">{t('priceListsSettings.addQuantity')}</button>
          </div>
          <div role="group" aria-label={t('priceListsSettings.pricesTheirOwn')} className="space-y-2">
            <p className="text-xs text-[var(--muted)]">{t('priceListsSettings.itemsPriceTheirOwnList')}</p>
            {draft.prices.map((p, i) => (
              <div key={p.key} className="flex flex-wrap items-center gap-2">
                <select aria-label={t('priceListsSettings.item', { i: i + 1 })} value={p.itemId} onChange={e => setPrice(i, { itemId: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('priceListsSettings.chooseItem')}</option>
                  {liveItems.map(it => <option key={it.id} value={it.id}>{it.name} ({formatCurrency(it.unitPriceCents, currency)})</option>)}
                </select>
                <input inputMode="decimal" aria-label={t('priceListsSettings.itemPrice', { i: i + 1 })} value={p.price} onChange={e => setPrice(i, { price: e.target.value })} className={`input-field ${field} w-28 text-right`} />
                <button type="button" onClick={() => set({ prices: draft.prices.filter((_, j) => j !== i) })} className="btn-quiet min-h-11 px-2 text-xs text-[var(--neg)] hover:text-[var(--neg)]">{t('priceListsSettings.removeItem', { i: i + 1 })}</button>
              </div>
            ))}
            <button type="button" onClick={() => set({ prices: [...draft.prices, { key: newKey(), itemId: '', price: '' }] })} className="btn-quiet min-h-11 px-2 text-xs text-[var(--brass-text)] hover:text-[var(--brass-text)]">{t('priceListsSettings.addItemsPrice')}</button>
          </div>
          <label className="flex items-center gap-2 text-[var(--text)]"><input type="checkbox" checked={draft.everyone} onChange={e => set({ everyone: e.target.checked })} />{t('priceListsSettings.holdsEveryCustomer')}</label>
          {!draft.everyone && <div role="group" aria-label={t('priceListsSettings.customersList')} className="space-y-1">
            <p className="text-xs text-[var(--muted)]">{t('priceListsSettings.customersListCustomerOneList', { count: draft.customerIds.length })}</p>
            <input aria-label={t('priceListsSettings.findCustomer')} value={search} onChange={e => setSearch(e.target.value)} placeholder={t('priceListsSettings.findCustomer')} className={['input-field', field].filter(Boolean).join(' ')} />
            <div className="max-h-48 overflow-y-auto space-y-0.5">
              {shownCustomers.map(c => (
                <label key={c.id} className="flex items-center gap-2 text-[var(--text)]">
                  <input type="checkbox" checked={draft.customerIds.includes(c.id)} onChange={e => set({ customerIds: e.target.checked ? [...draft.customerIds, c.id] : draft.customerIds.filter(x => x !== c.id) })} />
                  <bdi>{c.name}</bdi>
                </label>
              ))}
            </div>
          </div>}
          {problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={Boolean(problem)} onClick={() => void save(nextLists(draft), t('priceListsSettings.priceListSaved', { name: draft.name.trim() }), false, editing?.shown)} className="btn-primary text-xs font-semibold">{t('priceListsSettings.savePriceList')}</button>
            <button type="button" onClick={() => setEditing(null)} className="btn-quiet text-xs">{t('brandingProfilesSettings.cancel')}</button>
          </div>
        </fieldset>
      )}
      {canChange && !draft && (
        <button type="button" onClick={() => setEditing({ index: null, shown: lists, draft: { name: '', currency: '', discount: '', prices: [], customerIds: [], everyone: false, from: '', until: '', code: '', steps: [] } })}
          className="btn-tonal text-sm font-semibold">{t('priceListsSettings.newPriceList')}</button>
      )}
    </section>
  );
}
