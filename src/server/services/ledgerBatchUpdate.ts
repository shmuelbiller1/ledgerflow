import type { Firestore, Transaction as DbTransaction } from '../db/firestore';
import { FieldValue, isWorkspaceMemberData } from '../db/firestore';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import type { DimensionDefinition, Transaction } from '../../types';
import { assertPostingOpen, worldValuesOfEntry } from '../../lib/periodLock';
import { isPostable, settleHomeCurrency } from '../../lib/txFilters';
import { strictPostingRefusal } from '../../kernel/validation/TransactionValidator';
import { isUpdatedAtMismatch } from '../../lib/recordVersion';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { checkLedgerEntry } from './ledgerDoor';
import { revaluationEntryLock } from './stockRevaluationService';
import { writeServerAuditLog } from './auditLogService';
import { auditSnapshot, depositEditRefusal, isPostedEntry, postedStatusRefusal } from './ledgerEditGuards';
import { settlesUnpostedRefusal } from './reconciliationAudit';

function homeDebits(tx: Transaction): number {
  return (tx.lines || []).reduce((sum, line) => {
    const l = line as unknown as Record<string, unknown>;
    const home = Number.isInteger(l.baseAmountCents) ? Number(l.baseAmountCents)
      : Math.round(Number(l.amountCents) * Number(l.exchangeRate ?? tx.exchangeRate ?? 1));
    return home > 0 ? sum + home : sum;
  }, 0);
}


function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort(byCodeUnit).map(key => [key, stableValue((value as Record<string, unknown>)[key])]));
}

function linesDifferOnlyByDimensions(before: unknown, after: unknown): boolean {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return false;
  let dimensionsChanged = false;
  const onlyDimensionsChanged = before.every((raw, i) => {
    if (!raw || typeof raw !== 'object' || !after[i] || typeof after[i] !== 'object') return false;
    const left = { ...(raw as Record<string, unknown>) };
    const right = { ...(after[i] as Record<string, unknown>) };
    if (JSON.stringify(stableValue(left.dimensions)) !== JSON.stringify(stableValue(right.dimensions))) dimensionsChanged = true;
    delete left.dimensions; delete right.dimensions;
    return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
  });
  return onlyDimensionsChanged && dimensionsChanged;
}

export const RULE_MAX = 2000;

export const BATCH_STATUSES = [
  'draft', 'pending', 'void', 'reconciled', 'completed', 'failed', 'flagged', 'reviewed', 'overdue', 'approved',
];

export const BATCH_FIELDS = new Set([
  'metadata.suggestedAccountId', 'metadata.editedByHuman',
  'lines', 'description', 'status', 'tags', 'classId', 'locationId', 'projectId', 'dimensions',
  'dimensions.category', 'dimensions.project', 'category', 'isLocked', 'isFlagged', 'isReviewed', 'isCleared',
  'reconciled', 'isReconciled', 'reconciledAt', 'isTransfer', 'transferDetails', 'verification', 'notes', 'memo',
  'updatedAt',
]);

const METADATA_STAMPS: Record<string, 'string' | 'boolean'> = {
  'metadata.suggestedAccountId': 'string',
  'metadata.editedByHuman': 'boolean',
};

export interface BatchUpdate {
  id: string;
  data?: Record<string, unknown>;
  expectedUpdatedAt?: string;
}

export interface BatchActor {
  workspaceId: string;
  uid: string;
  email?: string;
  admin?: boolean;
}

export function batchProblem(updates: ReadonlyArray<Partial<BatchUpdate> & { id?: unknown }>): string | null {
  if (updates.length === 0) return 'Missing workspaceId or updates';
  if (updates.length > RULE_MAX) return `At most ${RULE_MAX} entries per batch`;
  const ids = updates.map(update => String(update?.id ?? ''));
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) return 'Each entry once, with its id';
  for (const update of updates) {
    const refused = Object.keys(update.data || {}).filter(key => key !== 'expectedUpdatedAt' && !BATCH_FIELDS.has(key));
    if (refused.length) return `These fields cannot be changed in a batch: ${refused.join(', ')} (entry ${update.id})`;
    for (const [key, kind] of Object.entries(METADATA_STAMPS)) {
      const value = (update.data as Record<string, unknown> | undefined)?.[key];
      if (value === undefined) continue;
      const wrong = kind === 'string' ? typeof value !== 'string' || !value.trim() || value.length > 200 : typeof value !== 'boolean';
      if (wrong) return `The value sent for ${key} is not valid (entry ${update.id})`;
    }
  }
  return null;
}

export class BatchVersionConflict extends Error {
  readonly status = 409;
  constructor(readonly transactionId: string, readonly current: Record<string, unknown>) {
    super(`Transaction ${transactionId} was modified by another user. Nothing in this batch was saved.`);
    this.name = 'BatchVersionConflict';
  }
}

export async function batchWrites(db: Firestore, actor: BatchActor, updates: readonly BatchUpdate[], outerTx?: DbTransaction): Promise<{ updated: number }> {
  const problem = batchProblem(updates);
  if (problem) throw Object.assign(new Error(problem), { status: 400 });
  const { workspaceId, uid } = actor;
  const ids = updates.map(update => String(update.id));
  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async t => {
    const workspace = (await t.get(db.collection('workspaces').doc(workspaceId))).data();
    if (!actor.admin && (!workspace || !isWorkspaceMemberData(workspace, { uid }, workspaceId) || !LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, uid)))) {
      throw Object.assign(new Error('Only owners, accountants and bookkeepers change entries'), { status: 400 });
    }
    const refs = ids.map(id => db.collection('transactions').doc(id));
    const docs = await Promise.all(refs.map(ref => t.get(ref)));
    const accountIds = new Set<string>();
    for (const update of updates) {
      for (const line of (update.data?.lines as Array<{ accountId?: string }> | undefined) || []) {
        if (line?.accountId) accountIds.add(String(line.accountId));
      }
    }
    const accountDocs = await Promise.all([...accountIds].map(id => t.get(db.collection('chartAccounts').doc(id))));
    const ownAccounts = new Set(accountDocs.filter(doc => doc.exists && doc.data()?.workspaceId === workspaceId).map(doc => doc.id));

    const writes: Array<{ ref: (typeof refs)[number]; data: Record<string, unknown> }> = [];
    const changes: Array<Record<string, unknown>> = [];
    for (let index = 0; index < docs.length; index += 1) {
      const doc = docs[index];
      const id = ids[index];
      if (!doc.exists) throw Object.assign(new Error(`Transaction ${id} not found`), { status: 400 });
      const entry = doc.data();
      if (entry?.workspaceId !== workspaceId) throw Object.assign(new Error(`Transaction ${id} does not belong to this workspace`), { status: 400 });
      const storedWorlds = worldValuesOfEntry(entry as never, workspace as never);
      if (entry?.date) assertPostingOpen(entry.date, workspace as never, uid, storedWorlds);
      const newDate = (updates[index].data as { date?: unknown } | undefined)?.date;
      if (typeof newDate === 'string' && newDate) assertPostingOpen(newDate, workspace as never, uid, storedWorlds);
      const revaluationLock = revaluationEntryLock(entry);
      if (revaluationLock) throw Object.assign(new Error(revaluationLock), { status: 400 });

      const updateData = { ...updates[index].data } as Record<string, unknown>;
      const unposted = settlesUnpostedRefusal(id, entry, { ...(entry || {}), ...updateData });
      if (unposted) throw Object.assign(new Error(unposted), { status: 409 });
      const expectedUpdatedAt = updates[index].expectedUpdatedAt || updateData.expectedUpdatedAt;
      const settledFlag = entry?.isCleared === true || entry?.reconciled === true || entry?.isReconciled === true;
      const unsettles = ['isCleared', 'reconciled', 'isReconciled', 'reconciledAt'].some(key => key in updateData && updateData[key] !== entry?.[key]);
      const labelsOnly = updateData.lines !== undefined && linesDifferOnlyByDimensions(entry?.lines, updateData.lines);
      const touchesAmounts = (updateData.lines !== undefined && !labelsOnly) || updateData.status !== undefined || unsettles;
      if (!actor.admin && ((entry?.status === 'certified' || entry?.status === 'void') || (settledFlag && touchesAmounts))) {
        throw Object.assign(new Error(`Forbidden: Transaction ${id} status is locked, cleared, or reconciled.`), { status: 400 });
      }
      delete updateData.expectedUpdatedAt;
      if (isUpdatedAtMismatch(expectedUpdatedAt, entry?.updatedAt)) {
        throw new BatchVersionConflict(id, { ...(entry || {}), id: doc.id });
      }
      const metadata = (entry?.metadata || {}) as Record<string, unknown>;
      const stamps: Record<string, unknown> = {};
      for (const key of Object.keys(METADATA_STAMPS)) {
        if (key in updateData) {
          stamps[key.slice('metadata.'.length)] = updateData[key];
          delete updateData[key];
        }
      }
      if (((updateData.lines !== undefined && !labelsOnly) || updateData.status !== undefined)
        && (metadata.invoiceId || metadata.billId || metadata.paymentId || metadata.creditNoteId || metadata.vendorCreditId)) {
        throw Object.assign(new Error(`Entry ${id} belongs to a source document; update or void the document instead.`), { status: 400 });
      }
      if (updateData.lines !== undefined) {
        const lines = updateData.lines as Array<{ accountId?: string; amountCents?: number }>;
        if (!Array.isArray(lines) || lines.length < 2) throw Object.assign(new Error(`Entry ${id} needs at least two lines`), { status: 400 });
        if (!actor.admin && isPostedEntry(entry as Partial<Transaction>)) {
          const entryRate = Number(entry?.exchangeRate ?? 1);
          const oldLines = (Array.isArray(entry?.lines) ? entry.lines : []) as Array<Record<string, unknown>>;
          const rates = new Set([entryRate, ...oldLines.map(line => Number(line.exchangeRate ?? entryRate))]);
          if (lines.some(line => !rates.has(Number((line as Record<string, unknown>).exchangeRate ?? entryRate)))) {
            throw Object.assign(new Error(`Entry ${id}: a posted entry's exchange rate is not changed in a batch. Post a reversing entry and a corrected one instead.`), { status: 400 });
          }
        }
        const settled = { ...entry, ...updateData, lines: lines.map(line => ({ ...line })) } as Transaction;
        settleHomeCurrency(settled, (workspace as { currency?: string } | undefined)?.currency);
        updateData.lines = settled.lines;
        checkLedgerEntry(settled as unknown as Record<string, unknown>);
        if (!actor.admin && isPostedEntry(entry as Partial<Transaction>) && Array.isArray(entry?.lines)
          && Math.abs(homeDebits(entry as Transaction) - homeDebits(settled)) > lines.length) {
          throw Object.assign(new Error(`Entry ${id}: a batch may not change what a posted entry is worth in the home currency; edit or reverse the entry instead`), { status: 400 });
        }
        const unknown = lines.filter(line => !line.accountId || !ownAccounts.has(String(line.accountId)));
        if (unknown.length) throw Object.assign(new Error(`Entry ${id} uses an account that is not in this workspace`), { status: 400 });
        const total = lines.reduce((sum, line) => sum + Math.max(0, Math.round(Number(line.amountCents) || 0)), 0);
        const before = Math.abs(Math.round(Number(entry?.totalAmountCents) || 0));
        if (before && total !== before) {
          throw Object.assign(new Error(`Entry ${id}: a batch may move amounts between accounts but not change the total (${before} → ${total} cents); edit the entry instead`), { status: 400 });
        }
      }
      if (updateData.status && !BATCH_STATUSES.includes(String(updateData.status))) {
        throw Object.assign(new Error(`Invalid status '${updateData.status}' provided for transaction ${id}.`), { status: 400 });
      }
      const unpost = postedStatusRefusal(entry as Partial<Transaction>, updateData.status, Boolean(actor.admin));
      if (unpost) throw Object.assign(new Error(`Entry ${id}: ${unpost}`), { status: 400 });
      // review stamps and new labels on its lines leave the deposit as it is
      const rewrite = depositEditRefusal(entry as Partial<Transaction> as Transaction, Boolean(actor.admin), Object.keys(updateData).filter(k => !(k in METADATA_STAMPS) && !(k === 'lines' && labelsOnly)));
      if (rewrite) throw Object.assign(new Error(`Entry ${id}: ${rewrite}`), { status: 409 });
      const merged = { ...entry, ...updateData, ...(Object.keys(stamps).length ? { metadata: { ...metadata, ...stamps } } : {}) } as unknown as Transaction;
      if (entry?.date) {
        const proposedWorlds = worldValuesOfEntry(merged, workspace as never);
        assertPostingOpen(entry.date, workspace as never, uid, [...new Set([...storedWorlds, ...proposedWorlds])]);
      }
      if (!isPostable(entry as Transaction) && isPostable(merged)) {
        const strictRefusal = strictPostingRefusal(merged, (workspace as { dimensions?: DimensionDefinition[] } | undefined)?.dimensions);
        if (strictRefusal) throw Object.assign(new Error(`Entry ${id}: ${strictRefusal}`), { status: 400 });
      }
      if (updateData.lines !== undefined || updateData.status !== undefined) {
        changes.push({ id, before: auditSnapshot(entry as Partial<Transaction>), after: auditSnapshot({ ...entry, ...updateData } as Partial<Transaction>), ...(updateData.lines !== undefined ? { linesBefore: entry?.lines ?? null, linesAfter: updateData.lines } : {}) });
      }
      writes.push({
        ref: doc.ref,
        data: {
          ...updateData,
          ...(Object.keys(stamps).length ? { metadata: { ...metadata, ...stamps } } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
    }

    for (const write of writes) t.update(write.ref, write.data);
    await writeServerAuditLog({
      workspaceId,
      uid,
      email: actor.email,
      action: 'TRANSACTIONS_BATCH_UPDATED',
      entityType: 'transaction',
      entityId: ids[0] || 'batch',
      details: { description: `Updated ${writes.length} transaction(s) in batch`, count: writes.length, ...(changes.length ? { changes } : {}) },
    }, { db, tx: t });
    return { updated: writes.length };
  });
}
