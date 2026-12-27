import React, { useState, useEffect, useRef } from 'react';
import { Terminal, Command, X, ChevronRight, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useEntryWho } from '../../areas/reports/ui/useEntryParties';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { booksFindings } from '../../lib/booksFindings';
import { DoubleEntryAuditor } from '../../services/auditor';
import { cn, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { baseAbsoluteTotal } from '../../lib/txFilters';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';

import { BRAND_NAME } from '../../config/brand';
import { shellWords } from '../../locales/areas/shell-words';
import { useArea } from '../../locales/useArea';
interface DiagnosticConsoleProps {
  isOpen: boolean;
  onClose: () => void;
}

function withHistoryKeys(history: string[]) {
  const occurrences = new Map<string, number>();
  return history.map(line => {
    const occurrence = occurrences.get(line) ?? 0;
    occurrences.set(line, occurrence + 1);
    return { line, key: JSON.stringify([line, occurrence]) };
  });
}

export default function DiagnosticConsole({ isOpen, onClose }: DiagnosticConsoleProps) {
  const words = useArea(shellWords);
  const [input, setInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestClose = useGuardedClose(input.trim() !== '', words('diagnosticConsole.systemTerminal', { product: BRAND_NAME }), onClose, isOpen);
  const { dialogProps, titleId } = useDialog(requestClose, isOpen);

  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const accounts = computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  const projects = useLedgerStore(s => s.projects);
  // the lists that say who an entry is with load once the question is typed
  const whoOf = useEntryWho(transactions, isOpen && input.trim().startsWith('/'));
  useAuthStore(s => s.userProfile);
  const workspaceCurrency = useBookCurrency();

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [history]);

  const handleCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isProcessing) return;

    const cmd = input.trim();
    const newHistory = [...history, `> ${cmd}`];
    setInput('');

    if (cmd.startsWith('/')) {
      const found = booksFindings({ transactions, accounts, projects, nodes: useLedgerStore.getState().dimensionNodes, whoOf, currency: workspaceCurrency, today: getLocalDateISO() });
      setHistory([...newHistory, ...(found.length ? found.map(line => `  ${line}`) : [words('diagnosticConsole.nothingStandsOut')])]);
      return;
    }

    const command = cmd.toLowerCase();
    switch (command) {
      case 'help':
        newHistory.push(
          words('diagnosticConsole.availableCommands'),
          `  ${words('diagnosticConsole.accountsListAllConnectedFinancial')}`,
          `  ${words('diagnosticConsole.historyDisplayRecentTransactions')}`,
          `  ${words('diagnosticConsole.auditRunSystemWideIntegrity')}`,
          `  ${words('diagnosticConsole.statusShowCurrentSystemHealth')}`,
          `  ${words('diagnosticConsole.checkBooks')}`,
          `  ${words('diagnosticConsole.clearClearTerminalScreen')}`,
          `  ${words('diagnosticConsole.exitCloseTerminal')}`
        );
        break;
      case 'accounts':
        accounts.forEach(a => {
          newHistory.push(`  [Node] ${a.name.padEnd(20)} | Bal: ${formatCurrency((a.balanceCents || 0), workspaceCurrency)}`);
        });
        break;
      case 'history':
        transactions.slice(0, 25).forEach(t => {
          newHistory.push(`  [Tx] ${t.date} | ${t.description.slice(0, 30).padEnd(32)} | ${formatCurrency(baseAbsoluteTotal(t, workspaceCurrency), workspaceCurrency)}`);
        });
        if (transactions.length > 25) newHistory.push(`  ${words('diagnosticConsole.moreTransactions', { count: transactions.length - 25 })}`);
        break;
      case 'audit': {
        setIsProcessing(true);
        newHistory.push(words('diagnosticConsole.runningComprehensiveCryptographicIntegrityAudit'));
        setHistory([...newHistory]);
        
        // Execute real auditor logic
        const { accounts: allAccounts } = useLedgerStore.getState();
        const auditResult = DoubleEntryAuditor.auditLedger(transactions, allAccounts, undefined, workspaceCurrency);
        
        newHistory.push(auditResult.isBalanced ? words('diagnosticConsole.auditCompleteSystemBalanced') : words('diagnosticConsole.auditCompleteImbalanceDetected'));
        newHistory.push(`> Total Debits: ${formatCurrency(auditResult.totalDebits, workspaceCurrency)}`);
        newHistory.push(`> Total Credits: ${formatCurrency(auditResult.totalCredits, workspaceCurrency)}`);
        if (!auditResult.hashChainValid) {
           newHistory.push(words('diagnosticConsole.warningCryptographicChainDriftDetected', { brokenChainIndex: String(auditResult.brokenChainIndex) }));
        }
        setIsProcessing(false);
        break;
      }
      case 'perf': {
        const start = performance.now();
        // Trigger a recomputation to measure engine efficiency
        useLedgerStore.getState().recomputeBalances();
        const end = performance.now();
        newHistory.push(`> Engine Recomputation: ${(end-start).toFixed(2)}ms`);
        newHistory.push(`> Record Density: ${transactions.length} txs / ${accounts.length} accounts`);
        break;
      }
      case 'status':
        newHistory.push(
          words('diagnosticConsole.systemStatus'),
          `  ${words('diagnosticConsole.storageActiveNodes', { count: accounts.length })}`,
          `  ${words('diagnosticConsole.recordsProcessed', { count: transactions.length })}`
        );
        break;
      case 'clear':
        setHistory([]);
        return;
      case 'exit':
        onClose();
        return;
      default:
        newHistory.push(words('diagnosticConsole.unknownCommandTypeHelpList', { command }));
    }

    setHistory(newHistory);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={requestClose}
            className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50"
          />
          <motion.div {...dialogProps}
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="fixed top-[15%] left-1/2 -translate-x-1/2 w-full max-w-2xl bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-2xl z-[60] overflow-hidden font-mono"
          >
            <div className="bg-[var(--surface)] px-5 py-3.5 flex items-center justify-between border-b border-[var(--line)]">
              <div className="flex items-center gap-3">
                <Terminal aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
                <span id={titleId} className="text-xs font-medium text-[var(--faint)] uppercase tracking-wider">{words('diagnosticConsole.systemTerminal', { product: BRAND_NAME })}</span>
              </div>
              <button aria-label={words('aICustomBlueprint.close')} onClick={requestClose} className="dialog-close text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X aria-hidden="true" size={18} /></button>
            </div>

            <div 
              ref={scrollRef}
              role="region" aria-label={words('diagnosticConsole.systemTerminal', { product: BRAND_NAME })} tabIndex={0}
              className="min-h-[250px] max-h-[55vh] p-6 overflow-y-auto custom-scrollbar text-xs leading-relaxed text-[var(--faint)]"
            >
              {withHistoryKeys(history).map(({ line, key }) => (
                <div key={key} className={cn(
                  "mb-1 whitespace-pre-wrap",
                  line.startsWith('>') ? "text-[var(--brass-text)] font-bold" :
                  line.toLowerCase().includes('error') ? "text-[var(--neg)]" : "opacity-90"
                )}>
                  {line}
                </div>
              ))}
              {isProcessing && (
                <div className="flex items-center gap-2 text-[var(--brass-text)] mt-1 animate-pulse">
                  <Loader2 aria-hidden="true" size={12} className="animate-spin" />
                  <span>{words('aICommandCenter.processing')}</span>
                </div>
              )}
            </div>

            <form onSubmit={handleCommand} className="px-6 py-4 bg-[var(--surface)] border-t border-[var(--line)] flex items-center gap-3">
              <ChevronRight aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
              <input aria-label={words('diagnosticConsole.diagnosticCommand')}
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={words('diagnosticConsole.typeCommand')}
                className="input-field flex-1 bg-transparent border-none outline-none text-[var(--faint)] text-[0.8125rem] placeholder:text-[var(--muted)]"
              />
              <div className="flex items-center gap-2 px-2.5 py-1 bg-[var(--surface)] rounded-md border border-[var(--line)]">
                <Command aria-hidden="true" size={10} className="text-[var(--muted)]" />
                <span className="text-xs font-medium text-[var(--muted)]">{words('diagnosticConsole.enter')}</span>
              </div>
            </form>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
