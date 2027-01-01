import type { EntryOriginFilter as EntryOriginFilterValue } from '../../lib/entryOrigin';
import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import type { FilterCriteria } from '../../types';
import { ledgerWords } from '../../locales/areas/ledger';
import { useEntryLabels } from '../../areas/reports/ui/useEntryLabels';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';

const LABELS: Record<keyof FilterCriteria, string> = { get searchTerm() { return ledgerWords.t('activeFilterChips.search'); }, get startDate() { return ledgerWords.t('activeFilterChips.from'); }, get endDate() { return ledgerWords.t('activeFilterChips.to'); }, get minAmount() { return ledgerWords.t('activeFilterChips.minimumAmount'); }, get maxAmount() { return ledgerWords.t('activeFilterChips.maximumAmount'); }, get category() { return ledgerWords.t('accountantQueueView.category'); }, get account() { return ledgerWords.t('activeFilterChips.account'); }, get project() { return ledgerWords.t('activeFilterChips.project'); }, get status() { return ledgerWords.t('activeFilterChips.status'); }, get type() { return ledgerWords.t('activeFilterChips.type'); }, get selectedCategories() { return ledgerWords.t('activeFilterChips.account'); }, get selectedProjects() { return ledgerWords.t('activeFilterChips.project'); }, get selectedStatuses() { return ledgerWords.t('activeFilterChips.status'); }, get selectedTypes() { return ledgerWords.t('activeFilterChips.type'); }, get selectedClasses() { return ledgerWords.t('activeFilterChips.class'); }, get selectedLocations() { return ledgerWords.t('activeFilterChips.location'); }, get enteredVia() { return ledgerWords.t('activeFilterChips.howWasEntered'); }, get includeSimulations() { return ledgerWords.t('activeFilterChips.includeSimulations'); } };
const accountFilters: Array<keyof FilterCriteria> = ['account', 'category', 'selectedCategories'];
const labelOf: Partial<Record<keyof FilterCriteria, 'project' | 'class' | 'location'>> = { project: 'project', selectedProjects: 'project', selectedClasses: 'class', selectedLocations: 'location' };
export function ActiveFilterChips({ filters, search, onFilters, onSearch }: { filters: FilterCriteria | null; search: string; onFilters: (filters: FilterCriteria) => void; onSearch: (search: string) => void }) {
  const t = useArea(ledgerWords);
  const { wayText } = useEntryOriginText();
  const accounts = useLedgerStore(s => s.accounts);
  const labels = useEntryLabels();
  const said = (key: keyof FilterCriteria, item: unknown) => item === true ? 'On' : key === 'enteredVia' ? wayText(item as EntryOriginFilterValue)
    : key === 'status' || key === 'selectedStatuses' ? stateWord(String(item ?? ''))
    : labelOf[key] ? (item ? labels[labelOf[key]!].title(String(item)) : t('transactionGridBody.unassigned'))
    : (accountFilters.includes(key) && accounts?.find(account => account.id === item)?.name) || String(item);
  const chips = (Object.keys(filters || {}) as (keyof FilterCriteria)[]).flatMap(key => {
    const value = filters?.[key];
    if (value === undefined || value === null || value === '' || value === false) return [];
    const values = Array.isArray(value) ? [...new Set(value)] : [value];
    return values.map(item => ({ id: JSON.stringify([key, item]), label: `${LABELS[key]}: ${said(key, item)}`, remove: () => {
      const next = { ...filters };
      if (Array.isArray(value)) {
        const remaining = value.filter(entry => entry !== item);
        if (remaining.length) Object.assign(next, { [key]: remaining }); else delete next[key];
      } else delete next[key];
      onFilters(next);
    } }));
  });
  if (search) chips.unshift({ id: 'local-search', label: t('activeFilterChips.listSearch', { search }), remove: () => onSearch('') });
  if (!chips.length) return null;
  return <section aria-label={t('activeFilterChips.activeFilters')} className="flex flex-wrap items-center gap-2 px-4 py-1.5 border-b border-[var(--line)]">
    <span className="text-xs font-semibold text-[var(--muted)]">{t('activeFilterChips.filters')}</span>
    {chips.map(chip => <button type="button" key={chip.id} aria-label={t('activeFilterChips.removeFilter', { label: chip.label })} onClick={chip.remove} className="min-h-11 md:min-h-7 rounded-full border border-[var(--line)] bg-[var(--ink)] px-3 text-sm md:text-xs">{chip.label} <span aria-hidden="true">×</span></button>)}
    <button type="button" onClick={() => { onSearch(''); onFilters({}); }} className="min-h-11 md:min-h-7 px-2 text-sm md:text-xs underline">{t('activeFilterChips.clearAll')}</button>
  </section>;
}
