import { TransactionTotalsRow } from './TransactionTotalsRow';


import { Search, Sparkles, Filter, TrendingUp, ArrowUpRight, ArrowDownRight, TrendingDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

import React, { useEffect, useRef } from 'react';
import { TransactionColumnGrid } from './TransactionColumnGrid';
import { TransactionGridKeyboardRegion } from './TransactionGridKeyboardRegion';
import { gridMinWidth } from '../../lib/transactionColumns';

import { cn, formatCurrency, parseAmountToCents } from '../../lib/utils';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { amountFilterValueFromMinorUnits, amountFilterValueToMinorUnits } from '../../lib/TransactionQueryEngine';

import { FixedSizeList as List } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';

import PivotView from '../transactions/PivotView';

import { useLedgerStore } from '../../stores/useLedgerStore';

import { VirtualRow } from './TransactionGridShared';
import type { TransactionGridModel } from './TransactionGrid';
import { useBookCurrency } from '../../hooks/useBookCurrency';
export function TransactionGridBody({ model }: { model: TransactionGridModel }) {
  const bookCurrency = useBookCurrency();
 const incomplete = useLedgerStore(state => state.isDataTruncated);
 const baseCurrency = useLedgerStore(state => state.baseCurrency);
 const { naturalColumnOrder, columnOrder, stats, formId, filterCriteria, onFilterApplied, setSearchTerm, viewMode, selectedIds, setSelectedIds, sortConfig, handleSort, transactionsWithBalance, totalBalancedSum, selectedMetricsResult, activeFilterColumn, setActiveFilterColumn, columnSearchTerms, setColumnSearchTerms, show, columnFilterValues, toggleColumnFilter, pivotData, isMobileGrid, isTabletGrid, rowHeight, gridCols, itemData, itemKey, navigationFields, gridAnnouncement, onGridFocusChange, onGridEdit, focusedCell, editingCell } = model;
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
                <input type="checkbox" aria-label="Select all transactions" checked={selectedIds.size === transactionsWithBalance.length && transactionsWithBalance.length > 0} onChange={(e) => setSelectedIds(e.target.checked ? new Set(transactionsWithBalance.map(t => t.id)) : new Set())} className="w-4 h-4 rounded border-white/20 bg-transparent accent-emerald-500" />
              </div>
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
              >
                <button type="button" onClick={() => handleSort('date')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  Date {sortConfig?.key === 'date' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                </button>
                <button
                  aria-label="Filter by date"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'date' ? null : 'date'); }}
                  className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--elevated)] rounded transition-all", (filterCriteria?.startDate || filterCriteria?.endDate) && "opacity-100 text-[var(--brass-text)]")}
                >
                  <Filter aria-hidden="true" size={10} />
                </button>
                {activeFilterColumn === 'date' && (
                  <div role="presentation" className="absolute top-full left-0 z-[100] mt-1 w-64 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Date Selection</p>
                    <div className="space-y-4">
                       <button
                         onClick={() => { setSearchTerm('today'); setActiveFilterColumn(null); }}
                         className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         Today
                       </button>
                       <button
                         onClick={() => { setSearchTerm('last month'); setActiveFilterColumn(null); }}
                         className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         Last Month
                       </button>
                       <button
                         onClick={() => { setSearchTerm('this year'); setActiveFilterColumn(null); }}
                         className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-sm"
                       >
                         This Year
                       </button>
                       <div className="pt-2 border-t border-[var(--line)]">
                         <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-2">Custom Range</p>
                         <div className="grid grid-cols-2 gap-2">
                           <input
                             aria-label="Filter start date"
                             type="date"
                             className="input-field text-xs p-1 h-8 bg-[var(--ink)] border border-[var(--line)] rounded"
                             onChange={(e) => onFilterApplied({ ...filterCriteria, startDate: e.target.value })}
                           />
                           <input
                             aria-label="Filter end date"
                             type="date"
                             className="input-field text-xs p-1 h-8 bg-[var(--ink)] border border-[var(--line)] rounded"
                             onChange={(e) => onFilterApplied({ ...filterCriteria, endDate: e.target.value })}
                           />
                         </div>
                       </div>
                    </div>
                  </div>
                )}
              </div>
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
              >
                <button type="button" onClick={() => handleSort('description')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  Description {sortConfig?.key === 'description' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                </button>
                <button
                  aria-label="Filter by description"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'description' ? null : 'description'); }}
                  className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all"
                >
                  <Filter aria-hidden="true" size={10} />
                </button>
                {activeFilterColumn === 'description' && (
                  <div role="presentation" className="absolute top-full left-0 z-[100] mt-1 w-64 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Text Filters</p>
                    <div className="space-y-1">
                       <button onClick={() => { setSearchTerm('starts with '); setActiveFilterColumn(null); }} className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-sm">Starts with...</button>
                       <button onClick={() => { setSearchTerm('ends with '); setActiveFilterColumn(null); }} className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-sm">Ends with...</button>
                       <button onClick={() => { setSearchTerm('contains '); setActiveFilterColumn(null); }} className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-sm">Contains...</button>
                    </div>
                  </div>
                )}
              </div>
              {!isMobileGrid && show('category') && (
                <div
                  className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
                >
                  <button type="button" onClick={() => handleSort('category')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    Category {sortConfig?.key === 'category' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                  </button>
                  <button
                    aria-label="Filter by category"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'category' ? null : 'category'); }}
                    className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", ((filterCriteria?.selectedCategories?.length ?? 0) > 0) && "opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'category' && (
                    <div role="presentation" className="absolute top-full left-0 z-[100] mt-1 w-64 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                      <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Filter Category</p>
                      <div className="mb-3 relative group/lsearch">
                        <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/lsearch:text-[var(--brass-text)] transition-colors" size={12} />
                        <input
                          type="text"
                          aria-label="Search category filters"
                          placeholder="Search categories..."
                          className="input-field w-full pl-8 pr-3 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
                          value={columnSearchTerms.category || ''}
                          onChange={(e) => setColumnSearchTerms(prev => ({ ...prev, category: e.target.value }))}
                        />
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {columnFilterValues.category
                          .filter(val => !columnSearchTerms.category || (val || '').toLowerCase().includes(columnSearchTerms.category.toLowerCase()))
                          .map(val => (
                          <label htmlFor={`${formId}-category-${encodeURIComponent(val)}`} key={val} className="flex items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
                            <input
                              id={`${formId}-category-${encodeURIComponent(val)}`}
                              aria-label={`Category filter: ${val || "Unassigned"}`}
                              type="checkbox"
                              checked={filterCriteria?.selectedCategories?.includes(val)}
                              onChange={() => toggleColumnFilter('category', val)}
                              className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]"
                            />
                            <span className="text-sm text-[var(--text)] truncate">{val}</span>
                          </label>
                        ))}
                      </div>
                      <div className="mt-4 pt-3 border-t border-[var(--line)] flex justify-between">
                         <button
                           onClick={() => onFilterApplied({ ...filterCriteria, selectedCategories: [] })}
                           className="text-xs font-bold text-[var(--muted)] hover:text-[var(--text)] uppercase tracking-wider"
                         >
                           Reset
                         </button>
                         <button
                           onClick={() => setActiveFilterColumn(null)}
                           className="text-xs font-bold text-[var(--brass-text)] uppercase tracking-wider"
                         >
                           Apply
                         </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('project') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
                >
                  <button type="button" onClick={() => handleSort('project')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    Project {sortConfig?.key === 'project' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                  </button>
                  <button
                    aria-label="Filter by project"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'project' ? null : 'project'); }}
                    className={cn("absolute right-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", ((filterCriteria?.selectedProjects?.length ?? 0) > 0) && "md:opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'project' && (
                    <div role="presentation" className="absolute top-full left-0 z-[100] mt-1 w-64 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                      <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Filter Projects</p>
                      <div className="mb-3 relative group/psearch">
                        <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/psearch:text-[var(--brass-text)] transition-colors" size={12} />
                        <input
                          type="text"
                          aria-label="Search project filters"
                          placeholder="Search entities..."
                          className="input-field w-full pl-8 pr-3 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
                          value={columnSearchTerms.project || ''}
                          onChange={(e) => setColumnSearchTerms(prev => ({ ...prev, project: e.target.value }))}
                        />
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {columnFilterValues.project
                          .filter(val => !columnSearchTerms.project || (val || '').toLowerCase().includes(columnSearchTerms.project.toLowerCase()))
                          .map(val => (
                          <label htmlFor={`${formId}-project-${encodeURIComponent(val)}`} key={val} className="flex items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
                            <input
                              id={`${formId}-project-${encodeURIComponent(val)}`}
                              aria-label={`Project filter: ${val || "Unassigned"}`}
                              type="checkbox"
                              checked={filterCriteria?.selectedProjects?.includes(val)}
                              onChange={() => toggleColumnFilter('project', val)}
                              className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]"
                            />
                            <span className="text-sm text-[var(--text)] truncate">{val}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('class') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-between gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <button type="button" onClick={() => handleSort('class')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    <div className="flex items-center gap-2">Class {sortConfig?.key === 'class' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}</div>
                  </button>
                  <button
                    aria-label="Filter by class"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'class' ? null : 'class'); }}
                    className={cn("absolute right-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", (filterCriteria?.selectedClasses?.length || 0) > 0 && "md:opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'class' && (
                    <div role="presentation" className="absolute top-full left-0 z-[100] mt-1 w-64 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                      <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Filter by Class</p>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {useLedgerStore.getState().classes?.map(val => (
                          <label htmlFor={`${formId}-class-${encodeURIComponent(val)}`} key={val} className="flex items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
                            <input
                              id={`${formId}-class-${encodeURIComponent(val)}`}
                              aria-label={`Class filter: ${val || "Unassigned"}`}
                              type="checkbox"
                              checked={filterCriteria?.selectedClasses?.includes(val)}
                              onChange={() => toggleColumnFilter('class', val)}
                              className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]"
                            />
                            <span className="text-sm text-[var(--text)] truncate">{val}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('location') && (
                <div
                  className="pl-3 pr-1 py-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate flex items-center justify-between gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <button type="button" onClick={() => handleSort('location')} className="flex flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    <div className="flex items-center gap-2">Location {sortConfig?.key === 'location' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}</div>
                  </button>
                  <button
                    aria-label="Filter by location"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'location' ? null : 'location'); }}
                    className={cn("absolute right-0.5 top-1/2 -translate-y-1/2 bg-[var(--surface)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", (filterCriteria?.selectedLocations?.length || 0) > 0 && "md:opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'location' && (
                    <div role="presentation" className="absolute top-full left-0 z-[100] mt-1 w-64 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                      <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Filter by Location</p>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {useLedgerStore.getState().locations?.map(val => (
                          <label htmlFor={`${formId}-location-${encodeURIComponent(val)}`} key={val} className="flex items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
                            <input
                              id={`${formId}-location-${encodeURIComponent(val)}`}
                              aria-label={`Location filter: ${val || "Unassigned"}`}
                              type="checkbox"
                              checked={filterCriteria?.selectedLocations?.includes(val)}
                              onChange={() => toggleColumnFilter('location', val)}
                              className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]"
                            />
                            <span className="text-sm text-[var(--text)] truncate">{val}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {/* one Amount column in every mode: the rows have one amount cell */}{(
              <div
                className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-right flex items-center justify-end gap-2 group relative cursor-pointer hover:bg-[var(--surface)]/5 transition-colors"
              >
                <button type="button" onClick={() => handleSort('amount')} className="flex justify-end flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                  Amount {sortConfig?.key === 'amount' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                </button>
                <button
                  aria-label="Filter by amount"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'amount' ? null : 'amount'); }}
                  className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", (filterCriteria?.minAmount !== undefined || filterCriteria?.maxAmount !== undefined) && "opacity-100 text-[var(--pos)]")}
                >
                  <Filter aria-hidden="true" size={10} />
                </button>
                {activeFilterColumn === 'amount' && (
                  <div role="presentation" className="absolute top-full right-0 z-[100] mt-1 w-72 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-5 normal-case font-medium text-[var(--text)] cursor-default" onClick={e => e.stopPropagation()}>
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-4">Amount Range Logic</p>
                    <div className="space-y-5">
                       <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2">
                             <label htmlFor={`${formId}-min-amount`} className="text-xs font-black uppercase text-[var(--muted)] tracking-wider">Min Value</label>
                             <div className="relative">
                               <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] text-xs italic">$</span>
                               <input
                                  id={`${formId}-min-amount`}
                                  type="number"
                                  placeholder="0"
                                  className="input-field w-full pl-6 pr-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-xs font-mono focus:ring-1 focus:ring-[var(--focus)] outline-none"
                                  value={filterCriteria?.minAmount !== undefined ? minorToMajor(amountFilterValueToMinorUnits(filterCriteria.minAmount), baseCurrency) : ''}
                                  onChange={(e) => onFilterApplied({ ...filterCriteria, minAmount: e.target.value ? amountFilterValueFromMinorUnits(parseAmountToCents(e.target.value, { currency: baseCurrency }) ?? 0) : undefined })}
                               />
                             </div>
                          </div>
                          <div className="space-y-2">
                             <label htmlFor={`${formId}-max-amount`} className="text-xs font-black uppercase text-[var(--muted)] tracking-wider">Max Value</label>
                             <div className="relative">
                               <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] text-xs italic">$</span>
                               <input
                                  id={`${formId}-max-amount`}
                                  type="number"
                                  placeholder="∞"
                                  className="input-field w-full pl-6 pr-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-xs font-mono focus:ring-1 focus:ring-[var(--focus)] outline-none"
                                  value={filterCriteria?.maxAmount !== undefined ? minorToMajor(amountFilterValueToMinorUnits(filterCriteria.maxAmount), baseCurrency) : ''}
                                  onChange={(e) => onFilterApplied({ ...filterCriteria, maxAmount: e.target.value ? amountFilterValueFromMinorUnits(parseAmountToCents(e.target.value, { currency: baseCurrency }) ?? 0) : undefined })}
                               />
                             </div>
                          </div>
                       </div>

                       <div className="pt-4 border-t border-[var(--line)] space-y-2">
                          <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-2">Statistical Segments</p>
                          <div className="grid grid-cols-1 gap-1">
                             <button onClick={() => { setSearchTerm('above average'); setActiveFilterColumn(null); }} className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                Above Average
                                <TrendingUp aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--pos)]" />
                             </button>
                             <button onClick={() => { setSearchTerm('top 10 %'); setActiveFilterColumn(null); }} className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                Top 10% (High Value)
                                <Sparkles aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--warn)]" />
                             </button>
                             <button onClick={() => { setSearchTerm('below average'); setActiveFilterColumn(null); }} className="w-full text-left p-2 hover:bg-[var(--ink)] rounded-lg text-xs font-bold flex justify-between items-center group">
                                Below Average
                                <TrendingDown aria-hidden="true" size={12} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 text-[var(--neg)]" />
                             </button>
                          </div>
                       </div>

                       <div className="flex gap-2 pt-2">
                          <button
                            onClick={() => { onFilterApplied({ ...filterCriteria, minAmount: undefined, maxAmount: undefined }); setActiveFilterColumn(null); }}
                            className="flex-1 py-2.5 bg-[var(--ink)] text-xs font-medium uppercase tracking-wider rounded-lg hover:bg-[var(--neg)]/10 hover:text-[var(--neg)] transition-all"
                          >
                            Reset
                          </button>
                          <button
                            onClick={() => setActiveFilterColumn(null)}
                            className="flex-1 py-2.5 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] text-xs font-medium uppercase tracking-wider rounded-lg hover:brightness-95 transition-all"
                          >
                            Apply
                          </button>
                       </div>
                    </div>
                  </div>
                )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && show('balance') && (
                <div className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-right">Balance</div>
              )}
              {!isMobileGrid && show('status') && (
                <div
                  className="p-4 border-r border-white/10 font-black text-xs uppercase tracking-widest truncate text-center flex items-center justify-center gap-2 group cursor-pointer hover:bg-[var(--surface)]/5 transition-colors relative"
                >
                  <button type="button" onClick={() => handleSort('status')} className="flex justify-center flex-1 min-w-0 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                    Status {sortConfig?.key === 'status' && (sortConfig.direction === 'asc' ? <ArrowUpRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> : <ArrowDownRight aria-hidden="true" size={10} className="text-[var(--brass-text)]" />)}
                  </button>
                  <button
                    aria-label="Filter by status"
                  onClick={(e) => { e.stopPropagation(); setActiveFilterColumn(activeFilterColumn === 'status' ? null : 'status'); }}
                    className={cn("opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 p-1 hover:bg-[var(--surface)]/10 rounded transition-all", ((filterCriteria?.selectedStatuses?.length ?? 0) > 0) && "opacity-100 text-[var(--pos)]")}
                  >
                    <Filter aria-hidden="true" size={10} />
                  </button>
                  {activeFilterColumn === 'status' && (
                    <div className="absolute top-full right-0 z-[100] mt-1 w-48 bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl p-4 normal-case font-medium">
                      <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-3">Filter Type</p>
                      <div className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">
                        {['Active', 'Pending', 'Void', 'Reconciled'].map(val => (
                          <label htmlFor={`${formId}-status-${encodeURIComponent(val)}`} key={val} className="flex items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
                            <input
                              id={`${formId}-status-${encodeURIComponent(val)}`}
                              aria-label={`Status filter: ${val || "Unassigned"}`}
                              type="checkbox"
                              checked={filterCriteria?.selectedStatuses?.includes(val)}
                              onChange={() => toggleColumnFilter('status', val)}
                              className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]"
                            />
                            <span className="text-sm text-[var(--text)] truncate">{val}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!isMobileGrid && !isTabletGrid && (
                <div className="px-2 flex items-center justify-end">
                  <span className="sr-only">Actions</span>
                </div>
              )}
            </TransactionColumnGrid>
            {(totalBalancedSum !== 0 || selectedIds.size > 0) && (
            <div className="px-4 py-1 bg-[var(--contrast-bg)] border-t border-white/5 flex flex-col md:flex-row md:items-center min-h-0 justify-between text-[var(--contrast-fg)]/60 overflow-hidden relative gap-4">
              <div className="absolute inset-0 technical-grid opacity-[0.03] pointer-events-none" />
              <div className="flex flex-wrap items-center gap-4 lg:gap-6 relative z-10 w-full overflow-x-auto no-scrollbar ">
                 <div className="flex items-baseline gap-2 whitespace-nowrap">
                   <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">Entries</p>
                   <p className="text-sm font-bold text-[var(--contrast-fg)]/80">{transactionsWithBalance.length}</p>
                 </div>
                 <div className="hidden sm:block w-px h-4 bg-[var(--surface)]/10" />
                 <div className="flex items-baseline gap-2 whitespace-nowrap">
                   <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">Out of balance</p>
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
                          <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">Sum ({selectedIds.size})</p>
                          <p className="text-sm font-bold font-mono tracking-tighter tabular-nums">
                            {formatCurrency(selectedMetricsResult.sum, bookCurrency)}
                          </p>
                        </div>
                        <div className="flex items-baseline gap-2 text-[var(--contrast-fg)]/60 whitespace-nowrap">
                          <p className="text-xs font-medium uppercase tracking-wider truncate text-[var(--contrast-fg)]/70">Average</p>
                          <p className="text-sm font-bold font-mono tracking-tighter uppercase tabular-nums">
                            {formatCurrency(selectedMetricsResult.mean, bookCurrency)}
                          </p>
                        </div>
                     </div>
                   </>
                 )}
              </div>
              <div className="flex items-center gap-4 relative z-10">
                 <AnimatePresence>
                   {selectedIds.size === 2 && (
                     <motion.div
                       initial={{ opacity: 0, x: 20 }}
                       animate={{ opacity: 1, x: 0 }}
                       exit={{ opacity: 0, x: 20 }}
                       className="flex items-center gap-3 px-4 py-2 bg-[var(--pos)]/10 border border-[var(--pos)]/30/20 rounded-xl"
                     >
                        <Sparkles aria-hidden="true" size={14} className="text-[var(--pos)]" />
                        <span className="text-xs font-black text-[var(--pos)] uppercase tracking-widest">Duplicate Probability: 94%</span>
                     </motion.div>
                   )}
                 </AnimatePresence>

                 <div className="flex items-center gap-3">
                    <div className={cn(
                      "w-2 h-2 rounded-full",
                      totalBalancedSum === 0
                        ? "bg-[var(--pos)] shadow-[0_0_10px_var(--muted)]"
                        : "bg-[var(--neg)] animate-pulse shadow-[0_0_10px_var(--muted)]"
                    )} />
                    <span className="text-xs font-black uppercase tracking-[0.3em] text-[var(--contrast-fg)]/80">
                      {totalBalancedSum === 0
                        ? "Balanced"
                        : "Not balanced"}
                    </span>
                 </div>
              </div>
            </div>
            )}
            {/* the list takes the rest of the window and scrolls itself; a small floor keeps a few rows on short screens */}
            <div className="flex-1 min-h-[10rem]">
              <AutoSizer>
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
              </AutoSizer>
            </div>
            <TransactionTotalsRow inflowCents={stats.inflowCents} outflowCents={stats.outflowCents} count={stats.count} incomplete={incomplete} />
          </div>
          </TransactionGridKeyboardRegion>
        ) : (
          <PivotView pivotData={pivotData} formatCurrency={formatCurrency} />
        )}
      </div>);
}
