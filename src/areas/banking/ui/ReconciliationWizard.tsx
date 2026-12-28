import { useDialog } from '../../../hooks/useDialog';
import { commonWords } from '../../../locales/areas/common';

import { ModalShell } from '../../../components/ui/ModalShell';
import { entriesToAgree, statementBefore } from '../domain/bankAgreement';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import React,
 { useState, useMemo } from 'react';
import { ChartAccount } from '../../../types';
import { motion, AnimatePresence } from 'motion/react';
import { 
  RefreshCw, 
  CheckCircle2, 
  AlertCircle,
  X,
  ChevronRight,
  ChevronLeft,
  Search,
  CheckSquare,
  Sparkles
} from 'lucide-react';
import { amountStep, cn, formatDate } from '../../../lib/utils';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { Labelled } from '../../../components/ui/Labelled';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';
import { useOlderEntries } from '../../../hooks/useOlderEntries';
import { OlderEntriesNote } from '../../../components/common/OlderEntriesNote';
import { currencyName } from '../../../lib/currencySign';
import { useBookCurrency } from '../../../hooks/useBookCurrency';

/** What a finished reconciliation reports back (saved by the Ledger screen). */
export interface ReconciliationResult {
  accountId?: string;
  accountName: string;
  statementDate: string;
  statementBalanceCents: number;
  reconciledIds: string[];
  timestamp: string;
}

interface ReconciliationWizardProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: ChartAccount[];
  onComplete: (data: ReconciliationResult) => Promise<void> | void;
  formatCurrency: (val: number, currency: string) => string;
}

/** A typed statement balance, accounting brackets allowed; 0 when it does not read as an amount. */
function safeParseCents(val: string, currency: string): number {
  if (!val || !val.trim()) return 0;
  try {
    let clean = val.trim();
    if (clean.startsWith('(') && clean.endsWith(')')) {
      clean = '-' + clean.slice(1, -1);
    }
    clean = clean.replace(/[$,]/g, '');
    return TruthEngine.parseAmountToCents(clean || '0', currency);
  } catch {
    return 0;
  }
}

export default function ReconciliationWizard({ isOpen, onClose, accounts, onComplete, formatCurrency }: ReconciliationWizardProps) {
  const words = useArea(reconcileWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const reconciliations = useLedgerStore(state => state.reconciliations || []);
  const bankLines = useLedgerStore(state => state.bankLines);
  useLedgerCollections('reconciliations', 'bankLines');
  
  const [step, setStep] = useState(1);
  const [selectedAccount, setSelectedAccount] = useState<string>('');
  const [statementDate, setStatementDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [endingBalance, setEndingBalance] = useState<string>('0');
  const [picked, setPicked] = useState<string[] | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [finalizing, setIsFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);

  const account = useMemo(() => accounts.find(a => a.name === selectedAccount || a.id === selectedAccount), [accounts, selectedAccount]);
  
  // a cheque of a closed year may clear in this one: the older entries of the account that are still open belong to the list
  const accountId = account?.id || '';
  const older = useOlderEntries(useMemo(() => (isOpen && accountId ? { kind: 'uncleared', id: accountId } : null), [isOpen, accountId]));
  const transactions = older.entries;

  const lastReconciliation = useMemo(() => {
    if (!account) return null;
    // the one the server goes on from: of two on one day the one finished last, and none that is later than this statement
    return statementBefore((reconciliations || []).filter(r => r.accountId ? r.accountId === account.id : r.accountName === account.name), statementDate) ?? null;
  }, [reconciliations, account, statementDate]);

  const beginningBalance = useMemo(() => {
    if (lastReconciliation && typeof lastReconciliation.statementBalanceCents === 'number') {
      return lastReconciliation.statementBalanceCents;
    }
    // BR-03: a recorded zero opening balance is a real zero, not an absent one — only fall back to
    // the current balance when no opening was recorded at all.
    if (account && typeof account.openingBalanceCents === 'number') return account.openingBalanceCents;
    return account?.balanceCents || 0;
  }, [lastReconciliation, account]);

  // MU-01: the statement balance is read in the books' currency minor units (¥ whole, KWD three decimals),
  // the same units as the cleared movements (lineAmount, home currency) and the server's completion check
  const reconCurrency = useBookCurrency();

  // BR-01: the transactions eligible for this account and statement date, with no search filter —
  // the search only hides rows from the screen, it must never change what the reconciliation adds up.
  const eligibleTransactions = useMemo(() => {
    const open = account ? entriesToAgree(transactions || [], account, statementDate, reconciliations || [], bankLines || [], reconCurrency) : [];
    return open.map(({ entry, amountCents, seen }) => ({ ...entry, relevantAmountCents: amountCents, seen }));
  }, [account, statementDate, transactions, reconciliations, bankLines, reconCurrency]);
  // what the bank showed already is ticked, until the person chooses
  const reconciledIds = useMemo(() => picked ?? eligibleTransactions.filter(t => t.seen).map(t => t.id), [picked, eligibleTransactions]);

  const filteredTransactions = useMemo(() => {
    if (!searchTerm.trim()) return eligibleTransactions;
    return eligibleTransactions.filter(t =>
      t.description.toLowerCase().includes(searchTerm.toLowerCase()) ||
      t.totalAmountCents.toString().includes(searchTerm)
    );
  }, [eligibleTransactions, searchTerm]);

  const stats = useMemo(() => {
    // BR-01: the cleared total is added up from every eligible selected transaction, not from the
    // rows the search happens to show — a hidden selection must not make the difference zero.
    const cleared = eligibleTransactions
      .filter(t => reconciledIds.includes(t.id))
      .reduce((sum, t) => sum + t.relevantAmountCents, 0);
    
    const targetBalance = safeParseCents(endingBalance, reconCurrency);
    const currentBalance = beginningBalance + cleared;
    const difference = targetBalance - currentBalance;

    return { cleared, beginningBalance, targetBalance, currentBalance, difference };
  }, [eligibleTransactions, reconciledIds, beginningBalance, endingBalance, reconCurrency]);

  const handleToggle = (id: string) => {
    setPicked(reconciledIds.includes(id) ? reconciledIds.filter(i => i !== id) : [...reconciledIds, id]);
  };

  const handleAutoMatch = () => {
    const targetAmountCents = safeParseCents(endingBalance, reconCurrency);
    const needed = targetAmountCents - beginningBalance;

    // Greedy matching algorithm for exact amounts
    const matches: string[] = [];
    let matchedSum = 0;

    // Sort by amount to try and find combinations
    const sorted = [...filteredTransactions].sort((a, b) => Math.abs(b.relevantAmountCents) - Math.abs(a.relevantAmountCents));

    sorted.forEach(t => {
      if (Math.abs(matchedSum + t.relevantAmountCents - needed) < Math.abs(matchedSum - needed) || 
          Math.abs(matchedSum + t.relevantAmountCents) <= Math.abs(needed)) {
        matches.push(t.id);
        matchedSum += t.relevantAmountCents;
      }
    });

    setPicked(matches);
    toast.success(words('reconciliationWizard.autoMatchedTransactionsBasedStatement', { count: matches.length }));
  };

  const handleFinalize = async () => {
    if (Math.abs(stats.difference) > 0.01) {
      toast.error(words('reconciliationWizard.differenceMustBeZeroFinalize'));
      return;
    }

    setIsFinalizing(true);
    setFinalizeError(null);
    try {
      await onComplete({
        accountId: account?.id,
        accountName: selectedAccount,
        statementDate,
        statementBalanceCents: stats.targetBalance,
        reconciledIds,
        timestamp: new Date().toISOString()
      });
      onClose();
    } catch (err) {
      console.error('Finalization error:', err);
      const detail = err instanceof Error ? err.message : '';
      setFinalizeError(detail ? `${words('reconciliationWizard.finalizeFailed')} ${detail}` : words('reconciliationWizard.finalizeFailed'));
    } finally {
      setIsFinalizing(false);
    }
  };

  if (!isOpen) return null;

  return (
    <ModalShell dialogProps={overlayDialogProps} onClose={onClose} layer="z-[300]"
      panelClassName="w-full max-w-5xl bg-[var(--ink)] rounded-[40px] shadow-2xl border border-[var(--line)] overflow-hidden flex flex-col max-h-[90dvh]">
        {/* Header */}
        <div className="p-4 md:p-10 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/30">
          <div className="flex items-center gap-6">
            <div className="w-16 h-16 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl flex items-center justify-center border border-[var(--brass)]/20 shadow-lg shadow-ledger-accent/10">
              <RefreshCw aria-hidden="true" size={32} />
            </div>
            <div>
              <h2 id={overlayTitleId} className="text-2xl font-black text-[var(--text)] uppercase italic tracking-tighter">{words('reconciliationWizard.reconcileAccount')}</h2>
              <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] mt-1 opacity-40">{step === 1 ? words('reconciliationWizard.step12StatementDetails') : words('reconciliationWizard.step2MatchTransactions', { step })}</p>
            </div>
          </div>
          <button aria-label={words('bankFeedImport.close')} onClick={onClose} className="w-12 h-12 bg-[var(--ink)] hover:bg-[var(--elevated)] rounded-xl flex items-center justify-center text-[var(--muted)] transition-all"><X aria-hidden="true" size={24} /></button>
        </div>

        <div className="flex-1 overflow-auto p-4 md:p-10 bg-[var(--ink)]">
          <AnimatePresence mode="wait">
            {step === 1 ? (
              <motion.div 
                key="step1"
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 20 }}
                className="max-w-lg mx-auto space-y-10"
              >
                <div className="space-y-8">
                  <div className="space-y-3">
                    <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] italic ms-2" label={words('bankFeedImport.bankAccount')}>
                      <select 
                        value={selectedAccount}
                        onChange={(e) => { setSelectedAccount(e.target.value); setPicked(null); }}
                        className="input-field w-full px-8 py-5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] transition-all font-black text-[var(--text)] uppercase italic tracking-tight"
                      >
                        <option value="" className="bg-[var(--ink)]">{words('reconciliationWizard.selectAccount')}</option>
                        {accounts.filter(a => a.type === 'asset' || a.type === 'liability').map(acc => (
                          <option key={acc.id} value={acc.name} className="bg-[var(--ink)] uppercase">{acc.name}</option>
                        ))}
                      </select>
                    </Labelled>
                  </div>

                  <div className="grid grid-cols-2 gap-8">
                    <div className="space-y-3">
                      <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] italic ms-2" label={words('reconciliationWizard.statementDate')}>
                        <input 
                          type="date"
                          value={statementDate}
                          onChange={(e) => { setStatementDate(e.target.value); setPicked(null); }}
                          className="input-field w-full px-8 py-5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] transition-all font-black text-[var(--text)] uppercase italic tracking-tight"
                        />
                      </Labelled>
                    </div>
                    <div className="space-y-3">
                      <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] italic ms-2" label={words('reconciliationWizard.statementEndingBalance', { currency: currencyName(reconCurrency) })}>
                        <input 
                          type="number"
                          step={amountStep(reconCurrency)}
                          value={endingBalance}
                          onChange={(e) => setEndingBalance(e.target.value)}
                          className="input-field w-full px-8 py-5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] transition-all font-mono font-black text-[var(--text)] text-lg italic"
                        />
                      </Labelled>
                    </div>
                  </div>
                </div>

                <div className="p-4 md:p-8 bg-[var(--ink)]/40 border border-[var(--line)] rounded-xl flex gap-5 shadow-inner">
                  <AlertCircle aria-hidden="true" className="text-[var(--brass-text)] shrink-0" size={24} />
                  <p className="text-xs text-[var(--muted)] leading-relaxed font-bold italic opacity-70">
                    {words('reconciliationWizard.enterEndingDateBalanceExactly')}
                  </p>
                </div>
              </motion.div>
            ) : (
              <motion.div 
                key="step2"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                className="space-y-10"
              >
                {/* Summary Bar */}
                <div className="grid grid-cols-4 gap-6">
                  <div className="p-7 bg-[var(--ink)] rounded-xl border border-[var(--line)] shadow-inner">
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] mb-2 italic">{words('reconciliationWizard.statementEndingBalance2')}</p>
                    <p className="text-xl font-black text-[var(--text)] font-mono italic tracking-tight tabular-nums">{formatCurrency(stats.targetBalance, reconCurrency)}</p>
                  </div>
                  <div className="p-7 bg-[var(--ink)] rounded-xl border border-[var(--line)] shadow-inner">
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] mb-2 italic">{words('reconciliationWizard.clearedSession')}</p>
                    <p className="text-xl font-black text-[var(--text)] font-mono italic tracking-tight tabular-nums">{formatCurrency(stats.cleared, reconCurrency)}</p>
                  </div>
                  <div className="p-7 bg-[var(--ink)] rounded-xl border border-[var(--line)] shadow-inner">
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] mb-2 italic">{words('reconciliationWizard.bookBalance')}</p>
                    <p className="text-xl font-black text-[var(--text)] font-mono italic tracking-tight tabular-nums">{formatCurrency(stats.currentBalance, reconCurrency)}</p>
                  </div>
                  <div className={cn(
                    "p-7 rounded-xl border transition-all shadow-lg",
                    Math.abs(stats.difference) < 1 ? "bg-[var(--surface)]/10 border-[var(--brass)]/30" : "bg-[var(--neg)]/10 border-[var(--neg)]/30/30"
                  )}>
                    <p className={cn(
                      "text-xs font-black uppercase tracking-[0.2em] mb-2 italic",
                      Math.abs(stats.difference) < 1 ? "text-[var(--brass-text)]" : "text-[var(--neg)]"
                    )}>{words('reconciliationWizard.difference')}</p>
                    <p className={cn(
                      "text-xl font-black font-mono italic",
                      Math.abs(stats.difference) < 1 ? "text-[var(--brass-text)]" : "text-[var(--neg)]"
                    )}>{formatCurrency(stats.difference, reconCurrency)}</p>
                  </div>
                </div>

                {/* Matching Interface */}
                <div className="bg-[var(--surface)] rounded-[40px] border border-[var(--line)] overflow-hidden shadow-sm">
                  <div className="p-6 border-b border-[var(--line)] bg-[var(--ink)]/30 flex justify-between items-center">
                    <div>
                        <h3 className="text-xs font-black text-[var(--text)] uppercase tracking-[0.3em] italic">{words('reconciliationWizard.transactionsClear')}</h3>
                        <p className="text-xs font-black text-[var(--muted)] uppercase mt-1 opacity-40">{words('reconciliationWizard.tickEntriesShownStatement')}</p>
                    </div>
                    <div className="relative">
                      <Search aria-hidden="true" className="absolute start-4 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={14} />
                      <input aria-label={words('reconciliationWizard.searchLedgerTransactions')}
                        type="text" 
                        placeholder={words('reconciliationWizard.searchTransactions')}
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="input-field ps-11 pe-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-black uppercase italic tracking-tight focus:outline-none focus:ring-1 focus:ring-[var(--focus)] text-[var(--text)] w-64 transition-all"
                      />
                    </div>
                  </div>
                  <OlderEntriesNote read={older} className="m-4" />
                  <div className="divide-y divide-ledger-line/50 max-h-[400px] overflow-auto scrollbar-thin scrollbar-thumb-ledger-line">
                    {filteredTransactions.map(t => (
                      <button type="button"
                        key={t.id}
                        aria-pressed={reconciledIds.includes(t.id)}
                        onClick={() => handleToggle(t.id)}
                        className={cn(
                          "option-state w-full min-h-11 text-start p-6 flex items-center justify-between hover:bg-[var(--ink)]/40 transition-all cursor-pointer group"
                        )}
                      >
                        <div className="flex items-center gap-6">
                          <div className={cn(
                            "w-8 h-8 rounded-xl border-2 flex items-center justify-center transition-all transform",
                            reconciledIds.includes(t.id) ? "bg-[var(--brass)] border-[var(--brass)] text-[var(--on-brass)] scale-105" : "border-[var(--line)] bg-[var(--ink)] group-hover:bg-[var(--elevated)]/50"
                          )}>
                            {reconciledIds.includes(t.id) && <CheckSquare aria-hidden="true" size={16} />}
                          </div>
                          <div>
                            <p className="text-xs font-black text-[var(--text)] uppercase italic tracking-tight">{t.description}</p>
                            <p className="text-xs text-[var(--muted)] font-black uppercase tracking-[0.2em] mt-1 opacity-50">{formatDate(t.date)} {words('reconciliationWizard.ref', { id: t.id.substring(0,8) })}</p>
                          </div>
                        </div>
                        <p className="text-sm font-black font-mono text-[var(--text)] italic tracking-tight tabular-nums">
                          {formatCurrency(t.relevantAmountCents, reconCurrency)}
                        </p>
                      </button>
                    ))}
                    {filteredTransactions.length === 0 && (
                      <div className="p-24 text-center text-[var(--muted)] font-medium uppercase tracking-wider truncate text-xs italic opacity-20">{words('reconciliationWizard.noTransactionsClearStatementDate')}</div>
                    )}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {finalizeError && <p role="alert" className="px-4 md:px-10 pb-3 text-xs font-bold text-[var(--neg)]">{finalizeError}</p>}

        {/* Footer */}
        <div className="p-4 md:p-10 border-t border-[var(--line)] flex justify-between bg-[var(--ink)]/20">
          {step === 2 && (
            <button 
              onClick={() => setStep(1)}
              className="flex items-center gap-3 px-8 py-4 bg-[var(--ink)] text-[var(--muted)] rounded-xl font-black uppercase tracking-[0.2em] text-xs border border-[var(--line)] hover:text-[var(--text)] transition-all"
            >
              <ChevronLeft aria-hidden="true" size={18} />
              {words('reconciliationWizard.back')}
            </button>
          )}
          <div className="flex-1" />
          {step === 1 ? (
            <button 
              onClick={() => {
                if (!selectedAccount) {
                  toast.error(words('reconciliationWizard.selectBankAccountContinue'));
                  return;
                }
                setStep(2);
              }}
              className="flex items-center gap-3 px-12 py-4 btn-tonal rounded-xl font-black uppercase tracking-[0.2em] text-xs hover:brightness-110 transition-all shadow-xl shadow-ledger-accent/20"
            >
              {words('reconciliationWizard.continue')}
              <ChevronRight aria-hidden="true" size={18} />
            </button>
          ) : (
            <div className="flex items-center gap-5">
              <button 
                onClick={handleAutoMatch}
                className="flex items-center gap-3 px-8 py-4 bg-[var(--ink)] text-[var(--brass-text)] rounded-xl font-black uppercase tracking-[0.1em] text-xs border border-[var(--brass)]/20 hover:bg-[var(--brass-hover)]/10 transition-all"
               aria-label={words('reconciliationWizard.autoMatch')}>
                <Sparkles aria-hidden="true" size={18} />
                {words('reconciliationWizard.autoMatch')}
              </button>
              <button 
                onClick={handleFinalize}
                disabled={finalizing}
                aria-busy={finalizing}
                className={cn(
                  "flex items-center gap-3 px-12 py-4 rounded-xl font-black uppercase tracking-[0.2em] text-xs transition-all shadow-xl",
                  Math.abs(stats.difference) < 1 
                    ? "bg-[var(--contrast-bg)] text-[var(--contrast-fg)] hover:brightness-110 shadow-ledger-google-blue/20" 
                    : "bg-[var(--ink)] text-[var(--muted)]/30 cursor-not-allowed border border-[var(--line)] grayscale"
                )} title={finalizing ? commonWords.t('loading') : undefined}>
                <CheckCircle2 aria-hidden="true" size={18} />
                {finalizing ? words('reconciliationWizard.finalizing') : words('reconciliationWizard.finishReconciliation')}
              </button>
            </div>
          )}
        </div>
    </ModalShell>
  );
}
