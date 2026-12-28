import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState, useMemo } from 'react';
import { useOlderEntries } from '../../hooks/useOlderEntries';
import { OlderEntriesNote } from '../common/OlderEntriesNote';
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
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatDate, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { amountStep, UNNAMED_BOOKS_CURRENCY } from '../../lib/currencyMinorUnits';
import { typedMinorUnits } from '../../lib/typedMinorUnits';
import { toast } from 'sonner';
import AsyncButton from '../ui/AsyncButton';
import { motion, AnimatePresence } from 'motion/react';
import { Labelled } from '../ui/Labelled';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { baseAbsoluteTotal } from '../../lib/txFilters';

const BETWEEN_COMPANIES = { kind: 'intercompany' } as const;

export default function IntercompanyManager() {
  const words = useArea(financeWords);
  useAuthStore(s => s.user);
  const workspaces = useAuthStore(s => s.workspaces || []);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const role = useCurrentRole();
  const canWrite = role !== 'viewer';
  const older = useOlderEntries(BETWEEN_COMPANIES);
  const transactions = older.entries;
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
    words('intercompanyManager.intercompanyTransfer'),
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
      toast.error(words('intercompanyManager.selectTargetWorkspace'));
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

      toast.success(words('intercompanyManager.intercompanyTransferSynchronizedSuccessfully'));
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
    <div className="w-full min-w-0 max-w-6xl mx-auto space-y-12 p-4 sm:p-6 lg:p-8 pb-24">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-8">
        <div>
          <div className="flex items-center gap-2 text-xs font-black text-[var(--brass-text)] dark:text-[var(--brass-text)] uppercase tracking-widest mb-4">
            <Building2 aria-hidden="true" size={14} />
            {words('intercompanyManager.consolidatedFinancialGroup')}
          </div>
          <h1 className="text-4xl font-black text-[var(--text)] tracking-tighter">{words('intercompanyManager.intercompanyClearing')}</h1>
          <p className="text-[var(--muted)] font-medium mt-2 italic">{words('intercompanyManager.manageCrossEntityTransfersReciprocal')}</p>
        </div>

        {canWrite && (
          <button 
            type="button"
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
            className="btn-primary h-12 px-8 rounded-2xl font-bold text-sm shadow-xl"
          >
            <Plus aria-hidden="true" size={18} />
            {words('intercompanyManager.initiateTransfer')}
          </button>
        )}
      </div>

      {/* Stats / Status */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="p-8 bg-[var(--panel)] rounded-xl border-2 border-[var(--line)] shadow-sm">
           <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1">{words('intercompanyManager.totalCrossEntityVolume')}</p>
           <h2 className="text-3xl font-black text-[var(--text)]">
             {formatCurrency(intercompanyTransactions.reduce((sum, t) => sum + baseAbsoluteTotal(t, sourceCurrency), 0), sourceCurrency)}
           </h2>
           <div className="flex items-center gap-1.5 mt-3 text-xs font-bold text-[var(--pos)]">
             <CheckCircle2 aria-hidden="true" size={14} />
             {words('intercompanyManager.allEntitiesReconciled')}
           </div>
        </div>

        <div className="p-8 bg-[var(--brass)] rounded-xl text-[var(--on-brass)] shadow-xl">
           <p className="text-xs font-bold text-[var(--on-brass)]/75 uppercase tracking-widest mb-1">{words('intercompanyManager.activeEntities')}</p>
           <h2 className="text-3xl font-black">{workspaces.length}</h2>
           <p className="text-xs text-[var(--on-brass)]/75 mt-2 font-medium">{words('intercompanyManager.monitoringReciprocalBalancesAcrossGroup')}</p>
        </div>

        <div className="p-8 bg-[var(--brass)] rounded-xl text-[var(--on-brass)] shadow-lg">
           <p className="text-xs font-bold text-[var(--on-brass)]/75 uppercase tracking-widest mb-1">{words('intercompanyManager.pendingEliminations')}</p>
           <h2 className="text-3xl font-black">0</h2>
           <div className="flex items-center gap-1.5 mt-3 text-xs font-bold opacity-80">
             <Clock aria-hidden="true" size={14} />
             {words('intercompanyManager.nextConsolidation12Days')}
           </div>
        </div>
      </div>

      <OlderEntriesNote read={older} />

      {/* Transaction Table */}
      <div className="bg-[var(--panel)] rounded-xl border-2 border-[var(--line)] overflow-hidden shadow-sm">
        <div className="p-6 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3 bg-[var(--surface)]/50 dark:bg-[var(--elevated)]">
          <h2 className="font-bold text-[var(--text)]">{words('intercompanyManager.reciprocalAuditTrail')}</h2>
          <div className="relative w-full min-w-0 sm:w-auto">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={16} />
            <input 
              aria-label={words('intercompanyManager.filterTransfers')}
              type="text" 
              placeholder={words('intercompanyManager.filterTransfers2')} 
              className="input-field w-full pl-10 pr-4 py-2 bg-[var(--panel)] border border-[var(--line)] rounded-xl text-sm focus:outline-none focus:border-[var(--focus)] sm:w-64"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <RowTable
            rowHeaderColumn={false}
            rowClassName="hover:bg-[var(--surface)]/50 transition-colors group"
            caption={(<>{words('intercompanyManager.intercompanyTransfers')}</>)}
            rows={intercompanyTransactions}
            rowKey={t => t.id}
            tableClassName="w-full"
            headRowClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest border-b border-[var(--line)]"
            emptyRow={<tr>
                  <td colSpan={7} className="px-6 py-20 text-center">
                    <div className="flex flex-col items-center gap-4 opacity-40">
                      <ArrowLeftRight aria-hidden="true" size={48} className="text-[var(--faint)]" />
                      <p className="font-bold text-[var(--muted)]">{words('intercompanyManager.noIntercompanyTransfersRecorded')}</p>
                    </div>
                  </td>
                </tr>}
            columns={[
              { header: words('creditActionDialog.date'), className: "px-6 py-4 text-sm font-bold text-[var(--muted)]", headClassName: "px-6 py-4 text-left", cell: (t) => formatDate(t.date) },
              { header: words('intercompanyManager.sourceEntity'), className: "px-6 py-4", headClassName: "px-6 py-4 text-left", cell: (t) => <span className="text-sm font-black text-[var(--text)] uppercase tracking-tight">
                         {workspaces.find(w => w.id === t.workspaceId)?.name || words('intercompanyManager.unknown')}
                       </span> },
              { header: words('intercompanyManager.direction'), className: "px-6 py-4 text-center", headClassName: "px-6 py-4 text-center", cell: (_t) => <div className="inline-flex items-center justify-center w-8 h-8 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-full text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                        <ArrowRight aria-hidden="true" size={16} />
                      </div> },
              { header: words('intercompanyManager.targetEntity'), className: "px-6 py-4", headClassName: "px-6 py-4 text-left", cell: (t) => <span className="text-sm font-black text-[var(--text)] uppercase tracking-tight">
                         {workspaces.find(w => w.id === t.metadata?.targetWorkspaceId)?.name || words('intercompanyManager.unknown')}
                       </span> },
              { header: words('intercompanyManager.description'), className: "px-6 py-4", headClassName: "px-6 py-4 text-left", cell: (t) => <p className="text-sm font-medium text-[var(--muted)] truncate max-w-xs">{t.description}</p> },
              { header: words('creditActionDialog.amount'), align: 'right', className: "px-6 py-4", headClassName: "px-6 py-4", cell: (t) => <span className="text-sm font-black text-[var(--text)]">{formatCurrency(baseAbsoluteTotal(t, sourceCurrency), sourceCurrency)}</span> },
              { header: words('intercompanyManager.status'), className: "px-6 py-4", headClassName: "px-6 py-4 text-center", cell: (_t) => <div className="flex justify-center">
                         <span className="px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full text-xs font-black uppercase tracking-widest border border-[var(--pos)]/30 dark:border-[var(--pos)]/30">
                           {words('intercompanyManager.synchronized')}
                         </span>
                       </div> },
            ]}
          />
        </div>
      </div>

      {/* Initiation Modal */}
      <AnimatePresence>
        {canWrite && isAdding && (
          <section className="fixed inset-0 z-[600] flex items-center justify-center p-4">
            <motion.button
              type="button"
              role="button"
              aria-label={words('accountRegisterView.cancel')}
              aria-hidden="true"
              tabIndex={-1}
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={closeTransferModal}
              className="absolute inset-0 border-0 bg-[var(--surface)]/40 p-0 backdrop-blur-sm"
            />
            <motion.div 
              {...overlayDialogProps}
              initial={{ scale: 0.95, y: 20 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, y: 20 }}
              className="relative w-full max-w-2xl bg-[var(--panel)] rounded-[40px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            >
              <div className="p-10 border-b border-[var(--line)]">
                <h2 id={overlayTitleId} className="text-3xl font-black text-[var(--text)] tracking-tight flex items-center gap-3">
                  <ArrowLeftRight aria-hidden="true" className="text-[var(--brass-text)]" size={32} />
                  {words('intercompanyManager.newCrossEntityTransfer')}
                </h2>
                <p className="text-[var(--muted)] font-medium mt-1">{words('intercompanyManager.initiateAtomicReciprocalPostingBetween')}</p>
              </div>

              <div className="p-10 overflow-y-auto space-y-8">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-3">
                    <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{words('intercompanyManager.sourceEntity')}</span>
                    <div className="p-4 bg-[var(--surface)] dark:bg-[var(--elevated)] rounded-2xl border border-[var(--line)] flex items-center gap-3">
                       <div className="w-8 h-8 bg-[var(--panel)] rounded-lg flex items-center justify-center shadow-sm text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                         <Building2 aria-hidden="true" size={16} />
                       </div>
                       <span className="font-bold text-[var(--muted)]">{activeWorkspace?.name || words('intercompanyManager.currentWorkspace')}</span>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={words('intercompanyManager.targetEntity')}>
                      <select 
                        value={formData.targetWorkspaceId}
                        onChange={e => setFormData({...formData, targetWorkspaceId: e.target.value})}
                        className="input-field w-full p-4 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-bold text-sm focus:border-[var(--focus)] outline-none transition-all"
                      >
                        <option value="">{words('intercompanyManager.selectTarget')}</option>
                        {otherWorkspaces.map(w => (
                          <option key={w.id} value={w.id}>{w.name}</option>
                        ))}
                      </select>
                    </Labelled>
                  </div>
                </div>

                <div className="space-y-3">
                  <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={words('intercompanyManager.description')}>
                    <input 
                      type="text" 
                      placeholder={words('intercompanyManager.eGMonthlyManagementFee')}
                      value={formData.description}
                      onChange={e => setFormData({...formData, description: e.target.value})}
                      className="input-field w-full p-4 bg-[var(--panel)] rounded-2xl border-2 border-[var(--line)] font-bold text-sm focus:border-[var(--focus)] outline-none transition-all"
                    />
                  </Labelled>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-3">
                    <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={words('intercompanyManager.transferAmount', { sourceCurrency })}>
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
                      <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={words('intercompanyManager.arrivesAs', { targetCurrency })}>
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
                    <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest" label={words('intercompanyManager.effectiveDate')}>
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
                      <p className="text-xs font-bold text-[var(--brass-text)]">{words('intercompanyManager.ledgerMappingNotice')}</p>
                      <p className="text-xs text-[var(--brass-text)]/70 mt-0.5 leading-relaxed">
                        {words('intercompanyManager.operationWillAutomaticallyGenerateBalancing')}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-10 bg-[var(--surface)] dark:bg-[var(--elevated)] border-t border-[var(--line)] flex gap-4">
                <button 
                  type="button"
                  onClick={closeTransferModal}
                  className="btn-tonal flex-1 h-14 rounded-2xl font-bold"
                >
                  {words('accountRegisterView.cancel')}
                </button>
                <AsyncButton 
                  role="button"
                  variant="primary"
                  onClick={handlePostIntercompany}
                  className="flex-[2] h-14 rounded-2xl font-black uppercase tracking-widest text-xs shadow-lg"
                >
                  {words('intercompanyManager.authorizeTransfer')}
                </AsyncButton>
              </div>
            </motion.div>
          </section>
        )}
      </AnimatePresence>
    </div>
  );
}
