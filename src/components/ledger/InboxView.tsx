import { reviewKeys } from '../../lib/reviewKeys';
import { SwipeRow } from '../../areas/platform/ui/SwipeRow';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useState, useMemo, useRef } from 'react';
import { CheckCircle2, CheckSquare, Zap, AlertCircle, HelpCircle, Check, BrainCircuit, MessageSquare, Layers, Calculator } from 'lucide-react';
import { toast } from 'sonner';
import { formatCurrency, formatDate } from '../../lib/utils';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { localAdd } from '../../lib/db/localStore';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../../lib/db/guestDatabase';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useBankRules } from '../../hooks/useBankRules';
import { merchantKey, merchantLabel, ruleFromDecision } from '../../lib/ruleFromDecision';
import { reviewReason, type ReviewReason } from '../../lib/reviewReason';
import { displayDimensionName } from '../../lib/dimensionUtils';
import { buildTransactionLineDimensionPatch } from '../../lib/dimensionNodeActions';
import { categoryChoices } from '../../lib/accountChoices';
import type { AutoRule, ChartAccount, Transaction } from '../../types';
import { HandOver } from '../collaboration/HandOver';
import { useHandOvers } from '../collaboration/useHandOvers';
import { inBackground } from '../../lib/inBackground';
import { resolveAccountRole } from '../../lib/accountUtils';
import { baseAbsoluteTotal, isPostable, lineAmount } from '../../lib/txFilters';
import { commandErrorMessage, runCommand as sendCommand, ServerCommandError, writeWasAccepted } from '../../lib/runCommand';
import {
  buildConnectedAlgorithmSignals,
  evaluateCalibratedAutoPost,
  groupSimilarUnreviewedLines,
  tryEvaluateAmountInput,
} from '../../lib/practiceAutomation';
import BankLinesWaiting from '../banking/BankLinesWaiting';
import { useBankLinesWaiting } from '../../hooks/useBankLinesWaiting';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

/** What the notice says once entries are filed: which action did it, for one entry and for many. */
const FILED = {
  filed: { one: 'inboxView.filedOne', many: 'inboxView.filedMany' },
  autoPosted: { one: 'inboxView.autoPostedOne', many: 'inboxView.autoPostedMany' },
  accepted: { one: 'inboxView.acceptedOne', many: 'inboxView.acceptedMany' },
  acceptedByRule: { one: 'inboxView.acceptedRuleOne', many: 'inboxView.acceptedRuleMany' },
  guesses: { one: 'inboxView.guessesOne', many: 'inboxView.guessesMany' },
} as const;

export default function InboxView() {
  const words = useArea(ledgerWords);
  const bankLinesWaiting = useBankLinesWaiting();
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const workspaceCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const ledgerBaseCurrency = useLedgerStore(s => s.baseCurrency);
  const homeCurrency = workspaceCurrency || ledgerBaseCurrency;
  const { runCommand } = useEntityOperations();
  // BG-05: who has each entry, and "Give to…" (a task about it)
  const hand = useHandOvers();
  const entry = (t: { id: string; date: string; description?: string }) => ({ type: 'transaction' as const, id: t.id, label: `Entry ${t.date} · ${t.description || ''}`.trim() });

  const [showAllHighConfidence, setShowAllHighConfidence] = useState(false);
  // EU-C1: the workspace's bank rules, so each line can say which rule suggests its account
  const [rules, setRules] = useBankRules(currentWorkspaceId);
  // EU-C3: "Always do this for Shell" — the lines whose acceptance should also make a rule
  const uid = useAuthStore(s => s.user?.uid) || '';
  const [alwaysFor, setAlwaysFor] = useState<Set<string>>(new Set());
  const toggleAlways = (id: string) => setAlwaysFor(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  // EU-C2: C changes the account and L sets a label on the focused guess; the choice is kept per row
  // until it is accepted (the row's own suggestion stays the default).
  const [accountOverride, setAccountOverride] = useState<Record<string, string>>({});
  const [labelOverride, setLabelOverride] = useState<Record<string, { axis: string; value: string }>>({});
  const accountRefs = useRef<Record<string, HTMLSelectElement | null>>({});
  const labelRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const labelDefs = (useAuthStore(state => state.getCurrentWorkspace()?.dimensions) || []).filter(d => d.id !== 'category');
  const dimensionNodes = useLedgerStore(state => state.dimensionNodes) || [];
  const workspaceProjects = useLedgerStore(state => state.projects);
  const accountChoiceList = categoryChoices(accounts, transactions);
  /**
   * EU-C2 (L): a typed value that names an existing node becomes that node's id — resolved once, so the
   * entry and the rule it saves carry the same stable identity (Codex P2 on #1160).
   */
  const resolveLabel = (label: { axis: string; value: string }): { axis: string; value: string } => ({
    axis: label.axis,
    value: dimensionNodes.find(n => n.dimensionId === label.axis && n.description.toLowerCase() === label.value.toLowerCase())?.id || label.value,
  });
  /** EU-C3: saves the rule for an accepted line (account and labels); the list then says "rule: …" for the next ones. */
  const makeRuleFor = async (t: Transaction, accountId?: string, label?: { axis: string; value: string }) => {
    const account = accounts.find(a => a.id === accountId);
    // the category line as it was filed (the same line the account went on, its labels kept), not a search for the
    // chosen account in the entry as it was: a changed account is not on it, and the bank line has no labels (Codex P2 on #1160)
    const filed = account ? filedLines(t, account, accounts, homeCurrency) : null;
    const categoryLine = (filed || t.lines || []).find(l => l.accountId === accountId) || t.lines?.[0];
    const rule = account ? ruleFromDecision({ payee: t.payee, description: t.description, accountId: account.id, accountName: account.name, labels: { ...(t.dimensions || {}), ...(categoryLine?.dimensions || {}), ...(label ? { [label.axis]: label.value } : {}) } }) : null;
    if (!rule || !currentWorkspaceId || !uid) return;
    try {
      let saved: AutoRule;
      if (guestSession() || currentWorkspaceId === SAMPLE_WORKSPACE_ID) {
        const createdAt = new Date().toISOString();
        const localRule = { ...rule, uid, workspaceId: currentWorkspaceId, createdAt };
        const id = await localAdd('autoRules', localRule);
        saved = { ...localRule, id } as AutoRule;
      } else {
        const result = await runCommand('autorule.create', { rule: rule as Record<string, unknown> });
        saved = result.rule as AutoRule;
      }
      setRules(prev => prev.some(existing => existing.id === saved.id) ? prev.map(existing => existing.id === saved.id ? saved : existing) : [...prev, saved]);
      toast.success(words('inboxView.ruleSaved', { name: String(rule.name) }));
    } catch (err) {
      toast.error(words('inboxView.entryWasAcceptedButRule'), { description: err instanceof Error ? err.message : String(err) });
    }
  };
  const [exprInput, setExprInput] = useState('');
  const exprResult = useMemo(() => (exprInput.trim() ? tryEvaluateAmountInput(exprInput, homeCurrency) : null), [exprInput, homeCurrency]);

  const historicalPosted = useMemo(
    () => transactions.filter(t => t.status !== 'pending' && t.status !== 'draft' && t.status !== 'void'),
    [transactions],
  );

  const pendingTransactions = useMemo(() => 
    transactions.filter(t => !isPostable(t) && !t.deletedAt && (t.status === 'pending' || t.status === 'draft'))
      .map(t => {
        const line = t.lines[0];
        const calibration = evaluateCalibratedAutoPost(
          {
            payee: t.payee,
            description: t.description,
            suggestedAccountId: line?.accountId,
            suggestedAccountName: line?.accountName,
          },
          historicalPosted,
        );
        let baseConfidence = line?.confidence;
        if (baseConfidence === undefined) {
          if (calibration.decision === 'auto_post') {
            baseConfidence = 99;
          } else if (line?.accountId && line.accountId !== 'uncategorized' && line.accountId !== 'unassigned') {
            baseConfidence = 92;
          } else if (line?.category && line.category !== 'Uncategorized') {
            baseConfidence = 75;
          } else {
            baseConfidence = 45;
          }
        }
        const reason: ReviewReason = reviewReason({ tx: t, rules, accounts, calibration });
        return { ...t, uiConfidence: baseConfidence, calibration, reason };
      })
      .sort((a, b) => REASON_ORDER[a.reason.kind] - REASON_ORDER[b.reason.kind])
  , [transactions, historicalPosted, rules, accounts]);

  const similarClusters = useMemo(
    () => groupSimilarUnreviewedLines(pendingTransactions, transactions, homeCurrency).filter(c => c.count >= 2),
    [pendingTransactions, transactions, homeCurrency],
  );

  const connectedSignals = useMemo(
    () => buildConnectedAlgorithmSignals({ transactions: historicalPosted, accounts, homeCurrency }),
    [historicalPosted, accounts, homeCurrency],
  );

  const calibratedReady = pendingTransactions.filter(t => t.calibration.decision === 'auto_post');
  // EU-C1: grouped by why, not by an invented percentage
  const highConfidence = pendingTransactions.filter(t => t.reason.kind === 'rule' || t.reason.kind === 'history');
  const mediumConfidence = pendingTransactions.filter(t => t.reason.kind === 'guess');
  // EU-C2: keyboard review — J/K (or ↓/↑) move between rows, A (or Enter) accepts the focused one
  // one save per entry at a time: a second key press or click while it saves does nothing
  const accepting = useRef(new Set<string>());
  const acceptGuess = (t: (typeof mediumConfidence)[number]) => {
    if (accepting.current.has(t.id)) return;
    accepting.current.add(t.id);
    // EU-C2: the row's own C/L/R choices win over the suggestion when they were made; the label is
    // resolved to its node id here so the entry and the rule saved with it agree (Codex P2)
    const accountId = accountOverride[t.id] ?? t.reason.accountId;
    const label = labelOverride[t.id] ? resolveLabel(labelOverride[t.id]) : undefined;
    inBackground((async () => {
      try {
        // MA12: the guess is the suggestion — fileEach stamps it (and any change from it)
        const saved = await fileEach([{ id: t.id, accountId, ...(label ? { label } : {}), suggestedAccountId: t.reason.accountId }], 'accepted');
        if (saved && alwaysFor.has(t.id)) await makeRuleFor(t, accountId, label);
      } finally { accepting.current.delete(t.id); }
    })());
  };
  /** The row's account list, opened where the browser lets a page open one. */
  const openAccounts = (id: string) => {
    const list = accountRefs.current[id];
    list?.focus();
    try { list?.showPicker?.(); } catch { /* best-effort: it has the focus, one more tap opens it */ }
  };
  const lowConfidence = pendingTransactions.filter(t => t.reason.kind === 'none');

  /** EU-C1: file each entry to its own suggested account (a rule's, history's or the guess on the line). */
  const fileEach = async (items: Array<{ id: string; accountId?: string; label?: { axis: string; value: string }; suggestedAccountId?: string }>, what: keyof typeof FILED): Promise<boolean> => {
    if (!currentWorkspaceId) return false;
    const workspaceAtSend = currentWorkspaceId;
    // AUP-21: each update names the version it was made from, so the server refuses (409) instead of
    // overwriting an entry somebody changed since this list was loaded
    const updates: Array<{ id: string; expectedUpdatedAt?: unknown; data: Record<string, unknown> }> = [];
    // MA12: the local mirror of each save — nested metadata as the server stores it, so calibration
    // sees the stamps right after filing without a reload
    const patches = new Map<string, Partial<Transaction>>();
    for (const item of items) {
      const tx = transactions.find(t => t.id === item.id);
      const account = accounts.find(a => a.id === item.accountId && !a.isArchived);
      if (!tx || !account) continue;
      const filed = filedLines(tx, account, accounts, homeCurrency);
      // EU-C2 (L): the label chosen on the row lands on every line with the account (already the node id
      // from resolveLabel — the same rule as Set label)
      const labelValue = item.label ? resolveLabel(item.label).value : '';
      // the patch keeps the legacy line fields (location, project, …) in step with `dimensions`
      // (Codex P2 on #1160) — the same helper the editors and SplitEditor use
      const lines = filed && item.label
        ? filed.map(l => ({ ...l, ...buildTransactionLineDimensionPatch(l, item.label!.axis, labelValue, dimensionNodes, workspaceProjects) }))
        : filed;
      const version = (tx as Transaction & { updatedAt?: unknown }).updatedAt;
      if (lines) {
        const data: Partial<Transaction> & { isReviewed: boolean } = { lines, status: 'completed', isReviewed: true };
        // MA12: the trust stamps — what was suggested when this entry is filed from a suggestion,
        // and whether the person changed the account away from it (the practice metrics read these).
        // The wire carries only those two dotted keys: `batchProblem` allows exactly them, so an
        // existing key like `metadata.entryClass` must never travel as `metadata.entryClass` (P1).
        const wire: Record<string, unknown> = { lines, status: 'completed', isReviewed: true };
        if (item.suggestedAccountId) {
          const editedByHuman = item.accountId !== item.suggestedAccountId;
          data.metadata = {
            ...(tx.metadata || {}),
            suggestedAccountId: item.suggestedAccountId,
            ...(editedByHuman ? { editedByHuman: true } : {}),
          };
          wire['metadata.suggestedAccountId'] = item.suggestedAccountId;
          if (editedByHuman) wire['metadata.editedByHuman'] = true;
        }
        updates.push({ id: tx.id, ...(version ? { expectedUpdatedAt: version } : {}), data: wire });
        patches.set(tx.id, data);
      }
    }
    if (!updates.length) { toast.error(words('inboxView.nothingAcceptSuggestedAccountsMissing')); return false; }
    try {
      await sendCommand({
        path: '/api/v1/transactions/batch',
        method: 'POST',
        body: { workspaceId: currentWorkspaceId, updates },
      });
    } catch (error) {
      // A cut-off answer means the batch was applied; only a refusal leaves the entries unaccepted. Carrying
      // on below with the patch we sent is the honest reading of a 2xx whose body was cut in half.
      if (!writeWasAccepted(error)) {
        const changedMeanwhile = error instanceof ServerCommandError && error.status === 409;
        toast.error(changedMeanwhile
          ? words('inboxView.somebodyChangedOneTheseEntries')
          : commandErrorMessage(error, uiLanguageNow()));
        return false;
      }
    }
    // the answer belongs to the books it was sent for: after a workspace switch it patches nothing here
    if (useAuthStore.getState().currentWorkspaceId !== workspaceAtSend) return true;
    useLedgerStore.getState().setTransactions(
      useLedgerStore.getState().transactions.map(t => (patches.has(t.id) ? { ...t, ...patches.get(t.id)! } : t)),
    );
    toast.success(words(updates.length === 1 ? FILED[what].one : FILED[what].many, { count: updates.length }));
    return true;
  };

  const _handleCategorize = async (transactionIds: string[], category: string, targetAccountId?: string) => {
    let resolvedAcc = accounts.find(a => a.id === targetAccountId);
    if (!resolvedAcc && category) {
      const lowerCat = category.toLowerCase();
      resolvedAcc = accounts.find(a => a.name.toLowerCase().includes(lowerCat) || (a.category && a.category.toLowerCase().includes(lowerCat)));
    }
    resolvedAcc = resolvedAcc || accounts.find(a => a.type === 'expense') || accounts[0];
    if (!resolvedAcc) return;
    await fileEach(transactionIds.map(id => ({ id, accountId: resolvedAcc.id })), 'filed');
  };

  const handleCalibratedAutoPost = async () => {
    if (calibratedReady.length === 0) return;
    await fileEach(calibratedReady.map(item => ({ id: item.id, accountId: item.calibration.suggestedAccountId || undefined, suggestedAccountId: item.calibration.suggestedAccountId || undefined })), 'autoPosted');
  };

  const handleAutoFile = () => {
    inBackground(fileEach(highConfidence.map(t => ({ id: t.id, accountId: accountOverride[t.id] ?? t.reason.accountId, ...(labelOverride[t.id] ? { label: labelOverride[t.id] } : {}), suggestedAccountId: t.reason.accountId })), 'acceptedByRule'));
  };

  const handleBatchConfirm = () => {
    // EU-C1: each guess keeps its own account (this used to file the whole group to a "Software / SaaS" account)
    inBackground(fileEach(mediumConfidence.map(t => ({ id: t.id, accountId: accountOverride[t.id] ?? t.reason.accountId, ...(labelOverride[t.id] ? { label: labelOverride[t.id] } : {}), suggestedAccountId: t.reason.accountId })), 'guesses'));
  };

  const handleResolveLow = (id: string, category: string) => {
    if (category.toLowerCase().includes('business')) {
      const bizAcc = accounts.find(a => a.name.toLowerCase().includes('office') || a.name.toLowerCase().includes('general') || a.type === 'expense');
      inBackground(_handleCategorize([id], 'Business Expense', bizAcc?.id));
    } else {
      const ownerDrawAcc = accounts.find(a => a.type === 'equity' || a.name.toLowerCase().includes('draw') || a.name.toLowerCase().includes('distribution')) || accounts.find(a => a.type === 'equity');
      inBackground(_handleCategorize([id], 'Owner Draw', ownerDrawAcc?.id));
    }
  };

  if (pendingTransactions.length === 0 && bankLinesWaiting > 0) {
    return (
      <div className="space-y-6 max-w-5xl mx-auto pb-12">
        <h1 className="text-3xl font-black text-[var(--text)] tracking-tight">{words('inboxView.review')}</h1>
        <BankLinesWaiting />
      </div>
    );
  }

  if (pendingTransactions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <div className="w-24 h-24 bg-[var(--pos)]/10 rounded-full flex items-center justify-center mb-6">
          <CheckCircle2 size={48} className="text-[var(--pos)]" />
        </div>
        <h1 className="text-2xl font-black text-[var(--text)] mb-2">{words('inboxView.inboxZero')}</h1>
        <p className="text-[var(--muted)] text-center max-w-sm">
          {words('inboxView.allTransactionsHaveBeenCategorized')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-5xl mx-auto pb-12">
      <BankLinesWaiting />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-[var(--text)] tracking-tight flex items-center gap-3">
            <Zap className="text-[var(--brass-text)]" size={32} />
            {words('inboxView.review')}
          </h1>
          <p className="text-[var(--muted)] font-medium mt-1">
            {words('inboxView.entriesWaitingYouEachOne')}
          </p>
        </div>
        <div className="flex items-center gap-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs">
          <Calculator size={14} className="text-[var(--muted)]" aria-hidden="true" />
          <label htmlFor="inbox-amount-expr" className="sr-only">{words('inboxView.quickSplitCalculator')}</label>
          <input
            id="inbox-amount-expr"
            value={exprInput}
            onChange={e => setExprInput(e.target.value)}
            placeholder={words('inboxView.splitMathEG120')}
            className="input-field bg-transparent outline-none text-[var(--text)] w-44"
          />
          {exprResult && (
            <span className="font-mono font-bold text-[var(--text)]">
              {exprResult.ok ? `= ${formatCurrency(exprResult.cents, homeCurrency)}` : words('inboxView.invalid')}
            </span>
          )}
        </div>
      </div>

      {/* DECIDE ONCE, APPLY TO MANY (TF-IDF SIMILAR CLUSTERS) */}
      {similarClusters.length > 0 && (
        <div className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Layers size={18} className="text-[var(--brass-text)]" aria-hidden="true" />
              <div>
                <h2 className="font-bold text-[var(--text)] text-sm">{words('inboxView.decideOnceApplyManyMerchant', { count: similarClusters.length })}</h2>
                <p className="text-xs text-[var(--muted)]">{words('inboxView.groupedTfIdfMerchantToken')}</p>
              </div>
            </div>
            {calibratedReady.length > 0 && (
              <button
                type="button"
                onClick={() => inBackground(handleCalibratedAutoPost())}
                className="px-3 py-1.5 rounded-lg bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] text-xs font-bold"
              >
                {words('inboxView.autoPostCalibrated99', { count: calibratedReady.length })}
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {similarClusters.slice(0, 4).map(cluster => (
              <div key={cluster.clusterId} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--ink)] border border-[var(--line)] text-xs">
                <div className="min-w-0">
                  <p className="font-bold text-[var(--text)] truncate">{cluster.label}</p>
                  <p className="text-[var(--muted)]">
                    {words('inboxView.similarLines', { count: cluster.count, amount: formatCurrency(cluster.totalAbsAmountCents, homeCurrency), value: cluster.suggestedCategory ? ` · ${cluster.suggestedCategory}` : '' })}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => inBackground(_handleCategorize(cluster.memberIds, cluster.suggestedCategory || 'Operating Expense'))}
                  className="px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] font-semibold text-[var(--text)] hover:border-[var(--brass)] shrink-0"
                >
                  {words('inboxView.applyAll', { count: cluster.count })}
                </button>
              </div>
            ))}
          </div>
          {connectedSignals.inducedRules.length > 0 && (
            <p className="text-xs text-[var(--muted)]">
              {words('inboxView.suggestedRuleFromVerifiedHistory', { condition: connectedSignals.inducedRules[0].condition, targetAccount: connectedSignals.inducedRules[0].targetAccount, confidence: Math.round(connectedSignals.inducedRules[0].confidence * 100), support: connectedSignals.inducedRules[0].support })}
            </p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6">
        {/* HIGH CONFIDENCE */}
        {highConfidence.length > 0 && (
          <div className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] p-6 shadow-sm">
            <div className="flex justify-between items-center mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-[var(--pos)]/10 rounded-xl flex items-center justify-center">
                  <BrainCircuit className="text-[var(--pos)]" size={20} />
                </div>
                <div>
                  <h2 className="font-bold text-[var(--text)] text-lg">{words('inboxView.ruleHistorySaysWhere', { count: highConfidence.length })}</h2>
                  <p className="text-sm text-[var(--muted)]">{words('inboxView.eachLineSaysWhyAccept')}</p>
                </div>
              </div>
              <button 
                onClick={handleAutoFile}
                className="bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] px-5 py-2.5 rounded-xl font-bold text-sm transition-colors shadow-sm flex items-center gap-2"
               aria-label={words('inboxView.acceptAllRuleHistory')}>
                <Check size={16} />
                {words('inboxView.acceptAllRuleHistory2', { count: highConfidence.length })}
              </button>
            </div>
            <div className="flex flex-wrap gap-2 mt-4">
              {(showAllHighConfidence ? highConfidence : highConfidence.slice(0, 5)).map(t => (
                <div key={t.id} className="bg-[var(--ink)] border border-[var(--line)] px-3 py-2 rounded-lg text-xs font-medium text-[var(--muted)] flex items-center gap-2">
                  <span className="truncate max-w-[120px]">{t.description}</span>
                  <span className="font-bold text-[var(--text)] tabular-nums">{formatCurrency(baseAbsoluteTotal(t, homeCurrency), homeCurrency)}</span>
                  <span className="text-[var(--pos)] bg-[var(--pos)]/10 px-1.5 py-0.5 rounded text-xs">{t.reason.text}</span>
                </div>
              ))}
              {highConfidence.length > 5 && (
                <button 
                  onClick={() => setShowAllHighConfidence(!showAllHighConfidence)}
                  className="bg-[var(--ink)] border border-[var(--line)] px-3 py-2 rounded-lg text-xs font-medium text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                >
                  {showAllHighConfidence ? words('inboxView.showLess') : words('inboxView.more', { count: highConfidence.length - 5 })}
                </button>
              )}
            </div>
          </div>
        )}

        {/* MEDIUM CONFIDENCE */}
        {mediumConfidence.length > 0 && (
          <div className="bg-[var(--surface)] rounded-2xl border-2 border-[var(--brass)] p-4 sm:p-6 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 right-0 bg-[var(--brass)] text-[var(--on-brass)] text-xs font-bold uppercase tracking-widest px-3 py-1 rounded-bl-xl">{words('accountantQueueView.review')}</div>
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6 pt-5 sm:pt-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-[var(--brass-soft)] rounded-xl flex items-center justify-center">
                  <AlertCircle className="text-[var(--brass-text)]" size={20} />
                </div>
                <div>
                  <h2 className="font-bold text-[var(--text)] text-lg">{words('inboxView.checkTheseGuesses', { count: mediumConfidence.length })}</h2>
                  <p className="text-sm text-[var(--muted)]">{words('inboxView.accountFilledButNoRule')}</p>
                  <p className="mt-1 hidden text-sm text-[var(--muted)] pointer-coarse:block">{words('inboxView.swipeHelp')}</p>
                </div>
              </div>
              <button 
                onClick={handleBatchConfirm}
                className="bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] px-5 py-2.5 rounded-xl font-bold text-sm transition-colors shadow-sm flex items-center gap-2"
               aria-label={words('inboxView.acceptTheseGuesses')}>
                <CheckSquare size={16} />
                {words('inboxView.acceptThese', { count: mediumConfidence.length })}
              </button>
            </div>
            
            <div className="space-y-2" role="listbox" aria-label={words('inboxView.guessesReview')}>
              {mediumConfidence.map(t => (
                <SwipeRow key={t.id} forward={{ label: words('inboxView.accept2'), run: () => acceptGuess(t) }} back={{ label: words('inboxView.changeAccount'), run: () => openAccounts(t.id) }}
                  data-review-row tabIndex={0} role="option" aria-selected={false}
                  aria-label={words('inboxView.acceptJKMoveC', { description: t.description, text: t.reason.text })}
                  onKeyDown={e => {
                    reviewKeys(e, () => acceptGuess(t));
                    // EU-C2: C, L and R act on the focused row; keys with a modifier or inside a control are left alone
                    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
                    const key = e.key.toLowerCase();
                    if (key === 'c') { e.preventDefault(); accountRefs.current[t.id]?.focus(); }
                    else if (key === 'l') { e.preventDefault(); labelRefs.current[t.id]?.focus(); }
                    else if (key === 'r') { e.preventDefault(); toggleAlways(t.id); }
                  }}
                  className="option-state flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 hover:bg-[var(--ink)] focus:outline-2 focus:outline-[var(--focus)] rounded-xl transition-colors border border-transparent hover:border-[var(--line)]">
                  <div className="flex items-center gap-4">
                    <div className="w-2 h-2 rounded-full bg-[var(--brass)]"></div>
                    <div>
                      <p className="font-bold text-[var(--text)] text-sm">{t.description}</p>
                      <p className="text-xs text-[var(--muted)]">{formatDate(t.date)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 sm:gap-6 min-w-0">
                    <div className="text-start sm:text-right">
                      <p className="text-xs text-[var(--muted)] mb-0.5">{words('inboxView.suggested')}</p>
                      <p className="text-sm font-medium text-[var(--brass-text)] bg-[var(--brass-soft)] px-2 py-0.5 rounded-md">{t.reason.text}</p>
                    </div>
                    {/* EU-C2 (C): the account, editable in place — the row's suggestion stays the default */}
                    <select aria-label={words('inboxView.account', { description: t.description })}
                      ref={el => { accountRefs.current[t.id] = el; }}
                      value={accountOverride[t.id] ?? t.reason.accountId ?? ''}
                      onChange={e => setAccountOverride(prev => ({ ...prev, [t.id]: e.target.value }))}
                      className="input-field min-h-11 max-w-full sm:max-w-[150px] text-xs rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] px-2 py-1.5">
                      {(accountOverride[t.id] && !accountChoiceList.some(c => c.value === accountOverride[t.id])
                        ? [{ value: accountOverride[t.id], label: t.reason.accountName || accountOverride[t.id] }, ...accountChoiceList]
                        : accountChoiceList).map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                    {/* EU-C2 (L): a label on this row, applied with the account when it is accepted */}
                    {labelDefs.length > 0 && (() => {
                      const axis = labelOverride[t.id]?.axis ?? labelDefs[0].id;
                      const typed = labelOverride[t.id]?.value ?? '';
                      const values = dimensionNodes.filter(n => n.dimensionId === axis && n.status !== 'archived');
                      return (
                        <span className="flex items-center gap-1">
                          <select aria-label={words('inboxView.labelSet', { description: t.description })} value={axis}
                            onChange={e => setLabelOverride(prev => ({ ...prev, [t.id]: { axis: e.target.value, value: prev[t.id]?.value ?? '' } }))}
                            className="input-field text-xs rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] px-1.5 py-1.5">
                            {labelDefs.map(d => <option key={d.id} value={d.id}>{displayDimensionName(d)}</option>)}
                          </select>
                          <input aria-label={words('inboxView.labelValue', { description: t.description })} list={`inbox-label-values-${t.id}`}
                            placeholder={words('inboxView.label')} value={typed}
                            ref={el => { labelRefs.current[t.id] = el; }}
                            onChange={e => setLabelOverride(prev => ({ ...prev, [t.id]: { axis, value: e.target.value } }))}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); } }}
                            className="input-field w-24 text-xs rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] px-2 py-1.5" />
                          <datalist id={`inbox-label-values-${t.id}`}>
                            {values.map(n => <option key={n.id} value={n.description} />)}
                          </datalist>
                        </span>
                      );
                    })()}
                    {merchantKey(t.payee, t.description) && (
                      <label className="flex items-center gap-1 text-xs text-[var(--muted)]">
                        <input type="checkbox" checked={alwaysFor.has(t.id)} onChange={() => toggleAlways(t.id)} />
                        {words('inboxView.alwaysDo', { merchantLabel: merchantLabel(merchantKey(t.payee, t.description)) })}
                      </label>
                    )}
                    {/* EU-C2 (R): the row says a rule will be saved when it is accepted, however it was switched on */}
                    {alwaysFor.has(t.id) && !merchantKey(t.payee, t.description) && (
                      <span className="text-xs font-semibold text-[var(--pos)] dark:text-[var(--pos)]">{words('inboxView.ruleAccept')}</span>
                    )}
                    <button type="button" onClick={() => acceptGuess(t)}
                      aria-label={words('inboxView.accept', { description: t.description, accountName: String(t.reason.accountName) })}
                      className="min-h-11 min-w-11 px-3 rounded-lg border border-[var(--line)] text-xs font-semibold hover:border-[var(--brass)]">{words('inboxView.accept2')}</button>
                    <p className="font-mono font-bold text-[var(--text)] tabular-nums">{formatCurrency(baseAbsoluteTotal(t, homeCurrency), homeCurrency)}</p>
                    <HandOver record={entry(t)} hand={hand} />
                  </div>
                </SwipeRow>
              ))}
            </div>
          </div>
        )}

        {/* LOW CONFIDENCE */}
        {lowConfidence.length > 0 && (
          <div className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] p-6 shadow-sm">
             <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 bg-[var(--warn-soft)] rounded-xl flex items-center justify-center">
                  <HelpCircle className="text-[var(--warn)]" size={20} />
                </div>
                <div>
                  <h2 className="font-bold text-[var(--text)] text-lg">{words('inboxView.yourInputNeeded', { count: lowConfidence.length })}</h2>
                  <p className="text-sm text-[var(--muted)]">{words('inboxView.noRuleHistoryYetAnswer')}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {lowConfidence.map(t => (
                  <div key={t.id} className="bg-[var(--warn-soft)] border border-[var(--warn-line)] rounded-xl p-5">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <p className="font-bold text-[var(--text)]">{t.description}</p>
                        <p className="font-mono text-sm text-[var(--muted)] mt-1 tabular-nums">{formatCurrency(baseAbsoluteTotal(t, homeCurrency), homeCurrency)}</p>
                      </div>
                      <span className="text-xs font-bold text-[var(--warn)] bg-[var(--warn-soft)] px-2 py-1 rounded-lg flex items-center gap-1">
                        <MessageSquare size={12} />
                        {words('inboxView.ask')}
                      </span>
                    </div>
                    
                    <div className="mb-2"><HandOver record={entry(t)} hand={hand} /></div>
                    <p className="text-sm font-medium text-[var(--text)] mb-3">{words('inboxView.wasChargeBusinessPersonalUse')}</p>
                    
                    <div className="flex gap-2">
                      <button 
                        onClick={() => handleResolveLow(t.id, 'Business')}
                        className="flex-1 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] hover:text-[var(--brass-text)] text-[var(--text)] py-2 rounded-lg text-sm font-bold transition-all shadow-sm"
                      >
                        {words('inboxView.business')}
                      </button>
                      <button 
                        onClick={() => handleResolveLow(t.id, 'Personal')}
                        className="flex-1 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line)] text-[var(--text)] py-2 rounded-lg text-sm font-bold transition-all shadow-sm"
                      >
                        {words('inboxView.personal')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
          </div>
        )}
      </div>
    </div>
  );
}

const REASON_ORDER: Record<ReviewReason['kind'], number> = { rule: 0, history: 1, guess: 2, none: 3 };

/** The entry's lines with the category line set to `account` (two lines against the bank when it has none). */
function filedLines(tx: Transaction, account: ChartAccount, accounts: readonly ChartAccount[], homeCurrency: string): Transaction['lines'] | null {
  const lines = tx.lines && tx.lines.length > 0 ? tx.lines.map(l => ({ ...l })) : [];
  if (lines.length === 0) {
    const cash = accounts.find(a => !a.isArchived && resolveAccountRole(a) === 'cash');
    if (!cash || cash.id === account.id) return null;
    const amt = tx.totalAmountCents || 0;
    return [
      { accountId: account.id, accountName: account.name, amountCents: amt, category: account.name },
      { accountId: cash.id, accountName: cash.name, amountCents: -amt },
    ];
  }
  const idx = lines.findIndex(l => !l.accountId || l.accountId === 'uncategorized' || l.accountId === 'unassigned' || lineAmount(l, tx, homeCurrency) > 0);
  const at = idx !== -1 ? idx : 0;
  lines[at] = { ...lines[at], accountId: account.id, accountName: account.name, category: account.name };
  return lines;
}
