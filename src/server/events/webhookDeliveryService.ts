import crypto from 'node:crypto';
import { z } from 'zod';
import { BRAND } from '../../config/brand';
import { SecurityService } from '../../services/securityService';
import type { Firestore } from '../db/firestore';
import {
  readBoundedResponseText,
  resolveSafeTarget,
  safeFetch,
  type HostResolver,
  type SafeFetchOptions,
} from '../utils/safeFetch';
import { DOMAIN_EVENT_TYPES, type DomainEventEnvelope, type DomainEventType } from './domainEvents';

export const WebhookEventFilterSchema = z.union([z.literal('*'), z.enum(DOMAIN_EVENT_TYPES)]);
export type WebhookEventFilter = z.infer<typeof WebhookEventFilterSchema>;

export interface WebhookSubscriptionRecord {
  id: string;
  workspaceId: string;
  url: string;
  description: string;
  events: WebhookEventFilter[];
  enabled: boolean;
  signingSecretEncrypted: string;
  secretLastFour: string;
  consecutiveFailures: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastDeliveredAt?: string | null;
  lastFailureReason?: string | null;
}

export type PublicWebhookSubscription = Omit<WebhookSubscriptionRecord, 'signingSecretEncrypted'>;

export interface WebhookDeliveryRecord {
  id: string;
  workspaceId: string;
  subscriptionId: string;
  eventId: string;
  eventType: DomainEventType;
  url: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: number;
  httpStatus: number | null;
  durationMs: number | null;
  responseSnippet: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt?: string | null;
}

export interface WebhookDeliveryDependencies {
  fetchImpl?: (url: string, options: SafeFetchOptions) => Promise<Response>;
  resolver?: HostResolver;
  now?: () => Date;
  timeoutMs?: number;
  bodyTimeoutMs?: number;
  maxResponseBytes?: number;
}

const DEFAULT_SIGNATURE_TOLERANCE_SEC = 300;
const AUTO_DISABLE_CONSECUTIVE_FAILURES = 25;

export function generateWebhookSigningSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString('hex')}`;
}

function generateSigningSecret(): string {
  return generateWebhookSigningSecret();
}

function redactSubscription(record: WebhookSubscriptionRecord): PublicWebhookSubscription {
  const { signingSecretEncrypted: _secret, ...rest } = record;
  return rest;
}

/**
 * Computes the `X-LedgerFlow-Signature` header (`t=<unixSec>,v1=<hexHmac>`) over `${timestampSec}.${rawBody}`.
 */
export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string {
  const signedContent = `${timestampSec}.${rawBody}`;
  const digest = crypto.createHmac('sha256', secret).update(signedContent, 'utf8').digest('hex');
  return `t=${timestampSec},v1=${digest}`;
}

/**
 * Constant-time verification helper for consumers and tests verifying `X-LedgerFlow-Signature`.
 */
export function verifyWebhookSignature(
  secret: string,
  signatureHeader: string,
  rawBody: string,
  options: { nowSec?: number; toleranceSec?: number } = {},
): boolean {
  const parts = new Map<string, string>();
  for (const piece of signatureHeader.split(',')) {
    const eq = piece.indexOf('=');
    if (eq > 0) parts.set(piece.slice(0, eq).trim(), piece.slice(eq + 1).trim());
  }
  const tRaw = parts.get('t');
  const v1 = parts.get('v1');
  if (!tRaw || !v1 || !/^\d+$/.test(tRaw) || !/^[0-9a-f]{64}$/i.test(v1)) return false;

  const timestampSec = Number.parseInt(tRaw, 10);
  const toleranceSec = options.toleranceSec ?? DEFAULT_SIGNATURE_TOLERANCE_SEC;
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestampSec) > toleranceSec) return false;

  const expectedHeader = signWebhookPayload(secret, timestampSec, rawBody);
  const expectedV1 = expectedHeader.split(',v1=')[1] ?? '';
  const a = Buffer.from(v1.toLowerCase(), 'utf8');
  const b = Buffer.from(expectedV1.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Validates that a webhook destination uses HTTPS (unless `allowHttpForTests` is set) and resolves
 * exclusively to public, non-reserved IP addresses (`resolveSafeTarget` SSRF protection).
 */
export async function validateWebhookTargetUrl(
  rawUrl: string,
  options: { resolver?: HostResolver; allowHttpForTests?: boolean } = {},
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw Object.assign(new Error('Invalid webhook URL'), { status: 400, code: 'INVALID_INPUT' });
  }
  if (parsed.protocol !== 'https:' && !(options.allowHttpForTests && parsed.protocol === 'http:')) {
    throw Object.assign(new Error('Webhook destination URL must use HTTPS'), { status: 400, code: 'HTTPS_REQUIRED' });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('Webhook destination URL must not embed credentials'), { status: 400, code: 'INVALID_INPUT' });
  }
  try {
    await resolveSafeTarget(parsed.toString(), undefined, options.resolver);
  } catch (err) {
    throw Object.assign(
      new Error(err instanceof Error ? err.message : 'Webhook destination failed SSRF validation'),
      { status: 400, code: 'UNSAFE_WEBHOOK_TARGET' },
    );
  }
  return parsed.toString();
}

export async function createWebhookSubscription(
  db: Firestore,
  input: {
    workspaceId: string;
    actorUid: string;
    url: string;
    description?: string;
    events: WebhookEventFilter[];
  },
  options: { resolver?: HostResolver; allowHttpForTests?: boolean; now?: () => Date } = {},
): Promise<{ subscription: PublicWebhookSubscription; signingSecret: string }> {
  if (!input.workspaceId.trim()) throw new Error('workspaceId is required');
  if (input.events.length === 0) throw new Error('At least one subscribed event pattern is required');
  const parsedEvents = z.array(WebhookEventFilterSchema).min(1).max(50).parse(input.events);
  const normalizedUrl = await validateWebhookTargetUrl(input.url, options);
  const signingSecret = generateSigningSecret();
  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const id = `whsub_${crypto.randomUUID().replace(/-/g, '')}`;

  const record: WebhookSubscriptionRecord = {
    id,
    workspaceId: input.workspaceId,
    url: normalizedUrl,
    description: (input.description ?? '').trim().slice(0, 240),
    events: [...new Set(parsedEvents)],
    enabled: true,
    signingSecretEncrypted: SecurityService.encryptSensitiveField(signingSecret),
    secretLastFour: signingSecret.slice(-4),
    consecutiveFailures: 0,
    createdBy: input.actorUid,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastDeliveredAt: null,
    lastFailureReason: null,
  };

  await db.runTransaction(async tx => {
    tx.set(db.collection('webhookSubscriptions').doc(id), record);
  });

  return { subscription: redactSubscription(record), signingSecret };
}

export async function rotateWebhookSecret(
  db: Firestore,
  workspaceId: string,
  subscriptionId: string,
  now: () => Date = () => new Date(),
): Promise<{ subscription: PublicWebhookSubscription; signingSecret: string }> {
  const signingSecret = generateSigningSecret();
  const nowIso = now().toISOString();
  const updated = await db.runTransaction(async tx => {
    const ref = db.collection('webhookSubscriptions').doc(subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== workspaceId) {
      throw Object.assign(new Error('Webhook subscription not found'), { status: 404, code: 'NOT_FOUND' });
    }
    const next: WebhookSubscriptionRecord = {
      ...current,
      signingSecretEncrypted: SecurityService.encryptSensitiveField(signingSecret),
      secretLastFour: signingSecret.slice(-4),
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    return next;
  });
  return { subscription: redactSubscription(updated), signingSecret };
}

export async function updateWebhookSubscription(
  db: Firestore,
  input: {
    workspaceId: string;
    subscriptionId: string;
    url?: string;
    description?: string;
    events?: WebhookEventFilter[];
    enabled?: boolean;
  },
  options: { resolver?: HostResolver; allowHttpForTests?: boolean; now?: () => Date } = {},
): Promise<PublicWebhookSubscription> {
  const normalizedUrl = input.url !== undefined
    ? await validateWebhookTargetUrl(input.url, options)
    : undefined;
  const parsedEvents = input.events !== undefined
    ? [...new Set(z.array(WebhookEventFilterSchema).min(1).max(50).parse(input.events))]
    : undefined;
  const nowIso = (options.now?.() ?? new Date()).toISOString();

  const updated = await db.runTransaction(async tx => {
    const ref = db.collection('webhookSubscriptions').doc(input.subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== input.workspaceId) {
      throw Object.assign(new Error('Webhook subscription not found'), { status: 404, code: 'NOT_FOUND' });
    }
    const nextEnabled = input.enabled !== undefined ? input.enabled : current.enabled;
    const next: WebhookSubscriptionRecord = {
      ...current,
      ...(normalizedUrl !== undefined ? { url: normalizedUrl } : {}),
      ...(input.description !== undefined ? { description: input.description.trim().slice(0, 240) } : {}),
      ...(parsedEvents !== undefined ? { events: parsedEvents } : {}),
      enabled: nextEnabled,
      ...(input.enabled === true ? { consecutiveFailures: 0, lastFailureReason: null } : {}),
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    return next;
  });

  return redactSubscription(updated);
}

export async function deleteWebhookSubscription(
  db: Firestore,
  workspaceId: string,
  subscriptionId: string,
): Promise<{ deletedId: string }> {
  await db.runTransaction(async tx => {
    const ref = db.collection('webhookSubscriptions').doc(subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== workspaceId) {
      throw Object.assign(new Error('Webhook subscription not found'), { status: 404, code: 'NOT_FOUND' });
    }
    tx.delete(ref);
  });
  return { deletedId: subscriptionId };
}

export async function revokeWebhookSubscription(
  db: Firestore,
  workspaceId: string,
  subscriptionId: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const nowIso = now().toISOString();
  await db.runTransaction(async tx => {
    const ref = db.collection('webhookSubscriptions').doc(subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== workspaceId) {
      throw Object.assign(new Error('Webhook subscription not found'), { status: 404, code: 'NOT_FOUND' });
    }
    tx.set(ref, { ...current, enabled: false, updatedAt: nowIso });
  });
}

export interface WebhookTestPingResult {
  deliveryId: string;
  delivered: boolean;
  httpStatus: number | null;
  durationMs: number;
  responseSnippet: string | null;
  error: string | null;
}

/**
 * Dispatches a signed synthetic test event to one subscription, recording a `webhookDeliveries`
 * diagnostic row and returning the HTTP status/latency without failing the command on non-2xx responses.
 */
export async function sendWebhookTestPing(
  db: Firestore,
  input: { workspaceId: string; subscriptionId: string; actorUid: string },
  deps: WebhookDeliveryDependencies = {},
): Promise<WebhookTestPingResult> {
  const subSnap = await db.collection('webhookSubscriptions').doc(input.subscriptionId).get();
  const sub = subSnap.data() as WebhookSubscriptionRecord | undefined;
  if (!sub || sub.workspaceId !== input.workspaceId) {
    throw Object.assign(new Error('Webhook subscription not found'), { status: 404, code: 'NOT_FOUND' });
  }

  const fetchFn = deps.fetchImpl ?? safeFetch;
  const nowFn = deps.now ?? (() => new Date());
  const startedDate = nowFn();
  const startedMs = startedDate.getTime();
  const eventId = `evt_ping_${crypto.randomUUID().replace(/-/g, '')}`;
  const deliveryId = `whd_${eventId}_${sub.id}`;
  const envelope: DomainEventEnvelope = {
    id: eventId,
    type: 'command.committed',
    version: 1,
    workspaceId: input.workspaceId,
    actorUid: input.actorUid,
    commandName: 'webhook.test',
    entityType: 'webhookSubscription',
    entityId: sub.id,
    occurredAt: startedDate.toISOString(),
    payload: { ping: true, subscriptionId: sub.id },
  };
  const rawBody = JSON.stringify(envelope);
  const timestampSec = Math.floor(startedMs / 1000);
  const plainSecret = SecurityService.decryptSensitiveField(sub.signingSecretEncrypted);
  const signature = signWebhookPayload(plainSecret, timestampSec, rawBody);

  let httpStatus: number | null = null;
  let responseSnippet: string | null = null;
  let errorText: string | null = null;
  let ok = false;

  try {
    const requestTimeoutMs = deps.timeoutMs ?? 10_000;
    const response = await fetchFn(sub.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': `${BRAND.name}-Webhooks/1.0`,
        'x-ledgerflow-event': envelope.type,
        'x-ledgerflow-delivery-id': deliveryId,
        'x-ledgerflow-timestamp': String(timestampSec),
        'x-ledgerflow-signature': signature,
      },
      body: rawBody,
      timeoutMs: requestTimeoutMs,
      resolver: deps.resolver,
    });
    httpStatus = response.status;
    const { text: bodyText } = await readBoundedResponseText(response, {
      maxBytes: deps.maxResponseBytes ?? 2048,
      timeoutMs: deps.bodyTimeoutMs ?? Math.min(requestTimeoutMs, 3_000),
    });
    responseSnippet = bodyText ? SecurityService.scrubPII(bodyText.slice(0, 500)) : null;
    ok = response.status >= 200 && response.status < 300;
    if (!ok) errorText = `HTTP ${response.status}`;
  } catch (err) {
    errorText = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
  }

  const finishedIso = nowFn().toISOString();
  const durationMs = Math.max(0, nowFn().getTime() - startedMs);

  await db.runTransaction(async tx => {
    tx.set(db.collection('webhookDeliveries').doc(deliveryId), {
      id: deliveryId,
      workspaceId: input.workspaceId,
      subscriptionId: sub.id,
      eventId,
      eventType: envelope.type,
      url: sub.url,
      status: ok ? 'succeeded' : 'failed',
      attempts: 1,
      httpStatus,
      durationMs,
      responseSnippet,
      lastError: errorText,
      createdAt: startedDate.toISOString(),
      updatedAt: finishedIso,
      deliveredAt: ok ? finishedIso : null,
    } satisfies WebhookDeliveryRecord);
  });

  return {
    deliveryId,
    delivered: ok,
    httpStatus,
    durationMs,
    responseSnippet,
    error: errorText,
  };
}

export async function listWebhookSubscriptions(db: Firestore, workspaceId: string): Promise<PublicWebhookSubscription[]> {
  const snap = await db.collection('webhookSubscriptions').where('workspaceId', '==', workspaceId).get();
  return snap.docs
    .map(doc => doc.data() as WebhookSubscriptionRecord)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(redactSubscription);
}

export async function listWebhookDeliveries(
  db: Firestore,
  workspaceId: string,
  subscriptionId?: string,
  limit = 50,
): Promise<WebhookDeliveryRecord[]> {
  let query = db.collection('webhookDeliveries').where('workspaceId', '==', workspaceId);
  if (subscriptionId) query = query.where('subscriptionId', '==', subscriptionId);
  const capped = Math.max(1, Math.min(limit, 500));
  const snap = await query.orderBy('createdAt', 'desc').limit(capped).get();
  return snap.docs
    .map(doc => doc.data() as WebhookDeliveryRecord)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function subscriptionMatchesEvent(sub: WebhookSubscriptionRecord, eventType: DomainEventType): boolean {
  return sub.enabled && sub.events.some(pattern => pattern === '*' || pattern === eventType);
}

/**
 * Delivers one domain event envelope to every matching active `webhookSubscriptions` record in the
 * event's workspace. Each `(eventId, subscriptionId)` pair is checkpointed in `webhookDeliveries`
 * so retrying a partially failed fanout never re-delivers to endpoints that already returned 2xx.
 */
export async function deliverDomainEventToWebhooks(
  db: Firestore,
  envelope: DomainEventEnvelope,
  deps: WebhookDeliveryDependencies = {},
): Promise<{ attempted: number; succeeded: number; failed: number }> {
  const subsSnap = await db.collection('webhookSubscriptions')
    .where('workspaceId', '==', envelope.workspaceId)
    .get();
  const matching = subsSnap.docs
    .map(doc => doc.data() as WebhookSubscriptionRecord)
    .filter(sub => subscriptionMatchesEvent(sub, envelope.type));

  if (matching.length === 0) return { attempted: 0, succeeded: 0, failed: 0 };

  const fetchFn = deps.fetchImpl ?? safeFetch;
  const nowFn = deps.now ?? (() => new Date());
  const rawBody = JSON.stringify(envelope);
  const failures: string[] = [];
  let attempted = 0;
  let succeeded = 0;

  for (const sub of matching) {
    const deliveryId = `whd_${envelope.id}_${sub.id}`;
    const existingSnap = await db.collection('webhookDeliveries').doc(deliveryId).get();
    const existing = existingSnap.data() as WebhookDeliveryRecord | undefined;
    if (existing?.status === 'succeeded') continue;

    attempted++;
    const startedDate = nowFn();
    const startedMs = startedDate.getTime();
    const timestampSec = Math.floor(startedMs / 1000);
    const plainSecret = SecurityService.decryptSensitiveField(sub.signingSecretEncrypted);
    const signature = signWebhookPayload(plainSecret, timestampSec, rawBody);

    let httpStatus: number | null = null;
    let responseSnippet: string | null = null;
    let errorMessageText: string | null = null;
    let ok = false;

    try {
      const requestTimeoutMs = deps.timeoutMs ?? 10_000;
      const response = await fetchFn(sub.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': `${BRAND.name}-Webhooks/1.0`,
          'x-ledgerflow-event': envelope.type,
          'x-ledgerflow-delivery-id': deliveryId,
          'x-ledgerflow-timestamp': String(timestampSec),
          'x-ledgerflow-signature': signature,
        },
        body: rawBody,
        timeoutMs: requestTimeoutMs,
        resolver: deps.resolver,
      });
      httpStatus = response.status;
      const { text: bodyText } = await readBoundedResponseText(response, {
        maxBytes: deps.maxResponseBytes ?? 2048,
        timeoutMs: deps.bodyTimeoutMs ?? Math.min(requestTimeoutMs, 3_000),
      });
      responseSnippet = bodyText ? SecurityService.scrubPII(bodyText.slice(0, 500)) : null;
      ok = response.status >= 200 && response.status < 300;
      if (!ok) errorMessageText = `HTTP ${response.status}`;
    } catch (err) {
      errorMessageText = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
    }

    const finishedIso = nowFn().toISOString();
    const durationMs = Math.max(0, nowFn().getTime() - startedMs);
    const attempts = (existing?.attempts ?? 0) + 1;

    await db.runTransaction(async tx => {
      const deliveryRef = db.collection('webhookDeliveries').doc(deliveryId);
      const subRef = db.collection('webhookSubscriptions').doc(sub.id);
      const latestSubSnap = await tx.get(subRef);
      const latestSub = latestSubSnap.data() as WebhookSubscriptionRecord | undefined;

      const deliveryRecord: WebhookDeliveryRecord = {
        id: deliveryId,
        workspaceId: envelope.workspaceId,
        subscriptionId: sub.id,
        eventId: envelope.id,
        eventType: envelope.type,
        url: sub.url,
        status: ok ? 'succeeded' : 'failed',
        attempts,
        httpStatus,
        durationMs,
        responseSnippet,
        lastError: errorMessageText,
        createdAt: existing?.createdAt ?? startedDate.toISOString(),
        updatedAt: finishedIso,
        deliveredAt: ok ? finishedIso : null,
      };
      tx.set(deliveryRef, deliveryRecord);

      if (latestSub && latestSub.workspaceId === envelope.workspaceId) {
        const nextConsecutive = ok ? 0 : (latestSub.consecutiveFailures ?? 0) + 1;
        const autoDisabled = nextConsecutive >= AUTO_DISABLE_CONSECUTIVE_FAILURES;
        tx.set(subRef, {
          ...latestSub,
          consecutiveFailures: nextConsecutive,
          enabled: autoDisabled ? false : latestSub.enabled,
          updatedAt: finishedIso,
          ...(ok
            ? { lastDeliveredAt: finishedIso, lastFailureReason: null }
            : { lastFailureReason: errorMessageText }),
        });
      }
    });

    if (ok) succeeded++;
    else failures.push(`${sub.id}: ${errorMessageText ?? 'delivery failed'}`);
  }

  if (failures.length > 0) {
    throw new Error(`Webhook delivery failed (${failures.join('; ')})`);
  }
  return { attempted, succeeded, failed: 0 };
}
