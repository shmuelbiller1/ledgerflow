import { labelsAreText, withPartialLabels } from '../../lib/partialLabels';
import { WRITERS } from './types';
import { id200, optionalDict, optionalAny, optionalBool, z } from '../../lib/validation';
import { TransactionValidator, strictPostingRefusal } from '../../kernel/validation/TransactionValidator';
import { isUpdatedAtMismatch } from '../../lib/recordVersion';
import { assertPostingOpen, lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { refusedLabels, refusedLabelsMessage } from '../../lib/requiredLabels';
import type { DimensionDefinition, Transaction as Entry } from '../../types';
import { HttpError } from '../auth/requestUser';
import { FieldValue, isWorkspaceMemberData, type Firestore } from '../db/firestore';
import { ledgerRewrite, ledgerUpdateFields } from '../services/ledgerDoor';
import { revaluationEntryLock } from '../../areas/stock/server/stockRevaluationService';
import { auditSnapshot, certifyRefusal, recordEntryEditRefusal, documentEntryRefusal, isPostedEntry, postedDeletionRefusal, postedEntryRewriteRefusal, postedStatusRefusal, keepServerOwnedEntryFields, keepServerOwnedPartialUpdate, stripServerOwnedEntryFields, SERVER_OWNED_ENTRY_FIELDS } from '../services/ledgerEditGuards';
import { entryOriginOf } from '../../lib/entryOrigin';
import { documentLinkEditRefusal } from '../services/serverPostedDocuments';
import { settlesUnpostedRefusal } from '../../areas/banking/server/reconciliationAudit';
import { keepManualJournalMarker } from '../journalEntryClass';
import { isPostable } from '../../lib/txFilters';
import { deletionSentence, deletionSnapshot } from '../services/deletionRecord';
import { ledgerInputRefusal } from '../../areas/accounting/server/inputValueChecks';
import { journalLineVendorRefusal } from '../../areas/accounting/server/journalLineVendorRefusal';
import { CommandRefusal } from '../utils/commandExecutor';
import type { CommandDefinition } from './types';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan, type ContactBalanceOverlay } from '../../areas/accounting/server/contactBalanceRefresh';
import { directoryAuthorityOf, hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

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

/**
 * TB-14 review: a metadata field sent as a dotted key ("metadata.customerId") is part of the entry being corrected —
 * the customer a credit to receivables belongs to, among others — so it is folded into the entry *before* the input
 * checks read it. `besideTheLines` writes the same key later; this only makes the checks see what will be written.
 */
export function withDottedMetadata(entry: Record<string, unknown>, update: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...entry };
  for (const [key, value] of Object.entries(update)) {
    if (!key.startsWith('metadata.') || key === 'metadata.') continue;
    delete merged[key]; // folded into metadata below; the literal dotted key is never stored
    const path = key.slice('metadata.'.length).split('.');
    // Defence in depth: never walk dotted keys into prototype machinery (APP-03). The copy-first
    // merge already keeps Object.prototype untouched; this makes the refusal explicit.
    if (path.some(step => step === '__proto__' || step === 'constructor' || step === 'prototype')) continue;
    const metadata = { ...(merged.metadata && typeof merged.metadata === 'object' && !Array.isArray(merged.metadata) ? merged.metadata as Record<string, unknown> : {}) };
    let cursor = metadata;
    for (const step of path.slice(0, -1)) {
      const next = cursor[step];
      cursor[step] = next && typeof next === 'object' && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {};
      cursor = cursor[step] as Record<string, unknown>;
    }
    cursor[path[path.length - 1]] = value;
    merged.metadata = metadata;
  }
  return merged;
}

/** The shared checks over an entry this door is about to write. */
async function entryProblem(
  ctx: { db: Firestore; workspaceId: string },
  entry: Record<string, unknown> | Partial<Entry>,
  posting = false,
): Promise<CommandRefusal | null> {
  const refusal = await ledgerInputRefusal(ctx.db, ctx.workspaceId, entry as Record<string, unknown>, undefined, posting ? { posting: true } : undefined);
  if (refusal) return new CommandRefusal(refusal.message, refusal.status, refusal.code, refusal.details);
  const vendorProblem = await journalLineVendorRefusal(ctx.db, ctx.workspaceId, entry as { lines?: unknown });
  return vendorProblem ? new CommandRefusal(vendorProblem.message, vendorProblem.status, vendorProblem.code) : null;
}
function checkVersion(input: EditInput, current: Record<string, unknown>, id: string): void {
  const expected = input.expectedUpdatedAt || input.partialUpdate?.expectedUpdatedAt || input.transaction?.expectedUpdatedAt;
  if (isUpdatedAtMismatch(expected, current.updatedAt)) {
    throw Object.assign(new HttpError('version_conflict', input.ifMatch ? 412 : 409), { currentTransaction: { ...current, id } });
  }
}

/**
 * TB-15 (#2086): what a partial update writes beside the lines — its notes, its flag, its labels. The same rules the
 * notes-only update meets (server-owned fields stay the server's, the manual-journal marker is kept, a label holds
 * text), and `metadata.<key>` is one key of a whole `metadata` object, because a corrected entry is written whole.
 */
/**
 * A label sent as null (or an empty name) means "no label", so the entry is read as one that has none: the required
 * label check then refuses it, instead of accepting the entry because a key is present with nothing in it.
 */
function withoutEmptyLabels<T extends Record<string, unknown>>(entry: T): T {
  const dims = entry.dimensions;
  if (!dims || typeof dims !== 'object' || Array.isArray(dims)) return entry;
  const kept = Object.fromEntries(Object.entries(dims as Record<string, unknown>)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== ''));
  return { ...entry, dimensions: kept };
}

function besideTheLines(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  kept: Record<string, unknown>,
): Record<string, unknown> {
  const beside: Record<string, unknown> = {};
  const dotted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (['lines', 'amountCents', 'totalAmountCents', 'workspaceId', 'uid', 'id', 'expectedUpdatedAt'].includes(key)) continue;
    if (key.startsWith('metadata.')) {
      const sub = key.slice('metadata.'.length);
      if (!sub || sub.includes('.') || sub === '__proto__' || sub === 'constructor' || sub === 'prototype') continue; // APP-03
      dotted[sub] = value;
      continue;
    }
    beside[key] = value;
  }
  // a whole `metadata` object and dotted keys in the same correction: the object sent is what the person asked for, so
  // the dotted keys are laid over it (and over the stored object when none was sent) — never over the old one alone
  if (Object.keys(dotted).length) {
    const isMap = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
    const base = isMap(beside.metadata) ? beside.metadata : isMap(current.metadata) ? current.metadata : {};
    beside.metadata = { ...base, ...dotted };
  }
  if (!Object.keys(beside).length) return kept;
  if (!labelsAreText(beside)) fail('A label holds the name of one value, as text.');
  const safe = keepManualJournalMarker(kept, keepServerOwnedPartialUpdate(kept, beside));
  for (const key of Object.keys(safe)) {
    if ((SERVER_OWNED_ENTRY_FIELDS as readonly string[]).includes(key.split('.')[0])) delete safe[key];
  }
  return withPartialLabels(kept, safe);
}

/**
 * TB-15 (#2086): correct a journal's lines. A posted entry is not rewritten in place — that is what a reversing entry
 * and a corrected one are for — and an entry that is not posted is rewritten through the same door as a full edit,
 * after the whole entry (with the new lines) has passed the same checks: the chart, the books' currency, required
 * labels, the locks, and the guards on document entries.
 */
async function journalBalancePlans(
  ctx: { db: Firestore; workspaceId: string },
  tx: Parameters<Parameters<Firestore['runTransaction']>[0]>[0],
  ws: Record<string, unknown> | undefined,
  current: Record<string, unknown>,
  next: Record<string, unknown> | null,
): Promise<ContactBalancePlan[]> {
  const oldMeta = (current.metadata || {}) as Record<string, unknown>;
  const nextMeta = (next?.metadata || {}) as Record<string, unknown>;
  const oldId = typeof oldMeta.customerId === 'string' ? oldMeta.customerId : '';
  const nextId = next ? (typeof nextMeta.customerId === 'string' ? nextMeta.customerId : '') : '';
  const targets: Array<{ customerId: string; overlay?: ContactBalanceOverlay }> = [];
  if (oldId) {
    targets.push({
      customerId: oldId,
      overlay: { transactions: [{ id: String(current.id || ''), data: oldId === nextId ? next as Record<string, unknown> : null }] },
    });
  }
  if (nextId && nextId !== oldId) {
    targets.push({ customerId: nextId, overlay: { transactions: [{ id: String(current.id || ''), data: next as Record<string, unknown> }] } });
  }
  return targets.length ? prepareCustomerBalanceRefreshes(ctx.db, tx, ctx.workspaceId, targets, ws) : [];
}

async function correctLines(
  ctx: Parameters<NonNullable<CommandDefinition<typeof editInput, EditResult, EditPrepared>['handler']>>[0],
  tx: Parameters<Parameters<Firestore['runTransaction']>[0]>[0],
  ref: Parameters<typeof ledgerUpdateFields>[1],
  current: Record<string, unknown>,
  transactionId: string,
  ws: Record<string, unknown> | undefined,
  partial: Record<string, unknown>,
  before: Record<string, unknown> | null,
): Promise<EditResult> {
  const entry = current as Partial<Entry>;
  if (isPostedEntry(entry)) {
    fail('A posted entry’s lines are not corrected in place. Post a reversing entry and a corrected one instead.', 409);
  }
  const asked = { ...partial };
  delete asked.expectedUpdatedAt;
  const documentProblem = documentEntryRefusal(current as Partial<Entry>, hasPlatformAdminOverride(ctx.user), Object.keys(asked))
    || recordEntryEditRefusal(current as Partial<Entry>, hasPlatformAdminOverride(ctx.user), Object.keys(asked))
    || documentLinkEditRefusal(current as Partial<Entry>, asked);
  if (documentProblem) fail(documentProblem, 409);
  if (Array.isArray(partial.lines) && partial.lines.length < 2) fail('An entry has at least two lines');
  // TB-15 review: a label sent beside the lines ("dimensions.world") is part of the entry being corrected, so it is
  // folded in *before* the validator and the closed-month check read the entry — otherwise a correction could name a
  // company whose month is closed and be written into it, while the same label on its own was refused.
  const merged = withoutEmptyLabels(withDottedMetadata(withPartialLabels({ ...current, ...asked, id: transactionId, workspaceId: ctx.workspaceId }, asked), asked));
  // A line correction keeps the same checks as journal.create: it cannot leave an entry of nothing, and a credit
  // to receivables still needs its customer (including a customer sent as a dotted metadata key, folded above).
  const linesProblem = await entryProblem(ctx, merged, true);
  if (linesProblem) throw linesProblem;
  const validated = await TransactionValidator.validateAndPrepare(merged as unknown as Partial<Entry>, {
    db: ctx.db, workspaceId: ctx.workspaceId, user: { ...directoryAuthorityOf(ctx.user), uid: ctx.actor }, wsData: ws,
  }, current as unknown as Entry, tx);
  const missingLabels = refusedLabels(validated, ws?.dimensions as DimensionDefinition[] | undefined);
  if (missingLabels.length) throw Object.assign(new HttpError(refusedLabelsMessage(missingLabels), 400), { missingLabels });
  if (entry.date) assertPostingOpen(entry.date, ws, ctx.actor, [...worldValuesOfEntry(entry as never, ws), ...worldValuesOfEntry(validated, ws)]);
  const save = { ...validated } as Entry & { expectedUpdatedAt?: unknown };
  delete save.expectedUpdatedAt;
  const kept = keepServerOwnedEntryFields(current as Partial<Entry>, keepManualJournalMarker(current as Partial<Entry>, save as unknown as Record<string, unknown>));
  // the notes, the flag and the labels sent beside the lines are written too, or a correction would answer 200 and
  // quietly drop half of what was asked (a whole entry is written here, so they are merged into it)
  const written = besideTheLines(current, partial, kept as Record<string, unknown>);
  const unposted = settlesUnpostedRefusal(transactionId, current, written);
  if (unposted) fail(unposted, 409);
  const balancePlans = await journalBalancePlans(ctx, tx, ws, current, written as Record<string, unknown>);
  ledgerRewrite(tx, ref, { ...written, updatedAt: FieldValue.serverTimestamp() });
  stageCustomerBalanceRefresh(tx, balancePlans);
  return { transactionId, before, after: auditSnapshot(written as Partial<Entry>), partial: true };
}

export const journalEditCommand: CommandDefinition<typeof editInput, EditResult, EditPrepared> = {
  name: 'journal.edit', apiKeyScope: 'write:transactions', input: editInput, roles: WRITERS, allowPlatformAdmin: true,
  async prepare(ctx, input) {
    if (input.partialUpdate) return {};
    const raw = input.transaction;
    if (!raw) fail('Invalid payload: missing transaction');
    // TB-15 (#2086): the entry's own workspace is the command's, so a caller that does not name it (the schema has no
    // such field) is not refused for the one thing it cannot know. Naming another workspace is still refused.
    if (raw.workspaceId !== undefined && raw.workspaceId !== ctx.workspaceId) fail('Workspace mismatch', 403);
    raw.workspaceId = ctx.workspaceId;
    const transaction = { ...stripServerOwnedEntryFields(raw), id: raw.id || input.id, uid: ctx.actor };
    const existing = (await ctx.db.collection('transactions').doc(input.id).get()).data() as Entry | undefined;
    const docProblem = documentEntryRefusal(existing, hasPlatformAdminOverride(ctx.user));
    if (docProblem) fail(docProblem, 409);
    // TB-14 (#2086): a whole rewrite asks what journal.create asks, in the same words
    const replacedProblem = await entryProblem(ctx, transaction);
    if (replacedProblem) throw replacedProblem;
    const validated = await TransactionValidator.validateAndPrepare(transaction as unknown as Partial<Entry>, { db: ctx.db, workspaceId: ctx.workspaceId, user: { ...directoryAuthorityOf(ctx.user), uid: ctx.actor }, wsData: ctx.workspace }, existing);
    const missing = refusedLabels(validated, ctx.workspace.dimensions as DimensionDefinition[] | undefined);
    if (missing.length) throw Object.assign(new HttpError(refusedLabelsMessage(missing), 400), { missingLabels: missing });
    return { transaction, validated };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('transactions').doc(input.id);
    const snap = await tx.get(ref);
    if (!snap.exists) fail('Not found', 404);
    const current = snap.data() || {};
    if (current.workspaceId !== ctx.workspaceId) fail('Workspace mismatch', 403);
    checkVersion(input, current, snap.id);
    const ws = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data();
    if (!isWorkspaceMemberData(ws, ctx.user, ctx.workspaceId) && !hasPlatformAdminOverride(ctx.user)) fail('Not a member', 403);
    const before = auditSnapshot(current as Partial<Entry>);
    if (input.partialUpdate) {
      const partial = input.partialUpdate;
      // TB-15: a journal's lines are corrected, not only its notes. A partial update that names lines (or the amounts)
      // replaces the entry's ledger part under the same rules as a full edit; everything else in it is written beside.
      if (['lines', 'amountCents', 'totalAmountCents'].some(key => partial[key] !== undefined)) {
        return correctLines(ctx, tx, ref, current ?? {}, snap.id, ws, partial, before);
      }
      if (current.date) assertPostingOpen(current.date, ws, ctx.actor, worldValuesOfEntry(current as never, ws));
      if ((current.status === 'certified' || current.status === 'void') && !hasPlatformAdminOverride(ctx.user)) fail(`Forbidden: Transaction status is locked (${current.status}).`, 403);
      const lockedField = Object.keys(partial).some(k => ['status', 'type', 'reversalEventId', 'isDeleted', 'deletedAt'].includes(k) || k === 'metadata' || k.startsWith('metadata.'));
      const revaluation = lockedField ? revaluationEntryLock(current) : null;
      if (revaluation) fail(revaluation);
      const documentProblem = documentEntryRefusal(current, hasPlatformAdminOverride(ctx.user), Object.keys(partial)) || recordEntryEditRefusal(current, hasPlatformAdminOverride(ctx.user), Object.keys(partial))
        || documentLinkEditRefusal(current, partial);
      if (documentProblem) fail(documentProblem, 409);
      const unpost = certifyRefusal(current.status, partial.status, hasPlatformAdminOverride(ctx.user)) || postedStatusRefusal(current as Partial<Entry>, partial.status, hasPlatformAdminOverride(ctx.user)) || postedDeletionRefusal(current as Partial<Entry>, partial as Partial<Entry>, hasPlatformAdminOverride(ctx.user));
      if (unpost) fail(unpost, 409);
      if (!hasPlatformAdminOverride(ctx.user) && isPostedEntry(current as Partial<Entry>) && ['exchangeRate', 'currency', 'baseAmountCents', 'homeAmountCents'].some(key => key in partial && partial[key] !== current[key])) {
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
      const merged = withoutEmptyLabels(withPartialLabels(current, safe) as Record<string, unknown>) as Partial<Entry>;
      if (!labelsAreText(safe)) fail('A label holds the name of one value, as text.');
      // TB-15 review: a correction must not take a required label off a posted entry (a null or empty label is "none")
      if (isPostable(merged as Entry)) {
        const dropped = refusedLabels(merged as Entry, ws?.dimensions as DimensionDefinition[] | undefined);
        if (dropped.length) throw Object.assign(new HttpError(refusedLabelsMessage(dropped), 400), { missingLabels: dropped });
      }
      // a new label must not move the entry into another company's closed month either (as the batch edit checks it)
      if (current.date) assertPostingOpen(current.date, ws, ctx.actor, [...worldValuesOfEntry(current as never, ws), ...worldValuesOfEntry(merged, ws)]);
      // A partial update that turns a draft into a postable entry asks the same value checks as the create door.
      if (!isPostable(current as Entry) && isPostable(merged as Entry)) {
        const lines = Array.isArray(merged.lines) ? merged.lines : [];
        if (lines.length < 2) fail('An entry has at least two lines');
        const postingProblem = await entryProblem(ctx, merged as Record<string, unknown>);
        if (postingProblem) throw postingProblem;
        const strict = strictPostingRefusal(merged as Entry, ws?.dimensions as DimensionDefinition[] | undefined);
        if (strict) fail(strict, 400);
      }
      // OPEN-148 (BL1b): only a posted entry can be marked cleared or reconciled against the bank
      const unposted = settlesUnpostedRefusal(input.id, current, merged as Record<string, unknown>);
      if (unposted) fail(unposted, 409);
      const after = auditSnapshot({ ...current, ...safe } as Partial<Entry>);
      const next = withDottedMetadata(merged as Record<string, unknown>, safe);
      const balancePlans = await journalBalancePlans(ctx, tx, ws, current, next);
      ledgerUpdateFields(tx, ref, { ...safe, updatedAt: FieldValue.serverTimestamp() });
      stageCustomerBalanceRefresh(tx, balancePlans);
      return { transactionId: input.id, before, after, partial: true };
    }
    const prepared = ctx.prepared as EditPrepared;
    // Preparation was outside the transaction. Revalidate using this transaction's account and
    // workspace snapshots so concurrent chart, currency or required-label changes cannot slip in.
    const validated = await TransactionValidator.validateAndPrepare({ ...prepared.transaction } as Partial<Entry>, { db: ctx.db, workspaceId: ctx.workspaceId, user: { ...directoryAuthorityOf(ctx.user), uid: ctx.actor }, wsData: ws }, current as Entry, tx);
    const missing = refusedLabels(validated, ws?.dimensions as DimensionDefinition[] | undefined);
    if (missing.length) throw Object.assign(new HttpError(refusedLabelsMessage(missing), 400), { missingLabels: missing });
    const documentProblem = documentEntryRefusal(current, hasPlatformAdminOverride(ctx.user)) || recordEntryEditRefusal(current, hasPlatformAdminOverride(ctx.user)) || documentLinkEditRefusal(current, { metadata: validated.metadata });
    if (documentProblem) fail(documentProblem, 409);
    const revaluation = revaluationEntryLock(current);
    if (revaluation) fail(revaluation);
    if ((current.status === 'certified' || current.status === 'void' || current.isCleared === true) && !hasPlatformAdminOverride(ctx.user)) fail('Cannot modify certified, cleared, or voided transactions');
    const unpost = postedStatusRefusal(current as Partial<Entry>, validated.status, hasPlatformAdminOverride(ctx.user)) || postedDeletionRefusal(current as Partial<Entry>, prepared.transaction as Partial<Entry>, hasPlatformAdminOverride(ctx.user));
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
    // A connected app or Flo correcting an entry it recorded may adjust the posted figures under its limits.
    const recordedVia = entryOriginOf(current as { entryOrigin?: unknown })?.via;
    const rewrite = postedEntryRewriteRefusal(current as Partial<Entry>, kept as unknown as Partial<Entry>, hasPlatformAdminOverride(ctx.user), recordedVia === 'app_record' || recordedVia === 'flo_record');
    if (rewrite) fail(rewrite, 409);
    const after = auditSnapshot(kept);
    const balancePlans = await journalBalancePlans(ctx, tx, ws, current, kept as unknown as Record<string, unknown>);
    ledgerRewrite(tx, ref, { ...kept, updatedAt: FieldValue.serverTimestamp() });
    stageCustomerBalanceRefresh(tx, balancePlans);
    return { transactionId: input.id, transaction: prepared.transaction, before, after, partial: false };
  },
  async preview(ctx, input) {
    const doc = await ctx.db.collection('transactions').doc(input.id).get();
    if (!doc.exists || doc.data()?.workspaceId !== ctx.workspaceId) fail('Not found', 404);
    return { title: `Edit transaction ${input.id}`, lines: [input.partialUpdate ? 'Change selected non-restricted fields' : 'Replace the entry with the validated details', 'Protected entries and closed periods are checked at commit'] };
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
    if (!isWorkspaceMemberData(ws, ctx.user, ctx.workspaceId) && !hasPlatformAdminOverride(ctx.user)) fail('Not a member', 403);
    // The legacy route's requireOpenPeriod middleware refuses every non-draft deletion, including admins.
    if (data.status && data.status !== 'draft') fail(`Forbidden: Only draft documents can be deleted. Current status: ${data.status}. Posted documents must be voided, never deleted.`, 403);
    const lock = data.date ? postingLock(data.date, ws, ctx.actor, worldValuesOfEntry(data as never, ws)) : null;
    if (lock) fail(lockMessage(data.date, lock));
    const revaluation = revaluationEntryLock(data); if (revaluation) fail(revaluation, 409);
    if ((data.status === 'certified' || data.status === 'void' || data.isCleared === true || data.reconciled === true || data.isReconciled === true) && !hasPlatformAdminOverride(ctx.user)) fail(`Forbidden: Transaction status is audited, cleared, reconciled, or locked (${data.status}). Destructive actions are restricted to administrators.`, 403);
    const meta = (data.metadata || {}) as Record<string, unknown>;
    if (meta.invoiceId || meta.billId || meta.paymentId || meta.creditNoteId || meta.vendorCreditId) fail('Cannot delete a ledger entry posted by a source document; void or reverse the document instead.', 409);
    if (isPostedEntry(data as Partial<Entry>) && !hasPlatformAdminOverride(ctx.user)) fail('Posted ledger entries cannot be hard-deleted; post a reversing entry via POST /api/v1/transactions/:id/reverse.', 409);
    const balancePlans = await journalBalancePlans(ctx, tx, ws, data, null);
    tx.delete(ref);
    stageCustomerBalanceRefresh(tx, balancePlans);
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
