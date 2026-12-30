import { categoryLine, whatEntriesAreFor } from '../../areas/accounting/domain/accountForEntry';
import { confirmDuplicateOverride } from '../../areas/accounting/ui/duplicateConfirmation';
import { recategorizeLines } from '../../lib/accountChoices';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { commandErrorMessage, runCommand, runWrite, writeWasAccepted, ServerCommandError } from '../../lib/runCommand';
import { identityScope } from '../../lib/serverAction';
import { currentIdentity, useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { Transaction, TransactionLine } from '../../types';
import { toast } from 'sonner';
import { savedInOtherWorkspace, workspaceChangedSince } from '../../lib/saveWorkspace';
import { showBudgetWarnings } from '../../lib/budgetWarnings';
import { getLocalDateISO } from '../../lib/utils';
import { useBillingStore } from '../../modules/billing/BillingService';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import type { ActionContext, TransactionUpdates, TransactionConflictError } from './shared';
import { UNDO_WINDOW_MS, errorMessage, isConflictError } from './shared';
import type { PostingHelpers } from './postingHelpers';
import type { RuleActions } from './ruleActions';
import { ensureTransactionDimensionNodes } from '../../lib/dimensionNodeActions';
import { UNDO_MS } from '../../lib/undoableChange';
import { isDocumentEntry } from '../../lib/transactionEdits';
import { countMonthJournals } from '../../lib/monthJournals';
import { db } from '../../firebase';
import { doc, getDoc } from '../../lib/db/firestore';
import { resolveAccountRole } from '../../lib/accountUtils';
import { actionsWords } from '../../locales/areas/actions';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { serverAnswer } from '../../locales/serverAnswer';

/** One entry or a selection: add, change, void, reverse, duplicate, flag, bulk changes. (F-05, moved from useTransactionActions.) */
/**
 * The time a retried entry was first sent, by operation id. The server compares a retry with the request it
 * already holds for that id; a fresh createdAt would make a lost-reply retry look like a different request (409).
 */
const firstSentAt = new Map<string, string>();

/** Creates single-entry and batch mutation handlers for adding, updating, voiding, reversing, and duplicating transactions. */
export function createEntryActions(ctx: ActionContext, posting: PostingHelpers, rules: RuleActions) {
  const { user, currentWorkspaceId, setTransactions, accounts, setIsSyncing, recordAudit, isPeriodLocked } = ctx;
  const { recordRulePattern, balanceTransactionLines } = posting;
  const { handleAddRule } = rules;

  /**
   * #662: the ledger list's "Reverse transaction" button. A posted entry is never un-posted in place: one typed by
   * hand gets a reversing entry dated today (POST /transactions/:id/reverse), and an entry that belongs to a
   * document (invoice, bill, payment, credit…) is changed through that document, so the document and the books agree.
   */
  const handleVoidTransaction = async (id: string) => {
    const tx = useLedgerStore.getState().transactions.find(t => t.id === id);
    if (!tx) return;
    if (isDocumentEntry(tx)) {
      toast.error(actionsWords.t('entryActions.entryBelongsDocument'), { description: actionsWords.t('entryActions.voidCreditInvoiceBillPayment') });
      return;
    }
    const today = getLocalDateISO();
    if (isPeriodLocked(today, tx)) {
      toast.error(actionsWords.t('entryActions.securityAlertPeriodLockedHistorical'));
      return;
    }
    await handleReverseTransaction(id, today, 'Reversed from the ledger list').catch(() => undefined);
  };

  const handleQuickAdd = async (data: Partial<Transaction>, operationId?: string): Promise<boolean> => {
    if (!user || !currentWorkspaceId) return false;
    
    // Core App Feature: Integrity Enforcement
    try {
      if (data.lines) {
        TruthEngine.validateAccountingIntegrity(data.lines.map((l: TransactionLine) => ({
          amount: l.amountCents,
          type: l.amountCents > 0 ? 'debit' : 'credit' // Simple mapping for validation demo
        })));
      }
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }

    // Core App Feature: Billing and Usage limits
    // QT1 (#1337, PR-017): the quota is this month's manual journals, the figure the server meters (a count of
    // every entry ever, postings included, refused a workspace its first manual journal). Blank drafts are not
    // journal entries yet, so they do not exhaust it either; the server is still the authority.
    const checkQuota = useBillingStore.getState().checkQuota;
    const incrementTransaction = useBillingStore.getState().incrementTransaction;
    const currentWorkspace = useAuthStore.getState().getCurrentWorkspace();
    const transactions = useLedgerStore.getState().transactions;
    const journalsThisMonth = countMonthJournals(transactions || [], new Date());
    if (!checkQuota(currentWorkspace?.plan, journalsThisMonth)) {
      toast.error(actionsWords.t('entryActions.usageLimitReachedPleaseUpgrade'));
      return false;
    }
    
    if (data.date && isPeriodLocked(data.date, data)) {
      toast.error(actionsWords.t('entryActions.historicalFreezeActiveCannotInject'));
      return false;
    }
    
    const processedLines = balanceTransactionLines(data.lines || [], data.totalAmountCents || 0);
    const balancedData = {
      ...data,
      lines: processedLines
    };
    // an entry needs two sides; say so here instead of the server's 'Protocol interrupted … 2 lines required'
    if (processedLines.length < 2) {
      toast.error(actionsWords.t('entryActions.entryHasNoAmountAccounts'));
      return false;
    }

    // Create optimistic ID
    const tempId = operationId || `temp-${crypto.randomUUID().split('-')[0]}`;
    const resolvedCurrency = balancedData.currency || currentWorkspace?.currency || openBooksCurrency();
    const optimisticTx: Transaction = {
      uid: user.uid,
      workspaceId: currentWorkspaceId,
      status: 'completed',
      type: 'actual',
      createdAt: new Date().toISOString(),
      description: 'New Transaction',
      totalAmountCents: 0,
      currency: resolvedCurrency,
      date: getLocalDateISO(),
      ...balancedData,
      // Reuse the exact transaction ID and server idempotency key when a failed/unknown response is retried.
      id: operationId || balancedData.id || tempId,
      lines: balancedData.lines || []
    };

    // Double-Entry Integrity Check
    const balance = optimisticTx.lines?.reduce((sum, l) => sum + (l.amountCents || 0), 0) || 0;
    if (balance !== 0) {
      toast.error(actionsWords.t('entryActions.doubleEntryViolationDebitsCredits'));
      return false;
    }

    // (A block here used to add four made-up tax rates — "Federal 22%", "State 5%"… — to the
    // workspace the first time an entry fell in a new year; they then showed up as tax codes. L-185)

    // Deferred to ledger integrity stream
    setIsSyncing(true);

    let err;
    try {
      const finalTx = {
        ...balancedData,
        id: optimisticTx.id,
        currency: resolvedCurrency,
        totalAmountCents: Math.round(balancedData.totalAmountCents || 0),
        schemaVersion: '1.1',
        uid: user.uid,
        workspaceId: currentWorkspaceId,
        status: 'completed',
        type: 'actual',
        createdAt: operationId ? firstSentAt.get(operationId) ?? new Date().toISOString() : new Date().toISOString()
      };
      if (operationId) firstSentAt.set(operationId, finalTx.createdAt);
      // Let's preserve the optimistic ID
      finalTx.id = optimisticTx.id;
      
      // `x-operation-id` is the idempotency key: a retry of this entry is recorded once, not twice
      // `runWrite`, not `runCommand`: an answer cut off mid-body still means the entry is committed, and
      // reporting that as a failure is what makes a person submit it a second time. A refusal still throws.
      const send = (confirmDuplicate = false) => runWrite<Record<string, unknown>>({
        path: '/api/v1/transactions',
        method: 'POST',
        headers: { 'x-operation-id': finalTx.id },
        body: { transaction: finalTx, ...(confirmDuplicate ? { confirmDuplicate: true } : {}) }
      });
      let answer;
      try {
        answer = await send();
      } catch (error) {
        // F-8: a journal entry that matches an existing one is refused until the person confirms it is really new.
        if (!confirmDuplicateOverride(error)) throw error;
        answer = await send(true);
      }
      // EG-4: a refusal over the budget comes as a 409 that `runCommand` throws with the server's own
      // words; an entry *posted* over it still succeeds and lists budgetWarnings here
      showBudgetWarnings(answer);
      err = null;
    } catch(e) {
      err = e;
    }
    if (!err) {
      if (operationId) firstSentAt.delete(operationId);
      incrementTransaction();
      if (workspaceChangedSince(currentWorkspaceId)) {
        // the reply came after the user opened other books: say where it was saved, not "added" here (PREV-5)
        toast.info(savedInOtherWorkspace(actionsWords.t('entryActions.transaction'), currentWorkspaceId));
        return true;
      }
      // learn categorising rules only from an entry the server saved, in the books it was saved in
      if (optimisticTx.description && optimisticTx.lines && optimisticTx.lines.length > 0) {
        whatEntriesAreFor(useLedgerStore.getState().accounts).lines(optimisticTx).forEach((line) => {
          if (line.accountName && line.accountName !== 'Uncategorized' && line.accountName !== 'Manual Review') {
            const searchDesc = line.description || (optimisticTx.lines.length === 1 ? optimisticTx.description : undefined);
            if (searchDesc) {
              void recordRulePattern(searchDesc, line.accountId || 'unassigned', line.accountName, line.tags, line.dimensions);
            }
          }
        });
      }
      toast.success(actionsWords.t('entryActions.transactionAddedCertified'), {
        duration: UNDO_WINDOW_MS,
        action: {
          label: actionsWords.t('entryActions.undo'),
          onClick: () => handleVoidTransaction(optimisticTx.id)
        }
      });
    } else {
      // Handled by true sync errors
      toast.error(actionsWords.t('entryActions.failedAddTransactionProtocolInterrupted'), { description: errorMessage(err) });
    }
    return !err;
  };

  const handleBulkUpdate = async (ids: string[], updates: TransactionUpdates) => {
    if (!user || !currentWorkspaceId || !ids || ids.length === 0) return;
    
    setIsSyncing(true);
    const loader = toast.loading(actionsWords.t('entryActions.synchronizingUpdates', { count: ids.length }));

    try {
      const oldStates = new Map<string, Transaction>();
      const currentTransactions = useLedgerStore.getState().transactions;
      const updatesMap = new Map<string, TransactionUpdates>();
      const skipped: string[] = [];

      const targetAccount = accounts.find(a => 
        (updates.accountId && a.id === updates.accountId) || 
        (updates.accountName && a.name === updates.accountName)
      );
      // EU-E2: a label value typed for the first time is added to the label once, before the entries change
      if (updates.labels) updates = { ...updates, labels: (await ensureTransactionDimensionNodes({ dimensions: updates.labels })).dimensions || updates.labels };
      const accId = targetAccount?.id || updates.accountId;
      const accName = targetAccount?.name || updates.accountName;
      const projId = updates.project || updates.projectId;

      for (const id of ids) {
        const tx = currentTransactions.find(t => t.id === id);
        if (tx) {
          oldStates.set(id, { ...tx });

          const updateData: TransactionUpdates = {
            updatedAt: new Date().toISOString()
          };

          if (updates.isLocked !== undefined) updateData.isLocked = updates.isLocked;
          if (updates.status !== undefined) updateData.status = updates.status;
          if (updates.category !== undefined) updateData['dimensions.category'] = updates.category;
          if (projId !== undefined) {
            updateData['dimensions.project'] = projId;
            updateData.projectId = projId;
          }

          // Lines: bank/cash lines keep their account; transfers and journal entries are skipped (K-06)
          if (accId !== undefined || accName !== undefined || projId !== undefined) {
            const existingLines = tx.lines && tx.lines.length > 0 ? tx.lines : [];
            if (existingLines.length > 0) {
              const newLines = recategorizeLines(existingLines, accounts, {
                ...(accId !== undefined ? { accountId: accId } : {}),
                ...(accName !== undefined ? { accountName: accName } : {}),
                ...(projId !== undefined ? { project: projId } : {}),
              });
              if (!newLines) { skipped.push(tx.description || id); oldStates.delete(id); continue; }
              updateData.lines = newLines;
            } else if (tx.totalAmountCents) {
              // Balance from scratch if previously unlined
              updateData.lines = balanceTransactionLines([], tx.totalAmountCents);
            }
          }

          // EU-E2: "Set label" on the selection — the entry and its category lines; money in or out of the bank keeps its own
          if (updates.labels && Object.keys(updates.labels).length) {
            const withLabels = (d?: Record<string, string>) => ({ ...(d || {}), ...updates.labels });
            const isBank = (accountId?: string) => {
              const account = accounts.find(a => a.id === accountId);
              return account ? resolveAccountRole(account) === 'cash' : false;
            };
            updateData.dimensions = withLabels(tx.dimensions);
            updateData.lines = (updateData.lines || tx.lines || []).map(l => (isBank(l.accountId) ? l : { ...l, dimensions: withLabels(l.dimensions) }));
          }

          updatesMap.set(id, updateData);
        }
      }

      const updatesPayload: { id: string; data: Partial<Transaction> }[] = [];
      for (const id of ids) {
        const u = updatesMap.get(id);
        if (u) {
          updatesPayload.push({ id, data: u });
        }
      }

      if (updatesPayload.length > 0) {
        await runCommand({
          path: '/api/v1/transactions/batch',
          method: 'POST',
          body: { workspaceId: currentWorkspaceId, updates: updatesPayload }
        });
      }

      // Update local state atomically
      useLedgerStore.setState(state => ({
        transactions: state.transactions.map(t => {
          const u = updatesMap.get(t.id);
          if (!u) return t;
          const merged = { ...t, ...u };
          if (u['dimensions.category'] !== undefined || u['dimensions.project'] !== undefined) {
            merged.dimensions = {
              ...merged.dimensions, // EU-E2: labels set in the same update stay
              ...(u['dimensions.category'] !== undefined ? { category: u['dimensions.category'] } : {}),
              ...(u['dimensions.project'] !== undefined ? { project: u['dimensions.project'] } : {})
            };
          }
          return merged;
        })
      }));
      
      toast.success(updatesMap.size === 1 ? skipped.length ? skipped.length === 1 ? actionsWords.t('entryActions.updated1Transaction1Transfer') : actionsWords.t('entryActions.updated1TransactionTransferJournal', { count: skipped.length }) : actionsWords.t('entryActions.updated1Transaction') : skipped.length ? skipped.length === 1 ? actionsWords.t('entryActions.updatedTransactions1TransferJournal', { count: updatesMap.size }) : actionsWords.t('entryActions.updatedTransactionsTransferJournalEntries', { count: updatesMap.size, count2: skipped.length }) : actionsWords.t('entryActions.updatedTransactions', { count: updatesMap.size }), {
        id: loader,
        // EU-B5: categorise and Set label act at once; the Undo stays up for ten seconds
        duration: UNDO_MS,
        action: {
          label: actionsWords.t('entryActions.undo'),
          onClick: async () => {
            const undoLoader = toast.loading(actionsWords.t('entryActions.revertingBulkUpdates'));
            try {
              const undoPayload: { id: string; data: Partial<Transaction> }[] = [];
              for (const id of ids) {
                const oldState = oldStates.get(id);
                const forward = updatesMap.get(id);
                if (oldState && forward) {
                  // only what the update wrote, back to its old value: the batch route refuses every other key
                  // (identity, date, totals), and a label map the entry did not have goes back to empty
                  const data: Record<string, unknown> = {};
                  for (const key of Object.keys(forward)) {
                    if (key === 'updatedAt') data[key] = new Date().toISOString(); // the undo is a change of its own
                    else if (key.startsWith('dimensions.')) data[key] = oldState.dimensions?.[key.slice('dimensions.'.length)] ?? null;
                    else if (key === 'dimensions') data[key] = oldState.dimensions ?? {};
                    // an entry that had no lines keeps the balanced lines it was given: the route needs two or more
                    else if (key === 'lines') { if ((oldState.lines?.length ?? 0) >= 2) data[key] = oldState.lines; }
                    else data[key] = (oldState as unknown as Record<string, unknown>)[key] ?? null;
                  }
                  undoPayload.push({ id, data: data as Partial<Transaction> });
                }
              }
              if (undoPayload.length > 0) {
                await runWrite({
                  path: '/api/v1/transactions/batch',
                  method: 'POST',
                  body: { workspaceId: currentWorkspaceId, updates: undoPayload }
                });
              }
              // Revert store state
              useLedgerStore.setState(state => ({
                transactions: state.transactions.map(t => oldStates.get(t.id) || t)
              }));
              toast.success(actionsWords.t('entryActions.bulkUpdateReverted'), { id: undoLoader });
            } catch {
              toast.error(actionsWords.t('entryActions.failedRevertBulkUpdate'), { id: undoLoader });
            }
          }
        }
      });
    } catch (error) {
      console.error('Bulk update error:', error);
      const message = errorMessage(error) || actionsWords.t('entryActions.unknownNetworkError');
      toast.error(actionsWords.t('entryActions.couldNotCompleteBulkUpdate'), { 
        id: loader,
        description: actionsWords.t('entryActions.sequenceAborted', { message })
      });
      throw error;
    } finally {
      setIsSyncing(false);
    }
  };

  const handleToggleFlag = async (id: string): Promise<boolean> => {
    const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
    const tx = useLedgerStore.getState().transactions.find(t => t.id === id);
    if (!tx) return false;
    const nextFlagged = !tx.isFlagged;
    try {
      await runCommand({
        path: `/api/v1/transactions/${id}`,
        method: 'PUT',
        body: {
          partialUpdate: { isFlagged: nextFlagged },
          expectedUpdatedAt: tx.updatedAt,
        },
      });
    } catch (error) {
      // Two different outcomes, and the person needs to know which one this is. A *refusal* means the flag
      // did not change, and returning normally here would read as success. An answer cut off mid-body means
      // the server took the change — so the read below completes the work instead of inviting a second click.
      if (!writeWasAccepted(error)) {
        if (!scope.isCurrent()) return false;
        toast.error(commandErrorMessage(error, uiLanguageNow()) || actionsWords.t('entryActions.couldNotUpdateTransactionFlag'));
        return false;
      }
    }
    if (!scope.isCurrent()) return false;
    // The partial-update API does not include the committed row. Read it to
    // obtain both its fields and its version; adopting only updatedAt would
    // allow a subsequent full save to overwrite concurrent edits.
    let authoritative: Transaction | undefined;
    if (useLedgerStore.getState().transactions.find(t => t.id === id)?.updatedAt === tx.updatedAt) {
      const [refresh] = await Promise.allSettled([getDoc(doc(db, 'transactions', id))]);
      if (!scope.isCurrent()) return false;
      if (refresh.status === 'fulfilled') {
        const fresh = refresh.value;
        const record = fresh.data();
        if (fresh.exists() && record?.workspaceId === currentWorkspaceId &&
            typeof record.updatedAt === 'string') {
          authoritative = { ...record, id } as Transaction;
        }
      } else {
        // The save succeeded; realtime can still supply the persisted version.
        console.warn('Unable to refresh flag version after update:', refresh.reason);
      }
    }
    if (!scope.isCurrent()) return false;
    setTransactions(
      useLedgerStore.getState().transactions.map(t => {
        if (t.id !== id) return t;
        // An independent realtime update already supplied the complete row.
        if (t.updatedAt !== tx.updatedAt) return t;
        return authoritative ? { ...t, ...authoritative } : { ...t, isFlagged: nextFlagged };
      }),
    );
    toast.info(tx.isFlagged ? actionsWords.t('entryActions.transactionFlagRemoved') : actionsWords.t('entryActions.transactionFlaggedReview'));
    return true;
  };

  const handleDuplicateTransaction = async (id: string) => {
    const tx = useLedgerStore.getState().transactions.find(t => t.id === id);
    if (!tx) return;

    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      verification: _verification,
      invoiceId: _invoiceId,
      billId: _billId,
      paymentId: _paymentId,
      creditNoteId: _creditNoteId,
      vendorCreditId: _vendorCreditId,
      depositId: _depositId,
      payRunId: _payRunId,
      estimateId: _estimateId,
      expenseId: _expenseId,
      purchaseOrderId: _purchaseOrderId,
      reconciled: _reconciled,
      isReconciled: _isReconciled,
      reconciledAt: _reconciledAt,
      reconciledBankLineId: _reconciledBankLineId,
      isCleared: _isCleared,
      clearedAt: _clearedAt,
      reversalOf: _reversalOf,
      reversalEventId: _reversalEventId,
      deletedAt: _deletedAt,
      voidedAt: _voidedAt,
      voidedReason: _voidedReason,
      metadata: _metadata,
      ...txData
    } = tx as Transaction & Record<string, unknown>;
    // Copy the settled home-currency amounts along with the unchanged journal figures.
    // Removing baseAmountCents would apply FX again and silently change the duplicate.
    const cleanLines = tx.lines?.map(({ id: _lineId, ...line }) => ({ ...line }));
    const ok = await handleQuickAdd({
      ...(txData as Partial<Transaction>),
      ...(cleanLines ? { lines: cleanLines } : {}),
      status: tx.status === 'reconciled' || tx.status === 'void' ? 'completed' : tx.status,
      type: tx.type === 'reversal' ? 'actual' : tx.type,
      description: `${tx.description || 'Transaction'} (Copy)`,
      date: getLocalDateISO(),
    });
    if (ok) toast.success(actionsWords.t('entryActions.transactionDuplicated'));
  };

  /** Optimistically applies transaction edits, registers any new dimension labels, and persists with workspace-scoped rollback on failure. */
  const handleUpdateTransaction = async (id: string, updates: Partial<Transaction>, original?: Transaction): Promise<boolean> => {
    if (!user || !currentWorkspaceId) return false;
    // #107: a reply for this workspace never changes another workspace's list
    const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
    
    const originalTransactions = [...useLedgerStore.getState().transactions];
    const txIndex = originalTransactions.findIndex(t => t.id === id);
    const tx = txIndex === -1 ? original : originalTransactions[txIndex];
    if (!tx || tx.id !== id || tx.workspaceId !== currentWorkspaceId) {
      toast.error(actionsWords.t('entryActions.transactionNoLongerAvailableThese'));
      return false;
    }
    if (updates.date && isPeriodLocked(updates.date, { dimensions: updates.dimensions, lines: updates.lines ?? tx.lines })) {
      toast.error(actionsWords.t('entryActions.periodFreezeActiveModificationBlocked'));
      return false;
    }

    // Double-Entry Integrity Check for updates
    if (updates.lines) {
      const balance = updates.lines.reduce((sum, l) => sum + (l.amountCents || 0), 0) || 0;
      if (balance !== 0) {
        toast.error(actionsWords.t('entryActions.doubleEntryViolationModifiedLines'));
        return false;
      }
    }

    // Optimistic Update
    const updatedVerification = tx.verification ? {
      ...tx.verification,
      status: 'unverified' as const,
      timestamp: new Date().toISOString()
    } : undefined;

    const optimisticUpdatedAt = new Date().toISOString();
    const updatedTx = {
      ...tx,
      ...updates,
      ...(updatedVerification ? { verification: updatedVerification } : {}),
      updatedAt: optimisticUpdatedAt,
    };
    const nextTransactions = [...originalTransactions];
    if (txIndex !== -1) {
      nextTransactions[txIndex] = updatedTx as Transaction;
      setTransactions(nextTransactions);
    }
    setIsSyncing(true);

    try {
      const prevUpdates = updates;
      updates = await ensureTransactionDimensionNodes(updates);
      if (!scope.isCurrent()) return false;
      if (updates !== prevUpdates) {
        const latest = [...useLedgerStore.getState().transactions];
        const idx = latest.findIndex(t => t.id === id);
        if (idx !== -1) {
          latest[idx] = { ...latest[idx], ...updates } as Transaction;
          setTransactions(latest);
        }
      }
      const expectedUpdatedAt = tx.updatedAt;
      const payload = {
        ...tx,
        ...updates,
        ...(updatedVerification ? { verification: updatedVerification } : {}),
        updatedAt: optimisticUpdatedAt
      };
      try {
        await runCommand({
          path: `/api/v1/transactions/${id}`,
          method: 'PUT',
          body: { transaction: payload, expectedUpdatedAt },
        });
      } catch (error) {
        // The server took the save and only the answer was cut off. Rolling the row back would show the old
        // version while the new one is committed, and the stale `updatedAt` makes this person's next save a 409.
        if (!writeWasAccepted(error)) {
          // A conflict is not a failure: someone else saved this entry, and the screen offers to reload theirs.
          // `runCommand` keeps the status and body so that branch can still be told apart.
          const body = (error instanceof ServerCommandError ? error.body : null) as { error?: string; message?: string; currentTransaction?: Transaction } | null;
          const status = error instanceof ServerCommandError ? error.status : 0;
          if (status === 409 || body?.error === 'version_conflict') {
            const err: TransactionConflictError = new Error(serverAnswer(body?.message) || actionsWords.t('entryActions.transactionWasModifiedAnotherUser'));
            err.isConflict = true;
            err.currentTransaction = body?.currentTransaction;
            throw err;
          }
          throw error;
        }
      }
      // The full-update response echoes the request's transaction, including
      // its browser-generated updatedAt, NOT the persisted server timestamp.
      // Read the committed row before publishing the version for another edit/Undo.
      let authoritativeSaved: Transaction | undefined;
      const [refresh] = await Promise.allSettled([getDoc(doc(db, 'transactions', id))]);
      // The server already committed the save. Switching workspaces cancels
      // only the cache refresh, not the successful operation.
      if (!scope.isCurrent()) return true;
      if (refresh.status === 'fulfilled') {
        const fresh = refresh.value;
        const record = fresh.data();
        if (fresh.exists() && record?.workspaceId === currentWorkspaceId &&
            typeof record.updatedAt === 'string') {
          authoritativeSaved = { ...record, id } as Transaction;
        }
      } else {
        // A realtime event may still have supplied the real version.
        console.warn('Unable to refresh transaction after save:', refresh.reason);
      }
      if (!scope.isCurrent()) return true;
      setTransactions(
        useLedgerStore.getState().transactions.map(t => {
          if (t.id !== id || t.updatedAt !== optimisticUpdatedAt) return t;
          // Adopt the entire authoritative row with its version. In particular,
          // never attach a newer server version to an older optimistic payload.
          return authoritativeSaved ? { ...t, ...authoritativeSaved } : { ...t, updatedAt: tx.updatedAt };
        }),
      );
    } catch(e) {
      if (!scope.isCurrent()) return false;
      if (isConflictError(e)) {
        toast.error(actionsWords.t('entryActions.versionConflictTransactionModifiedAnother'), {
          description: actionsWords.t('entryActions.yourChangesWereNotSaved')
        });
        if (e.currentTransaction) {
          const currentTxs = [...useLedgerStore.getState().transactions];
          const idx = currentTxs.findIndex(t => t.id === id);
          if (idx !== -1) {
            currentTxs[idx] = e.currentTransaction;
            setTransactions(currentTxs);
          }
          return false;
        }
      } else {
        const message = errorMessage(e) || actionsWords.t('entryActions.unknownNetworkError');
        toast.error(actionsWords.t('entryActions.couldNotSaveYourChanges'), {
          description: actionsWords.t('entryActions.pleaseTryAgain', { message })
        });
      }
      // roll back only this entry, in the list as it is now (other changes made meanwhile stay)
      setTransactions(useLedgerStore.getState().transactions.map(t => (t.id === id ? tx : t)));
      return false;
    }
    if (!scope.isCurrent()) return true;

    await recordAudit('UPDATE_TRANSACTION', 'transaction', id, updates);
      
      toast.success(actionsWords.t('entryActions.transactionUpdated'), {
        action: {
          label: actionsWords.t('entryActions.undo'),
          onClick: () => {
            const { updatedAt: _staleUpdatedAt, ...undoSnapshot } = tx;
            void handleUpdateTransaction(id, undoSnapshot);
          }
        }
      });

      // --- Persistent Rule Learning ---
      // If user manually updated the category, check if we should suggest a permanent rule
      if (updates.lines && Array.isArray(updates.lines) && updates.lines.length > 0) {
        const { autoRules, accounts: chart } = useLedgerStore.getState();
        // the account the entry was for; one that was for several, or a transfer, makes no rule
        const mainLine = categoryLine({ lines: updates.lines }, chart);
        const description = tx.description;
        
        // Push to autonomous cache for immediate "soft" learning across all lines
        whatEntriesAreFor(chart).lines({ lines: updates.lines }).forEach((line) => {
          if (line.accountName && line.accountName !== 'Uncategorized' && line.accountName !== 'Manual Review') {
            const searchDesc = line.description || (updates.lines?.length === 1 ? description : undefined);
            if (searchDesc && line.accountId) {
              void recordRulePattern(searchDesc, line.accountId, line.accountName, line.tags, line.dimensions);
            }
          }
        });
        
        const existingRule = Array.isArray(autoRules) ? autoRules.find(r => 
          r.condition.descriptionContains?.toLowerCase() === (description || '').toLowerCase() ||
          r.condition.vendor?.toLowerCase() === (description || '').toLowerCase()
        ) : null;

        if (!existingRule && mainLine?.accountName && mainLine.accountName !== 'Uncategorized') {
          toast(actionsWords.t('entryActions.patternDetected'), {
            description: actionsWords.t('entryActions.shouldIAlwaysCategorizeAs', { description, accountName: mainLine.accountName }),
            action: {
              label: actionsWords.t('entryActions.createRule'),
              onClick: () => handleAddRule({
                condition: { descriptionContains: description },
                action: { 
                  targetNodeId: mainLine.accountId,
                  targetCategory: mainLine.accountName
                },
                confidence: 1.0,
                isHardened: true
              })
            }
          });
        }
      }
      // -------------------------------
      return true;
  };

  const handleReverseTransaction = async (
    id: string,
    reversalDate: string,
    reason: string,
    replacement?: Partial<Transaction>
  ) => {
    if (!user || !currentWorkspaceId) return null;
    const loader = toast.loading(actionsWords.t('entryActions.executingReverseCorrect'));
    try {
      // A reversal that went through and lost only its answer must not be reported as failed: the person would
      // try again and reverse the same entry twice. `{}` means "committed, nothing to show" — the list reloads.
      const data = await runWrite<{ reversal?: Transaction; replacement?: Transaction }>({
        path: `/api/v1/transactions/${id}/reverse`,
        method: 'POST',
        body: {
          reversalDate,
          reason,
          replacement,
          workspaceId: currentWorkspaceId
        }
      });
      const store = useLedgerStore.getState();
      const currentTxs = store.transactions;
      const updatedTxs = currentTxs.map(t => t.id === id ? { ...t, reversalEventId: data.reversal?.id || 'reversed' } : t);

      const toAdd: Transaction[] = [];
      if (data.reversal) toAdd.push(data.reversal);
      if (data.replacement) toAdd.push(data.replacement);

      store.setTransactions([...toAdd, ...updatedTxs]);

      await recordAudit('TRANSACTION_REVERSED', 'transaction', id, {
        reversalId: data.reversal?.id,
        replacementId: data.replacement?.id,
        reason
      });

      toast.success(replacement ? actionsWords.t('entryActions.transactionReversedCorrectedSuccessfully') : actionsWords.t('entryActions.transactionReversedSuccessfully'), { id: loader });
      return data;
    } catch (err) {
      toast.error(errorMessage(err) || actionsWords.t('entryActions.failedReverseTransaction'), { id: loader });
      throw err;
    }
  };

  return { handleVoidTransaction, handleQuickAdd, handleBulkUpdate, handleToggleFlag, handleDuplicateTransaction, handleUpdateTransaction, handleReverseTransaction };
}

export type EntryActions = ReturnType<typeof createEntryActions>;
