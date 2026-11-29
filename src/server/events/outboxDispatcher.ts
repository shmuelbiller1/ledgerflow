import { SecurityService } from '../../services/securityService';
import type { Firestore, Transaction } from '../db/firestore';
import { logger } from '../utils/logger';
import type { DomainEventEnvelope, DomainEventType } from './domainEvents';
import { registerInternalDomainSubscribers } from './internalSubscribers';
import { deliverDomainEventToWebhooks, type WebhookDeliveryDependencies } from './webhookDeliveryService';

export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'retry' | 'dead_letter';

export interface OutboxEventRecord {
  id: string;
  workspaceId: string;
  type: DomainEventType;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  processingStartedAt?: string | null;
  completedSubscribers: string[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt?: string | null;
  deadLetteredAt?: string | null;
  envelope: DomainEventEnvelope;
}

export interface DomainEventSubscriberContext {
  db: Firestore;
  webhookDeps?: WebhookDeliveryDependencies;
}

export type DomainEventHandler = (
  envelope: DomainEventEnvelope,
  ctx: DomainEventSubscriberContext,
) => Promise<void> | void;

interface RegisteredSubscriber {
  id: string;
  pattern: DomainEventType | '*';
  handler: DomainEventHandler;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const STALE_PROCESSING_LEASE_MS = 5 * 60 * 1000;
/** Deterministic backoff schedule in milliseconds: 30s, 2m, 10m, 1h (zero in-memory timers). */
const BACKOFF_DELAYS_MS = [30_000, 120_000, 600_000, 3_600_000] as const;

export function computeNextRetryAt(attempts: number, now: Date = new Date()): string {
  const idx = Math.min(Math.max(0, attempts - 1), BACKOFF_DELAYS_MS.length - 1);
  return new Date(now.getTime() + BACKOFF_DELAYS_MS[idx]).toISOString();
}

/**
 * Typed in-process domain event bus backed by `outboxEvents`. Each subscriber has a stable `id`
 * recorded in `completedSubscribers` so retrying a transient failure in one subscriber never
 * re-invokes sibling subscribers that already succeeded for the same event.
 */
export class DomainEventBus {
  private readonly subscribers = new Map<string, RegisteredSubscriber>();

  subscribe(pattern: DomainEventType | '*', subscriberId: string, handler: DomainEventHandler): () => void {
    if (!subscriberId.trim()) throw new Error('subscriberId must be non-empty');
    this.subscribers.set(subscriberId, { id: subscriberId, pattern, handler });
    return () => {
      this.subscribers.delete(subscriberId);
    };
  }

  matchingSubscribers(eventType: DomainEventType): RegisteredSubscriber[] {
    const matched: RegisteredSubscriber[] = [];
    for (const sub of this.subscribers.values()) {
      if (sub.pattern === '*' || sub.pattern === eventType) matched.push(sub);
    }
    return matched;
  }

  subscriberIds(): string[] {
    return [...this.subscribers.keys()];
  }

  /** True when any subscriber beyond the two built-in handlers is registered on this bus. */
  hasCustomSubscribers(): boolean {
    for (const id of this.subscribers.keys()) {
      if (id !== 'internal.report_cache_watermark' && id !== 'webhooks.outbound') return true;
    }
    return false;
  }
}

export const domainEventBus = new DomainEventBus();

// Built-in internal subscriber: workspace report/read-model watermark invalidation.
registerInternalDomainSubscribers(domainEventBus);

// Built-in subscriber: signed outbound webhooks per workspace.
domainEventBus.subscribe('*', 'webhooks.outbound', async (envelope, ctx) => {
  await deliverDomainEventToWebhooks(ctx.db, envelope, ctx.webhookDeps);
});

/** Minimum interval between opportunistic background retry sweeps on a single server process. */
const OPPORTUNISTIC_SWEEP_INTERVAL_MS = 30_000;
const inFlightOutboxTasks = new Set<Promise<void>>();
let lastOpportunisticSweepAtMs = 0;

/**
 * Registers a background outbox promise with the hosting platform's request-context `waitUntil`
 * hook when available (e.g. Vercel Serverless Functions), without introducing any runtime dependency.
 */
function attachServerlessWaitUntil(task: Promise<void>): void {
  try {
    const ctxHolder = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as
      | { get?: () => { waitUntil?: (promise: Promise<unknown>) => void } | undefined }
      | undefined;
    ctxHolder?.get?.()?.waitUntil?.(task);
  } catch {
    // Best-effort serverless extension; the committed outboxEvents row remains durable in PostgreSQL.
  }
}

function trackBackgroundOutboxTask(work: () => Promise<void>): void {
  const task = Promise.resolve()
    .then(work)
    .catch((err) => {
      logger.warn('background outbox task deferred to sweep', {
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      inFlightOutboxTasks.delete(task);
    });
  inFlightOutboxTasks.add(task);
  attachServerlessWaitUntil(task);
}

/**
 * Awaits all detached post-commit and opportunistic outbox tasks currently in flight.
 * Used by tests and graceful shutdown hooks to assert deterministic post-commit completion.
 */
export async function flushScheduledOutboxDrains(): Promise<void> {
  while (inFlightOutboxTasks.size > 0) {
    await Promise.allSettled([...inFlightOutboxTasks]);
  }
}

export function resetOpportunisticOutboxSweepThrottle(): void {
  lastOpportunisticSweepAtMs = 0;
}

/**
 * Schedules a non-blocking post-commit drain for newly staged outbox events plus an opportunistic
 * due-retry check, returning synchronously so slow webhook endpoints never delay command HTTP responses.
 */
export function schedulePostCommitOutboxDrain(
  db: Firestore,
  eventIds: readonly string[],
  options: OutboxDispatchOptions = {},
): void {
  if (db.sandboxId || eventIds.length === 0) return;
  trackBackgroundOutboxTask(async () => {
    await drainStagedOutboxEvents(db, eventIds, options);
    await runThrottledOpportunisticSweep(db, options);
  });
}

async function runThrottledOpportunisticSweep(
  db: Firestore,
  options: OutboxDispatchOptions & { workspaceId?: string } = {},
): Promise<void> {
  if (db.sandboxId) return;
  const nowMs = (options.now?.() ?? new Date()).getTime();
  if (nowMs - lastOpportunisticSweepAtMs < OPPORTUNISTIC_SWEEP_INTERVAL_MS) return;
  lastOpportunisticSweepAtMs = nowMs;
  await sweepPendingOutboxEvents(db, {
    ...options,
    limit: 25,
  });
}

/**
 * Piggybacks a throttled, detached sweep of due `retry` and stale `processing` outbox events onto
 * normal server traffic so transient webhook failures retry on their 30s/2m/10m schedule instead of
 * waiting up to 24 hours for the daily backup cron. Uses zero timers (`AUD-05` compliant).
 */
export function maybeScheduleOpportunisticOutboxSweep(
  db: Firestore,
  options: OutboxDispatchOptions & { workspaceId?: string } = {},
): void {
  if (db.sandboxId) return;
  const nowMs = (options.now?.() ?? new Date()).getTime();
  if (nowMs - lastOpportunisticSweepAtMs < OPPORTUNISTIC_SWEEP_INTERVAL_MS) return;
  trackBackgroundOutboxTask(() => runThrottledOpportunisticSweep(db, options));
}

/**
 * Stages one or more domain event envelopes into `outboxEvents` inside the caller's active database
 * transaction. If the command transaction rolls back, zero outbox events are persisted.
 */
export function stageDomainEventsInTx(
  db: Firestore,
  tx: Transaction,
  envelopes: readonly DomainEventEnvelope[],
  options: { maxAttempts?: number; now?: Date } = {},
): string[] {
  if (envelopes.length === 0) return [];
  const nowIso = (options.now ?? new Date()).toISOString();
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const ids: string[] = [];

  for (const envelope of envelopes) {
    const record: OutboxEventRecord = {
      id: envelope.id,
      workspaceId: envelope.workspaceId,
      type: envelope.type,
      status: 'pending',
      attempts: 0,
      maxAttempts,
      nextAttemptAt: nowIso,
      processingStartedAt: null,
      completedSubscribers: [],
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deliveredAt: null,
      deadLetteredAt: null,
      envelope,
    };
    tx.set(db.collection('outboxEvents').doc(envelope.id), record);
    ids.push(envelope.id);
  }
  return ids;
}

/**
 * Stages domain events in the command's database transaction and dispatches post-commit delivery:
 * - When the workspace has active outbound webhooks (or custom async subscribers), detaches network
 *   delivery (`schedulePostCommitOutboxDrain` + serverless `waitUntil`) so slow endpoints never
 *   block the command HTTP response.
 * - When no outbound webhooks are enabled for the workspace, completes the in-memory watermark and
 *   outbox status transition inline (<1 ms, zero network I/O) so no background DB transactions
 *   overlap subsequent commands on shared connection pools.
 */
export function publishCommandOutbox(
  ctx: { db: Firestore; afterCommit(callback: () => Promise<void> | void): void },
  tx: Transaction,
  envelopes: readonly DomainEventEnvelope[],
): string[] {
  if (ctx.db.sandboxId || envelopes.length === 0) return [];
  const ids = stageDomainEventsInTx(ctx.db, tx, envelopes);
  if (ids.length > 0) {
    const workspaceId = envelopes[0].workspaceId;
    ctx.afterCommit(async () => {
      if (domainEventBus.hasCustomSubscribers()) {
        schedulePostCommitOutboxDrain(ctx.db, ids);
        return;
      }
      const activeSubs = await ctx.db
        .collection('webhookSubscriptions')
        .where('workspaceId', '==', workspaceId)
        .where('enabled', '==', true)
        .get();
      if (activeSubs.docs.length > 0) {
        schedulePostCommitOutboxDrain(ctx.db, ids);
        return;
      }
      await drainStagedOutboxEvents(ctx.db, ids);
    });
  }
  return ids;
}

export interface OutboxDispatchOptions {
  bus?: DomainEventBus;
  now?: () => Date;
  webhookDeps?: WebhookDeliveryDependencies;
}

function canClaimOutboxRecord(record: OutboxEventRecord, now: Date): boolean {
  if (record.status === 'delivered' || record.status === 'dead_letter') return false;
  if (record.status === 'processing') {
    if (!record.processingStartedAt) return true;
    return now.getTime() - Date.parse(record.processingStartedAt) >= STALE_PROCESSING_LEASE_MS;
  }
  return Date.parse(record.nextAttemptAt) <= now.getTime();
}

export type SingleDispatchOutcome = 'delivered' | 'retry' | 'dead_letter' | 'skipped';

/**
 * Atomically claims one `outboxEvents` row inside `db.runTransaction`, runs all not-yet-completed
 * subscribers outside the transaction, and commits the resulting `delivered`, `retry`, or
 * `dead_letter` state. Concurrent workers racing on the same `eventId` see `status === 'processing'`
 * and cleanly return `'skipped'`.
 */
export async function dispatchOutboxEventById(
  db: Firestore,
  eventId: string,
  options: OutboxDispatchOptions = {},
): Promise<SingleDispatchOutcome> {
  const bus = options.bus ?? domainEventBus;
  const nowFn = options.now ?? (() => new Date());
  const claimTime = nowFn();
  const claimIso = claimTime.toISOString();

  const claimed = await db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const current = snap.data() as OutboxEventRecord | undefined;
    if (!current || !canClaimOutboxRecord(current, claimTime)) return null;
    const next: OutboxEventRecord = {
      ...current,
      status: 'processing',
      attempts: current.attempts + 1,
      processingStartedAt: claimIso,
      updatedAt: claimIso,
    };
    tx.set(ref, next);
    return next;
  });

  if (!claimed) return 'skipped';

  const completed = new Set<string>(claimed.completedSubscribers ?? []);
  const subscribers = bus.matchingSubscribers(claimed.envelope.type);
  const errors: string[] = [];

  for (const subscriber of subscribers) {
    if (completed.has(subscriber.id)) continue;
    try {
      await subscriber.handler(claimed.envelope, { db, webhookDeps: options.webhookDeps });
      completed.add(subscriber.id);
    } catch (err) {
      const safeMsg = SecurityService.scrubPII(err instanceof Error ? err.message : String(err)).slice(0, 500);
      errors.push(`${subscriber.id}: ${safeMsg}`);
    }
  }

  const finishDate = nowFn();
  const finishIso = finishDate.toISOString();
  const completedList = [...completed];

  if (errors.length === 0) {
    await db.runTransaction(async tx => {
      const ref = db.collection('outboxEvents').doc(eventId);
      const snap = await tx.get(ref);
      const latest = (snap.data() as OutboxEventRecord | undefined) ?? claimed;
      tx.set(ref, {
        ...latest,
        status: 'delivered',
        processingStartedAt: null,
        completedSubscribers: completedList,
        lastError: null,
        updatedAt: finishIso,
        deliveredAt: finishIso,
      } satisfies OutboxEventRecord);
    });
    return 'delivered';
  }

  const exhausted = claimed.attempts >= claimed.maxAttempts;
  const nextStatus: OutboxStatus = exhausted ? 'dead_letter' : 'retry';
  const combinedError = errors.join(' | ').slice(0, 800);

  await db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const latest = (snap.data() as OutboxEventRecord | undefined) ?? claimed;
    tx.set(ref, {
      ...latest,
      status: nextStatus,
      processingStartedAt: null,
      completedSubscribers: completedList,
      lastError: combinedError,
      nextAttemptAt: exhausted ? latest.nextAttemptAt : computeNextRetryAt(claimed.attempts, finishDate),
      updatedAt: finishIso,
      ...(exhausted ? { deadLetteredAt: finishIso } : {}),
    } satisfies OutboxEventRecord);
  });

  return nextStatus;
}

/**
 * Best-effort immediate post-commit drain for events staged during a command transaction.
 * Failures never bubble into the command's HTTP response; undelivered rows remain queued for sweep.
 */
export async function drainStagedOutboxEvents(
  db: Firestore,
  eventIds: readonly string[],
  options: OutboxDispatchOptions = {},
): Promise<void> {
  for (const eventId of eventIds) {
    try {
      await dispatchOutboxEventById(db, eventId, options);
    } catch (err) {
      logger.warn('post-commit outbox drain deferred to sweep', {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export interface OutboxSweepSummary {
  scanned: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  skipped: number;
}

/**
 * Sweeps due `pending`, `retry`, and stale `processing` outbox events in deterministic order.
 */
export async function sweepPendingOutboxEvents(
  db: Firestore,
  options: OutboxDispatchOptions & { workspaceId?: string; limit?: number } = {},
): Promise<OutboxSweepSummary> {
  const nowFn = options.now ?? (() => new Date());
  const now = nowFn();
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));

  let baseQuery = db.collection('outboxEvents');
  if (options.workspaceId) {
    baseQuery = baseQuery.where('workspaceId', '==', options.workspaceId) as unknown as typeof baseQuery;
  }

  const candidates = new Map<string, OutboxEventRecord>();
  for (const status of ['pending', 'retry', 'processing'] as const) {
    const snap = await baseQuery.where('status', '==', status).get();
    for (const doc of snap.docs) {
      const data = doc.data() as OutboxEventRecord;
      if (canClaimOutboxRecord(data, now)) {
        candidates.set(doc.id, data);
      }
    }
  }

  const ordered = [...candidates.values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .slice(0, limit);

  const summary: OutboxSweepSummary = { scanned: ordered.length, delivered: 0, retried: 0, deadLettered: 0, skipped: 0 };
  for (const record of ordered) {
    const outcome = await dispatchOutboxEventById(db, record.id, options);
    if (outcome === 'delivered') summary.delivered++;
    else if (outcome === 'retry') summary.retried++;
    else if (outcome === 'dead_letter') summary.deadLettered++;
    else summary.skipped++;
  }
  return summary;
}

/**
 * Requeues a `dead_letter` outbox event back to `pending` so workspace owners/operators can replay
 * events after fixing a broken destination.
 */
export async function replayDeadLetterOutboxEvent(
  db: Firestore,
  workspaceId: string,
  eventId: string,
  now: () => Date = () => new Date(),
): Promise<OutboxEventRecord> {
  const nowIso = now().toISOString();
  return db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const current = snap.data() as OutboxEventRecord | undefined;
    if (!current || current.workspaceId !== workspaceId) {
      throw new Error('Outbox event not found');
    }
    if (current.status !== 'dead_letter') {
      throw new Error(`Only dead_letter events can be replayed (current status: ${current.status})`);
    }
    const reset: OutboxEventRecord = {
      ...current,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: nowIso,
      processingStartedAt: null,
      lastError: null,
      deadLetteredAt: null,
      updatedAt: nowIso,
    };
    tx.set(ref, reset);
    return reset;
  });
}
