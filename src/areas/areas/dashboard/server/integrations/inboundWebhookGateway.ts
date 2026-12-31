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
const INBOX_LEASE_MS = 5 * 60 * 1000;
const INVALID_CONN = { httpStatus: 401 as const, body: { error: 'Invalid webhook signature or connection' } };
const STRIPE_SETTLEMENT_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed']);

/** A late signed checkout result (paid, or a bank payment that failed) for an invoice session still counts after its Stripe account was disconnected. */
function isDisconnectedStripeSettlement(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const event = payload as { type?: unknown; data?: { object?: { metadata?: { invoiceId?: unknown } } } };
  if (typeof event.type !== 'string' || !STRIPE_SETTLEMENT_EVENTS.has(event.type)) return false;
  const invoiceId = event.data?.object?.metadata?.invoiceId;
  return typeof invoiceId === 'string' && Boolean(invoiceId.trim());
}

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
  const prev = inboundProcessors.get(provider);
  inboundProcessors.set(provider, processor);
  return () => {
    if (inboundProcessors.get(provider) === processor) {
      if (prev) inboundProcessors.set(provider, prev);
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
  const tuple = [key.workspaceId.trim(), key.provider, key.connectionId.trim(), key.externalEventId.trim()].join('\u001f');
  return `inbox_${crypto.createHash('sha256').update(tuple, 'utf8').digest('hex').slice(0, 40)}`;
}

export function signInboundWebhookPayload(secret: string, rawBody: Buffer | string, ts: number): string {
  const mac = crypto.createHmac('sha256', secret);
  mac.update(`${ts}.`, 'utf8');
  mac.update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8'));
  return `sha256=${mac.digest('hex')}`;
}

export function signShopifyWebhookPayload(secret: string, rawBody: Buffer | string): string {
  return crypto.createHmac('sha256', secret).update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8')).digest('base64');
}

function verifyBase64Hmac(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  const t = header?.trim() ?? '';
  if (!t || t.length > 128) return false;
  const cand = Buffer.from(t, 'base64');
  return cand.length === 32 && cand.toString('base64') === t && crypto.timingSafeEqual(cand, crypto.createHmac('sha256', secret).update(rawBody).digest());
}

function parseTsAndSigs(headers: Record<string, string | undefined>): { ts: number | null; sigs: string[] } {
  const stripe = headers['stripe-signature'];
  if (stripe) {
    let ts: number | null = null;
    const sigs: string[] = [];
    for (const part of stripe.split(',')) {
      const [k, v] = part.trim().split('=', 2);
      if (k === 't' && v && /^\d+$/.test(v)) ts = Number(v);
      if (k === 'v1' && v && /^[0-9a-fA-F]{64}$/.test(v)) sigs.push(v.toLowerCase());
    }
    if (ts !== null && sigs.length > 0) return { ts, sigs };
  }
  const rawTs = headers['x-webhook-timestamp'] ?? headers['x-ledgerflow-timestamp'];
  const ts = rawTs && /^\d+$/.test(rawTs.trim()) ? Number(rawTs.trim()) : null;
  const rawSig = headers['x-webhook-signature'] ?? headers['x-hub-signature-256'] ?? headers['x-ledgerflow-signature'];
  if (!rawSig) return { ts, sigs: [] };
  const cleaned = rawSig.trim().replace(/^sha256=/i, '');
  return { ts, sigs: /^[0-9a-fA-F]{64}$/.test(cleaned) ? [cleaned.toLowerCase()] : [] };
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
  const tol = input.toleranceSeconds ?? INBOUND_WEBHOOK_TOLERANCE_SECONDS;

  if (input.provider === 'shopify') {
    const trig = input.headers['x-shopify-triggered-at']?.trim();
    if (trig) {
      const ms = Date.parse(trig);
      if (!Number.isFinite(ms) || Math.abs(nowSec - Math.floor(ms / 1000)) > tol) return false;
    }
    return verifyBase64Hmac(input.secret, input.rawBody, input.headers['x-shopify-hmac-sha256']);
  }
  if (input.provider === 'xero' && input.headers['x-xero-signature']) {
    return verifyBase64Hmac(input.secret, input.rawBody, input.headers['x-xero-signature']);
  }
  if (input.provider === 'quickbooks' && input.headers['intuit-signature']) {
    return verifyBase64Hmac(input.secret, input.rawBody, input.headers['intuit-signature']);
  }

  const { ts, sigs } = parseTsAndSigs(input.headers);
  if (ts === null || sigs.length === 0 || Math.abs(nowSec - ts) > tol) return false;

  const exp = Buffer.from(signInboundWebhookPayload(input.secret, input.rawBody, ts).slice(7), 'hex');
  let matched = false;
  for (const hex of sigs) {
    const buf = Buffer.from(hex, 'hex');
    if (buf.length === exp.length && crypto.timingSafeEqual(buf, exp)) matched = true;
  }
  return matched;
}

async function hasLiveInboxTable(db: Firestore): Promise<boolean> {
  return (
    !db.sandboxId &&
    typeof (db as unknown as { pool?: { query?: unknown } }).pool?.query === 'function' &&
    (db as unknown as { poolInstance?: unknown }).poolInstance !== null &&
    (await db.tables()).has('integrationInboxEvents')
  );
}

type ClaimOutcome =
  | { kind: 'claimed'; record: IntegrationInboxEventRecord }
  | { kind: 'already_processed'; record: IntegrationInboxEventRecord }
  | { kind: 'in_flight'; record: IntegrationInboxEventRecord };

async function claimInboxEvent(
  db: Firestore,
  seed: Omit<IntegrationInboxEventRecord, 'status' | 'attempts' | 'leaseToken' | 'processingStartedAt' | 'processedAt' | 'lastError' | 'updatedAt'>,
  now: Date,
): Promise<ClaimOutcome> {
  const nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - INBOX_LEASE_MS).toISOString();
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

  if (await hasLiveInboxTable(db)) {
    const ins = await db.pool.query<{ data: string }>(
      `insert into ${db.tableSource('integrationInboxEvents')} (id, data, created_at, updated_at) values ($1, $2::jsonb, now(), now()) on conflict do nothing returning data::text as data`,
      [seed.id, JSON.stringify(initial)],
    );
    if (ins.rows.length > 0) return { kind: 'claimed', record: JSON.parse(ins.rows[0].data) as IntegrationInboxEventRecord };

    const rec = await db.pool.query<{ data: string }>(
      `update ${db.tableSource('integrationInboxEvents')}
          set data = data || jsonb_build_object('status', 'processing', 'attempts', coalesce((data->>'attempts')::int, 0) + 1, 'leaseToken', $2::text, 'processingStartedAt', $3::text, 'updatedAt', $3::text),
              updated_at = now()
        where id = $1 and (data->>'status' = 'failed' or (data->>'status' = 'processing' and coalesce(data->>'processingStartedAt', '') <= $4))
        returning data::text as data`,
      [seed.id, leaseToken, nowIso, cutoffIso],
    );
    if (rec.rows.length > 0) return { kind: 'claimed', record: JSON.parse(rec.rows[0].data) as IntegrationInboxEventRecord };

    const cur = ((await db.collection('integrationInboxEvents').doc(seed.id).get()).data() as IntegrationInboxEventRecord | undefined) ?? initial;
    return { kind: cur.status === 'processed' ? 'already_processed' : 'in_flight', record: cur };
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('integrationInboxEvents').doc(seed.id);
    const cur = (await tx.get(ref)).data() as IntegrationInboxEventRecord | undefined;
    if (!cur) {
      tx.set(ref, initial);
      return { kind: 'claimed', record: initial };
    }
    if (cur.status === 'processed') return { kind: 'already_processed', record: cur };
    if (cur.status === 'processing' && cur.processingStartedAt && cur.processingStartedAt > cutoffIso) {
      return { kind: 'in_flight', record: cur };
    }
    const next: IntegrationInboxEventRecord = { ...cur, status: 'processing', attempts: cur.attempts + 1, leaseToken, processingStartedAt: nowIso, updatedAt: nowIso };
    tx.set(ref, next);
    return { kind: 'claimed', record: next };
  });
}

async function finalizeInboxEvent(db: Firestore, id: string, token: string, finalRec: IntegrationInboxEventRecord): Promise<boolean> {
  if (await hasLiveInboxTable(db)) {
    const { rows } = await db.pool.query<{ id: string }>(
      `update ${db.tableSource('integrationInboxEvents')} set data = $3::jsonb, updated_at = now() where id = $1 and data->>'status' = 'processing' and data->>'leaseToken' = $2 returning id`,
      [id, token, JSON.stringify(finalRec)],
    );
    return rows.length > 0;
  }
  return db.runTransaction(async tx => {
    const ref = db.collection('integrationInboxEvents').doc(id);
    const cur = (await tx.get(ref)).data() as IntegrationInboxEventRecord | undefined;
    if (!cur || cur.status !== 'processing' || cur.leaseToken !== token) return false;
    tx.set(ref, finalRec);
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

export async function handleInboundProviderWebhook(input: HandleInboundWebhookInput): Promise<HandleInboundWebhookResult> {
  if (input.db.sandboxId) throw new Error('handleInboundProviderWebhook requires the live database');
  const providerRaw = input.provider.trim().toLowerCase();
  const connectionId = input.connectionId.trim();
  if (!isSupportedWebhookProvider(providerRaw)) return INVALID_CONN;
  // Stripe has one Connect endpoint, chosen by the signed account and never by a caller-selected connection. Its
  // older per-connection addresses are removed (#1513 LB-04, owner's decision 22 Dec): no customer had connected one.
  // Other providers require both a connection ID and that connection's own valid signature.
  const platformSecret = providerRaw === 'stripe' ? process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim() : undefined;
  if (providerRaw === 'stripe' && !platformSecret) return { httpStatus: 503, body: { error: 'Stripe notices are not configured; safe to retry' } };
  if (!platformSecret && !connectionId) return INVALID_CONN;

  const nowFn = input.now ?? (() => new Date());
  let connection: PublicIntegrationConnection;
  let secret: string | undefined;
  if (platformSecret) {
    // Authenticate the raw body before using its account ID for any database lookup.
    secret = platformSecret;
    if (!secret || !verifyInboundWebhookSignature({ provider: providerRaw, secret, rawBody: input.rawBody, headers: input.headers, now: nowFn() })) {
      return INVALID_CONN;
    }
    let decoded: unknown;
    try { decoded = JSON.parse(input.rawBody.toString('utf8')) as unknown; }
    catch { return { httpStatus: 400, body: { error: 'Malformed JSON webhook body' } }; }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      return { httpStatus: 400, body: { error: 'Webhook body must be a JSON object' } };
    }
    const account = (decoded as Record<string, unknown>).account;
    if (typeof account !== 'string' || !account.trim()) return INVALID_CONN;
    const matches = await input.db.collection('integrationConnections')
      .where('provider', '==', 'stripe')
      .where('externalAccountId', '==', account)
      .limit(2).get();
    // Ambiguous account mappings must never select an arbitrary workspace.
    if (matches.docs.length !== 1) return INVALID_CONN;
    const doc = matches.docs[0];
    const rawConn = doc.data() as IntegrationConnectionRecord;
    const withoutCredentials = rawConn.status === 'disconnected' || !rawConn.credentialsEncrypted;
    if (withoutCredentials) {
      // Narrow path: only a signed checkout success for an existing invoice session, never a sync or account event.
      if (!isDisconnectedStripeSettlement(decoded)) return INVALID_CONN;
      const { credentialsEncrypted: _credentialsEncrypted, ...settlementConnection } = rawConn;
      void _credentialsEncrypted;
      connection = settlementConnection;
    } else {
      try {
        const dec = await getIntegrationCredentials(input.db, rawConn.workspaceId, doc.id);
        connection = dec.connection;
        if (connection.provider !== 'stripe' || connection.externalAccountId !== account || connection.status === 'disconnected') return INVALID_CONN;
      } catch {
        return INVALID_CONN;
      }
    }
  } else {
    const rawConn = (await input.db.collection('integrationConnections').doc(connectionId).get()).data() as IntegrationConnectionRecord | undefined;
    if (!rawConn || rawConn.provider !== providerRaw || rawConn.status === 'disconnected' || !rawConn.credentialsEncrypted) return INVALID_CONN;
    try {
      const dec = await getIntegrationCredentials(input.db, rawConn.workspaceId, connectionId);
      connection = dec.connection;
      secret = dec.credentials.webhookSecret;
    } catch {
      return INVALID_CONN;
    }
    if (!secret || !verifyInboundWebhookSignature({ provider: providerRaw, secret, rawBody: input.rawBody, headers: input.headers, now: nowFn() })) return INVALID_CONN;
  }

  let payload: Record<string, unknown>;
  try {
    const dec = JSON.parse(input.rawBody.toString('utf8')) as unknown;
    if (!dec || typeof dec !== 'object' || Array.isArray(dec)) return { httpStatus: 400, body: { error: 'Webhook body must be a JSON object' } };
    payload = dec as Record<string, unknown>;
  } catch {
    return { httpStatus: 400, body: { error: 'Malformed JSON webhook body' } };
  }

  const processor = inboundProcessors.get(providerRaw);
  if (!processor) return { httpStatus: 503, body: { error: 'Inbound webhook processor unavailable for provider; safe to retry' } };

  const payloadHash = crypto.createHash('sha256').update(input.rawBody).digest('hex');
  // #1316 L2: the dedupe key comes only from what the signature covers. Every scheme above signs the body (and the
  // timestamp), never `x-shopify-webhook-id` / `x-webhook-id` / `x-event-id`, so a captured, validly signed body
  // replayed with a fresh header id used to get a new inbox row and run again. Now: the body's own event id when it has
  // one (not for Shopify, whose `id` is the order or product, not the delivery), otherwise the hash of the signed body,
  // so the same body is the same event whatever the headers say. Shopify sends one order body under several topics
  // (orders/paid, orders/updated), so its key also carries the topic: a replay can at most reach each topic once.
  const topic = input.headers['x-shopify-topic'];
  const eventType =
    (providerRaw === 'shopify' && typeof topic === 'string' && topic.trim()) ||
    (typeof payload.type === 'string' && payload.type.trim()) ||
    (typeof payload.event === 'string' && payload.event.trim()) ||
    'webhook.received';
  const pId = typeof payload.id === 'string' ? payload.id.trim() : typeof payload.id === 'number' ? String(payload.id) : '';
  const externalEventId =
    (providerRaw !== 'shopify' && pId) ||
    (typeof payload.eventId === 'string' && payload.eventId.trim()) ||
    (providerRaw === 'shopify'
      ? `sha256_${crypto.createHash('sha256').update(`${eventType}\n`).update(input.rawBody).digest('hex')}`
      : `sha256_${payloadHash}`);

  const inboxId = integrationInboxEventDocId({
    workspaceId: connection.workspaceId,
    provider: providerRaw,
    connectionId: connection.id,
    externalEventId,
  });

  const claimDate = nowFn();
  const claimed = await claimInboxEvent(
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

  if (claimed.kind === 'already_processed') return { httpStatus: 200, body: { ok: true, inboxEventId: inboxId, deduplicated: true } };
  if (claimed.kind === 'in_flight') {
    return { httpStatus: 409, body: { error: 'Webhook delivery is currently in flight; retry shortly', inboxEventId: inboxId, inFlight: true } };
  }

  const token = claimed.record.leaseToken!;
  try {
    await processor({ db: input.db, connection, provider: providerRaw, externalEventId, eventType, payload, rawBody: input.rawBody });
    const doneIso = nowFn().toISOString();
    await finalizeInboxEvent(input.db, inboxId, token, {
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
    const lastError = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
    await finalizeInboxEvent(input.db, inboxId, token, {
      ...claimed.record,
      status: 'failed',
      leaseToken: null,
      processingStartedAt: null,
      lastError,
      updatedAt: doneIso,
    });
    return { httpStatus: 500, body: { error: 'Webhook processing failed; safe to retry' } };
  }
}
