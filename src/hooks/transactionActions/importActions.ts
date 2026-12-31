import { purchaseTaxClaimable } from '../../lib/tax/purchaseTax';
import { keepCompany, validateReceiptPayload, mapReceiptToCoordinates, receiptInOtherCurrency, receiptInOwnUnits } from '../../lib/receiptIngestion';
import { collection, doc } from '../../lib/db/firestore';
import { db } from '../../firebase';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { MatchingEngine } from '../../lib/MatchingEngine';
import { worldAxisIdOf } from '../../lib/periodLock';
import { Transaction, ChartAccount } from '../../types';
import { toast } from 'sonner';
import { aiService } from '../../services/aiService';
import { DoubleEntryAuditor } from '../../services/auditor';
import { getLocalDateISO } from '../../lib/utils';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { savedInOtherWorkspace, workspaceChangedSince } from '../../lib/saveWorkspace';
import type { ActionContext, ImportedTransaction, ImportedBankLine } from './shared';
import type { PostingHelpers } from './postingHelpers';
import type { EntryActions } from './entryActions';
import { runCommand } from '../../lib/runCommand';
import { actionsWords } from '../../locales/areas/actions';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** Bringing entries in: statement/file import and receipt reading. (F-05, moved from useTransactionActions.) */
export function createImportActions(ctx: ActionContext, posting: PostingHelpers, entries: EntryActions) {
  const { user, currentWorkspaceId, getCurrentWorkspace, setTransactions, accounts, matchingThreshold, dimensionNodes, userKey, setIsSyncing, generateFileHash, isPeriodLocked } = ctx;
  const { recordRulePattern, balanceTransactionLines } = posting;
  const { handleQuickAdd, handleUpdateTransaction } = entries;

  /** Resolves `true` only when the server stored the import (#110: the review stays open otherwise). */
  const handleImportTransactions = async (newTransactions: ImportedTransaction[]): Promise<boolean> => {
    if (!user || !currentWorkspaceId) return false;

    const existingTransactions = useLedgerStore.getState().transactions;
    // Fast deduplication via hash and date
    const existingIds = new Set<string | undefined>(existingTransactions.map(t => t.bankTransactionId || t.id));
    const alreadyInBook = (tx: ImportedTransaction) => existingIds.has(tx.bankTransactionId) || existingIds.has(tx.id);
    // PREV-6 (OPEN-1017): rows dated on or before the lock date are left out of the import (the confirmed
    // default), and rows already in the book are never re-sent — the success message counts both as left
    // out instead of claiming every row of the file was imported
    const duplicateRows = newTransactions.filter(alreadyInBook).length;
    const lockedRows = newTransactions.filter(tx => !alreadyInBook(tx) && isPeriodLocked(tx.date, tx)).length;

    setIsSyncing(true);
    const loader = toast.loading(actionsWords.t('importActions.synchronizingTransactions', { count: newTransactions.length }));

    try {
      const txsToMatch = newTransactions.filter(tx => !alreadyInBook(tx) && !isPeriodLocked(tx.date, tx));

      const accountsByName = new Map<string, ChartAccount>();
      const accountsById = new Map<string, ChartAccount>();
      accounts.forEach(a => {
        accountsByName.set(a.name, a);
        accountsById.set(a.id, a);
      });

      const processedTxs: Transaction[] = [];
      const bankLineRecords: ImportedBankLine[] = [];
      // PREV-5: learned only once the server stored the import (a refused import taught the rules anyway)
      const toLearn: Array<Parameters<typeof recordRulePattern>> = [];

      txsToMatch.forEach(tx => {
        // EG-9: a line with no account chosen is no longer posted to a default expense account
        const lines = tx.lines && tx.lines.length > 0 ? tx.lines : [];

        const isPreCategorized = lines.length > 0 && 
          Boolean(lines[0].accountId) &&
          lines[0].accountId !== 'uncategorized' && 
          lines[0].accountId !== 'unassigned' &&
          lines[0].accountName !== 'Uncategorized' && 
          lines[0].accountName !== 'Manual Review';

        // EG-9: a line the person did not categorise in the review is sent as a pending bank line.
        // The server runs the bank rules on it (src/areas/banking/domain/bankRules.ts) and stores what they suggest;
        // nothing is posted until a person accepts the suggestion.
        const balancedLines = isPreCategorized ? balanceTransactionLines(lines, tx.amountCents || 0) : [];
        const isResolvedCategory = isPreCategorized;

        // 1. ALWAYS inject into the BankLines validation layer
        const bankLineRef = doc(collection(db, 'bankLines'));
        const bankLineRecord: ImportedBankLine = {
          id: bankLineRef.id,
          workspaceId: currentWorkspaceId,
          uid: user.uid,
          date: tx.date,
          description: tx.description,
          amountCents: tx.amountCents || 0,
          ...(typeof tx.reference === 'string' && tx.reference.trim() ? { reference: tx.reference.trim() } : {}),
          // OPEN-148 (BL1b): an AI categorisation is saved as a draft, which cannot clear the bank yet: the line
          // stays pending with the draft as its suggestion until a person reconciles it (the server enforces this too)
          status: isResolvedCategory && !tx.isAI ? 'matched' : 'pending',
          matchedTransactionId: null as string | null,
          // EG-9: the statement's fingerprint; the server keeps one bank line per fingerprint
          ...(tx.importIdentity ? { importIdentity: tx.importIdentity } : {}),
          ...(tx.bankAccountId ? { accountId: tx.bankAccountId } : {}),
          ...(tx.importFile ? { importFile: tx.importFile } : {}),
          ...(tx.importRow !== undefined ? { importRow: tx.importRow } : {}),
          createdAt: new Date().toISOString()
        };

        // 2. ONLY synthesize actual atomic transaction if category was resolved
        if (isResolvedCategory) {
          const newTxId = doc(collection(db, 'transactions')).id;
          // Provenance belongs on the bank line, not on a synthesized ledger entry.
          const { importFile: _file, importRow: _row, bankAccountId: _bank, ...entry } = tx;
          const txDraft = {
            ...entry,
            id: newTxId,
            lines: balancedLines,
            uid: user.uid,
            workspaceId: currentWorkspaceId,
            status: tx.isAI ? 'draft' : 'pending',
            type: 'actual',
            createdAt: new Date().toISOString()
          } as Transaction;

          // Resolution check: If accountName was provided, resolve its ID FIRST
          if (txDraft.lines && txDraft.lines.length > 0) {
            txDraft.lines = txDraft.lines.map((line) => {
              if (line.accountName && line.accountId === 'uncategorized') {
                const resolved = accountsByName.get(line.accountName);
                if (resolved) {
                  return { ...line, accountId: resolved.id };
                }
              }
              if (line.accountId && line.accountId !== "uncategorized" && !accountsById.has(line.accountId)) {
                return { ...line, accountId: "uncategorized", accountName: "Manual Review" };
              }
              return line;
            });
          }

          const finalTx = {
            ...txDraft,
            verification: {
              status: 'verified' as const,
              verifiedAt: new Date().toISOString(),
              method: 'manual' as const,
              hash: DoubleEntryAuditor.computeHash(txDraft),
              timestamp: new Date().toISOString()
            }
          };
          
          bankLineRecord.matchedTransactionId = newTxId;
          processedTxs.push(finalTx);

          // LEARN: Record as a seen pattern for every line item
          if (finalTx.lines && finalTx.lines.length > 0) {
            finalTx.lines.forEach((line) => {
              if (line.accountName && line.accountName !== 'Uncategorized' && line.accountName !== 'Manual Review') {
                const searchDesc = line.description || (finalTx.lines.length === 1 ? finalTx.description : undefined);
                if (searchDesc) {
                  toLearn.push([searchDesc, line.accountId || 'uncategorized', line.accountName, line.tags, line.dimensions]);
                }
              }
            });
          }
        }
        
        bankLineRecords.push(bankLineRecord);
      });

      // Bank lines and their ledger entries go to the server together (one database transaction;
      // the browser isn't allowed to write bank lines itself)
      let skipped = 0;
      let skippedLines: Array<{ date?: string; description?: string; amountCents?: number }> = [];
      let storedTxs = processedTxs;
      if (processedTxs.length > 0 || bankLineRecords.length > 0) {
        const answer = await runCommand<{ skippedDuplicates?: number; duplicateLines?: Array<{ date?: string; description?: string; amountCents?: number }>; transactions?: Array<{ id?: string }> }>({
          path: '/api/v1/transactions/bulk',
          method: 'POST',
          body: {
            workspaceId: currentWorkspaceId,
            transactions: processedTxs,
            bankLines: bankLineRecords.map(({ id, date, description, amountCents, reference, status, matchedTransactionId, accountId, importIdentity, importFile, importRow }) => ({ id, date, description, amountCents, ...(reference ? { reference } : {}), status, matchedTransactionId, ...(accountId ? { accountId } : {}), ...(importIdentity ? { importIdentity } : {}), ...(importFile ? { importFile } : {}), ...(importRow !== undefined ? { importRow } : {}) }))
          }
        }) ?? {};

        // EG-9: lines of the statement already imported are skipped by the server, with their entries
        skipped = Number(answer.skippedDuplicates) || 0;
        skippedLines = Array.isArray(answer.duplicateLines) ? answer.duplicateLines : [];
        const saved = answer.transactions;
        if (skipped > 0 && Array.isArray(saved)) {
          const written = new Set(saved.map(t => t.id));
          storedTxs = processedTxs.filter(t => written.has(t.id));
        }
      }

      toLearn.forEach(args => { void recordRulePattern(...args); });
      // PREV-5: another workspace was opened while the import was on its way: its entries stay out
      // of that workspace's list, and the message says where they went
      const imported = newTransactions.length - duplicateRows - lockedRows - skipped;
      if (workspaceChangedSince(currentWorkspaceId)) {
        toast.info(savedInOtherWorkspace(actionsWords.t('importActions.importTransactions', { imported }), currentWorkspaceId), { id: loader });
        return true;
      }
      const current = useLedgerStore.getState().transactions;
      setTransactions([...storedTxs, ...current]);
      const leftOut: string[] = [];
      if (duplicateRows + skipped > 0) leftOut.push(actionsWords.t('importActions.alreadyImported', { count: duplicateRows + skipped }));
      if (lockedRows > 0) leftOut.push(actionsWords.t('importActions.lockedMonthLeftOut', { count: lockedRows }));
      toast.success(actionsWords.t('importActions.importedTransactions', { imported, value: leftOut.length ? ` (${leftOut.join(', ')})` : '' }), { id: loader });
      if (skipped > 0) {
        const named = skippedLines.length > 0 ? skippedLines : bankLineRecords.slice(0, skipped);
        const lines = named.slice(0, 5).map(line => [line.date, line.description].filter(Boolean).join(' · ')).join('; ');
        if (lines) {
          const warning = `${actionsWords.t('importActions.alreadyImported', { count: skipped })}: ${lines}${skipped > 5 ? ` (+${skipped - 5})` : ''}`;
          toast.warning(warning);
        }
      }
      return true;
    } catch (error) {
      // PREV-5: handleFirestoreError rethrows, so this message never showed and the import rejected
      // instead of returning false; the reason now goes into the one message shown
      console.error('[FORENSIC ERROR] WRITE: transactions-batch-import', error);
      const described = describeError(error, 'write', uiLanguageNow());
      toast.error(actionsWords.t('importActions.importFailedNothingWasImported', { title: described.title.charAt(0).toLowerCase(), title2: described.title.slice(1) }), { id: loader, description: described.remedy });
      return false;
    } finally {
      setIsSyncing(false);
    }
  };

  const handleParseReceipt = async (file: File, transactionId?: string) => {
    const { addParsingItem, updateParsingItem, parsingQueue } = useUIStore.getState();
    
    // 1. Generate Idempotency Key (SHA-256 Hash of content)
    const idempotencyKey = await generateFileHash(file);
    
    // 2. Prevent duplicate processing
    const isDuplicate = parsingQueue.some((item) => item.idempotencyKey === idempotencyKey && item.status !== 'error');
    if (isDuplicate) {
      toast.info(actionsWords.t('importActions.receiptAlreadyBeingProcessed', { name: file.name }));
      return;
    }

    const parsingId = crypto.randomUUID();
    
    addParsingItem({
      id: parsingId,
      idempotencyKey,
      name: file.name,
      status: 'uploading'
    });

    const loader = toast.loading(actionsWords.t('importActions.parsing', { name: file.name }));
    
    try {
      updateParsingItem(parsingId, { status: 'parsing' });
      const { analyticalPatternCache, accounts, autoRules, transactions: existingTransactions } = useLedgerStore.getState();
      const currentWorkspace = getCurrentWorkspace();
      const labels = accounts.map(a => a.name);
      const read = await aiService.parseReceipt(file, userKey, analyticalPatternCache, labels);
      
      if (!read) {
        updateParsingItem(parsingId, { status: 'error' });
        toast.error(actionsWords.t('importActions.extractionFailed', { name: file.name }), { id: loader });
        return;
      }
      const books = currentWorkspace?.currency || openBooksCurrency();
      const data = receiptInOwnUnits(read, books);
      // an entry keeps its amounts in its own currency; a new one is made in the books'
      const attachedTo = transactionId ? existingTransactions?.find(t => t.id === transactionId) : undefined;
      const kept = (attachedTo?.currency || books).toUpperCase();
      if (data.currency !== kept) {
        updateParsingItem(parsingId, { status: 'error' });
        toast.error(receiptInOtherCurrency(data.currency, kept), { id: loader });
        return;
      }

      // Reconciliation & Summary Row Validation Guard
      const validation = validateReceiptPayload(data);
      if (!validation.valid) {
        updateParsingItem(parsingId, { status: 'error' });
        toast.error(validation.error || actionsWords.t('importActions.receiptValidationFailed'), { id: loader });
        return;
      }
      
      setIsSyncing(true);

      const engine = new MatchingEngine(
        autoRules || [],
        analyticalPatternCache || {},
        user?.uid || '',
        matchingThreshold || 0.85,
        existingTransactions || [],
        dimensionNodes,
        accounts
      );

      const debitLines = mapReceiptToCoordinates(data, accounts, engine, undefined, !purchaseTaxClaimable(currentWorkspace, { date: data.date }));

      if (transactionId) {
        // Attaching receipt to an existing transaction: balance the itemized lines with the settlement leg
        // a journal typed in a foreign currency keeps its lines in the books' and the rate for reference only: these
        // lines are in the books' already, so that rate must not be applied to them
        const referenceRate = kept === books.toUpperCase() && (attachedTo?.exchangeRate ?? 1) !== 1;
        const balancedLines = keepCompany(balanceTransactionLines(debitLines, data.totalAmountCents || 0), attachedTo, worldAxisIdOf(currentWorkspace))
          .map(l => (referenceRate ? { ...l, exchangeRate: 1, baseAmountCents: l.amountCents } : l));

        const success = await handleUpdateTransaction(transactionId, {
          description: data.vendorName,
          totalAmountCents: data.totalAmountCents,
          taxAmountCents: data.taxAmountCents || 0,
          isCleared: true,
          clearedAt: new Date().toISOString(),
          lines: balancedLines
        });

        // #111: the receipt is "done" only when the entry was really saved
        if (!success) {
          updateParsingItem(parsingId, { status: 'error' });
          toast.error(actionsWords.t('importActions.wasReadButEntryWas', { name: file.name }), { id: loader });
          return;
        }
        toast.success(actionsWords.t('importActions.matchedVerifiedItems', { name: file.name, count: data.lines?.length || 0 }), { id: loader });
      } else {
        const saved = await handleQuickAdd({ 
          description: data.vendorName || 'Receipt Entry',
          totalAmountCents: data.totalAmountCents,
          taxAmountCents: data.taxAmountCents || 0,
          currency: books,
          date: data.date || getLocalDateISO(),
          lines: debitLines
        });
        if (!saved) {
          updateParsingItem(parsingId, { status: 'error' });
          toast.error(actionsWords.t('importActions.wasReadButEntryWas2', { name: file.name }), { id: loader });
          return;
        }
        toast.success(actionsWords.t('importActions.processedLineItems', { name: file.name, count: debitLines.length }), { id: loader });
      }
      
      updateParsingItem(parsingId, { status: 'done' });
      // Cleanup successful items from queue after 5 seconds
      setTimeout(() => {
        const { parsingQueue, setParsingQueue } = useUIStore.getState();
        setParsingQueue(parsingQueue.filter((i) => i.id !== parsingId));
      }, 5000);

    } catch {
      updateParsingItem(parsingId, { status: 'error' });
      toast.error(actionsWords.t('importActions.aiProcessingFailed', { name: file.name }), { id: loader });
    }
  };

  // "Delete this workspace": the server keeps it for the recovery window, 30 days by default (an owner can keep it until then),
  // then deletes everything in it; the audit trail stays (workspaceRoutes.ts, workspacePurgeService.ts)

  return { handleImportTransactions, handleParseReceipt };
}

export type ImportActions = ReturnType<typeof createImportActions>;
