import { workspaceIn } from '../db/oneSaving';
import { booksCurrency } from '../../lib/bookCurrency';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { FieldValue, type DocumentData, type Firestore, type Transaction } from '../db/firestore';
import { familyAfterRestore } from '../../areas/accounting/server/labelFamilies';
import type { DimensionNode } from '../../types';
import { transactionRunner } from '../db/pg/commandStage';
import { rebuildAndSumWorkspaceTransactionLinesSql, type SqlQueryPool } from '../db/pg/transactionLinesProjection';
import { extensionRecordDocId } from '../../extensions/runtime';
import { BRAND_NAME } from '../../config/brand';
import { minorUnitRate, roundConverted } from '../../lib/currencyMinorUnits';
import { writeServerAuditLog } from './auditLogService';
import { checkLedgerEntry } from './ledgerDoor';
import { InvoiceSchema, BillSchema, ProjectSchema, CreditNoteSchema, VendorCreditSchema } from '../../schemas';
import { adoptRestoredCodes } from './publicLinkCodes';
import type { WorldPeriodLockSettings } from '../../lib/periodLock';
import { changedClosedMonth, closingChangedSince, companyLocks, companyLocksForward, labelValueRow } from './restoreRules';

// Only caches that are rebuilt from the restored books. paymentAllocations / allocationOperations (the
// EG-2 payment ledger, append-only) and periodClosings (close history) are records, not caches: a restore
// cannot write them back, so it must never delete them.
const DERIVED_RESTORE_TABLES = [
  'periodBalances',
  'stockClosings',
] as const;

export function backupHmacSecret(): string {
  const secret = process.env.SYSTEM_SALT;
  if (!secret) throw new Error('SYSTEM_SALT is required to sign or verify backup signatures');
  return secret;
}

function signBackupLockState(workspaceId: string, lockDate: string, softLockDate: string, checksum: string): string {
  return createHmac('sha256', backupHmacSecret())
    .update(`${workspaceId}|${lockDate}|${softLockDate}|${checksum}`, 'utf8')
    .digest('hex');
}

/**
 * Restores a workspace from a backup file (the export's JSON), all or nothing.
 *
 * Safety rules:
 * - A record id that already belongs to ANOTHER workspace refuses the whole restore; otherwise
 *   a crafted backup could overwrite or take over another company's records.
 * - Ownership, membership, billing and system fields of the workspace are never restored.
 * - The old records are deleted and the backup written in ONE database transaction, so a
 *   failure leaves the workspace as it was.
 */

export class RestoreError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'RestoreError';
  }
}

/**
 * One table of the backup. `onlyIfInBackup` (BK-10 additions): replaced only when the backup has the
 * key, so an older backup leaves that table as it is. `holds`: the table's rows this key carries (the
 * `documents` table also keeps the uploaded files, which a backup never carries or replaces).
 */
export interface RestoreTable { key: string; coll: string; onlyIfInBackup?: true; holds?: (data: DocumentData) => boolean }

/** A row of `documents` that keeps an uploaded file (an attachment or a Vault file): never restored. */
export const isStoredFile = (data: DocumentData) => typeof data.fileUrl === 'string' && data.fileUrl !== '';

export const RESTORE_COLLECTIONS: RestoreTable[] = [
  { key: 'accounts', coll: 'chartAccounts' },
  { key: 'transactions', coll: 'transactions' },
  { key: 'projects', coll: 'projects' },
  { key: 'budgets', coll: 'budgets' },
  { key: 'vendors', coll: 'vendors' },
  { key: 'customers', coll: 'customers' },
  { key: 'leads', coll: 'leads', onlyIfInBackup: true },
  { key: 'deals', coll: 'deals', onlyIfInBackup: true },
  { key: 'invoices', coll: 'invoices' },
  { key: 'bills', coll: 'bills' },
  { key: 'payments', coll: 'payments' },
  { key: 'estimates', coll: 'estimates' },
  { key: 'inventory', coll: 'inventory' },
  { key: 'assets', coll: 'assets' },
  { key: 'recurringRules', coll: 'recurring' },
  { key: 'recurring', coll: 'recurring' },
  { key: 'taxRates', coll: 'taxRates' },
  { key: 'autoRules', coll: 'autoRules' },
  { key: 'reconciliations', coll: 'reconciliations' },
  // L-07: the rest of the books (older backups simply don't have these keys)
  { key: 'creditNotes', coll: 'creditNotes' },
  { key: 'vendorCredits', coll: 'vendorCredits' },
  { key: 'bankLines', coll: 'bankLines' },
  { key: 'journalEntries', coll: 'journalEntries' },
  { key: 'purchaseOrders', coll: 'purchaseOrders' },
  { key: 'employees', coll: 'employees' },
  { key: 'payRuns', coll: 'payRuns' },
  { key: 'partners', coll: 'partners' },
  { key: 'dimensionNodes', coll: 'dimensionNodes' },
  { key: 'numberingSeries', coll: 'numberingSeries' },
  { key: 'periods', coll: 'periods' },
  // W-02: the stock history goes with the quantities (an older backup without it clears it)
  { key: 'stockMoves', coll: 'stockMoves' },
  // BK-01: the repost queue is pending work, not a stale cache: a backup taken after a backdated
  // purchase but before its cost repost must carry the queue so the restore can finish the repost.
  { key: 'repostQueue', coll: 'repostQueue' },
  // The EG-2 payment ledger and the close history are records, not caches: a backup carries them and a
  // restore writes them back with the payments they belong to (an older backup without them clears them,
  // so no allocation row outlives the payments it points at).
  { key: 'paymentAllocations', coll: 'paymentAllocations' },
  { key: 'allocationOperations', coll: 'allocationOperations' },
  { key: 'periodClosings', coll: 'periodClosings' },
  // BK-10: the rest of the workspace's own records — templates, learned bank-rule patterns, forecast
  // scenarios, loans, filed tax returns, the fixed-asset table, client queries, and the `documents`
  // rows that are records (tasks, time entries, stage and rate settings), not files.
  { key: 'customTemplates', coll: 'customTemplates', onlyIfInBackup: true },
  { key: 'rulePatterns', coll: 'rulePatterns', onlyIfInBackup: true },
  { key: 'scenarios', coll: 'scenarios', onlyIfInBackup: true },
  { key: 'loans', coll: 'loans', onlyIfInBackup: true },
  { key: 'taxReturns', coll: 'taxReturns', onlyIfInBackup: true },
  { key: 'fixedAssets', coll: 'fixedAssets', onlyIfInBackup: true },
  { key: 'clientQueries', coll: 'clientQueries', onlyIfInBackup: true },
  { key: 'extensionRecords', coll: 'extensionRecords', onlyIfInBackup: true },
  { key: 'documentRecords', coll: 'documents', onlyIfInBackup: true, holds: data => !isStoredFile(data) },
];

/**
 * BK-10: workspace tables a backup leaves out on purpose, and why (the archive's notes repeat it).
 * Uploaded file bytes are not carried either: the backup lists them (`attachments`) and the restore
 * reports which are not in the workspace.
 */
export const NOT_IN_BACKUP: Record<string, string> = {
  members: 'who may open the workspace: membership is never restored from a file',
  invites: 'open invitations carry sign-in tokens',
  apiKeys: 'secrets',
  banks: 'bank connections carry provider tokens; reconnect the bank after a restore',
  auditLogs: 'the audit trail is kept as it is and never replaced',
  notifications: 'messages already shown', emailEvents: 'delivery log of e-mails already sent',
  supportTickets: 'shared with support staff', supportMessages: 'shared with support staff',
  learnedDeltas: 'derived training data, rebuilt from use',
  workspaceShards: 'system counters', billingLedgerTraces: 'billing system records',
  idempotencyKeys: 'system state', rateLimitEntries: 'system state', presence: 'system state',
  deepAuditJobs: 'system jobs', errorLogs: 'system log',
  webhookSubscriptions: 'webhook addresses carry signing secrets; add them again after a restore',
  webhookDeliveries: 'delivery log of webhook calls already attempted',
  outboxEvents: 'system queue of outgoing updates',
  integrationConnections: 'connected tools carry provider credentials; reconnect them after a restore',
  externalEntityLinks: 'rebuilt when outside services reconnect',
  integrationSyncRuns: 'run history of connected tools',
  syncExceptions: 'items set aside from connected tools',
  integrationInboxEvents: 'received notices from connected tools',
  publicLinkCodes: 'payment and portal link codes; a restored workspace keeps the links it has',
  transaction_lines: 'derived ledger-line projection, rebuilt automatically from transactions',
};

/** The attachment list a backup carries: each stored file's details and SHA-256, never its bytes. */
export function attachmentListEntry(id: string, data: DocumentData, sha256: (text: string) => string): Record<string, unknown> {
  const { fileUrl, ...details } = data;
  return { id, ...details, fileSha256: sha256(String(fileUrl)), fileInBackup: false };
}

/** Workspace fields a backup may not change: ownership, membership, billing, closing and system state. */
export const PROTECTED_WORKSPACE_FIELDS = new Set([
  'lockDate', 'softLockDate', 'lockException', 'worldPeriodLocks', 'movedTo', 'movedFrom',
  'id', 'uid', 'createdAt', 'plan', 'billingCycle', 'computeCreditBalance', 'apiQuotaMonthlyLimitCents',
  'apiQuotaTotalCentsUsed', 'maxSeats', 'maxEntities', 'maxStorageMb', 'maxFirmClients', 'extraFirmClients',
  'extraEntities', 'maxMonthlyPaymentVolumeCents', 'seatCount', 'concurrentUserLimit', 'activeUserCount',
  'stripeCustomerId', 'stripeSubscriptionId', 'bypassBilling', 'status', 'lockedUntilDate',
  'billingLedgerChain', 'allowedWorldPaths', 'analyticalTopology', 'computeHardnessScore', 'roles',
  'admins', 'members', 'adminCount', 'deletedAt', 'scheduledPurgeAt', 'retention', 'setupCompletedAt', 'openingBalanceDate', 'totalQueriesThisMonth',
  'aiUnlimited', 'aiCreditsGranted', 'aiCreditsGrantedMonth', 'aiCreditsGrantSource', 'aiCreditsPlanOverride', 'aiCreditMarkup', 'maxAssistantCents', 'maxAssistantModelTurns',
  // Grant provenance (#1335): these are entitlement facts the resolver trusts — a user-supplied
  // backup must never inject a baseline or bypass mirror (review P1: planBeforeGrant alone would
  // hand a Free workspace Enterprise capacity and included AI credits).
  'planBeforeGrant', 'bypassBillingGrantId', 'bypassBillingUntil', 'legacyBypassBilling',
  // Stripe-sourced facts the resolver trusts while the subscription pointer is live (review P1):
  // a restored backup must not raise a paid Pro workspace to Enterprise over Stripe's own plan.
  'subscriptionPlan', 'subscriptionStatus', 'planEndsAt',
  // #1470 H02: what works by itself, the owner's stop, who may approve in an owner's place and the two-step rule are
  // decisions about today. An older backup must not turn recording alone on again, end a stop or give a right back.
  'scheduledWorkflows', 'approvalDelegates', 'requireTwoStep',
]);

/**
 * #1470 H02: safeguards, and mail that leaves by itself. What is set now stays: a backup from before an owner made it
 * stricter would loosen it again. Books that have none yet (an account archive in a new account) take the backup's.
 */
export const KEPT_WHEN_SET = new Set([
  'invoiceApproval', 'twoPersonRule', 'payrollApproval', 'payrollPosting', 'budgetEditors', 'assistantWorldScope', 'aiAnswers',
  'scheduledReports', 'reminderSettings',
]);

const VALID_ID = /^[^\s/]{1,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface RestoreResult {
  restoredCollections: string[];
  counts: Record<string, number>;
  /** BK-10: the backup's attachment list against the files in the workspace (files are never restored). */
  attachments?: { listed: number; present: number; missing: string[] };
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** The later of two YYYY-MM-DD dates ('' when neither is set). */
function latestDate(a: unknown, b: unknown): string {
  const x = typeof a === 'string' ? a : '';
  const y = typeof b === 'string' ? b : '';
  return x > y ? x : y;
}

export interface RestoreActor { uid: string; email?: string }

/** `files` and `trusted`: only for a server-signed account archive whose signature and file checksums were verified (accountArchiveService). */
export interface RestoreOptions { files?: boolean; trusted?: boolean }

export async function restoreWorkspaceBackup(db: Firestore, workspaceId: string, backup: unknown, actor?: RestoreActor, transaction?: Transaction, options: RestoreOptions = {}): Promise<RestoreResult> {
  if (!isRecord(backup)) throw new RestoreError(400, 'Invalid backup payload');
  const backupWorkspace = backup.workspace;
  if (backupWorkspace !== undefined && (!isRecord(backupWorkspace) || backupWorkspace.id !== workspaceId)) {
    throw new RestoreError(400, 'Backup workspace ID does not match target workspace ID');
  }
  if (backup.schemaVersion !== undefined && Number(backup.schemaVersion) !== 1) {
    throw new RestoreError(400, 'Unsupported schema version');
  }

  // 1. Collect the backup's records (the same record under two keys: the last one wins).
  const records = new Map<string, { coll: string; id: string; data: DocumentData }>();
  for (const { key, coll } of RESTORE_COLLECTIONS) {
    const items = backup[key];
    if (items === undefined || items === null) continue;
    if (!Array.isArray(items)) throw new RestoreError(400, `Backup field "${key}" must be a list`);
    for (const item of items) {
      if (!isRecord(item)) throw new RestoreError(400, `Backup field "${key}" contains an invalid record`);
      const { id: rawId, __rowId: _rowKey, ...fields } = item;
      const label = coll === 'dimensionNodes' ? labelValueRow(workspaceId, rawId, fields) : undefined;
      const extCanonicalId = coll === 'extensionRecords'
        && typeof fields.extensionId === 'string'
        && fields.extensionId.trim() !== ''
        && typeof fields.key === 'string'
        && fields.key.trim() !== ''
        ? extensionRecordDocId(workspaceId, fields.extensionId, fields.key)
        : undefined;
      const data = extCanonicalId
        ? { ...fields, id: extCanonicalId }
        : label ? { ...fields, id: label.code } : fields;
      const id = extCanonicalId ?? label?.rowId ?? (rawId === undefined || rawId === null || rawId === '' ? db.collection(coll).doc().id : rawId);
      if (typeof id !== 'string' || !(label || VALID_ID.test(id))) {
        throw new RestoreError(400, `Backup field "${key}" contains an invalid record id`);
      }
      if (coll === 'documents' && isStoredFile(data) && !options.files) {
        throw new RestoreError(400, `Backup field "${key}" carries a file (${id}); files are not restored from a backup`);
      }
      records.set(`${coll}/${id}`, { coll, id, data: { ...data, workspaceId } });
    }
  }
  const attachmentList = backup.attachments;
  if (attachmentList !== undefined && attachmentList !== null
    && (!Array.isArray(attachmentList) || !attachmentList.every(a => isRecord(a) && typeof a.id === 'string'))) {
    throw new RestoreError(400, 'Backup field "attachments" must be a list of files');
  }

  // AUD-02: every ledger entry in the backup must be one the ledger door would accept (its workspace,
  // whole cents, debits = credits, total = lines) — checked before anything is read or written, so a
  // tampered or broken backup restores nothing.
  for (const r of records.values()) {
    if (r.coll !== 'transactions' && r.coll !== 'journalEntries') continue;
    const metadata = isRecord(r.data.metadata) ? r.data.metadata : undefined;
    const malformedGhost = Boolean(metadata && Object.hasOwn(metadata, 'isGhost') && metadata.isGhost !== null && typeof metadata.isGhost !== 'boolean');
    if (r.coll === 'journalEntries' && malformedGhost) {
      throw new RestoreError(400, `Backup entry journalEntries/${r.id} has a malformed metadata.isGhost marker; reviewed accounting recovery is required before restore; nothing was restored`);
    }
    if (r.coll !== 'transactions') continue;
    try {
      // Legacy transaction backups may carry a non-boolean marker. Restore it as an ordinary entry
      // only when its full ledger data independently passes balance validation; never coerce it to
      // true, which could suppress it from projections. Unbalanced entries remain rejected.
      checkLedgerEntry(r.data, booksCurrency(backupWorkspace as { currency?: unknown }));
    } catch (err) {
      throw new RestoreError(400, `Backup entry transactions/${r.id} is not a valid ledger entry (${err instanceof Error ? err.message : 'invalid'}); nothing was restored`);
    }
    if (malformedGhost && metadata) {
      const cleanMetadata = { ...metadata };
      delete cleanMetadata.isGhost;
      r.data.metadata = cleanMetadata;
    }
  }

  // A8N-03 (#776): a file the Backup screen built in the browser when the server export failed holds only the
  // lists the screen had loaded. Restoring it would delete every record it does not carry, so it is never
  // accepted as a backup.
  if (isRecord(backup.metadata) && backup.metadata.serverAuthoritative === false) {
    throw new RestoreError(400, 'This file was saved by the browser when the server backup failed; it holds only what the screen had loaded and cannot replace the books. Nothing was restored. Make a new backup from Settings → Backup.');
  }

  // A8-017: verify backup checksum and server HMAC lockSignature when present so a modified export
  // cannot forge workspace.lockDate to overwrite closed periods.
  let hasVerifiedLockSignature = options.trusted === true;
  if (isRecord(backup.metadata)) {
    const rawChecksum = typeof backup.metadata.checksum === 'string' ? backup.metadata.checksum : '';
    const rawSig = typeof backup.metadata.lockSignature === 'string' ? backup.metadata.lockSignature : '';
    if (rawChecksum) {
      const { checksum: _c, ...withoutChecksum } = backup.metadata;
      const computed = createHash('sha256').update(JSON.stringify({ ...backup, metadata: withoutChecksum })).digest('hex');
      if (computed !== rawChecksum) {
        throw new RestoreError(400, 'Backup checksum mismatch: the backup file was modified after export; nothing was restored.');
      }
      if (rawSig && isRecord(backupWorkspace)) {
        const { lockSignature: _s, ...baseMeta } = withoutChecksum;
        const baseHash = createHash('sha256').update(JSON.stringify({ ...backup, metadata: baseMeta })).digest('hex');
        const expectedSig = signBackupLockState(
          workspaceId,
          typeof backupWorkspace.lockDate === 'string' ? backupWorkspace.lockDate : '',
          typeof backupWorkspace.softLockDate === 'string' ? backupWorkspace.softLockDate : '',
          baseHash,
        );
        const a = Buffer.from(rawSig, 'utf8');
        const b = Buffer.from(expectedSig, 'utf8');
        if (a.length === b.length && timingSafeEqual(a, b)) {
          hasVerifiedLockSignature = true;
        } else {
          throw new RestoreError(409, 'Backup lock-period signature is invalid; nothing was restored.');
        }
      }
    }
  }

  // AUD-02: the closed-books check, the ownership check and the reads of what is deleted all happen
  // inside the one serializable transaction that writes the backup — a month closed, or a record moved
  // or added, between checking and writing can no longer slip past the checks.
  const counts: Record<string, number> = {};
  let attachments: RestoreResult['attachments'];
  const restore = async (t: Transaction) => {
    // a retried transaction (serialization conflict) counts again from zero, or the answer doubles
    for (const key of Object.keys(counts)) delete counts[key];
    // Closed books are never replaced by an older state: a backup may be restored over closed periods
    // only if it was made when the books were closed at least as far as they are now, so its closed
    // months are those closed books. (Refusing every restore once a month was closed left no way to
    // restore at all: reopening a month never clears the lock date. Found by the main-path test, DA-07.)
    const current = await workspaceIn(db, t, workspaceId) || {};
    const closedNow = latestDate(current.lockDate, current.softLockDate);
    if (closedNow) {
      const closedInBackup = isRecord(backupWorkspace) ? latestDate(backupWorkspace.lockDate, backupWorkspace.softLockDate) : '';
      if (!closedInBackup || closedInBackup < closedNow) {
        throw new RestoreError(409, closedInBackup
          ? `Books are closed through ${closedNow}, but this backup was made when they were closed through ${closedInBackup}: it can't replace the months closed since. Use a backup made after the close, or reopen those months first (Month-End Close).`
          : `Books are closed through ${closedNow}, and this backup was made before any month was closed: it can't replace closed periods. Use a backup made after the close.`);
      }
    }
    // A8N-02 (#777): once a month is closed, for the whole books or for one company, only a backup signed by this server
    // may be restored. Comparing an unsigned file's closed-month entries field by field missed new entries, voided ones
    // coming back and the fields that hide an entry from reports; a signature leaves nothing to compare.
    if (!hasVerifiedLockSignature) {
      const locksNow: WorldPeriodLockSettings[] = [{ lockDate: closedNow }, ...Object.values(companyLocks(current))];
      for (const own of locksNow) {
        const closedNow = latestDate(own?.lockDate, own?.softLockDate);
        if (closedNow) throw new RestoreError(409, `Books are closed through ${closedNow}: only a backup exported by ${BRAND_NAME}, unchanged, can be restored over closed months. Nothing was restored.`);
      }
    }

    // AUD-02: the documents with a schema (the same ones a normal save checks): every field they carry must
  // have the type a save would accept — an amount as text or a date as a number refuses the whole backup.
  // Fields that are missing, and the status label (older versions wrote others), are not judged, and the
  // record is restored as it was: the check never strips fields an older or newer version wrote.
  const DOCUMENT_SCHEMAS = { invoices: InvoiceSchema, bills: BillSchema, projects: ProjectSchema, creditNotes: CreditNoteSchema, vendorCredits: VendorCreditSchema } as const;
  for (const r of records.values()) {
    const schema = DOCUMENT_SCHEMAS[r.coll as keyof typeof DOCUMENT_SCHEMAS];
    if (!schema) continue;
    const { status: _status, ...fields } = r.data;
    const parsed = schema.partial().safeParse(fields);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new RestoreError(400, `Backup record ${r.coll}/${r.id} is not a valid ${r.coll === 'bills' ? 'bill' : r.coll.replace(/s$/, '')} (${issue?.path.join('.') || 'record'}: ${issue?.message || 'invalid'}); nothing was restored`);
    }
  }

  // 2. Refuse ids that belong to another workspace.
    const byCollection = new Map<string, string[]>();
    for (const r of records.values()) byCollection.set(r.coll, [...(byCollection.get(r.coll) || []), r.id]);
    for (const [coll, ids] of byCollection) {
      for (let i = 0; i < ids.length; i += 500) {
        const snaps = await t.getAll(...ids.slice(i, i + 500).map(id => db.collection(coll).doc(id)));
        const foreign = snaps.find(s => s.exists && s.data()?.workspaceId !== workspaceId);
        if (foreign) {
          throw new RestoreError(409, `Backup record ${coll}/${foreign.id} belongs to another workspace; nothing was restored`);
        }
        const file = coll === 'documents' && !options.files && snaps.find(s => s.exists && isStoredFile(s.data() || {}));
        if (file) {
          throw new RestoreError(409, `Backup record documents/${file.id} would replace a stored file; nothing was restored`);
        }
      }
    }

    // 3. Delete this workspace's records, write the backup, update safe settings.
    const tables = RESTORE_COLLECTIONS.filter(c => !c.onlyIfInBackup || backup[c.key] != null);
    const colls = Array.from(new Set(tables.map(c => c.coll)));
    // every read happens before the first write (a transaction rule)
    const existing = [];
    const inBooks: Record<string, DocumentData[]> = {};
    for (const coll of colls) {
      const snap = await t.get(db.collection(coll).where('workspaceId', '==', workspaceId));
      // a signed account archive carries its files, so its restore replaces the stored files too (Codex #1072)
      const holds = options.files && coll === 'documents' ? undefined : tables.find(c => c.coll === coll)?.holds;
      const docs = holds ? snap.docs.filter(doc => holds(doc.data() || {})) : snap.docs;
      existing.push(docs);
      if (coll === 'transactions' || coll === 'chartAccounts') inBooks[coll] = docs.map(doc => ({ ...doc.data(), id: doc.id }));
    }
    // who stands under whom is kept with the tax profiles: worked out again from the label values as they will stand
    const valuesNow = colls.includes('dimensionNodes') ? [...records.values()].filter(r => r.coll === 'dimensionNodes').map(r => r.data)
      : (await t.get(db.collection('dimensionNodes').where('workspaceId', '==', workspaceId))).docs.map(doc => doc.data() || {});
    // The dates above cannot tell a month that was opened, corrected and closed again since the backup, nor one company's
    // own closed month. When anybody closed or opened a month since, the closed ones must have the same figures in the
    // backup; when nobody did, the backup is of these closed books and brings back what was lost from them.
    const inBackup = (coll: string) => [...records.values()].filter(r => r.coll === coll).map(r => ({ ...r.data, id: r.id }));
    const changed = await closingChangedSince(db, t, workspaceId, backup.exportedAt) ? changedClosedMonth(current,
      { entries: inBooks.transactions || [], accounts: inBooks.chartAccounts || [] },
      { entries: inBackup('transactions'), accounts: inBackup('chartAccounts') }) : null;
    if (changed) {
      throw new RestoreError(409, `${changed} is closed, and this backup holds other figures for it. Use a backup made after it was last closed, or reopen it first (Month-End Close). Nothing was restored.`);
    }
    // A8-017: clear stale derived caches (periodBalances, stockClosings, repostQueue) whenever core books/settlements/stock are restored
    // so reports and payment voids never read stale pre-restore derived rows.
    const shouldClearDerived = colls.some(c => ['transactions', 'payments', 'invoices', 'bills', 'creditNotes', 'vendorCredits', 'stockMoves'].includes(c));
    const staleDerivedDocs: Array<{ ref: Parameters<typeof t.delete>[0] }> = [];
    if (shouldClearDerived) {
      for (const derivedColl of DERIVED_RESTORE_TABLES) {
        if (colls.includes(derivedColl)) continue;
        try {
          const snap = await t.get(db.collection(derivedColl).where('workspaceId', '==', workspaceId));
          for (const doc of snap.docs) staleDerivedDocs.push(doc);
        } catch {
          // Derived table may not exist on older schemas; skip cleanly
        }
      }
    }
    if (Array.isArray(attachmentList)) {
      const { createHash } = await import('node:crypto');
      const files = await t.get(db.collection('documents').where('workspaceId', '==', workspaceId));
      const sums = new Map(files.docs.filter(d => isStoredFile(d.data() || {}))
        .map(d => [d.id, createHash('sha256').update(String(d.data()?.fileUrl)).digest('hex')]));
      const missing = (attachmentList as Array<{ id: string; fileSha256?: unknown }>)
        .filter(a => !sums.has(a.id) || (typeof a.fileSha256 === 'string' && sums.get(a.id) !== a.fileSha256)).map(a => a.id);
      attachments = { listed: attachmentList.length, present: attachmentList.length - missing.length, missing };
    }
    // BK-01: restoring stock moves writes them back exactly as the backup carried them — each move
    // keeps its own dbSeq (the same-day chronological order the export was taken in) and the insert
    // triggers do not re-dirty the repost queue (the backup is one consistent, already-reposted
    // moment; the derived caches were cleared just above). The triggers honor this restore-only
    // marker, which is dropped when the transaction commits, so it affects this restore only.
    if (Array.isArray(backup.stockMoves)) {
      await t[transactionRunner]().query('create temp table lf_restore_stock_moves_active(ok int) on commit drop');
    }
    const withoutCodes = await adoptRestoredCodes(db, t, workspaceId, records.values());
    for (const docs of existing) docs.forEach(doc => t.delete(doc.ref));
    for (const doc of staleDerivedDocs) t.delete(doc.ref);
    for (const r of records.values()) {
      t.set(db.collection(r.coll).doc(r.id), withoutCodes.get(r) ?? r.data);
      counts[r.coll] = (counts[r.coll] || 0) + 1;
    }
    const safe: DocumentData = {};
    if (isRecord(backupWorkspace)) {
      for (const [k, v] of Object.entries(backupWorkspace)) {
        if (!PROTECTED_WORKSPACE_FIELDS.has(k) && !(KEPT_WHEN_SET.has(k) && current[k] !== undefined)) safe[k] = v;
      }
      const locks = companyLocksForward(companyLocks(current), companyLocks(backupWorkspace));
      if (Object.keys(locks).length) safe.worldPeriodLocks = locks;
      // BK-10: the close dates come back only forward (a backup never reopens a closed month: the
      // check above already refused one closed less far), and the opening-balance date only where none is set.
      for (const k of ['lockDate', 'softLockDate'] as const) {
        const v = backupWorkspace[k];
        if (typeof v === 'string' && YMD.test(v) && v > (typeof current[k] === 'string' ? current[k] : '')) safe[k] = v;
      }
      const opening = backupWorkspace.openingBalanceDate;
      if (!current.openingBalanceDate && typeof opening === 'string' && YMD.test(opening)) safe.openingBalanceDate = opening;
      if (Object.keys(safe).length > 0) t.set(db.collection('workspaces').doc(workspaceId), safe, { merge: true });
    }
    const family = familyAfterRestore(current, safe, valuesNow as unknown as DimensionNode[]);
    if (family) t.update(db.collection('workspaces').doc(workspaceId), { 'taxProfiles.family': Object.keys(family).length ? family : FieldValue.delete() });
    // A8N-05 (#778): the action that replaces every record says so on the audit trail, in the same transaction:
    // who, how many rows per table, which file (its checksum) and whether this server had signed it.
    if (actor?.uid) {
      const checksum = isRecord(backup.metadata) && typeof backup.metadata.checksum === 'string' ? backup.metadata.checksum : '';
      await writeServerAuditLog({
        workspaceId, uid: actor.uid, email: actor.email || '', action: 'WORKSPACE_RESTORED', entityType: 'workspace', entityId: workspaceId,
        severity: 'warning',
        details: {
          description: `Workspace restored from a ${hasVerifiedLockSignature ? 'signed' : 'unsigned'} backup; every restorable record was replaced`,
          counts: { ...counts }, checksum, signed: hasVerifiedLockSignature,
        },
      }, { db, tx: t });
    }
  };
  if (transaction) await restore(transaction);
  else {
    // it reads and writes every list of the books: as patient as the command that restores for a person (workspace.restorebackup)
    await db.runTransaction(restore, { maxAttempts: 16, mayTakeTurn: true });
    await verifyAndRebuildWorkspaceTransactionLines(db, workspaceId);
  }

  return {
    restoredCollections: Array.from(new Set(RESTORE_COLLECTIONS.filter(c => backup[c.key] != null).map(c => c.key))),
    counts,
    ...(attachments ? { attachments } : {}),
  };
}

export interface TransactionLinesProjectionCheck {
  rebuilt: boolean;
  projectedLines: number;
  postableNetBaseCents: number;
}

/**
 * DB-1 (#1073): Rebuilds and verifies `public.transaction_lines` projection consistency for a
 * workspace after backup restore (and verifies zero net base-currency drift on postable entries).
 */
export async function verifyAndRebuildWorkspaceTransactionLines(
  db: Firestore,
  workspaceId: string,
): Promise<TransactionLinesProjectionCheck> {
  const pool = (db as unknown as { pool?: SqlQueryPool }).pool;
  if (pool?.query) {
    try {
      const { projectedLines, postableNetBaseCents } = await rebuildAndSumWorkspaceTransactionLinesSql(
        pool,
        workspaceId,
      );
      if (postableNetBaseCents !== 0) {
        throw new RestoreError(
          400,
          `The restored entries of ${workspaceId} do not balance: they are off by ${postableNetBaseCents} in the smallest unit of the books' currency`,
        );
      }
      return { rebuilt: true, projectedLines, postableNetBaseCents };
    } catch (error) {
      if (error instanceof RestoreError) throw error;
      const code = (error as { code?: unknown } | null)?.code;
      // Older database schemas before the DB-1 migration simply skip SQL projection rebuild.
      if (code !== '42883' && code !== '42P01') throw error;
    }
  }

  const txSnap = await db.collection('transactions').where('workspaceId', '==', workspaceId).get();
  // CUR-4: the books' currency, read once (USD for an old workspace with none set, as the SQL projection does)
  const workspaceSnap = await db.collection('workspaces').doc(workspaceId).get();
  const homeCurrency = booksCurrency(workspaceSnap.exists ? workspaceSnap.data() : undefined);
  let projectedLines = 0;
  let postableNetBaseCents = 0;
  for (const doc of txSnap.docs) {
    const data = doc.data() || {};
    const lines = Array.isArray(data.lines) ? data.lines : [];
    projectedLines += lines.length;
    const status = String(data.status ?? 'completed').trim().toLowerCase() || 'completed';
    const deletedAt = data.deletedAt;
    const metadata = isRecord(data.metadata) ? data.metadata : {};
    const postable = !['draft', 'void', 'failed', 'deleted'].includes(status)
      && !(deletedAt !== undefined && deletedAt !== null && String(deletedAt) !== '')
      && metadata.isYearEndClose !== true
      && metadata.isGhost !== true
      && data.type !== 'forecast'
      && !doc.id.startsWith('ghost-')
      && workspaceId !== 'simulation'
      && workspaceId !== 'ghost-workspace';
    if (!postable) continue;
    const entryCurrency = typeof data.currency === 'string' && data.currency.trim() ? data.currency.trim() : '';
    for (const rawLine of lines) {
      if (!isRecord(rawLine)) continue;
      // CUR-4: the same rule as lf_extract_transaction_lines_in and settleHomeCurrency — a foreign rate converts
      // across minor-unit exponents (EUR cents at 150 into yen is × 1.5, not × 150); rate-1 lines are already home
      const rate = Number(rawLine.exchangeRate ?? data.exchangeRate ?? 1);
      const factor = rate !== 1 && rate > 0 && Number.isFinite(rate) && entryCurrency ? minorUnitRate(rate, entryCurrency, homeCurrency) : rate;
      const base = typeof rawLine.baseAmountCents === 'number'
        ? rawLine.baseAmountCents
        : roundConverted(Number(rawLine.amountCents || 0) * factor);
      postableNetBaseCents += base;
    }
  }
  if (postableNetBaseCents !== 0) {
    throw new RestoreError(
      400,
      `The restored entries of ${workspaceId} do not balance: they are off by ${postableNetBaseCents} in the smallest unit of the books' currency`,
    );
  }
  return { rebuilt: false, projectedLines, postableNetBaseCents };
}

/** Collections a backup holds: one entry per table (old backups used "recurringRules" too). */
const BACKUP_TABLES = RESTORE_COLLECTIONS.filter(c => c.key !== 'recurring');

/**
 * The backup file (export): every collection RESTORE_COLLECTIONS restores, the attachment list
 * (BK-10, details only), the workspace's settings, counts, and a SHA-256 checksum over the payload without it (the Settings screen checks
 * it before restoring).
 */
export async function exportWorkspaceBackup(db: Firestore, workspaceId: string, exportedBy: string): Promise<Record<string, unknown> & { metadata: Record<string, unknown> }> {
  // AUD-02: every table is read inside one transaction, so the backup is one consistent moment of the
  // books — a save made while the export runs is either wholly in it or wholly out of it.
  const { createHash } = await import('node:crypto');
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const wsData = await db.runTransaction(async t => {
    const wsDoc = await t.get(db.collection('workspaces').doc(workspaceId));
    for (const { key, coll, holds } of BACKUP_TABLES) {
      const snap = await t.get(db.collection(coll).where('workspaceId', '==', workspaceId));
      tables[key] = snap.docs.filter(d => !holds || holds(d.data() || {})).map(d => ({ id: d.id, ...d.data() }));
    }
    // BK-10: the attachment list (each file's details and checksum; the bytes stay in the workspace)
    const files = await t.get(db.collection('documents').where('workspaceId', '==', workspaceId));
    tables.attachments = files.docs.filter(d => isStoredFile(d.data() || {})).map(d => attachmentListEntry(d.id, d.data() || {}, sha256));
    return wsDoc.exists ? wsDoc.data() || {} : {};
  }, { readOnly: true });
  const payload: Record<string, unknown> & { metadata: Record<string, unknown> } = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    workspace: { ...wsData, id: workspaceId },
    metadata: {},
  };
  const counts: Record<string, number> = {};
  for (const key of [...BACKUP_TABLES.map(c => c.key), 'attachments']) {
    payload[key] = tables[key];
    counts[key] = tables[key].length;
  }
  payload.metadata = {
    counts,
    transactionCount: counts.transactions || 0,
    currency: booksCurrency(wsData),
    exportedBy,
    serverAuthoritative: true,
  };
  const baseHash = sha256(JSON.stringify(payload));
  payload.metadata.lockSignature = signBackupLockState(
    workspaceId,
    typeof wsData.lockDate === 'string' ? wsData.lockDate : '',
    typeof wsData.softLockDate === 'string' ? wsData.softLockDate : '',
    baseHash,
  );
  payload.metadata.checksum = sha256(JSON.stringify(payload));
  return payload;
}

