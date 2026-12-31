import { documentCurrency } from '../../lib/bookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { documentSettledByRecordsCents } from '../../lib/documentMath';
import { commandStageId } from '../db/pg/commandStage';
import crypto from 'crypto';
import { itemsExceedTotal, strictTotalDifference } from '../../lib/documentItemsCheck';
import { creditLinesCountProblem, creditNoteMetadataWithSnapshot, creditNoteSourceProblem } from '../../areas/accounting/domain/creditSource';
import { FieldValue, isWorkspaceMemberData, type Firestore, type Transaction as FirestoreTransaction } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import { postInvoiceLedger } from '../../services/ledgerPost/invoicePosting';
import { postBillLedger } from '../../services/ledgerPost/billPosting';
import { postCreditNoteLedger, postVendorCreditLedger } from '../../services/ledgerPost/creditPosting';
import { deletePostings } from '../../services/ledgerPost/deletePostings';
import { changedJournalInputs } from '../../services/ledgerPost/documentPostingInputs';
import { isPostable } from '../../lib/txFilters';
import type { EntityMutation, LedgerPostContext } from '../../services/ledgerPost/postingCore';
import type { Bill, ChartAccount, CreditNote, Invoice, Transaction, VendorCredit } from '../../types';
import {
  CONSIGNMENT_ACCRUED_ACCOUNT_ID,
  CONSIGNMENT_COGS_TYPE,
  claimedConsignmentSaleTxIds,
  validateConsignmentSettlement,
} from '../../lib/consignmentStock';
import { agreedPostingDay, DOCUMENT_ENTRY_KEY, entriesOfBill, loadPostingContext, todayIn } from './postingContextLoader';
import { assertPostingOpen, worldValuesOfEntry } from '../../lib/periodLock';
import { BulkRefusal, commitLedgerBulk, readLegacyBulkReplay, type BeforeWrite, type LedgerBulkPreflight } from './ledgerBulkCommit';
import { requestPayloadHash } from '../utils/idempotency';
import { enforceCreditLimit } from './creditLimitGuard';
import { TimeOnAnotherInvoice, timeFollowsInvoice } from './timeBilling';
import { refuseSecondLateFee } from '../../areas/sales/server/secondLateFee';
import { refuseSecondBillFromFile, UNPOSTED_DOCUMENT_STATUSES } from './billSourceGuard';
import { duplicateMessage, duplicateRefusal, normalizeDocumentNumber } from '../../areas/accounting/server/duplicateDetector';
import { documentTouchesDuplicateFields, effectiveBillDay, findDocumentDuplicate } from '../../areas/accounting/server/documentDuplicateGuard';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { budgetWarningsFor, type BudgetWarning } from './budgetGuard';
import { changedSinceOpened, documentChangedMeanwhile, samePostingValue } from './documentChangedMeanwhile';
import { liveLandedCostsForBill } from '../../areas/stock/server/landedCostService';
import { invoiceInputRefusal } from '../../areas/accounting/server/invoiceInputRefusal';
import {
  assertPaymentStateMutationAllowed,
  assertWorkspaceScope,
  asNonNegativeNumber,
  PAYMENT_MANAGED_STATUSES,
  stripServerManagedFields,
} from '../../areas/accounting/server/documentMutationRules';
import { assertClaimDecision } from '../../areas/accounting/server/documentClaimDecision';
import { isLineTaxMarked, planLineTaxes } from '../../areas/tax/domain/lineTax';
import { taxCodeFromRate } from '../../areas/tax/domain/taxCodes';
/**
 * L-94 step 2 (docs/design/L-94-server-postings.md): an invoice or bill is saved and its entries are built **here**,
 * from the document and what the database holds (the chart, the workspace's mappings and closing date, the document's
 * earlier entries to reverse, the stock it sells), by the same builders the browser used (postingCore, no browser
 * code). The save then goes through the very same commit as POST /transactions/bulk (ledgerBulkCommit.ts): role and
 * closing date at commit, the idempotency key, one live posting per document (INT-2 — a save built from entries that
 * changed meanwhile is refused with 409, never posted twice), the order limit, stock moves, the schema and approval,
 * all in ONE transaction. Commands may pass their owning transaction to this service; legacy routes still open it
 * through commitLedgerBulk. L94-STEP2B: credit notes and vendor credits too, and deleting any of the four.
 */
export type PostedDocumentType = 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits';

const NAMES: Record<PostedDocumentType, string> = { invoices: 'invoice', bills: 'bill', creditNotes: 'credit note', vendorCredits: 'vendor credit' };
export interface DocumentPostInput {
  collection: PostedDocumentType;
  docId: string;
  workspaceId: string;
  action: 'create' | 'update' | 'delete';
  /** create: the whole document; update: the changed fields; delete: nothing */
  data: Record<string, unknown>;
  idempotencyKey?: string;
  /** the day the browser counted as today; used within one day of the server's (agreedPostingDay), never hashed */
  postingDay?: string;
  /** EG-5: issue an invoice over the customer's credit limit anyway (owner or accountant, with a reason) */
  creditLimitOverride?: { reason: string };
  /** the document as the form showed it when it was opened, with its `updatedAt`: a colleague's later change is then not overwritten unseen */
  opened?: Record<string, unknown>;
}

export interface DocumentPostResult {
  committed: boolean;
  body: Record<string, unknown>;
  /** the entries as written (empty for a replay or a document that posts nothing) */
  transactions: Transaction[];
  warnings?: string[];
  cogsPendingReason?: string;
  approvalNotice?: {
    invoiceId: string;
    event: 'requested' | 'approved' | 'rejected';
    invoiceSnapshot?: Record<string, unknown>;
  };
}

export interface DocumentPostExecutionOptions {
  /** Reuse the command runner's transaction; never nest a transaction around command execution. */
  transaction?: FirestoreTransaction;
  /** Run only after the owning transaction commits (approval notifications, email, etc.). */
  afterCommit?(callback: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void): void;
}

export interface PreparedDocumentPost {
  readonly workspaceId: string;
  readonly document: Record<string, unknown>;
  readonly idempotencyKey?: string;
  readonly hashOf: unknown;
  readonly transactions: Transaction[];
  readonly entityMutation: EntityMutation;
  readonly beforeWrite?: BeforeWrite;
  readonly preflight: LedgerBulkPreflight;
  readonly cogsPendingReason?: string;
  readonly duplicateWarning?: string;
}

function mutationOf(collection: PostedDocumentType, docId: string, action: DocumentPostInput['action'], data?: Record<string, unknown>): EntityMutation {
  return { collection, docId, action, ...(data ? { data } : {}) };
}

function assertDocumentMutationAllowed(
  collection: PostedDocumentType,
  action: DocumentPostInput['action'],
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
  /** what the document's amounts are in */
  currency: string,
): void {
  const isCredit = collection === 'creditNotes' || collection === 'vendorCredits';
  if (action === 'delete') {
    if (!existing) return;
    if (!isCredit) {
      if (asNonNegativeNumber(existing.settledByRecordsCents) > 0) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} with recorded payments or credit applications. Void or unapply settlements first.` });
      }
      if (asNonNegativeNumber(existing.writtenOffCents) > 0 || Boolean(existing.writeOffTransactionId)) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} that has a bad-debt write-off. Reverse the write-off first.` });
      }
      if (existing.revenueSchedule || existing.prepaidSchedule) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} with an active revenue or prepaid recognition schedule.` });
      }
    } else {
      const appliedCount = Array.isArray(existing.appliedTo) ? existing.appliedTo.length : 0;
      const refundTxCount = Array.isArray(existing.refundTransactionIds) ? existing.refundTransactionIds.length : 0;
      // #775: applying a credit only lowers remainingCents, so a remaining balance below the total is an application too
      const amount = asNonNegativeNumber(existing.amountCents);
      const partlyApplied = typeof existing.remainingCents === 'number' && existing.remainingCents < amount;
      if (partlyApplied || appliedCount > 0 || asNonNegativeNumber(existing.refundedCents) > 0 || refundTxCount > 0) {
        throw new BulkRefusal(409, { error: `Cannot delete ${NAMES[collection]} that has already been applied or refunded.` });
      }
    }
    return;
  }

  if (isCredit) {
    const incomingAmount = typeof incoming.amountCents === 'number' ? incoming.amountCents : undefined;
    const incomingRemaining = typeof incoming.remainingCents === 'number' ? incoming.remainingCents : undefined;
    if (action === 'create') {
      if (incomingAmount !== undefined && incomingRemaining !== undefined && incomingRemaining !== incomingAmount) {
        throw new BulkRefusal(400, { error: 'A new credit must start with its full remaining balance; applications and refunds are recorded through the credit workflow.' });
      }
      return;
    }
    if (existing) {
      const appliedCount = Array.isArray(existing.appliedTo) ? existing.appliedTo.length : 0;
      const refundTxCount = Array.isArray(existing.refundTransactionIds) ? existing.refundTransactionIds.length : 0;
      const oldAmount = asNonNegativeNumber(existing.amountCents);
      const oldRemaining = typeof existing.remainingCents === 'number' ? existing.remainingCents : oldAmount;
      const hasSettlement = appliedCount > 0 || asNonNegativeNumber(existing.refundedCents) > 0 || refundTxCount > 0;
      if (typeof incoming.status === 'string' && UNPOSTED_DOCUMENT_STATUSES.has(incoming.status) && (hasSettlement || oldRemaining < oldAmount)) {
        throw new BulkRefusal(409, { error: `An applied or refunded ${NAMES[collection]} cannot go back to ${incoming.status}.` });
      }
      if (hasSettlement) {
        if (incomingAmount !== undefined && incomingAmount !== existing.amountCents) {
          throw new BulkRefusal(409, { error: `Cannot change the total of a ${NAMES[collection]} that has already been applied or refunded.` });
        }
        if (incomingRemaining !== undefined && incomingRemaining !== existing.remainingCents) {
          throw new BulkRefusal(409, { error: `Cannot overwrite remaining balance on a ${NAMES[collection]} that has already been applied or refunded.` });
        }
        if ((incoming.currency !== undefined && incoming.currency !== existing.currency) ||
            (incoming.exchangeRate !== undefined && incoming.exchangeRate !== existing.exchangeRate)) {
          throw new BulkRefusal(409, { error: `Cannot change currency or exchange rate on a ${NAMES[collection]} that has already been applied or refunded.` });
        }
      } else if (incomingAmount !== undefined || incomingRemaining !== undefined) {
        // #775: once part of a credit is applied its total is fixed, as for a settled one; while nothing is
        // applied, a total-only edit moves the remaining balance with it (Gitar on #929). The remaining
        // balance may still come down (the credit being applied), never above what is unapplied.
        const applied = oldAmount - oldRemaining;
        const newAmount = incomingAmount !== undefined ? incomingAmount : oldAmount;
        if (applied > 0 && newAmount !== oldAmount) {
          throw new BulkRefusal(409, { error: `Cannot change the total of this ${NAMES[collection]}: ${formatMoney(applied, currency)} of it is already applied.` });
        }
        if (incomingRemaining === undefined) {
          if (newAmount !== oldAmount) incoming.remainingCents = newAmount - applied;
        } else if (incomingRemaining !== newAmount - applied) {
          throw new BulkRefusal(409, { error: 'Credit remaining balance can change only through an application or refund recorded in the credit workflow.' });
        }
      }
    }
    return;
  }

  // DR-02: a spread document keeps its posting until the spread is undone
  if (action === 'update' && existing && (existing.revenueSchedule || existing.prepaidSchedule)) {
    const changed = changedJournalInputs(incoming, existing, samePostingValue);
    const unposting = typeof incoming.status === 'string' && UNPOSTED_DOCUMENT_STATUSES.has(incoming.status);
    if (changed.length || unposting) {
      const what = unposting ? `move it to ${incoming.status}` : `change its ${changed.join(', ')}`;
      throw new BulkRefusal(409, { error: `This ${NAMES[collection]} is spread over months. Undo the spread before you ${what}, then spread it again.` });
    }
  }

  // Invoices and bills: protect settled / written-off documents on update
  if (action === 'update' && existing) {
    const settled = asNonNegativeNumber(existing.settledByRecordsCents);
    const writtenOff = asNonNegativeNumber(existing.writtenOffCents);
    // What has already cleared the receivable: payment records and credits, plus any write-off.
    // A write-off written before the two figures were kept apart sits inside settledByRecordsCents
    // already, so the records part is taken with the folded part out and the write-off put back
    // once: the floor a new total must cover is the same figure in both stored shapes. Without the
    // write-off here, a written-off invoice (10,000 total, 3,000 paid, 7,000 written off) could be
    // edited down to 5,000 and reposted with a negative receivable.
    const clearedReceivable = documentSettledByRecordsCents({
      amountCents: asNonNegativeNumber(existing.amountCents),
      amountPaidCents: asNonNegativeNumber(existing.amountPaidCents),
      depositCents: asNonNegativeNumber(existing.depositCents),
      writtenOffCents: writtenOff,
      paidExcludesWriteOff: existing.paidExcludesWriteOff === true,
      settledByRecordsCents: settled,
    }) + writtenOff;
    const paidAmount = asNonNegativeNumber(existing.amountPaidCents);
    const existingStatus = typeof existing.status === 'string' ? existing.status : '';
    const isPaymentManaged = PAYMENT_MANAGED_STATUSES.has(existingStatus);
    if (settled > 0 || writtenOff > 0 || paidAmount > 0 || isPaymentManaged) {
      if (typeof incoming.status === 'string' && UNPOSTED_DOCUMENT_STATUSES.has(incoming.status)) {
        throw new BulkRefusal(409, { error: `Cannot change a settled or written-off ${NAMES[collection]} to ${incoming.status}.` });
      }
      if (typeof incoming.amountPaidCents === 'number' && incoming.amountPaidCents < settled) {
        throw new BulkRefusal(409, { error: `The amount paid, ${formatMoney(incoming.amountPaidCents, currency)}, cannot be less than the ${formatMoney(settled, currency)} already recorded.` });
      }
      const existingTotal = asNonNegativeNumber(existing.amountCents);
      if (typeof incoming.amountCents === 'number' && incoming.amountCents !== existingTotal) {
        if (clearedReceivable > 0 && incoming.amountCents < clearedReceivable) {
          throw new BulkRefusal(409, { error: `The total cannot be less than the ${formatMoney(clearedReceivable, currency)} already paid, credited or written off.` });
        }
        throw new BulkRefusal(409, { error: `Cannot change the total of a paid or partially paid ${NAMES[collection]}. Void or unapply payments, credits, or write-offs first.` });
      }
      const existingDeposit = asNonNegativeNumber(existing.depositCents);
      if (typeof incoming.depositCents === 'number' && incoming.depositCents !== existingDeposit) {
        throw new BulkRefusal(409, { error: `Cannot change the deposit of a paid or partially paid ${NAMES[collection]}. Void or unapply payments, credits, or write-offs first.` });
      }
    }
  }
}

/** Why a document's total is refused: it does not equal its lines plus tax, discount or retainage. */
export function totalMismatchMessage(document: Record<string, unknown>, moneyCurrency: string): string | null {
  const mismatch = strictTotalDifference(document as never);
  if (!mismatch) return null;
  const money = (cents: number) => formatMoney(cents, moneyCurrency);
  const total = money(mismatch.totalCents), lines = money(mismatch.linesCents), tax = money(mismatch.taxCents);
  const discount = money(mismatch.discountCents), retainage = money(mismatch.retainageCents);
  const expected = money(mismatch.linesCents + mismatch.taxCents - mismatch.discountCents - mismatch.retainageCents);
  const difference = money(mismatch.differenceCents);
  return `The total ${total} does not equal its lines plus tax: lines ${lines} plus tax ${tax}, less discount ${discount} and retainage ${retainage}, is ${expected}, a difference of ${difference}. Work out the total again and save.`;
}

/**
 * Read and run the existing posting builders without committing. Both the command preview and the
 * eventual commit use this preparation path, so previews show the exact server-built ledger lines.
 * Writes are still performed only by commitPreparedDocumentPost inside the caller's transaction.
 */
/** A credit takes back its invoice's or bill's posting, so it may carry the rate that one was saved with. */
async function creditedRate(db: Firestore, collection: PostedDocumentType, document: Record<string, unknown>): Promise<number | undefined> {
  const source = collection === 'creditNotes' ? { table: 'invoices', id: document.invoiceId }
    : collection === 'vendorCredits' ? { table: 'bills', id: document.billId } : undefined;
  if (!source || typeof source.id !== 'string' || !source.id) return undefined;
  const credited = (await db.collection(source.table).doc(source.id).get()).data();
  return credited && credited.workspaceId === document.workspaceId ? Number(credited.exchangeRate) : undefined;
}

export async function prepareDocumentPost(db: Firestore, user: RequestUser, input: DocumentPostInput): Promise<PreparedDocumentPost> {
  const { collection, docId, workspaceId, action } = input;
  assertWorkspaceScope(user, workspaceId);
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!isWorkspaceMemberData(workspace, user, workspaceId)) throw new BulkRefusal(403, { error: 'Not a member' });
  const currentDay = agreedPostingDay(todayIn(typeof workspace?.timezone === 'string' ? workspace.timezone : undefined), input.postingDay);

  const existing = (await db.collection(collection).doc(docId).get()).data();
  if (existing && existing.workspaceId !== workspaceId) {
    throw new BulkRefusal(403, { error: `Forbidden: Entity ${docId} does not belong to authorized workspace.` });
  }

  // PR-025: a `create` with a caller-supplied id that names an existing document of the same
  // workspace would merge into it while skipping every guard keyed to `action === 'update'`:
  // settled/written-off limits, applied/refunded credit limits, the spread lock and the
  // posting-date lock. Treat the action as `update` for every guard, so the same protections
  // run; the document is still saved (the posting service legitimately posts existing drafts
  // through the create path), but no guard is skipped.
  const guardAction = existing && action === 'create' ? 'update' : action;

  // A8-005 / A8-008: strip server-managed settlement/schedule fields from client payloads and block
  // destructive edits or deletions of settled, written-off, refunded, or scheduled documents.
  const sanitizedData = action === 'delete' ? {} : stripServerManagedFields(input.data);
  assertPaymentStateMutationAllowed(collection, guardAction, existing, sanitizedData);
  assertDocumentMutationAllowed(collection, guardAction, existing, sanitizedData, documentCurrency(existing ?? sanitizedData, workspace));
  assertClaimDecision(collection, guardAction, existing, sanitizedData, workspace, user.uid);

  // as /transactions/bulk: the save merges into what is saved (an update of a document not saved yet makes it); a
  // second live posting of the same document is refused at commit (INT-2)
  const document: Record<string, unknown> = { ...(existing || {}), ...(action === 'delete' ? {} : sanitizedData), id: docId, workspaceId };
  // Fields that must be unset in storage when a bill's line-tax plan clears a stale value.
  const clearedBillFields: string[] = [];
  // AI #3, item 7: a bill whose lines carry their own tax (code, rate or amount) gets its aggregate tax here,
  // using the same line-tax rules the bill form uses. A bill with no line tax fields never enters this path.
  if (collection === 'bills' && action !== 'delete' && Array.isArray(sanitizedData.splits)) {
    const lines = (Array.isArray(document.splits) ? document.splits : []) as Array<Record<string, unknown>>;
    const linesMarked = lines.some(isLineTaxMarked);
    const existingLinesMarked = Array.isArray(existing?.splits) && (existing.splits as unknown[]).some(isLineTaxMarked);
    if (linesMarked) {
      const rates = await db.collection('taxRates').where('workspaceId', '==', workspaceId).get()
        .then(snapshot => snapshot.docs.map(doc => doc.data())).catch(() => [] as Record<string, unknown>[]);
      const codes = rates.map(row => taxCodeFromRate(row as never));
      const plan = planLineTaxes(lines as never, {
        pricesIncludeTax: typeof document.pricesIncludeTax === 'boolean' ? document.pricesIncludeTax : undefined,
        taxInclusive: typeof document.taxInclusive === 'boolean' ? document.taxInclusive : undefined,
        rounding: workspace?.taxRounding as never,
        codes,
        defaultCode: codes.find(code => code.id === document.taxCodeId) ?? null,
        defaultTaxRate: Number(document.taxRate) || 0,
      });
      if (plan) {
        // Each line carries its true net cost for the posting and stock allocation. These values are
        // derived from the plan, so every save replaces them.
        const withNet = lines.map((line, index) => ({
          ...line,
          netAmountCents: plan.lines[index]?.netCents ?? Math.max(0, Math.round(Number(line.amountCents) || 0)),
        }));
        sanitizedData.splits = withNet;
        document.splits = withNet;
        // A mixed plan has no single code: keep the header default this save sent, else clear a stale one.
        const headerTaxCodeId = typeof sanitizedData.taxCodeId === 'string' && sanitizedData.taxCodeId ? sanitizedData.taxCodeId : null;
        const aggregate: Record<string, unknown> = {
          taxAmountCents: plan.taxCents,
          taxVersion: 2,
          taxTreatment: plan.treatment,
          taxBreakdown: plan.components,
          selfAssessedTaxCents: plan.selfAssessedCents || 0,
        };
        Object.assign(sanitizedData, aggregate);
        Object.assign(document, aggregate);
        const taxCodeId = plan.taxCodeId ?? headerTaxCodeId;
        if (taxCodeId) {
          sanitizedData.taxCodeId = taxCodeId;
          document.taxCodeId = taxCodeId;
        } else {
          delete sanitizedData.taxCodeId;
          delete document.taxCodeId;
          if (typeof existing?.taxCodeId === 'string' && existing.taxCodeId) clearedBillFields.push('taxCodeId');
        }
      }
    } else if (guardAction === 'update' && existing && existingLinesMarked) {
      // The save replaced the lines and none carries tax: the old line-tax plan no longer applies.
      // Clear figures it wrote unless this save deliberately gives that field a different value.
      const staleFields = ['taxAmountCents', 'taxVersion', 'taxTreatment', 'taxBreakdown', 'selfAssessedTaxCents', 'taxCodeId'] as const;
      for (const field of staleFields) {
        const incomingValue = sanitizedData[field];
        const deliberatelyChanged = Object.hasOwn(sanitizedData, field) && incomingValue !== undefined
          && !samePostingValue(incomingValue, existing[field]);
        if (deliberatelyChanged) continue;
        delete sanitizedData[field];
        delete document[field];
        if (Object.hasOwn(existing, field)) clearedBillFields.push(field);
      }
    }
  }
  // TB-14 (#2086): the post route the browser's own screen uses saves an invoice through this door, not through
  // invoice.create, so the invoice checks are asked here too — the same helper the document commands ask, on what
  // this save would make of the invoice (what it changes, on a document already saved).
  if (collection === 'invoices' && action !== 'delete') {
    // an invoice already saved is judged on what this save changes (posting a draft changes nothing of it, and an
    // old imported invoice is not refused for its age); a new one is judged whole
    const touched = existing ? new Set(Object.keys(sanitizedData)) : undefined;
    const refusal = await invoiceInputRefusal(db, workspaceId, document, touched, { parties: false });
    if (refusal) throw new BulkRefusal(refusal.status, { error: refusal.message, ...(refusal.details ? { details: refusal.details } : {}) }, refusal.code);
  }
  let duplicateWarning: string | undefined;
  const checkDuplicate = action !== 'delete' && (collection === 'invoices' || collection === 'bills');
  if (checkDuplicate) {
    const duplicate = await findDocumentDuplicate(db, workspaceId, collection, docId, document, workspace?.currency, currentDay);
    if (duplicate) {
      // A create or an unchanged number only warns (old books keep their numbers). A changed number that clashes is refused.
      if (collection === 'invoices' && existing && documentTouchesDuplicateFields(collection, sanitizedData, existing)) {
        const { code, details } = duplicateRefusal(duplicate);
        throw new BulkRefusal(409, { error: duplicateMessage(duplicate), ...details }, code);
      }
      duplicateWarning = duplicateMessage(duplicate);
    }
  }
  if (collection === 'creditNotes' && action !== 'delete') {
    const linesProblem = creditLinesCountProblem(document);
    if (linesProblem) throw new BulkRefusal(400, { error: linesProblem }, 'INVALID_INPUT');
    const invoiceId = typeof document.invoiceId === 'string' ? document.invoiceId : '';
    const invoice = invoiceId ? (await db.collection('invoices').doc(invoiceId).get()).data() : undefined;
    const sourceInvoice = invoice && invoice.workspaceId === workspaceId
      ? invoice as { items?: Array<{ id?: string; accountId?: string; dimensions?: Record<string, string>; description?: string; amountCents?: number; quantity?: number }> }
      : undefined;
    const metadata = sourceInvoice ? creditNoteMetadataWithSnapshot(document, sourceInvoice) : null;
    if (metadata) {
      document.metadata = metadata;
      sanitizedData.metadata = metadata;
    }
    const removingEffect = guardAction === 'update' && UNPOSTED_DOCUMENT_STATUSES.has(String(document.status || ''));
    if (!removingEffect) {
      const wsDimensions = (workspace as { dimensions?: unknown } | undefined)?.dimensions;
      const problem = creditNoteSourceProblem(sourceInvoice, document, { configuredLabels: Array.isArray(wsDimensions) && wsDimensions.length > 0 });
      if (problem) throw new BulkRefusal(400, { error: problem }, 'INVALID_INPUT');
    }
  }
  const wsRecord = workspace || {};
  const context: LedgerPostContext = await loadPostingContext(db, { workspaceId, uid: user.uid, collection, docId, document, workspace: wsRecord, lockChecked: true });
  // The invoice as already saved: invoice posting matches id-less update lines back to these
  // saved lines (by content, not by their new position) before it assigns stored line ids.
  if (collection === 'invoices' && existing) context.invoices = [{ ...existing, id: docId } as unknown as Invoice];
  context.today = agreedPostingDay(context.today || todayIn(wsRecord.timezone as string | undefined), input.postingDay);
  const key = DOCUMENT_ENTRY_KEY[collection];
  const reversedIds = new Set(
    (context.transactions || [])
      .filter(tx => tx.metadata?.isReversal && typeof tx.metadata?.reversesTxId === 'string')
      .map(tx => String(tx.metadata?.reversesTxId)),
  );
  const liveExistingDates = (context.transactions || [])
    .filter(tx => tx.metadata?.[key] === docId && isPostable(tx) && !tx.metadata?.isReversal && !reversedIds.has(tx.id))
    .map(tx => String(tx.date));
  // A8-007: check period lock on BOTH existing live posted dates (so locked documents cannot be re-dated
  // into an open period or mutated) AND the target document date. Drafts with no posted entries may still move.
  const dateSet = new Set<string>();
  if (guardAction !== 'create') {
    for (const d of liveExistingDates) if (d) dateSet.add(d);
    if (existing && !UNPOSTED_DOCUMENT_STATUSES.has(String(existing.status || '')) && typeof existing.date === 'string' && existing.date) {
      dateSet.add(existing.date);
    }
  }
  if (action !== 'delete') {
    const targetDate = String(document.date || context.today);
    if (targetDate) dateSet.add(targetDate);
  }
  const datesToCheck = Array.from(dateSet);
  const precheckWorlds = [
    ...(context.transactions || []).filter(tx => tx.metadata?.[key] === docId),
    ...(existing ? [existing] : []),
    ...(document ? [document] : []),
  ].flatMap(source => worldValuesOfEntry(source as never, workspace as never));
  try {
    for (const date of datesToCheck) assertPostingOpen(date, workspace as never, user.uid, precheckWorlds);
  } catch (err) {
    throw new BulkRefusal(409, { error: err instanceof Error ? err.message : String(err) });
  }
  // an invoice dated after its own write-off would leave the receivables below zero on the days between
  if (collection === 'invoices' && action !== 'delete' && asNonNegativeNumber(existing?.writtenOffCents) > 0 && document.date !== existing?.date) {
    const writeOffDate = String((context.transactions || []).find(tx => tx.id === existing?.writeOffTransactionId)?.date || '').slice(0, 10);
    if (writeOffDate && String(document.date).slice(0, 10) > writeOffDate) throw new BulkRefusal(409, { error: `This invoice was written off on ${writeOffDate}, so its date cannot be later. Undo the write-off first, then change the date` });
  }
  // audit F8 + TB-8: a sent invoice or bill whose total is less than its items allow, or does not equal its
  // lines plus tax, is refused, never recorded at that total. An edit that changes no money figure (a due date,
  // a note) still saves an older record whose stored total disagrees; the posting below uses the lines instead.
  const changesFigures = action === 'create' || !existing
    || changedJournalInputs(sanitizedData, existing, samePostingValue).length > 0;
  if (action !== 'delete' && (collection === 'invoices' || collection === 'bills') && changesFigures
      && !['draft', 'rejected', 'void', 'cancelled'].includes(String(document.status))) {
    const off = itemsExceedTotal(collection === 'bills' ? { ...document, items: document.splits } : document);
    if (off) {
      const money = documentCurrency(document as never, wsRecord as never);
      throw new BulkRefusal(400, { error: `The total ${formatMoney(off.totalCents, money)} is less than its lines allow: ${formatMoney(off.itemsCents, money)}, less ${formatMoney(off.discountCents, money)} discount and ${formatMoney(off.retainageCents, money)} retainage. Work out the total again and save.` });
    }
    // TB-8: a total that does not equal lines plus tax is refused, never recorded at the total
    const mismatchMessage = totalMismatchMessage(document, documentCurrency(document as never, wsRecord as never));
    if (mismatchMessage) throw new BulkRefusal(400, { error: mismatchMessage });
  }
  // Older records may hold a total above their lines (accepted before TB-8). Never post that stored total:
  // derive the amount from the lines and the tax/discount/retainage the document declares.
  if (action !== 'delete' && existing && (collection === 'invoices' || collection === 'bills')) {
    const mismatch = strictTotalDifference(document as never);
    if (mismatch) {
      const inclusive = typeof document.pricesIncludeTax === 'boolean' ? document.pricesIncludeTax : Boolean(document.taxInclusive);
      const taxPart = inclusive ? 0 : mismatch.taxCents;
      const expected = mismatch.linesCents + taxPart - mismatch.discountCents - mismatch.retainageCents;
      const withoutRetainage = mismatch.linesCents + taxPart - mismatch.discountCents;
      const stored = Number(document.amountCents);
      const derived = mismatch.retainageCents > 0 && Math.abs(stored - withoutRetainage) < Math.abs(stored - expected)
        ? withoutRetainage : expected;
      document.amountCents = derived;
      if (document.lineSumCents !== undefined) document.lineSumCents = mismatch.linesCents;
    }
  }

  // a document in the books' own currency has no rate: one that carried 3.65 was counted 3.65 times over by every
  // report (beta report, 22 Dec). A rate already saved is left as it is; Data Health points at it.
  const books = String(wsRecord.currency || '').toUpperCase();
  /** A document that names no currency is in the books' own. */
  const moneyOf = (d: { currency?: unknown }) => String(d.currency || books).toUpperCase();
  const rate = Number(sanitizedData.exchangeRate);
  if (action !== 'delete' && books && rate > 0 && rate !== 1 && rate !== Number(existing?.exchangeRate) && String(document.currency || books).toUpperCase() === books
    && rate !== await creditedRate(db, collection, document)) {
    throw new BulkRefusal(400, { error: `This ${NAMES[collection]} is in ${books}, the currency the books are kept in, so it has no exchange rate. Set the rate to 1.` });
  }

  const mutationData = action === 'delete' ? undefined : clearedBillFields.length
    ? { ...sanitizedData, ...Object.fromEntries(clearedBillFields.map(field => [field, FieldValue.delete()])) }
    : sanitizedData;
  const mutation = mutationOf(collection, docId, action, mutationData);
  const settlementMeta = collection === 'bills' && action !== 'delete'
    ? (document.metadata as Record<string, unknown> | undefined)?.consignmentSettlement
    : undefined;
  const checkConsignmentSettlement = async (reader?: FirestoreTransaction, currentExisting = existing) => {
    const getQuery = (q: ReturnType<ReturnType<Firestore['collection']>['where']>) =>
      reader ? reader.get(q) : q.get();
    if (collection === 'bills' && guardAction !== 'create') {
      const nextStatus = action === 'delete' ? 'deleted' : String(sanitizedData.status ?? currentExisting?.status ?? '');
      const unposting = action === 'delete' || UNPOSTED_DOCUMENT_STATUSES.has(nextStatus);
      const changed = guardAction === 'update' && currentExisting
        ? changedJournalInputs({ ...currentExisting, ...sanitizedData }, currentExisting, samePostingValue)
        : [];
      if (unposting || changed.length > 0) {
        const landed = await liveLandedCostsForBill(db, workspaceId, docId, reader);
        if (landed.length > 0) {
          const hit = landed[0];
          const what = action === 'delete' ? 'deleting' : UNPOSTED_DOCUMENT_STATUSES.has(nextStatus) ? `moving to ${nextStatus}` : `changing ${changed.join(', ')} on`;
          throw new BulkRefusal(
            409,
            { error: `This bill is used as a ${hit.role} bill in landed cost ${hit.id}. Undo the landed cost before ${what} this bill.` },
          );
        }
      }
    }
    if (settlementMeta && !['void', 'cancelled', 'rejected'].includes(String(document.status || ''))) {
      const [saleSnap, billSnap] = await Promise.all([
        getQuery(db.collection('transactions').where('workspaceId', '==', workspaceId)),
        getQuery(db.collection('bills').where('workspaceId', '==', workspaceId)),
      ]);
      const txs = saleSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Transaction);
      if (!reader) {
        const ids = ((settlementMeta as { saleTxIds?: string[] }).saleTxIds || []);
        context.transactions = [...(context.transactions || []), ...txs.filter(tx => ids.includes(tx.id) && !(context.transactions || []).some(t => t.id === tx.id))];
      }

      const bills = billSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Bill);
      const problem = validateConsignmentSettlement({
        postingDate: String(document.date || document.issueDate || '').slice(0, 10),
        settlement: settlementMeta,
        vendorId: String(document.vendorId || ''),
        transactions: txs,
        bills,
        currentBillId: docId,
      });
      if (problem) throw new BulkRefusal(problem.status, { error: problem.message });
    }
    if (collection === 'invoices' && guardAction !== 'create') {
      const priorConsignedIds = (context.transactions || [])
        .filter(tx => tx.metadata?.invoiceId === docId && tx.metadata?.type === CONSIGNMENT_COGS_TYPE && isPostable(tx) && !tx.metadata?.isReversal && !reversedIds.has(tx.id))
        .map(tx => tx.id);
      if (priorConsignedIds.length > 0) {
        const billSnap = await getQuery(db.collection('bills').where('workspaceId', '==', workspaceId));
        const claimed = claimedConsignmentSaleTxIds(billSnap.docs.map(d => ({ ...d.data(), id: d.id }) as Bill));
        for (const saleTxId of priorConsignedIds) {
          const settledBy = claimed.get(saleTxId);
          if (settledBy) {
            throw new BulkRefusal(
              409,
              { error: `This invoice has consigned sales included in settlement bill ${settledBy}. Void or delete that settlement bill before changing or voiding this invoice.` },
            );
          }
        }
      }
    }
  };
  await checkConsignmentSettlement();

  const initialAccountIds = new Set((context.accounts || []).map(a => a.id));
  let cogsPendingReason: string | undefined;
  let invoiceWarnings: string[] = [];
  try {
    if (action === 'delete') await deletePostings(docId, key as 'invoiceId', workspaceId, mutation, context);
    else if (collection === 'invoices') {
      const posted = await postInvoiceLedger(docId, document as Partial<Invoice>, workspaceId, user.uid, mutation, context);
      cogsPendingReason = posted.cogsPendingReason;
      invoiceWarnings = posted.warnings ?? [];
    }
    else if (collection === 'bills') await postBillLedger(docId, document as Partial<Bill>, workspaceId, user.uid, mutation, context);
    else if (collection === 'creditNotes') await postCreditNoteLedger(docId, document as Partial<CreditNote>, workspaceId, user.uid, mutation, context);
    else await postVendorCreditLedger(docId, document as Partial<VendorCredit>, workspaceId, user.uid, mutation, context);
  } catch (err) {
    throw new BulkRefusal(400, { error: err instanceof Error ? err.message : String(err) });
  }

  const captured = context.capture || [];
  if (captured.length !== 1) throw new BulkRefusal(500, { error: `The ${NAMES[collection]} could not be posted (built ${captured.length} saves)` });
  const transactions = captured[0].txs.map(tx => ({ ...tx, id: commandStageId(db, 'transactions', () => tx.id || crypto.randomUUID()) })) as unknown as Transaction[];
  const assetIds = new Set((context.accounts || []).filter(a => a.type === 'asset').map(a => a.id));
  const takesFromAsset = Boolean(document.billId) && transactions.some(tx => (tx.lines || []).some(l => assetIds.has(l.accountId)));
  const accruedAccountId = CONSIGNMENT_ACCRUED_ACCOUNT_ID(workspaceId);
  const ensureAccounts: ChartAccount[] = (context.accounts || []).filter(
    a => a.id === accruedAccountId && !initialAccountIds.has(a.id) && transactions.some(tx => (tx.lines || []).some(l => l.accountId === accruedAccountId)),
  );
  const accountsMap = ensureAccounts.length > 0
    ? new Map((context.accounts || []).map(a => [a.id, { workspaceId: a.workspaceId || workspaceId, name: a.name }]))
    : undefined;
  const validatedTransactions: Transaction[] = [];
  for (const transaction of transactions) {
    transaction.uid = user.uid;
    transaction.workspaceId = workspaceId;
    const reversedId = transaction.metadata?.isReversal === true && typeof transaction.metadata?.reversesTxId === 'string' ? transaction.metadata.reversesTxId : undefined;
    const reversalOf = reversedId ? (context.transactions || []).find(original => original.id === reversedId) : undefined;
    validatedTransactions.push(await TransactionValidator.validateAndPrepare(transaction, {
      db,
      workspaceId,
      user: { uid: user.uid, admin: user.admin },
      wsData: wsRecord,
      ...(accountsMap ? { accountsMap } : {}),
    }, undefined, undefined, reversalOf ? { exactReversalOf: reversalOf } : undefined));
  }
  // EG-4: budget reads happen before the command runner opens its database transaction.
  const plannedBudgetWarnings: BudgetWarning[] = await budgetWarningsFor(db, workspaceId, wsRecord, validatedTransactions);
  const preflight: LedgerBulkPreflight = {
    workspace: wsRecord,
    transactions: validatedTransactions,
    budgetWarnings: plannedBudgetWarnings,
    ...(ensureAccounts.length > 0 ? { ensureAccounts } : {}),
  };
  // EG-5 + A8-005/A8-007/A8-008: re-verify settlement guards, lock dates, and credit limit against fresh
  // in-transaction workspace and entity snapshots so concurrent payments/closes cannot race.
  const beforeWrite: BeforeWrite = async (t, state) => {
    if (changedSinceOpened(input.opened, state.existingEntity, sanitizedData).length > 0) {
      throw new BulkRefusal(409, { error: `Somebody changed this ${NAMES[collection]} after you opened it, so nothing was saved. Close it, open it again to see their change, and then make yours.` });
    }
    if (documentChangedMeanwhile(existing, state.existingEntity, document)) {
      throw new BulkRefusal(409, { error: `This ${NAMES[collection]} was changed or posted elsewhere (another tab or an earlier save). Reload it and save again.` });
    }
    assertPaymentStateMutationAllowed(collection, guardAction, state.existingEntity, sanitizedData);
    assertDocumentMutationAllowed(collection, guardAction, state.existingEntity, sanitizedData, documentCurrency(state.existingEntity ?? sanitizedData, workspace));
    assertClaimDecision(collection, guardAction, state.existingEntity, sanitizedData, state.workspace, user.uid);
    const liveDocument: Record<string, unknown> = { ...(state.existingEntity || {}), ...(action === 'delete' ? {} : sanitizedData), id: docId, workspaceId };
    let liveDuplicateWarning: string | undefined;
    let liveToday = currentDay;
    if (action !== 'delete' && (collection === 'invoices' || collection === 'bills')) {
      liveToday = agreedPostingDay(todayIn(typeof state.workspace?.timezone === 'string' ? state.workspace.timezone : undefined), input.postingDay);
      const duplicate = await findDocumentDuplicate(db, workspaceId, collection, docId, liveDocument, state.workspace?.currency, liveToday, t);
      if (duplicate) {
        if (collection === 'invoices' && state.existingEntity && documentTouchesDuplicateFields(collection, sanitizedData, state.existingEntity)) {
          const { code, details } = duplicateRefusal(duplicate);
          throw new BulkRefusal(409, { error: duplicateMessage(duplicate), ...details }, code);
        }
        liveDuplicateWarning = duplicateMessage(duplicate);
      }
    }
    // Indexed duplicate fields are saved only after the claim/body guards have judged the caller's fields.
    if (action !== 'delete' && mutation.data && (collection === 'invoices' || collection === 'bills')) {
      mutation.data.numberNormalized = normalizeDocumentNumber(liveDocument.number);
      if (collection === 'bills') mutation.data.duplicateDate = effectiveBillDay(liveDocument, liveToday);
    }
    await checkConsignmentSettlement(t, state.existingEntity);
    const wasIssued = Boolean(state.existingEntity) && !UNPOSTED_DOCUMENT_STATUSES.has(String(state.existingEntity?.status));
    if (collection === 'bills' && action !== 'delete' && !wasIssued) {
      // the save merges `metadata`, so an edit that sends only a note keeps the file the bill came from
      const metadata = { ...(state.existingEntity?.metadata as object | undefined), ...(sanitizedData.metadata as object | undefined) };
      const next = { ...state.existingEntity, ...sanitizedData, metadata, id: docId, workspaceId };
      if (!UNPOSTED_DOCUMENT_STATUSES.has(String((next as Record<string, unknown>).status))) await refuseSecondBillFromFile(db, t, next, state.workspace);
    }
    if (collection === 'invoices' && action !== 'delete') {
      const metadata = { ...(state.existingEntity?.metadata as object | undefined), ...(sanitizedData.metadata as object | undefined) };
      const next: Record<string, unknown> = { ...state.existingEntity, ...sanitizedData, metadata };
      if (!UNPOSTED_DOCUMENT_STATUSES.has(String(next.status))) await refuseSecondLateFee(db, t, workspaceId, { ...next, id: docId }, !wasIssued);
    }
    // Preserve the same invariant when the parent changes, including unapplied issued credits.
    if (collection === 'invoices' && state.existingEntity) {
      const linked = await t.get(db.collection('creditNotes').where('workspaceId', '==', workspaceId).where('invoiceId', '==', docId));
      const issued = linked.docs.map(d => d.data()).filter(c => !UNPOSTED_DOCUMENT_STATUSES.has(String(c.status)));
      const next = { ...state.existingEntity, ...sanitizedData };
      if (issued.length && (action === 'delete' || UNPOSTED_DOCUMENT_STATUSES.has(String(next.status)) ||
        issued.some(c => c.customerId !== next.customerId || moneyOf(c) !== moneyOf(next)) ||
        issued.reduce((sum, c) => sum + Number(c.amountCents || 0), 0) > Number(next.amountCents))) {
        throw new BulkRefusal(409, { error: 'Correct or void the linked issued credits before reducing, unissuing, deleting or changing this invoice customer/currency. Unapply or reverse credit settlements first when required.' });
      }
    }
    // Invoice-linked issuance is a claim against the current invoice, not a browser's draft snapshot.
    // Predicate reads share the SERIALIZABLE commit, so concurrent credits cannot both consume it.
    if (collection === 'creditNotes' && action !== 'delete' && document.invoiceId && !['draft', 'void'].includes(String(document.status))) {
      const invoice = (await t.get(db.collection('invoices').doc(String(document.invoiceId)))).data();
      const credits = await t.get(db.collection('creditNotes').where('workspaceId', '==', workspaceId).where('invoiceId', '==', document.invoiceId));
      if (!invoice || invoice.workspaceId !== workspaceId || !invoice.status || ['draft', 'void', 'cancelled', 'rejected'].includes(String(invoice.status)) || !(Number(invoice.amountCents) > 0)) {
        throw new BulkRefusal(409, { error: 'The linked invoice is no longer eligible for a credit.' });
      }
      if (invoice.customerId !== document.customerId || moneyOf(invoice) !== moneyOf(document)) {
        throw new BulkRefusal(409, { error: 'Credit customer and currency must match the current linked invoice.' });
      }
      const issued = credits.docs.filter(d => d.id !== docId && !['draft', 'void', 'cancelled', 'rejected'].includes(String(d.data().status)))
        .reduce((sum, d) => sum + Number(d.data().amountCents || 0), 0);
      if (issued + Number(document.amountCents) > Number(invoice.amountCents)) {
        throw new BulkRefusal(409, { error: 'Issued credits would exceed the current linked invoice total. Reduce this draft before issuing.' });
      }
    }

    // SF-11: what is left on an asset was worked out from the bill's entries and its other credits as they stood. The
    // same reads inside the SERIALIZABLE commit, so two credits saved at once cannot both use the same amount.
    if (collection === 'vendorCredits' && takesFromAsset) {
      const now = await entriesOfBill(db, workspaceId, String(document.billId), docId, t);
      const known = new Set((context.transactions || []).map(tx => tx.id));
      if (now.entries.some(tx => !known.has(tx.id))) {
        throw new BulkRefusal(409, { error: 'The credited bill or another of its credits was changed at the same moment, so nothing was saved. Save this credit again.' });
      }
    }

    try {
      const beforeWorlds = [
        ...(state.existingEntity ? [state.existingEntity] : []),
        ...(document ? [document] : []),
      ].flatMap(source => worldValuesOfEntry(source as never, state.workspace as never));
      for (const date of datesToCheck) assertPostingOpen(date, state.workspace as never, user.uid, beforeWorlds);
      if (guardAction !== 'create' && state.existingEntity && !UNPOSTED_DOCUMENT_STATUSES.has(String(state.existingEntity.status || '')) && typeof state.existingEntity.date === 'string' && state.existingEntity.date) {
        assertPostingOpen(state.existingEntity.date, state.workspace as never, user.uid, beforeWorlds);
      }
    } catch (err) {
      throw new BulkRefusal(409, { error: err instanceof Error ? err.message : String(err) });
    }
    if (collection === 'invoices') {
      const write = await timeFollowsInvoice(db, t, { workspaceId, invoiceId: docId, before: state.existingEntity, after: action === 'delete' ? undefined : { ...state.existingEntity, ...sanitizedData } })
        .catch(err => { throw err instanceof TimeOnAnotherInvoice ? new BulkRefusal(409, { error: err.message }) : err; });
      const credit = await enforceCreditLimit(db, t, { user, workspaceId, workspace: state.workspace, docId, action, data: sanitizedData, existing: state.existingEntity, override: input.creditLimitOverride });
      const documentWarnings = [...(liveDuplicateWarning ? [liveDuplicateWarning] : []), ...invoiceWarnings];
      const body = { ...(documentWarnings.length > 0 ? { warnings: documentWarnings } : {}), ...(credit.body || {}) };
      const merged = Object.keys(body).length > 0 ? { ...credit, body } : credit;
      return write ? { ...merged, write } : merged;
    }
    return liveDuplicateWarning ? { body: { warnings: [liveDuplicateWarning] } } : {};
  };

  const hashed = documentRequestFingerprint(input);
  return {
    workspaceId,
    document,
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    hashOf: hashed,
    transactions: validatedTransactions,
    entityMutation: (captured[0].entityMutation || mutation) as EntityMutation,
    beforeWrite,
    preflight,
    ...(cogsPendingReason ? { cogsPendingReason } : {}),
    ...(duplicateWarning ? { duplicateWarning } : {}),
  };
}

export async function commitPreparedDocumentPost(
  db: Firestore,
  user: RequestUser,
  prepared: PreparedDocumentPost,
  options: DocumentPostExecutionOptions = {},
): Promise<DocumentPostResult> {
  const result = await commitLedgerBulk(db, user, {
    workspaceId: prepared.workspaceId,
    transactions: prepared.transactions,
    entityMutation: prepared.entityMutation,
  }, {
    ...(prepared.idempotencyKey ? { idempotencyKey: prepared.idempotencyKey } : {}),
    hashOf: prepared.hashOf,
    ...(prepared.beforeWrite ? { beforeWrite: prepared.beforeWrite } : {}),
    preflight: prepared.preflight,
    ...(options.transaction ? { transaction: options.transaction } : {}),
    ...(options.afterCommit ? { afterCommit: options.afterCommit } : {}),
  });
  const warnings = Array.isArray(result.body.warnings) ? result.body.warnings.map(String) : [];
  return {
    committed: result.committed,
    body: result.body,
    transactions: result.transactions,
    ...(warnings.length ? { warnings } : {}),
    ...(prepared.cogsPendingReason ? { cogsPendingReason: prepared.cogsPendingReason } : {}),
    ...(result.approvalNotice ? { approvalNotice: result.approvalNotice } : {}),
  };
}

function documentRequestFingerprint(input: DocumentPostInput) {
  const { collection, docId, workspaceId, action } = input;
  const hashOf = { collection, docId, workspaceId, action, data: input.data };
  return input.creditLimitOverride ? { ...hashOf, creditLimitOverride: input.creditLimitOverride } : hashOf;
}

export type PreparedDocumentRequest = { replay: DocumentPostResult } | { plan: PreparedDocumentPost };

/** A completed legacy request, read before any current-value refusal or document build. */
export async function replayDocumentRequest(db: Firestore, user: RequestUser, input: DocumentPostInput): Promise<DocumentPostResult | null> {
  const { workspaceId, idempotencyKey } = input;
  assertWorkspaceScope(user, workspaceId);
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!isWorkspaceMemberData(workspace, user, workspaceId)) throw new BulkRefusal(403, { error: 'Not a member' });
  if (!idempotencyKey) return null;
  return (await readLegacyBulkReplay(db, user, `${workspaceId}_${idempotencyKey}`, requestPayloadHash(documentRequestFingerprint(input)), 0)) ?? null;
}

/** A legacy retry must be recognized before building, even if the document has since been edited or removed. */
export async function prepareDocumentRequest(db: Firestore, user: RequestUser, input: DocumentPostInput): Promise<PreparedDocumentRequest> {
  const replay = await replayDocumentRequest(db, user, input);
  if (replay) return { replay };
  return { plan: await prepareDocumentPost(db, user, input) };
}

export async function postDocument(db: Firestore, user: RequestUser, input: DocumentPostInput): Promise<DocumentPostResult> {
  const prepared = await prepareDocumentRequest(db, user, input);
  return 'replay' in prepared ? prepared.replay : commitPreparedDocumentPost(db, user, prepared.plan);
}

export async function previewDocumentPost(db: Firestore, user: RequestUser, input: DocumentPostInput) {
  const prepared = await prepareDocumentPost(db, user, input);
  const [entry] = prepared.transactions;
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  const accounts: Array<{ id: string; name?: unknown }> = (await db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId).get()).docs
    .map(doc => {
      const account = doc.data() as Record<string, unknown> | undefined;
      return { ...account, id: doc.id };
    });
  const nameFor = (accountId: string): string | undefined => {
    const account = accounts.find(candidate => candidate.id === accountId);
    return typeof account?.name === 'string' ? account.name : undefined;
  };
  const title = `${input.action === 'delete' ? 'Delete' : 'Create'} ${NAMES[input.collection]} ${String(input.data.number || input.docId)}`;
  return {
    title,
    lines: [
      String(input.data.date || entry?.date || ''),
      `${String(input.data.status || 'document')} — ${formatMoney(Number(input.data.amountCents) || 0, documentCurrency(input.data, workspace))}`,
      `${prepared.transactions.length} ledger posting${prepared.transactions.length === 1 ? '' : 's'} prepared`,
      ...(prepared.duplicateWarning ? [prepared.duplicateWarning] : []),
    ],
    accounts: prepared.transactions.flatMap(transaction => transaction.lines || []).map(line => ({
      accountId: line.accountId,
      ...(nameFor(line.accountId) ? { accountName: nameFor(line.accountId) } : {}),
      amountCents: line.amountCents,
      ...(line.description ? { description: line.description } : {}),
    })),
  };
}
