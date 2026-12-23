import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState, useMemo } from 'react';
import { 
  ArrowLeftRight, 
  Plus, 
  Search, 
  Building2, 
  CheckCircle2, 
  AlertCircle,
  Clock,
  ArrowRight
} from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { amountStep, UNNAMED_BOOKS_CURRENCY } from '../../lib/currencyMinorUnits';
import { typedMinorUnits } from '../../lib/typedMinorUnits';
import { toast } from 'sonner';
import AsyncButton from '../ui/AsyncButton';
import { motion, AnimatePresence } from 'motion/react';
import { Labelled } from '../ui/Labelled';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import { baseAbsoluteTotal } from '../../lib/txFilters';

export default function IntercompanyManager() {
  useAuthStore(s => s.user);
  const workspaces = useAuthStore(s => s.workspaces || []);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const transactions = useLedgerStore(s => s.transactions || []);
  useLedgerStore(s => s.accounts || []);

  const [isAdding, setIsAdding] = useState(false);
  const [baseDate, setBaseDate] = useState(() => getLocalDateISO());
  const [formData, setFormData] = useState(() => ({
    targetWorkspaceId: '',
    amountText: '',
    description: '',
    date: baseDate,
    sourceAccountId: '',
    targetAccountId: '',
    targetAmountText: ''
  }));
  const transferDirty = Boolean(
    formData.targetWorkspaceId ||
    formData.amountText.trim() ||
    formData.description.trim() ||
    formData.date !== baseDate ||
    formData.sourceAccountId ||
    formData.targetAccountId ||
    formData.targetAmountText.trim(),
  );
  const closeTransferModal = useGuardedClose(
    transferDirty,
    'intercompany transfer',
    () => {
      setIsAdding(false);
      setFormData({
        targetWorkspaceId: '',
        amountText: '',
        description: '',
        date: baseDate,
        sourceAccountId: '',
        targetAccountId: '',
        targetAmountText: '',
      });
    },
    isAdding,
  );
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(closeTransferModal, isAdding);

  const activeWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const otherWorkspaces = workspaces.filter(w => w.id !== currentWorkspaceId);
  // Z-19: between companies in different currencies, say what arrives (never a guessed rate)
  const targetCurrency = workspaces.find(w => w.id === formData.targetWorkspaceId)?.currency || UNNAMED_BOOKS_CURRENCY;
  const sourceCurrency = activeWorkspace?.currency || UNNAMED_BOOKS_CURRENCY;
  const crossCurrency = Boolean(formData.targetWorkspaceId) && targetCurrency !== sourceCurrency;

  const intercompanyTransactions = useMemo(() => {
    return transactions.filter(t => t.metadata?.isIntercompany);
  }, [transactions]);

  const handlePostIntercompany = async () => {
    if (!currentWorkspaceId || !formData.targetWorkspaceId) {
      toast.error('Select a target workspace');
      return;
    }
    // MU-01 (review on #1070): the typed text stays as typed and is read here, in each company's own
    // minor units; more decimals than the currency has are refused, never rounded to fit
    const amount = typedMinorUnits(formData.amountText, sourceCurrency);
    const target = crossCurrency ? typedMinorUnits(formData.targetAmountText, targetCurrency) : undefined;
    const problem = amount.problem || target?.problem;
    if (problem) { toast.error(problem); return; }

    try {
      await runCommand({
        path: '/api/v1/transactions/intercompany/post',
        method: 'POST',
        body: {
          sourceWorkspaceId: currentWorkspaceId,
          targetWorkspaceId: formData.targetWorkspaceId,
          amountCents: amount.cents,
          description: formData.description,
          date: formData.date,
          sourceAccountId: formData.sourceAccountId,
          targetAccountId: formData.targetAccountId,
          ...(target ? { targetAmountCents: target.cents } : {})
        }
      });

      toast.success('Intercompany transfer synchronized successfully');
      setIsAdding(false);
      setFormData({
        targetWorkspaceId: '',
        amountText: '',
        description: '',
        date: getLocalDateISO(),
        sourceAccountId: '',
        targetAccountId: '',
        targetAmountText: ''
      });
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return (
    <div className="w-full min-w-0 max-w-6xl mx-auto space-y-12 pb-24">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-8">
        <div>
          <div className="flex items-center gap-2 text-xs font-black text-[var(--brass-text)] dark:text-[var(--brass-text)] uppercase tracking-widest mb-4">
            <Building2 aria-hidden="true" size={14} />
            Consolidated Financial Group
          </div>
          <h1 className="text-4xl font-black text-[var(--text)] tracking-tighter">Intercompany Clearing</h1>
          <p className="text-[var(--muted)] font-medium mt-2 italic">Manage cross-entity transfers and reciprocal ledger balances.</p>
        </div>

        <button 
          onClick={() => {
            const today = getLocalDateISO();
            setBaseDate(today);
            setFormData({
              targetWorkspaceId: '',
              amountText: '',
              description: '',
              date: today,
              sourceAccountId: '',
              targetAccountId: '',
              targetAmountText: '',
            });
            setIsAdding(true);
          }}
          className="h-12 px-8 bg-[var(--brass)] text-[var(--on-brass)] rounded-2xl font-bold text-sm flex items-center gap-2 hover:bg-[var(--brass-hover)] transition-all shadow-xl"
        >
          <Plus aria-hidden="true" size={18} />
          Initiate Transfer
        </button>
      </div>

      {/* Stats / Status */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="p-8 bg-[var(--panel)] rounded-xl border-2 border-[var(--line)] shadow-sm">
           <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1">Total Cross-Entity Volume</p>
           <h2 className="text-3xl font-black text-[var(--text)]">
             {formatCurrency(intercompanyTransactions.reduce((sum, t) => sum + baseAbsoluteTotal(t, sourceCurrency), 0), sourceCurrency)}
           </h2>
           <div className="flex items-center gap-1.5 mt-3 text-xs font-bold text-[var(--pos)]">
             <CheckCircle2 aria-hidden="true" size={14} />
             All Entities Reconciled
           </div>
        </div>

        <div className="p-8 bg-[var(--brass)] rounded-xl text-[var(--on-brass)] shadow-xl">
           <p className="text-xs font-bold text-[var(--on-brass)]/75 uppercase tracking-widest mb-1">Active Entities</p>
           <h2 className="text-3xl font-black">{workspaces.length}</h2>
           <p className="text-xs text-[var(--on-brass)]/75 mt-2 font-medium">Monitoring reciprocal balances across group.</p>
        </div>

        <div className="p-8 bg-[var(--brass)] rounded-xl text-[var(--on-brass)] shadow-lg">
           <p className="text-xs font-bold text-[var(--on-brass)]/75 uppercase tracking-widest mb-1">Pending Eliminations</p>
           <h2 className="text-3xl font-black">0</h2>
           <div className="flex items-center gap-1.5 mt-3 text-xs font-bold opacity-80">
             <Clock aria-hidden="true" size={14} />
             Next consolidation in 12 days
           </div>
        </div>
      </div>

      {/* Transaction Table */}
      <div className="bg-[var(--panel)] rounded-xl border-2 border-[var(--line)] overflow-hidden shadow-sm">
        <div className="p-6 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]/50 dark:bg-[var(--elevated)]">
          <h2 className="font-bold text-[var(--text)]">Reciprocal Audit Trail</h2>
          <div className="relative">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={16} />
            <input 
              aria-label="Filter transfers"
              type="text" 
              placeholder="Filter transfers..." 
              className="input-field pl-10 pr-4 py-2 bg-[var(--panel)] border border-[var(--line)] rounded-xl text-sm focus:outline-none focus:border-[var(--focus)]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <RowTable
            rowHeaderColumn={false}
            rowClassName="hover:bg-[var(--surface)]/50 transition-colors group"
            caption={(<>Intercompany transfers</>)}
            rows={intercompanyTransactions}
            rowKey={t => t.id}
            tableClassName="w-full"
            headRowClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest border-b border-[var(--line)]"
            emptyRow={<tr>
                  <td colSpan={7} className="px-6 py-20 text-center">
                    <div className="flex flex-col items-center gap-4 opacity-40">
                      <ArrowLeftRight aria-hidden="true" size={48} className="text-[var(--faint)]" />
                      <p className="font-bold text-[var(--muted)]">No intercompany transfers recorded.</p>
                    </div>
                  </td>
                </tr>}
            columns={[
              { header: "Date", className: "px-6 py-4 text-sm font-bold text-[var(--muted)]", headClassName: "px-6 py-4 text-left", cell: (t) => t.date },
              { header: "Source Entity", className: "px-6 py-4", headClassName: "px-6 py-4 text-left", cell: (t) => <span className="text-sm font-black text-[var(--text)] uppercase tracking-tight">
                         {workspaces.find(w => w.id === t.workspaceId)?.name || 'Unknown'}
                       </span> },
              { header: "Direction", className: "px-6 py-4 text-center", headClassName: "px-6 py-4 text-center", cell: (_t) => <div className="inline-flex items-center justify-center w-8 h-8 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-full text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                        <ArrowRight aria-hidden="true" size={16} />
                      </div> },
              { header: "Target Entity", className: "px-6 py-4", headClassName: "px-6 py-4 text-left", cell: (t) => <span className="text-sm font-black text-[var(--text)] uppercase tracking-tight">
                         {workspaces.find(w => w.id === t.metadata?.targetWorkspaceId)?.name || 'Unknown'}
                       </span> },
              { header: "Description", className: "px-6 py-4", headClassName: "px-6 py-4 text-left", cell: (t) => <p className="text-sm font-medium text-[var(--muted)] truncate max-w-xs">{t.description}</p> },
              { header: "Amount", align: 'right', className: "px-6 py-4", headClassName: "px-6 py-4", cell: (t) => <span className="text-sm font-black text-[var(--text)]">{formatCurrency(baseAbsoluteTotal(t, sourceCurrency), sourceCurrency)}</span> },
              { header: "Status", className: "px-6 py-4", headClassName: "px-6 py-4 text-center", cell: (_t) => <div className="flex justify-center">
                         <span className="px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full text-xs font-black uppercase tracking-widest border border-[var(--pos)]/30 dark:border-[var(--pos)]/30">
                           Synchronized
                         </span>
                       </div> },
            ]}
          />
        </div>
      </div>

      {/* Initiation Modal */}
      <AnimatePresence>
        {isAdding && (
          <div {...overlayDialogProps} className="fixed inset-0 z-[600] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={closeTransferModal}
              className="absolute inset-0 bg-[var(--surface)]/40 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ scale: 0.95, y: 20 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 20 }}
              className="relative w-full max-w-2xl bg-[var(--panel)] rounded-[40px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            >
              <div className="p-10 border-b border-[var(--line)]">
                <h2 id={overlayTitleId} className="text-3xl font-black text-[var(--text)] tracking-tight flex items-center gap-3">
                  <ArrowLeftRight aria-hidden="true" className="text-[var(--brass-text)]" size={32} />
                  New Cross-Entity Transfer
                </h2>
                <p className="text-[var(--muted)] font-medium mt-1">Initiate an atomic reciprocal posting between group entities.</p>
              </div>

              <div className="p-10 overflow-y-auto space-y-8">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-3">
                    <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">Source Entity</span>
                    <div className="p-4 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-2xl border border-[var(--line)] flex items-center gap-3">
                       <div className="w-8 h-8 bg-[var(--panel)] rounded-lg flex items-center justify-center shadow-sm text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                         <Building2 aria-hidden="true" size={16} />
                       </div>
                       <span className="font-bold text-[var(--muted)]">{activeWorkspace?.name || 'Current Workspace'}</span>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label="Target Entity">
                      <select 
                        value={formData.targetWorkspaceId}
                        onChange={e => setFormData({...formData, targetWorkspaceId: e.target.value})}
                        className="input-field w-full p-4 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-bold text-sm focus:border-[var(--focus)] outline-none transition-all"
                      >
                        <option value="">Select Target...</option>
                        {otherWorkspaces.map(w => (
                          <option key={w.id} value={w.id}>{w.name}</option>
                        ))}
                      </select>
                    </Labelled>
                  </div>
                </div>

                <div className="space-y-3">
                  <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label="Description">
                    <input 
                      type="text" 
                      placeholder="e.g. Monthly management fee recharge..."
                      value={formData.description}
                      onChange={e => setFormData({...formData, description: e.target.value})}
                      className="input-field w-full p-4 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-bold text-sm focus:border-[var(--focus)] outline-none transition-all"
                    />
                  </Labelled>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-3">
                    <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={`Transfer Amount (${sourceCurrency})`}>
                      <input 
                        type="number" 
                        step={amountStep(sourceCurrency)}
                        placeholder="0"
                        value={formData.amountText}
                        onChange={e => setFormData({...formData, amountText: e.target.value})}
                        className="input-field w-full p-4 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-black text-2xl font-mono focus:border-[var(--focus)] outline-none transition-all"
                      />
                    </Labelled>
                    {crossCurrency && (
                      <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={`Arrives as (${targetCurrency})`}>
                        <input
                          type="number"
                          step={amountStep(targetCurrency)}
                          placeholder="0"
                          value={formData.targetAmountText}
                          onChange={e => setFormData({...formData, targetAmountText: e.target.value})}
                          className="input-field w-full p-3 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-mono focus:border-[var(--focus)] outline-none transition-all"
                        />
                      </Labelled>
                    )}
                  </div>

                  <div className="space-y-3">
                    <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label="Effective Date">
                      <input 
                        type="date" 
                        value={formData.date}
                        onChange={e => setFormData({...formData, date: e.target.value})}
                        className="input-field w-full p-4 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-bold text-sm focus:border-[var(--focus)] outline-none transition-all"
                      />
                    </Labelled>
                  </div>
                </div>

                <div className="p-6 bg-[var(--brass-soft)] rounded-3xl border border-[var(--brass-line)]/50 space-y-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle aria-hidden="true" className="text-[var(--brass-text)] dark:text-[var(--brass-text)] shrink-0 mt-0.5" size={16} />
                    <div>
                      <p className="text-xs font-bold text-[var(--brass-text)]">Ledger Mapping Notice</p>
                      <p className="text-xs text-[var(--brass-text)]/70 mt-0.5 leading-relaxed">
                        This operation will automatically generate balancing entries in both entities using the reciprocal "Due To/From" clearing accounts.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-10 bg-[var(--surface)] dark:bg-[var(--elevated)] border-t border-[var(--line)] flex gap-4">
                <button 
                  onClick={closeTransferModal}
                  className="flex-1 h-14 rounded-2xl border-2 border-[var(--line)] font-bold text-[var(--muted)] hover:bg-[var(--panel)] transition-all"
                >
                  Cancel
                </button>
                <AsyncButton 
                  onClick={handlePostIntercompany}
                  className="flex-[2] h-14 bg-[var(--brass)] text-[var(--on-brass)] rounded-2xl font-black uppercase tracking-widest text-xs hover:bg-[var(--brass-hover)] transition-all shadow-lg"
                >
                  Authorize Transfer
                </AsyncButton>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
