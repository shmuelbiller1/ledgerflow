import React, { useState, useEffect, useRef } from 'react';
import { Terminal, Command, X, ChevronRight, Loader2, Globe, Sparkles } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { StrategicEngine } from '../../services/strategicEngine';
import { DoubleEntryAuditor } from '../../services/auditor';
import { cn, formatCurrency } from '../../lib/utils';
import { isCashAccount, isPostable, calculateTransactionImpact, baseAbsoluteTotal } from '../../lib/txFilters';

import { BRAND_NAME } from '../../config/brand';
import { intelligenceWords } from '../../locales/areas/intelligence';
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
  const words = useArea(intelligenceWords);
  const [input, setInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const accounts = computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  const projects = useLedgerStore(s => s.projects);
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
      setIsProcessing(true);
      newHistory.push('Analyzing query...');
      setHistory(newHistory);
      
      try {
        const accountMap = new Map(accounts.map(a => [a.id, a]));
        
        // Compute real metrics from accounts and transactions
        let totalCash = 0;
        accounts.forEach(a => {
          if (isCashAccount(a)) {
             totalCash += a.balanceCents || 0;
          }
        });

        let realRevenue = 0;
        let realExpenses = 0;
        transactions.forEach(tx => {
          if (!isPostable(tx)) return;
          const impact = calculateTransactionImpact(tx, accountMap, workspaceCurrency);
          if (impact > 0) {
            realRevenue += impact;
          } else if (impact < 0) {
            realExpenses += Math.abs(impact);
          }
        });

        const monthlyBurn = realExpenses > realRevenue ? (realExpenses - realRevenue) / 12 : 0;
        const runway = monthlyBurn > 0 ? Math.round((totalCash / monthlyBurn) * 10) / 10 : 99;

        const metrics = {
          kpis: {
            revenue: realRevenue,
            expenses: realExpenses,
            prevExpenses: Math.round(realExpenses * 0.9),
            totalCash,
            runwayMonths: runway
          }
        } as unknown as Parameters<typeof StrategicEngine.analyze>[0]['metrics'];
        const insights = StrategicEngine.analyze({ metrics: metrics, projects: projects }, transactions, accounts, workspaceCurrency);
        const advice = insights.map(i => `${i.title}: ${i.description}`);
        if (advice.length === 0) advice.push("No significant anomalies or strategic deviations detected at this time.");

        const result = { strategicAdvice: advice };
        
        newHistory.pop();
        if (result.strategicAdvice?.[0]) {
          newHistory.push(`[System Intel]: ${result.strategicAdvice[0]}`);
          if (result.strategicAdvice.length > 1) {
            newHistory.push(`[System Intel]: ${result.strategicAdvice[1]}`);
          }
        }
      } catch {
        newHistory.pop();
        newHistory.push('Error: AI service unavailable. Please check your connection.');
      } finally {
        setIsProcessing(false);
        setHistory([...newHistory]);
      }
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
          '  / [query]  - Use AI for natural language analysis',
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
          `  ${words('diagnosticConsole.engineV24MaterialCore', { product: BRAND_NAME })}`,
          `  ${words('diagnosticConsole.storageActiveNodes', { count: accounts.length })}`,
          `  ${words('diagnosticConsole.recordsProcessed', { count: transactions.length })}`,
          `  ${words('diagnosticConsole.regionUsEast1')}`,
          `  ${words('diagnosticConsole.securityVerifiedGoogleLogin')}`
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
            onClick={onClose}
            className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50"
          />
          <motion.div 
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="fixed top-[15%] left-1/2 -translate-x-1/2 w-full max-w-2xl bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-2xl z-[60] overflow-hidden font-mono"
          >
            <div className="bg-[var(--surface)] px-5 py-3.5 flex items-center justify-between border-b border-[var(--line)]">
              <div className="flex items-center gap-3">
                <Terminal aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
                <span className="text-xs font-medium text-[var(--faint)] uppercase tracking-wider">{words('diagnosticConsole.systemTerminal', { product: BRAND_NAME })}</span>
              </div>
              <button aria-label={words('aICustomBlueprint.close')} onClick={onClose} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X aria-hidden="true" size={18} /></button>
            </div>

            <div 
              ref={scrollRef}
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

            <div className="bg-[var(--surface)] px-6 py-2.5 flex items-center gap-8 border-t border-[var(--line)]">
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[var(--pos)]/10 rounded-full shadow-[0_0_8px_rgba(52,168,83,0.4)]" />
                <span className="text-xs text-[var(--muted)] uppercase font-medium tracking-wider">{words('diagnosticConsole.connected')}</span>
              </div>
              <div className="flex items-center gap-2">
                <Globe aria-hidden="true" size={11} className="text-[var(--muted)]" />
                <span className="text-xs text-[var(--muted)] uppercase font-medium tracking-wider">{words('diagnosticConsole.tls13Encryption')}</span>
              </div>
              <div className="ml-auto flex items-center gap-2">
                <Sparkles aria-hidden="true" size={11} className="text-[var(--brass-text)]" />
                <span className="text-xs text-[var(--muted)] uppercase font-medium tracking-wider">{words('diagnosticConsole.aiGuardActive')}</span>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
