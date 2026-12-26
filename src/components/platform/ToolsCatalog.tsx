
import React, { useState, useEffect } from 'react';
import { 
  Library, 
  Search, 
  CheckCircle2, 
  Zap,
  Star,
  Flame,
  ArrowRight,
  AlertTriangle,
  CalendarCheck,
  TrendingDown,
  PiggyBank,
  Landmark,
  Wrench,
  Activity
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import ToolSandbox from './ToolSandbox';
import { FINANCIAL_ALGORITHMS } from '../../lib/financial-algorithms';
import { businessKinds } from '../../lib/businessKinds';
import { useAuthStore } from '../../stores/useAuthStore';
import { AlgorithmDefinition } from '../../lib/algorithms/types';
import { toolsWords } from '../../locales/areas/tools';
import { useArea } from '../../locales/useArea';

type ToolGroup = 'all' | 'speed-dial' | 'wrong' | 'month-end' | 'money' | 'afford' | 'tax' | 'setup';

const GROUP_LABELS: Record<ToolGroup, string> = {
  get all() { return toolsWords.t('toolsCatalog.all'); },
  get 'speed-dial'() { return toolsWords.t('toolsCatalog.speedDial'); },
  get wrong() { return toolsWords.t('toolsCatalog.somethingsWrong'); },
  get 'month-end'() { return toolsWords.t('toolsCatalog.itsMonthEnd'); },
  get money() { return toolsWords.t('toolsCatalog.wheresMoneyGoing'); },
  get afford() { return toolsWords.t('toolsCatalog.canIAfford'); },
  get tax() { return toolsWords.t('toolsCatalog.taxTime'); },
  get setup() { return toolsWords.t('toolsCatalog.setMeUp'); },
};
const CATEGORIES = Object.keys(GROUP_LABELS) as ToolGroup[];

const getMomentGroup = (algo: AlgorithmDefinition): Exclude<ToolGroup, 'all' | 'speed-dial'> => {
  const id = algo.id;
  const tags = (algo.tags || []).map(t => t.toLowerCase());
  const domain = (algo.domain || '').toLowerCase();
  const name = (algo.name || '').toLowerCase();

  // 1. Tax time
  if (
    ['1099-totals', '1099_totals', 'sales-tax-liability', 'sales_tax_liability', 'tax_deduction_scanner', 'tax-deduction-scanner', 'niche_3', 'fixed_asset_amortizer', '3', 'tax_set_aside'].includes(id) ||
    tags.some(t => t.includes('tax') || t.includes('1099')) ||
    name.includes('1099') || name.includes('sales tax')
  ) {
    return 'tax';
  }

  // 2. Something's wrong (Forensics, Audit, Anomalies, Duplicates, Policy Violations)
  if (
    ['find-my-error', 'find_my_error', 'forensics_duplicates', 'forensics_anomaly', 'forensics_anomaly_detection', 'benfords_law', 'forensics_benford', 'category_consistency', 'forensics_categorization_consistency', 'policy_violator', 'forensics_policy', 'duplicate-detection', 'anomaly-detection', 'category-consistency', 'localized_forensics', 'moat_1'].includes(id) ||
    domain === 'forensics' ||
    tags.some(t => t.includes('fraud') || t.includes('outlier') || t.includes('anomaly'))
  ) {
    return 'wrong';
  }
  
  // 3. It's month-end (Reconciliation, General Ledger, Payroll, Close, Working Capital / Aging)
  if (
    ['gl-detail', 'payroll-summary', 'working_capital_aging', 'working-capital-aging', 'ops_2', 'ops_6', 'subset_sum_recon', 'recon_1', 'silent_micro_close', 'bank-rec-summary', 'continuous-close', 'continuous_close', 'moat_2'].includes(id) ||
    name.includes('general ledger') || name.includes('payroll') || name.includes('close') || name.includes('reconciliation')
  ) {
    return 'month-end';
  }

  // 4. Can I afford it (Runway, Burn, Budget vs Actual, Monte Carlo, Solvency, Liquidity, CCC, Capital Budgeting)
  if (
    ['budget-vs-actual', 'runway_burn', 'cash-runway', 'planning_runway', 'planning_3', 'monte_carlo', 'monte-carlo', 'planning_4', 'wacc_capital', 'capital-budgeting', 'valuation_1', 'liquidity_stress', 'liquidity-stress', 'planning_5', 'altman-z-score', 'valuation_2', 'cash-conversion-cycle', 'ops_1', 'interest-rate-sensitivity', 'treasury_2', 'currency-exposure', 'treasury_1', 'valuation_3', 'niche_1'].includes(id) ||
    name.includes('budget') || name.includes('runway') || name.includes('solvency') || name.includes('liquidity') || name.includes('wacc')
  ) {
    return 'afford';
  }

  // 5. Set me up (Auto setup, Rule induction, NL entry grammar, Inference, Token weighting, Setup)
  if (
    ['zero_setup_books', 'auto_setup', 'ease_1', 'rule_induction', 'ops_3', 'rule-induction', 'cross_dimension_autofill', 'cross-dimension-inference', 'moat_3', 'nl_entry_grammar', 'nl_parser', 'nl-parser', 'ease_2', 'receipt_capture', 'ease_4', 'tf_idf', 'tf_idf_matching', 'system_1', 'fenwick_time_travel', '1', 'dimensional_ledger', '2'].includes(id) ||
    domain === 'system' ||
    name.includes('setup') || name.includes('induction')
  ) {
    return 'setup';
  }

  // 6. Where's the money going (Concentration, Profitability, Expense velocity, Churn, Subscriptions)
  return 'money'; // Default fallback
};

const getIconForGroup = (group: string) => {
  switch (group) {
    case 'wrong': return AlertTriangle;
    case 'month-end': return CalendarCheck;
    case 'money': return TrendingDown;
    case 'afford': return PiggyBank;
    case 'tax': return Landmark;
    case 'setup': return Wrench;
    default: return Activity;
  }
};

const TOOLS = Object.values(FINANCIAL_ALGORITHMS).map((algo) => {
  const group = getMomentGroup(algo);
  return {
    id: algo.id,
    name: algo.name,
    desc: algo.description,
    cat: group,
    implemented: true,
    requires: algo.requires || [],
    icon: getIconForGroup(group)
  };
});

const DEFAULT_SPEED_DIAL = ['duplicate-detection', 'anomaly-detection', 'benfords-law', 'working-capital-aging'];

export default function ToolsCatalog({ isEmbedded }: { isEmbedded?: boolean } = {}) {
  const words = useArea(toolsWords);
  const [activeCat, setActiveCat] = useState<ToolGroup>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [activeSandbox, setActiveSandbox] = useState<{ id: string, name: string } | null>(null);

  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const kinds = businessKinds(currentWorkspace);
  const isOneOf = (...some: string[]) => some.some(kind => kinds.includes(kind));

  const [speedDialIds, setSpeedDialIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('ledgerflow_speed_dial_tools');
      return saved ? JSON.parse(saved) : DEFAULT_SPEED_DIAL;
    } catch {
      return DEFAULT_SPEED_DIAL;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('ledgerflow_speed_dial_tools', JSON.stringify(speedDialIds));
    } catch (e) {
      console.error(e);
    }
  }, [speedDialIds]);

  const toggleSpeedDial = (e: React.MouseEvent, toolId: string) => {
    e.stopPropagation();
    setSpeedDialIds(prev => 
      prev.includes(toolId) ? prev.filter(id => id !== toolId) : [...prev, toolId]
    );
  };

  const speedDialTools = TOOLS.filter(t => speedDialIds.includes(t.id));

  // Determine relevance from the kinds of business. This is a simple heuristic for sorting.
  const isRelevant = (toolId: string) => {
    if (isOneOf('saas') && toolId.includes('saas')) return true;
    if (isOneOf('retail', 'multi_brand_ecommerce', 'regional_distributor') && toolId.includes('inventory')) return true;
    if (isOneOf('realestate') && toolId.includes('property')) return true;
    if (isOneOf('creative', 'software_agency') && toolId.includes('1099')) return true;
    return false; // Default: not boosted
  };

  const filteredTools = TOOLS.filter(t => {
    const matchesCat = activeCat === 'all' 
      ? true 
      : activeCat === 'speed-dial' 
        ? speedDialIds.includes(t.id) 
        : t.cat === activeCat;
    
    const matchesSearch = t.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                          t.desc.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesCat && matchesSearch;
  }).sort((a, b) => {
    // Sort relevant tools first
    const aRel = isRelevant(a.id) ? 1 : 0;
    const bRel = isRelevant(b.id) ? 1 : 0;
    if (aRel !== bRel) return bRel - aRel;
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="flex flex-col h-full bg-[var(--ink)] p-4 md:p-10 overflow-hidden">
       <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-10 mb-8">
          <div className="space-y-4">
             <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-[var(--brass)] rounded-xl flex items-center justify-center text-[var(--on-brass)] shadow-lg">
                   <Library aria-hidden="true" size={24} />
                </div>
                <div>
                  {isEmbedded ? (
                    <h2 className="text-3xl md:text-5xl font-black tracking-tighter uppercase leading-none text-[var(--text)]">{words('toolsCatalog.toolCatalog')}</h2>
                  ) : (
                    <h1 className="text-3xl md:text-5xl font-black tracking-tighter uppercase leading-none text-[var(--text)]">{words('toolsCatalog.toolCatalog')}</h1>
                  )}
                  <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate mt-3">{words('toolsCatalog.enterpriseFinancialCapabilitiesSuite')}</p>
                </div>
             </div>
          </div>

          <div className="flex items-center gap-6">
             <div className="relative group">
                <Search aria-hidden="true" size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--muted)] group-focus-within:text-[var(--text)] transition-colors" />
                <input aria-label={words('toolsCatalog.searchToolsCapabilities')}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={words('toolsCatalog.queryCapabilities')} 
                  className="input-field w-full sm:w-80 h-11 pl-12 pr-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-bold text-[var(--text)] outline-none focus:border-[var(--focus)] transition-all shadow-sm"
                />
             </div>
          </div>
       </div>

       {/* SPEED DIAL PINNED BAR */}
       <div className="mb-8 bg-[var(--surface)] border border-[var(--brass-line)]/40 rounded-2xl p-4 md:p-5 shadow-lg relative overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
               <Flame aria-hidden="true" size={16} className="text-[var(--warn)] border-[var(--warn-line)]" />
               <h2 className="text-xs font-black uppercase tracking-wider text-[var(--text)]">{words('toolsCatalog.speedDialShortcuts')}</h2>
               <span className="text-xs font-mono font-bold text-[var(--muted)] px-2 py-0.5 bg-[var(--ink)] border border-[var(--line)] rounded-full">
                 {words('toolsCatalog.pinned', { count: speedDialTools.length })}
               </span>
            </div>
            <span className="text-xs font-semibold text-[var(--muted)]">{words('toolsCatalog.clickAnyToolPinUnpin')}</span>
          </div>

          {speedDialTools.length === 0 ? (
            <p className="text-xs text-[var(--muted)] italic py-2">{words('toolsCatalog.noToolsPinnedSpeedDial')}</p>
          ) : (
            <div className="flex gap-3 overflow-x-auto pb-1 custom-scrollbar">
               {speedDialTools.map(tool => (
                 <button
                   key={`sd-${tool.id}`}
                   onClick={() => setActiveSandbox({ id: tool.id, name: tool.name })}
                   className="flex items-center gap-3 px-4 py-2.5 bg-[var(--ink)] hover:bg-[var(--brass)]/10 border border-[var(--line)] hover:border-[var(--brass)] rounded-xl text-left transition-all cursor-pointer group shrink-0"
                 >
                    <Star aria-hidden="true" size={14} className="text-[var(--warn)] border-[var(--warn-line)] shrink-0" />
                    <span className="text-xs font-bold uppercase tracking-tight text-[var(--text)] group-hover:text-[var(--brass-text)] transition-colors whitespace-nowrap">{tool.name}</span>
                    <ArrowRight aria-hidden="true" size={12} className="text-[var(--muted)] group-hover:text-[var(--brass-text)] group-hover:translate-x-0.5 transition-all" />
                 </button>
               ))}
            </div>
          )}
       </div>

       <div className="flex gap-2.5 mb-8 overflow-x-auto pb-2 custom-scrollbar">
          {CATEGORIES.map(cat => (
            <button
              key={cat}
              onClick={() => setActiveCat(cat)}
              className={cn(
                "px-6 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap cursor-pointer flex items-center gap-2",
                activeCat === cat ? "bg-[var(--brass)] text-[var(--ink)] shadow-md font-bold" : "bg-[var(--surface)] border border-[var(--line)] text-[var(--muted)] hover:border-[var(--brass-line)] hover:text-[var(--text)]"
              )}
            >
              {cat === 'speed-dial' && <Star aria-hidden="true" size={12} className={activeCat === cat ? "fill-[var(--text)]" : "border-[var(--warn-line)] text-[var(--warn)]"} />}
              {GROUP_LABELS[cat]}
            </button>
          ))}
       </div>

       <div className="flex-1 overflow-y-auto custom-scrollbar pr-4 -mr-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-8">
             {filteredTools.map((tool, idx) => {
               const isPinned = speedDialIds.includes(tool.id);
               return (
                <motion.div 
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: idx * 0.03 }}
                  key={tool.id}
                  onClick={() => {
                    if (tool.implemented) {
                      setActiveSandbox({ id: tool.id, name: tool.name });
                    }
                  }}
                  className={cn(
                    "google-card p-8 md:p-10 bg-[var(--surface)] border-[var(--line)] transition-all group flex flex-col justify-between relative",
                    tool.implemented ? "cursor-pointer hover:border-[var(--line)] hover:shadow-lg hover:-translate-y-1" : "opacity-80 grayscale-[0.5]"
                  )}
                >
                   <div className="absolute top-6 right-6 flex items-center gap-2">
                      <button aria-label={isPinned ? words('toolsCatalog.unpinFromSpeedDial') : words('toolsCatalog.pinSpeedDial')}
                        onClick={(e) => toggleSpeedDial(e, tool.id)}
                        title={isPinned ? words('toolsCatalog.unpinFromSpeedDial') : words('toolsCatalog.pinSpeedDial')}
                        className="p-1.5 rounded-lg hover:bg-[var(--ink)] text-[var(--muted)] hover:text-[var(--warn)] transition-all cursor-pointer"
                      >
                         <Star aria-hidden="true" size={16} className={cn(isPinned ? "text-[var(--warn)] border-[var(--warn-line)]" : "text-[var(--muted)]")} />
                      </button>
                      {tool.implemented ? (
                        <CheckCircle2 aria-hidden="true" size={16} className="text-[var(--pos)]" />
                      ) : (
                        <span className="px-2 py-1 bg-[var(--warn-soft)] text-[var(--warn)] border border-[var(--warn-line)] rounded text-xs font-medium uppercase tracking-wider">{words('toolsCatalog.backlog')}</span>
                      )}
                   </div>

                   <div className="space-y-6">
                      <div className="w-11 h-11 bg-[var(--ink)] rounded-xl flex items-center justify-center text-[var(--text)] border border-[var(--line)] group-hover:bg-[var(--brass)] group-hover:text-[var(--on-brass)] transition-all">
                         <tool.icon size={22} />
                      </div>
                      <div>
                         <h3 className="text-lg font-black text-[var(--text)] tracking-tight uppercase mb-2 leading-tight pr-12">{tool.name}</h3>
                         <div className="flex flex-wrap items-center gap-1.5 mb-3">
                            <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{GROUP_LABELS[tool.cat]}</span>
                            {tool.requires && tool.requires.length > 0 && (
                              <>
                                <span className="text-[var(--muted)] opacity-40 text-xs">•</span>
                                <span className="text-xs font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border border-[var(--neg)]/30/30 bg-[var(--neg)]/10 text-[var(--neg)]">
                                  {words('toolsCatalog.needs', { requires: tool.requires.join(', ') })}
                                </span>
                              </>
                            )}
                         </div>
                         <p className="text-xs font-medium text-[var(--muted)] leading-relaxed line-clamp-2">{tool.desc}</p>
                      </div>
                   </div>

                   <div className="mt-6 pt-6 border-t border-[var(--line)] flex items-center justify-between">
                      <button type="button" disabled={!tool.implemented}
                        onClick={event => { event.stopPropagation(); if (tool.implemented) setActiveSandbox({ id: tool.id, name: tool.name }); }}
                        className={cn(
                        "flex items-center gap-2 text-xs font-bold uppercase tracking-wider transition-all",
                        tool.implemented ? "text-[var(--text)] group-hover:text-[var(--brass-text)]" : "text-[var(--muted)] cursor-not-allowed"
                      )} aria-label={tool.implemented ? words('toolsCatalog.open', { name: tool.name }) : words('toolsCatalog.development', { name: tool.name })}>
                         {tool.implemented ? words('toolsCatalog.openMathematicalSandbox') : words('toolsCatalog.development2')}
                         {tool.implemented && <Zap aria-hidden="true" size={14} className="text-[var(--brass-text)]" />}
                      </button>
                   </div>
                </motion.div>
               );
             })}
          </div>

          <div className="mt-20 py-12 text-center border-t border-[var(--line)]/50">
             <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.5em] italic">{words('toolsCatalog.listingActiveFinancialModules', { count: filteredTools.length })}</p>
          </div>
       </div>

       <AnimatePresence>
          {activeSandbox && (
             <ToolSandbox 
                toolId={activeSandbox.id} 
                toolName={activeSandbox.name} 
                onClose={() => setActiveSandbox(null)} 
             />
          )}
       </AnimatePresence>
    </div>
  );
}
