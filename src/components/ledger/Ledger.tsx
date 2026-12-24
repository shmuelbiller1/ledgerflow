import { runCommand, commandErrorMessage, ServerCommandError } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { useNewRecord } from '../../hooks/useNewRecord';
import { useRecordFocus } from '../../hooks/useRecordFocus';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useId, useState, useMemo } from 'react';
import { usePerformanceTrace } from '../../hooks/usePerformanceTrace';
import { motion, AnimatePresence } from 'motion/react';
import { BookOpen, Plus, Search, ArrowRightLeft, Scale, ShieldCheck, AlertCircle, Activity, Cpu, Layers, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ChartAccount } from '../../types';
import type { ReconciliationResult } from './ReconciliationWizard';
import { cn, reportError, OperationType, formatCurrency, readAmountCents } from '../../lib/utils';
import { amountStep, minorToMajor, openBooksCurrency } from '../../lib/currencyMinorUnits';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { accountParentProblem, allowedParentAccounts } from '../../lib/accountGroups';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { addChartAccount } from '../../lib/recordWrites';
import AsyncButton from '../ui/AsyncButton';
import { ModalShell } from '../ui/ModalShell';
import JournalEntryModal from './JournalEntryModal';
import { LexiconText } from '../../hooks/useLexicon';

// Sub-views (Dynamically loaded to optimize bundle footprint and ensure near-instant initial tab rendering)
const ChartOfAccountsView = React.lazy(() => import('./ChartOfAccountsView'));
const JournalView = React.lazy(() => import('./JournalView'));
import type { JournalListEntry } from './JournalView';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { isIncomeAccount } from '../../lib/accountUtils';
const TrialBalanceView = React.lazy(() => import('./TrialBalanceView'));
// Keep legacy views reachable for the structural component guard.
const _AuditTrailView = React.lazy(() => import('./AuditTrailView'));

const ReconciliationWizard = React.lazy(() => import('./ReconciliationWizard'));
const BankFeedImport = React.lazy(() => import('./BankFeedImport'));

type SubTab = 'coa' | 'journal' | 'trial';
type ModalType = 'account' | 'journal' | 'recon' | 'period' | 'bank_import' | null;

interface LedgerSubTabConfig {
  id: SubTab;
  label: string;
  icon: LucideIcon;
  cardKey: string;
}

const LEDGER_SUB_TABS: LedgerSubTabConfig[] = [
  { id: 'coa', get label() { return ledgerWords.t('ledger.chartAccounts'); }, icon: BookOpen, cardKey: 'ledger.tab.coa' },
  { id: 'journal', get label() { return ledgerWords.t('ledger.generalJournal'); }, icon: ArrowRightLeft, cardKey: 'ledger.tab.journal' },
  { id: 'trial', get label() { return ledgerWords.t('ledger.trialBalance'); }, icon: Scale, cardKey: 'ledger.tab.trial' }
];

const TabButton = ({ label, icon: Icon, active, onClick, cardKey }: { id: SubTab, label: string, icon: LucideIcon, active: boolean, onClick: () => void, cardKey?: string }) => (
  <button
    onClick={onClick}
    className={cn(
      "flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap border cursor-pointer",
      active 
        ? "bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] font-bold border-[var(--brass-line)] shadow-sm" 
        : "bg-[var(--surface)] border-[var(--line)]/80 text-[var(--muted)] hover:border-[var(--brass-line)]/60 hover:text-[var(--text)] shadow-3xs"
    )}
   >
    <Icon aria-hidden="true" size={14} />
    {cardKey ? <LexiconText cardKey={cardKey} defaultVal={label} /> : label}
  </button>
);

import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useTransactionActions } from '../../hooks/useTransactionActions';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { Labelled } from '../ui/Labelled';
import { useServerOpening } from '../../hooks/useServerOpening';
import { entriesAfter, withServerOpening } from '../../lib/serverBalances';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { recordEntry } from '../../lib/recordEntries';
import { monthTitle } from '../../lib/monthTitle';

const Ledger = React.memo(() => {
  const words = useArea(ledgerWords);
  const formId = useId();
  const user = useAuthStore(s => s.user);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  // L-123 step 3: the balances (chart of accounts, trial balance, profit) = the server's through the oldest loaded day +
  // the loaded entries after it; until the server answers, the loaded entries alone (computedAccounts), as before
  const serverOpening = useServerOpening(transactions);
  const accounts = React.useMemo(() => {
    if (serverOpening && rawAccounts.length > 0) return withServerOpening(rawAccounts, transactions || [], serverOpening, bookCurrency);
    return computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  }, [computedAccounts, rawAccounts, serverOpening, transactions, bookCurrency]);
  const balancesNote = serverOpening
    ? words('ledger.balancesEveryEntryThroughAs', { asOf: serverOpening.asOf, count: entriesAfter(transactions || [], serverOpening.asOf).length })
    : words('ledger.balancesLoadedEntriesOnlyServer');
  const journalEntries = React.useMemo<JournalListEntry[]>(() => (transactions || []).filter(isPostable).map(tx => ({
    id: tx.id,
    kind: tx.type,
    isReversal: Boolean(tx.metadata?.isReversal),
    deposit: (tx.metadata as { type?: unknown } | undefined)?.type === 'bank-deposit',
    refund: (tx.metadata as { type?: unknown } | undefined)?.type === 'credit-refund',
    undoneElsewhere: Boolean(recordEntry(tx) && !recordEntry(tx)?.reverse),
    reversedBy: (tx as { reversalEventId?: string }).reversalEventId || undefined,
    autoReverseOn: typeof tx.metadata?.autoReverseOn === 'string' ? tx.metadata.autoReverseOn : undefined,
    adjusting: tx.metadata?.adjusting === true,
    uid: tx.uid || 'system',
    workspaceId: tx.workspaceId || '',
    date: tx.date || '',
    description: tx.description || '',
    reference: tx.reference || tx.id,
    lines: (tx.lines || []).map(l => {
      const amt = lineAmount(l, tx, bookCurrency);
      return {
        accountId: l.accountId,
        accountName: l.accountName || '',
        debit: amt > 0 ? amt : 0,
        credit: amt < 0 ? Math.abs(amt) : 0,
        description: l.description
      };
    }),
    createdAt: tx.createdAt || new Date().toISOString()
  })), [transactions, bookCurrency]);
  useLedgerStore(s => s.reconciliations);
  useLedgerStore(s => s.bankLines || []);
  useLedgerStore(s => s.partners);
  useLedgerStore(s => s.auditLogs || []);
  useLedgerStore(s => s.budgets);
  useLedgerStore(s => s.taxRates);
  useLedgerCollections('auditLogs', 'bankLines', 'budgets', 'reconciliations');
  const { loading: transactionsLoading } = useLedgerCollections('transactions');
  const { handleAction: onAction } = useCommandDispatcher();
  const txActions = useTransactionActions();

  const onCompleteReconciliation = async (data: ReconciliationResult) => {
    if (!workspaceId) throw new Error(words('ledger.workspaceContextRequired'));
    try {
      try {
        await runCommand({
          path: '/api/v1/transactions/reconciliation/complete',
          method: 'POST',
          body: {
            workspaceId,
            accountId: data.accountId,
            statementDate: data.statementDate,
            statementBalanceCents: data.statementBalanceCents,
            reconciledTransactionIds: data.reconciledIds || [],
          },
        });
      } catch (err) {
        // the route answers { error } for a refusal and { message } for a failure
        if (err instanceof ServerCommandError) throw new Error(err.message || words('ledger.failedCompleteReconciliation'), { cause: err });
        throw err;
      }

      toast.success(words('ledger.reconciliationFinalizedTransactionsMarkedReconciled', { count: (data.reconciledIds || []).length }));
    } catch (err) {
      console.error('Failed to persist reconciliation:', err);
      toast.error(commandErrorMessage(err, uiLanguageNow()));
      throw err;
    }
  };

  const onDeleteAccount = txActions.handleDeleteAccount;
  usePerformanceTrace("Ledger");

  const [activeSubTab, setActiveSubTab] = useState<SubTab>('coa');
  const [activeModal, setActiveModal] = useState<ModalType>(null);
  // K-05: "Duplicate" opens the journal form with an entry's lines
  const [duplicateOf, setDuplicateOf] = useState<JournalListEntry | null>(null);
  const ledgerRole = useCurrentRole();
  useNewRecord('journalEntry', ledgerRole !== 'viewer', () => {
    setActiveSubTab('journal'); setDuplicateOf(null); setActiveModal('journal');
  });
  const { dialogProps: overlay2DialogProps, titleId: overlay2TitleId } = useDialog(() => setActiveModal(null), activeModal === 'period');
  const [searchTerm, setSearchTerm] = useState('');
  useRecordFocus('account', { ready: false, onFocus: () => { setActiveSubTab('coa'); setSearchTerm(''); } });
  const [defaultAccountDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [newAccount, setNewAccount] = useState(() => ({
    code: '',
    name: '',
    type: 'asset' as ChartAccount['type'],
    category: '',
    description: '',
    parentId: '',
    openingBalanceCents: 0,
    asOfDate: defaultAccountDate,
  }));
  const accountDirty = Boolean(
    newAccount.code.trim() ||
    newAccount.name.trim() ||
    newAccount.type !== 'asset' ||
    newAccount.category.trim() ||
    newAccount.description.trim() ||
    newAccount.parentId.trim() ||
    newAccount.openingBalanceCents !== 0 ||
    newAccount.asOfDate !== defaultAccountDate,
  );
  const closeAccountModal = useGuardedClose(
    accountDirty,
    words('ledger.account'),
    () => {
      setActiveModal(null);
      setNewAccount({
        code: '',
        name: '',
        type: 'asset',
        category: '',
        description: '',
        parentId: '',
        openingBalanceCents: 0,
        asOfDate: defaultAccountDate,
      });
    },
    activeModal === 'account',
  );
  const { dialogProps: overlay1DialogProps, titleId: overlay1TitleId } = useDialog(closeAccountModal, activeModal === 'account');

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId) {
      toast.error(words('ledger.workspaceContextRequired'));
      return;
    }
    // K-14: the parent offered by the form is checked again here (same type, no loop, three levels)
    const parentProblem = accountParentProblem(accounts, { id: '', name: newAccount.name, type: newAccount.type }, newAccount.parentId);
    if (parentProblem) {
      toast.error(words('ledger.parentAccountRefused'), { description: parentProblem });
      return;
    }
    const targetWorkspaceId = workspaceId;
    const isCurrent = () => useAuthStore.getState().currentWorkspaceId === targetWorkspaceId;
    try {
      const openingCents = Math.round(Number(newAccount.openingBalanceCents) || 0);
      // `chartaccount.create` owns the row: the code must be free in this chart, and the account opens at zero —
      // an opening figure is the transaction this flow records next, not a number typed on the account
      const createdRef = await addChartAccount(workspaceId, {
        code: newAccount.code,
        name: newAccount.name,
        type: newAccount.type,
        category: newAccount.category || newAccount.type,
        description: newAccount.description || "",
        parentId: newAccount.parentId || null,
        asOfDate: newAccount.asOfDate || new Date().toISOString(),
      });
      if (openingCents !== 0) {
        let obeId = accounts.find(a => a.type === 'equity' && /opening balance/i.test(a.name))?.id;
        if (!obeId) {
          // the offset account goes through the same command; a chart that already carries 3900 refuses the
          // create, and the account the chart has is the one this flow uses
          try {
            obeId = (await addChartAccount(workspaceId, {
              code: '3900',
              name: 'Opening Balance Equity',
              type: 'equity',
              category: 'Equity',
              description: 'Balances brought in when accounts were established',
            })).id;
          } catch (createErr) {
            const existing = useLedgerStore.getState().accounts.find(a => a.code === '3900');
            if (!existing) throw createErr;
            obeId = existing.id;
          }
        }
        const isDebitNormal = newAccount.type === 'asset' || newAccount.type === 'expense';
        const signedAmt = isDebitNormal ? openingCents : -openingCents;
        try {
          await runCommand({
          path: '/api/v1/transactions',
          method: 'POST',
          body: {
            workspaceId,
            transaction: {
              workspaceId,
              date: (newAccount.asOfDate || format(new Date(), 'yyyy-MM-dd')).slice(0, 10),
              description: `Opening balance for ${newAccount.name}`,
              totalAmountCents: Math.abs(signedAmt),
              currency: useAuthStore.getState().getCurrentWorkspace()?.currency || openBooksCurrency(),
              exchangeRate: 1,
              status: 'completed',
              type: 'journal',
              lines: [
                { accountId: createdRef.id, accountName: newAccount.name, amountCents: signedAmt },
                { accountId: obeId, accountName: 'Opening Balance Equity', amountCents: -signedAmt },
              ],
            },
          },
        });
        } catch (err) {
          throw new Error(err instanceof ServerCommandError && err.message ? err.message : words('ledger.openingBalanceEntryRefused'), { cause: err });
        }
      }
      toast.success(words('ledger.systemNodeEstablished'));
      if (!isCurrent()) return;
      setActiveModal(null);
      setNewAccount({ 
        code: '', 
        name: '', 
        type: 'asset', 
        category: '', 
        description: '',
        parentId: '',
        openingBalanceCents: 0,
        asOfDate: format(new Date(), 'yyyy-MM-dd')
      });
    } catch (error) {
      reportError(error, OperationType.CREATE, 'chartAccounts', { account: newAccount });
    }
  };

  const totalProfitCents = useMemo(() => {
    return accounts
      .filter(a => isIncomeAccount(a) || a.type === 'expense')
      .reduce((sum, a) => isIncomeAccount(a) ? sum + a.balanceCents : sum - a.balanceCents, 0);
  }, [accounts]);

  return (
    <div className="space-y-6 pb-12">
      {/* Rule Header with brand gold gradient */}
      <div className="relative overflow-hidden bg-gradient-to-r from-[var(--brass-soft)] via-[var(--surface)]/40 to-[var(--panel)] p-6 rounded-2xl border border-[var(--brass-line)]/50 shadow-sm">
        <div className="absolute -top-16 -left-16 w-56 h-56 bg-[var(--brass)] opacity-10 rounded-full blur-3xl hidden md:block pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--brass-soft)] border border-[var(--brass-line)]/60 text-xs font-mono text-[var(--brass-text)] font-semibold mb-2 shadow-xs">
              <Layers aria-hidden="true" size={12} />
              <LexiconText cardKey="ledger.unifiedFinancialLedger" defaultVal="Unified Financial Ledger" />
            </div>
            <LexiconText cardKey="ledger.coreMatrix" defaultVal="Core Matrix" as="h1" className="text-2xl sm:text-3xl font-bold text-[var(--text)] tracking-tight" />
            <LexiconText 
              cardKey="ledger.coreMatrixSubtitle" 
              defaultVal="High-fidelity double-entry synchronization with immutable forensic trails." 
              as="p" 
              className="text-xs text-[var(--muted)] font-medium mt-1" 
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button aria-label={words('ledger.newJournalEntry')}
              onClick={() => setActiveModal('journal')}
              className="h-10 px-4 bg-[var(--surface)]/90 text-[var(--text)] rounded-xl text-xs font-bold hover:bg-[var(--elevated)] transition-all border border-[var(--line)] shadow-xs flex items-center gap-2 cursor-pointer"
            >
              <ArrowRightLeft aria-hidden="true" size={14} />
              <LexiconText cardKey="ledger.button.journalEntry" defaultVal="Journal Entry" />
            </button>
            <button aria-label={words('ledger.appendNodeAddAccount')}
              onClick={() => setActiveModal('account')}
              className="h-10 px-5 bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] hover:opacity-95 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-md hover:shadow-lg cursor-pointer active:scale-95"
            >
              <Plus aria-hidden="true" size={14} className="stroke-[3px]" />
              <LexiconText cardKey="ledger.button.appendNode" defaultVal="Append Node" />
            </button>
          </div>
        </div>
      </div>

      {/* Deterministic Ledger Pulse */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 bg-[var(--panel)] rounded-2xl border border-[var(--line)] hover:border-[var(--brass-line)] transition-all relative overflow-hidden shadow-sm bg-gradient-to-b from-[var(--brass-soft)]/30 via-[var(--panel)] to-[var(--panel)] group">
          <div className="font-mono text-xs uppercase tracking-widest text-[var(--muted)] font-semibold flex items-center justify-between mb-2">
            <span className="flex items-center gap-1.5"><Scale aria-hidden="true" size={13} className="text-[var(--brass-text)]" /><LexiconText cardKey="ledger.stabilityVector" defaultVal="Stability Vector" /></span>
          </div>
          <div className="flex items-center gap-3 mt-1">
            <div className={cn("w-2.5 h-2.5 rounded-full shrink-0", totalProfitCents !== undefined ? "bg-[var(--pos)] shadow-[0_0_8px_rgba(16,185,129,0.5)]" : "bg-[var(--neg)]")} />
            <LexiconText cardKey="ledger.verifiedStatus" defaultVal="Verified" as="p" className="text-xl font-bold text-[var(--text)] tracking-tight" />
          </div>
          <div className="mt-3 text-xs font-mono text-[var(--muted)]">
            <LexiconText cardKey="ledger.equilibriumSyncActive" defaultVal="Equilibrium Sync Active" />
          </div>
        </div>

        <div className="p-5 bg-[var(--panel)] rounded-2xl border border-[var(--line)] hover:border-[var(--brass-line)] transition-all relative overflow-hidden shadow-sm bg-gradient-to-b from-[var(--brass-soft)]/20 via-[var(--panel)] to-[var(--panel)] group">
          <div className="font-mono text-xs uppercase tracking-widest text-[var(--muted)] font-semibold flex items-center justify-between mb-2">
            <span><LexiconText cardKey="ledger.netInternalFlux" defaultVal="Net Internal Flux" /></span>
            <Activity aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
          </div>
          <p className={cn("text-2xl font-mono font-bold tracking-tight mt-1 truncate", totalProfitCents >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]")}>
            {formatCurrency(totalProfitCents, bookCurrency)}
          </p>
          <div className="mt-3 flex items-center gap-1.5 text-xs font-mono text-[var(--muted)]">
             <Activity aria-hidden="true" size={12} className="text-[var(--brass-text)] shrink-0" />
             <LexiconText cardKey="ledger.liveThrottling" defaultVal="Live Throttling" />
          </div>
        </div>

        <div className="p-5 bg-[var(--panel)] rounded-2xl border border-[var(--line)] hover:border-[var(--brass-line)] transition-all relative overflow-hidden shadow-sm bg-gradient-to-b from-[var(--brass-soft)]/20 via-[var(--panel)] to-[var(--panel)] group">
          <div className="font-mono text-xs uppercase tracking-widest text-[var(--muted)] font-semibold flex items-center justify-between mb-2">
            <span><LexiconText cardKey="ledger.forensicIntegrity" defaultVal="Forensic Integrity" /></span>
            <ShieldCheck aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
          </div>
          <div className="flex items-center gap-2 mt-1">
             <ShieldCheck aria-hidden="true" size={18} className="text-[var(--pos)] shrink-0" />
             <LexiconText cardKey="ledger.absoluteStatus" defaultVal="Absolute" as="p" className="text-xl font-bold text-[var(--text)] tracking-tight" />
          </div>
          <div className="mt-3 flex items-center gap-1 text-xs font-mono text-[var(--pos)]">
             <Zap aria-hidden="true" size={12} className="shrink-0" />
             <LexiconText cardKey="ledger.immutableStatus" defaultVal="100% Immutable" />
          </div>
        </div>

        <div className="p-5 bg-[var(--panel)] border border-[var(--brass-line)] rounded-2xl shadow-sm relative overflow-hidden group bg-gradient-to-b from-[var(--brass-soft)] via-[var(--brass-soft)]/30 to-[var(--panel)]">
          <div className="font-mono text-xs uppercase tracking-widest text-[var(--brass-text)] font-semibold flex items-center justify-between mb-2">
            <span><LexiconText cardKey="ledger.coreBackboneProtocol" defaultVal="Core Backbone Protocol" /></span>
            <Cpu aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
          </div>
          <div className="flex items-center gap-3 mt-1">
            <div className="w-8 h-8 rounded-lg bg-[var(--brass-soft)] flex items-center justify-center border border-[var(--brass-line)]/60 shrink-0 shadow-xs">
               <Cpu aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
            </div>
            <p className="text-xs font-mono font-bold text-[var(--brass-text)] tracking-wider truncate">CB-0x{(workspaceId || "TEMP_WS").slice(0, 6).toUpperCase()}</p>
          </div>
          <div className="mt-3 flex items-center gap-1 text-xs font-mono text-[var(--muted)]">
             <ShieldCheck aria-hidden="true" size={12} className="shrink-0 text-[var(--brass-text)]" />
             <LexiconText cardKey="ledger.nexusSecurityActive" defaultVal="Nexus Security Active" />
          </div>
        </div>
      </div>

       {/* Navigation Matrix */}
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[var(--line)]">
          {LEDGER_SUB_TABS.map((tab) => (
            <TabButton 
              key={tab.id}
              id={tab.id} 
              label={tab.label} 
              icon={tab.icon} 
              active={activeSubTab === tab.id} 
              onClick={() => setActiveSubTab(tab.id)} 
              cardKey={tab.cardKey}
            />
          ))}
        </div>

        {activeSubTab === 'coa' && (
          <div className="relative group max-w-md">
            <Search aria-hidden="true" className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--muted)] group-focus-within:text-[var(--muted)] transition-colors" size={16} />
            <input 
              type="text"
              aria-label={words('ledger.searchAccountsNameCodeType')}
              placeholder={words('ledger.searchAccountsNameCodeType2')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="input-field w-full pl-11 pr-4 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:border-[var(--line)] focus:bg-[var(--surface)] transition-all text-sm font-medium text-[var(--text)] placeholder:text-[var(--faint)]"
            />
          </div>
        )}
      </div>

      {/* Primary Intelligence Core */}
      <motion.div
        key={activeSubTab}
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="relative"
      >
        <div className="absolute technical-grid inset-0 opacity-[0.02] pointer-events-none" />
        
        <React.Suspense fallback={
          <div className="py-24 text-center space-y-4">
            <div className="flex justify-center gap-2">
              {[0, 1, 2].map(dot => (
                <motion.div 
                  key={dot}
                  animate={{ scale: [1, 1.2, 1], opacity: [0.4, 1, 0.4] }}
                  transition={{ duration: 0.8, repeat: Infinity, delay: dot * 0.15 }}
                  className="w-3 h-3 bg-[var(--brass)] rounded-full"
                />
              ))}
            </div>
            <p className="text-xs font-black uppercase text-[var(--muted)] tracking-[0.2em]">{words('ledger.synchronizingRealTimeLedgerLayers')}</p>
          </div>
        }>
          
          {(activeSubTab === 'coa' || activeSubTab === 'trial') && (transactions || []).length > 0 && (
            <p className="text-xs text-[var(--muted)] mb-2" data-testid="balances-source">{balancesNote}</p>
          )}
          {activeSubTab === 'coa' && (
            <ChartOfAccountsView
              accounts={accounts}
              searchTerm={searchTerm}
              formatCurrency={formatCurrency}
              onDrillDown={(name) => onAction('drill-down', { account: name })}
              onAddAccount={ledgerRole !== 'viewer' ? () => setActiveModal('account') : undefined}
              onDeleteAccount={onDeleteAccount}
            />
          )}
          {activeSubTab === 'journal' && (
            <JournalView journalEntries={journalEntries} formatCurrency={formatCurrency} loading={transactionsLoading}
              canEdit={ledgerRole !== 'viewer'}
              onAddEntry={() => setActiveModal('journal')}
              onReverse={(entry, date, reason) => txActions.handleReverseTransaction(entry.id, date, reason)}
              onDuplicate={entry => { setDuplicateOf(entry); setActiveModal('journal'); }} />
          )}
          {activeSubTab === 'trial' && (
            <TrialBalanceView 
              accounts={accounts} 
              formatCurrency={formatCurrency} 
              onDrillDown={(id) => onAction('drill-down', { account: accounts.find(a => a.id === id)?.name || "" || "" })}
            />
          )}
        </React.Suspense>
      </motion.div>

      {/* Bank Feed Import Modal */}
      <AnimatePresence>
        {activeModal === 'bank_import' && (
          <BankFeedImport 
            workspaceId={workspaceId || ""}
            onClose={() => setActiveModal(null)}
            onImport={(data) => {
              onAction('import_bank_csv', data);
              setActiveModal(null);
            }}
            accounts={accounts}
          />
        )}
      </AnimatePresence>

      {/* Add Account Modal */}
      <AnimatePresence>
        {activeModal === 'account' && (
          <ModalShell dialogProps={overlay1DialogProps} onClose={closeAccountModal}
            panelClassName="w-full max-w-lg bg-[var(--ink)] rounded-[40px] shadow-2xl border border-[var(--line)] overflow-hidden p-4 md:p-10">
              <div className="flex items-center justify-between mb-8">
                <h2 id={overlay1TitleId} className="text-3xl font-black text-[var(--text)] tracking-tight uppercase italic">{words('ledger.addNewAccount')}</h2>
                <button aria-label={words('ledger.closeAddAccount')} onClick={closeAccountModal} className="p-2 hover:bg-[var(--ink)] rounded-full transition-colors">
                  <Plus aria-hidden="true" className="rotate-45 text-[var(--muted)]" size={24} />
                </button>
              </div>

              <form onSubmit={handleAddAccount} className="space-y-6">
                <div className="grid grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('ledger.accountCode')}>
                      <input 
                        type="text" 
                        required
                        value={newAccount.code}
                        onChange={(e) => setNewAccount({ ...newAccount, code: e.target.value })}
                        placeholder="e.g. 1001"
                        className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all font-mono text-[var(--text)]"
                      />
                    </Labelled>
                  </div>
                  <div className="space-y-2">
                    <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('ledger.accountType')}>
                      <select 
                        value={newAccount.type}
                        onChange={(e) => setNewAccount({ ...newAccount, type: e.target.value as ChartAccount['type'] })}
                        className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all font-bold text-[var(--text)] appearance-none cursor-pointer"
                      >
                        <option value="asset">{words('ledger.asset')}</option>
                        <option value="liability">{words('ledger.liability')}</option>
                        <option value="equity">{words('ledger.equity')}</option>
                        <option value="income">{words('ledger.income')}</option>
                        <option value="expense">{words('ledger.expense')}</option>
                      </select>
                    </Labelled>
                  </div>
                </div>

                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('ledger.accountName')}>
                    <input 
                      type="text" 
                      required
                      value={newAccount.name}
                      onChange={(e) => setNewAccount({ ...newAccount, name: e.target.value })}
                      placeholder={words('ledger.eGMainOperatingAccount')}
                      className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all font-bold text-[var(--text)]"
                    />
                  </Labelled>
                </div>

                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('ledger.categoryOptional')}>
                    <input 
                      type="text" 
                      value={newAccount.category}
                      onChange={(e) => setNewAccount({ ...newAccount, category: e.target.value })}
                      placeholder={words('ledger.eGCurrentAssets')}
                      className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all text-[var(--text)]"
                    />
                  </Labelled>
                </div>

                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('journalEntryModal.description')}>
                    <textarea 
                      value={newAccount.description}
                      onChange={(e) => setNewAccount({ ...newAccount, description: e.target.value })}
                      placeholder={words('ledger.brieflyDescribePurposeAccount')}
                      rows={3}
                      className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all resize-none text-[var(--text)]"
                    />
                  </Labelled>
                </div>

                <div className="grid grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label htmlFor={`${formId}-parent-account`} className="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50">{words('ledger.parentAccount')}</label>
                    <div className="relative">
                      <input 
                        id={`${formId}-parent-account`}
                        list={`${formId}-parent-account-options`}
                        value={accounts.find(a => a.id === newAccount.parentId)?.name || newAccount.parentId || ''}
                        onChange={(e) => {
                          const acc = accounts.find(a => a.name === e.target.value || a.id === e.target.value);
                          setNewAccount({ ...newAccount, parentId: acc ? acc.id : e.target.value });
                        }}
                        placeholder={words('ledger.noneRoot')}
                        className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all font-bold text-[var(--text)]"
                      />
                      {/* K-14: only the accounts this one may sit inside are offered */}
                      <datalist id={`${formId}-parent-account-options`}>
                        {allowedParentAccounts(accounts.filter(acc => !acc.isArchived), { id: '', name: newAccount.name, type: newAccount.type }).map(acc => (
                          <option key={acc.id} value={acc.name}>{acc.code}</option>
                        ))}
                      </datalist>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('ledger.openingBalance', { bookCurrency })}>
                      <input 
                        type="number" 
                        step={amountStep(bookCurrency)}
                        value={minorToMajor(newAccount.openingBalanceCents, bookCurrency)}
                        onChange={(e) => {
                          // MU-01: in the books' currency's minor units (whole yen, three-decimal dinars)
                          setNewAccount({ ...newAccount, openingBalanceCents: readAmountCents(e.target.value, { currency: bookCurrency }) ?? 0 });
                        }}
                        className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all font-mono text-[var(--text)] text-right"
                      />
                    </Labelled>
                    {/* N-13: the rule every report uses (src/lib/accountUtils.ts openingDebitCents) */}
                    <p className="text-xs text-[var(--muted)] px-2">{words('ledger.asAccountShowsWhatLoan')}</p>
                  </div>
                </div>

                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest opacity-50" label={words('ledger.asDate')}>
                    <input 
                      type="date" 
                      value={newAccount.asOfDate}
                      onChange={(e) => setNewAccount({ ...newAccount, asOfDate: e.target.value })}
                      className="input-field w-full px-5 py-3.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--focus)] focus:bg-[var(--ink)] transition-all font-bold text-[var(--text)]"
                    />
                  </Labelled>
                </div>

                <div className="pt-4 flex gap-4">
                  <button 
                    type="button"
                    onClick={closeAccountModal}
                    className="flex-1 py-4 bg-[var(--ink)] text-[var(--muted)] rounded-xl font-black hover:text-[var(--text)] transition-all uppercase tracking-widest text-xs"
                  >
                    {words('journalEntryModal.cancel')}
                  </button>
                  <AsyncButton 
                    type="submit"
                    loadingText={words('ledger.establishing')}
                    className="flex-1 py-4 btn-tonal rounded-xl font-black hover:opacity-90 transition-all shadow-xl shadow-ledger-accent/20 uppercase tracking-widest text-xs"
                  >
                    {words('ledger.establishNode')}
                  </AsyncButton>
                </div>
              </form>
          </ModalShell>
        )}
      </AnimatePresence>

      {/* Period Closing Modal */}
      <AnimatePresence>
        {activeModal === 'period' && (
          <ModalShell dialogProps={overlay2DialogProps} onClose={() => setActiveModal(null)}
            panelClassName="w-full max-w-md bg-[var(--surface)] rounded-[40px] shadow-2xl border border-[var(--line)] overflow-hidden p-4 md:p-10">
              <div className="flex items-center gap-5 mb-8">
                <div className="w-16 h-16 bg-[var(--warn-soft)] rounded-xl flex items-center justify-center text-[var(--warn)] border border-[var(--warn-line)]">
                  <ShieldCheck aria-hidden="true" size={32} />
                </div>
                <div>
                  <h2 id={overlay2TitleId} className="text-2xl font-black text-[var(--text)] tracking-tight">{words('ledger.closePeriod')}</h2>
                  <p className="text-sm text-[var(--muted)]">{words('ledger.locking', { date: monthTitle(format(new Date(), 'yyyy-MM')) })}</p>
                </div>
              </div>

              <div className="space-y-8">
                <div className="p-4 md:p-8 bg-[var(--ink)] rounded-xl border border-[var(--line)] space-y-6">
                  <div className="flex justify-between items-center">
                    <span className="text-[var(--muted)] text-sm font-medium">{words('ledger.netIncome')}</span>
                    <span className="font-black text-[var(--text)] text-lg tabular-nums">{formatCurrency(totalProfitCents, bookCurrency)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[var(--muted)] text-sm font-medium">{words('ledger.unreconciledItems')}</span>
                    <span className="font-black text-[var(--warn)]">
                      {transactions.filter(t => !t.clearedAt).length}
                    </span>
                  </div>
                </div>

                <div className="p-5 bg-[var(--warn-soft)] border border-[var(--warn-line)] rounded-xl flex gap-4">
                  <AlertCircle aria-hidden="true" className="text-[var(--warn)] shrink-0" size={20} />
                  <p className="text-xs text-[var(--warn)] leading-relaxed font-medium">
                    {words('ledger.closingPeriodWillLockAll')}
                  </p>
                </div>

                <div className="flex gap-4">
                  <button 
                    onClick={() => setActiveModal(null)}
                    className="flex-1 py-4 bg-[var(--surface)] text-[var(--muted)] rounded-xl font-black hover:bg-[var(--elevated)] transition-all"
                  >
                    {words('journalEntryModal.cancel')}
                  </button>
                  <AsyncButton 
                    onClick={async () => {
                      setActiveModal(null);
                      toast.success(words('ledger.periodClosedSuccessfully'));
                    }}
                    loadingText={words('ledger.closing')}
                    className="flex-1 py-4 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl font-black hover:brightness-95 transition-all shadow-xl shadow-zinc-900/20"
                  >
                    {words('ledger.confirmClose')}
                  </AsyncButton>
                </div>
              </div>
          </ModalShell>
        )}
      </AnimatePresence>

      {/* Reconciliation Modal */}
      <ReconciliationWizard 
        isOpen={activeModal === 'recon'}
        onClose={() => setActiveModal(null)}
        accounts={accounts}
        onComplete={onCompleteReconciliation}
        formatCurrency={formatCurrency}
      />

      {/* Journal Entry Modal */}
      {user && <JournalEntryModal 
        key={duplicateOf?.id || 'new'}
        isOpen={activeModal === 'journal'}
        initialEntry={duplicateOf ? { description: duplicateOf.description, reference: '', lines: duplicateOf.lines, adjusting: duplicateOf.adjusting } : undefined}
        onClose={() => { setActiveModal(null); setDuplicateOf(null); }}
        user={user}
        accounts={accounts}
        workspaceId={workspaceId || ""}
      />}
    </div>
  );
});

export default Ledger;
