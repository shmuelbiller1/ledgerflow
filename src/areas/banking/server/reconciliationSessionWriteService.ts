import { workspaceIn } from '../../../server/db/oneSaving';
import { booksCurrency } from '../../../lib/bookCurrency';
import { nonempty, unknownDict, z } from '../../../lib/validation';
import type { DocumentData, Firestore } from '../../../server/db/firestore';
import { FieldValue, isWorkspaceMemberData } from '../../../server/db/firestore';
import { ledgerMark } from '../../../server/services/ledgerDoor';
import { readReplacedSuggestion, retireReplacedSuggestion } from './bankLineSuggestion';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../../../server/middleware/requireLedgerWriter';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { BankLineUpdateSchema } from '../../../schemas';
import { assertPostingOpen, WORLDS_UNKNOWN, worldValuesOfEntry } from '../../../lib/periodLock';
import { lineAmount } from '../../../lib/txFilters';
import type { ChartAccount, Transaction } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { statementBefore } from '../domain/bankAgreement';
import { currencyRefusal, readMovementOwners, statementsInTransaction, takenMovementRefusal } from './bankLineOwners';
import { hasPlatformAdminOverride, type DirectoryAdminUser } from '../../platform/server/platformAdminDirectory';
import {
  cashMovementRefusal,
  unpostedEntryRefusal,
  ClearEntriesError,
  UpdateBankLineError,
  CompleteReconciliationError,
  CLEAR_MAX_ENTRIES,
  type ClearEntriesInput,
  type ClearEntriesPrepared,
  type UpdateBankLinePrepared,
  type CompleteReconciliationInput,
  type CompleteReconciliationPrepared,
} from './reconciliationAudit';

type FirebaseTx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];
type SessionActor = DirectoryAdminUser & { email?: string; developerWorkspaceId?: string };

function sessionWriterAllowed(workspace: DocumentData | undefined, actor: SessionActor, workspaceId: string): boolean {
  return Boolean(workspace) && (hasPlatformAdminOverride(actor)
    || (isWorkspaceMemberData(workspace, actor, workspaceId) && LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, actor.uid))));
}

export async function prepareClearEntries(
  db: Firestore,
  input: { workspaceId: string; transactionIds: string[]; clearanceDate?: string; cleared?: boolean } & SessionActor,
): Promise<ClearEntriesPrepared> {
  const { workspaceId, transactionIds, clearanceDate } = input;
  if (!workspaceId || !Array.isArray(transactionIds) || transactionIds.length === 0) {
    throw new ClearEntriesError(400, 'Missing workspaceId or transactionIds');
  }
  if (transactionIds.length > CLEAR_MAX_ENTRIES) {
    throw new ClearEntriesError(400, `Batch size exceeds limit of ${CLEAR_MAX_ENTRIES} items`);
  }
  const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
  if (!wsDoc.exists || !sessionWriterAllowed(wsDoc.data(), input, workspaceId)) {
    throw new ClearEntriesError(403, 'Not a member or no longer allowed to mark entries cleared');
  }
  const role = roleInWorkspace(wsDoc.data(), input.uid);
  if (!hasPlatformAdminOverride(input) && !LEDGER_WRITER_ROLES.includes(role)) {
    throw new ClearEntriesError(403, 'Only owners, accountants and bookkeepers mark entries cleared');
  }
  if (clearanceDate !== undefined && (typeof clearanceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(clearanceDate))) {
    throw new ClearEntriesError(400, 'The clearance date must be a date (YYYY-MM-DD)');
  }
  return { workspace: wsDoc.data() || {}, undo: input.cleared === false };
}

/**
 * Mark the batch cleared (or clear the mark again) inside the runner's transaction. Every entry is
 * read first, so a batch naming one entry that is not there writes nothing at all.
 */
export async function clearEntriesInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: ClearEntriesInput,
  prepared: ClearEntriesPrepared,
  actor: SessionActor,
): Promise<{ clearedCount: number; undo: boolean }> {
  const { workspaceId, transactionIds, clearanceDate } = input;
  const undo = prepared.undo;
  const refs = transactionIds.map(id => db.collection('transactions').doc(id));
  const snaps = await t.getAll(...refs);
  // Preflight is advisory: a serialized retry can see a newly closed period. The
  // transaction's own workspace read is the authoritative period and ownership gate.
  const workspaceSnap = await t.get(db.collection('workspaces').doc(workspaceId));
  const commitWorkspace = workspaceSnap.data();
  if (!sessionWriterAllowed(commitWorkspace, actor, workspaceId)) {
    throw new ClearEntriesError(403, 'Forbidden: requires owner, accountant, or bookkeeper role');
  }
  const updates: Array<() => void> = [];
  for (const snap of snaps) {
    if (!snap.exists) throw new ClearEntriesError(404, `Transaction ${snap.id} not found`);
    const txData = snap.data() as unknown as Transaction;
    try {
      TransactionValidator.validateTransactionState(txData, {
        workspaceId,
        user: actor,
        wsData: commitWorkspace as never,
      });
    } catch (error) {
      throw new ClearEntriesError(400, error instanceof Error ? error.message : String(error));
    }
    // OPEN-148 (BL1b): only a posted entry can be cleared against the bank; clearing the mark again is always allowed
    const unposted = undo ? null : unpostedEntryRefusal(txData as unknown as DocumentData);
    if (unposted) throw new ClearEntriesError(409, `Transaction ${snap.id} cannot be cleared: ${unposted}`);
    if (!undo && typeof clearanceDate === 'string' && txData.date && clearanceDate < String(txData.date).slice(0, 10)) {
      throw new ClearEntriesError(400, `It can't clear the bank before the entry's own date (${String(txData.date).slice(0, 10)})`);
    }
    updates.push(() => ledgerMark(t, snap.ref, undo
      ? { isCleared: false, isReconciled: false, clearedAt: FieldValue.delete(), clearanceDate: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }
      : {
        isCleared: true,
        clearedAt: FieldValue.serverTimestamp(),
        ...(typeof clearanceDate === 'string' ? { clearanceDate } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      }));
  }
  for (const update of updates) update();
  return { clearedCount: transactionIds.length, undo };
}

export async function prepareUpdateBankLine(
  db: Firestore,
  input: { workspaceId: string; id: string } & SessionActor,
): Promise<UpdateBankLinePrepared> {
  const { workspaceId, id, uid } = input;
  const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
  if (!wsDoc.exists || !sessionWriterAllowed(wsDoc.data(), input, workspaceId)) {
    throw new UpdateBankLineError(403, 'Not a member or no longer allowed to change bank lines');
  }
  if (!hasPlatformAdminOverride(input) && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(wsDoc.data(), uid))) {
    throw new UpdateBankLineError(403, 'Only owners, accountants and bookkeepers change bank lines');
  }
  const lineSnap = await db.collection('bankLines').doc(id).get();
  if (!lineSnap.exists || lineSnap.data()?.workspaceId !== workspaceId) {
    throw new UpdateBankLineError(404, `Bank line ${id} not found in workspace`);
  }
  const lineDate = lineSnap.data()?.date;
  if (typeof lineDate === 'string' && lineDate) {
    try {
      assertPostingOpen(lineDate, wsDoc.data() as never, uid, worldValuesOfEntry(lineSnap.data() as never, wsDoc.data() as never));
    } catch (error) {
      throw new UpdateBankLineError(409, error instanceof Error ? error.message : String(error));
    }
  }
  return { workspace: wsDoc.data() || {} };
}

export const updateBankLineInput = z.object({
  /** The legacy body's workspace: the runner refuses one that is not the workspace it runs in. */
  workspaceId: nonempty,
  id: nonempty,
  data: unknownDict,
});

export async function updateBankLineInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: { workspaceId: string; id: string; data: Record<string, unknown> } & SessionActor,
): Promise<{ id: string; data: Record<string, unknown> }> {
  const validatedData = BankLineUpdateSchema.parse(input.data) as Record<string, unknown>;
  const lineSnap = await t.get(db.collection('bankLines').doc(input.id));
  const stored = lineSnap.data() || {};
  // Preflight is advisory: a serialized retry can see a moved line or a newly
  // closed period. Check the authoritative row and workspace before buffering a write.
  if (!lineSnap.exists || stored.workspaceId !== input.workspaceId) {
    throw new UpdateBankLineError(404, `Bank line ${input.id} not found in workspace`);
  }
  const workspace = await workspaceIn(db, t, input.workspaceId);
  if (!workspace) throw new UpdateBankLineError(404, 'Workspace not found');
  if (!sessionWriterAllowed(workspace, input, input.workspaceId)) {
    throw new UpdateBankLineError(403, 'Forbidden: requires owner, accountant, or bookkeeper role');
  }
  if (typeof stored.date === 'string' && stored.date) {
    try { assertPostingOpen(stored.date, workspace as never, input.uid, [...worldValuesOfEntry(stored as never, workspace as never), ...worldValuesOfEntry(validatedData as never, workspace as never)]); }
    catch (error) { throw new UpdateBankLineError(409, error instanceof Error ? error.message : String(error)); }
  }
  const finalStatus = validatedData.status ?? stored.status;
  const sentId = 'matchedTransactionId' in validatedData;
  const finalMatch = sentId ? validatedData.matchedTransactionId : stored.matchedTransactionId;
  if (typeof finalMatch === 'string' && finalMatch && (sentId || finalStatus === 'matched')) {
    const matched = await t.get(db.collection('transactions').doc(finalMatch));
    if (!matched.exists || matched.data()?.workspaceId !== input.workspaceId) {
      throw new UpdateBankLineError(404, `Entry ${finalMatch} not found in workspace`);
    }
    if (finalStatus === 'matched') {
      const unposted = unpostedEntryRefusal(matched.data() || {});
      if (unposted) throw new UpdateBankLineError(409, unposted);
      const entryLines = matched.data()?.lines;
      const ids = [...new Set((Array.isArray(entryLines) ? entryLines as Array<{ accountId?: unknown }> : []).map(l => l?.accountId).filter((id): id is string => typeof id === 'string' && !!id))];
      const accounts = new Map<string, DocumentData>();
      if (ids.length) {
        for (const snap of await t.getAll(...ids.map(id => db.collection('chartAccounts').doc(id)))) {
          if (snap.exists) accounts.set(snap.id, snap.data() || {});
        }
      }
      const refusal = currencyRefusal(input.id, stored, booksCurrency(workspace), matched.data()) ?? cashMovementRefusal(stored, entryLines, accounts, matched.data() || {}, booksCurrency(workspace))
        ?? takenMovementRefusal(await readMovementOwners(db, t, input.workspaceId, [finalMatch]), finalMatch, stored, input.id);
      if (refusal) throw new UpdateBankLineError(400, refusal);
    }
  }
  // BL1c: matching a pending line to another entry retires the draft it suggested
  const replaced = await readReplacedSuggestion(db, t, input.workspaceId, input.id, stored, finalStatus, finalMatch);
  t.update(db.collection('bankLines').doc(input.id), { ...validatedData, updatedAt: FieldValue.serverTimestamp() });
  retireReplacedSuggestion(t, replaced);
  return { id: input.id, data: validatedData };
}

export async function prepareCompleteReconciliation(
  db: Firestore,
  input: CompleteReconciliationInput & SessionActor,
): Promise<CompleteReconciliationPrepared> {
  const wsDoc = await db.collection('workspaces').doc(input.workspaceId).get();
  if (!wsDoc.exists || !sessionWriterAllowed(wsDoc.data(), input, input.workspaceId)) {
    throw new CompleteReconciliationError(403, 'Not a member or no longer allowed to complete reconciliations');
  }
  if (!hasPlatformAdminOverride(input) && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(wsDoc.data(), input.uid))) {
    throw new CompleteReconciliationError(403, 'Only owners, accountants and bookkeepers complete reconciliations');
  }
  try {
    assertPostingOpen(input.statementDate, wsDoc.data() as never, input.uid, WORLDS_UNKNOWN);
  } catch (error) {
    throw new CompleteReconciliationError(/period locked/i.test(String((error as Error).message)) ? 409 : 400, (error as Error).message);
  }
  const accountSnap = await db.collection('chartAccounts').doc(input.accountId).get();
  if (!accountSnap.exists || accountSnap.data()?.workspaceId !== input.workspaceId) {
    throw new CompleteReconciliationError(404, `Account ${input.accountId} not found in workspace`);
  }
  const accountData = accountSnap.data() || {};
  if (resolveAccountRole(accountData as ChartAccount) !== 'cash') {
    throw new CompleteReconciliationError(400, `Account ${input.accountId} is not a bank or cash account; only cash accounts are reconciled`);
  }
  return {
    workspace: wsDoc.data() || {},
    reconciliationId: db.collection('reconciliations').doc().id,
    uniqueTxIds: [...new Set(input.reconciledTransactionIds)],
    completedAt: new Date().toISOString(),
  };
}

export async function completeReconciliationInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: CompleteReconciliationInput,
  prepared: CompleteReconciliationPrepared,
  actor: SessionActor,
): Promise<{ reconciliationId: string; completedAt: string; reconciledCount: number }> {
  const { workspaceId, accountId, statementDate, statementBalanceCents } = input;
  const { reconciliationId, uniqueTxIds, completedAt } = prepared;

  const currentWorkspace = await workspaceIn(db, t, workspaceId);
  if (!sessionWriterAllowed(currentWorkspace, actor, workspaceId)) {
    throw new CompleteReconciliationError(403, 'Forbidden: requires owner, accountant, or bookkeeper role');
  }
  const homeCurrency = booksCurrency(currentWorkspace);
  const accountSnap = await t.get(db.collection('chartAccounts').doc(accountId));
  if (!accountSnap.exists || accountSnap.data()?.workspaceId !== workspaceId) {
    throw new CompleteReconciliationError(404, `Account ${accountId} not found in workspace`);
  }

  // the last statement's balance holds what it agreed already: taken again it would count twice
  const agreed = await statementsInTransaction(db, t, workspaceId, accountId);
  const again = new Set(agreed.flatMap(done => done.reconciledTransactionIds ?? []));
  const twice = uniqueTxIds.find(id => again.has(id));
  if (twice) throw new CompleteReconciliationError(409, `Transaction ${twice} is on a finished statement of this account already`);

  const txRefs = uniqueTxIds.map(txId => db.collection('transactions').doc(txId));
  const txSnaps: Array<{ exists: boolean; ref: unknown; data(): DocumentData | undefined }> = [];
  for (const ref of txRefs) txSnaps.push(await t.get(ref) as never);
  for (let i = 0; i < txSnaps.length; i++) {
    const snap = txSnaps[i];
    if (!snap.exists) throw new CompleteReconciliationError(404, `Transaction ${uniqueTxIds[i]} not found`);
    const txData = snap.data() as Transaction;
    if (txData.workspaceId !== workspaceId) {
      throw new CompleteReconciliationError(403, `Transaction ${uniqueTxIds[i]} does not belong to this workspace`);
    }
    if (txData.status === 'void' || txData.status === 'draft') {
      throw new CompleteReconciliationError(400, `Cannot reconcile ${txData.status} transaction ${uniqueTxIds[i]}`);
    }
  }

  const accountData = accountSnap.data() || {};
  const accMap = new Map([[accountId, accountData]]);
  if (resolveAccountRole(accountData as ChartAccount) !== 'cash') {
    throw new CompleteReconciliationError(400, `Account ${accountId} is not a bank or cash account`);
  }
  // The statement closes a period: recheck it against the workspace row read in this
  // transaction, because a serialized retry may have closed it after preflight.
  const statementWorkspace = await workspaceIn(db, t, workspaceId);
  try {
    assertPostingOpen(statementDate, statementWorkspace as never, actor.uid, WORLDS_UNKNOWN);
  } catch (error) {
    throw new CompleteReconciliationError(409, error instanceof Error ? error.message : String(error));
  }
  // BR-02: the last statement's ending balance, or the account's recorded opening balance when this is the first one. Read here:
  // another person may have finished one since this one was opened
  const prior = statementBefore(agreed, statementDate);
  const storedBalance = Number((accountData as { balanceCents?: unknown }).balanceCents);
  const recorded = typeof accountData.openingBalanceCents === 'number' ? accountData.openingBalanceCents : storedBalance;
  const beginningBalanceCents = typeof prior?.statementBalanceCents === 'number' ? prior.statementBalanceCents : Number.isFinite(recorded) ? Math.round(recorded) : 0;
  let selectedCents = 0;
  for (let i = 0; i < txSnaps.length; i++) {
    const snap = txSnaps[i];
    const txData = snap.data() as Transaction;
    const txDate = String(txData.date || '').slice(0, 10);
    if (txDate > statementDate.slice(0, 10)) {
      throw new CompleteReconciliationError(400, `Transaction ${uniqueTxIds[i]} is dated ${txDate}, after the statement date ${statementDate}: it cannot clear this statement`);
    }
    const unposted = unpostedEntryRefusal(txData as never);
    if (unposted) {
      throw new CompleteReconciliationError(409, `Transaction ${uniqueTxIds[i]} cannot clear account ${accountId}: ${unposted}`);
    }
    const refusal = cashMovementRefusal({ accountId, amountCents: 0 }, txData.lines, accMap, txData, homeCurrency);
    if (refusal) {
      throw new CompleteReconciliationError(400, `Transaction ${uniqueTxIds[i]} cannot clear account ${accountId}: ${refusal}`);
    }
    const legs = new Map<string, number>();
    for (const l of (txData.lines || []) as Array<{ accountId?: string }>) {
      if (l?.accountId === accountId) legs.set(accountId, (legs.get(accountId) || 0) + (lineAmount(l as never, txData, homeCurrency) || 0));
    }
    selectedCents += legs.get(accountId) || 0;
  }
  if (beginningBalanceCents + selectedCents !== statementBalanceCents) {
    throw new CompleteReconciliationError(400, `The statement balance ${statementBalanceCents} does not agree with the beginning balance ${beginningBalanceCents} plus the selected entries ${selectedCents} in account ${accountId}`);
  }

  const recRef = db.collection('reconciliations').doc(reconciliationId);
  t.create(recRef, {
    id: reconciliationId,
    workspaceId,
    uid: actor.uid,
    accountId,
    statementDate,
    statementBalanceCents,
    reconciledTransactionIds: uniqueTxIds,
    status: 'completed',
    completedAt,
    completedBy: actor.uid,
    createdAt: completedAt,
    updatedAt: completedAt,
  });

  for (const snap of txSnaps) {
    ledgerMark(t, snap.ref as never, {
      status: 'reconciled',
      reconciled: true,
      isReconciled: true,
      isCleared: true,
      clearedAt: completedAt,
      reconciledAt: completedAt,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  return { reconciliationId, completedAt, reconciledCount: uniqueTxIds.length };
}
