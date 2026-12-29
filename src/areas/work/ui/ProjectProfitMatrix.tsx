import ChartFrame, { ChartTooltip, type ChartRow } from '../../../components/charts/ChartFrame';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { formatDollars } from '../../../lib/moneyFormat';
import { isGridNavKey, moveGridFocus, startGridFocus, type GridFocus } from '../../../lib/ledgerGridNav';


import { motion } from 'motion/react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar } from 'recharts';
import { TrendingUp } from 'lucide-react';
import { cn } from '../../../lib/utils';

import { useCommandDispatcher } from '../../../hooks/useSystemContext';
import { chartColor, chartColors, chartTick } from '../../../lib/chartPalette';
import { intelligenceWords } from '../../../locales/areas/intelligence';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { screenLocale } from '../../../lib/monthTitle';

interface ProjectProfitMatrixProps {
 projectStats: { id: string; name: string; profit: number; margin: number; expense: number }[];
 onAction: ReturnType<typeof useCommandDispatcher>['handleAction'];
}

function ProjectProfitKeyboardChart({ title, rows, currency, onSelect, children }: {
  title: string; rows: ChartRow[]; currency?: string; onSelect: (projectId: string) => void; children: ReactNode;
}) {
  const t = useArea(intelligenceWords);
  const id = useId();
  const regionRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<GridFocus | null>(null);
  const latest = useRef({ rows, focus, onSelect });
  useEffect(() => {
    latest.current = { rows, focus, onSelect };
  });
  useEffect(() => {
    const node = regionRef.current;
    if (!node) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target !== node || event.altKey || event.ctrlKey || event.metaKey) return;
      const state = latest.current;
      if (event.key === 'Escape') {
        if (!state.focus) return;
        event.preventDefault();
        setFocus(null);
        return;
      }
      if (!state.rows.length) return;
      if (!state.focus) {
        if (!isGridNavKey(event.key)) return;
        const started = startGridFocus(state.rows, ['profit'], event.key === 'End' || event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? 'end' : 'start');
        if (!started) return;
        event.preventDefault();
        setFocus(started);
        return;
      }
      if (isGridNavKey(event.key)) {
        event.preventDefault();
        setFocus(moveGridFocus(state.focus, event.key, ['profit'], state.rows));
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const project = state.rows[state.focus.index];
        if (project?.id) state.onSelect(String(project.id));
      }
    };
    node.addEventListener('keydown', onKeyDown);
    return () => node.removeEventListener('keydown', onKeyDown);
  }, []);
  const selected = focus ? rows[focus.index] : undefined;
  const selectedText = selected
    ? `${String(selected.label ?? selected.name ?? '')}: ${t('projectProfitMatrix.profit')} ${formatDollars(Number(selected.profit ?? 0), currency)}`
    : '';
  return <div ref={regionRef} role="region" aria-label={t('projectProfitMatrix.profitChartKeyboard', { title })} aria-describedby={`${id}-keyboard-help`} tabIndex={0} className="h-full w-full">
    {children}
    <p id={`${id}-keyboard-help`} className="sr-only">{t('projectProfitMatrix.chartKeyboardHelp')}</p>
    {selectedText && <p role="status" aria-live="polite" aria-label={selectedText} className="sr-only">{selectedText}</p>}
  </div>;
}

export function ProjectProfitMatrix({ projectStats, onAction }: ProjectProfitMatrixProps) {
 const t = useArea(intelligenceWords);
 const currency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
 const rows = projectStats.map(row => ({...row,label:row.name}));
 return (<motion.div
                key="roi"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                className="space-y-5"
              >
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                   <div className="min-w-0">
                     <ChartFrame title={t('projectProfitMatrix.projectRawRevenueProfitMatrix')} rows={rows} currency={currency} series={[{key:'profit',name:t('projectProfitMatrix.profit'),unit:'majorMoney'}]}>
                       {({rows:visible,hidden}) => <ProjectProfitKeyboardChart title={t('projectProfitMatrix.projectRawRevenueProfitMatrix')} rows={visible} currency={currency} onSelect={projectId => onAction('filter_project', { projectId })}><ResponsiveContainer width="100%" height="100%"><BarChart data={visible} onClick={event => { const project = event?.activePayload?.[0]?.payload; if (project?.id) onAction('filter_project',{projectId:project.id}); }}>
                         <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} /><XAxis dataKey="label" tick={chartTick} /><YAxis tick={chartTick} />
                         <Tooltip content={<ChartTooltip currency={currency} series={[{key:'profit',name:t('projectProfitMatrix.profit'),unit:'majorMoney'}]} />} />
                         <Bar dataKey="profit" name="Profit" fill={chartColors.profit} hide={hidden.has('profit')} />
                       </BarChart></ResponsiveContainer></ProjectProfitKeyboardChart>}
                     </ChartFrame>
                     <p className="text-sm text-[var(--muted)]">{t('projectProfitMatrix.clickColumnsFilterTransactionsProject')}</p>
                   </div>
                   <ChartFrame title={t('projectProfitMatrix.relativeProfitMargins')} rows={rows} series={[{key:'margin',name:t('projectProfitMatrix.operationalMargin'),unit:'percent'}]}>
                     {({rows:visible,hidden}) => <ResponsiveContainer width="100%" height="100%"><AreaChart data={visible}>
                       <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} /><XAxis dataKey="label" tick={chartTick} /><YAxis tick={chartTick} tickFormatter={value => `${value}%`} />
                       <Tooltip content={<ChartTooltip series={[{key:'margin',name:t('projectProfitMatrix.operationalMargin'),unit:'percent'}]} />} />
                       <Area dataKey="margin" name="Operational Margin" stroke={chartColor(5)} fill={chartColor(5)} fillOpacity={0.12} hide={hidden.has('margin')} />
                     </AreaChart></ResponsiveContainer>}
                   </ChartFrame>
                </div>

                {/* Strategic Profitability List */}
                <div className="p-5 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-3xs">
                   <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider mb-3">{t('projectProfitMatrix.enterpriseSegmentAllocationsPerformance')}</h3>
                   <div className="space-y-2">
                      {projectStats.map(p => (
                         <div key={p.id} className="flex flex-col sm:flex-row sm:items-center justify-between p-3 bg-[var(--ink)]/50 border border-[var(--line)]/60 rounded-xl hover:bg-[var(--surface)]/40 transition-colors gap-3">
                            <div className="flex items-center gap-3">
                               <div className="w-6 h-6 rounded bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30 flex items-center justify-center shrink-0">
                                  <TrendingUp aria-hidden="true" size={11} className="stroke-[2.5px]" />
                               </div>
                               <div>
                                  <p className="text-xs font-bold text-[var(--text)]">{p.name}</p>
                                  <p className="text-xs text-[var(--muted)] mt-0.5 leading-none">
                                     {fillNodes(t('projectProfitMatrix.operatingProfitBounds'), { part: <span className="font-semibold text-[var(--text)] whitespace-nowrap">${p.profit.toLocaleString(screenLocale())}</span> })}
                                  </p>
                               </div>
                            </div>
                            
                            {/* Project profitability indicators */}
                            <div className="flex items-center gap-4">
                               <div className="flex flex-col items-end text-right">
                                  <span className="text-xs font-extrabold text-[var(--text)]">{t('projectProfitMatrix.margin', { margin: p.margin.toFixed(1) })}</span>
                                  <span className="text-xs text-[var(--muted)] uppercase tracking-wider">{t('projectProfitMatrix.ratioYield')}</span>
                               </div>
                               <span className={cn(
                                 "text-xs font-black tracking-wider uppercase px-2 py-0.5 rounded border shadow-3xs",
                                 p.margin > 30 ? "bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30" : "bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)]"
                               )}>
                                 {p.margin > 30 ? t('projectProfitMatrix.efficient') : t('projectProfitMatrix.stable')}
                               </span>
                            </div>
                         </div>
                      ))}
                      {projectStats.length === 0 && (
                        <p className="text-center text-xs text-[var(--muted)] font-mono py-6">{t('projectProfitMatrix.noEnterpriseSegmentsCategorizedInside')}</p>
                      )}
                   </div>
                </div>
              </motion.div>);
}
