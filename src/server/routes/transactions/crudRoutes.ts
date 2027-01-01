import { booksCurrency } from '../../../lib/bookCurrency';
import { isForbidden } from '../../http/serverKit';
import express from 'express';
import { LabelFilterError, matchesLabelFilters, parseLabelFilters, type LabelDef } from '../../../lib/labelQueryFilter';
import { BudgetBlocked, budgetWarningsFor, enforceBudgetControl, type BudgetWarning } from '../../services/budgetGuard';
import { ledgerCreate } from '../../services/ledgerDoor';
import { FieldValue } from '../../db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { TransactionSchema } from '../../../schemas';
import type { Transaction, TransactionLine } from '../../../types';
import { getDb, isWorkspaceMemberData, validateWorkspaceMember } from '../../db/firestore';
import type { DocumentData, Firestore } from '../../db/firestore';
import { getAbsoluteTotal, isPostable } from '../../../lib/txFilters';
import { executeCommand, withLegacyInputIdempotencyHash } from '../../utils/commandExecutor';
import { executeLegacyCommand } from '../../../areas/accounting/server/legacyCommand';
import { ledgerInputRefusal, loadLedgerChart } from '../../../areas/accounting/server/inputValueChecks';
import { journalDeleteCommand, journalEditCommand } from '../../commands/journalEdit';
import type { CommandExecutionOutcome } from '../../commands/types';
import { deriveScopedOperationKey, extractCanonicalOperationId } from '../../utils/idempotency';
import { requirePlanCapacity } from '../../middleware/planCapacity';
import { roleInWorkspace } from '../../middleware/requireLedgerWriter';
import { requireOpenPeriod } from '../../middleware/periodLock';
import { writeServerAuditLog } from '../../services/auditLogService';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../../lib/periodLock';
import { errorMessage, HttpError, requestUser } from '../../auth/requestUser';
import { enforceDoubleEntrySafety, ifMatchVersion } from './helpers';
import { FieldsError, parseFields, pickFields } from '../../http/sparseFields';
import { refusedLabels, refusedLabelsMessage } from '../../../lib/requiredLabels';
import { documentPostedByServer } from '../../services/serverPostedDocuments';
import { journalLineVendorRefusal } from '../../../areas/accounting/server/journalLineVendorRefusal';
import { stripServerOwnedEntryFields, unpostedRefusalEntry } from '../../services/ledgerEditGuards';
import { asManualJournal } from '../../journalEntryClass';
import { refuseEntryFromBilledFile } from '../../services/billSourceGuard';
import { settlesUnpostedRefusal } from '../../../areas/banking/server/reconciliationAudit';
import { duplicateMessage, findDuplicate, journalDuplicateCandidate } from '../../../areas/accounting/server/duplicateDetector';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../../areas/accounting/server/contactBalanceRefresh';
import { mayPostEntries } from '../../http/ledgerWriter';
import { directoryAuthorityOf, hasPlatformAdminOverride } from '../../../areas/platform/server/platformAdminDirectory';
import { hasFreshPlatformAdminOverride } from '../../services/adminStepUpService';

function journalEditError(outcome: Exclude<CommandExecutionOutcome, { ok: true }>): { status: number; body: unknown } {
  const error = outcome.error as { currentTransaction?: unknown; missingLabels?: unknown } | undefined;
  const message = error ? errorMessage(error) : outcome.message;
  if (message === 'version_conflict') return { status: outcome.status, body: { error: message, message: 'This transaction was modified by another user.', currentTransaction: error?.currentTransaction } };
  // this legacy route has always answered a closed period with 400; the named commands now say 409 (AUP-25)
  if (outcome.code === 'PERIOD_LOCKED') return { status: 400, body: { error: message } };
  const status = outcome.status === 500 ? (message.includes('Forbidden') || message === 'Not a member' || message === 'Workspace mismatch' ? 403 : 400) : outcome.status;
  return { status, body: { error: message, ...(error?.missingLabels ? { missingLabels: error.missingLabels } : {}) } };
}

/**
 * Audit F3: what a journal save checks inside its own transaction, against the workspace as it is now: the actor is
 * still a member, and every date the save touches is open for them (hard close, or the soft close for their role).
 */
function assertStillOpen(ws: DocumentData | undefined, user: import('../../../areas/platform/server/platformAdminDirectory').DirectoryAdminUser, workspaceId: string, dates: Array<string | null | undefined>, entries: Array<Parameters<typeof worldValuesOfEntry>[0]> = []): void {
  if (!isWorkspaceMemberData(ws, user, workspaceId) && !hasPlatformAdminOverride(user)) throw new HttpError('Not a member', 403);
  if (!mayPostEntries(ws, user, workspaceId)) throw new HttpError('Only owners, accountants and bookkeepers post entries', 403);
  const worlds = entries.flatMap(entry => worldValuesOfEntry(entry, ws));
  for (const date of dates) {
    const lock = date ? postingLock(date, ws, user.uid, worlds) : null;
    if (lock) throw new HttpError(lockMessage(date, lock), 400);
  }
}

/** Evidence links are an owner/accountant act, checked before prepare and again inside the save. */
function assertEvidenceLinkRole(ws: DocumentData | undefined, user: import('../../../areas/platform/server/platformAdminDirectory').DirectoryAdminUser): void {
  const role = roleInWorkspace(ws, user.uid);
  if (!hasFreshPlatformAdminOverride(user) && role !== 'owner' && role !== 'accountant') {
    throw Object.assign(new HttpError('Only an owner or accountant can link accounting evidence to a journal entry.', 403), { code: 'ROLE_REQUIRED' });
  }
}

type BeforeEvidenceLinkSave = (workspaceId: string, uid: string) => Promise<void> | void;
let beforeEvidenceLinkSaveForTests: BeforeEvidenceLinkSave | null = null;
/** Test-only pause between prepare and the save, to prove the role is read again inside the transaction. */
export function setBeforeEvidenceLinkSaveForTests(hook: BeforeEvidenceLinkSave | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setBeforeEvidenceLinkSaveForTests is for tests only');
  beforeEvidenceLinkSaveForTests = hook;
}

/**
 * Authorize the books before the legacy capacity and period middleware reads a target. The target
 * read is only used to discover its workspace; no target or workspace data is returned here. The
 * command still repeats membership, role, target and period checks in its own transaction.
 */
export async function authorizeTransactionMutation(req: express.Request, res: express.Response, next: express.NextFunction, db: Firestore = getDb()): Promise<void> {
  let user = requestUser(req);
  if (!user?.uid) return next();
  // A token may contain a stale platform-admin marker. Refresh once for this route rather than
  // treating that claim as a substitute for current directory authority.
  if (user.platformAdminDirectoryChecked) {
    const { refreshDirectoryAdminAuthority } = await import('../../../areas/platform/server/platformAdminDirectory');
    user = await refreshDirectoryAdminAuthority(db, user);
  }
  const candidates = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim() && !value.includes('/') && !value.includes('\0')) candidates.add(value.trim());
  };
  add(req.body?.workspaceId);
  add(req.body?.transaction?.workspaceId);
  add(req.query?.workspaceId);
  add(req.params?.workspaceId);
  add(user.developerWorkspaceId);
  const id = req.params?.id || req.params?.transactionId;
  let targetExists = false;
  if (id) {
    const target = await db.collection('transactions').doc(String(id)).get();
    targetExists = target.exists;
    add(target.data()?.workspaceId);
  }
  if (candidates.size === 0) return next();

  let effectiveUser = user;
  let missingWorkspace = false;
  try {
    for (const workspaceId of candidates) {
      const { data, user: currentUser } = await validateWorkspaceMember(db, workspaceId, user, { allowPlatformAdmin: true });
      effectiveUser = currentUser;
      if (!mayPostEntries(data, currentUser, workspaceId)) {
        res.status(403).json({ error: 'Forbidden workspace access' });
        return;
      }
    }
  } catch (error) {
    if (/workspace not found/i.test(errorMessage(error))) missingWorkspace = true;
    // A missing target must retain the downstream 404, while every existing target owned by another
    // workspace is refused without disclosing whether that target exists.
    if (!missingWorkspace) {
      res.status(403).json({ error: 'Forbidden workspace access' });
      return;
    }
  }
  // A missing target retains the downstream 404. If the target exists, or this is a create with no
  // target, refusing the missing workspace here preserves the established 403 instead of letting a
  // second workspace validation escape as an unstatused server error. Do not re-read that workspace:
  // it is already known to be absent, and doing so can disclose or expose inconsistent target state.
  if (missingWorkspace && (!id || targetExists)) {
    res.status(403).json({ error: 'Forbidden workspace access' });
    return;
  }
  (req as express.Request & { user: typeof effectiveUser }).user = effectiveUser;
  return next();
}

/** Read, create, edit and delete one entry. Part of /api/v1/transactions (F-06), registered in the original order. */
export function registerTransactionCrudRoutes(transactionRouter: express.Router): void {
  transactionRouter.get('/', async (req, res) => {
    try {
      const user = requestUser(req);
      const workspaceId = (req.query.workspaceId as string) || user.developerWorkspaceId;
      if (!workspaceId) return res.status(400).json({ error: "Missing workspaceId query parameters" });

      if (user.developerWorkspaceId && user.developerWorkspaceId !== workspaceId) {
        return res.status(403).json({ error: `Forbidden: API key is scoped strictly to workspace ${user.developerWorkspaceId}` });
      }

      const db = getDb();
      const { wsDoc, user: currentUser } = await validateWorkspaceMember(db, workspaceId, user, { allowPlatformAdmin: true });
      (req as express.Request & { user: typeof currentUser }).user = currentUser;

      // #827: a query parameter without a name is a malformed request, not an ignorable one
      if (Object.prototype.hasOwnProperty.call(req.query, '')) return res.status(400).json({ error: 'A query parameter has no name' });
      const { startDate, endDate, accountId, limit, cursor } = req.query;
      // Z-04: ?fields=date,description,… returns only those fields (and the id)
      let fields: string[] | null;
      try { fields = parseFields(req.query.fields); } catch (err) {
        if (err instanceof FieldsError) return res.status(400).json({ error: err.message });
        throw err;
      }

      // EU-E9: ?label.<name>=<value>, the workspace's own labels only
      let labelFilters: Record<string, string>;
      try { labelFilters = parseLabelFilters(req.query as Record<string, unknown>, ((wsDoc.data()?.dimensions || []) as LabelDef[]).filter(d => d && d.id !== 'category')); } catch (err) {
        if (err instanceof LabelFilterError) return res.status(400).json({ error: err.message });
        throw err;
      }
      const filtering = Boolean(accountId) || Object.keys(labelFilters).length > 0;

      let queryFn = db.collection("transactions").where("workspaceId", "==", workspaceId);
    
      // HushLedger-style cursor + ledger revision pagination
      queryFn = queryFn.orderBy("date", "desc").orderBy("__name__", "desc");
    
      if (startDate) queryFn = queryFn.where("date", ">=", startDate as string);
      if (endDate) queryFn = queryFn.where("date", "<=", endDate as string);
    
      if (cursor) {
        const cursorId = typeof cursor === 'string' ? cursor : '';
        const cursorDoc = cursorId ? await db.collection("transactions").doc(cursorId).get() : null;
        if (!cursorDoc?.exists || cursorDoc.data()?.workspaceId !== workspaceId) {
          return res.status(400).json({ error: 'Invalid cursor' });
        }
        queryFn = queryFn.startAfter(cursorDoc);
      }
    
      const maxLimit = Math.max(1, Number.parseInt(limit as string, 10) || 100);
      const fetchLimit = filtering ? 1000 : Math.min(maxLimit, 1000);
      queryFn = queryFn.limit(fetchLimit);

      const transactionsSnap = await queryFn.get();
      let transactions = transactionsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

      // ARCH-5: an account and labels asked together must meet on the same line
      if (Object.keys(labelFilters).length) {
        transactions = transactions.filter((t: DocumentData) => matchesLabelFilters(t, labelFilters, accountId ? String(accountId) : undefined));
      } else if (accountId) {
        transactions = transactions.filter((t: DocumentData) => t.lines?.some((l: TransactionLine) => l.accountId === accountId));
      }

      const nextCursor = transactionsSnap.docs.length === fetchLimit 
        ? transactionsSnap.docs[transactionsSnap.docs.length - 1].id 
        : null;

      res.json({
        status: "success",
        workspaceId,
        transactionsCount: transactions.length,
        nextCursor,
        transactions: pickFields(transactions as Array<Record<string, unknown>>, fields)
      });
    } catch (err) {
      if (isForbidden(errorMessage(err)) || /Unauthorized|not a member|workspace not found/i.test(errorMessage(err))) return res.status(403).json({ error: "Forbidden workspace access" });
      console.error('[TRANSACTION ROUTE ERROR]', err);
      res.status(500).json({ error: "An unexpected internal server error occurred." });
    }
  });

  transactionRouter.post('/', authorizeTransactionMutation, requirePlanCapacity('transactions'), requireOpenPeriod('transactions'), enforceDoubleEntrySafety, async (req, res) => {
    const { transaction } = req.body || {};
    const rawDocumentId = req.body?.documentId;
    const evidenceDocumentId = typeof rawDocumentId === 'string' && rawDocumentId.trim() ? rawDocumentId.trim() : undefined;
    const workspaceId = transaction?.workspaceId || req.body?.workspaceId;
    if (!workspaceId) {
      return res.status(400).json({ status: 'error', message: 'Workspace ID is required' });
    }

    // EG-4 (review 4366372413): the entry is checked and prepared BEFORE the command's transaction, and that one
    // prepared entry is both what the budget check reads and what is saved. Its reads (the workspace, the chart, the
    // budget figures) go through the pool, never while the transaction holds a connection.
    const user = requestUser(req);
    const db = getDb();
    // a completed command is replayed before any check that depends on today's settings (label rules,
    // budgets): a client recovering a lost answer gets the saved result, not a refusal
    const operationId = extractCanonicalOperationId(req);
    if (operationId) {
      const done = (await db.collection('idempotencyKeys').doc(deriveScopedOperationKey(String(workspaceId).trim(), 'TRANSACTION_CREATE', operationId)).get()).data();
      if (done?.status === 'success') {
        return executeLegacyCommand(req, res, workspaceId, 'TRANSACTION_CREATE', async () => { throw new HttpError('The operation was not replayed', 409); });
      }
    }
    let validatedTx: Transaction;
    let journalWarning: string | undefined;
    try {
      if (!transaction || !transaction.workspaceId) throw new HttpError('Invalid payload', 400);
      // a copy: req.body stays the client's JSON, which the idempotency fingerprint is computed from
      // RV2: a hand-made entry never arrives already reversed or tied to an entry it does not correct
      const draft = { ...stripServerOwnedEntryFields(transaction), uid: user.uid };
      // worked out again in the books' currency when the entry is checked (TransactionValidator)
      if (!draft.totalAmountCents) draft.totalAmountCents = getAbsoluteTotal(draft, undefined);
      const parsed = TransactionSchema.safeParse(draft);
      if (!parsed.success) throw Object.assign(new HttpError('Schema validation failed', 400), { details: parsed.error.issues });
      const docKey = documentPostedByServer({ transactions: [parsed.data] });
      if (docKey) throw new HttpError(`${docKey} are saved and posted by the server: POST /api/v1/documents/:type/:id/post with the document`, 400);
      const transactionToSave = { ...parsed.data, id: parsed.data.id || db.collection("transactions").doc().id } as Transaction;
      const { data: wsData, user: currentUser } = await validateWorkspaceMember(db, transactionToSave.workspaceId, user, { allowPlatformAdmin: true });
      const vendorProblem = await journalLineVendorRefusal(db, transactionToSave.workspaceId, parsed.data);
      if (vendorProblem) throw Object.assign(new HttpError(vendorProblem.message, vendorProblem.status), { code: vendorProblem.code });
      if (evidenceDocumentId) {
        if (evidenceDocumentId.includes('/') || evidenceDocumentId.includes('\0')) throw new HttpError('Invalid documentId', 400);
        assertEvidenceLinkRole(wsData, currentUser);
      }
      const inputRefusal = await ledgerInputRefusal(db, transactionToSave.workspaceId, transactionToSave as unknown as Record<string, unknown>);
      if (inputRefusal) throw Object.assign(new HttpError(inputRefusal.message, inputRefusal.status), { code: inputRefusal.code, details: inputRefusal.details });
      validatedTx = await TransactionValidator.validateAndPrepare(transactionToSave, { workspaceId: transactionToSave.workspaceId, user: directoryAuthorityOf(currentUser), wsData });
      // Z-12: a required label whose rule refuses
      const missing = refusedLabels(validatedTx, wsData?.dimensions);
      if (missing.length > 0) throw new HttpError(refusedLabelsMessage(missing), 400);
      // OPEN-148 (BL1b): a new entry that is not posted cannot arrive cleared or reconciled
      const unposted = settlesUnpostedRefusal(String(validatedTx.id), null, unpostedRefusalEntry(transaction as Record<string, unknown>, validatedTx) as unknown as DocumentData);
      if (unposted) throw new HttpError(unposted, 409);
      const duplicate = await findDuplicate(db, validatedTx.workspaceId, journalDuplicateCandidate(validatedTx, booksCurrency(wsData ?? {})));
      if (duplicate) journalWarning = duplicateMessage(duplicate);
    } catch (err) {
      // answered as executeLegacyCommand answers a refusal (an unexpected error: 500 without its words)
      const status = (err as { status?: number }).status || 500;
      if (status >= 500) { console.error('[TRANSACTION_CREATE] prepare failed:', err); return res.status(status).json({ status: 'error', message: 'An internal server error occurred.' }); }
      const code = (err as { code?: unknown }).code;
      return res.status(status).json({ status: 'error', message: errorMessage(err), ...(typeof code === 'string' ? { code } : {}), details: (err as { details?: unknown }).details });
    }
    if (evidenceDocumentId && beforeEvidenceLinkSaveForTests) {
      await beforeEvidenceLinkSaveForTests(validatedTx.workspaceId, user.uid);
    }
    let budgetWarnings: BudgetWarning[] = [];
    return executeLegacyCommand(req, res, workspaceId, 'TRANSACTION_CREATE', async (ctx, t) => {
      const user = ctx.user;
      // the budget control as the workspace has it at commit (warn by default, 409 when it blocks)
      const wsNow = (await t.get(db.collection('workspaces').doc(validatedTx.workspaceId))).data();
      // audit F3 (5 Nov): membership and the closed period as the workspace has them now, inside the save; the
      // entry was prepared against an earlier read, and the month may have been closed in between
      assertStillOpen(wsNow, user, validatedTx.workspaceId, [validatedTx.date], [validatedTx]);
      if (evidenceDocumentId) assertEvidenceLinkRole(wsNow, user);
      const freshWarnings = await budgetWarningsFor(db, validatedTx.workspaceId, wsNow, [validatedTx], t);
      try { budgetWarnings = enforceBudgetControl(wsNow, freshWarnings); } catch (err) {
        if (err instanceof BudgetBlocked) throw new HttpError(err.message, 409);
        throw err;
      }
      // Execute atomic validation and create inside the single command transaction boundary
      const txRef = db.collection('transactions').doc(validatedTx.id);
      const doc = await t.get(txRef);
      if (doc.exists) {
        throw new HttpError('Duplicate request processing: Transaction ID already exists', 409);
      }
      await refuseEntryFromBilledFile(db, t, { ...validatedTx });
      let clearDeleteAfter = false;
      if (evidenceDocumentId) {
        const rawReversal = (transaction as Record<string, unknown> | undefined)?.reversalEventId;
        if (rawReversal || validatedTx.reversalEventId || validatedTx.type === 'reversal'
          || validatedTx.metadata?.isReversal === true || !isPostable(validatedTx)) {
          throw Object.assign(new HttpError('That journal entry is not posted in these books.', 409), { code: 'LINK_TARGET_NOT_FOUND' });
        }
        const docSnap = await t.get(db.collection('documents').doc(evidenceDocumentId));
        const docData = docSnap.data() as Record<string, unknown> | undefined;
        if (!docSnap.exists || docData?.workspaceId !== validatedTx.workspaceId) {
          throw Object.assign(new HttpError('That document is not in this workspace.', 409), { code: 'LINK_TARGET_NOT_FOUND' });
        }
        if ((docData.kind !== undefined && docData.kind !== null && docData.kind !== '')
          || (typeof docData.linkedTransactionId === 'string' && docData.linkedTransactionId && docData.linkedTransactionId !== validatedTx.id)) {
          throw Object.assign(new HttpError('That document cannot be linked to this journal entry.', 409), { code: 'CONFLICT' });
        }
        clearDeleteAfter = docData.deleteAfter != null;
      }

      const balancePlans: ContactBalancePlan[] = typeof validatedTx.metadata?.customerId === 'string' && validatedTx.metadata.customerId
        ? await prepareCustomerBalanceRefreshes(db, t, validatedTx.workspaceId, [{
          customerId: validatedTx.metadata.customerId,
          overlay: { transactions: [{ id: validatedTx.id, data: validatedTx as unknown as Record<string, unknown> }] },
        }], wsNow) : [];
      // QT1: a gated journal create stamps the entry, so the API quota counts what it saved
      ledgerCreate(t, txRef, asManualJournal({
        ...validatedTx,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      }));
      if (evidenceDocumentId) {
        t.update(db.collection('documents').doc(evidenceDocumentId), {
          linkedTransactionId: validatedTx.id,
          ...(clearDeleteAfter ? { deleteAfter: null } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
        await writeServerAuditLog({
          workspaceId: validatedTx.workspaceId,
          uid: user.uid,
          email: user.email,
          action: 'DOCUMENT_LINKED',
          entityType: 'documents',
          entityId: evidenceDocumentId,
          details: { transactionId: validatedTx.id, description: `Linked document ${evidenceDocumentId} to journal entry ${validatedTx.id}` },
        }, { db, tx: t });
      }
      await writeServerAuditLog({
        workspaceId: validatedTx.workspaceId,
        uid: user.uid,
        email: user.email,
        action: 'TRANSACTION_CREATED',
        entityType: 'transaction',
        entityId: validatedTx.id,
        details: {
          description: `Created journal entry "${validatedTx.description || validatedTx.id}"`,
          totalAmountCents: validatedTx.totalAmountCents,
          date: validatedTx.date,
        },
      }, { db, tx: t });
      stageCustomerBalanceRefresh(t, balancePlans);
      return validatedTx;
    }, () => ({
      ...(budgetWarnings.length > 0 ? { budgetWarnings } : {}),
      ...(journalWarning ? { warnings: [journalWarning] } : {}),
    }),
      // ID-01 (audit PR #1002): a headerless retry of the same journal must replay, not post twice
      // QT1: the quota's slot is taken in the same transaction as the save (the middleware is the early refusal)
      { implicitIdempotency: true, capacity: 'transactions' });
  });

  /**
   * Z-03: several entries in one request (at most 500), all or none: each is checked as one entry is
   * (schema, balanced lines, accounts in the workspace, the period lock), then all are created in one
   * database transaction. The answer lists their ids in order; a refusal names the entry (by index).
   */
  transactionRouter.post('/batch-create', requirePlanCapacity('transactions'), async (req, res) => {
    const { workspaceId, transactions } = req.body || {};
    if (!workspaceId || typeof workspaceId !== 'string') return res.status(400).json({ status: 'error', message: 'Workspace ID is required' });
    if (!Array.isArray(transactions) || transactions.length === 0) return res.status(400).json({ status: 'error', message: 'Send the entries as "transactions": [...]' });
    if (transactions.length > 500) return res.status(400).json({ status: 'error', message: 'At most 500 entries a request' });

    return executeLegacyCommand(req, res, workspaceId, 'TRANSACTION_BATCH_CREATE', async (ctx, t) => {
      const user = ctx.user;
      const db = getDb();
      const wsDoc = await t.get(db.collection('workspaces').doc(workspaceId));
      const wsData = wsDoc.data();
      if (!wsDoc.exists || (!isWorkspaceMemberData(wsData, user, workspaceId) && !hasPlatformAdminOverride(user))) throw new HttpError('Not a member', 403);
      if (!mayPostEntries(wsData, user, workspaceId)) throw new HttpError('Only owners, accountants and bookkeepers post entries', 403);
      const prepared: Transaction[] = [];
      const ids = new Set<string>();
      const chart = await loadLedgerChart(db, workspaceId);
      for (const [index, raw] of (transactions as Array<Record<string, unknown>>).entries()) {
        const entry: Record<string, unknown> = { ...stripServerOwnedEntryFields(raw || {}), workspaceId, uid: user.uid };
        if (!entry.totalAmountCents) entry.totalAmountCents = getAbsoluteTotal(entry as unknown as Transaction, booksCurrency(wsData));
        const parsed = TransactionSchema.safeParse(entry);
        if (!parsed.success) throw Object.assign(new HttpError(`Entry ${index}: schema validation failed`, 400), { details: parsed.error.issues });
        const docKey = documentPostedByServer({ transactions: [parsed.data] });
        if (docKey) throw new HttpError(`Entry ${index}: ${docKey} are saved and posted by the server`, 400);
        const id = parsed.data.id || db.collection('transactions').doc().id;
        if (ids.has(id)) throw new HttpError(`Entry ${index}: the id ${id} is used twice in this request`, 400);
        ids.add(id);
        const vendorProblem = await journalLineVendorRefusal(db, workspaceId, parsed.data);
        if (vendorProblem) throw Object.assign(new HttpError(`Entry ${index}: ${vendorProblem.message}`, vendorProblem.status), { code: vendorProblem.code });
        try {
          const inputRefusal = await ledgerInputRefusal(db, workspaceId, { ...parsed.data, id }, chart);
          if (inputRefusal) throw Object.assign(new HttpError(inputRefusal.message, inputRefusal.status), { code: inputRefusal.code, details: inputRefusal.details });
          prepared.push(await TransactionValidator.validateAndPrepare({ ...parsed.data, id } as Transaction, { workspaceId, user: directoryAuthorityOf(user), wsData }, undefined, t));
        } catch (err) {
          const status = Number((err as { status?: unknown }).status) || (/Period Locked/i.test(errorMessage(err)) ? 409 : 400);
          const code = (err as { code?: unknown }).code;
          throw Object.assign(new HttpError(`Entry ${index}: ${errorMessage(err)}`, status), { ...(typeof code === 'string' ? { code } : {}), ...((err as { details?: unknown }).details !== undefined ? { details: (err as { details?: unknown }).details } : {}) });
        }
        const missing = refusedLabels(prepared[prepared.length - 1], wsData?.dimensions);
        if (missing.length > 0) throw new HttpError(`Entry ${index}: ${refusedLabelsMessage(missing)}`, 400);
        const unposted = settlesUnpostedRefusal(id, null, unpostedRefusalEntry(raw || {}, prepared[prepared.length - 1]) as unknown as DocumentData);
        if (unposted) throw new HttpError(`Entry ${index}: ${unposted}`, 409);
        if ((await t.get(db.collection('transactions').doc(id))).exists) throw new HttpError(`Entry ${index}: an entry with the id ${id} already exists`, 409);
      }
      const batchBalancePlans = await prepareCustomerBalanceRefreshes(db, t, workspaceId,
        prepared.flatMap(entry => typeof entry.metadata?.customerId === 'string' && entry.metadata.customerId
          ? [{ customerId: entry.metadata.customerId, overlay: { transactions: [{ id: entry.id, data: entry as unknown as Record<string, unknown> }] } }]
          : []), wsData);
      for (const tx of prepared) {
        ledgerCreate(t, db.collection('transactions').doc(tx.id), asManualJournal({ ...tx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
      }
      await writeServerAuditLog({
        workspaceId,
        uid: user.uid,
        email: user.email,
        action: 'TRANSACTIONS_BATCH_CREATED',
        entityType: 'transaction',
        entityId: prepared[0]?.id || 'batch',
        details: {
          description: `Created ${prepared.length} journal entries in batch`,
          count: prepared.length,
        },
      }, { db, tx: t });
      stageCustomerBalanceRefresh(t, batchBalancePlans);
      return { created: prepared.length, ids: prepared.map(tx => tx.id) };
    }, undefined, { capacity: 'transactions' });
  });

  transactionRouter.put('/:id', authorizeTransactionMutation, requireOpenPeriod('transactions'), enforceDoubleEntrySafety, async (req, res) => {
    try {
      const id = String(req.params.id);
      const { partialUpdate } = req.body;
      let { transaction } = req.body;
      if (!transaction && !partialUpdate && (req.body.workspaceId || req.body.lines || req.body.date)) transaction = { ...req.body, id };
      if (!partialUpdate && (!transaction || !transaction.workspaceId)) return res.status(400).json({ error: 'Invalid payload: missing workspaceId' });
      const snap = await getDb().collection('transactions').doc(id).get();
      const workspaceId = String(partialUpdate ? snap.data()?.workspaceId || '' : transaction.workspaceId);
      if (!workspaceId) return res.status(snap.exists ? 400 : 404).json({ error: snap.exists ? 'Corrupt transaction: missing workspaceId' : 'Not found' });
      const match = ifMatchVersion(req.header('if-match'));
      const expectedUpdatedAt = req.body.expectedUpdatedAt || partialUpdate?.expectedUpdatedAt || transaction?.expectedUpdatedAt || match;
      await executeCommand(req, res, {
        definition: withLegacyInputIdempotencyHash(journalEditCommand), workspaceId,
        input: { id, ...(partialUpdate ? { partialUpdate } : { transaction }), ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}), ...(match ? { ifMatch: true } : {}) },
        formatResponse(outcome) {
          if (!outcome.ok) return journalEditError(outcome);
          const result = outcome.data as { transactionId: string; transaction?: unknown; partial: boolean };
          return { status: 200, body: { status: 'ok', transactionId: result.transactionId, ...(!result.partial ? { data: result.transaction } : {}) } };
        },
      });
    } catch (error) {
      console.error('[TRANSACTION_UPDATE] failed:', error);
      return res.status(500).json({ error: 'An internal server error occurred.' });
    }
  });

  transactionRouter.delete('/:id', authorizeTransactionMutation, requireOpenPeriod('transactions'), async (req, res) => {
    try {
      const id = String(req.params.id);
      const requested = (req.query.workspaceId as string) || (req.body?.workspaceId as string);
      const snap = await getDb().collection('transactions').doc(id).get();
      const actual = snap.data()?.workspaceId as string | undefined;
      if (!snap.exists && !requested) return res.status(404).json({ error: 'Transaction not found' });
      if (snap.exists && !actual) return res.status(400).json({ error: 'Corrupt transaction: missing workspaceId' });
      if (actual && requested && requested !== actual) return res.status(403).json({ error: 'Workspace mismatch: transaction belongs to a different workspace' });
      const workspaceId = actual || requested!;
      await executeCommand(req, res, {
        definition: withLegacyInputIdempotencyHash(journalDeleteCommand), workspaceId, input: { id },
        formatResponse(outcome) {
          if (!outcome.ok) return journalEditError(outcome);
          return { status: 200, body: { status: 'ok', deletedId: (outcome.data as { deletedId: string }).deletedId } };
        },
      });
    } catch (error) {
      console.error('[TRANSACTION_DELETE] failed:', error);
      return res.status(500).json({ error: 'An internal server error occurred.' });
    }
  });
}
