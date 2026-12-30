import { labelsAreText, withPartialLabels } from '../../lib/partialLabels';
import { WRITERS } from './types';
import { id200, optionalDict, optionalAny, optionalBool, z } from '../../lib/validation';
import { TransactionValidator, strictPostingRefusal } from '../../kernel/validation/TransactionValidator';
import { isUpdatedAtMismatch } from '../../lib/recordVersion';
import { assertPostingOpen, lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { refusedLabels, refusedLabelsMessage } from '../../lib/requiredLabels';
import type { DimensionDefinition, Transaction as Entry } from '../../types';
import { HttpError } from '../auth/requestUser';
import { FieldValue, isWorkspaceMemberData } from '../db/firestore';
import { ledgerRewrite, ledgerUpdateFields } from '../services/ledgerDoor';
import { revaluationEntryLock } from '../../areas/stock/server/stockRevaluationService';
import { auditSnapshot, certifyRefusal, recordEntryEditRefusal, documentEntryRefusal, isPostedEntry, postedDeletionRefusal, postedStatusRefusal, keepServerOwnedEntryFields, keepServerOwnedPartialUpdate, stripServerOwnedEntryFields, SERVER_OWNED_ENTRY_FIELDS } from '../services/ledgerEditGuards';
import { documentLinkEditRefusal } from '../services/serverPostedDocuments';
import { settlesUnpostedRefusal } from '../../areas/banking/server/reconciliationAudit';
import { keepManualJournalMarker } from '../journalEntryClass';
import { isPostable } from '../../lib/txFilters';
import { deletionSentence, deletionSnapshot } from '../services/deletionRecord';
import type { CommandContext, CommandDefinition } from './types';
import { withPostingPreview } from '../../areas/accounting/server/postingPreviewFacts';
import type { PreviewOutcome } from '../../areas/accounting/domain/postingPreview';

const id = id200;
const editInput = z.object({
  id,
  transaction: optionalDict,
  partialUpdate: optionalDict,
  expectedUpdatedAt: optionalAny,
  ifMatch: optionalBool,
}).strict();
type EditInput = z.output<typeof editInput>;
type EditPrepared = { transaction?: Record<string, unknown>; validated?: Entry };
type EditResult = { transactionId: string; transaction?: Record<string, unknown>; before: Record<string, unknown> | null; after: Record<string, unknown> | null; partial: boolean };

function fail(message: string, status = 400): never { throw new HttpError(message, status); }
function checkVersion(input: EditInput, current: Record<string, unknown>, id: string): void {
  const expected = input.expectedUpdatedAt || input.partialUpdate?.expectedUpdatedAt || input.transaction?.expectedUpdatedAt;
  if (isUpdatedAtMismatch(expected, current.updatedAt)) {
    throw Object.assign(new HttpError('version_conflict', input.ifMatch ? 412 : 409), { currentTransaction: { ...current, id } });
  }
}

async function prepareEdit(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: EditInput): Promise<EditPrepared> {
  if (input.partialUpdate) return {};
  const raw = input.transaction;
  if (!raw || !raw.workspaceId) fail('Invalid payload: missing workspaceId');
  if (raw.workspaceId !== ctx.workspaceId) fail('Workspace mismatch', 403);
  const transaction = { ...stripServerOwnedEntryFields(raw), id: raw.id || input.id, uid: ctx.actor };
  const existing = (await ctx.db.collection('transactions').doc(input.id).get()).data() as Entry | undefined;
  const docProblem = documentEntryRefusal(existing, Boolean(ctx.user.admin));
  if (docProblem) fail(docProblem, 409);
  const validated = await TransactionValidator.validateAndPrepare(transaction as Partial<Entry>, { db: ctx.db, workspaceId: ctx.workspaceId, user: { uid: ctx.actor, admin: ctx.user.admin }, wsData: ctx.workspace }, existing);
  const missing = refusedLabels(validated, ctx.workspace.dimensions as DimensionDefinition[] | undefined);
  if (missing.length) throw Object.assign(new HttpError(refusedLabelsMessage(missing), 400), { missingLabels: missing });
  return { transaction, validated };
}

export const journalEditCommand: CommandDefinition<typeof editInput, EditResult, EditPrepared> = {
  name: 'journal.edit', apiKeyScope: 'write:transactions', input: editInput, roles: WRITERS, allowPlatformAdmin: true,
  prepare: prepareEdit,
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('transactions').doc(input.id);
    const snap = await tx.get(ref);
    if (!snap.exists) fail('Not found', 404);
    const current = snap.data() || {};
    if (current.workspaceId !== ctx.workspaceId) fail('Workspace mismatch', 403);
    checkVersion(input, current, snap.id);
    const ws = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data();
    if (!isWorkspaceMemberData(ws, ctx.user, ctx.workspaceId)) fail('Not a member', 403);
    const before = auditSnapshot(current as Partial<Entry>);
    if (input.partialUpdate) {
      const partial = input.partialUpdate;
      if (current.date) assertPostingOpen(current.date, ws, ctx.actor, worldValuesOfEntry(current as never, ws));
      if ((current.status === 'certified' || current.status === 'void') && !ctx.user.admin) fail(`Forbidden: Transaction status is locked (${current.status}).`, 403);
      const lockedField = Object.keys(partial).some(k => ['status', 'type', 'reversalEventId', 'isDeleted', 'deletedAt'].includes(k) || k === 'metadata' || k.startsWith('metadata.'));
      const revaluation = lockedField ? revaluationEntryLock(current) : null;
      if (revaluation) fail(revaluation);
      const documentProblem = documentEntryRefusal(current, Boolean(ctx.user.admin), Object.keys(partial)) || recordEntryEditRefusal(current, Boolean(ctx.user.admin), Object.keys(partial))
        || documentLinkEditRefusal(current, partial);
      if (documentProblem) fail(documentProblem, 409);
      const unpost = certifyRefusal(current.status, partial.status, Boolean(ctx.user.admin)) || postedStatusRefusal(current as Partial<Entry>, partial.status, Boolean(ctx.user.admin)) || postedDeletionRefusal(current as Partial<Entry>, partial as Partial<Entry>, Boolean(ctx.user.admin));
      if (unpost) fail(unpost, 409);
      if (!ctx.user.admin && isPostedEntry(current as Partial<Entry>) && ['exchangeRate', 'currency', 'baseAmountCents', 'homeAmountCents'].some(key => key in partial && partial[key] !== current[key])) {
        fail("A posted entry's currency and exchange rate are not changed in place. Post a reversing entry and a corrected one instead.", 409);
      }
      if (['lines', 'amountCents', 'totalAmountCents', 'workspaceId', 'date', 'uid'].some(key => partial[key] !== undefined)) fail('Restricted fields cannot be modified via partialUpdate. Use a full transaction update instead.');
      const allowed = ['draft', 'pending', 'certified', 'void', 'reconciled', 'completed', 'failed', 'flagged', 'reviewed', 'overdue', 'approved'];
      if (partial.status && !allowed.includes(String(partial.status))) fail(`Invalid status '${partial.status}'.`);
      let safe = { ...partial }; delete safe.workspaceId; delete safe.uid; delete safe.id; delete safe.expectedUpdatedAt;
      // Consolidation-only is server-owned: strip any attempted marker, keeping the stored one on elimination journals.
      safe = keepServerOwnedPartialUpdate(current, safe);
      // QT1: a partial update replaces `metadata` whole, so a stored manual-journal marker is put back before the
      // entry is audited and written (the quota counts it; an edit must not drop the entry out of the count)
      safe = keepManualJournalMarker(current, safe);
      // RV2: who reversed or corrected the entry is the server's to record; a partial update can't set or clear it
      // (a dotted key such as `parentEventId.x` included: it would write a nested value under the field)
      for (const key of Object.keys(safe)) if ((SERVER_OWNED_ENTRY_FIELDS as readonly string[]).includes(key.split('.')[0])) delete safe[key];
      const merged = withPartialLabels(current, safe) as Partial<Entry>;
      if (!labelsAreText(safe)) fail('A label holds the name of one value, as text.');
      // a new label must not move the entry into another company's closed month either (as the batch edit checks it)
      if (current.date) assertPostingOpen(current.date, ws, ctx.actor, [...worldValuesOfEntry(current as never, ws), ...worldValuesOfEntry(merged, ws)]);
      // Strict dimension gates apply whenever a partial update turns a draft into a postable entry.
      if (!isPostable(current as Entry) && isPostable(merged as Entry)) {
        const strict = strictPostingRefusal(merged as Entry, ws?.dimensions as DimensionDefinition[] | undefined);
        if (strict) fail(strict, 400);
      }
      // OPEN-148 (BL1b): only a posted entry can be marked cleared or reconciled against the bank
      const unposted = settlesUnpostedRefusal(input.id, current, merged as Record<string, unknown>);
      if (unposted) fail(unposted, 409);
      const after = auditSnapshot({ ...current, ...safe } as Partial<Entry>);
      ledgerUpdateFields(tx, ref, { ...safe, updatedAt: FieldValue.serverTimestamp() });
      return { transactionId: input.id, before, after, partial: true };
    }
    const prepared = ctx.prepared as EditPrepared;
    // Preparation was outside the transaction. Revalidate using this transaction's account and
    // workspace snapshots so concurrent chart, currency or required-label changes cannot slip in.
    const validated = await TransactionValidator.validateAndPrepare({ ...prepared.transaction } as Partial<Entry>, { db: ctx.db, workspaceId: ctx.workspaceId, user: { uid: ctx.actor, admin: ctx.user.admin }, wsData: ws }, current as Entry, tx);
    const missing = refusedLabels(validated, ws?.dimensions as DimensionDefinition[] | undefined);
    if (missing.length) throw Object.assign(new HttpError(refusedLabelsMessage(missing), 400), { missingLabels: missing });
    const documentProblem = documentEntryRefusal(current, Boolean(ctx.user.admin)) || recordEntryEditRefusal(current, Boolean(ctx.user.admin)) || documentLinkEditRefusal(current, { metadata: validated.metadata });
    if (documentProblem) fail(documentProblem, 409);
    const revaluation = revaluationEntryLock(current);
    if (revaluation) fail(revaluation);
    if ((current.status === 'certified' || current.status === 'void' || current.isCleared === true) && !ctx.user.admin) fail('Cannot modify certified, cleared, or voided transactions');
    const unpost = postedStatusRefusal(current as Partial<Entry>, validated.status, Boolean(ctx.user.admin)) || postedDeletionRefusal(current as Partial<Entry>, prepared.transaction as Partial<Entry>, Boolean(ctx.user.admin));
    if (unpost) fail(unpost, 409);
    for (const date of [current.date, validated.date]) {
      const lock = date ? postingLock(date, ws, ctx.actor, [...worldValuesOfEntry(current as never, ws), ...worldValuesOfEntry(validated, ws)]) : null;
      if (lock) fail(lockMessage(date, lock));
    }
    const save = { ...validated } as Entry & { expectedUpdatedAt?: unknown }; delete save.expectedUpdatedAt;
    // QT1: as for a partial update, a full rewrite of a manual journal keeps the server's marker
    // RV2: a full rewrite keeps who reversed or corrected the entry as stored
    const kept = keepServerOwnedEntryFields(current, keepManualJournalMarker(current, save));
    const unposted = settlesUnpostedRefusal(input.id, current, kept as unknown as Record<string, unknown>);
    if (unposted) fail(unposted, 409);
    const after = auditSnapshot(kept);
    ledgerRewrite(tx, ref, { ...kept, updatedAt: FieldValue.serverTimestamp() });
    return { transactionId: input.id, transaction: prepared.transaction, before, after, partial: false };
  },
  async preview(ctx, input) {
    const doc = await ctx.db.collection('transactions').doc(input.id).get();
    if (!doc.exists || doc.data()?.workspaceId !== ctx.workspaceId) fail('Not found', 404);
    const current = doc.data() as Entry;
    checkVersion(input, current as unknown as Record<string, unknown>, input.id);
    let proposed: Entry;
    if (input.partialUpdate) {
      const partial = input.partialUpdate;
      const meta = partial.metadata;
      const metaPatch = typeof meta === 'object' && meta && !Array.isArray(meta) ? meta as Record<string, unknown> : undefined;
      proposed = {
        ...current,
        ...partial,
        id: input.id,
        ...(metaPatch ? { metadata: { ...(current.metadata || {}), ...metaPatch } } : {}),
      } as Entry;
    } else {
      const prepared = await prepareEdit(ctx, input);
      if (!prepared.validated) fail('Invalid payload', 400);
      proposed = prepared.validated;
    }
    // Refuse exactly where the save refuses, before showing lines.
    const documentProblem = documentEntryRefusal(current, Boolean(ctx.user.admin))
      || recordEntryEditRefusal(current, Boolean(ctx.user.admin), Object.keys(input.partialUpdate || {}))
      || documentLinkEditRefusal(current, input.partialUpdate || { metadata: proposed.metadata });
    if (documentProblem) fail(documentProblem, 409);
    const revaluation = revaluationEntryLock(current);
    if (revaluation) fail(revaluation, 409);
    if ((current.status === 'certified' || current.status === 'void' || current.isCleared === true) && !ctx.user.admin) fail('Cannot modify certified, cleared, or voided transactions', 409);
    const unpost = postedStatusRefusal(current, proposed.status, Boolean(ctx.user.admin)) || postedDeletionRefusal(current, proposed, Boolean(ctx.user.admin));
    if (unpost) fail(unpost, 409);
    const ws = ctx.workspace;
    for (const date of [current.date, proposed.date]) {
      const dateText = date ? String(date).slice(0, 10) : '';
      const lock = dateText ? postingLock(dateText, ws, ctx.actor, [...worldValuesOfEntry(current as never, ws), ...worldValuesOfEntry(proposed as never, ws)]) : null;
      if (lock) fail(lockMessage(dateText, lock), 400);
    }
    if (!input.partialUpdate) {
      const settled = settlesUnpostedRefusal(input.id, current, proposed as unknown as Record<string, unknown>);
      if (settled) fail(settled, 409);
    }
    const outcomes: PreviewOutcome[] = [
      { kind: 'posting', message: input.partialUpdate ? 'The selected review fields change; the posted lines stay as they are.' : 'The entry replaces the saved entry; prior lines are reversed and the prepared lines below are posted.' },
    ];
    return withPostingPreview(ctx, {
      title: `Edit transaction ${input.id}`,
      lines: [input.partialUpdate ? 'Change selected non-restricted fields' : 'Replace the entry with the validated details'],
    }, [proposed], { outcomes });
  },
  audit(input, result) { const partial = result.partial; return { action: partial ? 'TRANSACTION_UPDATED_PARTIAL' : 'TRANSACTION_UPDATED', entityType: 'transaction', entityId: input.id, description: `${partial ? 'Partial' : 'Full'} update on transaction ref [${input.id}].`, details: { before: result.before, after: result.after } }; },
  inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Edit a journal entry or its review fields; do not use it to change a source-document entry or bypass closed periods.', example: { id: 'tx_123', partialUpdate: { notes: 'Reviewed' } }, refusals: [
    { code: 'CONFLICT', when: 'The entry changed or belongs to a source document.', next: 'Reload it or change the document instead.' },
    { code: 'PERIOD_LOCKED', when: 'An affected date is closed.', next: 'Ask an owner to reopen the period.' },
  ] },
};

const deleteInput = z.object({ id }).strict();
type DeleteResult = { deletedId: string; deleted: Record<string, unknown>; bookCurrency?: string };
export const journalDeleteCommand: CommandDefinition<typeof deleteInput, DeleteResult> = {
  name: 'journal.delete', apiKeyScope: 'write:transactions', input: deleteInput, roles: WRITERS, allowPlatformAdmin: true,
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('transactions').doc(input.id);
    const doc = await tx.get(ref);
    if (!doc.exists) fail('Transaction not found', 404);
    const data = doc.data() || {};
    if (!data.workspaceId) fail('Corrupt transaction: missing workspaceId');
    if (data.workspaceId !== ctx.workspaceId) fail('Workspace mismatch: transaction belongs to a different workspace', 403);
    const ws = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data();
    if (!isWorkspaceMemberData(ws, ctx.user, ctx.workspaceId)) fail('Not a member', 403);
    // The legacy route's requireOpenPeriod middleware refuses every non-draft deletion, including admins.
    if (data.status && data.status !== 'draft') fail(`Forbidden: Only draft documents can be deleted. Current status: ${data.status}. Posted documents must be voided, never deleted.`, 403);
    const lock = data.date ? postingLock(data.date, ws, ctx.actor, worldValuesOfEntry(data as never, ws)) : null;
    if (lock) fail(lockMessage(data.date, lock));
    const revaluation = revaluationEntryLock(data); if (revaluation) fail(revaluation, 409);
    if ((data.status === 'certified' || data.status === 'void' || data.isCleared === true || data.reconciled === true || data.isReconciled === true) && !ctx.user.admin) fail(`Forbidden: Transaction status is audited, cleared, reconciled, or locked (${data.status}). Destructive actions are restricted to administrators.`, 403);
    const meta = (data.metadata || {}) as Record<string, unknown>;
    if (meta.invoiceId || meta.billId || meta.paymentId || meta.creditNoteId || meta.vendorCreditId) fail('Cannot delete a ledger entry posted by a source document; void or reverse the document instead.', 409);
    if (isPostedEntry(data as Partial<Entry>) && !ctx.user.admin) fail('Posted ledger entries cannot be hard-deleted; post a reversing entry via POST /api/v1/transactions/:id/reverse.', 409);
    tx.delete(ref);
    return { deletedId: input.id, deleted: data, ...(typeof ws?.currency === 'string' ? { bookCurrency: ws.currency } : {}) };
  },
  async preview(ctx, input) { const doc = await ctx.db.collection('transactions').doc(input.id).get(); if (!doc.exists || doc.data()?.workspaceId !== ctx.workspaceId) fail('Transaction not found', 404); return { title: `Delete draft transaction ${input.id}`, lines: ['Only an unprotected draft in an open period can be removed'] }; },
  audit(_input, result) { return { action: 'TRANSACTION_DELETED', entityType: 'transaction', entityId: result.deletedId, description: deletionSentence('transactions', result.deletedId, result.deleted, result.bookCurrency), details: { deleted: deletionSnapshot(result.deleted) } }; },
  inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Delete an unprotected draft journal entry; do not use it to remove a posted entry, which must be reversed.', example: { id: 'tx_draft' }, refusals: [
    { code: 'FORBIDDEN', when: 'The entry is posted or otherwise locked.', next: 'Reverse the entry rather than deleting it.' },
    { code: 'PERIOD_LOCKED', when: 'The entry is dated in a closed period.', next: 'Ask an owner to reopen it.' },
  ] },
};
