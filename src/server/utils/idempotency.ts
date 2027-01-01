import { createHash } from 'crypto';
import { getDb } from '../db/firestore';
import type { Firestore, Transaction as FirestoreTransaction } from '../db/firestore';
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

/** Replay stored successes before prepare-time checks, following replacement keys read-only. */
export async function replayStoredIdempotencyChain(
  db: Firestore,
  scopedKey: string,
  actor: string,
  payloadHash: string | undefined,
  replayWindowMs: number | undefined,
  shouldReplay: (tx: FirestoreTransaction, result: unknown) => boolean | Promise<boolean>,
  replacementKey?: (key: string, result: unknown) => string | undefined,
): Promise<unknown | undefined> {
  return db.runTransaction(async tx => {
    let key = scopedKey;
    let snapshot = await tx.get(db.collection('idempotencyKeys').doc(key));
    while (snapshot.exists) {
      const stored = snapshot.data() as IdempotencyRecord;
      if (stored.status !== 'success' || implicitKeyExpired(stored, replayWindowMs)) return undefined;
      assertSameRequest(stored, actor, payloadHash);
      const result = stored.result;
      if (await shouldReplay(tx, result)) return result;
      const nextKey = replacementKey?.(key, result);
      if (!nextKey || nextKey === key) return undefined;
      key = nextKey;
      snapshot = await tx.get(db.collection('idempotencyKeys').doc(key));
    }
    return undefined;
  });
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
    /** Route a replacement to a new key, preserving the prior operation identity and its result. */
    replacementKey?(currentKey: string, result: T): string;
    /** How often the transaction is tried again after a clash with another write; the database's own number without it. */
    maxAttempts?: number;
    /** See `TransactionOptions.mayTakeTurn`. */
    mayTakeTurn?: boolean;
  },
  transactionHandler: (t: FirestoreTransaction) => Promise<T>,
  onTransactionAttempt?: () => void,
): Promise<T> {
  const db = metadata.db ?? getDb();
  return await db.runTransaction(async (t) => {
    onTransactionAttempt?.();
    // 1. Follow durable replacement identities in order. Each old success remains untouched; a
    // replacement is serialized at its own key and a retry walks the same chain to its live effect.
    let currentKey = scopedOperationId;
    let doc = await t.get(db.collection('idempotencyKeys').doc(currentKey));
    while (doc.exists) {
      const data = doc.data() as IdempotencyRecord;
      if (data.status === 'success' && !implicitKeyExpired(data, metadata.replayWindowMs)) {
        assertSameRequest(data, metadata.actor, metadata.payloadHash);
        const result = data.result as T;
        if (!metadata.shouldReplay || await metadata.shouldReplay(t, result)) return result;
        const nextKey = metadata.replacementKey?.(currentKey, result);
        if (!nextKey || nextKey === currentKey) break;
        currentKey = nextKey;
        doc = await t.get(db.collection('idempotencyKeys').doc(currentKey));
        continue;
      }
      if (data.status === 'pending') {
        const createdAt = new Date(data.createdAt).getTime();
        const now = Date.now();
        // Allow retry if stuck in pending for > 5 minutes
        if (now - createdAt < 5 * 60 * 1000) {
          throw Object.assign(new Error(`Operation ${currentKey} is currently in progress.`), { status: 409 });
        }
      }
      break;
    }

    const keyRef = db.collection('idempotencyKeys').doc(currentKey);
    if (currentKey === scopedOperationId && metadata.legacyKey && metadata.legacyKey !== scopedOperationId) {
      const legacySnap = await t.get(db.collection('idempotencyKeys').doc(metadata.legacyKey));
      if (legacySnap.exists) {
        const legacyData = legacySnap.data() as Record<string, unknown> | undefined;
        if (legacyData && ('response' in legacyData || legacyData.status === 'success')) {
          // it answers the request it was made for: what the old record says of itself has to agree
          assertSameRequest(legacyData, metadata.actor, metadata.payloadHash);
          if (typeof legacyData.workspaceId === 'string' && legacyData.workspaceId !== metadata.workspaceId) {
            throw Object.assign(new Error('This operation id was already used for a different request'), { status: 409 });
          }
          const legacyResult = (legacyData.response ?? legacyData.result) as T;
          // Pre-migration records are stored successes too: authorize the durable effect before
          // answering it. A false answer falls through to a fresh execution, as it does for a
          // replacement chain; a refused identity/target throws instead of leaking the old result.
          if (!metadata.shouldReplay || await metadata.shouldReplay(t, legacyResult)) return legacyResult;
        }
      }
    }

    // 2. Execute transactionHandler within the same transaction context
    const result = await transactionHandler(t);

    // 3. Write idempotency success record inside the same transaction
    const record: IdempotencyRecord = {
      id: currentKey,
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
  }, { maxAttempts: metadata.maxAttempts, mayTakeTurn: metadata.mayTakeTurn });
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
    /** Recheck durable access before answering a stored success from inside the same transaction. */
    shouldReplay?: (tx: FirestoreTransaction, result: T) => boolean | Promise<boolean>;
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
      ...(options.shouldReplay ? { shouldReplay: options.shouldReplay } : {}),
      ...(options.legacyPrefix ? { legacyKey: `${options.workspaceId}_${options.legacyPrefix}_${options.rawOperationId}` } : {}),
    },
    transactionHandler,
  );
}

