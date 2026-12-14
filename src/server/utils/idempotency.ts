import { createHash } from 'crypto';
import { getDb } from '../db/firestore';
import type { Transaction as FirestoreTransaction } from '../db/firestore';
import { byCodeUnit } from '../../lib/codeUnitOrder';

export interface IdempotencyRecord {
  id: string;
  actor: string;
  workspaceId: string;
  operationType: string;
  createdAt: string;
  updatedAt?: string;
  status: 'pending' | 'success' | 'failed';
  payloadHash?: string;
  result?: unknown;
  error?: string;
  expiresAt: string;
}

/** JSON with keys sorted at every level, so the same request always gives the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort(byCodeUnit).filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** AUD-07: a fingerprint of what was asked (the operation id itself left out). */
export function requestPayloadHash(body: unknown): string {
  const rest = body && typeof body === 'object' && !Array.isArray(body)
    ? Object.fromEntries(Object.entries(body as Record<string, unknown>).filter(([k]) => k !== 'operationId'))
    : body;
  return createHash('sha256').update(stableJson(rest)).digest('hex');
}

/** AUD-07: the same key reused by someone else or for a different request is refused (409), never replayed. */
export function assertSameRequest(stored: { actor?: unknown; payloadHash?: unknown } | undefined, actor: string, payloadHash?: string): void {
  if (!stored) return;
  if (typeof stored.actor === 'string' && stored.actor && stored.actor !== actor) {
    throw Object.assign(new Error('This operation id was already used by another user'), { status: 409 });
  }
  if (payloadHash && typeof stored.payloadHash === 'string' && stored.payloadHash !== payloadHash) {
    throw Object.assign(new Error('This operation id was already used for a different request'), { status: 409 });
  }
}

/**
 * Derives the canonical scoped operation key: workspace:operationType:operationId
 */
export function deriveScopedOperationKey(workspaceId: string, operationType: string, operationId: string): string {
  const sanitizedWs = workspaceId || 'system';
  return `${sanitizedWs}:${operationType}:${operationId}`;
}

/**
 * Extracts a canonical operation ID from request headers or body.
 * Sources in priority order:
 * 1. 'x-operation-id' header
 * 2. 'idempotency-key' header
 * 3. req.body.operationId
 * 4. req.query.operationId
 */
export function extractCanonicalOperationId(req: { headers?: Record<string, unknown>; body?: Record<string, unknown>; query?: Record<string, unknown> } | null | undefined): string | undefined {
  if (!req) return undefined;
  const headerOpId = req.headers?.['x-operation-id'] || req.headers?.['idempotency-key'];
  if (typeof headerOpId === 'string' && headerOpId.trim()) return headerOpId.trim();
  if (req.body && typeof req.body.operationId === 'string' && req.body.operationId.trim()) return req.body.operationId.trim();
  if (req.query && typeof req.query.operationId === 'string' && req.query.operationId.trim()) return req.query.operationId.trim();
  return undefined;
}

/**
 * Ensures an operation is executed exactly once using ONE atomic Firestore transaction.
 *
 * Canonical Architecture:
 * Command -> Idempotency record -> ONE Firestore transaction:
 *   ├─ read idempotency key
 *   ├─ read/validate relevant documents (via transactionHandler)
 *   ├─ write ledger mutation / audit writes (via transactionHandler)
 *   └─ write idempotency success record
 *
 * @param scopedOperationId The canonical scoped key (e.g., "workspace1:TRANSACTION_CREATE:op123")
 * @param metadata Contextual info about the operation
 * @param transactionHandler Callback receiving the active Firestore transaction
 * @param onTransactionAttempt Reset attempt-local state before every transaction callback, including replays
 */
/**
 * ID-01: how long a headerless (implicit, content-derived) operation id replays its stored result. A
 * retry of the same request arrives within seconds; the same content much later is a genuine second
 * event (two identical $50 installments, two identical expense journals) and must post, not replay.
 */
export const IMPLICIT_REPLAY_WINDOW_MS = 10 * 60 * 1000;

/** Whether a stored success record is past an implicit key's replay window (never, without a window). */
export function implicitKeyExpired(record: { createdAt?: unknown; updatedAt?: unknown } | undefined, windowMs?: number, now = Date.now()): boolean {
  if (!windowMs || !record) return false;
  const at = new Date(String(record.updatedAt || record.createdAt || '')).getTime();
  return Number.isFinite(at) && now - at >= windowMs;
}

export async function executeIdempotent<T>(
  scopedOperationId: string,
  metadata: {
    actor: string;
    workspaceId: string;
    operationType: string;
    payloadHash?: string;
    legacyKey?: string;
    db?: ReturnType<typeof getDb>;
    /** ID-01: an implicit (content-derived) key only replays within this window; after it, the same
     * content is a new business event (a second identical installment) and executes again */
    replayWindowMs?: number;
    /** Domain-specific validation for success records whose durable effect can later be voided or deleted. */
    shouldReplay?(tx: FirestoreTransaction, result: T): boolean | Promise<boolean>;
  },
  transactionHandler: (t: FirestoreTransaction) => Promise<T>,
  onTransactionAttempt?: () => void,
): Promise<T> {
  const db = metadata.db ?? getDb();
  const keyRef = db.collection('idempotencyKeys').doc(scopedOperationId);

  return await db.runTransaction(async (t) => {
    onTransactionAttempt?.();
    // 1. Read idempotency record (and optional pre-upgrade legacy key) before any writes
    const doc = await t.get(keyRef);

    if (doc.exists) {
      const data = doc.data() as IdempotencyRecord;
      if (data.status === 'success' && !implicitKeyExpired(data, metadata.replayWindowMs)) {
        assertSameRequest(data, metadata.actor, metadata.payloadHash);
        const result = data.result as T;
        if (!metadata.shouldReplay || await metadata.shouldReplay(t, result)) return result;
        // The request is a replacement for an effect that no longer exists; execute and replace this
        // success record in the same transaction, so concurrent replacements still serialize.
      }
      if (data.status === 'pending') {
        const createdAt = new Date(data.createdAt).getTime();
        const now = Date.now();
        // Allow retry if stuck in pending for > 5 minutes
        if (now - createdAt < 5 * 60 * 1000) {
          throw Object.assign(new Error(`Operation ${scopedOperationId} is currently in progress.`), { status: 409 });
        }
      }
    }

    if (metadata.legacyKey && metadata.legacyKey !== scopedOperationId) {
      const legacySnap = await t.get(db.collection('idempotencyKeys').doc(metadata.legacyKey));
      if (legacySnap.exists) {
        const legacyData = legacySnap.data() as Record<string, unknown> | undefined;
        if (legacyData && ('response' in legacyData || legacyData.status === 'success')) {
          return (legacyData.response ?? legacyData.result) as T;
        }
      }
    }

    // 2. Execute transactionHandler within the same transaction context
    const result = await transactionHandler(t);

    // 3. Write idempotency success record inside the same transaction
    const record: IdempotencyRecord = {
      id: scopedOperationId,
      actor: metadata.actor,
      workspaceId: metadata.workspaceId,
      operationType: metadata.operationType,
      ...(metadata.payloadHash ? { payloadHash: metadata.payloadHash } : {}),
      createdAt: doc.exists && !implicitKeyExpired(doc.data() as IdempotencyRecord, metadata.replayWindowMs) ? (doc.data()?.createdAt || new Date().toISOString()) : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'success',
      result: result !== undefined ? result : null,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    };

    t.set(keyRef, record, { merge: true });

    return result;
  });
}

export async function runOptionalIdempotent<T>(
  options: {
    workspaceId: string;
    operationType: string;
    rawOperationId: string | undefined;
    legacyPrefix?: string;
    actor: string;
    payload: unknown;
    db?: ReturnType<typeof getDb>;
  },
  transactionHandler: Parameters<typeof executeIdempotent<T>>[2],
): Promise<T> {
  const db = options.db ?? getDb();
  if (!options.rawOperationId) {
    return db.runTransaction(transactionHandler);
  }
  return executeIdempotent(
    deriveScopedOperationKey(options.workspaceId, options.operationType, options.rawOperationId),
    {
      actor: options.actor,
      workspaceId: options.workspaceId,
      operationType: options.operationType,
      payloadHash: requestPayloadHash(options.payload),
      db,
      ...(options.legacyPrefix ? { legacyKey: `${options.workspaceId}_${options.legacyPrefix}_${options.rawOperationId}` } : {}),
    },
    transactionHandler,
  );
}

