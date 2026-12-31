import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Check, Loader2, ShieldCheck, Zap } from 'lucide-react';
import { cn, formatCurrency, formatDate } from '../../../lib/utils';
import { baseAbsoluteTotal } from '../../../lib/txFilters';
import type { RefObject } from 'react';
import BankLineName from '../../../components/ui/BankLineName';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';
import type { useReconciliationModel } from './useReconciliationModel';

type ReconciliationModel = ReturnType<typeof useReconciliationModel>;

interface AutoConfirmMatchesDialogProps {
  open: boolean;
  onClose: () => void;
  dialogProps: { ref: RefObject<HTMLDivElement | null>; role: 'dialog'; 'aria-modal'?: true; 'aria-labelledby': string; tabIndex: number };
  titleId: string;
  unmatchedBankLines: ReconciliationModel['unmatchedBankLines'];
  optimizedMatches: ReconciliationModel['optimizedMatches'];
  selectedBatchIds: ReconciliationModel['selectedBatchIds'];
  setSelectedBatchIds: ReconciliationModel['setSelectedBatchIds'];
  unclearedLedgerTransactions: ReconciliationModel['unclearedLedgerTransactions'];
  homeCurrency: string;
  canWrite: boolean;
  isProcessing: boolean;
  executeSelectedBatchMatches: ReconciliationModel['executeSelectedBatchMatches'];
}

export function AutoConfirmMatches({
  open, onClose, dialogProps, titleId, unmatchedBankLines, optimizedMatches, selectedBatchIds, setSelectedBatchIds,
  unclearedLedgerTransactions, homeCurrency, canWrite, isProcessing, executeSelectedBatchMatches,
}: AutoConfirmMatchesDialogProps) {
  const words = useArea(reconcileWords);
  return (
    <AnimatePresence>
       {open && Array.from(optimizedMatches.values()).length > 0 && (
           <>
             <div role="presentation" aria-hidden="true" className="fixed inset-0 bg-[var(--surface)]/50 backdrop-blur-md z-[150]" onClick={onClose} />
             <motion.div
                {...dialogProps}
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-4xl z-[200] bg-[var(--surface)] rounded-xl p-6 md:p-8 shadow-[0_45px_110px_-15px_rgba(0,0,0,0.55)] border border-[var(--line)] overflow-hidden flex flex-col max-h-[85dvh]"
             >
                <div className="flex flex-col md:flex-row items-start md:items-center justify-between border-b border-[var(--line)] pb-5 gap-4">
                  <div className="flex items-center gap-3">
                     <Zap aria-hidden="true" size={24} className="text-[var(--warn)] border-[var(--warn-line)]" />
                     <div>
                       <h2 id={titleId} className="text-xl font-black uppercase tracking-tight text-[var(--text)]">
                          {words('reconciliationView.reviewSuggestedMatches2')}
                       </h2>
                       <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest mt-0.5">{words('reconciliationView.chooseMatchesApplyTickIndividual')}</p>
                     </div>
                  </div>
                  {/* Header check/uncheck shortcuts */}
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        const state: Record<string, boolean> = {};
                        unmatchedBankLines.forEach(b => { if (optimizedMatches.get(b.id)) state[b.id] = true; });
                        setSelectedBatchIds(state);
                      }}
                      className="btn-quiet text-xs font-bold uppercase tracking-wider"
                    >
                      {words('reconciliationView.selectAll')}
                    </button>
                    <button
                      onClick={() => setSelectedBatchIds({})}
                      className="btn-quiet text-xs font-bold uppercase tracking-wider"
                    >
                      {words('reconciliationView.deselectAll')}
                    </button>
                  </div>
                </div>

                {/* Checklist matching pairs items list structure */}
                <div role="region" aria-label={words('reconciliationView.reviewSuggestedMatches2')} tabIndex={0} className="py-5 overflow-y-auto custom-scrollbar flex-1 space-y-3.5 my-3">{/* NOSONAR: S6845 — focusable scrollable match review list */}
                   {unmatchedBankLines.filter(tx => optimizedMatches.get(tx.id)).map(btx => {
                      const matchedLtxId = optimizedMatches.get(btx.id);
                      const matchedLtx = unclearedLedgerTransactions.find(t => t.id === matchedLtxId);
                      if (!matchedLtx) return null;

                      const isChecked = !!selectedBatchIds[btx.id];

                      return (
                         <button type="button" aria-pressed={isChecked}
                           key={btx.id}
                           onClick={() => setSelectedBatchIds(prev => ({ ...prev, [btx.id]: !prev[btx.id] }))}
                           className="option-state btn-tonal w-full justify-start gap-4 p-4 text-start"
                         >
                            {/* Stateful Row Checkbox wrapper */}
                            <div className="shrink-0 flex items-center justify-center">
                               <div className={cn(
                                 "w-5.5 h-5.5 rounded-lg border flex items-center justify-center transition-all",
                                 isChecked ? "bg-[var(--pos)] border-[var(--pos)]/30 text-[var(--on-pos)]" : "bg-[var(--surface)] border-[var(--line)]"
                               )}>
                                  {isChecked && <Check aria-hidden="true" size={12} strokeWidth={3} />}
                               </div>
                            </div>

                            <div className="flex-1 grid grid-cols-1 md:grid-cols-11 gap-4 items-center overflow-hidden">
                              {/* Bank Item info */}
                              <div className="md:col-span-5 overflow-hidden">
                                 <span className="text-xs uppercase tracking-widest font-black text-[var(--muted)] block mb-0.5">{words('reconciliationView.bankStatementLine')}</span>
                                 <div className="font-bold text-[var(--text)] text-sm"><BankLineName text={btx.description} /></div>
                                 <p className="text-xs font-semibold text-[var(--muted)] font-mono mt-0.5">{formatDate(btx.date)} • {formatCurrency(btx.amountCents, btx.currency)}</p>
                              </div>

                              {/* Flow indicator status line */}
                              <div className="hidden md:flex justify-center text-[var(--pos)]">
                                  <ArrowRight aria-hidden="true" size={16} />
                              </div>

                              {/* Mapped registry internal record item info */}
                              <div className="md:col-span-5 overflow-hidden text-right">
                                 <span className="text-xs uppercase tracking-widest font-black text-[var(--muted)] block mb-0.5">{words('reconciliationView.ledgerEntry')}</span>
                                 <p className="font-bold text-[var(--text)] break-words text-sm">{matchedLtx.description}</p>
                                 <p className="text-xs font-semibold text-[var(--muted)] font-mono mt-0.5">{formatDate(matchedLtx.date)} • {formatCurrency(baseAbsoluteTotal(matchedLtx, homeCurrency), homeCurrency)}</p>
                                 {Math.abs(btx.amountCents) !== baseAbsoluteTotal(matchedLtx, homeCurrency) && (
                                   <span className="text-xs text-[var(--warn)] font-bold uppercase tracking-wider block mt-1 bg-[var(--warn-soft)] inline-block px-1.5 py-0.5 rounded border border-[var(--warn-line)] tabular-nums">
                                     {words('reconciliationView.diff', { amount: formatCurrency(Math.abs(Math.abs(btx.amountCents) - baseAbsoluteTotal(matchedLtx, homeCurrency)), homeCurrency) })}
                                   </span>
                                 )}

                              </div>
                            </div>
                         </button>
                      );
                   })}
                </div>

                {/* Batch validation button stripe */}
                <div className="border-t pt-5 flex items-center justify-between shrink-0">
                   <button onClick={onClose} className="btn-quiet">
                      {words('bankFeedImport.cancel')}
                   </button>
                   {canWrite && <button
                      onClick={executeSelectedBatchMatches}
                      disabled={isProcessing}
                      className="btn-tonal"
                    aria-label={words('reconciliationView.applySelectedMatches')}>
                      {isProcessing ? <Loader2 aria-hidden="true" size={16} className="animate-spin" /> : <ShieldCheck aria-hidden="true" size={16} />}
                      {words('reconciliationView.applySelectedMatches2', { count: Object.values(selectedBatchIds).filter(Boolean).length })}
                   </button>}
                </div>
             </motion.div>
           </>
       )}
    </AnimatePresence>
  );
}
