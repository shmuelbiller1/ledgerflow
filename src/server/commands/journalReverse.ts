import { freeBankLinesOf } from '../../areas/banking/server/freedBankLines';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../areas/accounting/server/contactBalanceRefresh';
import { WRITERS } from './types';
import { id200, optionalText, optionalDict, z } from '../../lib/validation';
import { ledgerCreate, ledgerMark } from '../services/ledgerDoor';
import { bookCurrencyFrom, booksCurrency } from '../../lib/bookCurrency';

/**
 * A reversal keeps the currency of the entry it reverses. An entry written before entries carried one
 * is in the book's currency, which is known, so it reverses in that. Only a book that names no currency
 * at all is refused, and it names what is missing rather than guessing dollars.
 */
function reversalCurrency(currency: unknown, entryId: string, book: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom({ currency }) || bookCurrencyFrom(book);
  if (!code) throw new HttpError(`Entry ${entryId} records no currency and its workspace names none, so its reversal cannot say what its amounts are in.`, 409);
  return code;
}
import { FieldValue, isWorkspaceMemberData, type DocumentData, type DocumentReference, type Firestore, type Transaction as DbTransaction } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { TransactionTemplates } from '../../kernel/templates/TransactionTemplates';
import type { Transaction } from '../../types';
import { linesWithOwnLabels } from '../../lib/dimensionUtils';
import { getAbsoluteTotal, isPostable } from '../../lib/txFilters';
import { depreciationToUndo } from '../../areas/assets/server';
import { LedgerPostingError, prepareStockMoves } from '../services/cogsStockService';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { HttpError } from '../auth/requestUser';
import { formatTzDate } from '../utils/formatTzDate';
import { refusedLabels, refusedLabelsMessage } from '../../lib/requiredLabels';
import { refundToUndo } from '../services/creditService';
import { revaluationEntryLock } from '../../areas/stock/server/stockRevaluationService';
import { CONSOLIDATION_ONLY_METADATA_KEY, DOCUMENT_LINK_KEYS, documentEntryRefusal, hasConsolidationOnlyMarker, isBankDeposit, isPostedConsolidationEntry, recordEntryReverseRefusal, SERVER_OWNED_ENTRY_FIELDS } from '../services/ledgerEditGuards';
import { carriedLink, INTERCOMPANY_LINK_KEYS } from '../../areas/reports/domain/intercompanyDeal';
import { LOAN_INSTALLMENT_KEY } from '../../lib/loans';
import type { CommandDefinition } from './types';
import { OPENING_BALANCE_TYPE } from '../../lib/openingBalances';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

export const journalReverseInput = z.object({
  id: id200,
  requestedWorkspaceId: optionalText,
  reversalDate: optionalText,
  reason: optionalText,
  replacement: optionalDict,
}).strict();
type ReverseResult = { originalId: string; reversal: Transaction; replacement: Transaction | null };

/** The payments that point at this entry as their deposit (not what its metadata lists, which can be edited). Read before any write. */
async function depositedPayments(db: Firestore, t: DbTransaction, entryId: string, entry: Transaction): Promise<Array<{ ref: DocumentReference; returned: boolean }>> {
  const found = await t.get(db.collection('payments').where('workspaceId', '==', entry.workspaceId).where('depositTransactionId', '==', entryId));
  return found.docs.map(d => ({ ref: d.ref, returned: Boolean(d.data().returnedByBank) }));
}

/** Whether this is the one opening entry these books stand on: a hand-made entry of that kind beside it does not say when they opened. */
async function isTheOpeningEntry(db: Firestore, t: DbTransaction, workspaceId: string, entry: Transaction): Promise<boolean> {
  if (entry.metadata?.type !== OPENING_BALANCE_TYPE) return false;
  const found = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', OPENING_BALANCE_TYPE));
  return found.docs.every(d => d.id === entry.id || d.data().reversalEventId || d.data().status === 'void');
}

/** Reverse and optionally correct a journal entry in the runner's own transaction. */
export const journalReverseCommand: CommandDefinition<typeof journalReverseInput, ReverseResult> = {
  name: 'journal.reverse', apiKeyScope: 'write:transactions', input: journalReverseInput, roles: WRITERS, allowPlatformAdmin: true,
  async handler(ctx, t, input) {
    const db = ctx.db; const user = ctx.user;
    const { id, reversalDate, reason, requestedWorkspaceId } = input;
    const replacement = input.replacement as Partial<Transaction> | undefined;

    // 1. ALL READS UPFRONT
    const txRef = db.collection('transactions').doc(id);
    const origDoc = await t.get(txRef);
    if (!origDoc.exists) {
      throw new HttpError('Transaction not found', 404);
    }
    const origData = origDoc.data() as Transaction;
    const targetWsId = origData.workspaceId || requestedWorkspaceId;
    if (targetWsId !== ctx.workspaceId) throw new HttpError('Workspace mismatch: transaction belongs to a different workspace', 403);
    if (!targetWsId) {
      throw new HttpError('Corrupt transaction: missing workspaceId', 400);
    }

    if (requestedWorkspaceId && requestedWorkspaceId !== origData.workspaceId) {
      throw new HttpError('Workspace mismatch: transaction belongs to a different workspace', 403);
    }

    if (user.developerWorkspaceId && user.developerWorkspaceId !== targetWsId) {
      throw new HttpError(`Forbidden: API key is scoped strictly to workspace ${user.developerWorkspaceId}`, 403);
    }

    // Verify workspace membership & period lock date
    const wsDoc = await t.get(db.collection('workspaces').doc(targetWsId));
    if (!wsDoc.exists) {
      throw new HttpError('Workspace not found', 404);
    }
    const wsData = wsDoc.data();
    if (!isWorkspaceMemberData(wsData, user, targetWsId)) {
      throw new HttpError('Not a member', 403);
    }
    if (!isPostable(origData) && !isPostedConsolidationEntry(origData)) {
      throw new HttpError(`Transaction ${id} is not a live posted entry and cannot be reversed.`, 409);
    }

    // Check if already reversed — reversing twice must be impossible
    if (origData.reversalEventId) {
      throw new HttpError(`Transaction ${id} has already been reversed by ${origData.reversalEventId}.`, 400);
    }

    // Reject reversing a reversal transaction
    if (origData.type === 'reversal') {
      throw new HttpError(`Cannot reverse a transaction that is already a reversal.`, 400);
    }
    const revaluation = revaluationEntryLock(origData as never); // ISS-130
    if (revaluation) throw new HttpError(revaluation, 409);

    // #652/#662: an invoice's, bill's, payment's or credit's entry is reversed through that document, so
    // the document and the books cannot disagree. The browser already refuses this; the route did not.
    const documentRefusal = documentEntryRefusal(origData as { metadata?: Record<string, unknown> }, hasPlatformAdminOverride(user)) || recordEntryReverseRefusal(origData, hasPlatformAdminOverride(user));
    if (documentRefusal) throw new HttpError(documentRefusal, 409);

    // Status lock check on original
    if ((origData.status === 'certified' || origData.status === 'void') && !hasPlatformAdminOverride(user)) {
      throw new HttpError(`Forbidden: Transaction ${id} status is locked (${origData.status}).`, 403);
    }

    // Validate reversal date against period lock (must land in an open period)
    const revDate = reversalDate || formatTzDate(new Date(), wsData?.timezone);
    const revLock = postingLock(revDate, wsData, user.uid, worldValuesOfEntry(origData, wsData as never));
    if (revLock) {
      throw new HttpError(`${lockMessage(revDate, revLock)} Choose a reversal date in an open period.`, 400);
    }

    // Reversing a bank deposit puts its payments back to waiting, so they can be deposited again or voided.
    // Found by the payments' own field, so an entry whose metadata was changed still counts as a deposit.
    const deposited = await depositedPayments(db, t, id, origData);
    if (deposited.some(p => p.returned)) throw new HttpError('The bank returned a payment of this deposit, so the deposit did happen and stays', 409);
    if (deposited.length > 0 || isBankDeposit(origData)) {
      // a corrected copy would move the money again while the payments are released to be deposited a second time
      if (replacement) throw new HttpError('A bank deposit is corrected by reversing it and making the deposit again, not by rewriting it', 409);
      if (revDate < String(origData.date).slice(0, 10)) throw new HttpError('A deposit cannot be reversed before the day it was made', 400);
    }

    // Reversing a month's depreciation gives it back to its assets, so the month can be run again
    const depreciated = await depreciationToUndo(db, t, { ...origData, id });
    if (depreciated) {
      if (replacement) throw new HttpError('Depreciation is corrected by reversing it and running the month again, not by rewriting it', 409);
      if (revDate < String(origData.date).slice(0, 10)) throw new HttpError('Depreciation cannot be reversed before the day it was posted for', 400);
    }
    // Reversing what was paid back of a credit opens the credit again for that amount
    const refund = await refundToUndo(db, t, targetWsId, { ...origData, id }, bookCurrencyFrom(wsData));
    if (refund) {
      if (replacement) throw new HttpError('A refund of a credit is corrected by reversing it and paying the credit back again, not by rewriting it', 409);
      if (revDate < String(origData.date).slice(0, 10)) throw new HttpError('A refund cannot be reversed before the day it was made', 400);
    }
    const freed = !replacement && revDate === String(origData.date).slice(0, 10) ? await freeBankLinesOf(db, t, targetWsId, [{ ...origData, id }], { workspace: wsData || {}, uid: user.uid }) : null;

    // Validate replacement date against period lock (must land in an open period)
    if (replacement) {
      const replDate = replacement.date || revDate;
      const replLock = postingLock(replDate, wsData, user.uid, worldValuesOfEntry(replacement, wsData as never));
      if (replLock) {
        throw new HttpError(`${lockMessage(replDate, replLock)} Choose a replacement date in an open period.`, 400);
      }
    }

    const opens = await isTheOpeningEntry(db, t, targetWsId, { ...origData, id });

    // Pre-read all chart accounts for both reversal and replacement
    const accountIds = new Set<string>();
    if (Array.isArray(origData.lines)) {
      for (const l of origData.lines) {
        if (l?.accountId) accountIds.add(l.accountId);
      }
    }
    if (replacement && Array.isArray(replacement.lines)) {
      for (const l of replacement.lines) {
        if (l?.accountId) accountIds.add(l.accountId);
      }
    }

    const accMap = new Map<string, DocumentData>();
    if (accountIds.size > 0) {
      const accRefs = Array.from(accountIds).map(aid => db.collection('chartAccounts').doc(aid));
      const accSnaps = await t.getAll(...accRefs);
      for (const snap of accSnaps) {
        if (snap.exists) {
          accMap.set(snap.id, snap.data() || {});
        }
      }
    }

    // 2. IN-MEMORY PREPARATION & VALIDATION
    const reversalId = db.collection('transactions').doc().id;
    const reversalLines = TransactionTemplates.buildReversalLines(linesWithOwnLabels(origData), origData.description);
    const allowedMetaKeys = ['confidence', 'vaultDocId', 'tags', 'note', 'category', 'source', 'batchId', 'project', 'department', CONSOLIDATION_ONLY_METADATA_KEY];
    const cleanOrigMeta: Record<string, unknown> = {};
    if (origData.metadata) {
      for (const k of allowedMetaKeys) {
        if (k in origData.metadata) cleanOrigMeta[k] = origData.metadata[k];
      }
    }

    const reversalTxPayload: Record<string, unknown> = {
      id: reversalId,
      workspaceId: targetWsId,
      uid: user.uid,
      date: revDate,
      description: `Reversal of ${origData.description || id}`,
      totalAmountCents: origData.totalAmountCents,
      currency: reversalCurrency(origData.currency, origData.id || id, wsData),
      originalCurrency: origData.originalCurrency,
      exchangeRate: origData.exchangeRate || 1,
      payee: origData.payee,
      status: 'completed',
      type: 'reversal',
      parentEventId: id,
      lines: reversalLines,
      metadata: {
        ...cleanOrigMeta,
        isReversal: true,
        reversesTxId: id,
        reversalReason: reason || undefined
      }
    };

    const validatedReversal = await TransactionValidator.validateAndPrepare(reversalTxPayload, {
      db, workspaceId: targetWsId,
      user,
      wsData,
      accountsMap: accMap
    }, undefined, t, { exactReversalOf: { ...origData, id: origData.id || id } });

    let validatedReplacement: Transaction | null = null;
    if (replacement) {
      if (!replacement.lines || !Array.isArray(replacement.lines) || replacement.lines.length === 0) {
        throw new HttpError('Replacement transaction must specify non-empty lines', 400);
      }
      const replId = replacement.id || db.collection('transactions').doc().id;
      const replacementFields = { ...(replacement as Transaction & Record<string, unknown>) };
      for (const key of ['reversedBy', 'reversalOf', ...SERVER_OWNED_ENTRY_FIELDS]) delete replacementFields[key];
      const replacementMetadata = { ...(replacement.metadata || {}) } as Record<string, unknown>;
      // RV2: a replacement is hand-made, so it never keeps a document link (it would be taken for that document's posting)
      for (const key of ['reversalEventId', 'reversedBy', 'reversalOf', ...DOCUMENT_LINK_KEYS, ...INTERCOMPANY_LINK_KEYS, CONSOLIDATION_ONLY_METADATA_KEY]) delete replacementMetadata[key];
      // the corrected entry of a loan's payment is still that payment (src/lib/loans.ts)
      for (const key of ['loanId', LOAN_INSTALLMENT_KEY]) if (origData.metadata?.[key] !== undefined) replacementMetadata[key] = origData.metadata[key];
      // the corrected half of an entry between two companies still belongs to the other half
      Object.assign(replacementMetadata, carriedLink(origData, replacement.lines, accountId => accMap.get(accountId) as never));
      // corrected opening balances are still the opening ones, so they cannot be brought in a second time beside them
      if (origData.metadata?.type === OPENING_BALANCE_TYPE) replacementMetadata.type = OPENING_BALANCE_TYPE;
      // preserve the consolidation layer only when the replaced entry is itself an elimination journal
      if (hasConsolidationOnlyMarker(origData)) replacementMetadata[CONSOLIDATION_ONLY_METADATA_KEY] = true;
      const replPayload: Record<string, unknown> = {
        ...replacementFields,
        id: replId,
        workspaceId: targetWsId,
        uid: user.uid,
        date: replacement.date || revDate,
        description: replacement.description || origData.description,
        totalAmountCents: replacement.totalAmountCents || getAbsoluteTotal(replacement as Transaction, booksCurrency(wsData)),
        currency: replacement.currency || reversalCurrency(origData.currency, origData.id || id, wsData),
        originalCurrency: replacement.originalCurrency || origData.originalCurrency,
        exchangeRate: replacement.exchangeRate || origData.exchangeRate || 1,
        payee: replacement.payee || origData.payee,
        status: replacement.status || 'completed',
        type: replacement.type || origData.type || 'actual',
        parentEventId: id,
        lines: replacement.lines,
        metadata: {
          ...replacementMetadata,
          isCorrection: true,
          correctsTxId: id,
          correctionReason: reason || undefined
        }
      };

      validatedReplacement = await TransactionValidator.validateAndPrepare(replPayload, {
        db, workspaceId: targetWsId,
        user,
        wsData,
        accountsMap: accMap
      }, undefined, t, { sameCashAs: origData });
      // Z-12: the corrected entry needs the labels a refusing rule asks for (voiding never does)
      const missing = refusedLabels(validatedReplacement, wsData?.dimensions);
      if (missing.length > 0) throw new LedgerPostingError(400, refusedLabelsMessage(missing));
    }

    // Reversing a cost-of-goods-sold entry puts the stock back (and no entry is reversed twice).
    const stock = await prepareStockMoves(db, t, targetWsId, validatedReplacement ? [validatedReversal, validatedReplacement] : [validatedReversal]);

    const originalCustomer = typeof origData.metadata?.customerId === 'string' ? origData.metadata.customerId : '';
    const replacementCustomer = validatedReplacement
      ? (typeof validatedReplacement.metadata?.customerId === 'string' && validatedReplacement.metadata.customerId ? validatedReplacement.metadata.customerId : originalCustomer)
      : '';
    const reverseBalancePlans: ContactBalancePlan[] = originalCustomer || replacementCustomer
      ? await prepareCustomerBalanceRefreshes(db, t, targetWsId, [
        ...(originalCustomer ? [{ customerId: originalCustomer, overlay: {
          creditNotes: refund && origData.metadata?.creditKind === 'customer' ? [{ id: refund.ref.id, data: refund.update, merge: true }] : [],
          transactions: [
            { id: reversalId, data: validatedReversal as unknown as Record<string, unknown>, customerId: originalCustomer },
            ...(validatedReplacement && replacementCustomer === originalCustomer ? [{ id: String(validatedReplacement.id), data: validatedReplacement as unknown as Record<string, unknown>, customerId: originalCustomer }] : []),
          ],
        } }] : []),
        ...(replacementCustomer && replacementCustomer !== originalCustomer && validatedReplacement ? [{
          customerId: replacementCustomer,
          overlay: { transactions: [{ id: String(validatedReplacement.id), data: validatedReplacement as unknown as Record<string, unknown>, customerId: replacementCustomer }] },
        }] : []),
      ], wsData) : [];

    // 3. ATOMIC WRITES (All after reads)
    stock.apply();
    // A: Create reversal transaction
    ledgerCreate(t, db.collection('transactions').doc(reversalId), {
      ...validatedReversal,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });

    for (const { ref } of deposited) t.update(ref, { depositTransactionId: FieldValue.delete(), depositedAt: FieldValue.delete(), updatedAt: new Date().toISOString() });

    for (const { ref, update } of depreciated ?? []) t.update(ref, update);
    if (refund) t.update(refund.ref, refund.update);
    freed?.();

    // B: Set reversalEventId on original (narrow exemption on locked period)
    ledgerMark(t, txRef, {
      reversalEventId: reversalId,
      updatedAt: FieldValue.serverTimestamp()
    });

    // the books' opening date follows their opening entry: with that entry taken back, no opening balances are recorded
    if (opens) t.update(wsDoc.ref, { openingBalanceDate: validatedReplacement ? validatedReplacement.date : FieldValue.delete(), updatedAt: new Date().toISOString() });

    // C: Create replacement transaction if supplied
    if (validatedReplacement) {
      ledgerCreate(t, db.collection('transactions').doc(validatedReplacement.id), {
        ...validatedReplacement,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }

    stageCustomerBalanceRefresh(t, reverseBalancePlans);
    return { originalId: id, reversal: validatedReversal, replacement: validatedReplacement };
  },
  async preview(ctx, input) {
    const doc = await ctx.db.collection('transactions').doc(input.id).get();
    if (!doc.exists || doc.data()?.workspaceId !== ctx.workspaceId) throw new HttpError('Transaction not found', 404);
    return { title: `Reverse transaction ${input.id}`, lines: ['Create a reversing entry in an open period', ...(input.replacement ? ['Create a corrected replacement as well'] : [])] };
  },
  audit(input, result) {
    return { action: 'TRANSACTION_REVERSED', entityType: 'transaction', entityId: input.id,
      description: `Reversed transaction [${input.id}] via reversal [${result.reversal.id}]. Reason: ${input.reason || 'Closed-period correction'}.${result.replacement ? ` Replaced with correction [${result.replacement.id}].` : ''}`,
      details: { originalId: input.id, reversalId: result.reversal.id, replacementId: result.replacement?.id || null, reason: input.reason || 'Closed-period correction' } };
  },
  inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Reverse a journal entry in an open period and optionally post its correction; do not use it for entries belonging to a source document.', example: { id: 'tx_123', reversalDate: '2026-12-01', reason: 'Correction' }, refusals: [
    { code: 'ROLE_REQUIRED', when: 'The caller cannot write the books.', next: 'Ask an owner, accountant or bookkeeper.' },
    { code: 'CONFLICT', when: 'The entry belongs to a document or is protected.', next: 'Use the source document or its own reversal workflow.' },
    { code: 'PERIOD_LOCKED', when: 'The reversal or replacement date is closed.', next: 'Choose a date in an open period.' },
  ] },
};
