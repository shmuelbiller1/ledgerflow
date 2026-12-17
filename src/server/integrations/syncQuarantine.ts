import crypto from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import type { Firestore } from '../db/firestore';
import type { IntegrationConnectionRecord, IntegrationProvider } from './connectionVault';
import type { ExternalLinkEntityType } from './externalLinks';

export type SyncRunStatus = 'running' | 'succeeded' | 'partial' | 'failed';

export interface IntegrationSyncRunRecord {
  id: string;
  workspaceId: string;
  connectionId: string;
  provider: IntegrationProvider;
  status: SyncRunStatus;
  cursorBefore: string | null;
  cursorAfter: string | null;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  quarantinedCount: number;
  errorSummary: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
}

export type SyncExceptionReasonCode =
  | 'UNMAPPED_ACCOUNT'
  | 'UNMAPPED_TAX_RATE'
  | 'MISSING_COUNTERPARTY'
  | 'UNBALANCED_DOCUMENT'
  | 'CURRENCY_MISMATCH'
  | 'PERIOD_LOCKED'
  | 'VALIDATION_REFUSED';

export type SyncExceptionStatus = 'open' | 'resolved' | 'ignored';

export interface SyncExceptionRetryTarget {
  commandName: string;
  input: Record<string, unknown>;
  externalVersion?: string | null;
  contentHash?: string | null;
  isExistingLinkUpdate?: boolean;
}

export interface SyncExceptionRecord {
  id: string;
  workspaceId: string;
  connectionId: string;
  provider: IntegrationProvider;
  entityType: ExternalLinkEntityType;
  externalId: string;
  reasonCode: SyncExceptionReasonCode;
  message: string;
  sanitizedPayload: Record<string, unknown>;
  retryTarget?: SyncExceptionRetryTarget | null;
  status: SyncExceptionStatus;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}

export type PublicSyncExceptionRecord = Omit<SyncExceptionRecord, 'retryTarget'>;

export function redactSyncExceptionForClient(record: SyncExceptionRecord): PublicSyncExceptionRecord {
  const copy = { ...record };
  delete copy.retryTarget;
  return copy;
}

export function syncExceptionDocId(key: {
  workspaceId: string;
  connectionId: string;
  entityType: ExternalLinkEntityType;
  externalId: string;
  reasonCode: SyncExceptionReasonCode;
}): string {
  const tuple = [
    key.workspaceId.trim(),
    key.connectionId.trim(),
    key.entityType,
    key.externalId.trim(),
    key.reasonCode,
  ].join('\u001f');
  const digest = crypto.createHash('sha256').update(tuple, 'utf8').digest('hex').slice(0, 40);
  return `syncexc_${digest}`;
}

const SENSITIVE_PAYLOAD_KEY_PATTERN =
  /(?:token|secret|password|passwd|authorization|auth[_-]?header|cookie|credential|api[_-]?key|private[_-]?key|client[_-]?secret|refresh[_-]?token|access[_-]?token|iban|routing[_-]?number|account[_-]?number|bank[_-]?account|ssn|tax[_-]?id|ein|card[_-]?number|cvv|cvc|pan)/i;

const ALLOWED_DIAGNOSTIC_KEYS = new Set([
  'id',
  'externalId',
  'type',
  'entityType',
  'status',
  'code',
  'reason',
  'currency',
  'amount',
  'amountCents',
  'totalCents',
  'date',
  'dueDate',
  'issuedAt',
  'createdAt',
  'updatedAt',
  'number',
  'reference',
  'accountCode',
  'externalAccountCode',
  'category',
  'taxCode',
  'lineCount',
  'provider',
  'cursor',
  'field',
  'errorCode',
]);

const MAX_SCRUB_DEPTH = 3;
const MAX_SCRUB_KEYS = 25;
const MAX_SCRUB_ARRAY_ITEMS = 10;
const MAX_SCRUB_STRING_LENGTH = 240;

function sanitizeQuarantineValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    return SecurityService.scrubPII(value).slice(0, MAX_SCRUB_STRING_LENGTH);
  }
  if (depth >= MAX_SCRUB_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_SCRUB_ARRAY_ITEMS).map(item => sanitizeQuarantineValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, MAX_SCRUB_KEYS);
    const out: Record<string, unknown> = {};
    for (const [key, entryValue] of entries) {
      const safeKey = key.slice(0, 64);
      if (SENSITIVE_PAYLOAD_KEY_PATTERN.test(safeKey)) {
        out[safeKey] = '[REDACTED]';
      } else if (depth === 0 || ALLOWED_DIAGNOSTIC_KEYS.has(safeKey)) {
        if (depth === 0 && !ALLOWED_DIAGNOSTIC_KEYS.has(safeKey) && typeof entryValue === 'object' && entryValue !== null) {
          out[safeKey] = '[OMITTED_OBJECT]';
        } else {
          out[safeKey] = sanitizeQuarantineValue(entryValue, depth + 1);
        }
      } else {
        out[safeKey] = '[OMITTED]';
      }
    }
    return out;
  }
  return String(value).slice(0, MAX_SCRUB_STRING_LENGTH);
}

function scrubPayloadRecord(payload: Record<string, unknown>): Record<string, unknown> {
  const sanitized = sanitizeQuarantineValue(payload, 0);
  return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {};
}

export async function startIntegrationSyncRun(
  db: Firestore,
  input: {
    workspaceId: string;
    connectionId: string;
    now?: () => Date;
  },
): Promise<IntegrationSyncRunRecord> {
  const startedAt = (input.now?.() ?? new Date()).toISOString();
  const id = `syncrun_${crypto.randomUUID().replace(/-/g, '')}`;

  return db.runTransaction(async tx => {
    const connRef = db.collection('integrationConnections').doc(input.connectionId);
    const connSnap = await tx.get(connRef);
    const conn = connSnap.data() as IntegrationConnectionRecord | undefined;
    if (!conn || conn.workspaceId !== input.workspaceId) {
      throw Object.assign(new Error('Integration connection not found'), { status: 404, code: 'NOT_FOUND' });
    }
    const run: IntegrationSyncRunRecord = {
      id,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      provider: conn.provider,
      status: 'running',
      cursorBefore: conn.syncCursor,
      cursorAfter: conn.syncCursor,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      quarantinedCount: 0,
      errorSummary: null,
      startedAt,
      completedAt: null,
      durationMs: null,
    };
    tx.set(db.collection('integrationSyncRuns').doc(id), run);
    return run;
  });
}

export async function completeIntegrationSyncRun(
  db: Firestore,
  input: {
    workspaceId: string;
    runId: string;
    status: Exclude<SyncRunStatus, 'running'>;
    nextCursor?: string | null;
    importedCount?: number;
    updatedCount?: number;
    skippedCount?: number;
    quarantinedCount?: number;
    errorSummary?: string | null;
    now?: () => Date;
  },
): Promise<IntegrationSyncRunRecord> {
  const finishedDate = input.now?.() ?? new Date();
  const finishedIso = finishedDate.toISOString();

  return db.runTransaction(async tx => {
    const runRef = db.collection('integrationSyncRuns').doc(input.runId);
    const runSnap = await tx.get(runRef);
    const run = runSnap.data() as IntegrationSyncRunRecord | undefined;
    if (!run || run.workspaceId !== input.workspaceId) {
      throw Object.assign(new Error('Integration sync run not found'), { status: 404, code: 'NOT_FOUND' });
    }
    // Idempotent terminal guard: never overwrite an already-completed/failed run or re-mutate connection cursor.
    if (run.status !== 'running') {
      return run;
    }

    const connRef = db.collection('integrationConnections').doc(run.connectionId);
    const connSnap = await tx.get(connRef);
    const conn = connSnap.data() as IntegrationConnectionRecord | undefined;

    const shouldAdvanceCursor = input.status !== 'failed' && input.nextCursor !== undefined;
    const cursorAfter = shouldAdvanceCursor ? input.nextCursor! : run.cursorBefore;
    const startedMs = Date.parse(run.startedAt);
    const durationMs = Number.isFinite(startedMs) ? Math.max(0, finishedDate.getTime() - startedMs) : 0;
    const cleanedError = input.errorSummary ? SecurityService.scrubPII(input.errorSummary).slice(0, 500) : null;

    const updatedRun: IntegrationSyncRunRecord = {
      ...run,
      status: input.status,
      cursorAfter,
      importedCount: input.importedCount ?? run.importedCount,
      updatedCount: input.updatedCount ?? run.updatedCount,
      skippedCount: input.skippedCount ?? run.skippedCount,
      quarantinedCount: input.quarantinedCount ?? run.quarantinedCount,
      errorSummary: cleanedError,
      completedAt: finishedIso,
      durationMs,
    };
    tx.set(runRef, updatedRun);

    if (conn && conn.workspaceId === input.workspaceId) {
      // Compare-and-swap cursor progression: only advance `conn.syncCursor` if no newer sync run
      // has already moved the connection cursor away from `run.cursorBefore`.
      const cursorStillMatchesRunStart = (conn.syncCursor ?? null) === (run.cursorBefore ?? null);
      const canCommitCursor = shouldAdvanceCursor && cursorStillMatchesRunStart;
      tx.set(connRef, {
        ...conn,
        ...(canCommitCursor ? { syncCursor: cursorAfter } : {}),
        ...(input.status !== 'failed'
          ? {
              ...(cursorStillMatchesRunStart ? { lastSyncedAt: finishedIso } : {}),
              lastError: null,
            }
          : { lastError: cleanedError }),
        updatedAt: finishedIso,
      } satisfies IntegrationConnectionRecord);
    }

    return updatedRun;
  });
}

/**
 * Quarantines an unmapped or invalid external record for operator review, deduplicating repeated
 * sync encounters on the same `(workspaceId, connectionId, entityType, externalId, reasonCode)` tuple.
 */
export async function quarantineSyncException(
  db: Firestore,
  input: {
    workspaceId: string;
    connectionId: string;
    provider: IntegrationProvider;
    entityType: ExternalLinkEntityType;
    externalId: string;
    reasonCode: SyncExceptionReasonCode;
    message: string;
    payload?: Record<string, unknown>;
    retryTarget?: SyncExceptionRetryTarget | null;
    now?: () => Date;
    /** A resolved or ignored exception stays closed (read inside the transaction), instead of reopening. */
    keepClosed?: boolean;
  },
): Promise<SyncExceptionRecord> {
  const nowIso = (input.now?.() ?? new Date()).toISOString();
  const id = syncExceptionDocId(input);
  const sanitizedPayload = scrubPayloadRecord(input.payload ?? {});
  const message = SecurityService.scrubPII(input.message).slice(0, 500);

  return db.runTransaction(async tx => {
    const ref = db.collection('syncExceptions').doc(id);
    const snap = await tx.get(ref);
    const existing = snap.data() as SyncExceptionRecord | undefined;

    if (existing && existing.workspaceId === input.workspaceId && existing.status === 'open') {
      const updated: SyncExceptionRecord = {
        ...existing,
        message,
        sanitizedPayload,
        ...(input.retryTarget !== undefined ? { retryTarget: input.retryTarget } : {}),
        occurrences: existing.occurrences + 1,
        lastSeenAt: nowIso,
      };
      tx.set(ref, updated);
      return updated;
    }
    if (input.keepClosed && existing && existing.workspaceId === input.workspaceId) return existing;

    const created: SyncExceptionRecord = {
      id,
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      provider: input.provider,
      entityType: input.entityType,
      externalId: input.externalId,
      reasonCode: input.reasonCode,
      message,
      sanitizedPayload,
      ...(input.retryTarget !== undefined ? { retryTarget: input.retryTarget } : {}),
      status: 'open',
      occurrences: existing ? existing.occurrences + 1 : 1,
      firstSeenAt: existing?.firstSeenAt ?? nowIso,
      lastSeenAt: nowIso,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
    };
    tx.set(ref, created);
    return created;
  });
}

export async function resolveSyncException(
  db: Firestore,
  input: {
    workspaceId: string;
    exceptionId: string;
    actorUid: string;
    status: 'resolved' | 'ignored';
    resolutionNote?: string;
    /** Snapshot used by automatic ingestion cleanup; a changed status or exception revision is left untouched. */
    expected?: {
      connectionId: string;
      provider: IntegrationProvider;
      entityType: ExternalLinkEntityType;
      externalId: string;
      status: 'open';
      lastSeenAt: string;
      occurrences: number;
    };
    now?: () => Date;
  },
): Promise<SyncExceptionRecord> {
  const nowIso = (input.now?.() ?? new Date()).toISOString();
  return db.runTransaction(async tx => {
    const ref = db.collection('syncExceptions').doc(input.exceptionId);
    const snap = await tx.get(ref);
    const existing = snap.data() as SyncExceptionRecord | undefined;
    if (!existing || existing.workspaceId !== input.workspaceId) {
      throw Object.assign(new Error('Sync exception not found'), { status: 404, code: 'NOT_FOUND' });
    }
    // Only resolve an item that is still open. Ingestion may have read it before an operator
    // ignored/resolved it, or before a newer failure refreshed the same exception record.
    if (existing.status !== 'open') return existing;
    const expected = input.expected;
    if (expected && (
      existing.connectionId !== expected.connectionId ||
      existing.provider !== expected.provider ||
      existing.entityType !== expected.entityType ||
      existing.externalId !== expected.externalId ||
      existing.status !== expected.status ||
      existing.lastSeenAt !== expected.lastSeenAt ||
      existing.occurrences !== expected.occurrences
    )) return existing;
    const updated: SyncExceptionRecord = {
      ...existing,
      status: input.status,
      resolvedAt: nowIso,
      resolvedBy: input.actorUid,
      resolutionNote: input.resolutionNote ? SecurityService.scrubPII(input.resolutionNote).slice(0, 500) : null,
    };
    tx.set(ref, updated);
    return updated;
  });
}

export async function listSyncExceptions(
  db: Firestore,
  workspaceId: string,
  options: { status?: SyncExceptionStatus; connectionId?: string; limit?: number } = {},
): Promise<SyncExceptionRecord[]> {
  let query = db.collection('syncExceptions').where('workspaceId', '==', workspaceId);
  if (options.status) query = query.where('status', '==', options.status);
  if (options.connectionId) query = query.where('connectionId', '==', options.connectionId);
  const capped = Math.max(1, Math.min(options.limit ?? 100, 500));
  const snap = await query.orderBy('lastSeenAt', 'desc').limit(capped).get();
  return snap.docs
    .map(doc => doc.data() as SyncExceptionRecord)
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function listIntegrationSyncRuns(
  db: Firestore,
  workspaceId: string,
  limit = 25,
): Promise<IntegrationSyncRunRecord[]> {
  const capped = Math.max(1, Math.min(limit, 200));
  const snap = await db.collection('integrationSyncRuns')
    .where('workspaceId', '==', workspaceId)
    .orderBy('startedAt', 'desc')
    .limit(capped)
    .get();
  return snap.docs
    .map(doc => doc.data() as IntegrationSyncRunRecord)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
