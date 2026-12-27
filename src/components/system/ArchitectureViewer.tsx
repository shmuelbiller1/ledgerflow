import React, { useState, useMemo } from 'react';
import { Network, Database, Cpu, Layers, ArrowRight, Waypoints, Code2, Blocks, Sparkles, Activity } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { APP_TABS } from '../../config/registry';
import { FINANCIAL_ALGORITHMS } from '../../lib/financial-algorithms';
import { systemWords } from '../../locales/areas/system';
import { useUIStore } from '../../stores/useUIStore';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

export default function ArchitectureViewer() {
  const words = useArea(systemWords);
  const language = useUIStore(s => s.language);
  const [activeTab, setActiveTab] = useState<'topology' | 'modules' | 'algorithms' | 'data'>('topology');
  const [searchQuery, setSearchQuery] = useState('');

  const algorithmsList = Object.values(FINANCIAL_ALGORITHMS);
  
  const filteredAlgos = useMemo(() => {
    if (!searchQuery) return algorithmsList;
    return algorithmsList.filter((a) =>
      a.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
      a.description.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [searchQuery, algorithmsList]);

  const filteredModules = useMemo(() => {
    if (!searchQuery) return APP_TABS;
    return APP_TABS.filter((t) =>
      t.label.en.toLowerCase().includes(searchQuery.toLowerCase()) || 
      t.id.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [searchQuery]);

  return (
    <div className="w-full p-8 max-w-[1600px] mx-auto h-full overflow-y-auto bg-[var(--ink)]/50 min-h-screen">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10 pb-8 border-b border-[var(--line)]">
        <div>
          <h1 className="text-3xl font-black text-[var(--text)] flex items-center gap-3 tracking-tight">
            <Network aria-hidden="true" className="text-[var(--brass-text)] dark:text-[var(--brass-text)] w-8 h-8" />
            {words('architectureViewer.systemArchitectureDeveloperHub')}
          </h1>
          <p className="text-[var(--muted)] mt-3 max-w-3xl text-sm leading-relaxed">
            {fillNodes(words('architectureViewer.comprehensiveRealTimeMapApplications'), { dataFlow: <strong>{words('architectureViewer.dataFlow')}</strong>, activeModules: <strong>{words('architectureViewer.activeModules')}</strong>, computationalAlgorithms: <strong>{words('architectureViewer.computationalAlgorithms')}</strong> })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 bg-[var(--surface)] dark:bg-[var(--elevated)] p-1.5 rounded-2xl">
          {['topology', 'modules', 'algorithms', 'data'].map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab as unknown as React.SetStateAction<"topology" | "modules" | "algorithms" | "data">)}
              className={`px-6 py-2.5 rounded-xl text-sm font-bold capitalize transition-all ${
                activeTab === tab 
                  ? 'bg-[var(--surface)] text-[var(--brass-text)] dark:text-[var(--brass-text)] shadow-sm ring-1 ring-[var(--line)]/5'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <AnimatePresence mode="wait">
        {/* TOPOLOGY MAP */}
        {activeTab === 'topology' && (
          <motion.div key="topology" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} className="space-y-12">
            
            <div className="bg-[var(--surface)] p-10 rounded-xl border border-[var(--line)] shadow-xl shadow-slate-200/20">
              <h2 className="text-xl font-bold text-[var(--text)] mb-8 flex items-center gap-3">
                <Waypoints aria-hidden="true" className="text-[var(--brass-text)]" />
                {words('architectureViewer.tripartiteDataFlow')}
              </h2>
              
              <div className="relative flex flex-col lg:flex-row items-center justify-between gap-6">
                
                {/* Layer 1: Persistence */}
                <div className="w-full lg:w-1/3 bg-[var(--ink)] border-2 border-[var(--line)] rounded-[24px] p-6 text-center relative z-10 hover:border-[var(--brass-line)] transition-colors">
                  <Database aria-hidden="true" className="w-10 h-10 text-[var(--muted)] mx-auto mb-4" />
                  <h3 className="text-lg font-black text-[var(--text)] mb-2">{words('architectureViewer.layer1DataPersistence')}</h3>
                  <p className="text-sm text-[var(--muted)] mb-4">{words('architectureViewer.firebaseFirestoreAuth')}</p>
                  <div className="inline-block px-4 py-2 bg-[var(--surface)] rounded-lg border border-[var(--line)] text-xs font-mono text-[var(--muted)]">
                    {words('architectureViewer.srcModulesFirebase')}
                  </div>
                </div>

                <ArrowRight aria-hidden="true" className="hidden lg:block w-8 h-8 text-[var(--brass-text)] flex-shrink-0" />

                {/* Layer 2: State */}
                <div className="w-full lg:w-1/3 bg-[var(--brass)] border-2 border-[var(--brass)] rounded-[24px] p-6 text-center relative z-10 shadow-lg shadow-indigo-600/20 text-[var(--on-brass)]">
                  <Activity aria-hidden="true" className="w-10 h-10 text-[var(--on-brass)] mx-auto mb-4" />
                  <h3 className="text-lg font-black text-[var(--on-brass)] mb-2">{words('architectureViewer.layer2LocalStateIntegrity')}</h3>
                  <p className="text-sm text-[var(--on-brass)]/85 mb-4">{words('architectureViewer.zustandStoreTransactionsAccounts')}</p>
                  <div className="inline-block px-4 py-2 bg-[var(--surface)] rounded-lg border border-[var(--brass-line)] text-xs font-mono text-[var(--text)]">
                    src/stores/useLedgerStore.ts
                  </div>
                </div>

                <ArrowRight aria-hidden="true" className="hidden lg:block w-8 h-8 text-[var(--brass-text)] flex-shrink-0" />

                {/* Layer 3: Presentation */}
                <div className="w-full lg:w-1/3 space-y-4">
                  <div className="bg-[var(--pos)]/10 border-2 border-[var(--pos)]/30 rounded-[24px] p-6 text-center hover:border-[var(--pos)]/30 transition-colors">
                    <Cpu aria-hidden="true" className="w-8 h-8 text-[var(--pos)] mx-auto mb-3" />
                    <h3 className="font-bold text-[var(--text)] mb-1">{words('architectureViewer.pureAlgorithms')}</h3>
                    <div className="text-xs font-mono text-[var(--text)]">{words('architectureViewer.srcLibAlgorithms')}</div>
                  </div>
                  <div className="bg-[var(--warn-soft)] border-2 border-[var(--warn-line)] rounded-[24px] p-6 text-center hover:border-[var(--warn-line)] transition-colors">
                    <Layers aria-hidden="true" className="w-8 h-8 text-[var(--warn)] mx-auto mb-3" />
                    <h3 className="font-bold text-[var(--text)] mb-1">{words('architectureViewer.uiReactViews')}</h3>
                    <div className="text-xs font-mono text-[var(--muted)]">{words('architectureViewer.srcComponents')}</div>
                  </div>
                </div>

              </div>

              <div className="mt-10 bg-[var(--brass-soft)] rounded-2xl p-6 border border-[var(--brass-line)]">
                <h4 className="font-bold text-[var(--brass-text)] mb-2 flex items-center gap-2">
                  <Sparkles aria-hidden="true" className="w-5 h-5 text-[var(--brass-text)]" /> {words('architectureViewer.goldenRuleScalability')}
                </h4>
                <p className="text-[var(--brass-text)]/80 text-sm leading-relaxed">
                  {fillNodes(words('architectureViewer.viewsLayer3AlgorithmsLayer'), { mustNever: <strong>{words('architectureViewer.mustNever')}</strong>, transactions: <code>{words('architectureViewer.transactions')}</code>, accounts: <code>{words('architectureViewer.accounts')}</code> })}
                </p>
              </div>
            </div>

          </motion.div>
        )}

        {/* MODULES MAP */}
        {activeTab === 'modules' && (
          <motion.div key="modules" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }}>
            
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold text-[var(--text)] flex items-center gap-3">
                <Blocks aria-hidden="true" className="text-[var(--brass-text)]" /> {words('architectureViewer.activeSystemModules', { count: APP_TABS.length })}
              </h2>
              <input aria-label={words('architectureViewer.searchModules')}
                type="text" 
                placeholder={words('architectureViewer.searchModules2')} 
                className="input-field px-4 py-2 rounded-xl border border-[var(--line)] focus:ring-2 focus:ring-[var(--focus)] outline-none text-sm w-64"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {filteredModules.map((tab) => (
                <div key={tab.id} className="bg-[var(--surface)] p-5 rounded-2xl border border-[var(--line)] hover:border-[var(--brass-line)] hover:shadow-md transition-all group">
                  <div className="flex items-start gap-4">
                    <div className="w-10 h-10 rounded-xl bg-[var(--ink)] flex items-center justify-center text-[var(--muted)] group-hover:bg-[var(--brass-soft)] group-hover:text-[var(--brass-text)] transition-colors">
                      {tab.icon && <tab.icon size={20} />}
                    </div>
                    <div>
                      <h3 className="font-bold text-[var(--text)]">{tab.label[language] || tab.label.en}</h3>
                      <p className="text-xs text-[var(--muted)] mt-1 font-mono">{tab.id}</p>
                    </div>
                  </div>
                  <div className="mt-4 pt-4 border-t border-[var(--line)] flex justify-between items-center">
                    <span className="text-xs uppercase font-bold tracking-wider text-[var(--muted)]">{tab.groupId}</span>
                    <span className="text-xs bg-[var(--surface)] dark:bg-[var(--elevated)] text-[var(--muted)] px-2 py-1 rounded font-mono">
                      {words('architectureViewer.srcComponents2')}
                    </span>
                  </div>
                </div>
              ))}
            </div>

          </motion.div>
        )}

        {/* ALGORITHMS MAP */}
        {activeTab === 'algorithms' && (
          <motion.div key="algorithms" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }}>
            
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold text-[var(--text)] flex items-center gap-3">
                <Cpu aria-hidden="true" className="text-[var(--pos)]" /> {words('architectureViewer.pureComputationalAlgorithms', { count: algorithmsList.length })}
              </h2>
              <input aria-label={words('architectureViewer.searchAlgorithms')}
                type="text" 
                placeholder={words('architectureViewer.searchAlgorithms2')} 
                className="input-field px-4 py-2 rounded-xl border border-[var(--line)] focus:ring-2 focus:ring-[var(--pos)]/30 outline-none text-sm w-64"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="bg-[var(--pos)]/10 rounded-2xl p-6 border border-[var(--pos)]/30 dark:border-[var(--pos)]/30 mb-8 flex gap-4 items-start">
              <Code2 aria-hidden="true" className="text-[var(--pos)] mt-1 flex-shrink-0" />
              <div>
                <h3 className="font-bold text-[var(--pos)] mb-1">{words('architectureViewer.algorithmDesignContract')}</h3>
                <p className="text-[var(--pos)]/80 text-sm">
                  {fillNodes(words('architectureViewer.everyAlgorithmMustBePure'), { part: <code>{'(transactions, accounts, inputs) => { metrics, charts, insights'} {'}'}</code>, srcLibAlgorithms: <code>{words('architectureViewer.srcLibAlgorithms')}</code>, indexTs: <code>index.ts</code> })}
                </p>
              </div>
            </div>

            
            <div className="flex flex-col gap-8">
              {['finance', 'operations', 'forensics', 'planning', 'treasury', 'system', 'uncategorized'].map(domain => {
                const domainAlgos = filteredAlgos.filter((a) => (a.domain || 'uncategorized') === domain);
                if (domainAlgos.length === 0) return null;
                return (
                  <div key={domain} className="bg-[var(--ink)] p-6 rounded-2xl border border-[var(--line)]">
                    <h3 className="text-lg font-black text-[var(--text)] uppercase tracking-widest mb-6 flex items-center gap-2">
                      <div className="w-2 h-2 bg-[var(--pos)] rounded-full" />
                      {domain} ({domainAlgos.length})
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                      {domainAlgos.map((algo) => (
                        <div key={algo.id} className="bg-[var(--surface)] p-5 rounded-2xl border border-[var(--line)] hover:border-[var(--pos)]/30 hover:shadow-lg transition-all flex flex-col h-full group">
                          <div className="flex-grow">
                            <div className="flex items-center justify-between mb-2">
                              <h3 className="font-bold text-[var(--text)] text-sm group-hover:text-[var(--pos)] transition-colors">{algo.name}</h3>
                              <span className="text-xs font-mono bg-[var(--surface)] dark:bg-[var(--elevated)] text-[var(--muted)] px-1.5 py-0.5 rounded">{words('architectureViewer.id', { id: algo.id })}</span>
                            </div>
                            <p className="text-xs text-[var(--muted)] mb-4">{algo.description}</p>
                            
                            {algo.tags && algo.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1 mb-4">
                                {algo.tags.map((tag: string) => (
                                  <span key={tag} className="px-1.5 py-0.5 bg-[var(--surface)] dark:bg-[var(--elevated)] text-[var(--muted)] text-xs rounded uppercase font-bold tracking-wider">{tag}</span>
                                ))}
                              </div>
                            )}
                          </div>
                          
                          {algo.inputs && algo.inputs.length > 0 && (
                            <div className="mt-auto pt-3 border-t border-[var(--line)]">
                              <div className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-2">{words('architectureViewer.requiredInputs')}</div>
                              <div className="flex flex-wrap gap-1.5">
                                {algo.inputs.map((input) => (
                                  <span key={input.key} className="px-2 py-1 bg-[var(--pos)]/10 text-[var(--pos)] rounded text-xs font-medium border border-[var(--pos)]/30 dark:border-[var(--pos)]/30">
                                    {input.label}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

          </motion.div>
        )}

      </AnimatePresence>
    </div>
  );
}
