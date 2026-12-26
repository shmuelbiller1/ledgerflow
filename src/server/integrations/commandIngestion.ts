import crypto from 'node:crypto';
import type { Request } from 'express';
import type { RequestUser } from '../auth/requestUser';
import type { CommandRegistry } from '../commands/registry';
import type { Firestore } from '../db/firestore';
import { rolloutOffMessage, rolloutOn } from '../../areas/platform/domain/rolloutControls';
import { runRegisteredCommand, type CommandRunnerDependencies } from '../utils/commandExecutor';
import type { IntegrationProvider } from './connectionVault';
import {
  claimExternalEntityLinkInTx,
  externalEntityLinkDocId,
  resolveInternalIdForExternalEntity,
  type ExternalEntityLinkRecord,
  type ExternalLinkEntityType,
} from './externalLinks';
import {
  quarantineSyncException,
  resolveSyncException,
  type SyncExceptionReasonCode,
  type SyncExceptionRecord,
} from './syncQuarantine';

type CommandExecutionOutcome = Awaited<ReturnType<typeof runRegisteredCommand>>;

export interface IngestExternalRecordInput {
  db: Firestore;
  workspaceId: string;
  actorUser: RequestUser;
  connectionId: string;
  provider: IntegrationProvider;
  entityType: ExternalLinkEntityType;
  externalId: string;
  externalVersion?: string | null;
  contentHash?: string | null;
  commandName: string;
  input: Record<string, unknown>;
  onExistingLink?: (existingLink: ExternalEntityLinkRecord) => { commandName: string; input: Record<string, unknown> };
  diagnosticPayload?: Record<string, unknown>;
  registry?: Pick<CommandRegistry, 'get'>;
  runnerDependencies?: Omit<CommandRunnerDependencies, 'getDb'>;
  now?: () => Date;
}

export type IngestExternalRecordOutcome =
  | { status: 'imported' | 'updated'; internalId: string; link: ExternalEntityLinkRecord; data: unknown }
  | { status: 'skipped_unchanged'; internalId: string; link: ExternalEntityLinkRecord }
  | { status: 'quarantined'; exception: SyncExceptionRecord; refusal: Extract<CommandExecutionOutcome, { ok: false }> };

function isPlain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function canonicalJson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalJson);
  if (isPlain(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort((a, b) => a.localeCompare(b))) {
      if (v[k] !== undefined) out[k] = canonicalJson(v[k]);
    }
    return out;
  }
  return v;
}

export function fingerprintIngestInput(input: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalJson(input)), 'utf8').digest('hex');
}

export function classifyRefusalReasonCode(code: string | undefined, message: string): SyncExceptionReasonCode {
  const up = (code ?? '').toUpperCase();
  const hay = `${up} ${message}`;
  if (up === 'PERIOD_LOCKED' || /closed period|period.*locked|closed month/i.test(hay)) return 'PERIOD_LOCKED';
  if (/unmapped.*account|account.*not found|unknown account|chartAccount/i.test(hay)) return 'UNMAPPED_ACCOUNT';
  if (/tax.*rate|tax.*code|unmapped.*tax/i.test(hay)) return 'UNMAPPED_TAX_RATE';
  if (/customer.*not found|vendor.*not found|counterparty|missing.*customer|missing.*vendor/i.test(hay)) return 'MISSING_COUNTERPARTY';
  if (/currency.*mismatch|different currency|home currency/i.test(hay)) return 'CURRENCY_MISMATCH';
  if (/unbalanced|out of balance|debits.*credits|double-entry/i.test(hay)) return 'UNBALANCED_DOCUMENT';
  return 'VALIDATION_REFUSED';
}

function extractInternalId(entityType: ExternalLinkEntityType, data: unknown, fallback?: string): string | null {
  if (!isPlain(data)) return fallback ?? null;
  for (const c of [
    data.id,
    data.documentId,
    data.paymentId,
    data.transactionId,
    data.customerId,
    data.vendorId,
    data.invoiceId,
    data.billId,
    data.creditNoteId,
    data.vendorCreditId,
    data.accountId,
    data.itemId,
  ]) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  for (const k of [entityType, 'customer', 'vendor', 'invoice', 'bill', 'payment', 'account', 'item', 'record', 'body']) {
    const n = data[k];
    if (isPlain(n) && typeof n.id === 'string' && n.id.trim()) return n.id.trim();
  }
  return fallback ?? null;
}

function syntheticReq(actorUser: RequestUser, opId: string, body: Record<string, unknown>): Request {
  const headers: Record<string, string> = { 'idempotency-key': opId, 'x-operation-id': opId };
  return {
    method: 'POST',
    path: '/api/v1/commands/integration',
    headers,
    header: (n: string) => headers[n.toLowerCase()],
    get: (n: string) => headers[n.toLowerCase()],
    params: {},
    query: {},
    body,
    user: actorUser,
  } as unknown as Request;
}

const inProcessChains = new Map<string, Promise<void>>();

async function acquirePgLock(
  db: Firestore,
  key: { workspaceId: string; provider: IntegrationProvider; connectionId: string; entityType: ExternalLinkEntityType; externalId: string },
  nowFn: () => Date,
): Promise<(() => Promise<void>) | null> {
  if (
    db.sandboxId ||
    typeof (db as unknown as { pool?: { query?: unknown } }).pool?.query !== 'function' ||
    (db as unknown as { poolInstance?: unknown }).poolInstance === null ||
    !(await db.tables()).has('integrationInboxEvents')
  ) {
    return null;
  }

  const lockId = `inglock_${externalEntityLinkDocId(key).slice(8)}`;
  const token = `inglease_${crypto.randomUUID().replace(/-/g, '')}`;
  const extEvId = `__entity_lock__:${key.entityType}:${key.externalId.trim()}`;
  const deadline = Date.now() + 3_000;
  const release = async () => {
    await db.pool.query(`delete from ${db.tableSource('integrationInboxEvents')} where id = $1 and data->>'leaseToken' = $2`, [lockId, token]);
  };

  while (true) {
    const now = nowFn();
    const nowIso = now.toISOString();
    const cutoffIso = new Date(now.getTime() - 60_000).toISOString();
    const lockDoc = {
      id: lockId,
      workspaceId: key.workspaceId,
      provider: key.provider,
      connectionId: key.connectionId,
      externalEventId: extEvId,
      eventType: 'entity.ingest_lock',
      payloadHash: '',
      status: 'lock_held',
      attempts: 1,
      leaseToken: token,
      processingStartedAt: nowIso,
      processedAt: null,
      lastError: null,
      receivedAt: nowIso,
      updatedAt: nowIso,
    };

    const ins = await db.pool.query<{ id: string }>(
      `insert into ${db.tableSource('integrationInboxEvents')} (id, data, created_at, updated_at) values ($1, $2::jsonb, now(), now()) on conflict (id) do nothing returning id`,
      [lockId, JSON.stringify(lockDoc)],
    );
    if (ins.rows.length > 0) return release;

    const rec = await db.pool.query<{ id: string }>(
      `update ${db.tableSource('integrationInboxEvents')} set data = data || jsonb_build_object('leaseToken', $2::text, 'processingStartedAt', $3::text, 'updatedAt', $3::text), updated_at = now() where id = $1 and coalesce(data->>'processingStartedAt', '') <= $4 returning id`,
      [lockId, token, nowIso, cutoffIso],
    );
    if (rec.rows.length > 0) return release;

    if (Date.now() >= deadline) {
      throw Object.assign(new Error(`Timed out waiting for concurrent ingestion of ${key.entityType}:${key.externalId}`), {
        status: 409,
        code: 'ENTITY_INGESTION_IN_PROGRESS',
      });
    }
    await db.pool.query('select pg_sleep($1)', [0.015]);
  }
}

async function serializeEntity<T>(
  db: Firestore,
  key: { workspaceId: string; provider: IntegrationProvider; connectionId: string; entityType: ExternalLinkEntityType; externalId: string },
  nowFn: () => Date,
  work: () => Promise<T>,
): Promise<T> {
  const ck = externalEntityLinkDocId(key);
  const prev = inProcessChains.get(ck) ?? Promise.resolve();
  let unlock!: () => void;
  const gate = new Promise<void>(r => {
    unlock = r;
  });
  const chained = prev.then(() => gate);
  inProcessChains.set(ck, chained);

  await prev;
  let releasePg: (() => Promise<void>) | null = null;
  try {
    releasePg = await acquirePgLock(db, key, nowFn);
    return await work();
  } finally {
    if (releasePg) await releasePg().catch(() => {});
    unlock();
    if (inProcessChains.get(ck) === chained) inProcessChains.delete(ck);
  }
}

export async function ingestExternalRecordViaCommand(params: IngestExternalRecordInput): Promise<IngestExternalRecordOutcome> {
  if (params.db.sandboxId) throw new Error('ingestExternalRecordViaCommand requires the live database');
  const registry = params.registry ?? (await import('../commands/defaultRegistry')).commandRegistry;
  const nowFn = params.now ?? (() => new Date());
  const entityKey = {
    workspaceId: params.workspaceId,
    provider: params.provider,
    connectionId: params.connectionId,
    entityType: params.entityType,
    externalId: params.externalId,
  };

  const quarantine = async (
    reasonCode: SyncExceptionReasonCode,
    refusal: Extract<CommandExecutionOutcome, { ok: false }>,
    retryTarget: { commandName: string; input: Record<string, unknown>; externalVersion: string | null; contentHash: string; isExistingLinkUpdate?: boolean },
    fallbackPayload: Record<string, unknown>,
  ): Promise<IngestExternalRecordOutcome> => ({
    status: 'quarantined',
    refusal,
    exception: await quarantineSyncException(params.db, {
      ...entityKey,
      reasonCode,
      message: refusal.message,
      payload: params.diagnosticPayload ?? fallbackPayload,
      retryTarget,
      now: nowFn,
    }),
  });

  const resolveOpenExceptionsForEntity = async (commandName: string, internalId: string): Promise<void> => {
    let docs: Array<{ id: string; data: () => unknown }>;
    try {
      docs = (await params.db.collection('syncExceptions')
        .where('workspaceId', '==', params.workspaceId)
        .where('provider', '==', params.provider)
        .where('connectionId', '==', params.connectionId)
        .where('entityType', '==', params.entityType)
        .where('externalId', '==', params.externalId)
        .where('status', '==', 'open')
        .get()).docs;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[commandIngestion] failed to find sync exceptions for ${params.entityType} ${params.externalId}: ${msg}`);
      return;
    }

    for (const doc of docs) {
      const exception = doc.data() as SyncExceptionRecord;
      if (exception.status !== 'open') continue;
      try {
        await resolveSyncException(params.db, {
          workspaceId: params.workspaceId,
          exceptionId: doc.id,
          actorUid: params.actorUser.uid,
          status: 'resolved',
          resolutionNote: `Ingested via ${commandName} (${internalId})`,
          expected: {
            provider: params.provider,
            connectionId: params.connectionId,
            entityType: params.entityType,
            externalId: params.externalId,
            status: 'open',
            lastSeenAt: exception.lastSeenAt,
            occurrences: exception.occurrences,
          },
          now: nowFn,
        });
      } catch (err) {
        // A successful import must not be rolled back by this secondary action. A later unchanged replay retries it.
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[commandIngestion] failed to resolve sync exception ${doc.id}: ${msg}`);
      }
    }
  };

  return serializeEntity(params.db, entityKey, nowFn, async () => {
    const ingestionWorkspace = (await params.db.collection('workspaces').doc(params.workspaceId).get()).data();
    if (!rolloutOn(ingestionWorkspace, 'ingestion')) {
      throw Object.assign(new Error(rolloutOffMessage('ingestion')), { status: 409, code: 'INGESTION_OFF' });
    }
    const existingLink = await resolveInternalIdForExternalEntity(params.db, entityKey);
    const contentHash = params.contentHash ?? fingerprintIngestInput(params.input);

    if (existingLink) {
      const sameVer = params.externalVersion !== undefined && params.externalVersion !== null && existingLink.externalVersion === params.externalVersion;
      if (sameVer || (existingLink.contentHash !== null && existingLink.contentHash === contentHash)) {
        // The previous import may have committed while its exception-resolution step failed.
        // Retry that secondary cleanup on unchanged replays instead of leaving a stale open item forever.
        await resolveOpenExceptionsForEntity(params.commandName, existingLink.internalId);
        return { status: 'skipped_unchanged', internalId: existingLink.internalId, link: existingLink };
      }
      if (!params.onExistingLink) {
        const message = `External ${params.entityType} ${params.externalId} is already linked to ${existingLink.internalId}, and no update strategy (onExistingLink) was provided`;
        return quarantine(
          'VALIDATION_REFUSED',
          { ok: false, status: 409, command: params.commandName, code: 'MISSING_UPDATE_MAPPING', message },
          { commandName: params.commandName, input: params.input, externalVersion: params.externalVersion ?? null, contentHash },
          { command: params.commandName, externalId: params.externalId },
        );
      }
    }

    const isExistingLinkUpdate = Boolean(existingLink && params.onExistingLink);
    const target = existingLink && params.onExistingLink ? params.onExistingLink(existingLink) : { commandName: params.commandName, input: params.input };
    const retryTarget = {
      commandName: target.commandName,
      input: target.input,
      externalVersion: params.externalVersion ?? null,
      contentHash,
      isExistingLinkUpdate,
    };

    const command = registry.get(target.commandName);
    if (!command) {
      return quarantine(
        'VALIDATION_REFUSED',
        { ok: false, status: 400, command: target.commandName, code: 'UNKNOWN_COMMAND', message: `Unknown target command: ${target.commandName}` },
        retryTarget,
        { command: target.commandName, externalId: params.externalId },
      );
    }

    const opTuple = [
      params.workspaceId.trim(),
      params.connectionId.trim(),
      params.entityType,
      params.externalId.trim(),
      params.externalVersion ?? '',
      contentHash,
      String(existingLink ? (existingLink.syncRevision ?? 1) : 0),
    ].join('\u001f');
    const opId = `intop_${crypto.createHash('sha256').update(opTuple, 'utf8').digest('hex').slice(0, 40)}`;

    const outcome = await runRegisteredCommand(
      syntheticReq(params.actorUser, opId, target.input),
      { definition: command, workspaceId: params.workspaceId, input: target.input },
      { getDb: () => params.db, ...params.runnerDependencies },
    );

    if (!outcome.ok) {
      return quarantine(
        classifyRefusalReasonCode(outcome.code, outcome.message),
        outcome,
        retryTarget,
        { externalId: params.externalId, entityType: params.entityType, errorCode: outcome.code },
      );
    }

    const internalId = extractInternalId(params.entityType, outcome.data, existingLink?.internalId);
    if (!internalId) throw new Error(`Command ${target.commandName} committed without returning an identifiable record ID`);

    const claimed = await params.db.runTransaction(tx =>
      claimExternalEntityLinkInTx(params.db, tx, {
        ...entityKey,
        proposedInternalId: internalId,
        externalVersion: params.externalVersion ?? null,
        contentHash,
        now: nowFn(),
      }),
    );

    // Resolve by full entity scope instead of listing the 50 newest open exceptions on the connection.
    await resolveOpenExceptionsForEntity(target.commandName, claimed.link.internalId);

    return {
      status: claimed.status === 'claimed_new' ? 'imported' : 'updated',
      internalId: claimed.link.internalId,
      link: claimed.link,
      data: outcome.data,
    };
  });
}
