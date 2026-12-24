import React, { useState, useMemo } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { useScenarioStore } from '../../lib/scenarioStore';
import { GitMerge, GitPullRequest, GitBranch, Clock, Trash2, Plus, FileText, Activity } from 'lucide-react';
import { parseLocalDate, formatCurrency, cn, getLocalDateISO, safeConfirm, formatDate, readAmountCents } from '../../lib/utils';
import { baseAbsoluteTotal, isPostable } from '../../lib/txFilters';
import { motion, AnimatePresence } from 'motion/react';
import { CompareDates } from './CompareDates';
import AsyncButton from '../ui/AsyncButton';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { Labelled } from '../ui/Labelled';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { useBookCurrency } from '../../hooks/useBookCurrency';

export default function TimeMachine() {
  const t = useArea(closeWords);
  const transactions = useLedgerStore(s => s.transactions);
  useLedgerStore(s => s.accounts);
  
  const scenarios = useScenarioStore(s => s.scenarios);
  const activeScenarioId = useScenarioStore(s => s.activeScenarioId);
  const addScenario = useScenarioStore(s => s.addScenario);
  const toggleScenario = useScenarioStore(s => s.toggleScenario);
  const deleteScenario = useScenarioStore(s => s.deleteScenario);
  const addGhost = useScenarioStore(s => s.addGhost);
  const deleteGhost = useScenarioStore(s => s.deleteGhost);
  useLedgerCollections('scenarios');

  const [activeTab, setActiveTab] = useState<'history' | 'branches' | 'diff'>('branches');
  const [showNewBranchModal, setShowNewBranchModal] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchDesc, setNewBranchDesc] = useState('');
  
  const [showNewGhostModal, setShowNewGhostModal] = useState<string | null>(null); // scenario id
  const [ghostForm, setGhostForm] = useState({ description: '', amount: '', type: 'expense' as const });
  // MU-01: a scenario amount is in the books' currency's minor units (whole yen, three-decimal dinars)
  const bookCurrency = useBookCurrency();
  const [openDay, setOpenDay] = useState<string | null>(null);

  // the day the comparison starts from: the end of last year, or the day picked in the list
  const [compareFrom, setCompareFrom] = useState(() => `${Number(getLocalDateISO().slice(0, 4)) - 1}-12-31`);

  // The entries, a day at a time
  const days = useMemo(() => {
    const byDay = (transactions || []).filter(isPostable).reduce((acc, tx) => {
      const date = tx.date;
      if (!acc[date]) {
        acc[date] = { date, txs: [] };
      }
      acc[date].txs.push(tx);
      return acc;
    }, {} as Record<string, { date: string; txs: import("../../types").Transaction[] }>);
    return Object.values(byDay).sort((a, b) => parseLocalDate(b.date).getTime() - parseLocalDate(a.date).getTime());
  }, [transactions]);

  const handleCreateBranch = () => {
    if (!newBranchName) return;
    addScenario(newBranchName, newBranchDesc);
    setShowNewBranchModal(false);
    setNewBranchName('');
    setNewBranchDesc('');
  };

  const handleAddGhost = (scenarioId: string) => {
    const amountCents = readAmountCents(ghostForm.amount, { currency: bookCurrency });
    if (!ghostForm.description || !amountCents) return;
    addGhost(scenarioId, {
      description: ghostForm.description,
      amountCents,
      date: getLocalDateISO(),
      frequency: 'once',
      type: ghostForm.type
    });
    setShowNewGhostModal(null);
    setGhostForm({ description: '', amount: '', type: 'expense' });
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-12">
      <LoadedEntriesOnlyNote testId="timemachine-loaded-only" what={t('timeMachine.postingHistory')} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-3xl font-black text-[var(--text)] tracking-tight flex items-center gap-3">
            <GitMerge aria-hidden="true" className="text-[var(--brass-text)]" size={32} />
            {t('timeMachine.timeMachine')}
          </h1>
          <p className="text-[var(--muted)] font-medium mt-1">{t('timeMachine.gitYourBooksFearlessScenario')}</p>
        </div>
        <button 
          onClick={() => setShowNewBranchModal(true)}
          className="min-h-11 shrink-0 whitespace-nowrap px-4 bg-[var(--brass)] hover:opacity-90 text-[var(--on-brass)] rounded-xl font-bold text-sm flex items-center gap-2 transition-all shadow-md"
        >
          <GitBranch aria-hidden="true" size={16} />
          {t('timeMachine.trySomethingNewBranch')}
        </button>
      </div>

      <div className="flex gap-4 border-b border-[var(--line)]">
        {[
          { id: 'branches', icon: GitBranch, label: t('timeMachine.scenarioBranches') },
          { id: 'history', icon: Clock, label: t('timeMachine.commitHistory') },
          { id: 'diff', icon: GitPullRequest, label: t('timeMachine.periodDiff') }
        ].map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as unknown as React.SetStateAction<"history" | "branches" | "diff">)}
            className={cn(
              "pb-3 px-2 text-sm font-bold flex items-center gap-2 transition-all border-b-2",
              activeTab === tab.id 
                ? 'border-[var(--brass)] text-[var(--brass-text)] dark:text-[var(--brass-text)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--text)] dark:hover:text-[var(--faint)]'
            )}
          >
            <tab.icon size={16} />
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'branches' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {scenarios.map(scenario => {
            const isActive = activeScenarioId === scenario.id;
            const isMain = scenario.id === 'default-scenario';
            return (
              <div key={scenario.id} className={cn(
                "bg-[var(--surface)] rounded-2xl border-2 p-6 relative transition-all shadow-sm",
                isActive ? "border-[var(--brass)]" : "border-[var(--line)] hover:border-[var(--line)]",
                isMain ? "bg-[var(--ink)]/50" : ""
              )}>
                {isActive && (
                  <div className="absolute top-0 right-0 bg-[var(--brass)] text-[var(--on-brass)] text-xs font-bold uppercase tracking-widest px-3 py-1 rounded-bl-xl">{t('timeMachine.checkedOut')}</div>
                )}
                {isMain && !isActive && (
                  <div className="absolute top-0 right-0 bg-[var(--elevated)] text-[var(--muted)] text-xs font-bold uppercase tracking-widest px-3 py-1 rounded-bl-xl">{t('timeMachine.mainReality')}</div>
                )}
                
                <h2 className="font-black text-[var(--text)] text-lg flex items-center gap-2 mb-2">
                  <GitBranch aria-hidden="true" size={20} className={isActive ? "text-[var(--brass-text)]" : "text-[var(--muted)]"} />
                  {scenario.name}
                </h2>
                <p className="text-sm text-[var(--muted)] mb-6 h-10">{scenario.description}</p>
                
                {!isMain && (
                  <div className="mb-6 space-y-2">
                    <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider mb-3 flex justify-between items-center">
                      {fillNodes(t('timeMachine.scenarioProjectionEntries'), { link: <button 
                        onClick={() => setShowNewGhostModal(scenario.id)}
                        className="text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline flex items-center gap-1"
                      >
                        <Plus aria-hidden="true" size={12} /> {t('timeMachine.add')}
                      </button> })}
                    </h3>
                    {scenario.ghosts.length === 0 ? (
                      <p className="text-xs text-[var(--muted)] italic">{t('timeMachine.noSimulatedEntriesYet')}</p>
                    ) : (
                      scenario.ghosts.map(ghost => (
                        <div key={ghost.id} className="flex items-center justify-between bg-[var(--brass-soft)] p-2 rounded-lg border border-[var(--brass-line)]">
                          <div>
                            <p className="text-sm font-medium text-[var(--text)]">{ghost.description}</p>
                            <p className="text-xs text-[var(--muted)]">{ghost.type} • {ghost.frequency}</p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className={cn("font-mono font-bold text-sm", ghost.type === 'expense' ? "text-[var(--neg)]" : "text-[var(--pos)]")}>
                              {ghost.type === 'expense' ? '-' : '+'}{formatCurrency(ghost.amountCents, bookCurrency)}
                            </span>
                            <button aria-label={t('timeMachine.deleteScenarioTransaction')} onClick={async () => { if (await safeConfirm(t('timeMachine.deleteGhostTransaction'))) deleteGhost(scenario.id, ghost.id); }} className="text-[var(--muted)] hover:text-[var(--neg)]"><Trash2 aria-hidden="true" size={14}/></button>
                          </div>
                        </div>
                      ))
                    )}
                    
                    {showNewGhostModal === scenario.id && (
                      <div className="bg-[var(--surface)] dark:bg-[var(--elevated)] p-3 rounded-xl space-y-3 mt-3">
                        <input aria-label={t('timeMachine.scenarioTransactionDescription')}
                          type="text" 
                          placeholder={t('timeMachine.eGPurchaseDeliveryTruck')} 
                          className="input-field w-full text-sm p-2 rounded-lg border border-[var(--line)]"
                          value={ghostForm.description}
                          onChange={e => setGhostForm({...ghostForm, description: e.target.value})}
                        />
                        <div className="flex gap-2">
                          <input aria-label={t('timeMachine.scenarioTransactionAmount')}
                            type="number" 
                            placeholder={t('timeMachine.amount')} 
                            className="input-field w-1/2 text-sm p-2 rounded-lg border border-[var(--line)]"
                            value={ghostForm.amount}
                            onChange={e => setGhostForm({...ghostForm, amount: e.target.value})}
                          />
                          <select aria-label={t('timeMachine.scenarioTransactionType')}
                            className="input-field w-1/2 text-sm p-2 rounded-lg border border-[var(--line)]"
                            value={ghostForm.type}
                            onChange={e => setGhostForm({...ghostForm, type: e.target.value as unknown as "expense"})}
                          >
                            <option value="expense">{t('timeMachine.expense')}</option>
                            <option value="income">{t('timeMachine.income')}</option>
                          </select>
                        </div>
                        <div className="flex gap-2 justify-end">
                          <button onClick={() => setShowNewGhostModal(null)} className="px-3 py-1.5 text-xs font-bold text-[var(--muted)] hover:text-[var(--text)] dark:hover:text-[var(--faint)]">{t('closeStepsEditor.cancel')}</button>
                          <button onClick={() => handleAddGhost(scenario.id)} className="px-3 py-1.5 text-xs font-bold bg-[var(--brass)] text-[var(--on-brass)] rounded-lg">{t('timeMachine.addEntry')}</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex gap-2 mt-auto">
                  {!isActive && (
                    <button 
                      onClick={() => toggleScenario(scenario.id)}
                      className="flex-1 bg-[var(--surface)] dark:bg-[var(--elevated)] hover:bg-[var(--elevated)] text-[var(--text)] py-2 rounded-xl text-xs font-bold transition-colors"
                    >
                      {t('timeMachine.checkoutViewDashboard')}
                    </button>
                  )}
                  {!isMain && (
                    <button aria-label={t('timeMachine.deleteScenario')} onClick={async () => { if (await safeConfirm(t('timeMachine.deleteScenario2'))) deleteScenario(scenario.id); }} className="p-2 bg-[var(--ink)] hover:bg-[var(--neg)]/10 text-[var(--muted)] hover:text-[var(--neg)] rounded-xl transition-colors">
                      <Trash2 aria-hidden="true" size={16} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="space-y-4">
          <p className="text-sm text-[var(--muted)]">{t('timeMachine.entriesByDayHelp')}</p>

          <div className="relative border-l-2 border-[var(--line)] ml-6 space-y-8 py-6">
            {days.map((day) => (
              <div key={day.date} className="relative pl-8 group">
                <div className="absolute -left-[9px] top-1.5 w-4 h-4 rounded-full border-2 border-white bg-[var(--elevated)] group-hover:bg-[var(--brass)] transition-colors" />
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] p-5 shadow-sm hover:shadow-md transition-shadow">
                  <div className="flex justify-between items-start mb-4">
                    <div>
                      <div className="flex items-center gap-3">
                        <span className="font-black text-[var(--text)] text-lg">{formatDate(day.date)}</span>
                      </div>
                      <div className="text-sm text-[var(--muted)] mt-1 flex items-center gap-2">
                        <Activity aria-hidden="true" size={14} />
                        {t('timeMachine.postedTransactions', { count: day.txs.length })}
                      </div>
                    </div>
                    <button 
                      type="button"
                      onClick={() => { setCompareFrom(day.date); setActiveTab('diff'); }}
                      className="text-xs font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)] bg-[var(--brass-soft)] hover:bg-[var(--brass-soft)] px-4 py-2 rounded-xl flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <GitPullRequest aria-hidden="true" size={14} />
                      {t('timeMachine.compareWithToday')}
                    </button>
                  </div>
                  
                  <div className="space-y-1 mt-4">
                    {(openDay === day.date ? day.txs : day.txs.slice(0, 3)).map((tx) => (
                      <div key={tx.id} className="text-sm py-2 flex justify-between border-t border-[var(--line)]">
                        <span className="text-[var(--text)] font-medium truncate flex items-center gap-2">
                          <FileText aria-hidden="true" size={14} className="text-[var(--muted)]" />
                          {tx.description || t('timeMachine.unknown')}
                        </span>
                        <span className="font-mono text-[var(--text)] font-bold ml-4 tabular-nums">{formatCurrency(baseAbsoluteTotal(tx, bookCurrency), bookCurrency)}</span>
                      </div>
                    ))}
                    {day.txs.length > 3 && (
                      <button 
                        onClick={() => setOpenDay(openDay === day.date ? null : day.date)}
                        className="text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] font-bold mt-2 pt-3 border-t border-[var(--line)] cursor-pointer hover:underline block w-full text-left"
                      >
                        {openDay === day.date ? t('timeMachine.showLess') : t('timeMachine.viewMoreEntries', { count: day.txs.length - 3 })}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'diff' && (
        <CompareDates from={compareFrom} onFrom={setCompareFrom} />
      )}

      {/* New Branch Modal */}
      <AnimatePresence>
        {showNewBranchModal && (
          <motion.div 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--surface)]/20 backdrop-blur-sm"
          >
            <div className="bg-[var(--surface)] rounded-3xl p-8 max-w-md w-full shadow-2xl border border-[var(--line)]">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-12 h-12 bg-[var(--brass-soft)] rounded-2xl flex items-center justify-center">
                  <GitBranch aria-hidden="true" className="text-[var(--brass-text)]" size={24} />
                </div>
                <div>
                  <h2 className="text-xl font-black text-[var(--text)]">{t('timeMachine.newScenario')}</h2>
                  <p className="text-sm text-[var(--muted)]">{t('timeMachine.forkYourRealBooksTry')}</p>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <Labelled labelClassName="block text-xs font-bold text-[var(--text)] uppercase tracking-widest mb-2" label={t('timeMachine.branchName')}>
                    <input 
                      type="text" 
                      value={newBranchName}
                      onChange={e => setNewBranchName(e.target.value)}
                      placeholder={t('timeMachine.eGHireNewDeveloper')} 
                      className="input-field w-full px-4 py-3 rounded-xl border border-[var(--line)] text-sm font-medium focus:border-[var(--focus)] outline-none transition-colors"
                    />
                  </Labelled>
                </div>
                <div>
                  <Labelled labelClassName="block text-xs font-bold text-[var(--text)] uppercase tracking-widest mb-2" label={t('timeMachine.description')}>
                    <textarea 
                      value={newBranchDesc}
                      onChange={e => setNewBranchDesc(e.target.value)}
                      placeholder={t('timeMachine.whatIfWeHireNew')} 
                      className="input-field w-full px-4 py-3 rounded-xl border border-[var(--line)] text-sm font-medium focus:border-[var(--focus)] outline-none transition-colors resize-none h-24"
                    />
                  </Labelled>
                </div>
              </div>

              <div className="flex gap-3 mt-8">
                <button 
                  onClick={() => setShowNewBranchModal(false)}
                  className="flex-1 px-4 py-3 rounded-xl border border-[var(--line)] text-[var(--text)] font-bold text-sm hover:bg-[var(--ink)] transition-colors"
                >
                  {t('closeStepsEditor.cancel')}
                </button>
                <AsyncButton 
                  onClick={handleCreateBranch}
                  loadingText={t('timeMachine.creating')}
                  className="flex-1 px-4 py-3 rounded-xl bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] font-bold text-sm shadow-md transition-colors"
                >
                  {t('timeMachine.createBranch')}
                </AsyncButton>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
