import { minorToMajor } from '../../lib/currencyMinorUnits';
import { projectResults } from '../../lib/projectResults';
import ChartFrame, { ChartTooltip } from '../charts/ChartFrame';
import { D3LedgerVisualizer } from './D3LedgerVisualizer';
import { CHANNELS } from './intelligenceChannels';
import IntelligenceChannelGroup from './IntelligenceChannelGroup';
import { ProjectProfitMatrix } from './ProjectProfitMatrix';

import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ResponsiveContainer, Radar, RadarChart, PolarGrid, PolarAngleAxis, Tooltip } from 'recharts';
import { ShieldCheck, Target, Download, Maximize2, Minimize2, BrainCircuit, Info, ChevronRight, Sparkles, Menu, X, Search, Calendar, Flame, Loader2 } from 'lucide-react';
import { cn, formatCurrency } from '../../lib/utils';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuditTelemetry } from '../../hooks/useAuditTelemetry';

import { useUIStore } from '../../stores/useUIStore';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import ForensicAuditor from '../reporting/ForensicAuditor';
import PivotSheet from '../ledger/PivotSheet';
import BudgetManager from '../planning/BudgetManager';
import TaxManager from '../finance/TaxManager';
import Consolidation from '../finance/Consolidation';
import ToolSandbox from '../platform/ToolSandbox';
import FinancialCalculatorView from './FinancialCalculatorView';
import { FINANCIAL_ALGORITHMS } from '../../lib/financial-algorithms';
import { ANALYTICAL_LENSES_REGISTRY, LENS_COMPONENTS } from '../../config/registry';
import { ViewErrorBoundary } from '../common/ViewErrorBoundary';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { percentWidthStyle, percentOf } from '../../lib/percentBar';
import { chartColor, chartColors } from '../../lib/chartPalette';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

// -------------------------------------------------------------
// Interactive D3 Ledger Volumetric Flow & Activity Visualizer
// -------------------------------------------------------------

// -------------------------------------------------------------
// Core Redesigned Analytical Channels
// -------------------------------------------------------------
export default function AnalyticalCenter() {
  const t = useArea(intelligenceWords);
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const accounts = useMemo(() => {
    return computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  }, [computedAccounts, rawAccounts]);
  const projects = useLedgerStore(s => s.projects);
  useLedgerStore(s => s.bills);
  useLedgerStore(s => s.invoices);
  useLedgerCollections('bills', 'invoices');
  useUIStore(s => s.filterCriteria);
  const { handleAction: onAction } = useCommandDispatcher();
  const passedMetrics = useAuditTelemetry(transactions, accounts);
  
  const activeChannel = useUIStore(state => state.activeIntelChannel);
  const setActiveChannel = useUIStore(state => state.setActiveIntelChannel);
  const [timeRange, setTimeRange] = useState(30);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  const language = useUIStore(state => state.language);
  const isFocusMode = useUIStore(state => state.isFocusMode);
  const dimensionNodes = useLedgerStore(state => state.dimensionNodes);
  const integrityStatus = useLedgerStore(state => state.integrityStatus);
  const budgets = useLedgerStore(state => state.budgets);
  useLedgerCollections('budgets');
  
  // High efficiency metrics calculations
  const metrics = useAuditTelemetry(transactions, accounts, timeRange, (timeRange === 30) ? passedMetrics : undefined);

  // Active channel attributes lookup
  const activeChannelDef = useMemo(() => {
    for (const group of CHANNELS) {
      const match = group.items.find((item) => item?.id === activeChannel);
      if (match) return match;
    }
    return CHANNELS[0].items[0];
  }, [activeChannel]);

  // Compute stats for Projects
  const projectStats = useMemo(() => {
    const results = projectResults(projects, transactions, accounts, dimensionNodes || [], bookCurrency);
    return projects.map(p => {
      const { incomeCents, expenseCents, actualCents } = results[p.id];
      const margin = incomeCents > 0 ? percentOf(actualCents, incomeCents) : 0;
      return { id: p.id, name: p.name, profit: minorToMajor(actualCents, bookCurrency), margin, expense: minorToMajor(expenseCents, bookCurrency) };
    }).sort((a, b) => b.profit - a.profit);
  }, [projects, transactions, accounts, dimensionNodes, bookCurrency]);

  // Recharts Radar metric calculation elements
  const radarData = useMemo(() => [
    { subject: t('intelligenceCenter.liquidity'), A: Math.min(100, (metrics?.kpis?.currentRatio || 0) * 45), fullMark: 100 },
    { subject: t('intelligenceCenter.efficiency'), A: metrics?.kpis?.yieldEfficiency || 0, fullMark: 100 },
    { subject: t('intelligenceCenter.margin'), A: metrics?.kpis?.grossMargin || 0, fullMark: 100 },
    { subject: t('intelligenceCenter.velocity'), A: Math.min(100, (metrics?.kpis?.cashVelocity || 0) * 55), fullMark: 100 },
    { subject: t('intelligenceCenter.integrity'), A: metrics?.kpis?.complianceScore || 0, fullMark: 100 },
    { subject: t('intelligenceCenter.stability'), A: metrics?.kpis?.healthScore || 0, fullMark: 100 },
  ], [metrics, t]);

  const filteredChannels = useMemo(() => {
    return CHANNELS.map(g => ({
      ...g,
      allItems: g.items,
      items: g.items.filter((i) =>
        i?.label?.en?.toLowerCase().includes(searchTerm.toLowerCase()) || 
        i?.desc?.en?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (i?.label?.he && i.label.he.includes(searchTerm))
      )
    })).filter(g => g.items.length > 0);
  }, [searchTerm]);

  const activeChannelName = activeChannelDef ? ((activeChannelDef.label && (activeChannelDef.label[language] || activeChannelDef.label['en'])) || (activeChannelDef).name || activeChannelDef.id) : '';

  if (!activeChannelDef) {
    return null;
  }

  return (
    <div className="flex flex-col lg:flex-row h-full min-h-[660px] overflow-hidden bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-sm relative text-[var(--text)] font-sans">
      
      {/* -------------------------------------------------------------
          Smart localized CSS adjustment to style nested modules flawlessly
          ------------------------------------------------------------- */}
      <style>{`
        /* Local scrollbar styles & pristine lens containers */
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: var(--muted);
          border-radius: 20px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: var(--muted);
        }
      `}</style>

      {/* -------------------------------------------------------------
          1. Sidebar (Master Panel) - Pristine Layout
          ------------------------------------------------------------- */}
      {!isFocusMode && (
        <aside className="lg:w-72 border-r border-[var(--line)] bg-[var(--surface)] hidden lg:flex flex-col h-full overflow-hidden shrink-0">
          
          {/* Executive identity header */}
          <div className="p-4 border-b border-[var(--line)] bg-[var(--panel)] shrink-0 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 bg-[var(--brass)] text-[var(--ink)] rounded-lg flex items-center justify-center shrink-0 shadow-xs font-bold">
                  <Target aria-hidden="true" size={14} className="stroke-[2.5px]" />
                </div>
                <div>
                  <h2 className="text-xs font-bold text-[var(--text)] leading-snug">{t('intelligenceCenter.advancedOverview')}</h2>
                  <p className="text-xs font-mono font-medium text-[var(--muted)]">{t('intelligenceCenter.financialMetrics')}</p>
                </div>
              </div>
              
              {/* Stability Node Pulse */}
              <div className="flex items-center gap-1 bg-[var(--pos)]/10 border border-[var(--pos)]/30/20 px-2 py-0.5 rounded-full select-none">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--pos)]/10 opacity-60"></span>
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[var(--pos)]"></span>
                </span>
                <span className="text-xs font-mono font-bold tracking-wide text-[var(--pos)] uppercase">{t('intelligenceCenter.live')}</span>
              </div>
            </div>

            {/* Instant Filter Box */}
            <div className="relative">
              <input aria-label={t('intelligenceCenter.searchAnalyticsAuditing')}
                type="text"
                placeholder={t('intelligenceCenter.searchAnalyticsAuditing2')}
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="input-field w-full text-xs px-3 py-1.5 pl-8 bg-[var(--surface)] border border-[var(--line)] focus:border-[var(--focus)] focus:outline-none rounded-lg transition-all text-[var(--text)] placeholder:text-[var(--faint)]"
              />
              <Search aria-hidden="true" size={12} className="absolute left-2.5 top-2.5 text-[var(--muted)]" />
              {searchTerm && (
                <button type="button" aria-label={t('intelligenceCenter.clearSearch')} onClick={() => setSearchTerm('')} className="absolute right-2 top-1.5 text-[var(--muted)] hover:text-[var(--text)] font-mono text-xs px-1">
                  ×
                </button>
              )}
            </div>
          </div>

          {/* Categorized Options List as Cards */}
          <div className="flex-1 overflow-y-auto p-3 space-y-4 custom-scrollbar select-none">
            {filteredChannels.map(group => (
              <IntelligenceChannelGroup key={group.group.en} variant="panel" group={group.group} allItems={group.allItems} items={group.items}
                activeChannel={activeChannel} language={language} onSelect={setActiveChannel} />
            ))}
            
            {filteredChannels.length === 0 && (
              <p className="text-center text-xs text-[var(--muted)] font-mono py-6">{t('intelligenceCenter.noSpecificIntelligenceLensesMatched')}</p>
            )}
          </div>
          
          {/* Sidebar Footer with Workspace Stats summary info */}
          <div className="p-3 border-t border-[var(--line)] bg-[var(--panel)] shrink-0 text-xs space-y-1 font-mono text-[var(--muted)]">
             <div className="flex items-center justify-between">
               <span>{t('intelligenceCenter.totalTransactions')}</span>
               <span className="font-bold text-[var(--text)] tabular-nums">{t('intelligenceCenter.items', { count: transactions.length })}</span>
             </div>
             <div className="flex items-center justify-between">
               <span>{t('intelligenceCenter.activeAccounts')}</span>
               <span className="font-bold text-[var(--text)] tabular-nums">{t('intelligenceCenter.nodes', { count: accounts.length })}</span>
             </div>
          </div>
        </aside>
      )}

      {/* -------------------------------------------------------------
          2. Main Workspace Detail View (Pristine Canvas)
          ------------------------------------------------------------- */}
      <div className="flex-1 flex flex-col min-w-0 min-h-full bg-[var(--surface)]">
        
        {/* Dynamic header toolbar */}
        <header className="px-5 py-3 border-b border-[var(--line)] flex items-center justify-between shrink-0 bg-[var(--ink)]/50">
          <div className="flex items-center gap-3">
            {/* Mobile menu trigger */}
            <button aria-label={t('intelligenceCenter.toggleMenu')}
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)} 
              className="lg:hidden p-1.5 border border-[var(--line)] hover:bg-[var(--surface)] text-[var(--muted)] rounded-lg shrink-0 cursor-pointer"
              title={t('intelligenceCenter.toggleMenu')}
            >
              <Menu aria-hidden="true" size={14} />
            </button>

            {/* Display active state details */}
            <div className="space-y-0.5">
              <div className="flex items-center gap-1">
                <span className="text-xs font-bold text-[var(--brass-text)] uppercase tracking-widest">{(activeChannelDef).badge || t('intelligenceCenter.pro')}</span>
                <ChevronRight aria-hidden="true" size={10} className="text-[var(--faint)]" />
                <span className="text-xs font-semibold text-[var(--faint)] uppercase tracking-wider">{t('intelligenceCenter.lens', { id: activeChannelDef.id })}</span>
              </div>
              <h1 className="text-sm font-bold tracking-tight text-[var(--text)] flex items-center gap-1.5 leading-none">
                <activeChannelDef.icon size={14} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] shrink-0" />
                <span>{activeChannelName}</span>
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Time interval selection pills */}
            <div className="flex bg-[var(--surface)] dark:bg-[var(--elevated)] p-0.5 rounded-lg border border-[var(--line)]/80 shrink-0">
              {[30, 90, 365].map(days => (
                <button
                  key={days}
                  onClick={() => setTimeRange(days)}
                  className={cn(
                    "px-2.5 py-0.5 rounded-md text-xs font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap",
                    timeRange === days ? "bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] shadow-3xs" : "text-[var(--muted)] hover:text-[var(--text)]"
                  )}
                >
                  {days}D
                </button>
              ))}
            </div>

            {/* Minimal focus controller */}
            <button aria-label={isFocusMode ? t('intelligenceCenter.standardWorkspaceView') : t('intelligenceCenter.maximizeIntelligenceLens')}
              onClick={() => onAction?.('toggle-focus-mode')}
              title={isFocusMode ? t('intelligenceCenter.standardWorkspaceView') : t('intelligenceCenter.maximizeIntelligenceLens')}
              className="p-1.5 border border-[var(--line)] hover:bg-[var(--ink)] rounded-lg text-[var(--muted)] hover:text-[var(--text)] shadow-3xs cursor-pointer transition-all shrink-0"
            >
              {isFocusMode ? <Minimize2 aria-hidden="true" size={12} /> : <Maximize2 aria-hidden="true" size={12} />}
            </button>

            {/* Export data trigger */}
            <button 
              onClick={() => onAction?.('export', { transactions })} 
              className="px-2.5 py-1.5 bg-[var(--surface)] hover:bg-[var(--brass)] hover:text-[var(--on-brass)] text-[var(--text)] rounded-lg text-xs font-bold uppercase tracking-wider transition-all shadow-3xs flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Download aria-hidden="true" size={10} />
              <span>{t('intelligenceCenter.export')}</span>
            </button>
          </div>
        </header>

        {/* -------------------------------------------------------------
            3. Workspace Canvas View: Unified, single scrolling layer
            ------------------------------------------------------------- */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 custom-scrollbar bg-[var(--ink)]/30 lens-canvas-wrapper">
          
          {isFocusMode && (
            <div className="mb-4 px-4 py-2 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-xl flex items-center justify-between gap-3 text-xs animate-in slide-in-from-top-1 shadow-3xs">
              <div className="flex items-center gap-2">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--brass)] opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[var(--brass)]"></span>
                </span>
                <span className="font-semibold text-[var(--brass-text)]">{t('intelligenceCenter.focusedIntelligenceChannelCanvasSidebar')}</span>
              </div>
              <button 
                onClick={() => onAction?.('toggle-focus-mode')}
                className="text-xs font-extrabold uppercase text-[var(--brass-text)] hover:text-[var(--brass-text)] underline leading-none cursor-pointer"
              >
                {t('intelligenceCenter.restoreSidebar')}
              </button>
            </div>
          )}

          <AnimatePresence mode="wait">
            
            {/* ----------------- HEALTH RADAR OVERVIEW ----------------- */}
            {activeChannel === 'radar' && (
              <motion.div
                key="radar"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                className="space-y-5"
              >
                {/* Re-engineered Bento Grid metrics readout (Highly visual, clean) */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  
                  {/* Card 1: Integrity */}
                  <div className="p-4 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs flex flex-col justify-between hover:border-[var(--line)] transition-colors">
                    <div className="flex items-center justify-between text-[var(--muted)] mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('intelligenceCenter.dataIntegrity')}</span>
                      <ShieldCheck aria-hidden="true" size={14} className="text-[var(--pos)]" />
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-lg font-black text-[var(--text)] leading-none">
                        {integrityStatus.isConsistent ? t('intelligenceCenter.verified') : t('intelligenceCenter.variance')}
                      </p>
                      <p className="text-xs text-[var(--muted)] font-mono tracking-tight leading-normal">
                        {t('intelligenceCenter.secureTraceLogs', { count: transactions.length })}
                      </p>
                    </div>
                  </div>

                  {/* Card 2: Enterprise Viability Score */}
                  <div className="p-4 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs flex flex-col justify-between hover:border-[var(--line)] transition-colors">
                    <div className="flex items-center justify-between text-[var(--muted)] mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider">{t('intelligenceCenter.healthScore')}</span>
                      <Sparkles aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-lg font-black text-[var(--text)] leading-none">
                        {metrics?.kpis?.healthScore || 0}%
                      </p>
                      {/* Metric visual micro-progress bar */}
                      <div className="w-full h-1 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-[var(--brass)] rounded-full transition-all duration-300"
                          style={percentWidthStyle(metrics?.kpis?.healthScore || 0)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Card 3: Cash Solvent Runway */}
                  <div className="p-4 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs flex flex-col justify-between hover:border-[var(--line)] transition-colors">
                    <div className="flex items-center justify-between text-[var(--muted)] mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider">{t('intelligenceCenter.estimatedRunway')}</span>
                      <Calendar aria-hidden="true" size={14} className="text-[var(--warn)]" />
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-lg font-black text-[var(--text)] leading-none whitespace-nowrap">
                        {t('intelligenceCenter.months', { months: metrics.kpis.runwayMonths.toFixed(1) })}
                      </p>
                      <p className="text-xs text-[var(--muted)] font-mono tracking-tight leading-normal whitespace-nowrap truncate">
                        {t('intelligenceCenter.moBurn', { amount: formatCurrency(Math.round(metrics.kpis.burnRate * 30), bookCurrency) })}
                      </p>
                    </div>
                  </div>

                  {/* Card 4: Index Volatility */}
                  <div className="p-4 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs flex flex-col justify-between hover:border-[var(--line)] transition-colors">
                    <div className="flex items-center justify-between text-[var(--muted)] mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider">{t('intelligenceCenter.trendVolatility')}</span>
                      <Flame aria-hidden="true" size={14} className="text-[var(--neg)]" />
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-lg font-black text-[var(--text)] leading-none">
                        {metrics.kpis.volatility.toFixed(1)}%
                      </p>
                      <p className="text-xs text-[var(--muted)] font-mono tracking-tight leading-normal">
                        {t('intelligenceCenter.cashflowTrendDeviation')}
                      </p>
                    </div>
                  </div>

                </div>

                {/* Primary Radar grid + Insights (Side-by-Side Bento) */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                  
                  {/* Radar Performance Web Grid */}
                  <div className="xl:col-span-7 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl p-5 flex flex-col justify-between shadow-3xs min-h-[420px]">
                     <div className="pb-3 border-b border-[var(--line)] flex items-center justify-between">
                        <div>
                           <h2 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider">{t('intelligenceCenter.metricDistributionWeb')}</h2>
                           <p className="text-xs text-[var(--muted)]">{t('intelligenceCenter.comparativeMetricsAcrossBaselineDimensions')}</p>
                        </div>
                     </div>
                     
                     <ChartFrame title={t('intelligenceCenter.metricDistributionData')} rows={radarData.map(row => ({id:row.subject,label:row.subject,A:row.A}))} series={[{key:'A',name:t('intelligenceCenter.metricsView'),unit:'number'}]}>
                       {({rows,hidden}) =>
                        <ResponsiveContainer width="100%" height={230}>
                          <RadarChart cx="50%" cy="50%" outerRadius="75%" data={rows}>
                            <Tooltip content={<ChartTooltip series={[{key:'A',name:t('intelligenceCenter.metricsView'),unit:'number'}]} />} />
                            <PolarGrid stroke={chartColors.grid} />
                            <PolarAngleAxis dataKey="label" tick={{ fontSize: 9, fontWeight: 700, fontFamily: 'Inter', fill: chartColors.axis }} />
                            <Radar
                              hide={hidden.has('A')} name="Metrics View"
                              dataKey="A"
                              stroke={chartColor(0)}
                              fill={chartColor(0)}
                              fillOpacity={0.06}
                            />
                          </RadarChart>
                        </ResponsiveContainer>
                       }
                     </ChartFrame>

                     <div className="pt-3 border-t border-[var(--line)] grid grid-cols-3 gap-2 text-center bg-[var(--ink)]/50 -mx-5 -mb-5 rounded-b-2xl p-3">
                        <div>
                           <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{t('intelligenceCenter.quickLiquidity')}</p>
                           <p className="text-xs font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)] mt-0.5">{(metrics?.kpis?.currentRatio || 0).toFixed(2)}x</p>
                        </div>
                        <div>
                           <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{t('intelligenceCenter.compliance')}</p>
                           <p className="text-xs font-bold text-[var(--pos)] mt-0.5">{metrics?.kpis?.complianceScore || 0}%</p>
                        </div>
                        <div>
                           <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{t('intelligenceCenter.yieldFactor')}</p>
                           <p className="text-xs font-bold text-[var(--text)] mt-0.5">{metrics?.kpis?.yieldEfficiency || 0}%</p>
                        </div>
                     </div>
                  </div>

                  {/* Refined clean actionable summary list (Clean typography) */}
                  <div className="xl:col-span-5 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl p-5 shadow-3xs h-[420px] flex flex-col justify-between">
                     <div className="space-y-4">
                        <div className="flex items-center gap-2 pb-2.5 border-b border-[var(--line)]">
                          <BrainCircuit aria-hidden="true" size={15} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] shrink-0" />
                          <h2 className="text-xs font-extrabold text-[var(--text)] uppercase tracking-wider">{t('intelligenceCenter.keyMetricsSummary')}</h2>
                        </div>
                        
                        <div className="space-y-3.5">
                           {[
                             { 
                               title: t('intelligenceCenter.runwayEstimate'), 
                               text: t('intelligenceCenter.estimatedReservesSupportMonthsActivity', { runwayMonths: metrics.kpis.runwayMonths.toFixed(1) }), 
                               status: metrics.kpis.runwayMonths < 6 ? 'WARNING' : 'STABLE',
                               color: metrics.kpis.runwayMonths < 6 ? 'border-[var(--warn-line)]' : 'border-[var(--pos)]/30'
                             },
                             { 
                               title: t('intelligenceCenter.averageBurnRate'), 
                               text: t('intelligenceCenter.averageOperationalBurnSitsMo', { amount: formatCurrency((metrics.kpis.burnRate * 30), bookCurrency) }), 
                               status: 'AUDITED',
                               color: 'border-[var(--brass)]'
                             },
                             { 
                               title: t('intelligenceCenter.anomalyWarnings'), 
                               text: metrics.anomalies.length > 0 
                                 ? t('intelligenceCenter.identifiedPotentialBalanceDeviationsForensic', { count: metrics.anomalies.length })
                                 : t('intelligenceCenter.zeroRecordIntegrityDeviationsFound'), 
                               status: metrics.anomalies.length > 0 ? 'ALERT' : 'PASS',
                               color: metrics.anomalies.length > 0 ? 'border-[var(--neg)]/30' : 'border-[var(--pos)]/30'
                             }
                           ].map((item) => (
                             <div key={item.title} className={cn("p-2.5 border-l-2 bg-[var(--ink)]/50 rounded-r-lg space-y-1.5 transition-all hover:bg-[var(--ink)]", item.color)}>
                               <div className="flex items-center justify-between">
                                 <span className="text-xs font-bold text-[var(--text)]">{item.title}</span>
                                 <span className="text-xs font-mono font-black tracking-wider uppercase bg-[var(--surface)] border px-1.5 py-0.5 rounded-sm text-[var(--muted)]">
                                   {stateWord(item.status)}
                                 </span>
                               </div>
                               <p className="text-xs font-medium leading-relaxed text-[var(--muted)]">
                                 {item.text}
                               </p>
                             </div>
                           ))}
                        </div>
                     </div>

                     <div className="p-3 bg-[var(--brass-soft)] border border-[var(--brass-line)]/65 rounded-xl flex items-start gap-2.5">
                        <Info aria-hidden="true" size={13} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] shrink-0 mt-0.5" />
                        <p className="text-xs text-[var(--brass-text)] font-medium leading-relaxed">
                          {t('intelligenceCenter.analysisComputedLocallyBasedTransactions')}
                        </p>
                     </div>
                  </div>

                </div>

                {/* Volumetric Interactive Live Graph */}
                <D3LedgerVisualizer data={transactions} />

              </motion.div>
            )}

            {/* ----------------- ROI PROFITABILITY MATRIX ----------------- */}
            {activeChannel === 'roi' && (
              <ProjectProfitMatrix key="roi" projectStats={projectStats} onAction={onAction} />
            )}

            {/* ----------------- FORENSIC AUDITOR ----------------- */}
            {activeChannel === 'forensics' && (
              <motion.div
                key="forensics"
                initial={{ opacity: 0, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.99 }}
              >
                <ForensicAuditor isEmbedded={true} />
              </motion.div>
            )}

            {/* ----------------- ENTITY CONSOLIDATION ----------------- */}
            {activeChannel === 'entities' && (
              <motion.div
                key="entities"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <Consolidation />
              </motion.div>
            )}

            {/* ----------------- PIVOT SHEET ----------------- */}
            {activeChannel === 'pivot' && (
              <motion.div
                key="pivot"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <PivotSheet transactions={transactions} isEmbedded={true} />
              </motion.div>
            )}

            {/* ----------------- BUDGET ANALYSIS ----------------- */}
            {activeChannel === 'budgets' && (
              <motion.div
                key="budgets"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <BudgetManager />
              </motion.div>
            )}

            {/* ----------------- TAX NEXUS & MANAGEMENT ----------------- */}
            {activeChannel === 'nexus' && (
              <motion.div
                key="nexus"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <TaxManager />
              </motion.div>
            )}

            {/* ----------------- FINANCIAL CALCULATORS & LENSES ----------------- */}
            {['breakeven', 'compound', 'rule72', 'ltv', 'npv', 'cac', 'wacc', 'roas', 'caprate', 'ratios', 'ebitda'].includes(activeChannel) && (
              <motion.div
                key={activeChannel}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
              >
                <FinancialCalculatorView type={activeChannel as React.ComponentProps<typeof FinancialCalculatorView>['type']} />
              </motion.div>
            )}

            {/* ----------------- ALGORITHM TOOL SANDBOX ----------------- */}
            {FINANCIAL_ALGORITHMS[activeChannel] && (
              <ViewErrorBoundary viewName={FINANCIAL_ALGORITHMS[activeChannel]?.name || t('intelligenceCenter.algorithmSandbox')}>
                <ToolSandbox 
                  toolId={activeChannel} 
                  toolName={FINANCIAL_ALGORITHMS[activeChannel]?.name || t('intelligenceCenter.algorithmSandbox')} 
                  onClose={() => setActiveChannel('radar')} 
                />
              </ViewErrorBoundary>
            )}

            {/* ----------------- DYNAMIC REGISTRY REFERRED LENSES ----------------- */}
            {activeChannel !== 'radar' && activeChannel !== 'roi' && activeChannel !== 'forensics' && activeChannel !== 'entities' && activeChannel !== 'pivot' && activeChannel !== 'budgets' && activeChannel !== 'nexus' && !['breakeven', 'compound', 'rule72', 'ltv', 'npv', 'cac', 'wacc', 'roas', 'caprate', 'ratios', 'ebitda'].includes(activeChannel) && !FINANCIAL_ALGORITHMS[activeChannel] && (() => {
              const lensDef = ANALYTICAL_LENSES_REGISTRY.find(l => l.id === activeChannel);
              if (lensDef && lensDef.componentName) {
                const Component = LENS_COMPONENTS[lensDef.componentName];
                if (Component) {
                  return (
                    <motion.div
                      key={activeChannel}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="h-full"
                    >
                      <ViewErrorBoundary viewName={(lensDef)?.label?.en || lensDef.id || activeChannel}>
                        <React.Suspense fallback={
                          <div className="flex flex-col items-center justify-center p-16 space-y-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl min-h-[380px] text-center">
                            <Loader2 aria-hidden="true" className="w-7 h-7 text-[var(--brass-text)] animate-spin shrink-0" />
                            <p className="text-xs uppercase font-mono font-bold tracking-widest text-[var(--muted)]">{t('intelligenceCenter.restructuringLensComponent')}</p>
                          </div>
                        }>
                          <Component 
                            accounts={accounts} 
                            computedAccounts={accounts} 
                            budgets={budgets} 
                            projects={projects}
                            isEmbedded={true}
                          />
                        </React.Suspense>
                      </ViewErrorBoundary>
                    </motion.div>
                  );
                }
              }
              return (
                <div className="p-4 md:p-8 text-center bg-[var(--surface)] border border-[var(--line)] rounded-xl">
                  <p className="text-[var(--muted)] text-xs font-mono">{t('intelligenceCenter.selectChannelLensAlignTelemetry')}</p>
                </div>
              );
            })()}

          </AnimatePresence>
        </div>
      </div>

      {/* -------------------------------------------------------------
          4. Drawer/Sidebar for Mobile Layout Screen sizes
          ------------------------------------------------------------- */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <>
            {/* Backdrop overlay */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.45 }}
              exit={{ opacity: 0 }}
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden absolute inset-0 bg-[var(--surface)] z-40"
            />

            {/* Sliding navigation drawer */}
            <motion.div
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 220 }}
              className="lg:hidden absolute top-0 bottom-0 left-0 w-72 bg-[var(--surface)] z-50 shadow-xl border-r border-[var(--line)] flex flex-col h-full"
            >
              <div className="p-4 border-b border-[var(--line)] bg-[var(--ink)] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-1.5">
                  <Target aria-hidden="true" size={14} className="text-[var(--brass-text)] stroke-[2.5px]" />
                  <span className="text-xs font-bold text-[var(--text)] tracking-tight">{t('intelligenceCenter.advancedOverview')}</span>
                </div>
                <button aria-label={t('intelligenceCenter.closeIntelligenceMenu')}
                  onClick={() => setMobileMenuOpen(false)} 
                  className="p-1 border border-[var(--line)] hover:bg-[var(--surface)] rounded-lg text-[var(--muted)] cursor-pointer"
                >
                  <X aria-hidden="true" size={13} />
                </button>
              </div>

              {/* Channels navigation selector */}
              <div className="flex-1 overflow-y-auto p-3 space-y-4 custom-scrollbar select-none">
                {CHANNELS.map(group => (
                  <IntelligenceChannelGroup key={group.group.en} variant="drawer" group={group.group} allItems={group.items} items={group.items}
                    activeChannel={activeChannel} language={language} onSelect={id => { setActiveChannel(id); setMobileMenuOpen(false); }} />
                ))}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

    </div>
  );
}
