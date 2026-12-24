import type { TransactionLine } from '../../types';
import React, { useState, useMemo } from 'react';
import { Layers, Download, BarChart3, TrendingUp, Globe, ShieldCheck, AlertTriangle } from 'lucide-react';
import { cn, formatCurrency } from '../../lib/utils';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { IntercompanyEliminationEngine } from '../../lib/intercompanyElimination';
import { entriesByValueCode } from '../../lib/labelShares';
import { isIncomeAccount } from '../../lib/accountUtils';
import { buildSelfProvingEliminations } from '../../lib/selfBalancingDimensions';
import { labelRoleFindings } from '../../lib/labelRoles';
import { computeSharedTransactionIdentity } from '../../lib/algorithms/shared-transaction-identity';
import { useBookCurrency } from '../../hooks/useBookCurrency';

export default function Consolidation() {
  const bookCurrency = useBookCurrency();
  const written = useLedgerStore(s => s.transactions);
  const values = useLedgerStore(s => s.dimensionNodes);
  // a company named by its code and by its name is one company, or its own entries look like trade between two
  const transactions = useMemo(() => entriesByValueCode(written, 'world', values || []), [written, values]);
  const accounts = useLedgerStore(s => s.accounts);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = currentWorkspace?.id || 'default';
  
  const summary = useMemo(() => {
    const incomeAccountIds = new Set(accounts.filter(a => isIncomeAccount(a)).map(a => a.id));
    const expenseAccountIds = new Set(accounts.filter(a => a.type === 'expense').map(a => a.id));

    const isIncomeLine = (l: TransactionLine) => incomeAccountIds.has(l.accountId) || l.category?.toLowerCase().includes('income') || l.category?.toLowerCase().includes('revenue');
    const isExpenseLine = (l: TransactionLine) => expenseAccountIds.has(l.accountId) || l.category?.toLowerCase().includes('expense') || l.category?.toLowerCase().includes('cogs');

    return IntercompanyEliminationEngine.generateConsolidatedSummary(transactions, isIncomeLine as (line: TransactionLine) => boolean, isExpenseLine as (line: TransactionLine) => boolean, bookCurrency);
  }, [transactions, accounts, bookCurrency]);

  const selfProvingReport = useMemo(
    () => buildSelfProvingEliminations([{ workspaceId, transactions }]),
    [workspaceId, transactions],
  );
  // this screen loads one company's books, so a transfer's other side in another company is not here to match:
  // it is counted as not checked, never as a discrepancy
  const elsewhere = selfProvingReport.pairs.filter(p => {
    const other = p.sourceWorkspaceId === workspaceId ? p.targetWorkspaceId : p.sourceWorkspaceId;
    return p.status === 'unmatched_counterparty' && Boolean(other) && other !== workspaceId;
  }).length;
  const discrepancies = selfProvingReport.discrepancyCount - elsewhere;
  const sharedIdentity = useMemo(
    () => computeSharedTransactionIdentity(transactions),
    [transactions],
  );
  const dimensionFindings = useMemo(
    () => labelRoleFindings(transactions, currentWorkspace?.dimensions, accounts),
    [transactions, currentWorkspace?.dimensions, accounts],
  );

  const [activeTab, setActiveTab] = useState<'matrix' | 'adjustments'>('matrix');

  return (
    <div className="h-full flex flex-col bg-[var(--ink)] text-[var(--text)]">
      <div className="px-4 sm:px-8 py-6 bg-[var(--surface)] border-b border-[var(--line)] text-[var(--text)] flex flex-col sm:flex-row justify-between items-start gap-4 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-3 text-[var(--text)]">
            <Layers className="w-6 h-6 text-[var(--brass-text)]" />
            Multi-Entity Consolidation
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            Dynamic coordinate-based sub-ledgers with automatic intercompany transfer elimination.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="bg-[var(--surface)]/80 min-h-11 px-3 py-1.5 rounded-xl border border-[var(--line)] flex items-center gap-2 text-xs font-mono text-[var(--faint)]">
            <Globe className="w-3.5 h-3.5 text-[var(--pos)]" />
            <span>Companies: {summary.worldStatements.length}</span>
          </div>
          <div className="min-w-0 space-y-1"><button className="disabled:cursor-not-allowed disabled:opacity-50 min-h-11 px-4 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl text-sm font-bold flex items-center gap-2 hover:bg-[var(--brass)] transition-colors" type="button" disabled aria-describedby="consolidation-export-help" title="Export is unavailable until complete consolidated history is supported." aria-label="Export Report">
            <Download className="w-4 h-4" /> Export Report
          </button>
            <p id="consolidation-export-help" className="text-xs text-[var(--muted)] max-w-sm">Export is unavailable until complete consolidated history is supported.</p></div>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4 sm:p-8">
        <div className="flex flex-wrap p-1 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-sm hover:shadow-md transition-shadow duration-200 mb-6 w-full sm:w-max">
          {[
            { id: 'matrix', label: 'Consolidated Matrix', icon: BarChart3 },
            { id: 'adjustments', label: 'Top-Level Adjustments', icon: TrendingUp }
          ].map(tab => (
             <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as unknown as React.SetStateAction<"matrix" | "adjustments">)}
                className={cn(
                   "min-h-11 px-4 sm:px-6 py-2 rounded-lg text-sm font-bold flex items-center gap-2 transition-all",
                   activeTab === tab.id ? "bg-[var(--contrast-bg)] text-[var(--contrast-fg)]" : "text-[var(--muted)] hover:bg-[var(--ink)]"
                )}
             >
                <tab.icon className="w-4 h-4" /> {tab.label}
             </button>
          ))}
        </div>

        {activeTab === 'matrix' && (
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-2xl overflow-hidden shadow-sm">
            <div className="p-4 bg-[var(--ink)] border-b border-[var(--line)] text-xs font-bold text-[var(--text)] uppercase tracking-wider flex flex-wrap justify-between items-center gap-2">
              <span>Company sub-ledgers</span>
              <span className="text-[var(--neg)] font-mono text-xs tabular-nums">Intercompany Eliminations: {formatCurrency(summary.eliminatedTransferCents, bookCurrency)}</span>
            </div>
            
            <div className="overflow-x-auto">
            <div className="divide-y divide-[var(--line)] min-w-[700px]">
              <div className="grid grid-cols-12 p-4 bg-[var(--surface)]/80 dark:bg-[var(--elevated)] text-xs font-bold text-[var(--muted)] uppercase tracking-wider">
                <div className="col-span-4">Company / Sub-ledger</div>
                <div className="col-span-2 text-right">Transactions</div>
                <div className="col-span-2 text-right">Total Revenue</div>
                <div className="col-span-2 text-right">Total Expenses</div>
                <div className="col-span-2 text-right text-[var(--brass-text)] dark:text-[var(--brass-text)]">Net Income</div>
              </div>

              {summary.worldStatements.map(stmt => (
                <div key={stmt.world} className="grid grid-cols-12 p-4 items-center hover:bg-[var(--ink)] transition-colors font-mono text-sm">
                  <div className="col-span-4 font-bold font-sans text-[var(--text)] capitalize flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-[var(--brass)]"></span>
                    {stmt.world}
                  </div>
                  <div className="col-span-2 text-right text-[var(--muted)]">{stmt.transactionCount}</div>
                  <div className="col-span-2 text-right text-[var(--pos)] tabular-nums">{formatCurrency(stmt.totalRevenueCents, bookCurrency)}</div>
                  <div className="col-span-2 text-right text-[var(--text)] tabular-nums">{formatCurrency(stmt.totalExpenseCents, bookCurrency)}</div>
                  <div className={cn("col-span-2 text-right font-bold", stmt.netIncomeCents >= 0 ? "text-[var(--brass-text)] dark:text-[var(--brass-text)]" : "text-[var(--neg)]", "tabular-nums")}>
                    {formatCurrency(stmt.netIncomeCents, bookCurrency)}
                  </div>
                </div>
              ))}

              <div className="grid grid-cols-12 p-4 items-center bg-[var(--contrast-bg)] text-[var(--contrast-fg)] font-mono text-sm font-bold">
                <div className="col-span-4 font-sans uppercase tracking-wider text-xs">Consolidated Group Total</div>
                <div className="col-span-2 text-right text-[var(--muted)]">{transactions.length}</div>
                <div className="col-span-2 text-right text-[var(--pos)] tabular-nums">{formatCurrency(summary.consolidatedRevenueCents, bookCurrency)}</div>
                <div className="col-span-2 text-right text-[var(--faint)] tabular-nums">{formatCurrency(summary.consolidatedExpenseCents, bookCurrency)}</div>
                <div className={cn("col-span-2 text-right font-bold text-base", summary.consolidatedNetIncomeCents >= 0 ? "text-[var(--brass-text)]" : "text-[var(--neg)]", "tabular-nums")}>
                  {formatCurrency(summary.consolidatedNetIncomeCents, bookCurrency)}
                </div>
              </div>
            </div>
            </div>
          </div>
        )}

        {activeTab === 'adjustments' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <div className="flex items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
                  <ShieldCheck className="w-4 h-4 text-[var(--pos)]" aria-hidden="true" />
                  Self-Proving Eliminations
                </div>
                <p className="text-2xl font-black mt-2 text-[var(--text)]">
                  {discrepancies > 0 || (selfProvingReport.untranslatedCount || 0) > 0 ? `${discrepancies} discrepancy`
                    : elsewhere > 0 ? 'Not checked here' : 'Balanced (0 discrepancy)'}
                </p>
                <p className="text-xs text-[var(--muted)] mt-1">
                  {selfProvingReport.matchedCount} matched Due From / Due To pairs · {formatCurrency(selfProvingReport.totalEliminatedCents, bookCurrency)} eliminated
                  {elsewhere > 0 && ` · ${elsewhere} with the other side in another company, not checked on this screen`}
                </p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <div className="flex items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
                  <Globe className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
                  Bilateral Identity Hashes
                </div>
                <p className="text-2xl font-black mt-2 text-[var(--text)]">
                  {sharedIdentity.totalSharedCount}
                </p>
                <p className="text-xs text-[var(--muted)] mt-1">
                  SHA-256 dual-perspective intercompany records
                </p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <div className="flex items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
                  {dimensionFindings.length === 0 ? (
                    <ShieldCheck className="w-4 h-4 text-[var(--pos)]" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[var(--warn)]" aria-hidden="true" />
                  )}
                  Self-Balancing Dimensions
                </div>
                <p className="text-2xl font-black mt-2 text-[var(--text)]">
                  {dimensionFindings.length === 0 ? 'All balanced' : `${dimensionFindings.length} open`}
                </p>
                <p className="text-xs text-[var(--muted)] mt-1">
                  Each self-balancing fund, property, or entity nets to zero
                </p>
              </div>
            </div>

            {sharedIdentity.pairs.length > 0 && (
              <div className="bg-[var(--surface)] border border-[var(--line)] rounded-2xl p-5">
                <h2 className="text-sm font-bold text-[var(--text)] mb-3">Shared-Identity Intercompany Ledger</h2>
                <div className="space-y-2 text-xs font-mono">
                  {sharedIdentity.pairs.slice(0, 8).map(pair => (
                    <div key={pair.txId} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--ink)] border border-[var(--line)]">
                      <span className="font-sans font-semibold text-[var(--text)]">{pair.sourceEntity} → {pair.targetEntity}</span>
                      <span className="text-[var(--muted)]">{pair.hashSignature}</span>
                      <span className="font-bold text-[var(--pos)]">{formatCurrency(pair.amountCents, bookCurrency)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
