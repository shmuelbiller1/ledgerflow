import React from 'react';
import { Table as TableIcon, Search, Download, ChevronDown, ChevronRight, Calculator, Grid3X3, ListCollapse, ExternalLink, Calendar } from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatCurrency, resolveAccountName, getLocalDateISO, formatSignedAmount } from '../../lib/utils';
import { baseAbsoluteTotal, lineAmount } from '../../lib/txFilters';
import DrillDownModal from '../layout/DrillDownModal';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { PivotExportButtons } from './PivotExportButtons';
import { pivotPeriodLabel } from '../../lib/pivotSheetExport';

import type { PivotSheetModel, PeriodFilter } from './PivotSheet';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/** the period choices as the screen names them, for the workbook's header */
export function PivotSheetView({ homeCurrency, layouts, saveCurrentLayout, applyLayout, removeLayout, transactions, isEmbedded, accounts, activeDimensions, pivotMode, setPivotMode, rowDim, setRowDim, colDim, setColDim, groupBy, setGroupBy, searchTerm, setSearchTerm, hasLevels, withLevels, setWithLevels, period, setPeriod, customStartDate, setCustomStartDate, customEndDate, setCustomEndDate, expandedGroups, drillDownTarget, setDrillDownTarget, toggleGroup, scopedTransactions, formatDimensionDisplay, groupedData, matrixData }: PivotSheetModel) {
  const words = useArea(statementsWords);
  const groupLabel = (name: string) => (name === 'Unassigned' ? words('pivotSheetView.unassigned') : name);
  const bookCurrency = useBookCurrency();
  const cellMoney = csvMoneyForBook(homeCurrency);
  return (
    <div className={cn(
      "flex flex-col h-full bg-[var(--surface)] animate-fadeIn text-left",
      isEmbedded ? "p-0 border-0 shadow-none rounded-xl" : "border border-[var(--line)] rounded-xl overflow-hidden shadow-2xl"
    )}>
      {/* Spreadsheet Controller Topbar */}
      <div className="border-b border-[var(--line)] bg-[var(--ink)]/70 p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
             <div className="p-2 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl">
                <TableIcon aria-hidden="true" size={16} />
             </div>
             <div>
                <h2 className="text-sm font-bold text-[var(--text)] uppercase tracking-tight leading-none">{words('pivotSheetView.compare')}</h2>
                <p className="text-xs text-[var(--muted)] font-mono tracking-tight mt-1">{words('pivotSheetView.anyLabelAgainstAnyOther')}</p>
             </div>
             <CompareLayouts layouts={layouts} onSave={saveCurrentLayout} onApply={applyLayout} onRemove={removeLayout} />
          </div>
          
          <div className="flex flex-wrap items-center gap-3">
              {/* Period Filter */}
              <div className="flex items-center gap-1.5 bg-[var(--panel)] border border-[var(--line)] rounded-xl px-2 py-1">
                 <Calendar aria-hidden="true" size={12} className="text-[var(--muted)]" />
                 <select
                   aria-label={words('pivotSheetView.filterPeriod')}
                   value={period}
                   onChange={(e) => setPeriod(e.target.value as PeriodFilter)}
                   className="input-field bg-transparent text-xs font-bold uppercase tracking-wider text-[var(--text)] outline-none cursor-pointer"
                 >
                   <option value="all">{words('pivotSheetView.allDates')}</option>
                   <option value="this_year">{words('pivotSheetView.year')}</option>
                   <option value="last_year">{words('pivotSheetView.lastYear')}</option>
                   <option value="this_quarter">{words('pivotSheetView.quarter')}</option>
                   <option value="this_month">{words('pivotSheetView.month')}</option>
                   <option value="custom">{words('pivotSheetView.customRange')}</option>
                 </select>
                 {period === 'custom' && (
                   <div className="flex items-center gap-1 ml-1 border-l border-[var(--line)] pl-1.5">
                     <input
                       type="date"
                       aria-label={words('pivotSheetView.startDate')}
                       value={customStartDate}
                       onChange={(e) => setCustomStartDate(e.target.value)}
                       className="input-field bg-[var(--surface)] border border-[var(--line)] rounded px-1.5 py-0.5 text-xs font-mono outline-none"
                     />
                     <span className="text-xs text-[var(--muted)]">{words('pivotSheetView.to')}</span>
                     <input
                       type="date"
                       aria-label={words('pivotSheetView.endDate')}
                       value={customEndDate}
                       onChange={(e) => setCustomEndDate(e.target.value)}
                       className="input-field bg-[var(--surface)] border border-[var(--line)] rounded px-1.5 py-0.5 text-xs font-mono outline-none"
                     />
                   </div>
                 )}
              </div>

              {/* Mode Selector */}
              <div className="flex p-0.5 bg-[var(--panel)] border border-[var(--line)] rounded-xl shrink-0">
                 <button
                   type="button"
                   onClick={() => setPivotMode('flat')}
                   className={cn(
                     "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-all cursor-pointer",
                     pivotMode === 'flat' ? "bg-[var(--brass)] text-[var(--ink)] shadow-3xs" : "text-[var(--muted)] hover:text-[var(--text)]"
                   )}
                 >
                   <ListCollapse aria-hidden="true" size={11} />
                   <span>{words('pivotSheetView.flatView')}</span>
                 </button>
                 <button
                   type="button"
                   onClick={() => setPivotMode('matrix')}
                   className={cn(
                     "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-all cursor-pointer",
                     pivotMode === 'matrix' ? "bg-[var(--brass)] text-[var(--ink)] shadow-3xs" : "text-[var(--muted)] hover:text-[var(--text)]"
                   )}
                 >
                   <Grid3X3 aria-hidden="true" size={11} />
                   <span>{words('pivotSheetView.crossTabMatrix')}</span>
                 </button>
              </div>

              {/* Export Data Button */}
              <button 
                type="button"
                onClick={() => {
                  if (scopedTransactions.length === 0) {
                    toast.error(words('pivotSheetView.noTransactionsExportScope'));
                    return;
                  }
                  downloadCsv(`pivot_export_${getLocalDateISO()}.csv`,
                    ['Date', 'Transaction ID', 'Description', 'Payee', 'Account', 'Amount (base currency)'],
                    scopedTransactions.flatMap(t => {
                      const lines = (t.lines && t.lines.length > 0)
                        ? t.lines
                        : [{ accountId: '', accountName: '', amountCents: t.totalAmountCents }];
                      return lines.map(l => [t.date, t.id, t.description, t.payee || '', resolveAccountName(accounts, l.accountId, l.accountName), cellMoney(lineAmount(l, t, homeCurrency) || 0)]);
                    }));
                }}
                className="h-9 px-3 border border-[var(--line)] hover:border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--ink)] rounded-xl flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shrink-0"
              >
                <Download aria-hidden="true" size={12} />
                <span>{words('pivotSheetView.linesCsv')}</span>
              </button>
              <PivotExportButtons pivotMode={pivotMode} groupedData={groupedData} matrixData={matrixData} groupBy={groupBy} rowDim={rowDim} colDim={colDim}
                nameOf={dim => activeDimensions.find(d => d.id === dim)?.name ?? dim} display={formatDimensionDisplay}
                periodLabel={pivotPeriodLabel(period, customStartDate, customEndDate)} />
          </div>
        </div>

        {/* Filters and secondary dimension settings */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 pt-1">
          <div className="flex flex-wrap items-center gap-4 text-left">
            {pivotMode === 'flat' ? (
              <div className="flex items-center gap-2">
                 <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('pivotSheetView.groupRows')}</span>
                 <div className="flex flex-wrap gap-1">
                    {activeDimensions.map(dim => (
                      <button
                        key={dim.id}
                        type="button"
                        onClick={() => setGroupBy(dim.id)}
                        className={cn(
                          "px-3 py-1 bg-[var(--surface)] border rounded-lg text-xs font-bold uppercase tracking-wider transition-all cursor-pointer",
                          groupBy === dim.id 
                            ? "border-[var(--brass)] bg-[var(--brass-soft)] text-[var(--brass-text)] font-bold"
                            : "border-[var(--line)] hover:border-[var(--line)] text-[var(--muted)]"
                        )}
                      >
                        {dim.name}
                      </button>
                    ))}
                 </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                   <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('pivotSheetView.rowsR')}</span>
                   <div className="flex flex-wrap gap-1">
                      {activeDimensions.map(dim => (
                        <button
                          key={dim.id}
                          type="button"
                          onClick={() => setRowDim(dim.id)}
                          className={cn(
                            "px-2.5 py-1 bg-[var(--surface)] border rounded-lg text-xs font-bold uppercase tracking-wider transition-all cursor-pointer",
                            rowDim === dim.id 
                              ? "border-[var(--brass)] bg-[var(--brass-soft)] text-[var(--brass-text)] font-bold"
                              : "border-[var(--line)] hover:border-[var(--line)] text-[var(--muted)]"
                          )}
                        >
                          {dim.name}
                        </button>
                      ))}
                   </div>
                </div>

                <div className="flex items-center gap-2">
                   <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('pivotSheetView.columnsC')}</span>
                   <div className="flex flex-wrap gap-1">
                      {activeDimensions.map(dim => (
                        <button
                          key={dim.id}
                          type="button"
                          disabled={rowDim === dim.id}
                          onClick={() => setColDim(dim.id)}
                          className={cn(
                            "px-2.5 py-1 bg-[var(--surface)] border rounded-lg text-xs font-bold uppercase tracking-wider transition-all cursor-pointer",
                            colDim === dim.id 
                              ? "border-[var(--brass)] bg-[var(--brass-soft)] text-[var(--brass-text)] font-bold"
                              : "border-[var(--line)] hover:border-[var(--line)] text-[var(--muted)] disabled:opacity-40"
                          )}
                        >
                          {dim.name}
                        </button>
                      ))}
                   </div>
                </div>
              </div>
            )}
            {hasLevels && (
              <label className="flex min-h-11 items-center gap-2 text-xs font-semibold text-[var(--muted)]" title={words('pivotSheetView.eachLineStillCountsOnce')}>
                <input type="checkbox" checked={withLevels} onChange={e => setWithLevels(e.target.checked)} />
                {words('pivotSheetView.addLowerLevelsIntoOnes')}
              </label>
            )}
          </div>

          <div className="relative group">
             <Search aria-hidden="true" size={12} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)] group-focus-within:text-[var(--text)] transition-colors" />
             <input aria-label={words('pivotSheetView.searchSpreadsheetCells')}
               value={searchTerm}
               onChange={(e) => setSearchTerm(e.target.value)}
               placeholder={words('pivotSheetView.searchSpreadsheetCells2')} 
               className="input-field h-9 w-full sm:w-64 pl-9 pr-3 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line)] rounded-xl text-xs font-medium outline-none focus:border-[var(--focus)] transition-all shadow-3xs"
             />
          </div>
        </div>
      </div>

      {/* Spreadsheet Body Canvas */}
      <div className="flex-1 overflow-auto custom-scrollbar bg-[var(--surface)]">
        {pivotMode === 'flat' ? (
          // Standard Hierarchical List View
          <table className="w-full border-collapse">
            <caption className="sr-only">{words('pivotSheetView.pivotTotalsGroup')}</caption>
             <thead className="sticky top-0 z-20 bg-[var(--surface)]/90 backdrop-blur-md border-b border-[var(--line)] shadow-3xs">
                <tr className="text-left bg-[var(--ink)]">
                   <th scope="col" className="px-6 py-3.5 text-xs font-bold text-[var(--muted)] uppercase tracking-widest w-12 text-center">{words('pivotSheetView.collapse')}</th>
                   <th scope="col" className="px-4 py-3.5 text-xs font-bold text-[var(--muted)] uppercase tracking-widest min-w-[320px]">{words('pivotSheetView.dimensionNameNodes')}</th>
                   <th scope="col" className="px-4 py-3.5 text-xs font-bold text-[var(--muted)] uppercase tracking-widest text-center">{words('pivotSheetView.count')}</th>
                   <th scope="col" className="px-4 py-3.5 text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('pivotSheetView.typeCategory')}</th>
                   <th scope="col" className="px-6 py-3.5 text-xs font-bold text-[var(--muted)] uppercase tracking-widest text-right">{words('pivotSheetView.sumValue')}</th>
                </tr>
             </thead>
             <tbody>
                {groupedData.map(([groupName, data], gIdx) => (
                  <React.Fragment key={groupName}>
                     <tr 
                       onClick={() => toggleGroup(groupName)}
                       className="group cursor-pointer hover:bg-[var(--ink)]/80 border-b border-[var(--line)] transition-colors bg-[var(--surface)] z-10 text-left"
                     >
                        <td className="px-6 py-3.5 text-center">
                           <div className="flex justify-center text-[var(--muted)] group-hover:text-[var(--text)]">
                             {expandedGroups.has(groupName) ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
                           </div>
                        </td>
                        <td className="px-4 py-3.5">
                           <div className="flex items-center gap-3">
                              <span className="text-xs font-mono font-bold text-[var(--muted)] w-5">{(gIdx + 1).toString().padStart(2, '0')}</span>
                              <span className="text-xs font-bold text-[var(--text)] uppercase tracking-tight">{groupLabel(groupName)}</span>
                           </div>
                        </td>
                        <td className="px-4 py-3.5 text-center">
                           <button
                             onClick={(e) => {
                               e.stopPropagation();
                               setDrillDownTarget({
                                 title: words('pivotSheetView.transactions', { groupName: groupLabel(groupName), count: data.items.length }),
                                 transactions: data.items
                               });
                             }}
                             title={words('pivotSheetView.drillDownIntoTransactions')}
                             className="text-xs font-bold text-[var(--muted)] hover:text-[var(--brass-text)] px-2.5 py-0.5 bg-[var(--surface)] hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/50 rounded-md transition-colors inline-flex items-center gap-1 cursor-pointer"
                           >
                             <span>{words('pivotSheetView.lines', { count: data.items.length })}</span>
                             <ExternalLink aria-hidden="true" size={9} />
                           </button>
                        </td>
                        <td className="px-4 py-3.5">
                           <span className="text-xs font-mono font-bold text-[var(--muted)] uppercase">
                             {words('pivotSheetView.aggregateRowNode')}
                           </span>
                        </td>
                        <td className="px-6 py-3.5 text-right font-mono text-xs font-bold">
                           <span className={data.total >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"}>
                              {formatCurrency(data.total, bookCurrency)}
                           </span>
                        </td>
                     </tr>
                     
                     {/* Items Row inside Expanded Accordion */}
                     {expandedGroups.has(groupName) && data.items.map((t, tIdx) => (
                       <tr 
                         key={t.id}
                         className="border-b border-[var(--line)] bg-[var(--ink)]/25 hover:bg-[var(--ink)]/50 transition-colors text-left"
                       >
                          <td className="px-6 py-2.5 text-xs font-mono text-[var(--faint)] text-center">{gIdx + 1}.{tIdx + 1}</td>
                          <td className="px-4 py-2.5">
                             <div className="flex flex-col">
                                <span className="text-xs font-medium text-[var(--text)]">{t.description}</span>
                                <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-0.5">{t.payee || words('pivotSheetView.directLedgerEntry')}</span>
                             </div>
                          </td>
                          <td className="px-4 py-2.5" />
                          <td className="px-4 py-2.5">
                             <span className="px-2 py-0.5 bg-[var(--surface)] border border-[var(--line)] rounded text-xs font-bold uppercase text-[var(--muted)]">
                                {resolveAccountName(accounts, t.lines[0]?.accountId, t.lines[0]?.accountName)}
                             </span>
                          </td>
                          <td className="px-6 py-2.5 text-right font-mono text-xs font-medium">
                             <span className={((t.type as string) === 'income' || (t.type as string) === 'revenue') ? "text-[var(--pos)]" : "text-[var(--neg)]"}>
                                {formatSignedAmount(baseAbsoluteTotal(t, bookCurrency), ((t.type as string) === 'income' || (t.type as string) === 'revenue') ? 'in' : 'out', bookCurrency)}
                             </span>
                          </td>
                       </tr>
                     ))}
                  </React.Fragment>
                ))}
             </tbody>
          </table>
        ) : (
          // Advanced Matrix View (Intersection crosstab tabulation)
          <div className="w-full min-w-max pb-4">
            <table className="w-full border-collapse">
              <caption className="sr-only">{words('pivotSheetView.pivotCrossTab')}</caption>
              <thead>
                <tr className="bg-[var(--ink)] border-b border-[var(--line)]">
                  <th scope="col" className="sticky left-0 z-30 bg-[var(--ink)] text-left px-6 py-4 text-xs font-bold text-[var(--muted)] uppercase tracking-widest border-r border-[var(--line)] min-w-[200px]">
                    {words('pivotSheetView.rowDimColumnDim')}
                  </th>
                  {matrixData.cols.map(cKey => (
                    <th scope="col" key={cKey} className="px-4 py-4 text-xs font-bold text-[var(--muted)] uppercase tracking-widest text-right font-mono border-r border-[var(--line)]">
                      {formatDimensionDisplay(colDim, cKey)}
                    </th>
                  ))}
                  <th scope="col" className="px-6 py-4 text-xs font-bold text-[var(--text)] uppercase tracking-widest text-right bg-[var(--surface)]/70">
                    {words('pivotSheetView.rowTotal')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {matrixData.rows.map((rKey, rIdx) => {
                  const rowTotalVal = matrixData.rowTotals[rKey] || 0;
                  return (
                    <tr key={rKey} className="border-b border-[var(--line)] hover:bg-[var(--ink)]/40 text-left">
                      {/* Row Header - Sticky */}
                      <td className="sticky left-0 z-10 bg-[var(--surface)] group-hover:bg-[var(--ink)]/50 px-6 py-3 text-xs font-bold text-[var(--text)] uppercase tracking-tight border-r border-[var(--line)]">
                        <div className="flex items-center gap-2">
                           <span className="text-xs font-mono text-[var(--muted)]">R{(rIdx + 1).toString().padStart(2, '0')}</span>
                           <span className="truncate max-w-[170px]">{formatDimensionDisplay(rowDim, rKey)}</span>
                        </div>
                      </td>
                      
                      {/* Matrix cells intersections */}
                      {matrixData.cols.map(cKey => {
                        const cellVal = matrixData.cells[rKey]?.[cKey] || 0;
                        const cellItems = matrixData.cellItems[rKey]?.[cKey] || [];
                        return (
                          <td 
                            key={cKey} 
                            onClick={() => {
                              if (cellItems.length > 0) {
                                setDrillDownTarget({
                                  title: `${formatDimensionDisplay(rowDim, rKey)} × ${formatDimensionDisplay(colDim, cKey)}`,
                                  transactions: cellItems
                                });
                              }
                            }}
                            title={cellItems.length > 0 ? words('pivotSheetView.clickInspectTransactions', { count: cellItems.length }) : undefined}
                            className={cn(
                              "px-4 py-3 text-right font-mono text-xs border-r border-[var(--line)] font-medium transition-colors",
                              cellItems.length > 0 ? "cursor-pointer hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/40 group/cell" : "cursor-default"
                            )}
                          >
                            {cellVal !== 0 ? (
                              <span className={cn(
                                "flex items-center justify-end gap-1",
                                cellVal >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
                              , "tabular-nums")}>
                                 {formatCurrency(cellVal, bookCurrency)}
                                 <ExternalLink aria-hidden="true" size={10} className="opacity-0 group-hover/cell:opacity-100 text-[var(--brass-text)] transition-opacity" />
                              </span>
                            ) : (
                              <span className="text-[var(--faint)]">-</span>
                            )}
                          </td>
                        );
                      })}

                      {/* Row Total Accumulator */}
                      <td 
                        onClick={() => {
                          const items = matrixData.rowItems[rKey] || [];
                          if (items.length > 0) {
                            setDrillDownTarget({
                              title: words('pivotSheetView.total', { dimensionDisplay: formatDimensionDisplay(rowDim, rKey) }),
                              transactions: items
                            });
                          }
                        }}
                        title={words('pivotSheetView.clickInspectAllTransactions', { count: matrixData.rowItems[rKey]?.length || 0, dimensionDisplay: formatDimensionDisplay(rowDim, rKey) })}
                        className="px-6 py-3 text-right font-mono text-xs font-bold bg-[var(--ink)]/30 hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/40 cursor-pointer transition-colors group/rowtot"
                      >
                        <span className={cn("flex items-center justify-end gap-1.5", rowTotalVal >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]", "tabular-nums")}>
                           {formatCurrency(rowTotalVal, bookCurrency)}
                           <ExternalLink aria-hidden="true" size={11} className="opacity-0 group-hover/rowtot:opacity-100 text-[var(--brass-text)] transition-opacity" />
                        </span>
                      </td>
                    </tr>
                  );
                })}

                {/* Columns Totals Aggregated Footer */}
                <tr className="bg-[var(--surface)]/60 border-t border-[var(--line)] text-left font-black">
                  <td className="sticky left-0 z-10 bg-[var(--elevated)]/70 px-6 py-4 text-xs font-bold text-[var(--text)] uppercase tracking-widest border-r border-[var(--line)]">
                    {words('pivotSheetView.grandTotalsC')}
                  </td>
                  {matrixData.cols.map(cKey => {
                    const colTotalVal = matrixData.colTotals[cKey] || 0;
                    const items = matrixData.colItems[cKey] || [];
                    return (
                      <td 
                        key={cKey} 
                        onClick={() => {
                          if (items.length > 0) {
                            setDrillDownTarget({
                              title: words('pivotSheetView.columnTotal', { dimensionDisplay: formatDimensionDisplay(colDim, cKey) }),
                              transactions: items
                            });
                          }
                        }}
                        title={words('pivotSheetView.clickInspectAllTransactions2', { count: items.length, cKey })}
                        className="px-4 py-4 text-right font-mono text-xs font-bold border-r border-[var(--line)] hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/40 cursor-pointer transition-colors group/coltot"
                      >
                        <span className={cn("flex items-center justify-end gap-1", colTotalVal >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]", "tabular-nums")}>
                           {formatCurrency(colTotalVal, bookCurrency)}
                           <ExternalLink aria-hidden="true" size={10} className="opacity-0 group-hover/coltot:opacity-100 text-[var(--brass-text)] transition-opacity" />
                        </span>
                      </td>
                    );
                  })}
                  
                  {/* Grand total intersection Cell */}
                  <td 
                    onClick={() => {
                      if (matrixData.allItems.length > 0) {
                        setDrillDownTarget({
                          title: words('pivotSheetView.matrixGrandTotalTransactions', { count: matrixData.allItems.length }),
                          transactions: matrixData.allItems
                        });
                      }
                    }}
                    title={words('pivotSheetView.clickInspectAllTransactions3', { count: matrixData.allItems.length })}
                    className="px-6 py-4 text-right font-mono text-xs font-black bg-[var(--elevated)]/40 hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/40 cursor-pointer transition-colors group/gtot"
                  >
                    <span className={cn("flex items-center justify-end gap-1.5", matrixData.grandTotal >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]", "tabular-nums")}>
                       {formatCurrency(matrixData.grandTotal, bookCurrency)}
                       <ExternalLink aria-hidden="true" size={11} className="opacity-0 group-hover/gtot:opacity-100 text-[var(--brass-text)] transition-opacity" />
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {/* Missing Elements Placeholders */}
        {((pivotMode === 'flat' && groupedData.length === 0) || (pivotMode === 'matrix' && matrixData.rows.length === 0)) && (
          <div className="p-24 text-center">
             <Calculator aria-hidden="true" size={44} className="mx-auto text-[var(--faint)] mb-4 stroke-[1.5px]" />
             <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('pivotSheetView.noMatchingTransactionIntersectionsMatched')}</p>
          </div>
        )}
      </div>

      {/* Spreadsheet Status Footer */}
      <div className="h-11 bg-[var(--surface)] border-t border-[var(--line)] px-6 sm:px-8 flex items-center justify-between text-[var(--faint)] font-mono text-xs shrink-0">
         <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
               <span className="w-1.5 h-1.5 bg-[var(--pos)] rounded-full animate-pulse" />
               <span className="text-[var(--faint)] font-bold uppercase tracking-wider">{words('pivotSheetView.computationalMatrixEngineLive')}</span>
            </div>
            <span className="hidden sm:inline">{words('pivotSheetView.rowsItems', { count: transactions.length })}</span>
            <span className="hidden sm:inline">{words('pivotSheetView.groupsModes', { count: pivotMode === 'flat' ? groupedData.length : matrixData.rows.length })}</span>
         </div>
         <div className="flex items-center gap-4 text-[var(--muted)]">
            <span>{words('pivotSheetView.zoom100')}</span>
            <span>{words('pivotSheetView.domGridV3')}</span>
         </div>
      </div>

      {/* Interactive Drill-Down Modal */}
      {drillDownTarget && (
        <DrillDownModal
          isOpen={!!drillDownTarget}
          onClose={() => setDrillDownTarget(null)}
          accountName={drillDownTarget.title}
          from={words('pivotSheetView.pivotSheet')}
          transactions={drillDownTarget.transactions}
          formatCurrency={formatCurrency}
        />
      )}
    </div>
  );
}

/** EU-E8: save the current Compare layout under a name, or open one saved before. */
function CompareLayouts({ layouts, onSave, onApply, onRemove }: { layouts: PivotSheetModel['layouts']; onSave: (name: string) => boolean; onApply: (name: string) => void; onRemove: (name: string) => void }) {
  const words = useArea(statementsWords);
  const [name, setName] = React.useState('');
  const [chosen, setChosen] = React.useState('');
  return (
    <div className="flex flex-wrap items-center gap-2 ml-2">
      {layouts.length > 0 && (
        <>
          <select aria-label={words('pivotSheetView.savedLayout')} value={chosen} onChange={e => { setChosen(e.target.value); if (e.target.value) onApply(e.target.value); }}
            className="input-field min-h-11 px-2 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs">
            <option value="">{words('pivotSheetView.savedLayouts')}</option>
            {layouts.map(l => <option key={l.name} value={l.name}>{l.name}</option>)}
          </select>
          {chosen && <button type="button" onClick={() => { onRemove(chosen); setChosen(''); }} className="min-h-11 min-w-11 px-2 text-xs underline text-[var(--muted)]">{words('pivotSheetView.forget')}</button>}
        </>
      )}
      <input aria-label={words('pivotSheetView.layoutName')} value={name} onChange={e => setName(e.target.value)} placeholder={words('pivotSheetView.nameLayout')}
        className="input-field min-h-11 px-2 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs w-36" />
      <button type="button" disabled={!name.trim()} onClick={() => {
        if (onSave(name)) { toast.success(words('pivotSheetView.layoutSaved', { name: name.trim() })); setChosen(name.trim()); setName(''); }
        else toast.error(words('pivotSheetView.browserCouldNotKeepLayout'));
      }} className="min-h-11 px-2.5 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold disabled:opacity-40">{words('pivotSheetView.saveLayout')}</button>
    </div>
  );
}
