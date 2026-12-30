import { waitsForBankLine } from '../domain/bankAgreement';
import { runCommand } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { isPostable, lineAmount } from '../../../lib/txFilters';
import { collection, doc } from '../../../lib/db/firestore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { db } from '../../../firebase';
import { Transaction, BankStatementLine } from '../../../types';
import { toast } from 'sonner';
import { parseLocalDate } from '../../../lib/utils';
import { findGlobalOptimalMatch, MinHash, jaroWinklerSimilarity } from '../../../lib/algorithms';
import { handleFirestoreError, OperationType } from '../../../lib/firebaseUtils';
import type { ActionContext, ReconcileOperation } from '../../../hooks/transactionActions/shared';
import { errorMessage } from '../../../hooks/transactionActions/shared';
import type { PostingHelpers } from '../../../hooks/transactionActions/postingHelpers';
import { reconcileCreateDefaults, type ReconcileCreateChoice } from '../domain/bankRules';
import { actionsWords } from '../../../locales/areas/actions';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

/** Bank reconciliation: match, ignore, create from a bank line, undo, automatic matching. (F-05, moved from useTransactionActions.) */
export function createReconcileActions(ctx: ActionContext, posting: PostingHelpers) {
  const { user, currentWorkspaceId, accounts, setIsSyncing } = ctx;
  const { balanceTransactionLines } = posting;

  /**
   * Every action in this file posts to the same route, with the same address and token. One helper
   * names it once, so five copies of the header and of the error read are gone.
   */
  const postReconcile = (operations: unknown[]) =>
    runCommand({ path: '/api/v1/transactions/reconcile', method: 'POST', body: { workspaceId: currentWorkspaceId, operations } });

  /** True when the line, or the entry it is tied to, is inside a finished statement of its account. */
  const inReconciledPeriod = (line: BankStatementLine | undefined, transactionId?: string) => {
    const state = useLedgerStore.getState();
    const lineDay = String(line?.date || '').slice(0, 10);
    return (state.reconciliations ?? []).some(r => {
      const listed = (r as { reconciledTransactionIds?: string[] }).reconciledTransactionIds ?? r.reconciledTransactions ?? [];
      return r.status === 'completed' && (
        (!!transactionId && listed.includes(transactionId))
        || (!!line?.accountId && r.accountId === line.accountId && !!r.statementDate && !!lineDay && lineDay <= String(r.statementDate).slice(0, 10))
      );
    });
  };
  const confirmedReconciledChange = () => window.confirm(actionsWords.t('reconcileActions.undoReconciledPeriod'));

  /**
   * Match a bank line to one ledger entry. `alsoTransactionIds` clears the entries shown with it
   * as one item (a posting and its reversal) in the same request, so one press clears both.
   */
  const handleReconcileMatch = async (bankLineId: string, transactionId: string, alsoTransactionIds: string[] = []) => {
    const state = useLedgerStore.getState();
    const line = (state.bankLines ?? []).find(l => l.id === bankLineId);
    const also = [...new Set(alsoTransactionIds.filter(id => id && id !== transactionId))];
    if ((inReconciledPeriod(line, transactionId) || also.some(id => inReconciledPeriod(line, id))) && !confirmedReconciledChange()) return;
    setIsSyncing(true);
    try {
      await postReconcile([
        { type: 'updateBankLine', id: bankLineId, data: { status: 'matched', matchedTransactionId: transactionId, ...(also.length ? { matchedCompanionTransactionIds: also } : {}) } },
        { type: 'updateTransaction', id: transactionId, data: { status: 'reconciled' } },
        ...also.map(id => ({ type: 'updateTransaction' as const, id, data: { status: 'reconciled' } })),
      ]);
      toast.success(actionsWords.t('reconcileActions.matchSaved'));
    } catch (error) {
      toast.error(actionsWords.t('reconcileActions.couldNotSaveMatch', { errorMessage: errorMessage(error) || actionsWords.t('integrityActions.networkError') }));
    } finally {
      setIsSyncing(false);
    }
  };

  const handleReconcileIgnore = async (bankLineId: string) => {
    if (!user || !currentWorkspaceId) return;
    setIsSyncing(true);
    try {
      await postReconcile([{ type: 'updateBankLine', id: bankLineId, data: { status: 'ignored' } }]);
      toast.info(actionsWords.t('reconcileActions.itemIgnored'));
    } catch (error) {
      toast.error(actionsWords.t('reconcileActions.actionFailed', { errorMessage: errorMessage(error) || actionsWords.t('integrityActions.networkError') }));
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * Create an entry from a bank line. EG-9: the bank rules' suggestion stored on the line (account,
   * contact, labels) is the starting point; `choice` is what the person kept or changed on screen.
   */
  const handleReconcileCreate = async (bankLine: BankStatementLine, choice: ReconcileCreateChoice = {}) => {
    if (!user || !currentWorkspaceId) return;
    setIsSyncing(true);
    try {
      const txId = doc(collection(db, 'transactions')).id;
      const prefill = reconcileCreateDefaults(bankLine, accounts);
      // what the person sent wins, also a field they cleared; the account falls back to the pre-filled one
      const chosen: ReconcileCreateChoice = { ...prefill, ...choice, accountId: choice.accountId || prefill.accountId };
      const target = accounts.find(a => a.id === chosen.accountId);
      if (!target) throw new Error(actionsWords.t('reconcileActions.noExpenseAccountAvailableNew'));
      const tags = chosen.tags && chosen.tags.length ? chosen.tags : undefined;
      const dimensions = chosen.dimensions && Object.keys(chosen.dimensions).length ? chosen.dimensions : undefined;

      // #891 (Codex on #972): the bank leg moves the way the statement line does (a withdrawal credits
      // the bank, negative), and the category takes the other side (a withdrawal debits the expense)
      // the balancing line goes to the bank line's own account, never the first cash account (CodeRabbit on #439)
      const bankAccount = bankLine.accountId
        ? accounts.find(a => a.id === bankLine.accountId && resolveAccountRole(a) === 'cash')
        : undefined;
      if (bankLine.accountId && !bankAccount) throw new Error(actionsWords.t('reconcileActions.bankLinesAccountNotAvailable'));
      // a Plaid line from an account not tied to a ledger account: which bank it cleared is not known (Codex on #439)
      if (bankLine.source === 'plaid' && !bankLine.accountId) throw new Error(actionsWords.t('reconcileActions.chooseBankAccountLineFirst'));
      const rawLines: Array<Record<string, unknown> & { accountId: string; amountCents: number }> = [{ accountId: target.id, accountName: target.name || 'General Expense', amountCents: -bankLine.amountCents, ...(tags ? { tags } : {}), ...(dimensions ? { dimensions } : {}) }];
      if (bankAccount && bankLine.amountCents !== 0) {
        rawLines.push({ accountId: bankAccount.id, accountName: bankAccount.name, amountCents: bankLine.amountCents, description: 'Bank Settlement' });
      }
      const balancedLines = balanceTransactionLines(rawLines as never, -bankLine.amountCents);
      const ruleIds = bankLine.suggestion?.ruleIds;
      // MA12: the trust flags the practice metrics read are stamped at the moment of posting from a
      // suggestion — what the rules suggested, and whether the person kept it
      const suggestedAccountId = bankLine.suggestion?.accountId;
      const accountOverridden = Boolean(suggestedAccountId) && suggestedAccountId !== chosen.accountId;
      const metadata = {
        ...(chosen.contactId ? { contactId: chosen.contactId, ...(chosen.contactKind ? { contactKind: chosen.contactKind } : {}) } : {}),
        ...(ruleIds?.length ? { suggestedByRules: ruleIds } : {}),
        ...(suggestedAccountId ? { suggestedAccountId } : {}),
        ...(accountOverridden ? { editedByHuman: true } : {}),
      };

      const txData = {
        id: txId,
        uid: user.uid,
        workspaceId: currentWorkspaceId,
        date: bankLine.date,
        description: bankLine.description,
        totalAmountCents: Math.abs(bankLine.amountCents),
        // the entry is in the line's currency, else the books' (the server's default is USD) (CodeRabbit on #439)
        currency: (bankLine as { currency?: string }).currency
          || (useAuthStore.getState().workspaces.find(w => w.id === currentWorkspaceId) as { currency?: string } | undefined)?.currency || openBooksCurrency(),
        status: 'reconciled',
        type: 'actual',
        createdAt: new Date().toISOString(),
        lines: balancedLines,
        ...(tags ? { tags } : {}),
        ...(chosen.contactName ? { payee: chosen.contactName } : {}),
        ...(Object.keys(metadata).length ? { metadata } : {}),
      };

      await postReconcile([
        { type: 'createTransaction', id: txId, data: txData },
        {
          type: 'updateBankLine', id: bankLine.id,
          // MA12: the line records how its suggestion was taken — accepted as given, or changed by hand
          data: {
            status: 'matched', matchedTransactionId: txId,
            ...(suggestedAccountId ? (accountOverridden ? { humanEdited: true } : { acceptedUnchanged: true }) : {}),
          },
        },
      ]);
      toast.success(actionsWords.t('reconcileActions.entryCreatedMatched'));
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'bankLines/create');
      toast.error(actionsWords.t('reconcileActions.couldNotCreateEntry', { errorMessage: errorMessage(error) || actionsWords.t('integrityActions.networkError') }));
    } finally {
      setIsSyncing(false);
    }
  };

  const handleReconcileUndo = async (bankLineId: string, transactionId?: string) => {
    const state = useLedgerStore.getState();
    const line = (state.bankLines ?? []).find(l => l.id === bankLineId);
    // A line whose period was already reconciled is not changed until the person confirms the warning.
    const reconciled = inReconciledPeriod(line, transactionId);
    if (reconciled && !confirmedReconciledChange()) return;

    setIsSyncing(true);
    try {
      // A payment created from this line is voided with its match, so its invoice or bill is open again exactly.
      // Its own date is sent, not left to today: a locked month is refused and nothing changes, as in reconciliation.
      const paymentId = !reconciled ? line?.matchedPaymentId : undefined;
      // SF-40: a payment inside a bank deposit is only unlinked here; undo its deposit first. Use the
      // payment's deposit link, not the server's words, which are translated.
      const paymentInDeposit = Boolean(paymentId && state.payments?.find(p => p.id === paymentId)?.depositTransactionId);
      if (paymentId && !paymentInDeposit) {
        const paymentDate = String(line?.date || '').slice(0, 10);
        const result = await runNamedCommand<{ replayed?: boolean }>('payment.void', {
          paymentId, ...(paymentDate ? { date: paymentDate } : {}), reason: 'Bank line match undone',
        }, { workspaceId: currentWorkspaceId || undefined });
        // A payment already void (returned by the bank, or voided on another day) is not voided again:
        // its line is unlinked below without reversing anything more.
        if (!result?.replayed) {
          toast.success(actionsWords.t('reconcileActions.matchUndoneLineBackReview'));
          return;
        }
      }
      // The entries shown with the matched one (a pairing and its reversal) were marked reconciled with
      // it, so undo releases them too. They are kept on the bank line with the match.
      const storedCompanions = (line as { matchedCompanionTransactionIds?: unknown } | undefined)?.matchedCompanionTransactionIds;
      const companionIds = Array.isArray(storedCompanions)
        ? storedCompanions.filter((id): id is string => typeof id === 'string' && Boolean(id) && id !== transactionId)
        : [];
      const operations: ReconcileOperation[] = [{ type: 'updateBankLine', id: bankLineId, data: { status: 'pending', matchedTransactionId: null, ...(companionIds.length ? { matchedCompanionTransactionIds: null } : {}) } }];
      if (transactionId) {
         operations.push({ type: 'updateTransaction', id: transactionId, data: { status: 'completed' } });
      }
      for (const id of companionIds) {
        operations.push({ type: 'updateTransaction', id, data: { status: 'completed' } });
      }
      await postReconcile(operations);
      toast.success(actionsWords.t('reconcileActions.matchUndoneLineBackReview'));
    } catch (error) {
      toast.error(actionsWords.t('reconcileActions.actionFailed', { errorMessage: errorMessage(error) || actionsWords.t('reconcileActions.failedUndoMatch') }));
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * Matches pending bank lines to open entries with confident scores. It works on the lines and
   * entries shown on the screen (the account filter applies); without them, on everything loaded.
   * It used to reload both from the database filtered to the signed-in person's own records, so
   * lines imported by the server or a teammate were never matched (L-175).
   */
  const handleAutoReconcile = async (scope?: { bankLines: BankStatementLine[]; transactions: Transaction[]; alsoIdsByEntry?: Map<string, string[]> }) => {
    if (!user || !currentWorkspaceId) return;
    setIsSyncing(true);
    const loader = toast.loading(actionsWords.t('reconcileActions.autoMatching'));
    
    try {
      const loaded = useLedgerStore.getState();
      // a line in another currency waits for a person: its amount is not in the books' currency (AF-001)
      const home = (useAuthStore.getState().workspaces.find(w => w.id === currentWorkspaceId) as { currency?: string } | undefined)?.currency || openBooksCurrency();
      const bankLines = (scope?.bankLines ?? loaded.bankLines ?? []).filter(l => l.status === 'pending'
        && (!(l as { currency?: string }).currency || String((l as { currency?: string }).currency).toUpperCase() === home.toUpperCase())
        // a Plaid line from an account not tied to a ledger account has no bank to match against (CodeRabbit on #439)
        && !((l as { source?: string }).source === 'plaid' && !l.accountId));
      const waits = waitsForBankLine(loaded.bankLines ?? [], new Set(accounts.filter(a => resolveAccountRole(a) === 'cash').map(a => a.id)), loaded.reconciliations ?? []);
      const postableTransactions = (scope?.transactions ?? loaded.transactions ?? [])
        .filter(t => t.status !== 'void' && isPostable(t) && waits(t));
      
      const minHash = new MinHash(64, user?.uid);
      let matchCount = 0;

      // Pre-calculate signatures on the exact postable array so signature indices stay aligned
      const txSignatures = postableTransactions.map(tx => ({
        id: tx.id,
        sig: minHash.createSignature(`${tx.description} ${tx.totalAmountCents}`)
      }));

      // 1. Calculate Score Matrix for all possible pairs
      const sourceItems = bankLines.map(bl => {
        const scoreMap = new Map<string, number>();
        const blSig = minHash.createSignature(`${bl.description} ${bl.amountCents}`);
        const blDescClean = (bl.description || '').toLowerCase().replace(/[^a-z0-9 \u0590-\u05FF]/g, '').trim();
        
        postableTransactions.forEach((tx, idx) => {
          // Check sign direction:
          const cashLines = tx.lines?.filter(l => {
            const acc = accounts.find(a => a.id === l.accountId);
            return acc && resolveAccountRole(acc) === 'cash';
          }) || [];
          // #891 (Codex on #972): only a cash movement in the line's direction is a candidate. A line in a
          // named account uses that account's leg; a line with no account qualifies through any one cash
          // account (a transfer between two banks nets to zero overall but moves money in each). An entry
          // with no cash leg (a bill accrual) is never a candidate; the server refuses those matches too.
          const legs = new Map<string, number>();
          // compared in the books' currency, which is what the bank line is in (a JPY entry converts by its minor units)
          for (const l of cashLines) legs.set(l.accountId, (legs.get(l.accountId) || 0) + lineAmount(l, tx, home));
          const sameWay = (leg: number) => leg !== 0 && Math.sign(leg) === Math.sign(bl.amountCents);
          const qualifying = bl.accountId ? [legs.get(bl.accountId) || 0].filter(sameWay) : [...legs.values()].filter(sameWay);
          if (qualifying.length === 0) return;
          const cashDelta = qualifying[0];

          let score = 0;
          
          // Amount Match (respecting ISO-4217 minor-unit exponents and split/fee-netted cash lines).
          // BR-04: only the cash leg that really moved in this bank can match the line — the journal's
          // header total is not the bank movement (a split entry's total can clear $100 at the bank
          // while only $20 of it moved there), so it is never an amount match.
          const expectedBankAbs = Math.abs(cashDelta);
          if (Math.abs(bl.amountCents) === expectedBankAbs) {
            score += 65;
          }

          // Date Proximity
          const bDate = parseLocalDate(bl.date).getTime();
          const tDate = parseLocalDate(tx.date).getTime();
          const dayDiff = Math.abs(bDate - tDate) / (1000 * 60 * 60 * 24);
          if (dayDiff <= 7) score += (7 - dayDiff) * 3;

          // Description Similarity (Hybrid: MinHash + Jaro-Winkler)
          const txDescClean = (tx.description || '').toLowerCase().replace(/[^a-z0-9 \u0590-\u05FF]/g, '').trim();
          const similarityMinHash = minHash.compare(blSig, txSignatures[idx].sig);
          const similarityJW = jaroWinklerSimilarity(blDescClean, txDescClean, user?.uid);
          
          const combinedSimilarity = (similarityMinHash * 0.3) + (similarityJW * 0.7);
          
          if (combinedSimilarity > 0.3) {
             score += combinedSimilarity * 45;
          }

          // Require a minimum combined similarity threshold (0.35) or higher score to prevent false amount-only matches
          if (score >= 75 && (combinedSimilarity >= 0.35 || dayDiff <= 2)) {
            scoreMap.set(tx.id, score);
          }
        });

        return { id: bl.id, scoreMap };
      });

      // 2. Resolve via Global Optimum Algorithm
      const relevantTargets = new Set<string>();
      sourceItems.forEach(item => {
        for (const key of item.scoreMap.keys()) relevantTargets.add(key);
      });
      const targetIds = Array.from(relevantTargets);
      
      const optimalMatches = findGlobalOptimalMatch(sourceItems, targetIds);
      const batchReconcile: ReconcileOperation[] = [];

      // 3. Apply Matches
      optimalMatches.forEach((txId, blId) => {
        const also = (scope?.alsoIdsByEntry?.get(txId) ?? []).filter(id => id && id !== txId);
        batchReconcile.push(
          { type: 'updateBankLine', id: blId, data: { status: 'matched', matchedTransactionId: txId, ...(also.length ? { matchedCompanionTransactionIds: also } : {}) } },
          { type: 'updateTransaction', id: txId, data: { status: 'reconciled' } },
          ...also.map(id => ({ type: 'updateTransaction' as const, id, data: { status: 'reconciled' as const } }))
        );
        matchCount++;
      });

      if (batchReconcile.length > 0) {
         await postReconcile(batchReconcile);
      }

      if (matchCount > 0) {
        toast.success(actionsWords.t('reconcileActions.automaticMatchingCompleteMatchesApplied', { matchCount }), { id: loader });
      } else {
        toast.info(actionsWords.t('reconcileActions.noConfidentMatchesFound'), { id: loader });
      }
    } catch (error) {
      toast.error(actionsWords.t('reconcileActions.couldNotFinishAutomaticMatching', { errorMessage: errorMessage(error) || actionsWords.t('reconcileActions.errorOccurred') }), { id: loader });
    } finally {
      setIsSyncing(false);
    }
  };

  return { handleReconcileMatch, handleReconcileIgnore, handleReconcileCreate, handleReconcileUndo, handleAutoReconcile };
}

export type ReconcileActions = ReturnType<typeof createReconcileActions>;
