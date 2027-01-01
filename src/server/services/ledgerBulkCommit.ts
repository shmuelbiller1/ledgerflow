import { csvMoneyIn } from '../../lib/csvExport';
import { withPersonOrigin } from '../utils/entryOriginContext';
import { withOrigin } from './ledgerDoor';
import { isDeepStrictEqual } from 'node:util';
import { randomBytes } from 'node:crypto';
import { ApprovalRefused, serverApproval } from './invoiceApprovalGuard';
import { keepStoredBillApproval, serverBillApproval } from './billApprovalGuard';
import { approvalEvent, type ApprovalEvent } from './approvalNotifications';
import type { InvoiceApprovalRecord } from '../../lib/invoiceApproval';
import { FieldValue, isWorkspaceMemberData, type Firestore, type Transaction as FirestoreTransaction } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { PostingInputError } from '../../kernel/validation/DoubleEntryValidator';
import { isClaimDraft } from '../../lib/expenseClaims';
import { InvoiceSchema, BillSchema, OrderSchema, ProjectSchema, BankLineImportSchema, CreditNoteSchema, VendorCreditSchema } from '../../schemas';
import type { ChartAccount, DimensionDefinition, Transaction } from '../../types';
import { LedgerPostingError, prepareStockMoves } from './cogsStockService';
import { z } from '../../lib/validation';
import { assertPostingOpen, worldValuesOfEntry } from '../../lib/periodLock';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { resolveAccountRole } from '../../lib/accountUtils';
import { isPostable } from '../../lib/txFilters';
import { settlesUnpostedRefusal } from '../../areas/banking/server/reconciliationAudit';
import { stripServerOwnedEntryFields, unpostedRefusalEntry } from './ledgerEditGuards';
import { errorMessage, type RequestUser } from '../auth/requestUser';
import { assertSameRequest, requestPayloadHash } from '../utils/idempotency';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { writeServerAuditLog, type AuditLogEntryInput } from './auditLogService';
import { deletionSentence, deletionSnapshot } from './deletionRecord';
import { refusedLabels, refusedLabelsMessage } from '../../lib/requiredLabels';
import { DELIVERY_COGS_TYPE, DELIVERY_RETURN_TYPE } from '../../lib/deliveries';
import { BudgetBlocked, budgetWarningsFor, enforceBudgetControl, type BudgetWarning } from './budgetGuard';
import { statementLinesHad, prepareBankRuleSuggestions } from '../../areas/banking/server/bankRuleService';
import { linkRowRef } from './publicLinkCodes';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../areas/accounting/server/contactBalanceRefresh';
import { apiKeyWorkspaceMatches, hasPlatformAdminOverride, refreshDirectoryAdminAuthority } from '../../areas/platform/server/platformAdminDirectory';

/**
 * The commit of POST /transactions/bulk, moved here unchanged (L94-STEP2) so that POST /documents/:type/:id/post, which
 * builds an invoice's or bill's entries on the server, saves them through exactly the same checks: membership and
 * role at commit, the closed period, the idempotency key, one live posting per document (INT-2), the order limit,
 * stock moves, the document's schema and approval, all in ONE database transaction.
 * A refusal is a BulkRefusal (status and the JSON body the route answers with) or a LedgerPostingError.
 */
export class BulkRefusal extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>, readonly code?: string) {
    super(String(body.error || 'Refused'));
    this.name = 'BulkRefusal';
  }
}

export interface BulkRequest {
  transactions?: Transaction[];
  workspaceId?: string;
  entityMutation?: { collection: string; docId: string; action: 'create' | 'update' | 'delete'; data?: Record<string, unknown> };
  bankLines?: unknown;
}

const ALLOWED_ENTITY_COLLECTIONS = ['invoices', 'bills', 'orders', 'projects', 'creditNotes', 'vendorCredits'] as const;

function assertAllowedEntityMutation(entityMutation: ReplayEntityMutation | undefined, refusal: (message: string) => Error): void {
  if (!entityMutation) return;
  if (!ALLOWED_ENTITY_COLLECTIONS.includes(entityMutation.collection as typeof ALLOWED_ENTITY_COLLECTIONS[number])) {
    throw refusal(`Forbidden: entityMutation collection '${entityMutation.collection}' is not permitted.`);
  }
  if (!entityMutation.docId || typeof entityMutation.docId !== 'string') {
    throw refusal('Invalid entityMutation: docId must be a string.');
  }
}

export interface BulkResult {
  /** the JSON answer */
  body: Record<string, unknown>;
  /** the entries as checked and written (empty when nothing was committed) */
  transactions: Transaction[];
  /** false for a no-op or replay, including one recognized inside the transaction */
  committed: boolean;
  /** pure approval transition metadata (#1073 §2 EVT-1), dispatched via `internal.approval_notifications` */
  approvalNotice?: {
    invoiceId: string;
    event: ApprovalEvent;
    invoiceSnapshot?: Record<string, unknown>;
  };
}

/** EG-5: a check made inside the commit's transaction (reads only); may add invoice metadata, answer fields, an audit entry and other rows, written with the save */
export type BeforeWrite = (t: Parameters<Parameters<Firestore['runTransaction']>[0]>[0], state: { existingEntity?: Record<string, unknown>; workspace?: Record<string, unknown>; user: RequestUser }) =>
  Promise<{ metadata?: Record<string, unknown>; body?: Record<string, unknown>; audit?: AuditLogEntryInput; write?: () => void }>;

export interface LedgerBulkPreflight {
  /** Workspace snapshot used only for validation/preview work outside the writer transaction. */
  workspace: Record<string, unknown>;
  /** The same TransactionValidator output the normal bulk path computes before opening its transaction. */
  transactions: Transaction[];
  /** Budget calculations are intentionally done before holding a transaction connection (EG-4). */
  budgetWarnings: BudgetWarning[];
  /** BF-05: system accounts synthesized during preparation (e.g. Consignment payable (accrued)), created only on commit. */
  ensureAccounts?: ChartAccount[];
}

type AfterCommit = (callback: () => Promise<void> | void) => void;

type LedgerBulkExecution = { transaction?: FirestoreTransaction; afterCommit?: AfterCommit; user?: RequestUser };
interface LedgerBulkPrepareOptions {
  idempotencyKey?: string;
  hashOf?: unknown;
  beforeWrite?: BeforeWrite;
  /** Reuse validation and budget work done by the document posting builder. */
  preflight?: LedgerBulkPreflight;
  /** The existing named document path performs its own retry check in the runner. */
  skipLegacyReplayRead?: boolean;
  /** The active command transaction; authority reads must use its connection and snapshot. */
  transaction?: FirestoreTransaction;
}
type LedgerBulkCommitOptions = LedgerBulkPrepareOptions & LedgerBulkExecution;

export interface PreparedLedgerBulkCommit {
  transactions: Transaction[];
  bankLineCount: number;
  execute(options?: LedgerBulkExecution): Promise<BulkResult>;
}

const noWrite = (body: Record<string, unknown>): BulkResult => ({ body, transactions: [], committed: false });
const alreadyAnswered = (result: BulkResult): PreparedLedgerBulkCommit => ({ transactions: [], bankLineCount: 0, async execute() { return result; } });

type ReplayEntityMutation = NonNullable<BulkRequest['entityMutation']>;

/**
 * A stored success is not a new write, but it is still an authorization decision. Refresh the
 * directory-backed identity and check only the current workspace/target scope; period locks and
 * capacity deliberately do not run again for a replay.
 */
async function authorizeLegacyBulkReplayAccess(
  db: Firestore,
  user: RequestUser,
  workspaceId: string,
  entityMutation: ReplayEntityMutation | undefined,
  transactionIds: readonly string[],
  tx?: FirestoreTransaction,
  postingError = false,
): Promise<void> {
  // Validate before any target read: an invalid collection must not become an existence oracle.
  // Invalid mutation shape is a client input error, never a 403 derived from whether a target
  // exists. Keep this refusal identical in the prepare and transaction replay paths.
  assertAllowedEntityMutation(entityMutation, message => new BulkRefusal(400, { error: message }));
  const effectiveUser = await refreshDirectoryAdminAuthority(db, user, tx);
  user = effectiveUser;
  const refusal = (message: string) => postingError
    ? new LedgerPostingError(403, message)
    : new BulkRefusal(403, { error: message });
  const workspaceRef = db.collection('workspaces').doc(workspaceId);
  const workspaceSnap = tx ? await tx.get(workspaceRef) : await workspaceRef.get();
  const workspace = workspaceSnap.data();
  if (!workspaceSnap.exists || (!isWorkspaceMemberData(workspace, user, workspaceId) && !hasPlatformAdminOverride(user))
    || (!hasPlatformAdminOverride(user) && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, user.uid)))) {
    throw refusal('Not a member');
  }
  if (entityMutation?.docId) {
    const targetRef = db.collection(entityMutation.collection).doc(entityMutation.docId);
    const targetSnap = tx ? await tx.get(targetRef) : await targetRef.get();
    if (targetSnap.exists && targetSnap.data()?.workspaceId !== workspaceId) {
      throw refusal(`Forbidden: Entity ${entityMutation.docId} does not belong to authorized workspace.`);
    }
  }
  for (const transactionId of new Set(transactionIds)) {
    if (!transactionId) continue;
    const targetRef = db.collection('transactions').doc(transactionId);
    const targetSnap = tx ? await tx.get(targetRef) : await targetRef.get();
    if (targetSnap.exists && targetSnap.data()?.workspaceId !== workspaceId) {
      throw refusal(`Forbidden: Transaction ${transactionId} does not belong to authorized workspace.`);
    }
  }
}

/** Legacy bulk and document callers share this exact retry namespace and stored body. */
export async function readLegacyBulkReplay(
  db: Firestore,
  user: RequestUser,
  scopedKey: string,
  payloadHash: string | undefined,
  count: number,
  target?: { workspaceId: string; entityMutation?: ReplayEntityMutation; transactionIds?: readonly string[] },
  tx?: FirestoreTransaction,
): Promise<BulkResult | undefined> {
  if (target) await authorizeLegacyBulkReplayAccess(db, user, target.workspaceId, target.entityMutation, target.transactionIds || [], tx);
  const previousRef = db.collection('idempotencyKeys').doc(scopedKey);
  const previous = tx ? await tx.get(previousRef) : await previousRef.get();
  if (!previous.exists) return undefined;
  const stored = previous.data();
  try { assertSameRequest(stored, user.uid, payloadHash); } catch (err) { throw new BulkRefusal(409, { error: errorMessage(err) }); }
  return noWrite(stored?.body || { status: 'ok', count });
}

type ImportedLine = z.infer<typeof BankLineImportSchema> & { currency?: string };
/** The account a statement line names is a bank account of these books, and the line's amount is in that account's money (#1659). */
async function linesInAccountMoney(db: Firestore, t: FirestoreTransaction, wsId: string, home: string, lines: ImportedLine[]): Promise<ImportedLine[]> {
  const foreign = new Map<string, string>();
  for (const id of new Set(lines.flatMap(line => (line.accountId ? [line.accountId] : [])))) {
    const account = (await t.get(db.collection('chartAccounts').doc(id))).data() as ChartAccount | undefined;
    if (!account || account.workspaceId !== wsId || resolveAccountRole(account) !== 'cash') throw new LedgerPostingError(400, 'The bank account must be a bank or cash account of this workspace');
    const currency = String(account.currency || '').trim().toUpperCase();
    if (currency && currency !== home) foreign.set(id, currency);
  }
  if (foreign.size === 0) return lines;
  return lines.map(line => { const currency = foreign.get(line.accountId ?? ''); return currency ? { ...line, currency } : line; });
}

/** Read and validate outside the writer transaction, then use the same commit for both APIs. */
export async function prepareLedgerBulkCommit(db: Firestore, user: RequestUser, request: BulkRequest, options: LedgerBulkPrepareOptions = {}): Promise<PreparedLedgerBulkCommit> {
  const { workspaceId } = request;
  let transactions = request.transactions;
  // may be absent: every use below checks it first (the request body was untyped before the move)
  const entityMutation = request.entityMutation as NonNullable<BulkRequest['entityMutation']>;
  assertAllowedEntityMutation(entityMutation, message => new BulkRefusal(400, { error: message }));
  // Imported bank statement lines (the browser may not write bankLines itself)
  let bankLines: ImportedLine[] = BankLineImportSchema.array().max(5000).parse(request.bankLines ?? []);
  const wsId = workspaceId || transactions?.[0]?.workspaceId;
  if (!wsId) throw new BulkRefusal(400, { error: 'Missing workspaceId' });
  const effectiveUser = await refreshDirectoryAdminAuthority(db, user, options.transaction);
  user = effectiveUser;

  if (!apiKeyWorkspaceMatches(user, wsId)) {
    const scope = user.developerWorkspaceId
      ? `scoped strictly to workspace ${user.developerWorkspaceId}`
      : 'not scoped to this workspace';
    throw new BulkRefusal(403, { error: `Forbidden: API key is ${scope}` });
  }

  let wsData = options.preflight?.workspace;
  if (!wsData) {
    const wsRef = db.collection('workspaces').doc(wsId);
    const wsDoc = options.transaction ? await options.transaction.get(wsRef) : await wsRef.get();
    if (!wsDoc.exists || (!isWorkspaceMemberData(wsDoc.data(), user, wsId) && !hasPlatformAdminOverride(user))) {
      throw new BulkRefusal(403, { error: 'Not a member' });
    }
    wsData = wsDoc.data();
  }

  const idempotencyKey = options.idempotencyKey;
  const scopedIdempotencyKey = idempotencyKey ? `${wsId}_${idempotencyKey}` : null;
  const payloadHash = scopedIdempotencyKey ? requestPayloadHash(options.hashOf ?? request) : undefined;

  // EG-9 / OPEN-3573: a statement line already imported (src/lib/statementLines.ts says when) is skipped, with the entry made for it in this request; the check is made again inside the transaction. The server matches statement rows by what they say even when no browser fingerprint was sent.
  let skippedDuplicates = 0;
  const statement = bankLines;
  if (bankLines.length > 0) {
    const had = await statementLinesHad(db, options.transaction ?? null, wsId, bankLines);
    const keep: typeof bankLines = [];
    const dropTx = new Set<string>();
    const sentTxIds = new Set((transactions || []).map(tx => tx.id));
    for (const [i, b] of bankLines.entries()) {
      if (had.has(i)) {
        // A line that only claims a match to an entry outside this request still goes on to the normal refusal.
        if (!b.importIdentity && b.matchedTransactionId && !sentTxIds.has(b.matchedTransactionId)) { keep.push(b); continue; }
        skippedDuplicates += 1;
        if (b.matchedTransactionId) dropTx.add(b.matchedTransactionId);
        continue;
      }
      keep.push(b);
    }
    bankLines = keep;
    if (dropTx.size) transactions = (transactions || []).filter(tx => !dropTx.has(tx.id));
    if (skippedDuplicates > 0 && (!transactions || transactions.length === 0) && !entityMutation && bankLines.length === 0) {
      return alreadyAnswered(noWrite({ status: 'ok', count: 0, skippedDuplicates }));
    }
  }

  if ((!Array.isArray(transactions) || transactions.length === 0) && !entityMutation && bankLines.length === 0) {
    return alreadyAnswered(noWrite({ status: 'ok', count: 0 }));
  }

  if (scopedIdempotencyKey && !options.skipLegacyReplayRead) {
    const replay = await readLegacyBulkReplay(db, user, scopedIdempotencyKey, payloadHash, Array.isArray(transactions) ? transactions.length : 0, {
      workspaceId: wsId,
      ...(entityMutation ? { entityMutation } : {}),
      transactionIds: (transactions || []).map(transaction => transaction.id).filter((id): id is string => typeof id === 'string' && Boolean(id)),
    }, options.transaction);
    if (replay) return alreadyAnswered(replay);
  }

  // Period lock, duplicate ID check, and account verification (TransactionValidator) for transactions
  const seenTxIds = new Set<string>();
  const validatedTransactions: Transaction[] = options.preflight ? [...options.preflight.transactions] : [];
  const validationSource = options.preflight?.transactions || transactions || [];
  const rawById = new Map<string, Record<string, unknown>>();
  for (const raw of validationSource) {
    // RV2: a bulk entry is hand-made too; the server alone marks an entry reversed or a correction of another
    const tx = options.preflight ? raw : stripServerOwnedEntryFields(raw);
    if (tx.id) {
      if (seenTxIds.has(tx.id)) {
        throw new BulkRefusal(400, { error: `Duplicate transaction ID '${tx.id}' in bulk request payload.` });
      }
      seenTxIds.add(tx.id);
      rawById.set(tx.id, raw as unknown as Record<string, unknown>);
    }
    tx.uid = user.uid;
    tx.workspaceId = wsId;
    if (!options.preflight) {
      try {
        const validatedTx = await TransactionValidator.validateAndPrepare(tx, {
          workspaceId: wsId,
          user,
          wsData,
        }, undefined, options.transaction);
        validatedTransactions.push(validatedTx);
      } catch (error) {
        if (error instanceof PostingInputError) throw new BulkRefusal(400, { error: error.message }, error.reason);
        throw error;
      }
    }
  }

  // BF-08 step 2: a delivery's cost entries are made by the delivery (Deliver on the order), never posted directly
  const delivery = validatedTransactions.find(tx => tx.metadata?.type === DELIVERY_COGS_TYPE || tx.metadata?.type === DELIVERY_RETURN_TYPE);
  if (delivery) throw new BulkRefusal(400, { error: 'Deliver goods from the order (Deliver), not as an entry', transactionId: delivery.id });

  // OPEN-148 (BL1b): an entry that is not posted cannot be saved cleared or reconciled against the bank
  for (const tx of validatedTransactions) {
    const unposted = settlesUnpostedRefusal(tx.id, null, unpostedRefusalEntry(rawById.get(tx.id) || {}, tx) as unknown as Record<string, unknown>);
    if (unposted) throw new BulkRefusal(409, { error: unposted, transactionId: tx.id });
  }

  // Z-12: a required label whose rule refuses stops an entry a person typed without it. Entries
  // made with bank lines imported in this request are saved and listed instead: an import never stops.
  const imported = new Set(bankLines.map(b => b.matchedTransactionId).filter(Boolean));
  const dimensions = Array.isArray(wsData?.dimensions) ? wsData.dimensions as DimensionDefinition[] : undefined;
  for (const tx of validatedTransactions) {
    const missing = imported.has(tx.id) ? [] : refusedLabels(tx, dimensions);
    if (missing.length > 0) throw new BulkRefusal(400, { error: refusedLabelsMessage(missing), transactionId: tx.id, missingLabels: missing });
  }

  // ONE database transaction: the document change, the ledger entries, stock moved by cost of
  // goods sold entries, and the idempotency record all commit together or not at all.
  const commit = async (t: FirestoreTransaction) => {
    let body: Record<string, unknown> = { status: 'ok', count: validatedTransactions.length, ...(skippedDuplicates ? { skippedDuplicates } : {}) };
    // S-09 & #1073 §2: pure approval transition metadata; dispatched via `internal.approval_notifications`
    let approvalNotice: {
      invoiceId: string;
      event: ApprovalEvent;
      invoiceSnapshot?: Record<string, unknown>;
    } | undefined;
    // Reads first
    // AUD-07: a replay is recognised first, before any other read or check, and only for the same
    // user and the same request
    const idempotencyRef = scopedIdempotencyKey ? db.collection('idempotencyKeys').doc(scopedIdempotencyKey) : null;
    if (idempotencyRef) {
      const replay = await t.get(idempotencyRef);
      if (replay.exists) {
        await authorizeLegacyBulkReplayAccess(
          db, user, wsId, entityMutation,
          validatedTransactions.map(transaction => transaction.id).filter((id): id is string => typeof id === 'string' && Boolean(id)),
          t, true,
        );
        try { assertSameRequest(replay.data(), user.uid, payloadHash); } catch (err) { throw new LedgerPostingError(409, errorMessage(err)); }
        return { result: noWrite(replay.data()?.body || body) };
      }
    }
    // Refresh even when there is no stored replay: a token captured before a revocation must not
    // authorize the write, and the marker must survive every downstream validation call.
    const effectiveUser = await refreshDirectoryAdminAuthority(db, user, t);
    user = effectiveUser;
    // AUD-08: the closing date as it is at commit — a month closed after the checks above but
    // before this save refuses the save instead of posting into the closed month
    const wsNow = (await t.get(db.collection('workspaces').doc(wsId))).data();
    // authority at commit: the role and membership as they are now, read in this transaction, so a
    // role taken away after the first check (middleware) cannot still let this save through
    if (!wsNow || (!isWorkspaceMemberData(wsNow, user, wsId) && !hasPlatformAdminOverride(user))
      || (!hasPlatformAdminOverride(user) && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(wsNow, user.uid)))) {
      throw new LedgerPostingError(403, 'You no longer have permission to change these books');
    }
    for (const tx of validatedTransactions) {
      const date = (tx as { date?: string }).date;
      if (date) {
        try { assertPostingOpen(date, wsNow as never, user.uid, worldValuesOfEntry(tx, wsNow as never)); } catch (err) { throw new LedgerPostingError(409, errorMessage(err)); }
      }
    }
    const entityRef = entityMutation ? db.collection(entityMutation.collection).doc(entityMutation.docId) : null;
    let existingEntity: Record<string, unknown> | undefined;
    if (entityRef) {
      const existingDoc = await t.get(entityRef);
      existingEntity = existingDoc.exists ? existingDoc.data() : undefined;
      if (existingDoc.exists && existingDoc.data()?.workspaceId !== wsId) {
        throw new LedgerPostingError(403, `Forbidden: Entity ${entityMutation.docId} does not belong to authorized workspace.`);
      }
    }
    // SEC-2: authority over a document does not grant authority over a different
    // workspace's customer/vendor. Check the merged record here, not only the
    // incoming fields or the preflight snapshot, before any ledger/audit write.
    if (entityRef && entityMutation.action !== 'delete'
      && ['invoices', 'bills', 'creditNotes', 'vendorCredits'].includes(entityMutation.collection)) {
      const document = { ...existingEntity, ...entityMutation.data };
      for (const [field, collection] of [['customerId', 'customers'], ['vendorId', 'vendors']] as const) {
        const parentId = document[field];
        if (typeof parentId !== 'string' || !parentId) continue;
        const parent = await t.get(db.collection(collection).doc(parentId));
        // Unresolved legacy/staged party IDs keep their existing behavior. A real
        // party (including one with a corrupt/missing workspace) must belong here.
        if (parent.exists && parent.data()?.workspaceId !== wsId) {
          throw new LedgerPostingError(403, 'The referenced party is not in this workspace.');
        }
      }
    }
    // EG-5: the credit limit (documentPostService), with what this transaction reads; fresh on each attempt
    const extra = options.beforeWrite ? await options.beforeWrite(t, { existingEntity, workspace: wsNow, user }) : {};
    // DEP-1: an invoice made from an estimate/order never takes the order past its total — the
    // invoices already made from it are read here, inside the save, so two people invoicing the
    // same order at once cannot both get through (a deposit is a payment, not an invoice)
    if (entityRef && entityMutation.collection === 'invoices' && (entityMutation.action === 'create' || entityMutation.action === 'update')) {
      const data = (entityMutation.data || {}) as { amountCents?: unknown; status?: unknown; metadata?: { convertedFromEstimateId?: unknown } };
      const estimateId = data.metadata?.convertedFromEstimateId ?? (existingEntity?.metadata as { convertedFromEstimateId?: unknown } | undefined)?.convertedFromEstimateId;
      const status = String(data.status ?? existingEntity?.status ?? '');
      if (typeof estimateId === 'string' && estimateId && status !== 'void' && status !== 'cancelled') {
        const est = await t.get(db.collection('estimates').doc(estimateId));
        if (est.exists && est.data()?.workspaceId === wsId) {
          const totalCents = Math.round(Number(est.data()?.amountCents) || 0);
          const made = await t.get(db.collection('invoices').where('workspaceId', '==', wsId).where('metadata.convertedFromEstimateId', '==', estimateId));
          const others = made.docs.filter(d => d.id !== entityMutation.docId && !['void', 'cancelled'].includes(String(d.data()?.status)))
            .reduce((sum, d) => sum + Math.round(Number(d.data()?.amountCents) || 0), 0);
          const thisCents = Math.round(Number(data.amountCents ?? existingEntity?.amountCents) || 0);
          if (totalCents > 0 && others + thisCents > totalCents) {
            throw new LedgerPostingError(409, `That is more than is left to invoice on this order (${csvMoneyIn(String(est.data()?.currency || wsData?.currency || ''))(Math.max(0, totalCents - others))} left)`);
          }
        }
      }
    }
    // INT-2 (BUG-03): one live posting per invoice, decided here on the server. The client builds the
    // reversal of the previous posting from what it has loaded; if that was out of date (another tab,
    // a retry after a lost answer) the invoice's live posting is still there and not reversed by this
    // request. Then: the very same posting again → this save already happened, answer as before and
    // write nothing; a different posting → refused, so the invoice is never counted twice.
    // the same for bills (INT-2 for bills): one live 'bill-accrual' per bill; and for the payment posted with
    // the document (INT-2 for payments): one live 'invoice-payment' / 'bill-payment' per document. Only when
    // every such entry of the request is already live and identical is it a replay; a stale save that adds or
    // changes one of them (e.g. marks the invoice paid from an old tab) is refused, never half-applied.
    const ACCRUAL_KINDS = [
      { type: 'invoice-accrual', key: 'invoiceId' }, { type: 'bill-accrual', key: 'billId' },
      { type: 'invoice-payment', key: 'invoiceId' }, { type: 'bill-payment', key: 'billId' },
      // audit F2 (5 Nov): one live issuance per customer or vendor credit too, so two saves built from the same old
      // state cannot both count the credit
      { type: 'credit-note-issuance', key: 'creditNoteId' }, { type: 'vendor-credit-issuance', key: 'vendorCreditId' },
    ] as const;
    const DOCUMENT_WORD: Record<string, string> = { invoiceId: 'invoice', billId: 'bill', creditNoteId: 'credit note', vendorCreditId: 'vendor credit' };
    const accruals = validatedTransactions.flatMap(tx => ACCRUAL_KINDS
      .filter(k => tx.metadata?.type === k.type && typeof (tx.metadata as Record<string, unknown> | undefined)?.[k.key] === 'string')
      .map(k => ({ tx, kind: k })));
    const same = (a: Transaction, b: Transaction) => a.date === b.date && Number(a.totalAmountCents) === Number(b.totalAmountCents)
      && JSON.stringify((a.lines || []).map(l => [l.accountId, l.amountCents])) === JSON.stringify((b.lines || []).map(l => [l.accountId, l.amountCents]));
    const replayedIds: string[] = [];
    let stale = '';
    for (const { tx: incoming, kind } of accruals) {
      const documentId = String((incoming.metadata as Record<string, unknown>)[kind.key]);
      const posted = await t.get(db.collection('transactions').where('workspaceId', '==', wsId).where(`metadata.${kind.key}`, '==', documentId));
      const docs = posted.docs.map(d => ({ id: d.id, ...(d.data() as Record<string, unknown>) })) as Array<Transaction & { id: string }>;
      const reversed = new Set([...docs, ...validatedTransactions]
        .filter(x => x.metadata?.isReversal).map(x => String(x.metadata?.reversesTxId || x.metadata?.reversedTransactionId || '')));
      const live = docs.filter(x => x.metadata?.type === kind.type && !x.metadata?.isReversal && isPostable(x) && !reversed.has(x.id));
      if (live.length === 1 && same(live[0], incoming)) replayedIds.push(live[0].id);
      else if (live.length > 0) stale = DOCUMENT_WORD[kind.key];
    }
    const creditSchema = entityMutation?.collection === 'creditNotes' ? CreditNoteSchema
      : entityMutation?.collection === 'vendorCredits' ? VendorCreditSchema : undefined;
    if (creditSchema && entityMutation.action !== 'delete') {
      const sent = { ...(entityMutation.data || {}), workspaceId: wsId };
      const parsed = (entityMutation.action === 'update' ? creditSchema.partial() : creditSchema).parse(sent);
      const fields = entityMutation.action === 'update'
        ? Object.entries(parsed).filter(([key]) => key in sent) : Object.entries(parsed);
      // Identical ledger lines alone do not make a changed document an identical retry.
      if (replayedIds.length > 0 && fields.some(([key, value]) => !isDeepStrictEqual(existingEntity?.[key], value))) {
        stale = 'credit';
      }
      const status = parsed.status ?? existingEntity?.status;
      if (status === 'draft' || status === 'void') {
        // audit F1 (Codex on #521): the credit as stored now, inside the save. An application or refund committed after
        // this save was built leaves less unused than the plan assumed; reversing the issuance then would undo money
        // that already moved, so the save is refused rather than half-applied.
        const storedRemaining = existingEntity?.remainingCents;
        const storedAmount = existingEntity?.amountCents;
        if (validatedTransactions.some(tx => tx.metadata?.isReversal)
          && typeof storedRemaining === 'number' && typeof storedAmount === 'number' && storedRemaining < storedAmount) {
          throw new LedgerPostingError(409, `This credit has been applied or refunded and can no longer ${status === 'void' ? 'be voided' : 'go back to draft'}.`);
        }
        const key = entityMutation.collection === 'creditNotes' ? 'creditNoteId' : 'vendorCreditId';
        const posted = await t.get(db.collection('transactions').where('workspaceId', '==', wsId).where(`metadata.${key}`, '==', entityMutation.docId));
        const docs = posted.docs.map(d => ({ id: d.id, ...d.data() }) as Transaction);
        const reversed = new Set([...docs, ...validatedTransactions].filter(isPostable)
          .filter(tx => tx.metadata?.isReversal)
          .map(tx => tx.metadata?.reversesTxId || tx.metadata?.reversedTransactionId));
        if (docs.some(tx => isPostable(tx) && !tx.metadata?.isReversal && !reversed.has(tx.id))) stale = 'credit';
      }
    }
    // some entries already live and the rest new: an old tab adding to a posted document
    if (!stale && replayedIds.length > 0 && replayedIds.length < accruals.length) stale = DOCUMENT_WORD[accruals[0].kind.key];
    // audit F2: a reversal of a posting that is already reversed (two stale voids, or two saves back to draft) would
    // take the document off the books twice; read here, inside the save
    if (!stale) {
      const targets = new Set<string>();
      for (const incoming of validatedTransactions) {
        const target = incoming.metadata?.isReversal ? String(incoming.metadata?.reversesTxId || incoming.metadata?.reversedTransactionId || '') : '';
        if (!target) continue;
        if (targets.has(target)) { stale = 'record'; break; }
        targets.add(target);
        for (const field of ['reversesTxId', 'reversedTransactionId']) {
          const earlier = await t.get(db.collection('transactions').where('workspaceId', '==', wsId).where(`metadata.${field}`, '==', target));
          if (earlier.docs.some(d => isPostable({ id: d.id, ...d.data() } as Transaction))) { stale = 'record'; break; }
        }
        if (stale) break;
      }
    }
    if (stale) throw new LedgerPostingError(409, `This ${stale} was changed or posted elsewhere (another tab or an earlier save). Reload it and save again.`);
    if (replayedIds.length > 0) {
      return { result: noWrite({ status: 'ok', count: 0, replayed: true, transactionIds: replayedIds }) };
    }
    // EG-4: the budget control as the workspace has it now, after a replay is recognised (a replay adds nothing)
    let budgetWarnings: BudgetWarning[];
    const freshBudgetWarnings = await budgetWarningsFor(db, wsId, wsNow, validatedTransactions, t);
    try { budgetWarnings = enforceBudgetControl(wsNow, freshBudgetWarnings); } catch (err) {
      if (err instanceof BudgetBlocked) throw new BulkRefusal(409, { error: err.message, code: 'OVER_BUDGET', budgetWarnings: err.warnings });
      throw err;
    }
    const refs = validatedTransactions.map(tx => db.collection('transactions').doc(tx.id));
    if (refs.length > 0) {
      const snaps = await t.getAll(...refs);
      const taken = snaps.find((s) => s.exists);
      if (taken) throw new LedgerPostingError(409, `Transaction ${taken.id} already exists`);
    }
    const ensureAccounts = validatedTransactions.length > 0 ? (options.preflight?.ensureAccounts || []) : [];
    const missingEnsureAccounts: ChartAccount[] = [];
    for (const acc of ensureAccounts) {
      const snap = await t.get(db.collection('chartAccounts').doc(acc.id));
      if (!snap.exists) missingEnsureAccounts.push(acc);
    }
    // BF-08: where deliveries ship the goods, an invoice made from no order ships its own; the one
    // saved here may not be stored yet, so whether it came from an order is read as DEP-1 reads it above
    const savingInvoice = entityRef && entityMutation.collection === 'invoices' && entityMutation.action !== 'delete'
      ? {
        invoiceId: entityMutation.docId,
        fromOrder: Boolean((entityMutation.data?.metadata as { convertedFromEstimateId?: unknown } | undefined)?.convertedFromEstimateId
          ?? (existingEntity?.metadata as { convertedFromEstimateId?: unknown } | undefined)?.convertedFromEstimateId),
      }
      : undefined;
    const stock = await prepareStockMoves(db, t, wsId, validatedTransactions, savingInvoice);
    const bankLineRefs = bankLines.map(b => db.collection('bankLines').doc(b.id));
    if (bankLineRefs.length > 0) {
      const takenLine = (await t.getAll(...bankLineRefs)).find((snap: { exists: boolean }) => snap.exists);
      if (takenLine) throw new LedgerPostingError(409, `Bank line ${takenLine.id} already exists`);
      const postedIds = new Set(validatedTransactions.map(tx => tx.id));
      const unknown = bankLines.find(b => b.matchedTransactionId && !postedIds.has(b.matchedTransactionId));
      if (unknown) throw new LedgerPostingError(400, `Bank line ${unknown.id} points to a transaction outside this request`);
      // OPEN-148 (BL1b): an imported line counts as matched only against a posted entry. A line whose entry is
      // saved as a draft (an AI categorisation awaiting review) is stored pending with that entry as its
      // suggestion. The user approves the draft in the Inbox, then matches the line to the posted entry;
      // matching alone does not post the draft.
      const unpostedIds = new Set(validatedTransactions.filter(tx => !isPostable(tx)).map(tx => tx.id));
      if (unpostedIds.size > 0) {
        bankLines = bankLines.map(b => (b.status === 'matched' && b.matchedTransactionId && unpostedIds.has(b.matchedTransactionId)
          ? { ...b, status: 'pending' as const } : b));
      }
    }
    if ((await statementLinesHad(db, t, wsId, statement)).size > skippedDuplicates) {
      throw new LedgerPostingError(409, 'Some of these statement lines were imported meanwhile. Import the file again; lines already there are skipped.');
    }
    bankLines = await linesInAccountMoney(db, t, wsId, bookCurrencyFrom(wsNow as never) ?? '', bankLines);
    // EG-9: the bank rules suggest an account, a contact and labels for each new pending line (never posted)
    const ruleSuggestions = await prepareBankRuleSuggestions(db, t, wsId, bankLines);

    // Every money path refreshes the stored customer balance inside this same transaction, before any write.
    const balanceTargets: Array<{ customerId: string; overlay?: import('../../areas/accounting/server/contactBalanceRefresh').ContactBalanceOverlay }> = [];
    if (entityRef && entityMutation && (entityMutation.collection === 'invoices' || entityMutation.collection === 'creditNotes')) {
      const data = entityMutation.data || {};
      const full = { ...(existingEntity || {}), ...data, id: entityMutation.docId, workspaceId: wsId };
      const customers = new Set<string>();
      const before = typeof existingEntity?.customerId === 'string' ? existingEntity.customerId : '';
      const after = entityMutation.action === 'delete' ? '' : typeof data.customerId === 'string' ? data.customerId : before;
      if (before) customers.add(before);
      if (after) customers.add(after);
      for (const customerId of customers) {
        const doc = entityMutation.action === 'delete'
          ? { id: entityMutation.docId, data: null }
          : { id: entityMutation.docId, data: full, merge: false };
        balanceTargets.push({
          customerId,
          overlay: entityMutation.collection === 'invoices' ? { invoices: [doc] } : { creditNotes: [doc] },
        });
      }
    }
    for (const tx of validatedTransactions) {
      const customerId = typeof tx.metadata?.customerId === 'string' ? tx.metadata.customerId : '';
      if (customerId) balanceTargets.push({ customerId, overlay: { transactions: [{ id: tx.id, data: tx as unknown as Record<string, unknown> }] } });
    }
    const contactRefreshPlans: ContactBalancePlan[] = balanceTargets.length > 0
      ? await prepareCustomerBalanceRefreshes(db, t, wsId, balanceTargets, wsNow)
      : [];

    // Writes
    if (entityRef && (entityMutation.action === 'create' || entityMutation.action === 'update')) {
      const schemaMap: Record<string, z.ZodObject<z.ZodRawShape>> = { invoices: InvoiceSchema, bills: BillSchema, orders: OrderSchema, projects: ProjectSchema, creditNotes: CreditNoteSchema, vendorCredits: VendorCreditSchema };
      const unsubmitted = entityMutation.collection === 'bills' && entityMutation.data?.status === 'draft' && isClaimDraft(entityMutation.data);
      // a receipt photographed on the phone is kept before anybody said who paid (G-18): the one bill without a supplier
      const schema: z.ZodObject<z.ZodRawShape> | undefined = unsubmitted ? BillSchema.partial({ vendorId: true }) : schemaMap[entityMutation.collection];
      if (!schema) throw new Error(`Forbidden: No schema for entityMutation collection '${entityMutation.collection}'.`);
      // An update sends only the changed fields: check those, and never fill in defaults for the rest.
      // A FieldValue.delete() sentinel clears a stored optional field; it is not parsed as a field value.
      const rawData = entityMutation.data || {};
      const deletedFields = entityMutation.action === 'update'
        ? Object.entries(rawData).filter(([, value]) => value instanceof FieldValue && value.kind === 'delete').map(([key]) => key)
        : [];
      const liveData = deletedFields.length
        ? Object.fromEntries(Object.entries(rawData).filter(([key]) => !deletedFields.includes(key)))
        : rawData;
      const sent = { ...liveData, workspaceId: wsId };
      const parsed = (entityMutation.action === 'update' ? schema.partial() : schema).parse(sent);
      const validatedData = entityMutation.action === 'update' ? Object.fromEntries(Object.entries(parsed).filter(([k]) => k in sent)) : parsed;
      for (const field of deletedFields) (validatedData as Record<string, unknown>)[field] = FieldValue.delete();
      // who approved an invoice or a bill is decided here, not by the request (BE-04, L-191, G-19 #893;
      // A8-006: use fresh in-tx wsNow)
      if (entityMutation.collection === 'bills') keepStoredBillApproval(validatedData, existingEntity);
      try {
        if (entityMutation.collection === 'invoices') {
          Object.assign(validatedData, serverApproval(existingEntity, validatedData, wsNow || {}, user.uid, new Date().toISOString()));
          const event = approvalEvent(existingEntity?.approval as InvoiceApprovalRecord | undefined, validatedData.approval as InvoiceApprovalRecord | undefined);
          if (event && entityRef) {
            const mergedInv = { ...(existingEntity || {}), ...validatedData };
            approvalNotice = {
              invoiceId: entityRef.id,
              event,
              invoiceSnapshot: {
                workspaceId: wsId,
                number: mergedInv.number,
                customerName: mergedInv.customerName,
                amountCents: mergedInv.amountCents,
                currency: mergedInv.currency,
                approval: validatedData.approval,
              },
            };
          }
        } else if (entityMutation.collection === 'bills') {
          Object.assign(validatedData, serverBillApproval(existingEntity, validatedData, wsNow || {}, user.uid, new Date().toISOString()));
        }
      } catch (err) {
        if (err instanceof ApprovalRefused) throw new LedgerPostingError(403, err.message);
        throw err;
      }
      if (extra.metadata) validatedData.metadata = { ...((existingEntity?.metadata as object) || {}), ...((validatedData.metadata as object) || {}), ...extra.metadata };
      // the pay link's code is made and kept by the server (publicLinkCodes.ts)
      if (entityMutation.collection === 'invoices') delete (validatedData as Record<string, unknown>).paymentToken;
      t.set(entityRef, { ...validatedData, uid: user.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    } else if (entityRef && entityMutation.action === 'delete') {
      t.delete(entityRef);
      // its pay link goes with it: an invoice made later under the same id is not opened by the old one
      if (entityMutation.collection === 'invoices') t.delete(linkRowRef(db, 'invoice', entityRef.id));
      // what was deleted, kept in the audit trail with the deletion itself (CA-10)
      if (existingEntity) {
        await writeServerAuditLog({
          workspaceId: wsId, uid: user.uid, email: user.email, action: 'DOCUMENT_DELETED',
          entityType: entityMutation.collection, entityId: entityRef.id,
          details: { description: deletionSentence(entityMutation.collection, entityRef.id, existingEntity, wsData?.currency), deleted: deletionSnapshot(existingEntity) },
        }, { db, tx: t });
      }
    }
    for (const acc of missingEnsureAccounts) {
      t.set(db.collection('chartAccounts').doc(acc.id), { ...acc, workspaceId: wsId });
    }
    // an entry made from a line of the statement in this same request names that line
    const lineOf = new Map(bankLines.flatMap(b => (b.matchedTransactionId ? [[b.matchedTransactionId, b.id] as const] : [])));
    validatedTransactions.forEach((tx, j) => {
      const entry = { ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
      const line = lineOf.get(tx.id);
      t.create(refs[j], line ? withPersonOrigin({ via: 'bank_line', from: { kind: 'bankLine', id: line } }, () => withOrigin(entry)) : withOrigin(entry));
    });
    stock.apply();
    extra.write?.();
    // B-5 (docs/design/B-5-bank-line-provenance.md): the server records where the line came from and the
    // import it arrived in; the file name and row stay as the browser reported them
    const importBatchId = bankLines.length ? `imp_${randomBytes(9).toString('hex')}` : '';
    bankLines.forEach((b, j) => t.create(bankLineRefs[j], { ...b, ...ruleSuggestions.fieldsFor(b), matchedTransactionId: b.matchedTransactionId ?? null, source: 'statement_import', importBatchId, workspaceId: wsId, uid: user.uid, createdAt: new Date().toISOString() }));
    ruleSuggestions.apply();
    if (stock.warnings.length > 0) body = { ...body, warnings: stock.warnings };
    if (extra.body) {
      const mergedWarnings = [
        ...(Array.isArray(body.warnings) ? body.warnings : []),
        ...(Array.isArray(extra.body.warnings) ? extra.body.warnings : []),
      ];
      body = { ...body, ...extra.body };
      if (mergedWarnings.length > 0) body.warnings = mergedWarnings;
    }
    if (budgetWarnings.length > 0) body = { ...body, budgetWarnings };
    if (extra.audit) await writeServerAuditLog(extra.audit, { db, tx: t });
    if (idempotencyRef) t.set(idempotencyRef, { createdAt: FieldValue.serverTimestamp(), code: 200, body, workspaceId: wsId, actor: user.uid, payloadHash });
    stageCustomerBalanceRefresh(t, contactRefreshPlans);
    return {
      result: {
        body,
        transactions: validatedTransactions,
        committed: true,
        ...(approvalNotice ? { approvalNotice } : {}),
      },
    };
  };
  return {
    transactions: validatedTransactions,
    bankLineCount: bankLines.length,
    async execute({ transaction, user: currentUser } = {}) {
      // The prepared plan belongs to one request. Refresh its captured caller from the command's
      // commit context before any transaction-time authority or audit decision uses it.
      if (currentUser) user = currentUser;
      const { result } = transaction ? await commit(transaction) : await db.runTransaction(commit);
      return result;
    },
  };
}

/** Existing document callers may supply a command-owned transaction plus their outside preflight. */
export async function commitLedgerBulk(db: Firestore, user: RequestUser, request: BulkRequest, options: LedgerBulkCommitOptions = {}): Promise<BulkResult> {
  if (options.transaction && !options.preflight) {
    throw new Error('A command-owned ledger transaction requires its read-only preflight result');
  }
  const plan = await prepareLedgerBulkCommit(db, user, request, { ...options, skipLegacyReplayRead: Boolean(options.transaction) });
  return plan.execute(options);
}
