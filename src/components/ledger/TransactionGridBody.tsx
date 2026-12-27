import { TransactionTotalsRow } from './TransactionTotalsRow';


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
import { ColumnChoices } from '../../areas/reports/ui/ColumnChoices';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useDialog } from '../../hooks/useDialog';
function ColumnFilterDialog({ id, title, onClose, width = 'w-64', children }: {
  id: string; title: string; onClose: () => void; width?: string; children: React.ReactNode;
}) {
  const { dialogProps, titleId } = useDialog<HTMLDivElement>(onClose, true);
  return (
    <div {...dialogProps} id={id} className={cn("absolute top-full start-0 z-[100] mt-1 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 font-medium normal-case text-[var(--text)] shadow-lg cursor-default", width)}>
      <h2 id={titleId} className="mb-3 text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{title}</h2>
      {children}
    </div>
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
 const filterPanelId = (column: string) => `${formId}-${column}-filter`;
 const filterTrigger = (column: string) => ({
   'aria-haspopup': 'dialog' as const,
   'aria-expanded': activeFilterColumn === column,
   'aria-controls': filterPanelId(column),
 });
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
                <button type="button" onClick={() => handleSort('date')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  {words('accountantQueueView.date')} {sortConfig?.key === 'date' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                </button>
                <button
                  type="button"
                  aria-label={words('transactionGridBody.filterDate')}
                  {...filterTrigger('date')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'date' ? null : 'date'); }}
                  className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--elevated)] rounded transition-all", (filterCriteria?.startDate || filterCriteria?.endDate) && "opacity-100 text-[var(--brass-text)]")}
                >
                  <Filter aria-hidden="true" size={10} />
                </button>
                {activeFilterColumn === 'date' && (
                  <ColumnFilterDialog id={filterPanelId('date')} title={words('transactionGridBody.dateSelection')} onClose={() => setActiveFilterColumn(null)}>
                    <div className="space-y-4">
                       <button
                         onClick={() => { setSearchTerm('today'); setActiveFilterColumn(null); }}
                         className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         {words('transactionGridBody.today')}
                       </button>
                       <button
                         onClick={() => { setSearchTerm('last month'); setActiveFilterColumn(null); }}
                         className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         {words('transactionGridBody.lastMonth')}
                       </button>
                       <button
                         onClick={() => { setSearchTerm('this year'); setActiveFilterColumn(null); }}
                         className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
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
                  </ColumnFilterDialog>
                )}
              </div>
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
              >
                <button type="button" onClick={() => handleSort('description')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  {words('journalEntryModal.description')} {sortConfig?.key === 'description' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                </button>
                <button
                  type="button"
                  aria-label={words('transactionGridBody.filterDescription')}
                  {...filterTrigger('description')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'description' ? null : 'description'); }}
                  className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all"
                >
                  <Filter aria-hidden="true" size={10} />
                </button>
                {activeFilterColumn === 'description' && (
                  <ColumnFilterDialog id={filterPanelId('description')} title={words('transactionGridBody.textFilters')} onClose={() => setActiveFilterColumn(null)}>
                    <div className="space-y-1">
                       <button onClick={() => { setSearchTerm('starts with '); setActiveFilterColumn(null); }} className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm">{words('transactionGridBody.starts')}</button>
                       <button onClick={() => { setSearchTerm('ends with '); setActiveFilterColumn(null); }} className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm">{words('transactionGridBody.ends')}</button>
                       <button onClick={() => { setSearchTerm('contains '); setActiveFilterColumn(null); }} className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-sm">{words('transactionGridBody.contains')}</button>
                    </div>
                  </ColumnFilterDialog>
                )}
              </div>
              {!isMobileGrid && show('category') && (
                <div
                  className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
                >
                  <button type="button" onClick={() => handleSort('category')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    {words('accountantQueueView.category')} {sortConfig?.key === 'category' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                  </button>
                  <button
                    type="button"
                    aria-label={words('transactionGridBody.filterCategory')}
                    {...filterTrigger('category')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'category' ? null : 'category'); }}
                    className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", ((filterCriteria?.selectedCategories?.length ?? 0) > 0) && "opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'category' && (
                    <ColumnFilterDialog id={filterPanelId('category')} title={words('transactionGridBody.filterCategory2')} onClose={() => setActiveFilterColumn(null)}>
                      <div className="mb-3 relative group/lsearch">
                        <Search aria-hidden="true" className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/lsearch:text-[var(--brass-text)] transition-colors" size={12} />
                        <input
                          type="text"
                          aria-label={words('transactionGridBody.searchCategoryFilters')}
                          placeholder={words('transactionGridBody.searchCategories')}
                          className="input-field w-full ps-8 pe-3 py-1.5 text-xs"
                          value={columnSearchTerms.category || ''}
                          onChange={(e) => setColumnSearchTerms(prev => ({ ...prev, category: e.target.value }))}
                        />
                      </div>
                      <ColumnChoices id={`${formId}-category`} choices={columnFilterValues.category} chosen={filterCriteria?.selectedCategories} search={columnSearchTerms.category}
                        nameless={words('transactionGridBody.unassigned')} label={val => words('transactionGridBody.categoryFilter', { val })} onToggle={val => toggleColumnFilter('category', val)} />
                      <div className="mt-4 pt-3 border-t border-[var(--line)] flex justify-between">
                         <button
                           onClick={() => onFilterApplied({ ...filterCriteria, selectedCategories: [] })}
                           className="btn-quiet min-h-11 px-3 text-xs font-bold uppercase tracking-wider"
                         >
                           {words('transactionGridBody.reset')}
                         </button>
                         <button
                           onClick={() => setActiveFilterColumn(null)}
                           className="btn-tonal min-h-11 px-3 text-xs font-bold uppercase tracking-wider"
                         >
                           {words('transactionGridBody.apply')}
                         </button>
                      </div>
                    </ColumnFilterDialog>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('project') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
                >
                  <button type="button" onClick={() => handleSort('project')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    {words('activeFilterChips.project')} {sortConfig?.key === 'project' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                  </button>
                  <button
                    type="button"
                    aria-label={words('transactionGridBody.filterProject')}
                    {...filterTrigger('project')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'project' ? null : 'project'); }}
                    className={cn("absolute right-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", ((filterCriteria?.selectedProjects?.length ?? 0) > 0) && "md:opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'project' && (
                    <ColumnFilterDialog id={filterPanelId('project')} title={words('transactionGridBody.filterProjects')} onClose={() => setActiveFilterColumn(null)}>
                      <div className="mb-3 relative group/psearch">
                        <Search aria-hidden="true" className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/psearch:text-[var(--brass-text)] transition-colors" size={12} />
                        <input
                          type="text"
                          aria-label={words('transactionGridBody.searchProjectFilters')}
                          placeholder={words('transactionGridBody.searchEntities')}
                          className="input-field w-full ps-8 pe-3 py-1.5 text-xs"
                          value={columnSearchTerms.project || ''}
                          onChange={(e) => setColumnSearchTerms(prev => ({ ...prev, project: e.target.value }))}
                        />
                      </div>
                      <ColumnChoices id={`${formId}-project`} choices={columnFilterValues.project} chosen={filterCriteria?.selectedProjects} search={columnSearchTerms.project}
                        nameless={words('transactionGridBody.unassigned')} label={val => words('transactionGridBody.projectFilter', { val })} onToggle={val => toggleColumnFilter('project', val)} />
                    </ColumnFilterDialog>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('class') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-between gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <button type="button" onClick={() => handleSort('class')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    <div className="flex items-center gap-2">{words('activeFilterChips.class')} {sortConfig?.key === 'class' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}</div>
                  </button>
                  <button
                    type="button"
                    aria-label={words('transactionGridBody.filterClass')}
                    {...filterTrigger('class')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'class' ? null : 'class'); }}
                    className={cn("absolute right-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", (filterCriteria?.selectedClasses?.length || 0) > 0 && "md:opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'class' && (
                    <ColumnFilterDialog id={filterPanelId('class')} title={words('transactionGridBody.filterClass2')} onClose={() => setActiveFilterColumn(null)}>
                      <ColumnChoices id={`${formId}-class`} choices={columnFilterValues.class} chosen={filterCriteria?.selectedClasses}
                        nameless={words('transactionGridBody.unassigned')} label={val => words('transactionGridBody.classFilter', { val })} onToggle={val => toggleColumnFilter('class', val)} />
                    </ColumnFilterDialog>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('location') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-between gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <button type="button" onClick={() => handleSort('location')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    <div className="flex items-center gap-2">{words('activeFilterChips.location')} {sortConfig?.key === 'location' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}</div>
                  </button>
                  <button
                    type="button"
                    aria-label={words('transactionGridBody.filterLocation')}
                    {...filterTrigger('location')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'location' ? null : 'location'); }}
                    className={cn("absolute right-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", (filterCriteria?.selectedLocations?.length || 0) > 0 && "md:opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'location' && (
                    <ColumnFilterDialog id={filterPanelId('location')} title={words('transactionGridBody.filterLocation2')} onClose={() => setActiveFilterColumn(null)}>
                      <ColumnChoices id={`${formId}-location`} choices={columnFilterValues.location} chosen={filterCriteria?.selectedLocations}
                        nameless={words('transactionGridBody.unassigned')} label={val => words('transactionGridBody.locationFilter', { val })} onToggle={val => toggleColumnFilter('location', val)} />
                    </ColumnFilterDialog>
                  )}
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
                <button type="button" onClick={() => handleSort('amount')} className="flex justify-end flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  {words('accountantQueueView.amount')} {sortConfig?.key === 'amount' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                </button>
                <button
                  type="button"
                  aria-label={words('transactionGridBody.filterAmount')}
                  {...filterTrigger('amount')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'amount' ? null : 'amount'); }}
                  className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", (filterCriteria?.minAmount !== undefined || filterCriteria?.maxAmount !== undefined) && "opacity-100 text-[var(--pos)]")}
                >
                  <Filter aria-hidden="true" size={10} />
                </button>
                {activeFilterColumn === 'amount' && (
                  <ColumnFilterDialog id={filterPanelId('amount')} title={words('transactionGridBody.amountRangeLogic')} onClose={() => setActiveFilterColumn(null)} width="w-72">
                    <div className="space-y-5">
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
                             <button onClick={() => { setSearchTerm('above average'); setActiveFilterColumn(null); }} className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                {words('transactionGridBody.aboveAverage')}
                                <TrendingUp aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--pos)]" />
                             </button>
                             <button onClick={() => { setSearchTerm('top 10 %'); setActiveFilterColumn(null); }} className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                {words('transactionGridBody.top10HighValue')}
                                <Sparkles aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--warn)]" />
                             </button>
                             <button onClick={() => { setSearchTerm('below average'); setActiveFilterColumn(null); }} className="w-full min-h-11 text-start p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                {words('transactionGridBody.belowAverage')}
                                <TrendingDown aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--neg)]" />
                             </button>
                          </div>
                       </div>

                       <div className="flex gap-2 pt-2">
                          <button
                            onClick={() => { onFilterApplied({ ...filterCriteria, minAmount: undefined, maxAmount: undefined }); setActiveFilterColumn(null); }}
                            className="btn-tonal flex-1 min-h-11 px-3 text-xs uppercase tracking-wider"
                          >
                            {words('transactionGridBody.reset')}
                          </button>
                          <button
                            onClick={() => setActiveFilterColumn(null)}
                            className="btn-primary flex-1 min-h-11 px-3 text-xs uppercase tracking-wider"
                          >
                            {words('transactionGridBody.apply')}
                          </button>
                       </div>
                    </div>
                  </ColumnFilterDialog>
                )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('balance') && (
                <div className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-right">{words('transactionGridBody.balance')}</div>
              )}
              {!isMobileGrid && show('status') && (
                <div
                  className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-center flex items-center justify-center gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <button type="button" onClick={() => handleSort('status')} className="flex justify-center flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    {words('activeFilterChips.status')} {sortConfig?.key === 'status' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                  </button>
                  <button
                    type="button"
                    aria-label={words('transactionGridBody.filterStatus')}
                    {...filterTrigger('status')}
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'status' ? null : 'status'); }}
                    className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", ((filterCriteria?.selectedStatuses?.length ?? 0) > 0) && "opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'status' && (
                    <ColumnFilterDialog id={filterPanelId('status')} title={words('transactionGridBody.filterType')} onClose={() => setActiveFilterColumn(null)} width="w-48">
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {(['Active', 'Pending', 'Void', 'Reconciled'] as const).map(val => (
                          <label htmlFor={`${formId}-status-${encodeURIComponent(val)}`} key={val} className="flex min-h-11 items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
                            <input
                              id={`${formId}-status-${encodeURIComponent(val)}`}
                              aria-label={words('transactionGridBody.statusFilter', { val: words(`transactionGridBody.status.${val}`) })}
                              type="checkbox"
                              checked={filterCriteria?.selectedStatuses?.includes(val)}
                              onChange={() => toggleColumnFilter('status', val)}
                              className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]"
                            />
                            <span className="text-sm text-[var(--text)] truncate">{words(`transactionGridBody.status.${val}`)}</span>
                          </label>
                        ))}
                      </div>
                    </ColumnFilterDialog>
                  )}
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
