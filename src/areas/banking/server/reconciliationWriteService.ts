import { carriesPlatformAdminClaim, type DirectoryAdminUser } from '../../platform/server';
import type { DocumentData, Firestore } from '../../../server/db/firestore';
import { withPersonOrigin } from '../../../server/utils/entryOriginContext';
import { FieldValue, isWorkspaceMemberData } from '../../../server/db/firestore';
import { ledgerCreate, ledgerRewrite } from '../../../server/services/ledgerDoor';
import { currencyRefusal, onAnyStatement, readMovementOwners, takeMovement, takenMovementRefusal, type MovementOwners } from './bankLineOwners';
import { readReplacedSuggestion, replacedSuggestionId, retireReplacedSuggestion, type ReplacedSuggestion } from './bankLineSuggestion';
import { revaluationEntryLock } from '../../stock/server';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../../../server/middleware/requireLedgerWriter';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { BankLineUpdateSchema } from '../../../schemas';
import { assertPostingOpen, worldValuesOfEntry, type PostingWorlds } from '../../../lib/periodLock';
import { settleHomeCurrency } from '../../../lib/txFilters';
import type { Transaction } from '../../../types';
import { cashMovementRefusal, settlesUnpostedRefusal, unpostedEntryRefusal } from './reconciliationAudit';
import { recordEntryEditRefusal, stripServerOwnedEntryFields } from '../../../server/services/ledgerEditGuards';
import { bookCurrencyFrom, BOOK_CURRENCY_MISSING } from '../../../lib/bookCurrency';
import { unpostedRefusalEntry } from '../../../server/services/ledgerEditGuards';

type ReconciliationActor = DirectoryAdminUser & { email?: string; developerWorkspaceId?: string };

export { cashMovementRefusal } from './reconciliationAudit';

/**
 * POST /transactions/reconcile in one place (CA-01/CA-04): a batch of bank-line and transaction
 * changes that a reconciliation screen sends together — match or unmatch a line, correct an entry,
 * create the entry a line was cleared against — committed in one database transaction with one
 * audit line, or not at all.
 *
 * The work is split the way the command runner needs it: `prepareReconcile` does the reads and the
 * refusals a person can see before anything opens (400 for a malformed batch, 404 for a workspace
 * that is not there, 403 for a role that may not write the books), and `reconcileInTransaction`
 * does the reads and writes that must share the runner's transaction. Neither posts: an entry the
 * batch creates or edits is validated by the same `TransactionValidator` the rest of the ledger
 * uses, so the amounts and lines are unchanged by this move.
 */

export class ReconcileError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ReconcileError';
  }
}

/** One operation in the batch, as the reconciliation screen sends it. */
export interface ReconcileOperation {
  id: string;
  type: string;
  data?: Record<string, unknown>;
}

export interface ReconcileInput {
  workspaceId: string;
  operations: ReconcileOperation[];
}

export const RECONCILE_MAX_OPERATIONS = 250;

/** Entries shown with the matched one (a posting and its reversal) that the same match reconciled. */
function companionIdsOf(line: DocumentData | undefined): string[] {
  const raw = line?.matchedCompanionTransactionIds;
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && Boolean(id)) : [];
}

type FirebaseTx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];

/**
 * `assertPostingOpen` throws a plain Error; the reconciliation routes answered a closed period with
 * a 400 (`/reconcile`, `/clear`) or a 409 (`/complete`). Raise the batch's own error so the runner
 * keeps the legacy status instead of turning it into a 500.
 */
function assertOpen(date: string, workspace: DocumentData, uid: string, worlds: PostingWorlds): void {
  try {
    assertPostingOpen(date, workspace as never, uid, worlds);
  } catch (error) {
    throw new ReconcileError(400, error instanceof Error ? error.message : String(error));
  }
}

/** The accounts and transactions a batch names, gathered once so the transaction reads them upfront. */
export interface ReconcilePrepared {
  workspace: DocumentData;
  role: string;
  bankLineIds: string[];
  txIds: string[];
  accountIds: string[];
}

/**
 * The reads and refusals that happen before the transaction opens. A batch is refused whole: an
 * operation without an id, an unknown operation type, or one that names more than 250 changes.
 */
export async function prepareReconcile(
  db: Firestore,
  input: { workspaceId: string; operations: ReconcileOperation[] } & ReconciliationActor,
): Promise<ReconcilePrepared> {
  const { workspaceId, operations, uid } = input;
  if (!workspaceId || !Array.isArray(operations) || operations.length === 0) {
    throw new ReconcileError(400, 'Missing workspaceId or operations');
  }
  if (operations.length > RECONCILE_MAX_OPERATIONS) {
    throw new ReconcileError(400, `Operations batch exceeds ${RECONCILE_MAX_OPERATIONS} operations limit`);
  }
  const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
  if (!wsDoc.exists) throw new ReconcileError(404, 'Workspace not found');
  const workspace = wsDoc.data() || {};
  const role = roleInWorkspace(workspace, uid);
  if (!carriesPlatformAdminClaim(input) && (!isWorkspaceMemberData(workspace, input, workspaceId) || !LEDGER_WRITER_ROLES.includes(role))) {
    throw new ReconcileError(403, 'Forbidden: requires owner, accountant, or bookkeeper role');
  }

  const bankLineIds = new Set<string>();
  const txIds = new Set<string>();
  const accountIds = new Set<string>();
  for (const op of operations) {
    if (!op.id || typeof op.id !== 'string') throw new ReconcileError(400, 'Invalid operation ID');
    if (op.type === 'updateBankLine') {
      // #891 (Codex on #972): each update is checked against the stored line, so two updates to one line
      // in a batch could set a target and then the status without the pair ever being checked
      if (bankLineIds.has(op.id)) throw new ReconcileError(400, `Bank line ${op.id} is changed more than once in this request; send one change per line`);
      bankLineIds.add(op.id);
    } else if (op.type === 'updateTransaction' || op.type === 'createTransaction') {
      if (txIds.has(op.id)) throw new ReconcileError(400, `Entry ${op.id} is changed more than once in this request; send one change per entry`);
      txIds.add(op.id);
      const lines = op.data?.lines;
      if (Array.isArray(lines)) {
        for (const line of lines as Array<{ accountId?: string }>) {
          if (line?.accountId) accountIds.add(line.accountId);
        }
      }
    } else {
      throw new ReconcileError(400, `Unsupported operation type: ${op.type}`);
    }
  }
  return {
    workspace,
    role,
    bankLineIds: [...bankLineIds],
    txIds: [...txIds],
    accountIds: [...accountIds],
  };
}

/**
 * `TransactionValidator` throws plain Errors with no status, which the runner would answer with a
 * generic 500. The legacy route answered a batch it could not validate with a 400 (or a 403 when the
 * message said Forbidden), and showed the person the real reason; keep that.
 */
async function validateForBatch(
  ...args: Parameters<typeof TransactionValidator.validateAndPrepare>
): Promise<Awaited<ReturnType<typeof TransactionValidator.validateAndPrepare>>> {
  try {
    return await TransactionValidator.validateAndPrepare(...args);
  } catch (error) {
    if (error instanceof ReconcileError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new ReconcileError(message === 'Not a member' || message.includes('Forbidden') ? 403 : 400, message);
  }
}

/**
 * The batch itself, inside the runner's transaction. Every read happens before the first write
 * (Firestore refuses a read after a write in the same transaction), the workspace is read again so a
 * lock or a role that changed meanwhile is seen, and the period lock is checked against the lock the
 * workspace has *now*, not the one `prepare` saw.
 */
export async function reconcileInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: ReconcileInput,
  prepared: ReconcilePrepared,
  actor: ReconciliationActor,
): Promise<{ operations: number }> {
  const { workspaceId, operations } = input;

  // Re-read the workspace inside the transaction to close the window on lockDate and member role
  const wsSnapNow = await t.get(db.collection('workspaces').doc(workspaceId));
  if (!wsSnapNow.exists) throw new ReconcileError(404, 'Workspace not found');
  const wsNow = wsSnapNow.data() || {};
  if (!carriesPlatformAdminClaim(actor) && (!isWorkspaceMemberData(wsNow, actor, workspaceId) || !LEDGER_WRITER_ROLES.includes(roleInWorkspace(wsNow, actor.uid)))) {
    throw new ReconcileError(403, 'Forbidden: requires owner, accountant, or bookkeeper role');
  }
  const home = bookCurrencyFrom(wsNow);
  // STEP 1: every read upfront, so no read follows a write
  const bankLineSnaps = new Map<string, DocumentData & { exists?: boolean; id?: string; data(): DocumentData }>();
  for (const id of prepared.bankLineIds) {
    const snap = await t.get(db.collection('bankLines').doc(id));
    bankLineSnaps.set(id, snap as unknown as DocumentData & { exists?: boolean; id?: string; data(): DocumentData });
  }

  const txSnaps = new Map<string, DocumentData & { exists?: boolean; id?: string; data(): DocumentData }>();
  for (const id of prepared.txIds) {
    const snap = await t.get(db.collection('transactions').doc(id));
    txSnaps.set(id, snap as unknown as DocumentData & { exists?: boolean; id?: string; data(): DocumentData });
  }

  // #891: the entries bank lines are matched to, read now (no closed-period check: only the line changes)
  const matchedSnaps = new Map<string, DocumentData & { exists?: boolean; id?: string; data(): DocumentData }>();
  for (const op of operations) {
    if (op.type !== 'updateBankLine') continue;
    const sentMid = op.data && 'matchedTransactionId' in op.data ? op.data.matchedTransactionId : undefined;
    const mid = sentMid !== undefined ? sentMid : bankLineSnaps.get(op.id)?.data?.()?.matchedTransactionId;
    if (typeof mid === 'string' && mid && !txSnaps.has(mid) && !matchedSnaps.has(mid)) {
      const snap = await t.get(db.collection('transactions').doc(mid));
      matchedSnaps.set(mid, snap as unknown as DocumentData & { exists?: boolean; id?: string; data(): DocumentData });
    }
  }

  // BL1c: a pending line matched here to a different entry retires the draft it suggested (read now,
  // voided with the writes). A draft this request changes itself is left to that change.
  const replacedSuggestions = new Map<string, ReplacedSuggestion>();
  for (const op of operations) {
    if (op.type !== 'updateBankLine') continue;
    const storedLine = bankLineSnaps.get(op.id)?.data?.() || {};
    if (storedLine.workspaceId !== workspaceId) continue;
    const nextStatus = op.data?.status ?? storedLine.status;
    const nextId = op.data && 'matchedTransactionId' in op.data ? op.data.matchedTransactionId : storedLine.matchedTransactionId;
    if (typeof storedLine.matchedTransactionId === 'string' && txSnaps.has(storedLine.matchedTransactionId)) {
      // The same request edits the draft this line suggested and matches the line elsewhere: the edit
      // would undo the void, leaving a draft that books the same money twice once approved.
      if (replacedSuggestionId(storedLine, nextStatus, nextId)) {
        throw new ReconcileError(409, `Bank line ${op.id} is matched to another entry in this request, so the draft it suggested cannot also be edited here. Edit or void that draft separately.`);
      }
      continue;
    }
    const found = await readReplacedSuggestion(db, t, workspaceId, op.id, storedLine, nextStatus, nextId);
    if (found) replacedSuggestions.set(op.id, found);
  }

  // Ownership is per cash-account movement. A completed statement marks the whole transaction
  // reconciled, while a transfer can still have one unmatched cash leg in another account.
  // Read persisted matched lines now, inside the same transaction, and key their ownership by
  // transaction plus account so a second line for one movement is refused without blocking the
  // other side of a transfer.
  const candidateEntryIds = new Set<string>();
  for (const op of operations) {
    if (op.type !== 'updateBankLine') continue;
    const storedLine = bankLineSnaps.get(op.id)?.data?.() || {};
    const id = 'matchedTransactionId' in (op.data || {}) ? op.data?.matchedTransactionId : storedLine.matchedTransactionId;
    if (typeof id === 'string' && id) candidateEntryIds.add(id);
  }
  const persistedMovementOwners = await readMovementOwners(db, t, workspaceId, candidateEntryIds);
  const releasingBankLineIds = new Set(operations
    .filter(op => op.type === 'updateBankLine' && op.data?.status === 'pending')
    .map(op => op.id));

  // An entry whose match is taken back stays reconciled while another line (the other account of a transfer) or a
  // finished statement still has it.
  const released = operations.flatMap(op => {
    const line = releasingBankLineIds.has(op.id) && op.data?.matchedTransactionId === null ? bankLineSnaps.get(op.id)?.data?.() : undefined;
    return line?.workspaceId === workspaceId && line.status === 'matched' && typeof line.matchedTransactionId === 'string'
      ? [line.matchedTransactionId, ...companionIdsOf(line)]
      : [];
  });
  const stillHeld = await onAnyStatement(db, t, workspaceId, released);
  for (const [entryId, owners] of await readMovementOwners(db, t, workspaceId, released)) {
    if (owners.some(o => !releasingBankLineIds.has(o.lineId))) stillHeld.add(entryId);
  }

  // Closed periods (src/lib/periodLock.ts): nothing dated in them is changed or created.
  for (const snap of [...bankLineSnaps.values(), ...txSnaps.values()]) {
    const date = snap.exists ? snap.data()?.date : undefined;
    if (typeof date === 'string' && date) assertOpen(date, wsNow, actor.uid, worldValuesOfEntry(snap.data() as never, wsNow as never));
  }
  for (const op of operations) {
    const date = op.data?.date;
    if ((op.type === 'createTransaction' || op.type === 'updateTransaction') && typeof date === 'string' && date) {
      const worlds = [
        ...worldValuesOfEntry(op.data as never, wsNow as never),
        ...worldValuesOfEntry(txSnaps.get(op.id)?.data() as never, wsNow as never),
      ];
      assertOpen(date, wsNow, actor.uid, [...new Set(worlds)]);
    }
  }

  if (!home) throw new ReconcileError(409, BOOK_CURRENCY_MISSING);

  // accounts named by the entries that already exist are added to the ones the batch named
  const accountIds = new Set(prepared.accountIds);
  for (const snap of [...txSnaps.values(), ...matchedSnaps.values()]) {
    const lines = snap.exists ? snap.data()?.lines : undefined;
    if (Array.isArray(lines)) {
      for (const l of lines as Array<{ accountId?: string }>) {
        if (l?.accountId) accountIds.add(l.accountId);
      }
    }
  }

  const accMap = new Map<string, DocumentData>();
  if (accountIds.size > 0) {
    const accRefs = [...accountIds].map(id => db.collection('chartAccounts').doc(id));
    const accSnaps = await t.getAll(...accRefs);
    for (const snap of accSnaps) {
      if (snap.exists) accMap.set(snap.id, snap.data() || {});
    }
  }

  // STEP 2: validate in memory and prepare every write
  const writes: Array<() => void> = [];
  // BR-05: one entry clears one bank line. A second line matched to the same entry in this batch (or
  // one already matched to it) would clear twice the bank activity against one movement, so it is refused.
  const matchedEntryOwners: MovementOwners = new Map();

  for (const op of operations) {
    if (op.type === 'updateBankLine') {
      const lineSnap = bankLineSnaps.get(op.id);
      if (!lineSnap || !lineSnap.exists || lineSnap.data()?.workspaceId !== workspaceId) {
        throw new ReconcileError(400, `Bank line ${op.id} does not belong to authorized workspace`);
      }
      const lineRef = db.collection('bankLines').doc(op.id);
      const validatedData = BankLineUpdateSchema.parse(op.data);
      // a bank line in another currency is not matched as home-currency money: its amount needs a
      // conversion first (AF-001 follow-up, CodeRabbit on #439)
      const homeCurrency = home.toUpperCase();
      const matchedTo = String((validatedData as { matchedTransactionId?: unknown }).matchedTransactionId ?? lineSnap.data()?.matchedTransactionId ?? '');
      const matchedEntry = (txSnaps.get(matchedTo) || matchedSnaps.get(matchedTo))?.data();
      const otherCurrency = validatedData.status === 'matched' ? currencyRefusal(op.id, lineSnap.data() || {}, homeCurrency, matchedEntry?.workspaceId === workspaceId ? matchedEntry : undefined) : null;
      if (otherCurrency) throw new ReconcileError(400, otherCurrency);
      // #891: the entry must be a cash movement in this line's account and direction. Its lines are the
      // last ones this batch sends for it, or else the stored ones.
      // Gitar on #972: the line's resulting state decides, so the id and the status sent in separate
      // requests (or a stored id) are checked too
      const storedLine = lineSnap.data() || {};
      const finalStatus = validatedData.status ?? storedLine.status;
      const matchedId = 'matchedTransactionId' in validatedData ? (validatedData as { matchedTransactionId?: unknown }).matchedTransactionId : storedLine.matchedTransactionId;
      if (finalStatus === 'matched' && typeof matchedId === 'string' && matchedId) {
        // Codex on #972: each update merges with the stored entry on its own, so with two changes to the
        // same entry the lines checked might not be the ones saved. One change per matched entry.
        const entryOps = operations.filter(o => (o.type === 'createTransaction' || o.type === 'updateTransaction') && o.id === matchedId);
        if (entryOps.length > 1) {
          throw new ReconcileError(400, `Entry ${matchedId} is changed more than once in this request; send one change for an entry a bank line is matched to`);
        }
        const sent = entryOps.filter(o => Array.isArray(o.data?.lines));
        const stored = txSnaps.get(matchedId) || matchedSnaps.get(matchedId);
        const storedEntry = stored?.exists ? stored.data() || {} : {};
        const entryData = sent.length ? { ...storedEntry, ...(sent[0].data || {}) } : storedEntry;
        const entryLines = entryData.lines;
        if (!sent.length && (!stored || !stored.exists || stored.data()?.workspaceId !== workspaceId)) {
          throw new ReconcileError(404, `Entry ${matchedId} not found in workspace`);
        }
        // OPEN-148: only a posted entry clears a line. A stored entry must already be posted (this request
        // cannot revive a void or draft one by sending a status), and the entry as this request leaves it
        // must be posted too (a new entry, or one voided in the same request). Another workspace's row is
        // never read here, so the refusal cannot reveal its status (audit on #1395).
        const ownStored = stored?.exists && storedEntry.workspaceId === workspaceId ? storedEntry : null;
        const unposted = (ownStored ? unpostedEntryRefusal(ownStored) : null)
          ?? unpostedEntryRefusal({ ...(ownStored || {}), ...(entryOps[0]?.data || {}) });
        if (unposted) throw new ReconcileError(409, unposted);
        const refusal = cashMovementRefusal(lineSnap.data() || {}, entryLines, accMap, entryData, homeCurrency);
        if (refusal) throw new ReconcileError(400, refusal);
        // BR-05: the entry may clear only this one line — not another line in this batch, and not one
        // that is already matched to it. The in-memory check covers conflicts within this request;
        // the stored-entry check covers conflicts across requests (another reconciliation already
        // matched a different bank line to this entry and committed it).
        // the ownership is per cash movement — the entry's leg in this line's account — so the two
        // sides of a transfer between two bank accounts each clear their own line, while a second line
        // in the same account against the same entry is still refused
        const takenHere = takenMovementRefusal(matchedEntryOwners, matchedId, storedLine, op.id);
        if (takenHere) throw new ReconcileError(400, takenHere);
        // Cross-request BR-05: refuse a second bank line for this same cash account, but permit the
        // other cash leg of a transfer even when the transaction carries a reconciled marker.
        const taken = takenMovementRefusal(persistedMovementOwners, matchedId, storedLine, op.id, releasingBankLineIds);
        if (taken) throw new ReconcileError(400, taken);
        takeMovement(matchedEntryOwners, matchedId, storedLine, op.id);
      }
      // undoing a match on a line the bank later changed or withdrew: the bank's version is what goes
      // back to To review, since the next sync will not send that change again (CodeRabbit on #439)
      const line = lineSnap.data() || {};
      if (validatedData.status === 'pending' && line.bankChange === 'removed') {
        // its entry must be released in the same request, or it would stay reconciled to nothing,
        // and the last update to that entry decides its status (CodeRabbit on #455)
        const entryOps = operations.filter(o => o.type === 'updateTransaction' && o.id === line.matchedTransactionId) as Array<{ data?: { status?: unknown } }>;
        if (line.matchedTransactionId && entryOps[entryOps.length - 1]?.data?.status !== 'completed') {
          throw new ReconcileError(400, `Bank line ${op.id} was withdrawn by the bank: undo its entry's match in the same request`);
        }
        writes.push(() => t.delete(lineRef));
        continue;
      }
      // the bank's new date must be in an open period too (Codex on #455)
      const correctionDate = (line.bankCorrection as { date?: unknown } | undefined)?.date;
      if (validatedData.status === 'pending' && line.bankChange === 'modified' && typeof correctionDate === 'string' && correctionDate) {
        assertOpen(correctionDate, wsNow, actor.uid, worldValuesOfEntry(line as never, wsNow as never));
      }
      const correctionSource = line.bankCorrection;
      const correction = validatedData.status === 'pending' && line.bankChange === 'modified' && correctionSource && typeof correctionSource === 'object'
        ? {
          date: (correctionSource as { date?: unknown }).date,
          description: (correctionSource as { description?: unknown }).description,
          amountCents: (correctionSource as { amountCents?: unknown }).amountCents,
          currency: (correctionSource as { currency?: unknown }).currency,
          suggestion: null,
          bankChange: null,
          bankChangeAt: null,
          bankCorrection: null,
        }
        : {};
      writes.push(() => t.update(lineRef, { ...validatedData, ...correction, updatedAt: FieldValue.serverTimestamp() }));
      const replaced = replacedSuggestions.get(op.id);
      if (replaced) writes.push(() => retireReplacedSuggestion(t, replaced));
    } else if (op.type === 'updateTransaction') {
      const txSnap = txSnaps.get(op.id);
      if (!txSnap || !txSnap.exists || txSnap.data()?.workspaceId !== workspaceId) {
        throw new ReconcileError(400, `Transaction ${op.id} does not belong to authorized workspace`);
      }
      const existingTxData = txSnap.data() as unknown as Transaction;
      const revalLock = revaluationEntryLock(existingTxData);
      if (revalLock) throw new ReconcileError(400, revalLock);
      if ((existingTxData.status === 'certified' || existingTxData.status === 'void') && !carriesPlatformAdminClaim(actor)) {
        throw new ReconcileError(403, `Forbidden: Transaction ${op.id} status is locked.`);
      }

      // RC1: reconciliation should change only reconciliation fields. Anything else (status, date,
      // metadata, totalAmountCents, lines) must go through journal.edit, which enforces the document,
      // posted-status and metadata/status locks. This is the same gate journal.edit applies.
      // The status lock check (certified/void) is enforced by TransactionValidator.validateAndPrepare,
      // which is called below via validateForBatch — one authoritative validation, not two competing gates.
      const existingMeta = (existingTxData.metadata || {}) as Record<string, unknown>;
      const existingLines = op.data?.lines;
      if (existingLines !== undefined && (existingMeta.invoiceId || existingMeta.billId || existingMeta.paymentId || existingMeta.creditNoteId || existingMeta.vendorCreditId)) {
        throw new ReconcileError(400, `Transaction ${op.id} belongs to a source document; lines cannot be rewritten during reconciliation.`);
      }
      const recordRefusal = existingLines !== undefined ? recordEntryEditRefusal(existingTxData, carriesPlatformAdminClaim(actor), ['lines']) : null;
      if (recordRefusal) throw new ReconcileError(400, recordRefusal);

      // Allow reconciliation-relevant fields including status for legitimate completed/reconciled transitions.
      // status is included so match/unmatch requests that set completed or reconciled are not rejected;
      // TransactionValidator enforces the status lock (certified/void) and the transition guard below restricts
      // which status changes are permitted during reconciliation.
      const RECONCILE_FIELDS = new Set(['isCleared', 'reconciled', 'isReconciled', 'reconciledAt', 'clearedDate', 'reconciliationId', 'status', 'updatedAt']);
      const safeData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(op.data || {})) {
        if (!RECONCILE_FIELDS.has(k)) {
          throw new ReconcileError(409, `Reconciliation only clears or reconciles an entry; edit ${k} with journal.edit`);
        }
        safeData[k] = v;
      }
      delete safeData.workspaceId;
      delete safeData.uid;

      if (stillHeld.has(op.id) && existingTxData.status === 'reconciled' && safeData.status === 'completed') safeData.status = 'reconciled';

      // Transition guard: only allow specific status changes during reconciliation.
      // Legitimate transitions: pending -> completed (match), completed -> reconciled (finalize).
      // Reject other status changes (e.g., void, draft, certified) which must go through journal.edit.
      if (safeData.status !== undefined) {
        const newStatus = safeData.status as string;
        const oldStatus = existingTxData.status;
        if (newStatus !== oldStatus) {
          const allowedTransitions: Record<string, string[]> = {
            'pending': ['completed'],
            'matched': ['completed'],
            'completed': ['reconciled'],
          };
          const allowed = allowedTransitions[oldStatus] || [];
          const matchingLine = oldStatus === 'pending' && newStatus === 'reconciled' && operations.some(candidate =>
            candidate.type === 'updateBankLine' && candidate.data?.status === 'matched' && candidate.data?.matchedTransactionId === op.id);
          // Undo is legitimate only when this same batch releases a matched line for this entry.
          const releasesMatch = oldStatus === 'reconciled' && newStatus === 'completed' && operations.some(candidate => {
            if (candidate.type !== 'updateBankLine' || candidate.data?.status !== 'pending' || candidate.data?.matchedTransactionId !== null) return false;
            const line = bankLineSnaps.get(candidate.id)?.data();
            return line?.workspaceId === workspaceId && line.status === 'matched'
              && (line.matchedTransactionId === op.id || companionIdsOf(line).includes(op.id));
          });
          if (!allowed.includes(newStatus) && !matchingLine && !releasesMatch) {
            throw new ReconcileError(409, `Reconciliation cannot change status from '${oldStatus}' to '${newStatus}'; use journal.edit for other status changes`);
          }
        }
      }

      // the stored record's own id, which the document data does not carry: TransactionValidator needs it (it
      // would otherwise ask for a new doc id, a write-side lookup) and the rewritten entry keeps it
      const merged = { ...existingTxData, id: op.id, ...safeData } as Transaction;
      // OPEN-148 (BL1b): only a posted entry can be marked cleared or reconciled
      const unpostedSettle = settlesUnpostedRefusal(op.id, existingTxData, merged as unknown as DocumentData);
      if (unpostedSettle) throw new ReconcileError(409, unpostedSettle);
      settleHomeCurrency(merged, home);

      const validatedTx = await validateForBatch(merged, {
        workspaceId,
        user: actor,
        wsData: wsNow as never,
        accountsMap: accMap,
      }, existingTxData, t);

      // the corrected entry goes back through the door: it is checked again before it is rewritten
      const txRef = db.collection('transactions').doc(op.id);
      writes.push(() => ledgerRewrite(t, txRef, { ...validatedTx, updatedAt: FieldValue.serverTimestamp() }));
    } else if (op.type === 'createTransaction') {
      const txSnap = txSnaps.get(op.id);
      if (txSnap && txSnap.exists) throw new ReconcileError(400, `Transaction ${op.id} already exists`);

      // RV2: a hand-made entry never arrives already reversed or tied to an entry it does not correct
      const payload = {
        ...stripServerOwnedEntryFields(op.data || {}),
        id: op.id,
        workspaceId,
        uid: actor.uid,
        createdAt: (op.data?.createdAt as string) || new Date().toISOString(),
      } as unknown as Transaction;
      const unpostedNew = settlesUnpostedRefusal(op.id, null, unpostedRefusalEntry((op.data || {}) as Record<string, unknown>, payload) as unknown as DocumentData);
      if (unpostedNew) throw new ReconcileError(409, unpostedNew);
      settleHomeCurrency(payload, home);
      const validatedTx = await validateForBatch(payload, {
        workspaceId,
        user: actor,
        wsData: wsNow as never,
        accountsMap: accMap,
      }, undefined, t);

      const txRef = db.collection('transactions').doc(op.id);
      const line = operations.find(o => o.type === 'updateBankLine' && o.data?.matchedTransactionId === op.id)?.id;
      const create = () => ledgerCreate(t, txRef, { ...validatedTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      writes.push(() => (line ? withPersonOrigin({ via: 'bank_line', from: { kind: 'bankLine', id: line } }, create) : create()));
    }
  }

  // STEP 3: execute every write together
  for (const writeOp of writes) writeOp();

  return { operations: operations.length };
}

export {
  prepareClearEntries,
  clearEntriesInTransaction,
  prepareUpdateBankLine,
  updateBankLineInput,
  updateBankLineInTransaction,
  prepareCompleteReconciliation,
  completeReconciliationInTransaction,
} from './reconciliationSessionWriteService';

// Re-exported for callers that import from reconciliationWriteService
export { reconcileAudit, clearEntriesAudit, updateBankLineAudit, completeReconciliationAudit, CLEAR_MAX_ENTRIES, ClearEntriesError, UpdateBankLineError, CompleteReconciliationError } from './reconciliationAudit';
export type { ClearEntriesInput, ClearEntriesPrepared, UpdateBankLinePrepared, CompleteReconciliationInput, CompleteReconciliationPrepared } from './reconciliationAudit';
