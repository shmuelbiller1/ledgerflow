import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { RecordInlineField } from '../ui/RecordInlineField';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import React, { useState, useMemo, useId } from 'react';
import { 
  Target, 
  Plus, 
  Trash2, 
  Edit2,
  AlertCircle,
  DollarSign,
  Activity,
  ShieldCheck,
  Zap,
  ArrowUpRight,
  Layers
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { amountStep, cn, formatCurrency, getLocalDateISO, minorToMajor, safeConfirm } from '../../lib/utils';
import { runNamedCommand } from '../../lib/commandByName';
import { localAdd, localDelete, localUpdate } from '../../lib/db/localStore';
import { guestSession } from '../../lib/db/guestDatabase';
import { workspaceActor } from '../../lib/guestActor';
import { toast } from 'sonner';
import AsyncButton from '../ui/AsyncButton';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { Labelled } from '../ui/Labelled';
import { displayDimensionName } from '../../lib/dimensionUtils';
import { budgetMonthsNow, budgetNow } from '../../lib/availableBudget';
import type { SavedBudget } from '../../lib/budgetActual';
import { isIncomeAccount } from '../../lib/accountUtils';
import { monthEnd } from '../../lib/periodActivity';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { useServerActivity } from '../../hooks/useServerActivity';
import { budgetLabel } from '../../lib/budgetByLabel';
import BudgetControlSetting from './BudgetControlSetting';
import BudgetEditorsSetting from './BudgetEditorsSetting';
import { mayEditBudgets } from '../../lib/budgetEditors';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { percentWidthStyle, percentOf } from '../../lib/percentBar';
import { useScreenText } from '../../lib/i18n/screenText';
import { BUDGETS_TEXT } from '../../lib/i18n/screens/budgetsText';
import { planning } from '../../locales/areas/planning';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';



function BudgetManager() {
  const words = useArea(planning);
  const formId = useId();
  const budgetText = useScreenText(BUDGETS_TEXT);
  /** "Every month · December 2026"; a budget for one year or month says only that. */
  const periodLabel = (period: string, now: string) => {
    const every = ({
      monthly: budgetText('budgets.period.monthly', 'Every month'),
      quarterly: budgetText('budgets.period.quarterly', 'Every quarter'),
      yearly: budgetText('budgets.period.yearly', 'Every year'),
    } as Record<string, string>)[period];
    return every ? `${every} · ${now}` : now;
  };
  const user = useAuthStore(workspaceActor);
  // the open workspace lives in the auth store (reading it from the ledger store always gave nothing)
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const budgetCurrency = useBookCurrency();
  const budgets = useLedgerStore((s) => s.budgets);
  const transactions = useLedgerStore((s) => s.transactions);
  const accounts = useLedgerStore((s) => s.accounts);
  const { loading } = useLedgerCollections('budgets');
  const dataHealth = useScreenDataHealth(['budgets']);
  // Adding or editing a budget is a write: owners, and the people an owner allowed (the server's rule too).
  // The local sample actor owns only the isolated sample workspace.
  const budgetRole = useCurrentRole();
  const budgetWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const canWriteBudget = mayEditBudgets(budgetRole, budgetWorkspace);
  const [isAdding, setIsAdding] = useState(false);
  const [editingBudget, setEditingBudget] = useState<string | null>(null);
  const [newBudget, setNewBudget] = useState({
    targetId: '',
    targetType: 'account' as const,
    amountCents: 0,
    period: 'monthly',
    startDate: getLocalDateISO()
  });
  // EU-E5: an optional label value on the budget (kept in metadata.label; budgets already allow metadata)
  const [budgetLabelId, setBudgetLabelId] = useState('');
  const [budgetLabelValue, setBudgetLabelValue] = useState('');
  const resetBudgetDraft = () => {
    setEditingBudget(null);
    setBudgetLabelId('');
    setBudgetLabelValue('');
    setNewBudget({ targetId: '', targetType: 'account', amountCents: 0, period: 'monthly', startDate: getLocalDateISO() });
  };
  const currentBudgetSignature = JSON.stringify([
    editingBudget,
    newBudget.targetId,
    newBudget.targetType,
    newBudget.amountCents,
    newBudget.period,
    newBudget.startDate,
    budgetLabelId,
    budgetLabelValue,
  ]);
  const [openedBudgetSignature, setOpenedBudgetSignature] = useState(currentBudgetSignature);
  const [wasAdding, setWasAdding] = useState(false);
  if (isAdding && !wasAdding) {
    setWasAdding(true);
    setOpenedBudgetSignature(currentBudgetSignature);
  } else if (!isAdding && wasAdding) {
    setWasAdding(false);
  }
  const budgetDirty = isAdding && currentBudgetSignature !== openedBudgetSignature;
  const closeBudgetModal = useGuardedClose(budgetDirty, words('budgetManager.budget'), () => { setIsAdding(false); resetBudgetDraft(); }, isAdding);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(closeBudgetModal, isAdding);
  const labelDefs = (useAuthStore(s => s.getCurrentWorkspace()?.dimensions) || []).filter(d => d.id !== 'category');
  const storedNodes = useLedgerStore(s => s.dimensionNodes);
  const allNodes = useMemo(() => storedNodes || [], [storedNodes]);
  const labelNodes = allNodes.filter(n => n.dimensionId === budgetLabelId && n.status !== 'archived');

  const handleAddBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWriteBudget) {
      toast.error(budgetText('budgets.cannotEdit', 'Only owners, or people an owner allows, can change budgets'));
      return;
    }
    const workspaceId = currentWorkspaceId;
    if (!workspaceId) {
      toast.error(budgetText('budgets.noWorkspace', 'Workspace context missing'));
      return;
    }
    try {
      // EU-E5: the label the plan is kept against; `null` on a change takes an existing one away
      const label = budgetLabelId && budgetLabelValue ? { dimensionId: budgetLabelId, value: budgetLabelValue } : null;
      const fields = {
        targetId: newBudget.targetId,
        targetType: newBudget.targetType,
        amountCents: newBudget.amountCents,
        period: newBudget.period,
        startDate: newBudget.startDate || getLocalDateISO(),
        ...(editingBudget || label ? { label } : {}),
      };
      // the sample company has no workspace on the server, so it changes its own copy and nothing leaves the tab
      if (guestSession()) {
        if (editingBudget) await localUpdate('budgets', editingBudget, { ...fields, updatedAt: new Date().toISOString() });
        else await localAdd('budgets', { ...fields, workspaceId, uid: user?.uid || '', createdAt: new Date().toISOString() });
      } else {
        await runNamedCommand('budget.save', { ...fields, ...(editingBudget ? { id: editingBudget } : {}) }, { workspaceId });
      }
      toast.success(editingBudget ? budgetText('budgets.updated', 'Budget changed') : budgetText('budgets.saved', 'Budget saved'));
      setIsAdding(false);
      setEditingBudget(null);
      setBudgetLabelId(''); setBudgetLabelValue('');
      setNewBudget({
        targetId: '',
        targetType: 'account',
        amountCents: 0,
        period: 'monthly',
        startDate: getLocalDateISO()
      });
    } catch {
      toast.error(budgetText('budgets.saveFailed', 'The budget was not saved. Please try again.'));
    }
  };

  const today = getLocalDateISO();
  // every month the shown periods cover; when the loaded entries are capped, the server fills in the older ones
  const shownMonths = useMemo(() => (budgets as SavedBudget[]).flatMap(b => budgetMonthsNow(b, today) ?? []).sort(byCodeUnit), [budgets, today]);
  const { activity, serverMonths } = useServerActivity(shownMonths.length ? `${shownMonths[0]}-01` : '', shownMonths.length ? monthEnd(shownMonths[shownMonths.length - 1]) : '');
  const budgetAnalysis = useMemo(() => (budgets as SavedBudget[]).map(budget => {
    const now = budgetNow({ budget, accounts, transactions: transactions || [], today, homeCurrency: budgetCurrency, nodes: allNodes, ...(serverMonths ? { activity } : {}) });
    const spent = now?.spentCents ?? 0;
    const cap = now?.budgetCents ?? budget.amountCents;
    return { ...budget, now, title: now?.account.name || budget.targetId, income: isIncomeAccount(now?.account), left: cap - spent, percentUsed: cap > 0 ? percentOf(spent, cap) : null };
  }), [budgets, transactions, accounts, allNodes, budgetCurrency, today, activity, serverMonths]);

  return (
    <div className="space-y-12 p-4 sm:p-6 lg:p-8">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={budgetText('budgets.whatScreen', 'this screen')} />
      {/* Rule Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-8">
        <div>
          <div className="flex items-center gap-2 text-xs font-black text-[var(--brass-text)] dark:text-[var(--brass-text)] uppercase tracking-widest truncate mb-4">
            <Target aria-hidden="true" size={14} />
            {budgetText('budgets.kicker', 'Planning')}
          </div>
          <h1 className="text-3xl md:text-5xl font-black text-[var(--text)] tracking-tighter">{budgetText('budgets.title', 'Budgets')}</h1>
          <p className="text-[var(--muted)] font-medium text-lg mt-2 italic">{budgetText('budgets.subtitle', 'What you plan to spend, and what was spent.')}</p>
          <BudgetControlSetting />
          <BudgetEditorsSetting />
        </div>

        {canWriteBudget && (
          <button
            onClick={() => { resetBudgetDraft(); setIsAdding(true); }}
            className="flex items-center gap-3 px-8 py-4 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl text-xs font-medium uppercase tracking-wider hover:brightness-95/90 transition-all shadow-2xl"
          >
            <Plus aria-hidden="true" size={18} />
            {budgetText('budgets.define', 'New budget')}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        {budgetAnalysis.map((b) => {
          const isOver = b.left < 0 && !b.income;
          const isWarning = !isOver && !b.income && b.percentUsed !== null && b.percentUsed > 85;

          return (
            <motion.div 
              key={b.id}
              whileHover={{ y: -5 }}
              className="ledger-card p-4 md:p-8 rounded-xl relative overflow-hidden group border border-[var(--line)] hover:border-[var(--brass)]/20 transition-all"
            >
              <div className="absolute technical-grid inset-0 opacity-5 pointer-events-none" />
              
              <div className="flex items-center justify-between mb-8 relative z-10">
                <div className="w-14 h-14 bg-[var(--contrast-bg)] rounded-xl flex items-center justify-center text-[var(--contrast-fg)] border border-white/5 shadow-2xl">
                  <Activity aria-hidden="true" size={28} />
                </div>
                <div className="flex items-center gap-2">
                  {isOver ? (
                    <div className="px-4 py-1.5 bg-[var(--neg)]/10 text-[var(--neg)] border border-[var(--neg)]/30 rounded-xl text-xs font-medium uppercase tracking-wider flex items-center gap-2">
                      <AlertCircle aria-hidden="true" size={12} />
                      {budgetText('budgets.critical', 'Over budget')}
                    </div>
                  ) : isWarning ? (
                    <div className="px-4 py-1.5 bg-[var(--warn-soft)] text-[var(--warn)] border border-[var(--warn-line)] rounded-xl text-xs font-medium uppercase tracking-wider flex items-center gap-2">
                      <Zap aria-hidden="true" size={12} />
                      {budgetText('budgets.warning', 'Almost used up')}
                    </div>
                  ) : (
                    <div className="px-4 py-1.5 bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30 rounded-xl text-xs font-medium uppercase tracking-wider flex items-center gap-2">
                      <ShieldCheck aria-hidden="true" size={12} />
                      {!b.income ? budgetText('budgets.stable', 'Within budget') : b.left > 0 ? budgetText('budgets.onTheWay', 'On the way') : budgetText('budgets.reached', 'Reached')}
                    </div>
                  )}
                  {canWriteBudget && (<>
                  <button 
                    aria-label={budgetText('budgets.editFor', 'Edit budget for {name}', { name: b.title })}
                    onClick={() => {
                      setNewBudget({
                        targetId: b.targetId,
                        targetType: b.targetType as 'account',
                        amountCents: b.amountCents,
                        period: b.period,
                        startDate: b.startDate || getLocalDateISO()
                      });
                      setEditingBudget(b.id); setBudgetLabelId(budgetLabel(b)?.dimensionId || ''); setBudgetLabelValue(budgetLabel(b)?.value || '');
                      setIsAdding(true);
                    }}
                    className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg p-2 text-[var(--muted)] hover:text-[var(--brass-text)] transition-colors opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                  >
                    <Edit2 aria-hidden="true" size={16} />
                  </button>
                  <button 
                    aria-label={budgetText('budgets.deleteFor', 'Delete budget for {name}', { name: b.title })}
                    onClick={async () => {
                      // the button is hidden from people who may not edit; refuse defensively too (CodeRabbit #440)
                      if (!canWriteBudget) {
                        toast.error(budgetText('budgets.cannotEdit', 'Only owners, or people an owner allows, can change budgets'));
                        return;
                      }
                      if (await safeConfirm(budgetText('budgets.confirmDelete', 'Delete budget?'))) {
                        if (guestSession()) await localDelete('budgets', b.id);
                        else await runNamedCommand('budget.delete', { id: b.id }, { workspaceId: currentWorkspaceId ?? undefined });
                        toast.success(budgetText('budgets.deleted', 'Budget deleted'));
                      }
                    }}
                    className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg p-2 text-[var(--muted)] hover:text-[var(--neg)] transition-colors opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </button>
                  </>)}
                </div>
              </div>

              <div className="space-y-2 relative z-10">
                 <h2 className="text-2xl font-black text-[var(--text)] tracking-tight uppercase italic truncate"><RecordInlineField collection="budgets" record={b} canEdit={canWriteBudget} field="name" label={budgetText('budgets.nameOf', 'Name of budget {name}', { name: b.title })} placeholder={b.title} /></h2>
                 <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em]">{b.now ? periodLabel(b.period, b.now.period) : budgetText('budgets.noAccount', 'No account with this name')}</p>
              </div>

              <div className="mt-8 space-y-6 relative z-10">
                <div className="flex justify-between items-end">
                  <div className="flex flex-col">
                    <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-1">{b.income ? budgetText('budgets.earned', 'Earned') : budgetText('budgets.consumption', 'Spent')}</span>
                    <span className="text-2xl font-black text-[var(--text)] font-mono tracking-tighter tabular-nums">{b.now ? formatCurrency(b.now.spentCents, budgetCurrency) : '—'}</span>
                  </div>
                  <div className="flex flex-col items-end">
                    <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-1">{budgetText('budgets.cap', 'Budget')}</span>
                    <span className="text-sm font-bold text-[var(--muted)] font-mono tabular-nums"><RecordInlineField collection="budgets" record={b} canEdit={canWriteBudget} field="amountCents" kind="money" display={formatCurrency(b.amountCents, budgetCurrency)} label={budgetText('budgets.amountOf', 'Amount of budget {name}', { name: b.title })} /></span>
                  </div>
                </div>

                <div className="relative h-4 bg-[var(--ink)] rounded-full overflow-hidden border border-[var(--line)]">
                  <motion.div 
                    initial={{ width: 0 }}
                    animate={percentWidthStyle(b.percentUsed ?? (b.left < 0 ? 100 : 0))}
                    transition={{ duration: 1, ease: "easeOut" }}
                    className={cn(
                      "absolute inset-y-0 left-0 transition-colors",
                      isOver ? "bg-[var(--neg)] shadow-[0_0_15px_var(--muted)]" : 
                      isWarning ? "bg-[var(--warn)] shadow-[0_0_15px_var(--muted)]" : 
                      "bg-[var(--brass)] shadow-[0_0_15px_var(--muted)]"
                    )}
                  />
                </div>

                <div className="flex justify-between items-center text-xs font-medium uppercase tracking-wider">
                  <span className={cn(
                    isOver ? "text-[var(--neg)] dark:text-[var(--neg)]" : isWarning ? "text-[var(--warn)] dark:text-[var(--warn)]" : "text-[var(--pos)] dark:text-[var(--pos)]"
                  )}>
                    {b.percentUsed === null ? '' : budgetText('budgets.utilization', '{percent}% used', { percent: b.percentUsed.toFixed(1) })}
                  </span>
                  <span className="text-[var(--muted)] tabular-nums">
                    {!b.now ? null : b.income
                      ? (b.left > 0 ? budgetText('budgets.toGo', 'To go: {amount}', { amount: formatCurrency(b.left, budgetCurrency) }) : budgetText('budgets.above', 'Above the plan: {amount}', { amount: formatCurrency(-b.left, budgetCurrency) }))
                      : (b.left >= 0 ? budgetText('budgets.buffer', 'Left: {amount}', { amount: formatCurrency(b.left, budgetCurrency) }) : budgetText('budgets.breached', 'Over by {amount}', { amount: formatCurrency(-b.left, budgetCurrency) }))}
                  </span>
                </div>
              </div>

              <div className="mt-8 pt-6 border-t border-[var(--line)] flex justify-between items-center relative z-10">
                 <div className="flex items-center gap-2">
                    <Layers aria-hidden="true" size={14} className="text-[var(--muted)]" />
                    <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{budgetText('budgets.snapshot', 'Budget and actual')}</span>
                 </div>
                 {canWriteBudget && <button 
                   onClick={() => {
                     setNewBudget({
                       targetId: b.targetId,
                       targetType: b.targetType as 'account',
                       amountCents: b.amountCents,
                       period: b.period,
                       startDate: b.startDate || getLocalDateISO()
                     });
                     setEditingBudget(b.id); setBudgetLabelId(budgetLabel(b)?.dimensionId || ''); setBudgetLabelValue(budgetLabel(b)?.value || '');
                     setIsAdding(true);
                   }}
                   className="w-10 h-10 bg-[var(--ink)] rounded-xl flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] transition-all border border-[var(--line)] group-hover:scale-110" 
                   aria-label={budgetText('budgets.editObjective', 'Edit this budget')}
                 >
                    <ArrowUpRight aria-hidden="true" size={18} />
                 </button>}
              </div>
            </motion.div>
          );
        })}

        {budgets.length === 0 && (
          <div className="col-span-full">
            {loading ? <LoadingState what={budgetText('budgets.whatBudgets', 'budgets')} /> : (
              <EmptyState
                title={budgetText('budgets.empty.title', 'No budgets yet')}
                description={budgetText('budgets.empty.description', 'A budget sets what an account or a project may spend in a month; Budget vs Actual then compares it with what happened.')}
                actionLabel={canWriteBudget ? budgetText('budgets.empty.action', 'Add your first budget') : undefined}
                onAction={canWriteBudget ? () => { resetBudgetDraft(); setIsAdding(true); } : undefined}
              />
            )}
          </div>
        )}
      </div>

      {/* Add Budget Modal */}
      <AnimatePresence>
        {isAdding && (
          <div {...overlayDialogProps} className="fixed inset-0 z-[500] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closeBudgetModal}
              className="absolute inset-0 bg-[var(--surface)]/80 backdrop-blur-xl"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 30 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 30 }}
              className="relative w-full max-w-xl bg-[var(--ink)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden p-12"
            >
              <div className="flex items-center justify-between mb-10">
                 <div>
                    <h2 id={overlayTitleId} className="text-2xl md:text-4xl font-black text-[var(--text)] tracking-tight uppercase italic">{budgetText('budgets.dialog.title', 'Set a budget')}</h2>
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.3em] mt-1">{budgetText('budgets.dialog.subtitle', 'Choose what to follow, and how much may be spent')}</p>
                 </div>
                 <button onClick={closeBudgetModal} aria-label={budgetText('budgets.dialog.close', 'Close budget dialog')} className="w-12 h-12 bg-[var(--ink)] rounded-xl flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] transition-all rotate-45 border border-[var(--line)]">
                    <Plus aria-hidden="true" size={24} />
                 </button>
              </div>

              <form onSubmit={handleAddBudget} className="space-y-8">
                <div className="space-y-2">
                  <label htmlFor={`${formId}-account`} className="block text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate">{budgetText('budgets.field.account', 'Account')}</label>
                  <div className="relative w-full">
                    <input 
                      id={`${formId}-account`}
                      list={`${formId}-account-list`}
                      required
                      value={newBudget.targetId}
                      onChange={(e) => setNewBudget({ ...newBudget, targetId: e.target.value })}
                      placeholder={budgetText('budgets.field.accountPlaceholder', 'Choose an account...')}
                      className="input-field w-full px-8 py-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-4 focus:ring-[var(--focus)]/10 focus:border-[var(--focus)] transition-all font-black text-[var(--text)] uppercase tracking-widest"
                    />
                    <datalist id={`${formId}-account-list`}>
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.name}>{acc.code}</option>
                      ))}
                    </datalist>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-8">
                  <div className="space-y-2">
                    <label htmlFor={`${formId}-amount`} className="block text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate">{budgetText('budgets.field.amount', 'Amount')}</label>
                    <div className="relative">
                      <DollarSign aria-hidden="true" className="absolute left-6 top-1/2 -translate-y-1/2 text-[var(--muted)]/30" size={16} />
                      <input 
                        id={`${formId}-amount`}
                        type="number" 
                        step={amountStep(budgetCurrency)}
                        required
                        value={minorToMajor(newBudget.amountCents, budgetCurrency)}
                        onChange={(e) => setNewBudget({ ...newBudget, amountCents: TruthEngine.parseAmountToCents(e.target.value || '0', budgetCurrency) })}
                        className="input-field w-full pl-12 pr-8 py-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-4 focus:ring-[var(--focus)]/10 focus:border-[var(--focus)] transition-all font-mono font-black text-[var(--text)] text-right text-xl"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate" label={budgetText('budgets.field.period', 'Period')}>
                      <select 
                        value={newBudget.period}
                        onChange={(e) => setNewBudget({ ...newBudget, period: e.target.value })}
                        className="input-field w-full px-8 py-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-4 focus:ring-[var(--focus)]/10 focus:border-[var(--focus)] transition-all font-black text-[var(--text)] appearance-none cursor-pointer uppercase tracking-widest"
                      >
                        <option value="monthly">{budgetText('budgets.field.monthly', 'Every month')}</option>
                        <option value="quarterly">{budgetText('budgets.field.quarterly', 'Every quarter')}</option>
                        <option value="yearly">{budgetText('budgets.field.yearly', 'Every year')}</option>
                      </select>
                    </Labelled>
                  </div>
                </div>

                {labelDefs.length > 0 && (
                  <div className="grid grid-cols-2 gap-8">
                    <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate" label={budgetText('budgets.field.label', 'Label (optional)')}>
                      <select value={budgetLabelId} onChange={e => { setBudgetLabelId(e.target.value); setBudgetLabelValue(''); }}
                        className="input-field w-full min-h-11 px-4 py-3 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-[var(--text)]">
                        <option value="">{budgetText('budgets.field.none', 'None')}</option>
                        {labelDefs.map(d => <option key={d.id} value={d.id}>{displayDimensionName(d)}</option>)}
                      </select>
                    </Labelled>
                    {budgetLabelId && (
                      <Labelled labelClassName="block text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate" label={budgetText('budgets.field.labelValue', 'Label value')}>
                        <select value={budgetLabelValue} onChange={e => setBudgetLabelValue(e.target.value)}
                          className="input-field w-full min-h-11 px-4 py-3 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-[var(--text)]">
                          <option value="">{budgetText('budgets.field.choose', 'Choose…')}</option>
                          {labelNodes.map(n => <option key={n.id} value={n.id}>{n.description}</option>)}
                        </select>
                      </Labelled>
                    )}
                  </div>
                )}

                <div className="pt-6 flex gap-6">
                  <button 
                    type="button"
                    onClick={closeBudgetModal}
                    className="flex-1 py-5 bg-[var(--ink)] text-[var(--muted)] rounded-xl text-xs font-black uppercase tracking-[0.3em] hover:opacity-100 transition-all"
                  >
                    {budgetText('budgets.abort', 'Cancel')}
                  </button>
                  <AsyncButton 
                    type="submit"
                    loadingText={budgetText('budgets.saving', 'Saving...')}
                    className="flex-[2] py-5 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl text-xs font-black uppercase tracking-[0.3em] hover:translate-y-[-2px] transition-all shadow-2xl"
                  >
                    {budgetText('budgets.confirm', 'Save budget')}
                  </AsyncButton>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function BudgetManagerScreen() {
  return <LinkedRecordBoundary types={['budget']}><BudgetManager /></LinkedRecordBoundary>;
}
