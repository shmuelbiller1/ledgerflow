import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { transactionRunner } from '../db/pg/commandStage';
import { rebuildAndSumWorkspaceTransactionLinesSql, type SqlQueryPool } from '../db/pg/transactionLinesProjection';
import { extensionRecordDocId } from '../../extensions/runtime';
import { BRAND_NAME } from '../../config/brand';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { writeServerAuditLog } from './auditLogService';
import { checkLedgerEntry } from './ledgerDoor';
import { InvoiceSchema, BillSchema, ProjectSchema, CreditNoteSchema, VendorCreditSchema } from '../../schemas';

const DERIVED_RESTORE_TABLES = [
  'periodBalances',
  'stockClosings',
] as const;

export function backupHmacSecret(): string {
  return process.env.SYSTEM_SALT || 'ledgerflow-backup-hmac';
}

function signBackupLockState(workspaceId: string, lockDate: string, softLockDate: string, checksum: string): string {
  return createHmac('sha256', backupHmacSecret())
    .update(`${workspaceId}|${lockDate}|${softLockDate}|${checksum}`, 'utf8')
    .digest('hex');
}


export class RestoreError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'RestoreError';
  }
}

export interface RestoreTable { key: string; coll: string; onlyIfInBackup?: true; holds?: (data: DocumentData) => boolean }

export const isStoredFile = (data: DocumentData) => typeof data.fileUrl === 'string' && data.fileUrl !== '';

export const RESTORE_COLLECTIONS: RestoreTable[] = [
  { key: 'accounts', coll: 'chartAccounts' },
  { key: 'transactions', coll: 'transactions' },
  { key: 'projects', coll: 'projects' },
  { key: 'budgets', coll: 'budgets' },
  { key: 'vendors', coll: 'vendors' },
  { key: 'customers', coll: 'customers' },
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
  { key: 'stockMoves', coll: 'stockMoves' },
  { key: 'repostQueue', coll: 'repostQueue' },
  { key: 'paymentAllocations', coll: 'paymentAllocations' },
  { key: 'allocationOperations', coll: 'allocationOperations' },
  { key: 'periodClosings', coll: 'periodClosings' },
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

export function attachmentListEntry(id: string, data: DocumentData, sha256: (text: string) => string): Record<string, unknown> {
  const { fileUrl, ...details } = data;
  return { id, ...details, fileSha256: sha256(String(fileUrl)), fileInBackup: false };
}

export const PROTECTED_WORKSPACE_FIELDS = new Set([
  'lockDate', 'softLockDate', 'lockException',
  'id', 'uid', 'createdAt', 'plan', 'billingCycle', 'computeCreditBalance', 'apiQuotaMonthlyLimitCents',
  'apiQuotaTotalCentsUsed', 'maxSeats', 'maxEntities', 'seatCount', 'concurrentUserLimit', 'activeUserCount',
  'stripeCustomerId', 'stripeSubscriptionId', 'bypassBilling', 'status', 'lockedUntilDate',
  'billingLedgerChain', 'allowedWorldPaths', 'analyticalTopology', 'computeHardnessScore', 'roles',
  'admins', 'members', 'adminCount', 'deletedAt', 'scheduledPurgeAt', 'retention', 'setupCompletedAt', 'openingBalanceDate', 'totalQueriesThisMonth',
  'aiUnlimited', 'aiCreditsGranted', 'aiCreditsGrantedMonth', 'aiCreditsGrantSource', 'aiCreditsPlanOverride', 'aiCreditMarkup', 'maxAssistantCents', 'maxAssistantModelTurns',
  'planBeforeGrant', 'bypassBillingGrantId', 'bypassBillingUntil', 'legacyBypassBilling',
  'subscriptionPlan', 'subscriptionStatus', 'planEndsAt',
]);

const VALID_ID = /^[^\s/]{1,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface RestoreResult {
  restoredCollections: string[];
  counts: Record<string, number>;
  attachments?: { listed: number; present: number; missing: string[] };
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function latestDate(a: unknown, b: unknown): string {
  const x = typeof a === 'string' ? a : '';
  const y = typeof b === 'string' ? b : '';
  return x > y ? x : y;
}

export interface RestoreActor { uid: string; email?: string }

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

  const records = new Map<string, { coll: string; id: string; data: DocumentData }>();
  for (const { key, coll } of RESTORE_COLLECTIONS) {
    const items = backup[key];
    if (items === undefined || items === null) continue;
    if (!Array.isArray(items)) throw new RestoreError(400, `Backup field "${key}" must be a list`);
    for (const item of items) {
      if (!isRecord(item)) throw new RestoreError(400, `Backup field "${key}" contains an invalid record`);
      const { id: rawId, __rowId: rowKey, ...fields } = item;
      const ownRowKey = options.trusted && typeof rowKey === 'string' ? rowKey : undefined;
      const extCanonicalId = coll === 'extensionRecords'
        && typeof fields.extensionId === 'string'
        && fields.extensionId.trim() !== ''
        && typeof fields.key === 'string'
        && fields.key.trim() !== ''
        ? extensionRecordDocId(workspaceId, fields.extensionId, fields.key)
        : undefined;
      const data = extCanonicalId
        ? { ...fields, id: extCanonicalId }
        : ownRowKey ? { ...fields, id: rawId } : fields;
      const id = extCanonicalId ?? ownRowKey ?? (rawId === undefined || rawId === null || rawId === '' ? db.collection(coll).doc().id : rawId);
      if (typeof id !== 'string' || !VALID_ID.test(id)) {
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

  for (const r of records.values()) {
    if (r.coll !== 'transactions' && r.coll !== 'journalEntries') continue;
    const metadata = isRecord(r.data.metadata) ? r.data.metadata : undefined;
    const malformedGhost = Boolean(metadata && Object.hasOwn(metadata, 'isGhost') && metadata.isGhost !== null && typeof metadata.isGhost !== 'boolean');
    if (r.coll === 'journalEntries' && malformedGhost) {
      throw new RestoreError(400, `Backup entry journalEntries/${r.id} has a malformed metadata.isGhost marker; reviewed accounting recovery is required before restore; nothing was restored`);
    }
    if (r.coll !== 'transactions') continue;
    try {
      checkLedgerEntry(r.data);
    } catch (err) {
      throw new RestoreError(400, `Backup entry transactions/${r.id} is not a valid ledger entry (${err instanceof Error ? err.message : 'invalid'}); nothing was restored`);
    }
    if (malformedGhost && metadata) {
      const cleanMetadata = { ...metadata };
      delete cleanMetadata.isGhost;
      r.data.metadata = cleanMetadata;
    }
  }

  if (isRecord(backup.metadata) && backup.metadata.serverAuthoritative === false) {
    throw new RestoreError(400, 'This file was saved by the browser when the server backup failed; it holds only what the screen had loaded and cannot replace the books. Nothing was restored. Make a new backup from Settings → Backup.');
  }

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

  const counts: Record<string, number> = {};
  let attachments: RestoreResult['attachments'];
  const restore = async (t: Transaction) => {
    for (const key of Object.keys(counts)) delete counts[key];
    const current = (await t.get(db.collection('workspaces').doc(workspaceId))).data() || {};
    const closedNow = latestDate(current.lockDate, current.softLockDate);
    if (closedNow) {
      const closedInBackup = isRecord(backupWorkspace) ? latestDate(backupWorkspace.lockDate, backupWorkspace.softLockDate) : '';
      if (!closedInBackup || closedInBackup < closedNow) {
        throw new RestoreError(409, closedInBackup
          ? `Books are closed through ${closedNow}, but this backup was made when they were closed through ${closedInBackup}: it can't replace the months closed since. Use a backup made after the close, or reopen those months first (Month-End Close).`
          : `Books are closed through ${closedNow}, and this backup was made before any month was closed: it can't replace closed periods. Use a backup made after the close.`);
      }
      if (!hasVerifiedLockSignature) {
        throw new RestoreError(409, `Books are closed through ${closedNow}: only a backup exported by ${BRAND_NAME}, unchanged, can be restored over closed months. Nothing was restored.`);
      }
    }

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

    const tables = RESTORE_COLLECTIONS.filter(c => !c.onlyIfInBackup || backup[c.key] != null);
    const colls = Array.from(new Set(tables.map(c => c.coll)));
    const existing = [];
    for (const coll of colls) {
      const snap = await t.get(db.collection(coll).where('workspaceId', '==', workspaceId));
      const holds = options.files && coll === 'documents' ? undefined : tables.find(c => c.coll === coll)?.holds;
      const docs = holds ? snap.docs.filter(doc => holds(doc.data() || {})) : snap.docs;
      existing.push(docs);
    }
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
    if (Array.isArray(backup.stockMoves)) {
      await t[transactionRunner]().query('create temp table lf_restore_stock_moves_active(ok int) on commit drop');
    }
    for (const docs of existing) docs.forEach(doc => t.delete(doc.ref));
    for (const doc of staleDerivedDocs) t.delete(doc.ref);
    for (const r of records.values()) {
      t.set(db.collection(r.coll).doc(r.id), r.data);
      counts[r.coll] = (counts[r.coll] || 0) + 1;
    }
    if (isRecord(backupWorkspace)) {
      const safe: DocumentData = {};
      for (const [k, v] of Object.entries(backupWorkspace)) {
        if (!PROTECTED_WORKSPACE_FIELDS.has(k)) safe[k] = v;
      }
      for (const k of ['lockDate', 'softLockDate'] as const) {
        const v = backupWorkspace[k];
        if (typeof v === 'string' && YMD.test(v) && v > (typeof current[k] === 'string' ? current[k] : '')) safe[k] = v;
      }
      const opening = backupWorkspace.openingBalanceDate;
      if (!current.openingBalanceDate && typeof opening === 'string' && YMD.test(opening)) safe.openingBalanceDate = opening;
      if (Object.keys(safe).length > 0) t.set(db.collection('workspaces').doc(workspaceId), safe, { merge: true });
    }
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
    await db.runTransaction(restore);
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
          `Restored transaction_lines projection for ${workspaceId} is out of balance (${postableNetBaseCents} cents)`,
        );
      }
      return { rebuilt: true, projectedLines, postableNetBaseCents };
    } catch (error) {
      if (error instanceof RestoreError) throw error;
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== '42883' && code !== '42P01') throw error;
    }
  }

  const txSnap = await db.collection('transactions').where('workspaceId', '==', workspaceId).get();
  const workspaceSnap = await db.collection('workspaces').doc(workspaceId).get();
  const workspaceCurrency = workspaceSnap.exists ? workspaceSnap.data()?.currency : undefined;
  const booksCurrency = typeof workspaceCurrency === 'string' && workspaceCurrency.trim() ? workspaceCurrency.trim() : 'USD';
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
      const rate = Number(rawLine.exchangeRate ?? data.exchangeRate ?? 1);
      const factor = rate !== 1 && rate > 0 && Number.isFinite(rate) && entryCurrency ? minorUnitRate(rate, entryCurrency, booksCurrency) : rate;
      const base = typeof rawLine.baseAmountCents === 'number'
        ? rawLine.baseAmountCents
        : Math.round(Number(rawLine.amountCents || 0) * factor);
      postableNetBaseCents += base;
    }
  }
  if (postableNetBaseCents !== 0) {
    throw new RestoreError(
      400,
      `Restored transaction_lines projection for ${workspaceId} is out of balance (${postableNetBaseCents} cents)`,
    );
  }
  return { rebuilt: false, projectedLines, postableNetBaseCents };
}

const BACKUP_TABLES = RESTORE_COLLECTIONS.filter(c => c.key !== 'recurring');

export async function exportWorkspaceBackup(db: Firestore, workspaceId: string, exportedBy: string): Promise<Record<string, unknown> & { metadata: Record<string, unknown> }> {
  const { createHash } = await import('node:crypto');
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const wsData = await db.runTransaction(async t => {
    const wsDoc = await t.get(db.collection('workspaces').doc(workspaceId));
    for (const { key, coll, holds } of BACKUP_TABLES) {
      const snap = await t.get(db.collection(coll).where('workspaceId', '==', workspaceId));
      tables[key] = snap.docs.filter(d => !holds || holds(d.data() || {})).map(d => ({ id: d.id, ...d.data() }));
    }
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
    currency: (wsData.currency as string) || 'USD',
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

