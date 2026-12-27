import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { runCommand } from '../../lib/runCommand';
import React, { useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { 
  Calendar, 
  Lock, 
  Unlock, 
  CheckCircle2, 
  AlertTriangle, 
  ArrowRight,
  ShieldCheck,
  History,
  Settings2,
  FileText
} from 'lucide-react';
import { toast } from 'sonner';
import { format, startOfMonth, endOfMonth, subMonths } from 'date-fns';
import { cn, formatCurrency, formatDate } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';
import { monthCloseState } from '../../lib/periodLock';
import { isPostable, calculateTransactionImpact, lineAmount, isRevenueAccount, isExpenseAccount } from '../../lib/txFilters';
import { useServerActivity } from '../../hooks/useServerActivity';
import { countActivity, sumActivity } from '../../lib/periodActivity';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { monthTitle } from '../../lib/monthTitle';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';

function FiscalPeriodManager() {
  const words = useArea(financeWords);
  const bookCurrency = useBookCurrency();
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const workspace = workspaces.find(w => w.id === currentWorkspaceId);
  const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const homeCurrency = workspace?.currency;
  
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const lockDate = useLedgerStore(s => s.lockDate);

  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null);

  // Derive periods for the last 12 months + current
  const periods = (() => {
    const list = [];
    let curr = startOfMonth(new Date());
    for (let i = 0; i < 18; i++) {
      const pId = format(curr, 'yyyy-MM');
      // Closed (soft or hard) under the workspace's lock dates (src/lib/periodLock.ts)
      const isLocked = monthCloseState(pId, workspace) !== 'open';
      list.push({
        id: pId,
        label: monthTitle(pId),
        startDate: format(startOfMonth(curr), 'yyyy-MM-dd'),
        endDate: format(endOfMonth(curr), 'yyyy-MM-dd'),
        isLocked
      });
      curr = subMonths(curr, 1);
    }
    return list;
  })();

  // Closing goes through the server (role check, drafts check, audit log): periodCloseService.ts
  const closeMonth = async (month: string) => {
    if (!currentWorkspaceId) return;
    setIsProcessing(true);
    try {
      const data = await runCommand<{ lockDate?: string; softLockDate?: string }>({
        path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId)}/periods/${month}/close`,
        method: 'POST',
        body: { mode: 'hard' },
      });
      setWorkspaces(workspaces.map(w => (w.id === currentWorkspaceId ? { ...w, lockDate: data.lockDate, softLockDate: data.softLockDate } : w)));
      toast.success(words('fiscalPeriodManager.closed', { month: monthTitle(month) }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : words('fiscalPeriodManager.periodCouldNotBeClosed'));
    } finally {
      setIsProcessing(false);
    }
  };

  // L-123 step 3e: when the loaded entries are capped, a month they may miss is audited from the server's sums
  const { activity, serverMonths } = useServerActivity(periods[periods.length - 1]?.startDate || '', periods[0]?.endDate || '');

  const runPeriodAudit = (period: { id: string; startDate: string; endDate: string; label: string; isLocked: boolean }) => {
    if (serverMonths) {
      const accountMap = new Map(accounts.map(a => [a.id, a]));
      const profitLine = (id: string) => { const a = accountMap.get(id); return isRevenueAccount(a) || isExpenseAccount(a); };
      const { entries, unbalanced } = countActivity(activity, period.id, period.id);
      // calculateTransactionImpact: minus each revenue and expense line
      const netImpact = -sumActivity(activity, period.id, period.id, profitLine, a => a.net);
      return { txCount: entries, netImpact, isBalanced: unbalanced === 0, unbalancedCount: unbalanced };
    }
    const periodTxs = transactions.filter(t => 
      isPostable(t) && 
      t.date >= period.startDate && 
      t.date <= period.endDate
    );

    const accountMap = new Map(accounts.map(a => [a.id, a]));
    const totalImpact = periodTxs.reduce((sum, t) => sum + calculateTransactionImpact(t, accountMap, bookCurrency), 0);
    
    // Check for unbalanced JEs in this period
    const unbalanced = periodTxs.filter(t => {
      const sum = (t.lines || []).reduce((s, l) => s + lineAmount(l, t, homeCurrency), 0);
      return Math.abs(sum) > 0;
    });

    return {
      txCount: periodTxs.length,
      netImpact: totalImpact,
      isBalanced: unbalanced.length === 0,
      unbalancedCount: unbalanced.length
    };
  };

  const handleClosePeriod = async (period: { id: string; startDate: string; endDate: string; label: string; isLocked: boolean }) => {
    const audit = runPeriodAudit(period);
    
    if (!audit.isBalanced) {
      toast.error(words('fiscalPeriodManager.cannotClosePeriodFoundUnbalanced', { unbalancedCount: audit.unbalancedCount }));
      return;
    }

    if (audit.txCount === 0) {
      toast.warning(words('fiscalPeriodManager.closingEmptyPeriodNoTransactions'));
    }

    await closeMonth(period.id);
    setSelectedPeriod(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-[var(--panel)] p-6 rounded-3xl border border-[var(--color-ledger-line)] shadow-xs">
        <div>
          <h1 className="text-xl font-bold text-[var(--text)] flex items-center gap-2.5">
            <Lock className="w-5 h-5 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />
            {words('fiscalPeriodManager.fiscalPeriodsHardClose')}
          </h1>
          <p className="text-xs text-[var(--muted)] mt-1">
            {words('fiscalPeriodManager.manageAccountingPeriodsLockFinished')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-xl border border-[var(--line)]">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--pos)]" />
            <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-tight">{words('fiscalPeriodManager.activeLockDate')}</span>
            <span className="text-xs font-mono font-bold text-[var(--text)]">{formatDate(lockDate) || words('fiscalPeriodManager.none')}</span>
          </div>
          {lockDate && canWrite && (
            <button 
              onClick={() => setActiveTab('month-end-close')}
              disabled={isProcessing}
              aria-busy={isProcessing}
              className="p-2 bg-[var(--neg)]/10 text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-xl transition-colors cursor-pointer"
              title={words('fiscalPeriodManager.reopenPeriodMonthEndClose')}
              aria-label={words('fiscalPeriodManager.reopenPeriodMonthEndClose2')}
            >
              <Unlock className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Period List */}
        <div className="lg:col-span-2 space-y-3">
          <h2 className="text-sm font-bold text-[var(--text)] px-1">{words('fiscalPeriodManager.accountingCycles')}</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {periods.map(p => (
              <div 
                key={p.id}
                role="presentation" onClick={() => { if (canWrite) setSelectedPeriod(p.id); }}
                className={cn(
                  "p-4 rounded-2xl border transition-all cursor-pointer group relative overflow-hidden",
                  p.isLocked 
                    ? "bg-[var(--surface)] dark:bg-[var(--elevated)] border-[var(--line)] opacity-80" 
                    : "bg-[var(--panel)] border-[var(--line)] hover:border-[var(--brass-line)] hover:shadow-md"
                )}
              >
                <button type="button" aria-pressed={selectedPeriod === p.id} className="option-state w-full text-start flex items-center justify-between mb-3 rounded-lg border border-transparent p-2 font-medium">
                  <div className="flex items-center gap-2.5">
                    <div className={cn(
                      "p-2 rounded-lg",
                      p.isLocked ? "bg-[var(--elevated)] text-[var(--muted)]" : "bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)]"
                    )}>
                      <Calendar className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-sm text-[var(--text)]">{p.label}</p>
                      <p className="text-xs text-[var(--muted)] font-medium uppercase tracking-wider">
                        {formatDate(p.startDate)} — {formatDate(p.endDate)}
                      </p>
                    </div>
                  </div>
                  {p.isLocked ? (
                    <Lock className="w-3.5 h-3.5 text-[var(--muted)]" />
                  ) : (
                    <div className="w-2 h-2 rounded-full bg-[var(--brass)] animate-pulse" />
                  )}
                </button>

                <div className="flex items-center justify-between pt-3 border-t border-[var(--line)]">
                  <span className={cn(
                    "text-xs font-bold px-2 py-0.5 rounded-full uppercase",
                    p.isLocked ? "bg-[var(--elevated)] text-[var(--muted)]" : "bg-[var(--pos)]/10 text-[var(--pos)]"
                  )}>
                    {p.isLocked ? words('fiscalPeriodManager.closed2') : words('fiscalPeriodManager.openCycle')}
                  </span>
                  
                  {!p.isLocked && canWrite && (
                    <button type="button" onClick={() => setSelectedPeriod(p.id)} className="min-h-11 text-xs font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)] flex items-center gap-1">
                      {words('fiscalPeriodManager.reviewPeriod')} <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Audit & Action Sidebar */}
        <div className="space-y-4">
          <div className="bg-[var(--panel)] p-6 rounded-3xl border border-[var(--color-ledger-line)] shadow-xs sticky top-6">
            <h2 className="text-sm font-bold text-[var(--text)] mb-4 flex items-center gap-2">
              <History className="w-4 h-4 text-[var(--muted)]" />
              {words('fiscalPeriodManager.periodClosingAudit')}
            </h2>

            {selectedPeriod ? (
              <div className="space-y-6">
                <div className="p-4 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-2xl border border-[var(--line)] space-y-3">
                  <p className="text-xs font-bold text-[var(--muted)] uppercase">{words('fiscalPeriodManager.target', { label: (periods.find(p => p.id === selectedPeriod)?.label) ?? '' })}</p>
                  
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[var(--muted)]">{words('fiscalPeriodManager.totalTransactions')}</span>
                      <span className="text-xs font-mono font-bold">{runPeriodAudit(periods.find(p => p.id === selectedPeriod)!).txCount}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[var(--muted)]">{words('fiscalPeriodManager.netPeriodImpact')}</span>
                      <span className={cn(
                        "text-xs font-mono font-bold",
                        runPeriodAudit(periods.find(p => p.id === selectedPeriod)!).netImpact >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
                      )}>
                        {formatCurrency(runPeriodAudit(periods.find(p => p.id === selectedPeriod)!).netImpact, bookCurrency)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-[var(--line)]">
                      <span className="text-xs font-bold text-[var(--text)]">{words('fiscalPeriodManager.integrityCheck')}</span>
                      {runPeriodAudit(periods.find(p => p.id === selectedPeriod)!).isBalanced ? (
                        <div className="flex items-center gap-1 text-[var(--pos)]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span className="text-xs font-bold uppercase">{words('fiscalPeriodManager.balanced')}</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 text-[var(--neg)]">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span className="text-xs font-bold uppercase">{words('fiscalPeriodManager.unbalanced')}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {canWrite && <div className="space-y-3">
                  <button 
                    disabled={isProcessing || periods.find(p => p.id === selectedPeriod)?.isLocked}
                    aria-busy={isProcessing}
                    onClick={() => handleClosePeriod(periods.find(p => p.id === selectedPeriod)!)}
                    className="w-full py-3 bg-[var(--contrast-bg)] hover:brightness-95 disabled:bg-[var(--muted)] text-[var(--contrast-fg)] text-xs font-bold rounded-xl transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    {isProcessing ? words('fiscalPeriodManager.closing') : words('fiscalPeriodManager.hardClosePeriod')}
                  </button>
                  <p className="text-xs text-center text-[var(--muted)] italic px-2">
                    {words('fiscalPeriodManager.closingPeriodPreventsAnyFuture')}
                  </p>
                </div>}
              </div>
            ) : (
              <div className="py-12 text-center text-[var(--muted)]">
                <Settings2 className="w-8 h-8 mx-auto mb-2 opacity-50" />
                <p className="text-xs font-medium">{words('fiscalPeriodManager.selectPeriodRunAuditInitiate')}</p>
              </div>
            )}
          </div>

          <div className="bg-[var(--brass)] p-6 rounded-3xl text-[var(--on-brass)] shadow-lg relative overflow-hidden group">
            <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:scale-110 transition-transform">
              <FileText className="w-24 h-24 rotate-12" />
            </div>
            <h3 className="text-sm font-bold text-[var(--on-brass)] mb-2 relative z-10">{words('fiscalPeriodManager.yearEndClose')}</h3>
            <p className="text-xs text-[var(--on-brass)]/85 mb-4 relative z-10 leading-relaxed">
              {words('fiscalPeriodManager.reviewClosingChecksClosingWorkspace')}
            </p>
            <button type="button" onClick={() => setActiveTab('month-end-close')} className="w-full min-h-11 py-2 bg-[var(--on-brass)]/15 hover:bg-[var(--on-brass)]/25 text-[var(--on-brass)] text-xs font-bold rounded-lg border border-[var(--on-brass)]/30 transition-all cursor-pointer relative z-10">
              {words('fiscalPeriodManager.openClosingWorkspace')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function FiscalPeriodManagerScreen() {
  return <LinkedRecordBoundary types={['period']}><FiscalPeriodManager /></LinkedRecordBoundary>;
}
