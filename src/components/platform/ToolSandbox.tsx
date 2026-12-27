import { RowTable } from '../ui/RowTable';
import React, { useState, useMemo, useRef } from 'react';
import { useDialog } from '../../hooks/useDialog';
import { NumericAlgorithmInput } from './NumericAlgorithmInput';
import { AlgorithmHelp } from './AlgorithmHelp';
import { algorithmPurpose } from '../../lib/algorithmPurpose';
import { motion } from 'motion/react';
import { X, Play, CheckCircle2, ListFilter, ArrowUpRight, Download, FileSpreadsheet, RotateCcw } from 'lucide-react';
import AlgorithmChart from '../charts/AlgorithmChart';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { FINANCIAL_ALGORITHMS } from '../../lib/financial-algorithms';
import type { AlgoInput } from '../../lib/algorithms/types';
import { buildAlgorithmContext } from '../../lib/algorithms/types';
import { currentReportExportContext, exportToExcel, reportTitleRows } from '../../lib/excelExport';
import { algorithmReportPeriod } from '../../lib/algorithmReportPeriod';
import { getLocalDateISO } from '../../lib/utils';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { downloadCsv } from '../../lib/csvExport';
import { toolsWords } from '../../locales/areas/tools';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { stateWord } from '../../lib/stateWord';

type ParameterValue = AlgoInput['defaultValue'];
type DateRangeValue = Extract<AlgoInput, { kind: 'dateRange' }>['defaultValue'];
type NumberInput = Extract<AlgoInput, { kind?: 'number' }>;
type SelectInput = Extract<AlgoInput, { kind: 'select' }>;

interface ToolSandboxProps {
  toolId: string;
  toolName: string;
  onClose: () => void;
}

function withStableKeys<T>(items: T[], getContentKey: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const contentKey = getContentKey(item);
    const occurrence = occurrences.get(contentKey) ?? 0;
    occurrences.set(contentKey, occurrence + 1);
    return { item, key: JSON.stringify([contentKey, occurrence]) };
  });
}

export default function ToolSandbox({ toolId, onClose }: ToolSandboxProps) {
  const t = useArea(toolsWords);
  const { dialogProps, titleId } = useDialog(onClose);
  const scrollResultsRef = useRef<HTMLDivElement>(null);
  const truncated = useLedgerStore(state => state.truncatedCollections);
  const setActiveTab = useUIStore(state => state.setActiveTab);
  const transactions = useLedgerStore(state => state.transactions || []);
  const rawAccounts = useLedgerStore(state => state.accounts || []);
  const computedAccounts = useLedgerStore(state => state.computedAccounts || []);
  const accounts = computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  const invoices = useLedgerStore(state => state.invoices || []);
  const bills = useLedgerStore(state => state.bills || []);
  const vendors = useLedgerStore(state => state.vendors || []);
  const payments = useLedgerStore(state => state.payments || []);
  const employees = useLedgerStore(state => state.employees || []);
  const budgets = useLedgerStore(state => state.budgets || []);
  const customers = useLedgerStore(state => state.customers || []);
  const projects = useLedgerStore(state => state.projects || []);
  const dimensionNodes = useLedgerStore(state => state.dimensionNodes || []);
  const accountMappings = useAuthStore(state => state.getCurrentWorkspace()?.defaultAccountMappings);
  const baseCurrency = useLedgerStore(state => state.baseCurrency || openBooksCurrency());
  useLedgerCollections('bills', 'budgets', 'customers', 'employees', 'invoices', 'payments', 'projects', 'vendors');
  const reportingCurrency = baseCurrency;
  
  const algorithm = useMemo(() => {
    if (FINANCIAL_ALGORITHMS[toolId]) return FINANCIAL_ALGORITHMS[toolId];
    const found = Object.values(FINANCIAL_ALGORITHMS).find(
      (a) => a.id === toolId || a.id?.replace(/_/g, '-') === toolId || a.id?.replace(/-/g, '_') === toolId
    );
    if (!found) throw new Error(t('toolSandbox.unknownAlgorithm', { toolId }));
    return found;
  }, [toolId, t]);
  
  // Custom user inputs per algorithm
  const [parameterReset, setParameterReset] = useState(0);
  const [prevAlgoId, setPrevAlgoId] = useState(algorithm.id);
  const [params, setParams] = useState<Record<string, ParameterValue>>(() => {
    const init: Record<string, ParameterValue> = {};
    algorithm.inputs.forEach((i) => init[i.key] = i.defaultValue);
    return init;
  });

  // Automatically reset parameters during render when switching active algorithm
  if (prevAlgoId !== algorithm.id) {
    setPrevAlgoId(algorithm.id);
    const init: Record<string, ParameterValue> = {};
    algorithm.inputs.forEach((i) => init[i.key] = i.defaultValue);
    setParams(init);
  }

  /** One effective period for the preview and the workbook header; never today's date by accident. */
  const reportPeriod = useMemo(
    () => algorithmReportPeriod(algorithm, params, getLocalDateISO()),
    [algorithm, params],
  );

  // Re-run anytime params change, using REAL user dataset
  const results = useMemo(() => {
    const ctx = buildAlgorithmContext(
      transactions,
      accounts,
      reportPeriod.asOfDate,
      reportPeriod.period,
      reportingCurrency,
      { invoices, bills, payments, vendors, employees, budgets, customers, projects, dimensionNodes, accountMappings }
    );

    return algorithm.compute(ctx, params);
  }, [algorithm, transactions, accounts, params, reportPeriod, invoices, bills, payments, vendors, employees, budgets, customers, projects, dimensionNodes, accountMappings, reportingCurrency]);

  // Derive dynamic table columns from rows
  const tableColumns = useMemo(() => {
    if (!results.rows || results.rows.length === 0) return [];
    const keys = Object.keys(results.rows[0]).filter(k => k !== 'id' && k !== 'sourceIds');
    return keys.map(key => ({
      key,
      label: key
        .replace(/([A-Z])/g, ' $1')
        .replace(/_/g, ' ')
        .replace(/^\w/, c => c.toUpperCase())
        .trim()
    }));
  }, [results.rows]);

  const handleExportXLSX = async () => {
    if (!results.rows || results.rows.length === 0) return;

    const columns = Object.keys(results.rows[0])
      .filter(k => k !== 'id' && k !== 'sourceIds')
      .map(key => ({
        header: key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()).trim(),
        key,
        width: 20
      }));

    const sanitizedName = algorithm.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    await exportToExcel(columns, results.rows, {
      sheetName: 'Report',
      fileName: `${sanitizedName}_${getLocalDateISO()}.xlsx`,
      titleRows: reportTitleRows(currentReportExportContext(
        algorithm.name,
        reportPeriod.label,
        'Loaded workspace records and algorithm preview',
      ))
    });
  };

  const handleExportCSV = () => {
    if (!results.rows || results.rows.length === 0) return;
    const columns = Object.keys(results.rows[0]).filter(k => k !== 'id' && k !== 'sourceIds');
    const sanitizedName = algorithm.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    downloadCsv(`${sanitizedName}_${getLocalDateISO()}.csv`, columns,
      results.rows.map(row => columns.map(col => {
        const val = row[col];
        return val === undefined || val === null ? '' : typeof val === 'number' || typeof val === 'boolean' ? val : String(val);
      })));
  };

  return (
    <motion.div 
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 bg-[var(--contrast-bg)]/70 backdrop-blur-md z-[100] flex items-center justify-center p-4 md:p-4 md:p-8"
    >
      <motion.div {...dialogProps}
        initial={{ scale: 0.95, y: 15 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 15 }}
        transition={{ type: "spring", damping: 25, stiffness: 180 }}
        className="bg-[var(--panel)] border border-[var(--line)] rounded-xl w-full max-w-6xl h-[85dvh] flex flex-col overflow-hidden shadow-2xl relative"
      >
        <div className="flex items-center justify-between px-8 py-6 border-b border-[var(--line)] bg-[var(--surface)]">
          <div className="flex items-center gap-3">
             <div className="w-10 h-10 bg-[var(--surface)] text-[var(--pos)] rounded-xl flex items-center justify-center font-mono font-black text-xs border border-[var(--line)]">
                {toolId}
             </div>
             <div>
                <div className="flex items-center gap-2">
                   <h2 id={titleId} className="text-xl font-black uppercase italic text-[var(--text)] tracking-tight leading-none">{algorithm.name}</h2>
                   <span className="hidden sm:inline-block px-2 py-0.5 bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30/20 text-xs font-medium uppercase tracking-wider rounded">
                     {t('toolSandbox.realTimeDataConnected')}
                   </span>
                </div>
                <p className="text-xs uppercase font-bold tracking-widest text-[var(--muted)] dark:text-[var(--faint)] mt-1">
                   {algorithmPurpose(algorithm)}
                </p>
             </div>
          </div>
          <button aria-label={t('toolSandbox.close')} onClick={onClose} className="dialog-close p-3 bg-[var(--surface)] dark:bg-[var(--surface)] text-[var(--muted)] rounded-xl transition-all cursor-pointer hover:bg-[var(--elevated)]"><X aria-hidden="true" size={16} /></button>
        </div>

        <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
           {/* Parameters Pane */}
           <div className="w-full md:w-80 border-b md:border-r md:border-b-0 border-[var(--line)] bg-[var(--surface)] flex flex-col shrink-0">
              <div className="p-6 border-b border-[var(--line)] flex items-center justify-between">
                 <div>
                    <h3 className="text-xs font-black uppercase tracking-wider text-[var(--text)] flex items-center gap-2">
                       <Play aria-hidden="true" size={14} className="text-[var(--brass-text)]" /> {t('toolSandbox.analysisParameters')}
                    </h3>
                    <p className="text-xs text-[var(--muted)] uppercase tracking-wider mt-1 opacity-60">{t('toolSandbox.tuneComputationalVectors')}</p>
                 </div>
                 <button
                    type="button"
                    title={t('toolSandbox.resetDefaults')}
                    onClick={() => {
                      const init: Record<string, ParameterValue> = {};
                      algorithm.inputs.forEach((i) => init[i.key] = i.defaultValue);
                      setParams(init);
                      setParameterReset(version => version + 1);
                    }}
                    className="p-1.5 rounded-lg border border-[var(--line)] hover:bg-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer flex items-center gap-1 text-xs font-bold uppercase tracking-wider"
                 >
                    <RotateCcw aria-hidden="true" size={12} /> {t('toolSandbox.reset')}
                 </button>
              </div>
              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                 {algorithm.inputs.map((inp) => {
                    const kind = inp.kind || 'number';
                    
                    return (
                      <div key={inp.key} className="space-y-3">
                         <div className="flex justify-between items-center text-xs font-bold font-mono">
                            <span className="text-xs text-[var(--muted)] uppercase tracking-wider font-sans">{inp.label}</span>
                            {kind === 'number' && (
                              <span className="text-[var(--text)]">{params[inp.key] as number}</span>
                            )}
                         </div>
                         
                         {kind === 'number' && (
                           <NumericAlgorithmInput key={`${algorithm.id}:${inp.key}:${parameterReset}`} input={inp as NumberInput} value={params[inp.key] as number} onChange={value => setParams({...params, [inp.key]: value})} />
                         )}

                         {kind === 'boolean' && (
                           <button
                             type="button"
                             onClick={() => setParams({...params, [inp.key]: !params[inp.key]})}
                             className="w-full text-left p-2 border border-[var(--line)] rounded-lg bg-[var(--panel)] hover:bg-[var(--surface)] text-[var(--text)] text-xs font-medium cursor-pointer flex justify-between items-center"
                           >
                             <span>{params[inp.key] ? t('toolSandbox.enabled') : t('toolSandbox.disabled')}</span>
                             <div className={`w-8 h-4 rounded-full p-0.5 transition-colors ${params[inp.key] ? 'bg-[var(--pos)]' : 'bg-[var(--elevated)] dark:bg-[var(--surface)]'}`}>
                                <div className={`w-3 h-3 bg-white rounded-full shadow-sm transform transition-transform ${params[inp.key] ? 'translate-x-4' : 'translate-x-0'}`} />
                             </div>
                           </button>
                         )}

                         {kind === 'select' && (
                           <select aria-label={inp.label}
                             value={params[inp.key] as string | number | undefined}
                             onChange={e => setParams({...params, [inp.key]: e.target.value})}
                             className="input-field w-full p-2 border border-[var(--line)] rounded-lg bg-[var(--panel)] text-[var(--text)] text-xs font-medium"
                           >
                             {(inp as SelectInput).options?.map((opt) => (
                               <option key={opt.value} value={opt.value}>{opt.label}</option>
                             ))}
                           </select>
                         )}
                         
                         {kind === 'text' && (
                           <textarea aria-label={inp.label} rows={8}
                             value={(params[inp.key] as string | undefined) || ''}
                             placeholder={(inp as { placeholder?: string }).placeholder}
                             onChange={e => setParams({...params, [inp.key]: e.target.value})}
                             className="input-field w-full p-2 border border-[var(--line)] rounded-lg bg-[var(--panel)] text-[var(--text)] text-xs font-mono"
                           />
                         )}

                         {kind === 'dateRange' && (
                           <div className="grid grid-cols-2 gap-2">
                             <input aria-label={t('toolSandbox.startDate', { label: inp.label })}
                               type="date"
                               value={(params[inp.key] as DateRangeValue | undefined)?.start || ''}
                               onChange={e => setParams({...params, [inp.key]: { ...(params[inp.key] as DateRangeValue), start: e.target.value }})}
                               className="input-field w-full p-1.5 border border-[var(--line)] rounded-md bg-[var(--panel)] text-[var(--text)] text-xs"
                             />
                             <input aria-label={t('toolSandbox.endDate', { label: inp.label })}
                               type="date"
                               value={(params[inp.key] as DateRangeValue | undefined)?.end || ''}
                               onChange={e => setParams({...params, [inp.key]: { ...(params[inp.key] as DateRangeValue), end: e.target.value }})}
                               className="input-field w-full p-1.5 border border-[var(--line)] rounded-md bg-[var(--panel)] text-[var(--text)] text-xs"
                             />
                           </div>
                         )}

                         {kind === 'account' && (
                           <select aria-label={inp.label}
                             value={(params[inp.key] as string | undefined) || ''}
                             onChange={e => setParams({...params, [inp.key]: e.target.value})}
                             className="input-field w-full p-2 border border-[var(--line)] rounded-lg bg-[var(--panel)] text-[var(--text)] text-xs font-medium"
                           >
                             <option value="">{t('toolSandbox.allAccounts')}</option>
                             {accounts.map((acc) => (
                               <option key={acc.id} value={acc.id}>
                                 {acc.code ? `${acc.code} - ` : ''}{acc.name} ({stateWord(acc.type)})
                               </option>
                             ))}
                           </select>
                         )}
                      </div>
                    );
                 })}
                 
                 <div className="p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                    <span className="text-xs uppercase tracking-wider font-black text-[var(--muted)] block mb-2">{t('toolSandbox.ingestionStatus')}</span>
                    <div className="space-y-1 font-mono text-xs font-bold text-[var(--text)]">
                       <div className="flex justify-between"><span>{t('toolSandbox.transactions')}</span> <span className="text-[var(--pos)]">{transactions.length}</span></div>
                       <div className="flex justify-between"><span>{t('toolSandbox.activeAccounts')}</span> <span className="text-[var(--pos)]">{accounts.length}</span></div>
                    </div>
                 </div>
              </div>
           </div>

           {/* Metrics & Visualization Workspace */}
           <div className="flex-1 overflow-y-auto custom-scrollbar bg-[var(--ink)] p-4 md:p-8 space-y-8">
               <AlgorithmHelp algorithm={algorithm} incomplete={Object.values(truncated).some(Boolean)} />
               {/* Metrics Row */}
               <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {withStableKeys(results.metrics, m => m.label).map(({ item: m, key }) => (
                     <div key={key} className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-sm">
                        <span className="text-xs font-medium uppercase tracking-wider text-[var(--muted)] block mb-1">{m.label}</span>
                        <h4 className="text-3xl font-black text-[var(--text)] tracking-tighter italic">
                           {m.value}
                        </h4>
                        {m.trend && <p className="text-xs uppercase font-bold text-[var(--pos)] tracking-wider mt-2">{m.trend}</p>}
                     </div>
                  ))}
               </div>

               {/* Engine Output Chart */}
               {withStableKeys(results.charts, c => JSON.stringify(c.config)).map(({ item: c, key }) => (
                  <AlgorithmChart key={key} chart={c} />
               ))}

               {/* Insights Engine */}
               <div className="p-6 bg-[var(--brass-soft)] border border-[var(--brass-line)] dark:border-[var(--brass-line)] rounded-xl space-y-4">
                  <h3 className="text-xs font-black uppercase tracking-wider text-[var(--brass-text)] dark:text-[var(--brass-text)]">{t('toolSandbox.algorithmicConsensusOutput')}</h3>
                  <div className="space-y-2">
                     {withStableKeys(results.insights, ins => ins).map(({ item: ins, key }) => (
                        <div key={key} className="flex gap-3 text-sm text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                           <CheckCircle2 aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0 mt-0.5" />
                           <p className="leading-relaxed font-medium">{ins}</p>
                        </div>
                     ))}
                  </div>
               </div>

               {/* Drill-down Results Table (if tool outputs rows) */}
               {results.rows && results.rows.length > 0 && (
                 <div className="p-6 bg-[var(--surface)] border border-white/10 rounded-xl space-y-4">
                   <div className="flex flex-wrap items-center justify-between gap-3">
                     <div className="flex items-center gap-2">
                       <ListFilter aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
                       <h3 className="text-xs font-black uppercase tracking-wider text-[var(--brass-text)]">
                         {t('toolSandbox.reportOutputDetailsItems', { count: results.rows.length })}
                       </h3>
                     </div>
                     <div className="flex items-center gap-2">
                       <button
                         type="button"
                         onClick={handleExportCSV}
                         className="px-2.5 py-1.5 bg-white/10 hover:bg-white/20 text-[var(--faint)] text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
                         title={t('toolSandbox.downloadAsCsv')}
                        aria-label={t('toolSandbox.downloadAsCsv')}>
                         <Download aria-hidden="true" size={13} />
                         <span>{t('toolSandbox.csv')}</span>
                       </button>
                       <button
                         type="button"
                         onClick={handleExportXLSX}
                         className="px-2.5 py-1.5 bg-[var(--pos)]/20 hover:bg-[var(--pos)]/30 text-[var(--pos)] border border-[var(--pos)]/30/30 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
                         title={t('toolSandbox.downloadAsExcelXlsx')}
                        aria-label={t('toolSandbox.downloadAsExcelXlsx')}>
                         <FileSpreadsheet aria-hidden="true" size={13} />
                         <span>{t('toolSandbox.excel')}</span>
                       </button>
                       {results.sourceTransactionIds && results.sourceTransactionIds.length > 0 && (
                         <button
                           type="button"
                           onClick={() => {
                             onClose();
                             setActiveTab('transactions');
                           }}
                           className="text-xs font-bold text-[var(--brass-text)] hover:underline flex items-center gap-1 cursor-pointer ml-2"
                         >
                           {t('toolSandbox.viewLedgerGrid')} <ArrowUpRight aria-hidden="true" size={14} />
                         </button>
                       )}
                     </div>
                   </div>

                   <div ref={scrollResultsRef} role="region" aria-label={t('toolSandbox.scrollableToolResults')} className="overflow-x-auto">
                     <div className="sticky left-0 flex gap-2 w-fit pb-2">
                       <button type="button" aria-label={t('toolSandbox.moveResultsLeft')} className="min-h-11 min-w-11 px-3 border border-white/20 rounded text-[var(--faint)]" onClick={() => scrollResultsRef.current?.scrollBy({left: -240, behavior: 'smooth'})}>←</button>
                       <button type="button" aria-label={t('toolSandbox.moveResultsRight')} className="min-h-11 min-w-11 px-3 border border-white/20 rounded text-[var(--faint)]" onClick={() => scrollResultsRef.current?.scrollBy({left: 240, behavior: 'smooth'})}>→</button>
                     </div>
                     <RowTable
caption={t('toolSandbox.toolResults')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs text-[var(--faint)]"}
headRowClassName={"border-b border-white/10 text-xs uppercase font-bold text-[var(--muted)]"}
bodyClassName={"divide-y divide-white/5 font-mono"}
rows={withStableKeys(results.rows, row => JSON.stringify(
                           row.id != null ? ['id', row.id] : tableColumns.map(col => [col.key, String(row[col.key] ?? '')])
                         ))}
rowKey={({ key }) => key}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"hover:bg-white/5 transition-colors"}
columns={[
...tableColumns.map(col => ({ key: col.key, header: col.label, headClassName: "py-2.5 px-3 whitespace-nowrap", className: "py-2.5 px-3 whitespace-nowrap " + (['amount', 'grossSales', 'taxableSales', 'taxCollected', 'taxDue', 'budget', 'actual', 'variance', 'balance', 'debit', 'credit', 'gross', 'net', 'taxes', 'employerBurden', 'liability'].includes(col.key) ? "font-bold text-[var(--text)]" : ""), cell: ({ item: row }: { item: Record<string, unknown> }) => {
                               const val = row[col.key];
                               const isFlagType = col.key === 'type';
return (isFlagType ? (
                                     <span className={val === 'Exact' ? 'text-[var(--neg)] font-bold' : 'text-[var(--warn)] font-medium'}>
                                       {(val as React.ReactNode) || t('toolSandbox.flagged')}
                                     </span>
                                   ) : (
                                     val !== undefined && val !== null ? String(val) : '-'
                                   )); } }))
]}
/>
                   </div>
                 </div>
               )}
           </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
