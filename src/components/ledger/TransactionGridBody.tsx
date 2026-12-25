import { TransactionTotalsRow } from './TransactionTotalsRow';
import { useDialog } from '../../hooks/useDialog';


import { Search, Sparkles, Filter, TrendingUp, ArrowUpRight, ArrowDownRight, TrendingDown } from 'lucide-react';

import React, { useEffect, useRef } from 'react';
import { TransactionColumnGrid } from './TransactionColumnGrid';
import { TransactionGridKeyboardRegion } from './TransactionGridKeyboardRegion';
import { gridMinWidth } from '../../lib/transactionColumns';

import { cn, formatCurrency, parseAmountToCents } from '../../lib/utils';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { currencySign } from '../../lib/currencySign';
import { amountFilterValueFromMinorUnits, amountFilterValueToMinorUnits } from '../../lib/TransactionQueryEngine';

import { FixedSizeList as List } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';

import PivotView from '../transactions/PivotView';

import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';

import { VirtualRow } from './TransactionGridShared';
import type { TransactionGridModel } from './TransactionGrid';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useCurrentRole } from '../../hooks/useCurrentRole';
const FILTER_TRIGGER_CLASS = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg transition-all";
const FILTER_POPOVER_CLASS = "absolute top-full z-[100] mt-1 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 normal-case font-medium shadow-2xl";
const FILTER_OPTION_CLASS = "flex min-h-11 items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors";
const FILTER_CHECKBOX_CLASS = "w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]";

function FilterPopover({ id, title, open, onClose, width = 'w-64', align = 'start', cursorDefault = true, children }: {
  id: string; title: string; open: boolean; onClose: () => void; width?: string; align?: 'start' | 'end'; cursorDefault?: boolean; children: React.ReactNode;
}) {
  const { dialogProps, titleId } = useDialog(onClose, open);
  if (!open) return null;
  return (
    <div {...dialogProps} id={id} className={cn(FILTER_POPOVER_CLASS, align === 'end' ? 'end-0' : 'start-0', width, cursorDefault && 'text-[var(--text)] cursor-default')}>
      <p id={titleId} className="mb-3 text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{title}</p>
      {children}
    </div>
  );
}

function FilterTrigger({ id, label, expanded, onToggle, className }: {
  id: string; label: string; expanded: boolean; onToggle: () => void; className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-controls={id}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      className={cn(FILTER_TRIGGER_CLASS, className)}
    >
      <Filter aria-hidden="true" size={10} />
    </button>
  );
}

function FilterOption({ id, ariaLabel, checked, onChange, children }: {
  id: string; ariaLabel: string; checked?: boolean; onChange: () => void; children: React.ReactNode;
}) {
  return (
    <label htmlFor={id} className={FILTER_OPTION_CLASS}>
      <input id={id} aria-label={ariaLabel} type="checkbox" checked={checked} onChange={onChange} className={FILTER_CHECKBOX_CLASS} />
      <span className="text-sm text-[var(--text)] truncate">{children}</span>
    </label>
  );
}

function SortButton({ field, sortConfig, onSort, className, children }: {
  field: string; sortConfig: TransactionGridModel['sortConfig']; onSort: (field: string) => void; className?: string; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={() => onSort(field)} className={cn("flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2", className)}>
      {children} {sortConfig?.key === field && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
    </button>
  );
}
export function TransactionGridBody({ model }: { model: TransactionGridModel }) {
 const words = useArea(ledgerWords);
 const canWrite = useCurrentRole() !== 'viewer';
  const bookCurrency = useBookCurrency();
 const incomplete = useLedgerStore(state => state.isDataTruncated);
 const baseCurrency = useLedgerStore(state => state.baseCurrency);
 const { naturalColumnOrder, columnOrder, stats, formId, filterCriteria, onFilterApplied, searchTerm, setSearchTerm, viewMode, selectedIds, setSelectedIds, sortConfig, handleSort, transactionsWithBalance, totalBalancedSum, selectedMetricsResult, activeFilterColumn, setActiveFilterColumn, columnSearchTerms, setColumnSearchTerms, show, columnFilterValues, toggleColumnFilter, pivotData, isMobileGrid, isTabletGrid, rowHeight, gridCols, itemData, itemKey, navigationFields, gridAnnouncement, onGridFocusChange, onGridEdit, focusedCell, editingCell } = model;
 // an empty list says why it is empty, once the entries are here
 const loaded = useDataNeedsStore(state => state.loaded.transactions);
 const nothingToShow = loaded && transactionsWithBalance.length === 0;
 const filtered = Boolean(searchTerm.trim()) || Object.values(filterCriteria || {}).some(value => Array.isArray(value) ? value.length > 0 : Boolean(value));
 // the highlight is logical (the list draws only the rows on screen): scroll it into view
 const listRef = useRef<List>(null);
 const focusedIndex = focusedCell?.index ?? -1;
 // also when Enter starts an edit: the row may have been scrolled away, and its editor only exists while it is drawn
 const editingId = editingCell?.id;
 useEffect(() => {
   if (focusedIndex < 0) return;
   listRef.current?.scrollToItem(focusedIndex, 'smart');
 }, [focusedIndex, editingId, viewMode]);
 return (<div className="flex-1 min-h-0 overflow-x-auto overflow-y-auto relative bg-[var(--surface)]" dir="auto">
        {viewMode === 'grid' ? (
          <TransactionGridKeyboardRegion
            className="min-w-0"
            rows={transactionsWithBalance}
            fields={navigationFields}
            focus={focusedCell}
            inactive={Boolean(editingCell)}
            announcement={gridAnnouncement}
            onFocusChange={onGridFocusChange}
            onEdit={onGridEdit}
          >
          <div className="h-full flex flex-col" style={{ minWidth: gridMinWidth(gridCols) }}>
            <TransactionColumnGrid naturalOrder={naturalColumnOrder} order={columnOrder} data-testid="tx-header" className="grid sticky top-0 bg-[var(--contrast-bg)] text-[var(--contrast-fg)]/75 z-20" style={{ gridTemplateColumns: gridCols }}>
              <div className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-center">
                {canWrite && <input type="checkbox" aria-label={words('transactionGridBody.selectAllTransactions')} checked={selectedIds.size === transactionsWithBalance.length && transactionsWithBalance.length > 0} onChange={(e) => setSelectedIds(e.target.checked ? new Set(transactionsWithBalance.map(t => t.id)) : new Set())} className="w-4 h-4 rounded border-white/20 bg-transparent accent-emerald-500" />}
              </div>
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
              >
                <SortButton field="date" sortConfig={sortConfig} onSort={handleSort}>{words('accountantQueueView.date')}</SortButton>
                <FilterTrigger
                  id={`${formId}-filter-date`}
                  label={words('transactionGridBody.filterDate')}
                  expanded={activeFilterColumn === 'date'}
                  onToggle={() => setActiveFilterColumn(activeFilterColumn === 'date' ? null : 'date')}
                  className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--elevated)]", (filterCriteria?.startDate || filterCriteria?.endDate) && "opacity-100 text-[var(--brass-text)]")}
                />
                                <FilterPopover id={`${formId}-filter-date`} title={words('transactionGridBody.dateSelection')} open={activeFilterColumn === 'date'} onClose={() => setActiveFilterColumn(null)}>
                    <div className="space-y-4">
                       <button
                         onClick={() => { setSearchTerm('today'); setActiveFilterColumn(null); }}
                         className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         {words('transactionGridBody.today')}
                       </button>
                       <button
                         onClick={() => { setSearchTerm('last month'); setActiveFilterColumn(null); }}
                         className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         {words('transactionGridBody.lastMonth')}
                       </button>
                       <button
                         onClick={() => { setSearchTerm('this year'); setActiveFilterColumn(null); }}
                         className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         {words('transactionGridBody.year')}
                       </button>
                       <div className="pt-2 border-t border-[var(--line)]">
                         <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-2">{words('transactionGridBody.customRange')}</p>
                         <div className="grid grid-cols-2 gap-2">
                           <input
                             aria-label={words('transactionGridBody.filterStartDate')}
                             type="date"
                             className="input-field text-xs"
                             onChange={(e) => onFilterApplied({ ...filterCriteria, startDate: e.target.value })}
                           />
                           <input
                             aria-label={words('transactionGridBody.filterEndDate')}
                             type="date"
                             className="input-field text-xs"
                             onChange={(e) => onFilterApplied({ ...filterCriteria, endDate: e.target.value })}
                           />
                         </div>
                       </div>
                     </div>
                 </FilterPopover>
              </div>
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
              >
                <SortButton field="description" sortConfig={sortConfig} onSort={handleSort}>{words('journalEntryModal.description')}</SortButton>
                <FilterTrigger
                  id={`${formId}-filter-description`}
                  label={words('transactionGridBody.filterDescription')}
                  expanded={activeFilterColumn === 'description'}
                  onToggle={() => setActiveFilterColumn(activeFilterColumn === 'description' ? null : 'description')}
                  className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10"
                />
                <FilterPopover id={`${formId}-filter-description`} title={words('transactionGridBody.textFilters')} open={activeFilterColumn === 'description'} onClose={() => setActiveFilterColumn(null)}>
                    <div className="space-y-1">
                       <button onClick={() => { setSearchTerm('starts with '); setActiveFilterColumn(null); }} className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm">{words('transactionGridBody.starts')}</button>
                       <button onClick={() => { setSearchTerm('ends with '); setActiveFilterColumn(null); }} className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm">{words('transactionGridBody.ends')}</button>
                       <button onClick={() => { setSearchTerm('contains '); setActiveFilterColumn(null); }} className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm">{words('transactionGridBody.contains')}</button>
                    </div>
                </FilterPopover>
              </div>
              {!isMobileGrid && show('category') && (
                <div
                  className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
                >
                  <SortButton field="category" sortConfig={sortConfig} onSort={handleSort}>{words('accountantQueueView.category')}</SortButton>
                  <FilterTrigger
                    id={`${formId}-filter-category`}
                    label={words('transactionGridBody.filterCategory')}
                    expanded={activeFilterColumn === 'category'}
                    onToggle={() => setActiveFilterColumn(activeFilterColumn === 'category' ? null : 'category')}
                    className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10", ((filterCriteria?.selectedCategories?.length ?? 0) > 0) && "opacity-100 text-[var(--pos)]")}
                  />
                  <FilterPopover id={`${formId}-filter-category`} title={words('transactionGridBody.filterCategory2')} open={activeFilterColumn === 'category'} onClose={() => setActiveFilterColumn(null)}>
                      <div className="mb-3 relative group/lsearch">
                        <Search aria-hidden="true" className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/lsearch:text-[var(--brass-text)] transition-colors" size={12} />
                        <input
                          type="text"
                          aria-label={words('transactionGridBody.searchCategoryFilters')}
                          placeholder={words('transactionGridBody.searchCategories')}
                          className="input-field w-full ps-8 pe-3 text-xs"
                          value={columnSearchTerms.category || ''}
                          onChange={(e) => setColumnSearchTerms(prev => ({ ...prev, category: e.target.value }))}
                        />
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {columnFilterValues.category
                          .filter(val => !columnSearchTerms.category || (val || '').toLowerCase().includes(columnSearchTerms.category.toLowerCase()))
                          .map(val => (
                          <FilterOption key={val} id={`${formId}-category-${encodeURIComponent(val)}`} ariaLabel={words('transactionGridBody.categoryFilter', { val: val || words('transactionGridBody.unassigned') })} checked={filterCriteria?.selectedCategories?.includes(val)} onChange={() => toggleColumnFilter('category', val)}>{val}</FilterOption>
                        ))}
                      </div>
                      <div className="mt-4 pt-3 border-t border-[var(--line)] flex justify-between">
                         <button
                           onClick={() => onFilterApplied({ ...filterCriteria, selectedCategories: [] })}
                           className="min-h-11 text-xs font-bold text-[var(--muted)] hover:text-[var(--text)] uppercase tracking-wider"
                         >
                           {words('transactionGridBody.reset')}
                         </button>
                         <button
                           onClick={() => setActiveFilterColumn(null)}
                           className="min-h-11 text-xs font-bold text-[var(--brass-text)] uppercase tracking-wider"
                         >
                           {words('transactionGridBody.apply')}
                         </button>
                      </div>
                    </FilterPopover>
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('project') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
                >
                  <SortButton field="project" sortConfig={sortConfig} onSort={handleSort}>{words('activeFilterChips.project')}</SortButton>
                  <FilterTrigger
                    id={`${formId}-filter-project`}
                    label={words('transactionGridBody.filterProject')}
                    expanded={activeFilterColumn === 'project'}
                    onToggle={() => setActiveFilterColumn(activeFilterColumn === 'project' ? null : 'project')}
                    className={cn("absolute end-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10", ((filterCriteria?.selectedProjects?.length ?? 0) > 0) && "md:opacity-100 text-[var(--pos)]")}
                  />
                  <FilterPopover id={`${formId}-filter-project`} title={words('transactionGridBody.filterProjects')} open={activeFilterColumn === 'project'} onClose={() => setActiveFilterColumn(null)}>
                      <div className="mb-3 relative group/psearch">
                        <Search aria-hidden="true" className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/psearch:text-[var(--brass-text)] transition-colors" size={12} />
                        <input
                          type="text"
                          aria-label={words('transactionGridBody.searchProjectFilters')}
                          placeholder={words('transactionGridBody.searchEntities')}
                          className="input-field w-full ps-8 pe-3 text-xs"
                          value={columnSearchTerms.project || ''}
                          onChange={(e) => setColumnSearchTerms(prev => ({ ...prev, project: e.target.value }))}
                        />
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {columnFilterValues.project
                          .filter(val => !columnSearchTerms.project || (val || '').toLowerCase().includes(columnSearchTerms.project.toLowerCase()))
                          .map(val => (
                          <FilterOption key={val} id={`${formId}-project-${encodeURIComponent(val)}`} ariaLabel={words('transactionGridBody.projectFilter', { val: val || words('transactionGridBody.unassigned') })} checked={filterCriteria?.selectedProjects?.includes(val)} onChange={() => toggleColumnFilter('project', val)}>{val}</FilterOption>
                        ))}
                      </div>
                    </FilterPopover>
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('class') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-between gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <SortButton field="class" sortConfig={sortConfig} onSort={handleSort}><div className="flex items-center gap-2">{words('activeFilterChips.class')}</div></SortButton>
                  <FilterTrigger
                    id={`${formId}-filter-class`}
                    label={words('transactionGridBody.filterClass')}
                    expanded={activeFilterColumn === 'class'}
                    onToggle={() => setActiveFilterColumn(activeFilterColumn === 'class' ? null : 'class')}
                    className={cn("absolute end-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10", (filterCriteria?.selectedClasses?.length || 0) > 0 && "md:opacity-100 text-[var(--pos)]")}
                  />
                  <FilterPopover id={`${formId}-filter-class`} title={words('transactionGridBody.filterClass2')} open={activeFilterColumn === 'class'} onClose={() => setActiveFilterColumn(null)}>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {useLedgerStore.getState().classes?.map(val => (
                          <FilterOption key={val} id={`${formId}-class-${encodeURIComponent(val)}`} ariaLabel={words('transactionGridBody.classFilter', { val: val || words('transactionGridBody.unassigned') })} checked={filterCriteria?.selectedClasses?.includes(val)} onChange={() => toggleColumnFilter('class', val)}>{val}</FilterOption>
                        ))}
                      </div>
                    </FilterPopover>
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('location') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-between gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <SortButton field="location" sortConfig={sortConfig} onSort={handleSort}><div className="flex items-center gap-2">{words('activeFilterChips.location')}</div></SortButton>
                  <FilterTrigger
                    id={`${formId}-filter-location`}
                    label={words('transactionGridBody.filterLocation')}
                    expanded={activeFilterColumn === 'location'}
                    onToggle={() => setActiveFilterColumn(activeFilterColumn === 'location' ? null : 'location')}
                    className={cn("absolute end-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10", (filterCriteria?.selectedLocations?.length || 0) > 0 && "md:opacity-100 text-[var(--pos)]")}
                  />
                  <FilterPopover id={`${formId}-filter-location`} title={words('transactionGridBody.filterLocation2')} open={activeFilterColumn === 'location'} onClose={() => setActiveFilterColumn(null)}>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {useLedgerStore.getState().locations?.map(val => (
                          <FilterOption key={val} id={`${formId}-location-${encodeURIComponent(val)}`} ariaLabel={words('transactionGridBody.locationFilter', { val: val || words('transactionGridBody.unassigned') })} checked={filterCriteria?.selectedLocations?.includes(val)} onChange={() => toggleColumnFilter('location', val)}>{val}</FilterOption>
                        ))}
                      </div>
                    </FilterPopover>
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && model.columnLayout.own?.filter(field => show(field.id)).map(field => (
                <div key={field.id} title={field.label} className="px-3 py-4 border-r border-white/10 font-black text-xs tracking-wide truncate flex items-center">
                  <bdi className="truncate">{field.label}</bdi>
                </div>
              ))}
              {/* one Amount column in every mode: the rows have one amount cell */}{(
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-right flex items-center justify-end gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
              >
                <SortButton field="amount" sortConfig={sortConfig} onSort={handleSort} className="justify-end">{words('accountantQueueView.amount')}</SortButton>
                <FilterTrigger
                  id={`${formId}-filter-amount`}
                  label={words('transactionGridBody.filterAmount')}
                  expanded={activeFilterColumn === 'amount'}
                  onToggle={() => setActiveFilterColumn(activeFilterColumn === 'amount' ? null : 'amount')}
                  className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10", (filterCriteria?.minAmount !== undefined || filterCriteria?.maxAmount !== undefined) && "opacity-100 text-[var(--pos)]")}
                />
                <FilterPopover id={`${formId}-filter-amount`} title={words('transactionGridBody.amountRangeLogic')} open={activeFilterColumn === 'amount'} onClose={() => setActiveFilterColumn(null)} width="w-72" align="end">
                    <div className="space-y-4">
                       <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2">
                             <label htmlFor={`${formId}-min-amount`} className="text-xs font-black uppercase text-[var(--muted)] tracking-wider">{words('transactionGridBody.minValue')}</label>
                             <div className="relative">
                               <span className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)] text-xs italic">{currencySign(baseCurrency)}</span>
                               <input
                                  id={`${formId}-min-amount`}
                                  type="number"
                                  placeholder="0"
                                  className="input-field w-full ps-6 pe-3 text-xs font-mono"
                                  value={filterCriteria?.minAmount !== undefined ? minorToMajor(amountFilterValueToMinorUnits(filterCriteria.minAmount), baseCurrency) : ''}
                                  onChange={(e) => onFilterApplied({ ...filterCriteria, minAmount: e.target.value ? amountFilterValueFromMinorUnits(parseAmountToCents(e.target.value, { currency: baseCurrency }) ?? 0) : undefined })}
                               />
                             </div>
                          </div>
                          <div className="space-y-2">
                             <label htmlFor={`${formId}-max-amount`} className="text-xs font-black uppercase text-[var(--muted)] tracking-wider">{words('transactionGridBody.maxValue')}</label>
                             <div className="relative">
                               <span className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)] text-xs italic">{currencySign(baseCurrency)}</span>
                               <input
                                  id={`${formId}-max-amount`}
                                  type="number"
                                  placeholder="∞"
                                  className="input-field w-full ps-6 pe-3 text-xs font-mono"
                                  value={filterCriteria?.maxAmount !== undefined ? minorToMajor(amountFilterValueToMinorUnits(filterCriteria.maxAmount), baseCurrency) : ''}
                                  onChange={(e) => onFilterApplied({ ...filterCriteria, maxAmount: e.target.value ? amountFilterValueFromMinorUnits(parseAmountToCents(e.target.value, { currency: baseCurrency }) ?? 0) : undefined })}
                               />
                             </div>
                          </div>
                       </div>

                       <div className="pt-4 border-t border-[var(--line)] space-y-2">
                          <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-2">{words('transactionGridBody.statisticalSegments')}</p>
                          <div className="grid grid-cols-1 gap-1">
                             <button onClick={() => { setSearchTerm('above average'); setActiveFilterColumn(null); }} className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                {words('transactionGridBody.aboveAverage')}
                                <TrendingUp aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--pos)]" />
                             </button>
                             <button onClick={() => { setSearchTerm('top 10 %'); setActiveFilterColumn(null); }} className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                {words('transactionGridBody.top10HighValue')}
                                <Sparkles aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--warn)]" />
                             </button>
                             <button onClick={() => { setSearchTerm('below average'); setActiveFilterColumn(null); }} className="min-h-11 w-full text-start p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                {words('transactionGridBody.belowAverage')}
                                <TrendingDown aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--neg)]" />
                             </button>
                          </div>
                       </div>

                       <div className="flex gap-2 pt-2">
                          <button
                            onClick={() => { onFilterApplied({ ...filterCriteria, minAmount: undefined, maxAmount: undefined }); setActiveFilterColumn(null); }}
                            className="min-h-11 flex-1 py-2.5 bg-[var(--ink)] text-xs font-medium uppercase tracking-wider rounded-lg hover:bg-[var(--neg)]/10 hover:text-[var(--neg)] transition-all"
                          >
                            {words('transactionGridBody.reset')}
                          </button>
                          <button
                            onClick={() => setActiveFilterColumn(null)}
                            className="min-h-11 flex-1 py-2.5 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] text-xs font-medium uppercase tracking-wider rounded-lg hover:brightness-95 transition-all"
                          >
                            {words('transactionGridBody.apply')}
                          </button>
                       </div>
                    </div>
                  </FilterPopover>
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('balance') && (
                <div className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-right">{words('transactionGridBody.balance')}</div>
              )}
              {!isMobileGrid && show('status') && (
                <div
                  className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-center flex items-center justify-center gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <SortButton field="status" sortConfig={sortConfig} onSort={handleSort} className="justify-center">{words('activeFilterChips.status')}</SortButton>
                  <FilterTrigger
                    id={`${formId}-filter-status`}
                    label={words('transactionGridBody.filterStatus')}
                    expanded={activeFilterColumn === 'status'}
                    onToggle={() => setActiveFilterColumn(activeFilterColumn === 'status' ? null : 'status')}
                    className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10", ((filterCriteria?.selectedStatuses?.length ?? 0) > 0) && "opacity-100 text-[var(--pos)]")}
                  />
                  <FilterPopover id={`${formId}-filter-status`} title={words('transactionGridBody.filterType')} open={activeFilterColumn === 'status'} onClose={() => setActiveFilterColumn(null)} width="w-48" align="end" cursorDefault={false}>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {(['Active', 'Pending', 'Void', 'Reconciled'] as const).map(val => (
                          <FilterOption key={val} id={`${formId}-status-${encodeURIComponent(val)}`} ariaLabel={words('transactionGridBody.statusFilter', { val: words(`transactionGridBody.status.${val}`) })} checked={filterCriteria?.selectedStatuses?.includes(val)} onChange={() => toggleColumnFilter('status', val)}>{words(`transactionGridBody.status.${val}`)}</FilterOption>
                        ))}
                      </div>
                    </FilterPopover>
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && (
                <div className="px-2 flex items-center justify-end">
                  <span className="sr-only">{words('chartOfAccountsView.actions')}</span>
                </div>
              )}
            </TransactionColumnGrid>
            {(totalBalancedSum !== 0 || selectedIds.size > 0) && (
            <div className="px-4 py-1 bg-[var(--contrast-bg)] border-t border-white/5 flex flex-col md:flex-row md:items-center min-h-0 justify-between text-[var(--contrast-fg)]/60 overflow-hidden relative gap-4">
              <div className="absolute inset-0 technical-grid opacity-[0.03] pointer-events-none" />
              <div className="flex flex-wrap items-center gap-4 lg:gap-6 relative z-10 w-full overflow-x-auto no-scrollbar ">
                 <div className="flex items-baseline gap-2 whitespace-nowrap">
                   <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">{words('transactionGridBody.entries')}</p>
                   <p className="text-sm font-bold text-[var(--contrast-fg)]/80">{transactionsWithBalance.length}</p>
                 </div>
                 <div className="hidden sm:block w-px h-4 bg-[var(--surface)]/10" />
                 <div className="flex items-baseline gap-2 whitespace-nowrap">
                   <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">{words('transactionGridBody.outBalance')}</p>
                   <p className={cn(
                     "text-sm font-bold font-mono tracking-tighter",
                     totalBalancedSum === 0
                       ? "text-[var(--pos)]"
                       : "text-[var(--neg)]"
                   , "tabular-nums")}>
                     {formatCurrency(totalBalancedSum, bookCurrency)}
                   </p>
                 </div>
                 {selectedIds.size > 0 && (
                   <>
                     <div className="hidden sm:block w-px h-4 bg-[var(--surface)]/10" />
                     <div className="flex items-center gap-4 lg:gap-6">
                        <div className="flex items-baseline gap-2 text-[var(--pos)] whitespace-nowrap">
                          <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">{words('transactionGridBody.sum', { count: selectedIds.size })}</p>
                          <p className="text-sm font-bold font-mono tracking-tighter tabular-nums">
                            {formatCurrency(selectedMetricsResult.sum, bookCurrency)}
                          </p>
                        </div>
                        <div className="flex items-baseline gap-2 text-[var(--contrast-fg)]/60 whitespace-nowrap">
                          <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">{words('transactionGridBody.average')}</p>
                          <p className="text-sm font-bold font-mono tracking-tighter uppercase tabular-nums">
                            {formatCurrency(selectedMetricsResult.mean, bookCurrency)}
                          </p>
                        </div>
                     </div>
                   </>
                 )}
              </div>
              <div className="flex items-center gap-4 relative z-10">
                 <div className="flex items-center gap-3">
                    <div className={cn(
                      "w-2 h-2 rounded-full",
                      totalBalancedSum === 0
                        ? "bg-[var(--pos)] shadow-[0_0_10px_var(--muted)]"
                        : "bg-[var(--neg)] animate-pulse shadow-[0_0_10px_var(--muted)]"
                    )} />
                    <span className="text-xs font-black uppercase tracking-[0.3em] text-[var(--contrast-fg)]/80">
                      {totalBalancedSum === 0 ? words('transactionGridBody.balanced') : words('transactionGridBody.notBalanced')}
                    </span>
                 </div>
              </div>
            </div>
            )}
            {/* the list takes the rest of the window and scrolls itself; a small floor keeps a few rows on short screens */}
            <div className="flex-1 min-h-[10rem]">
              {nothingToShow ? (
                <div role="status" className="p-8 text-center">
                  <p className="text-sm font-semibold text-[var(--text)]">{words(filtered ? 'transactionGridBody.nothingMatches' : 'transactionGridBody.noEntriesYet')}</p>
                  {filtered && <button type="button" onClick={() => { setSearchTerm(''); onFilterApplied({}); }} className="btn-tonal mt-3 min-h-11 px-4 text-xs font-bold">{words('transactionGridBody.clearSearchAndFilters')}</button>}
                </div>
              ) : <AutoSizer>
                {({ height, width }: { height: number; width: number }) => (
                  <List
                    ref={listRef}
                    height={height}
                    itemCount={transactionsWithBalance.length}
                    itemSize={rowHeight}
                    itemData={itemData}
                    itemKey={itemKey}
                    width={width}
                    className="custom-scrollbar"
                  >
                    {VirtualRow}
                  </List>
                )}
              </AutoSizer>}
            </div>
            <TransactionTotalsRow inflowCents={stats.inflowCents} outflowCents={stats.outflowCents} count={stats.count} incomplete={incomplete} />
          </div>
          </TransactionGridKeyboardRegion>
        ) : (
          <PivotView pivotData={pivotData} formatCurrency={formatCurrency} />
        )}
      </div>);
}
