import { amountFilterValueFromMinorUnits } from '../../lib/TransactionQueryEngine';
import { useDialog } from '../../hooks/useDialog';
import type { FilterCriteria } from '../../types';
import React, { useState, useRef, useEffect } from 'react';
import { 
  Sparkles, 
  ArrowRight, 
  History,
  Filter,
  BarChart3,
  Zap,
  AlertCircle
} from 'lucide-react';
import { motion } from 'motion/react';
import { aiService } from '../../services/aiService';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';
import { useTimeout } from '../../hooks/useTimeout';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { shellWords } from '../../locales/areas/shell-words';
import { useArea } from '../../locales/useArea';

interface AICommandCenterProps {
  isOpen: boolean;
  onClose: () => void;
  onFilter: (criteria: FilterCriteria) => void;
  businessContext: string;
}

export default function AICommandCenter({ isOpen, onClose, onFilter, businessContext }: AICommandCenterProps) {
  const words = useArea(intelligenceWords);
  const tShell = useArea(shellWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const [query, setQuery] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const { setSafeTimeout } = useTimeout();

  useEffect(() => {
    if (isOpen) {
      setSafeTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [isOpen, setSafeTimeout]);

  const runQuery = async (queryText: string) => {
    if (!queryText.trim() || isProcessing) return;

    setIsProcessing(true);
    setQuery(queryText);
    try {
      const { accounts, transactions } = useLedgerStore.getState();
      const uniqueProjects = Array.from(new Set(
        transactions
          .map((t) => t.projectId || t.project)
          .filter(Boolean)
      )) as string[];

      const resolved = await aiService.parseQuery(
        queryText, 
        businessContext, 
        accounts.map(a => a.name), 
        uniqueProjects,
        useAuthStore.getState().getCurrentWorkspace()?.currency
      );
      const criteria = resolved || {};
      
      const filter: FilterCriteria & { isAuditQuery?: boolean } = {};
      if (criteria.category) filter.category = criteria.category;
      if (criteria.project) filter.project = criteria.project;
      if (criteria.minAmountCents !== undefined) filter.minAmount = amountFilterValueFromMinorUnits(criteria.minAmountCents);
      if (criteria.maxAmountCents !== undefined) filter.maxAmount = amountFilterValueFromMinorUnits(criteria.maxAmountCents);
      if (criteria.startDate) filter.startDate = criteria.startDate;
      if (criteria.endDate) filter.endDate = criteria.endDate;
      
      onFilter(filter);
      setHistory(prev => [queryText, ...prev.filter(q => q !== queryText).slice(0, 4)]);
      toast.success(words('aICommandCenter.queryProcessingComplete'), {
        description: words('aICommandCenter.appliedFiltersBased', { queryText })
      });
      onClose();
      setQuery('');
    } catch (error) {
      console.error("Command error:", error);
      toast.error(words('aICommandCenter.analyticalProcessingFailed'));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await runQuery(query);
  };

  if (!isOpen) return null;

  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-[700] flex items-start justify-center pt-32 px-4">
      <h2 id={overlayTitleId} className="sr-only">{words('aICommandCenter.aiCommandCenter')}</h2>
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-[var(--surface)]/60 backdrop-blur-2xl"
      />
      
      <motion.div
        initial={{ opacity: 0, y: -40, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -20, scale: 0.98 }}
        className="relative w-full max-w-4xl bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden p-2"
      >
        <div className="bg-[var(--contrast-bg)] rounded-xl p-4 md:p-10 text-[var(--contrast-fg)] relative overflow-hidden">
          <div className="absolute top-0 right-0 w-64 h-64 bg-[var(--brass)]/20 blur-[100px] pointer-events-none" />
          
          <form onSubmit={handleSubmit} className="mb-10 relative z-10">
            <div className="flex items-center gap-6 border-b border-white/5 pb-8 mb-8">
               <div className={cn(
                 "p-4 bg-[var(--surface)]/5 rounded-xl transition-all",
                 isProcessing ? "text-[var(--brass-text)] animate-spin" : "text-[var(--brass-text)] shadow-[0_0_20px_rgba(79,70,229,0.3)]"
               )}>
                 <Sparkles aria-hidden="true" size={32} />
               </div>
               <div className="flex-1">
                 <input aria-label={words('aICommandCenter.naturalLanguageQuery')}
                   ref={inputRef}
                   type="text" 
                   value={query}
                   onChange={(e) => setQuery(e.target.value)}
                   placeholder={words('aICommandCenter.enterNaturalLanguageQuery')}
                   className="input-field w-full bg-transparent border-none text-2xl md:text-4xl font-black tracking-tighter focus:outline-none placeholder:text-[var(--contrast-fg)]/20 font-display text-[var(--contrast-fg)]"
                 />
                 <div className="flex items-center gap-3 mt-3">
                   <div className="w-1.5 h-1.5 rounded-full bg-[var(--brass)] animate-pulse shadow-[0_0_8px_rgba(79,70,229,0.8)]" />
                   <span className="text-xs font-black text-[var(--contrast-fg)]/40 uppercase tracking-widest truncate">{words('aICommandCenter.analyticalEngineActive')}</span>
                 </div>
               </div>
            </div>
            
            <div className="flex items-center gap-4">
              <button 
                type="submit"
                disabled={!query.trim() || isProcessing}
                className="px-8 h-14 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[var(--brass)] transition-all active:scale-95 disabled:opacity-20 flex items-center gap-3 shadow-[0_15px_30px_-10px_rgba(79,70,229,0.4)]"
               aria-label={words('aICommandCenter.zapAction')}>
                {isProcessing ? tShell('aICommandCenter.processing') : words('aICommandCenter.runAnalysis')}
                <Zap aria-hidden="true" size={14} />
              </button>
              <div className="h-10 w-px bg-[var(--surface)]/10 mx-4" />
              <div className="flex items-center gap-6">
                 <button 
                   type="button" 
                   onClick={() => runQuery("Compare current period vs prior period")}
                   className="text-xs font-black text-[var(--contrast-fg)]/40 hover:text-[var(--brass-text)] uppercase tracking-widest transition-colors cursor-pointer"
                   aria-label={words('aICommandCenter.comparePeriod')}
                 >
                   {words('aICommandCenter.comparePeriod')}
                 </button>
                 <button 
                   type="button" 
                   onClick={() => runQuery("Scan transactions for anomalies and outliers")}
                   className="text-xs font-black text-[var(--contrast-fg)]/40 hover:text-[var(--brass-text)] uppercase tracking-widest transition-colors cursor-pointer"
                   aria-label={words('aICommandCenter.anomalySweep')}
                 >
                   {words('aICommandCenter.anomalySweep')}
                 </button>
              </div>
            </div>
          </form>

          <div className="grid grid-cols-2 gap-10 relative z-10">
            <div className="space-y-6">
              <h2 className="text-xs font-black text-[var(--contrast-fg)]/20 uppercase tracking-widest truncate">{words('aICommandCenter.commandHistory')}</h2>
              <div className="space-y-3">
                {history.length > 0 ? history.map(h => (
                  <button 
                    key={h}
                    onClick={() => runQuery(h)}
                    className="w-full text-left p-4 rounded-xl bg-[var(--surface)]/5 border border-white/5 hover:bg-[var(--surface)]/10 transition-all flex items-center justify-between group cursor-pointer"
                  >
                    <span className="text-xs font-bold text-[var(--contrast-fg)]/60 group-hover:text-[var(--contrast-fg)] transition-colors">{h}</span>
                    <History aria-hidden="true" size={14} className="text-[var(--contrast-fg)]/20" />
                  </button>
                )) : (
                  <p className="text-xs font-bold text-[var(--contrast-fg)]/20 italic">{words('aICommandCenter.noPreviousExecutionsDetected')}</p>
                )}
              </div>
            </div>

            <div className="space-y-6">
               <h2 className="text-xs font-black text-[var(--contrast-fg)]/20 uppercase tracking-widest truncate">{words('aICommandCenter.systemShortcuts')}</h2>
               <div className="grid grid-cols-1 gap-3">
                 {[
                   { label: words('aICommandCenter.analyzeHighValueOutflow'), icon: AlertCircle, color: 'text-[var(--neg)]' },
                   { label: words('aICommandCenter.reconcileMissingMetadata'), icon: Filter, color: 'text-[var(--warn)]' },
                   { label: words('aICommandCenter.predictQ3GrowthMatrix'), icon: BarChart3, color: 'text-[var(--pos)]' }
                 ].map(item => (
                   <button 
                     key={item.label}
                     onClick={() => runQuery(item.label)}
                     className="flex items-center justify-between p-4 bg-[var(--surface)]/5 rounded-xl border border-white/5 hover:border-[var(--brass)]/30 hover:bg-[var(--surface)]/10 transition-all group active:scale-95 cursor-pointer" 
                     aria-label={item.label}
                   >
                     <div className="flex items-center gap-4">
                       <item.icon size={16} className={item.color} />
                       <span className="text-xs font-black text-[var(--contrast-fg)]/80 uppercase tracking-widest">{item.label}</span>
                     </div>
                     <ArrowRight aria-hidden="true" size={14} className="text-[var(--contrast-fg)]/20 group-hover:text-[var(--brass-text)] transition-colors" />
                   </button>
                 ))}
               </div>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
