import { randomUUID } from 'node:crypto';
import { SecurityService } from '../../services/securityService';
import { booksAtRest } from '../../lib/scheduledWork';
import type { Firestore, Transaction } from '../db/firestore';
import { logger } from '../utils/logger';
import type { DomainEventEnvelope, DomainEventType } from './domainEvents';
import {
  BUILTIN_INTERNAL_SUBSCRIBER_IDS,
  recordWorkspaceEventWatermark,
  registerInternalDomainSubscribers,
  runImmediateInternalSubscribers,
} from './internalSubscribers';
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
  leaseToken?: string | null;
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
  patterns: ReadonlySet<DomainEventType | '*'>;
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

  subscribe(
    pattern: DomainEventType | '*' | readonly (DomainEventType | '*')[],
    subscriberId: string,
    handler: DomainEventHandler,
  ): () => void {
    if (!subscriberId.trim()) throw new Error('subscriberId must be non-empty');
    const incoming = Array.isArray(pattern) ? pattern : [pattern];
    if (incoming.length === 0) throw new Error('At least one event pattern is required');
    const existing = this.subscribers.get(subscriberId);
    const mergedPatterns = new Set<DomainEventType | '*'>([
      ...(existing ? existing.patterns : []),
      ...incoming,
    ]);
    this.subscribers.set(subscriberId, { id: subscriberId, patterns: mergedPatterns, handler });
    return () => {
      this.subscribers.delete(subscriberId);
    };
  }

  matchingSubscribers(eventType: DomainEventType): RegisteredSubscriber[] {
    const matched: RegisteredSubscriber[] = [];
    for (const sub of this.subscribers.values()) {
      if (sub.patterns.has('*') || sub.patterns.has(eventType)) matched.push(sub);
    }
    return matched;
  }

  async emit(envelope: DomainEventEnvelope, ctx: DomainEventSubscriberContext): Promise<void> {
    for (const sub of this.matchingSubscribers(envelope.type)) {
      await sub.handler(envelope, ctx);
    }
  }

  subscriberIds(): string[] {
    return [...this.subscribers.keys()];
  }

  /** True when any subscriber beyond the built-in internal & webhook handlers is registered on this bus. */
  hasCustomSubscribers(): boolean {
    const builtins = new Set<string>([...BUILTIN_INTERNAL_SUBSCRIBER_IDS, 'webhooks.outbound']);
    for (const id of this.subscribers.keys()) {
      if (!builtins.has(id)) return true;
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
export function attachServerlessWaitUntil(task: Promise<void>): void {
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
 * Piggybacks a throttled (30s per process), detached sweep of due `retry` and stale `processing`
 * outbox events onto normal server traffic (`GET /api/v1/webhooks` and post-commit drains).
 * Under active server traffic, transient failures retry shortly after their 30s / 2m / 10m / 1h
 * `nextAttemptAt` window; during completely idle periods with zero incoming requests, the daily
 * `outbox_sweep` scheduled job guarantees eventual delivery without any background timers (`AUD-05`).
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
  options: { maxAttempts?: number; now?: Date; preClaimedLeases?: ReadonlyMap<string, string> } = {},
): string[] {
  if (envelopes.length === 0) return [];
  const nowIso = (options.now ?? new Date()).toISOString();
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const ids: string[] = [];

  for (const envelope of envelopes) {
    const preLease = options.preClaimedLeases?.get(envelope.id) ?? null;
    const record: OutboxEventRecord = {
      id: envelope.id,
      workspaceId: envelope.workspaceId,
      type: envelope.type,
      status: preLease ? 'processing' : 'pending',
      attempts: preLease ? 1 : 0,
      maxAttempts,
      nextAttemptAt: nowIso,
      processingStartedAt: preLease ? nowIso : null,
      leaseToken: preLease,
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
 * Stages domain events in the command's database transaction and schedules non-blocking post-commit
 * delivery (`schedulePostCommitOutboxDrain` + serverless `waitUntil`). Stages rows with an active
 * `processing` lease token so an overlapping `sweepPendingOutboxEvents` pass can never race
 * immediate post-commit subscribers (`payment_side_effects`, `approval_notifications`).
 */
export function publishCommandOutbox(
  ctx: {
    db: Firestore;
    afterCommit(callback: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void): void;
  },
  tx: Transaction,
  envelopes: readonly DomainEventEnvelope[],
): string[] {
  if (ctx.db.sandboxId || envelopes.length === 0) return [];
  const outboxCol = ctx.db.collection('outboxEvents') as unknown as { where?: unknown };
  if (typeof outboxCol.where !== 'function') return [];

  const preClaimedLeases = new Map<string, string>();
  for (const envelope of envelopes) {
    preClaimedLeases.set(envelope.id, randomUUID());
  }
  const ids = stageDomainEventsInTx(ctx.db, tx, envelopes, { preClaimedLeases });
  if (ids.length > 0) {
    ctx.afterCommit(async () => {
      for (const envelope of envelopes) {
        recordWorkspaceEventWatermark(envelope);
      }
      const { fields, preCompletedByEvent } = await runImmediateInternalSubscribers(ctx.db, envelopes);
      schedulePostCommitOutboxDrain(ctx.db, ids, { preCompletedByEvent, preClaimedLeases });
      return Object.keys(fields).length > 0 ? fields : undefined;
    });
  }
  return ids;
}

export interface OutboxDispatchOptions {
  bus?: DomainEventBus;
  now?: () => Date;
  webhookDeps?: WebhookDeliveryDependencies;
  /** Subscriber IDs already completed immediately post-commit in this process for specific event IDs. */
  preCompletedByEvent?: ReadonlyMap<string, readonly string[]>;
  /** Lease tokens pre-claimed inside `publishCommandOutbox` during the command transaction. */
  preClaimedLeases?: ReadonlyMap<string, string>;
}

/**
 * True when an `outboxEvents` row is currently held by an unexpired `processing` lease (`< 5m` old).
 * Used both by worker claim checks and by `webhook.replay` to prevent manual replay from racing
 * an active in-flight webhook delivery.
 */
export function hasActiveOutboxLease(record: OutboxEventRecord, now: Date = new Date()): boolean {
  if (record.status !== 'processing') return false;
  if (!record.processingStartedAt) return false;
  const startedMs = Date.parse(record.processingStartedAt);
  if (!Number.isFinite(startedMs)) return false;
  return now.getTime() - startedMs < STALE_PROCESSING_LEASE_MS;
}

function canClaimOutboxRecord(record: OutboxEventRecord, now: Date): boolean {
  if (record.status === 'delivered' || record.status === 'dead_letter') return false;
  if (record.status === 'processing') {
    return !hasActiveOutboxLease(record, now);
  }
  return Date.parse(record.nextAttemptAt) <= now.getTime();
}

function isLivePostgresOutboxDb(db: Firestore): boolean {
  if (db.sandboxId) return false;
  const candidate = db as unknown as {
    poolInstance?: unknown;
    tableSource?: unknown;
    tables?: unknown;
  };
  return (
    'poolInstance' in (db as object)
    && candidate.poolInstance !== null
    && typeof candidate.tableSource === 'function'
    && typeof candidate.tables === 'function'
  );
}

async function claimOutboxEventAtomically(
  db: Firestore,
  eventId: string,
  claimTime: Date,
): Promise<OutboxEventRecord | null> {
  const claimIso = claimTime.toISOString();
  const staleCutoffIso = new Date(claimTime.getTime() - STALE_PROCESSING_LEASE_MS).toISOString();
  const leaseToken = randomUUID();

  if (isLivePostgresOutboxDb(db)) {
    const existing = await db.tables();
    if (!existing.has('outboxEvents')) return null;
    if ((db as unknown as { poolInstance?: unknown }).poolInstance === null) return null;
    const { rows } = await db.pool.query<{ data: string }>(
      `update ${db.tableSource('outboxEvents')}
          set data = data || jsonb_build_object(
                'status', 'processing',
                'attempts', coalesce((data->>'attempts')::int, 0) + 1,
                'processingStartedAt', $2::text,
                'updatedAt', $2::text,
                'leaseToken', $4::text
              ),
              updated_at = now()
        where id = $1
          and (
            (data->>'status' in ('pending', 'retry') and coalesce(data->>'nextAttemptAt', '') <= $2)
            or (data->>'status' = 'processing' and (data->>'processingStartedAt' is null or data->>'processingStartedAt' <= $3))
          )
        returning data::text as data`,
      [eventId, claimIso, staleCutoffIso, leaseToken],
    );
    if (rows.length === 0) return null;
    return JSON.parse(rows[0].data) as OutboxEventRecord;
  }

  return db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const current = snap.data() as OutboxEventRecord | undefined;
    if (!current || !canClaimOutboxRecord(current, claimTime)) return null;
    const next: OutboxEventRecord = {
      ...current,
      status: 'processing',
      attempts: current.attempts + 1,
      processingStartedAt: claimIso,
      leaseToken,
      updatedAt: claimIso,
    };
    tx.set(ref, next);
    return next;
  });
}

async function finalizeOutboxEventAtomically(
  db: Firestore,
  eventId: string,
  leaseToken: string,
  finalRecord: OutboxEventRecord,
): Promise<boolean> {
  if (isLivePostgresOutboxDb(db)) {
    const existing = await db.tables();
    if (!existing.has('outboxEvents')) return false;
    if ((db as unknown as { poolInstance?: unknown }).poolInstance === null) return false;
    const { rows } = await db.pool.query<{ id: string }>(
      `update ${db.tableSource('outboxEvents')}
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

  return db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const latest = snap.data() as OutboxEventRecord | undefined;
    if (!latest || latest.status !== 'processing' || latest.leaseToken !== leaseToken) {
      return false;
    }
    tx.set(ref, finalRecord);
    return true;
  });
}

export type SingleDispatchOutcome = 'delivered' | 'retry' | 'dead_letter' | 'skipped';

/**
 * Atomically claims one `outboxEvents` row via single-statement PostgreSQL CAS (or transactional CAS
 * in memory tests) with a unique `leaseToken`, runs all not-yet-completed subscribers outside any DB
 * transaction, and commits the resulting `delivered`, `retry`, or `dead_letter` state only if the
 * caller's `leaseToken` still owns the row. Concurrent workers racing on the same `eventId` cleanly
 * return `'skipped'`, and expired workers cannot overwrite a stolen or replayed row.
 */
export async function dispatchOutboxEventById(
  db: Firestore,
  eventId: string,
  options: OutboxDispatchOptions = {},
): Promise<SingleDispatchOutcome> {
  const bus = options.bus ?? domainEventBus;
  const nowFn = options.now ?? (() => new Date());
  const claimTime = nowFn();

  const preLeaseToken = !options.bus ? options.preClaimedLeases?.get(eventId) : undefined;
  let claimed: OutboxEventRecord | null = null;
  if (preLeaseToken) {
    const snap = await db.collection('outboxEvents').doc(eventId).get();
    const current = snap.data() as OutboxEventRecord | undefined;
    if (current && current.status === 'processing' && current.leaseToken === preLeaseToken) {
      claimed = current;
    }
  } else {
    claimed = await claimOutboxEventAtomically(db, eventId, claimTime);
  }
  if (!claimed || !claimed.leaseToken) return 'skipped';
  const leaseToken = claimed.leaseToken;

  const completed = new Set<string>(claimed.completedSubscribers ?? []);
  if (!options.bus) {
    for (const preId of options.preCompletedByEvent?.get(eventId) ?? []) {
      completed.add(preId);
    }
  }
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
    const finalized = await finalizeOutboxEventAtomically(db, eventId, leaseToken, {
      ...claimed,
      status: 'delivered',
      processingStartedAt: null,
      leaseToken: null,
      completedSubscribers: completedList,
      lastError: null,
      updatedAt: finishIso,
      deliveredAt: finishIso,
    });
    return finalized ? 'delivered' : 'skipped';
  }

  const exhausted = claimed.attempts >= claimed.maxAttempts;
  const nextStatus: OutboxStatus = exhausted ? 'dead_letter' : 'retry';
  const combinedError = errors.join(' | ').slice(0, 800);

  const finalized = await finalizeOutboxEventAtomically(db, eventId, leaseToken, {
    ...claimed,
    status: nextStatus,
    processingStartedAt: null,
    leaseToken: null,
    completedSubscribers: completedList,
    lastError: combinedError,
    nextAttemptAt: exhausted ? claimed.nextAttemptAt : computeNextRetryAt(claimed.attempts, finishDate),
    updatedAt: finishIso,
    ...(exhausted ? { deadLetteredAt: finishIso } : {}),
  });

  return finalized ? nextStatus : 'skipped';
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

const MAX_SWEEP_SCAN_PAGES = 200;

/**
 * Sweeps due `pending`, `retry`, and stale `processing` outbox events in bounded, indexed batches.
 * Resting workspaces are excluded before applying the delivery limit so a resting backlog can never
 * starve active workspaces, while leaving resting records intact for any later resume.
 */
export async function sweepPendingOutboxEvents(
  db: Firestore,
  options: OutboxDispatchOptions & { workspaceId?: string; limit?: number } = {},
): Promise<OutboxSweepSummary> {
  const nowFn = options.now ?? (() => new Date());
  const now = nowFn();
  const nowIso = now.toISOString();
  const staleCutoffIso = new Date(now.getTime() - STALE_PROCESSING_LEASE_MS).toISOString();
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));

  const resting = new Map<string, boolean>();
  const workspaceAtRest = async (workspaceId: string): Promise<boolean> => {
    if (!workspaceId) return false;
    const cached = resting.get(workspaceId);
    if (cached !== undefined) return cached;
    const ws = (await db.collection('workspaces').doc(workspaceId).get()).data();
    const isResting = booksAtRest(ws);
    resting.set(workspaceId, isResting);
    return isResting;
  };

  if (options.workspaceId && await workspaceAtRest(options.workspaceId)) {
    return { scanned: 0, delivered: 0, retried: 0, deadLettered: 0, skipped: 0 };
  }

  const candidates = new Map<string, OutboxEventRecord>();
  let deferredResting = 0;

  if (!options.workspaceId && isLivePostgresOutboxDb(db)) {
    const existing = await db.tables();
    if (!existing.has('outboxEvents')) {
      return { scanned: 0, delivered: 0, retried: 0, deadLettered: 0, skipped: 0 };
    }
    const outboxTable = db.tableSource('outboxEvents');
    const workspacesTable = db.tableSource('workspaces');
    const { rows: dueWsRows } = await db.pool.query<{ workspace_id: string }>(
      `select distinct workspace_id
         from ${outboxTable}
        where workspace_id is not null
          and (
            (data->>'status' in ('pending', 'retry') and data->>'nextAttemptAt' is not null and data->>'nextAttemptAt' <= $1)
            or (data->>'status' = 'processing' and data->>'processingStartedAt' is not null and data->>'processingStartedAt' <= $2)
          )`,
      [nowIso, staleCutoffIso],
    );
    const dueWorkspaceIds = dueWsRows.map(row => row.workspace_id).filter(Boolean);
    const restingWorkspaceIds: string[] = [];
    if (dueWorkspaceIds.length > 0 && existing.has('workspaces')) {
      const { rows: wsRows } = await db.pool.query<{ id: string; data: string }>(
        `select id, data::text as data from ${workspacesTable} where id = any($1::text[])`,
        [dueWorkspaceIds],
      );
      const loaded = new Map<string, Record<string, unknown>>();
      for (const row of wsRows) {
        loaded.set(row.id, JSON.parse(row.data) as Record<string, unknown>);
      }
      for (const wsId of dueWorkspaceIds) {
        const isResting = booksAtRest(loaded.get(wsId));
        resting.set(wsId, isResting);
        if (isResting) restingWorkspaceIds.push(wsId);
      }
    }

    const [pendingRes, retryRes, staleRes] = await Promise.all([
      db.pool.query<{ id: string; data: string }>(
        `select id, data::text as data
           from ${outboxTable}
          where data->>'status' = 'pending'
            and data->>'nextAttemptAt' is not null
            and data->>'nextAttemptAt' <= $1
            and (workspace_id is null or not (workspace_id = any($2::text[])))
          order by data->>'nextAttemptAt' asc, id asc
          limit $3`,
        [nowIso, restingWorkspaceIds, limit],
      ),
      db.pool.query<{ id: string; data: string }>(
        `select id, data::text as data
           from ${outboxTable}
          where data->>'status' = 'retry'
            and data->>'nextAttemptAt' is not null
            and data->>'nextAttemptAt' <= $1
            and (workspace_id is null or not (workspace_id = any($2::text[])))
          order by data->>'nextAttemptAt' asc, id asc
          limit $3`,
        [nowIso, restingWorkspaceIds, limit],
      ),
      db.pool.query<{ id: string; data: string }>(
        `select id, data::text as data
           from ${outboxTable}
          where data->>'status' = 'processing'
            and data->>'processingStartedAt' is not null
            and data->>'processingStartedAt' <= $1
            and (workspace_id is null or not (workspace_id = any($2::text[])))
          order by data->>'processingStartedAt' asc, id asc
          limit $3`,
        [staleCutoffIso, restingWorkspaceIds, limit],
      ),
    ]);

    for (const result of [pendingRes, retryRes, staleRes]) {
      for (const row of result.rows) {
        const data = JSON.parse(row.data) as OutboxEventRecord;
        if (canClaimOutboxRecord(data, now)) {
          candidates.set(row.id, data);
        }
      }
    }
  } else {
    let baseQuery = db.collection('outboxEvents');
    if (options.workspaceId) {
      baseQuery = baseQuery.where('workspaceId', '==', options.workspaceId) as unknown as typeof baseQuery;
    }

    type PaginatedQuery = {
      limit: (n: number) => PaginatedQuery;
      startAfter?: (cursor: unknown) => PaginatedQuery;
      get: () => Promise<{ docs: Array<{ id: string; data: () => unknown }> }>;
    };

    const collectDueLane = async (laneQuery: PaginatedQuery): Promise<void> => {
      const pageSize = Math.max(limit, 50);
      let cursor: unknown = undefined;
      let eligibleInLane = 0;
      for (let page = 0; page < MAX_SWEEP_SCAN_PAGES && eligibleInLane < limit; page++) {
        let paged = laneQuery.limit(pageSize);
        if (cursor !== undefined) {
          if (typeof paged.startAfter !== 'function') break;
          paged = paged.startAfter(cursor);
        }
        const snap = await paged.get();
        if (snap.docs.length === 0) break;
        for (const doc of snap.docs) {
          const data = doc.data() as OutboxEventRecord;
          if (!canClaimOutboxRecord(data, now)) continue;
          if (await workspaceAtRest(data.workspaceId)) {
            deferredResting++;
            continue;
          }
          candidates.set(doc.id, data);
          eligibleInLane++;
          if (eligibleInLane >= limit) break;
        }
        if (snap.docs.length < pageSize) break;
        cursor = snap.docs[snap.docs.length - 1];
      }
    };

    const pendingLane = baseQuery.where('status', '==', 'pending').where('nextAttemptAt', '<=', nowIso).orderBy('nextAttemptAt', 'asc') as unknown as PaginatedQuery;
    const retryLane = baseQuery.where('status', '==', 'retry').where('nextAttemptAt', '<=', nowIso).orderBy('nextAttemptAt', 'asc') as unknown as PaginatedQuery;
    const staleLane = baseQuery.where('status', '==', 'processing').where('processingStartedAt', '<=', staleCutoffIso).orderBy('processingStartedAt', 'asc') as unknown as PaginatedQuery;

    await Promise.all([
      collectDueLane(pendingLane),
      collectDueLane(retryLane),
      collectDueLane(staleLane),
    ]);
  }

  const ordered = [...candidates.values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .slice(0, limit);

  const summary: OutboxSweepSummary = { scanned: ordered.length, delivered: 0, retried: 0, deadLettered: 0, skipped: deferredResting };
  for (const record of ordered) {
    if (await workspaceAtRest(record.workspaceId)) {
      summary.skipped++;
      continue;
    }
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
  const nowDate = now();
  const nowIso = nowDate.toISOString();
  return db.runTransaction(async tx => {
    const ref = db.collection('outboxEvents').doc(eventId);
    const snap = await tx.get(ref);
    const current = snap.data() as OutboxEventRecord | undefined;
    if (!current || current.workspaceId !== workspaceId) {
      throw new Error('Outbox event not found');
    }
    if (hasActiveOutboxLease(current, nowDate)) {
      throw new Error('Outbox event is actively being delivered; wait for the current attempt to finish');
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
      leaseToken: null,
      lastError: null,
      deadLetteredAt: null,
      updatedAt: nowIso,
    };
    tx.set(ref, reset);
    return reset;
  });
}
