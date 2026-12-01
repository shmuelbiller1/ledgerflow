import crypto from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import type { Firestore } from '../db/firestore';
import {
  getIntegrationCredentials,
  INTEGRATION_PROVIDERS,
  type IntegrationConnectionRecord,
  type IntegrationProvider,
  type PublicIntegrationConnection,
} from './connectionVault';

export const INBOUND_WEBHOOK_TOLERANCE_SECONDS = 300;
const INBOX_PROCESSING_LEASE_MS = 5 * 60 * 1000;

export type IntegrationInboxStatus = 'processing' | 'processed' | 'failed';

export interface IntegrationInboxEventRecord {
  id: string;
  workspaceId: string;
  provider: IntegrationProvider;
  connectionId: string;
  externalEventId: string;
  eventType: string;
  payloadHash: string;
  status: IntegrationInboxStatus;
  attempts: number;
  leaseToken: string | null;
  processingStartedAt: string | null;
  processedAt: string | null;
  lastError: string | null;
  receivedAt: string;
  updatedAt: string;
}

export interface InboundWebhookContext {
  db: Firestore;
  connection: PublicIntegrationConnection;
  provider: IntegrationProvider;
  externalEventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  rawBody: Buffer;
}

export type InboundWebhookProcessor = (ctx: InboundWebhookContext) => Promise<void>;

const inboundProcessors = new Map<IntegrationProvider, InboundWebhookProcessor>();

export function registerInboundWebhookProcessor(
  provider: IntegrationProvider,
  processor: InboundWebhookProcessor,
): () => void {
  const previous = inboundProcessors.get(provider);
  inboundProcessors.set(provider, processor);
  return () => {
    if (inboundProcessors.get(provider) === processor) {
      if (previous) inboundProcessors.set(provider, previous);
      else inboundProcessors.delete(provider);
    }
  };
}

export function hasInboundWebhookProcessor(provider: IntegrationProvider): boolean {
  return typeof inboundProcessors.get(provider) === 'function';
}

export function isSupportedWebhookProvider(value: string): value is IntegrationProvider {
  return (INTEGRATION_PROVIDERS as readonly string[]).includes(value);
}

export function integrationInboxEventDocId(key: {
  workspaceId: string;
  provider: IntegrationProvider;
  connectionId: string;
  externalEventId: string;
}): string {
  const tuple = [
    key.workspaceId.trim(),
    key.provider,
    key.connectionId.trim(),
    key.externalEventId.trim(),
  ].join('\u001f');
  const digest = crypto.createHash('sha256').update(tuple, 'utf8').digest('hex').slice(0, 40);
  return `inbox_${digest}`;
}

export function signInboundWebhookPayload(
  secret: string,
  rawBody: Buffer | string,
  timestampSeconds: number,
): string {
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const mac = crypto.createHmac('sha256', secret);
  mac.update(`${timestampSeconds}.`, 'utf8');
  mac.update(bodyBuf);
  return `sha256=${mac.digest('hex')}`;
}

export function signShopifyWebhookPayload(
  secret: string,
  rawBody: Buffer | string,
): string {
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  return crypto.createHmac('sha256', secret).update(bodyBuf).digest('base64');
}

function verifyBase64RawBodyHmac(secret: string, rawBody: Buffer, headerValue: string | undefined): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (!trimmed || trimmed.length > 128) return false;
  const candidateBuf = Buffer.from(trimmed, 'base64');
  if (candidateBuf.length !== 32 || candidateBuf.toString('base64') !== trimmed) return false;
  const expectedBuf = crypto.createHmac('sha256', secret).update(rawBody).digest();
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

function parseTimestampAndSignatures(headers: Record<string, string | undefined>): {
  timestampSeconds: number | null;
  candidateHexSignatures: string[];
} {
  const stripeHeader = headers['stripe-signature'];
  if (stripeHeader) {
    let ts: number | null = null;
    const v1s: string[] = [];
    for (const part of stripeHeader.split(',')) {
      const [k, v] = part.trim().split('=', 2);
      if (k === 't' && v && /^\d+$/.test(v)) ts = Number(v);
      if (k === 'v1' && v && /^[0-9a-fA-F]{64}$/.test(v)) v1s.push(v.toLowerCase());
    }
    if (ts !== null && v1s.length > 0) {
      return { timestampSeconds: ts, candidateHexSignatures: v1s };
    }
  }

  const rawTs = headers['x-webhook-timestamp'] ?? headers['x-ledgerflow-timestamp'];
  const timestampSeconds = rawTs && /^\d+$/.test(rawTs.trim()) ? Number(rawTs.trim()) : null;
  const rawSig = headers['x-webhook-signature'] ?? headers['x-hub-signature-256'] ?? headers['x-ledgerflow-signature'];
  if (!rawSig) return { timestampSeconds, candidateHexSignatures: [] };

  const cleaned = rawSig.trim().replace(/^sha256=/i, '');
  const candidateHexSignatures = /^[0-9a-fA-F]{64}$/.test(cleaned) ? [cleaned.toLowerCase()] : [];
  return { timestampSeconds, candidateHexSignatures };
}

export function verifyInboundWebhookSignature(input: {
  provider?: IntegrationProvider;
  secret: string;
  rawBody: Buffer;
  headers: Record<string, string | undefined>;
  now?: Date;
  toleranceSeconds?: number;
}): boolean {
  if (!input.secret) return false;
  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const tolerance = input.toleranceSeconds ?? INBOUND_WEBHOOK_TOLERANCE_SECONDS;

  if (input.provider === 'shopify') {
    const triggeredAt = input.headers['x-shopify-triggered-at'];
    if (typeof triggeredAt === 'string' && triggeredAt.trim()) {
      const parsedMs = Date.parse(triggeredAt.trim());
      if (!Number.isFinite(parsedMs)) return false;
      if (Math.abs(nowSec - Math.floor(parsedMs / 1000)) > tolerance) return false;
    }
    return verifyBase64RawBodyHmac(input.secret, input.rawBody, input.headers['x-shopify-hmac-sha256']);
  }

  if (input.provider === 'xero' && input.headers['x-xero-signature']) {
    return verifyBase64RawBodyHmac(input.secret, input.rawBody, input.headers['x-xero-signature']);
  }

  if (input.provider === 'quickbooks' && input.headers['intuit-signature']) {
    return verifyBase64RawBodyHmac(input.secret, input.rawBody, input.headers['intuit-signature']);
  }

  const { timestampSeconds, candidateHexSignatures } = parseTimestampAndSignatures(input.headers);
  if (timestampSeconds === null || candidateHexSignatures.length === 0) return false;
  if (Math.abs(nowSec - timestampSeconds) > tolerance) return false;

  const expectedHex = signInboundWebhookPayload(input.secret, input.rawBody, timestampSeconds).slice('sha256='.length);
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  let matched = false;
  for (const candidateHex of candidateHexSignatures) {
    const candidateBuf = Buffer.from(candidateHex, 'hex');
    if (candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
      matched = true;
    }
  }
  return matched;
}

function isLivePostgresInboxDb(db: Firestore): boolean {
  return !db.sandboxId && typeof (db as unknown as { pool?: { query?: unknown } }).pool?.query === 'function';
}

type ClaimInboxOutcome =
  | { kind: 'claimed'; record: IntegrationInboxEventRecord }
  | { kind: 'already_processed'; record: IntegrationInboxEventRecord }
  | { kind: 'in_flight'; record: IntegrationInboxEventRecord };

async function claimInboxEventAtomically(
  db: Firestore,
  seed: Omit<IntegrationInboxEventRecord, 'status' | 'attempts' | 'leaseToken' | 'processingStartedAt' | 'processedAt' | 'lastError' | 'updatedAt'>,
  now: Date,
): Promise<ClaimInboxOutcome> {
  const nowIso = now.toISOString();
  const staleCutoffIso = new Date(now.getTime() - INBOX_PROCESSING_LEASE_MS).toISOString();
  const leaseToken = `inblease_${crypto.randomUUID().replace(/-/g, '')}`;

  const initial: IntegrationInboxEventRecord = {
    ...seed,
    status: 'processing',
    attempts: 1,
    leaseToken,
    processingStartedAt: nowIso,
    processedAt: null,
    lastError: null,
    updatedAt: nowIso,
  };

  if (isLivePostgresInboxDb(db)) {
    const existingTables = await db.tables();
    if (existingTables.has('integrationInboxEvents') && (db as unknown as { poolInstance?: unknown }).poolInstance !== null) {
      // No conflict target: a concurrent duplicate can collide on the primary key or on
      // integrationInboxEvents_canonical_uniq first; `on conflict (id)` let the second raise 23505 (#1087).
      const inserted = await db.pool.query<{ data: string }>(
        `insert into ${db.tableSource('integrationInboxEvents')} (id, data, created_at, updated_at)
         values ($1, $2::jsonb, now(), now())
         on conflict do nothing
         returning data::text as data`,
        [seed.id, JSON.stringify(initial)],
      );
      if (inserted.rows.length > 0) {
        return { kind: 'claimed', record: JSON.parse(inserted.rows[0].data) as IntegrationInboxEventRecord };
      }

      const reclaimed = await db.pool.query<{ data: string }>(
        `update ${db.tableSource('integrationInboxEvents')}
            set data = data || jsonb_build_object(
                  'status', 'processing',
                  'attempts', coalesce((data->>'attempts')::int, 0) + 1,
                  'leaseToken', $2::text,
                  'processingStartedAt', $3::text,
                  'updatedAt', $3::text
                ),
                updated_at = now()
          where id = $1
            and (
              data->>'status' = 'failed'
              or (data->>'status' = 'processing' and coalesce(data->>'processingStartedAt', '') <= $4)
            )
          returning data::text as data`,
        [seed.id, leaseToken, nowIso, staleCutoffIso],
      );
      if (reclaimed.rows.length > 0) {
        return { kind: 'claimed', record: JSON.parse(reclaimed.rows[0].data) as IntegrationInboxEventRecord };
      }

      const currentSnap = await db.collection('integrationInboxEvents').doc(seed.id).get();
      const current = (currentSnap.data() as IntegrationInboxEventRecord | undefined) ?? initial;
      return current.status === 'processed'
        ? { kind: 'already_processed', record: current }
        : { kind: 'in_flight', record: current };
    }
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('integrationInboxEvents').doc(seed.id);
    const snap = await tx.get(ref);
    const existing = snap.data() as IntegrationInboxEventRecord | undefined;
    if (!existing) {
      tx.set(ref, initial);
      return { kind: 'claimed', record: initial };
    }
    if (existing.status === 'processed') {
      return { kind: 'already_processed', record: existing };
    }
    const stale = !existing.processingStartedAt || existing.processingStartedAt <= staleCutoffIso;
    if (existing.status === 'processing' && !stale) {
      return { kind: 'in_flight', record: existing };
    }
    const next: IntegrationInboxEventRecord = {
      ...existing,
      status: 'processing',
      attempts: existing.attempts + 1,
      leaseToken,
      processingStartedAt: nowIso,
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    return { kind: 'claimed', record: next };
  });
}

async function finalizeInboxEventAtomically(
  db: Firestore,
  eventId: string,
  leaseToken: string,
  finalRecord: IntegrationInboxEventRecord,
): Promise<boolean> {
  if (isLivePostgresInboxDb(db)) {
    const existingTables = await db.tables();
    if (existingTables.has('integrationInboxEvents') && (db as unknown as { poolInstance?: unknown }).poolInstance !== null) {
      const { rows } = await db.pool.query<{ id: string }>(
        `update ${db.tableSource('integrationInboxEvents')}
            set data = $3::jsonb,
                updated_at = now()
          where id = $1
            and data->>'status' = 'processing'
            and data->>'leaseToken' = $2
          returning id`,
        [eventId, leaseToken, JSON.stringify(finalRecord)],
      );
      return rows.length > 0;
    }
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('integrationInboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const current = snap.data() as IntegrationInboxEventRecord | undefined;
    if (!current || current.status !== 'processing' || current.leaseToken !== leaseToken) {
      return false;
    }
    tx.set(ref, finalRecord);
    return true;
  });
}

export interface HandleInboundWebhookInput {
  db: Firestore;
  provider: string;
  connectionId: string;
  rawBody: Buffer;
  headers: Record<string, string | undefined>;
  now?: () => Date;
}

export type HandleInboundWebhookResult =
  | { httpStatus: 200; body: { ok: true; inboxEventId: string; deduplicated: boolean } }
  | { httpStatus: 409; body: { error: string; inboxEventId: string; inFlight: true } }
  | { httpStatus: 400 | 401 | 500 | 503; body: { error: string } };

/**
 * Verifies raw-body HMAC + replay window for an inbound provider webhook, durably deduplicates
 * the event in `integrationInboxEvents` under a fenced lease token, and dispatches the registered
 * provider processor (#1073 §3 INT-1).
 */
export async function handleInboundProviderWebhook(
  input: HandleInboundWebhookInput,
): Promise<HandleInboundWebhookResult> {
  if (input.db.sandboxId) {
    throw new Error('handleInboundProviderWebhook requires the live database');
  }
  const providerRaw = input.provider.trim().toLowerCase();
  const connectionId = input.connectionId.trim();
  if (!isSupportedWebhookProvider(providerRaw) || !connectionId) {
    return { httpStatus: 401, body: { error: 'Invalid webhook signature or connection' } };
  }

  const connSnap = await input.db.collection('integrationConnections').doc(connectionId).get();
  const rawConn = connSnap.data() as IntegrationConnectionRecord | undefined;
  if (!rawConn || rawConn.provider !== providerRaw || rawConn.status === 'disconnected' || !rawConn.credentialsEncrypted) {
    return { httpStatus: 401, body: { error: 'Invalid webhook signature or connection' } };
  }

  let connection: PublicIntegrationConnection;
  let webhookSecret: string | undefined;
  try {
    const decrypted = await getIntegrationCredentials(input.db, rawConn.workspaceId, connectionId);
    connection = decrypted.connection;
    webhookSecret = decrypted.credentials.webhookSecret;
  } catch {
    return { httpStatus: 401, body: { error: 'Invalid webhook signature or connection' } };
  }

  const nowFn = input.now ?? (() => new Date());
  const verified = webhookSecret
    ? verifyInboundWebhookSignature({
        provider: providerRaw,
        secret: webhookSecret,
        rawBody: input.rawBody,
        headers: input.headers,
        now: nowFn(),
      })
    : false;
  if (!verified) {
    return { httpStatus: 401, body: { error: 'Invalid webhook signature or connection' } };
  }

  let parsedPayload: Record<string, unknown>;
  try {
    const decoded = JSON.parse(input.rawBody.toString('utf8')) as unknown;
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      return { httpStatus: 400, body: { error: 'Webhook body must be a JSON object' } };
    }
    parsedPayload = decoded as Record<string, unknown>;
  } catch {
    return { httpStatus: 400, body: { error: 'Malformed JSON webhook body' } };
  }

  const processor = inboundProcessors.get(providerRaw);
  if (!processor) {
    return {
      httpStatus: 503,
      body: { error: 'Inbound webhook processor unavailable for provider; safe to retry' },
    };
  }

  const payloadHash = crypto.createHash('sha256').update(input.rawBody).digest('hex');
  const headerEventId = input.headers['x-shopify-webhook-id'] ?? input.headers['x-webhook-id'] ?? input.headers['x-event-id'];
  const payloadId = typeof parsedPayload.id === 'string'
    ? parsedPayload.id.trim()
    : typeof parsedPayload.id === 'number' && providerRaw !== 'shopify'
      ? String(parsedPayload.id)
      : '';
  const externalEventId = (
    (typeof headerEventId === 'string' && headerEventId.trim())
    || (providerRaw !== 'shopify' && payloadId)
    || (typeof parsedPayload.eventId === 'string' && parsedPayload.eventId.trim())
    || `sha256_${payloadHash}`
  );
  const shopifyTopic = input.headers['x-shopify-topic'];
  const eventType = (
    (providerRaw === 'shopify' && typeof shopifyTopic === 'string' && shopifyTopic.trim())
    || (typeof parsedPayload.type === 'string' && parsedPayload.type.trim())
    || (typeof parsedPayload.event === 'string' && parsedPayload.event.trim())
    || 'webhook.received'
  );

  const inboxId = integrationInboxEventDocId({
    workspaceId: connection.workspaceId,
    provider: providerRaw,
    connectionId: connection.id,
    externalEventId,
  });

  const claimDate = nowFn();
  const claimed = await claimInboxEventAtomically(
    input.db,
    {
      id: inboxId,
      workspaceId: connection.workspaceId,
      provider: providerRaw,
      connectionId: connection.id,
      externalEventId,
      eventType,
      payloadHash,
      receivedAt: claimDate.toISOString(),
    },
    claimDate,
  );

  if (claimed.kind === 'already_processed') {
    return { httpStatus: 200, body: { ok: true, inboxEventId: inboxId, deduplicated: true } };
  }
  if (claimed.kind === 'in_flight') {
    return {
      httpStatus: 409,
      body: {
        error: 'Webhook delivery is currently in flight; retry shortly',
        inboxEventId: inboxId,
        inFlight: true,
      },
    };
  }

  const leaseToken = claimed.record.leaseToken!;

  try {
    await processor({
      db: input.db,
      connection,
      provider: providerRaw,
      externalEventId,
      eventType,
      payload: parsedPayload,
      rawBody: input.rawBody,
    });
    const doneIso = nowFn().toISOString();
    await finalizeInboxEventAtomically(input.db, inboxId, leaseToken, {
      ...claimed.record,
      status: 'processed',
      leaseToken: null,
      processingStartedAt: null,
      processedAt: doneIso,
      lastError: null,
      updatedAt: doneIso,
    });
    return { httpStatus: 200, body: { ok: true, inboxEventId: inboxId, deduplicated: false } };
  } catch (err) {
    const doneIso = nowFn().toISOString();
    const safeErr = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
    await finalizeInboxEventAtomically(input.db, inboxId, leaseToken, {
      ...claimed.record,
      status: 'failed',
      leaseToken: null,
      processingStartedAt: null,
      lastError: safeErr,
      updatedAt: doneIso,
    });
    return { httpStatus: 500, body: { error: 'Webhook processing failed; safe to retry' } };
  }
}
