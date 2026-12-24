import type { DocumentData, Firestore } from '../db/firestore';
import { afterPaymentRecorded, paymentEffectIntents } from '../services/afterPayment';
import { notifyApproval, type ApprovalEvent } from '../services/approvalNotifications';
import { recordEffectIntents, type EffectIntent } from '../services/sandboxEffects';
import { logger } from '../utils/logger';
import { extensionRegistry } from '../../extensions/loader';
import type { DomainEventEnvelope, DomainEventType } from './domainEvents';
import type { DomainEventBus } from './outboxDispatcher';

export const INTERNAL_WATERMARK_SUBSCRIBER_ID = 'internal.report_cache_watermark';
export const INTERNAL_APPROVAL_SUBSCRIBER_ID = 'internal.approval_notifications';
export const INTERNAL_PAYMENT_SUBSCRIBER_ID = 'internal.payment_side_effects';

export const BUILTIN_INTERNAL_SUBSCRIBER_IDS = [
  INTERNAL_WATERMARK_SUBSCRIBER_ID,
  INTERNAL_APPROVAL_SUBSCRIBER_ID,
  INTERNAL_PAYMENT_SUBSCRIBER_ID,
  ...extensionRegistry.subscriberIds(),
] as const;

export interface WorkspaceEventWatermark {
  workspaceId: string;
  revision: number;
  lastEventId: string;
  lastEventType: DomainEventType;
  occurredAt: string;
}

const MAX_TRACKED_WORKSPACES = 2_000;
const workspaceWatermarks = new Map<string, WorkspaceEventWatermark>();
const reportCacheInvalidators = new Set<(workspaceId: string) => void>();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Registers an in-process report/read-model cache invalidator (such as `REPORT_CACHE` in
 * `src/server/routes/reportRoutes.ts`) invoked whenever a workspace domain event commits.
 */
export function registerReportCacheInvalidator(invalidator: (workspaceId: string) => void): () => void {
  reportCacheInvalidators.add(invalidator);
  return () => {
    reportCacheInvalidators.delete(invalidator);
  };
}

/** Drops the kept report answers of a workspace: after every domain event, after every saved command (a restore sends no event), and after a posting that sends none (a cost run). */
export function evictReportCaches(workspaceId: string): void {
  for (const invalidate of reportCacheInvalidators) {
    try {
      invalidate(workspaceId);
    } catch (err) {
      logger.warn('report cache invalidator failed', {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Bounded LRU-ish in-process read-model / report-cache watermark updated by the internal
 * domain-event subscriber (#1073 EVT-1). Report caches and read models can include
 * `getWorkspaceEventWatermark(workspaceId)?.revision ?? 0` in their cache keys, or register
 * an eviction hook via `registerReportCacheInvalidator`.
 */
export function recordWorkspaceEventWatermark(envelope: DomainEventEnvelope): WorkspaceEventWatermark {
  const existing = workspaceWatermarks.get(envelope.workspaceId);
  const next: WorkspaceEventWatermark = {
    workspaceId: envelope.workspaceId,
    revision: (existing?.revision ?? 0) + 1,
    lastEventId: envelope.id,
    lastEventType: envelope.type,
    occurredAt: envelope.occurredAt,
  };
  if (workspaceWatermarks.has(envelope.workspaceId)) {
    workspaceWatermarks.delete(envelope.workspaceId);
  } else if (workspaceWatermarks.size >= MAX_TRACKED_WORKSPACES) {
    const oldest = workspaceWatermarks.keys().next().value;
    if (oldest) workspaceWatermarks.delete(oldest);
  }
  workspaceWatermarks.set(envelope.workspaceId, next);

  evictReportCaches(envelope.workspaceId);
  return next;
}

export function getWorkspaceEventWatermark(workspaceId: string): WorkspaceEventWatermark | null {
  return workspaceWatermarks.get(workspaceId) ?? null;
}

export function clearWorkspaceEventWatermarks(): void {
  workspaceWatermarks.clear();
}

function extractApprovalNotice(envelope: DomainEventEnvelope): {
  invoiceId: string;
  event: ApprovalEvent;
  invoiceSnapshot?: Record<string, unknown>;
} | null {
  const raw = isPlainRecord(envelope.payload) ? envelope.payload.approvalNotice : undefined;
  if (!isPlainRecord(raw)) return null;
  const invoiceId = typeof raw.invoiceId === 'string' && raw.invoiceId ? raw.invoiceId : envelope.entityId;
  const ev = raw.event;
  if (!invoiceId || (ev !== 'requested' && ev !== 'approved' && ev !== 'rejected')) return null;
  const invoiceSnapshot = isPlainRecord(raw.invoiceSnapshot) ? raw.invoiceSnapshot : undefined;
  return { invoiceId, event: ev, ...(invoiceSnapshot ? { invoiceSnapshot } : {}) };
}

function resolvePaymentId(envelope: DomainEventEnvelope): string | null {
  if (envelope.type !== 'payment.received' && envelope.type !== 'payment.made') return null;
  const rawId = isPlainRecord(envelope.payload) && typeof envelope.payload.paymentId === 'string' && envelope.payload.paymentId
    ? envelope.payload.paymentId
    : envelope.entityId;
  return rawId || null;
}

/**
 * Records SBX-1 `EffectIntent` metadata for domain events derived from a command execution so
 * sandbox drafts (`prepareDraftStep`) and accepted replays (`replayReviewedStep`) describe the
 * exact outside effects that internal subscribers will perform once committed (#1073 EVT-1).
 */
export function recordDomainEventEffectIntents(
  db: Firestore,
  workspace: DocumentData | undefined,
  envelopes: readonly DomainEventEnvelope[],
  input: unknown,
  result: unknown,
): void {
  if (envelopes.length === 0) return;
  const intents: EffectIntent[] = [];
  const ws = workspace ?? {};
  const res = isPlainRecord(result) ? result : {};
  const inp = isPlainRecord(input) ? input : {};

  for (const envelope of envelopes) {
    const approval = extractApprovalNotice(envelope);
    if (approval) {
      intents.push({
        kind: 'notification',
        action: approval.event === 'requested' ? 'approval.requested' : 'approval.decided',
        target: approval.invoiceId,
      });
    }

    const paymentId = resolvePaymentId(envelope);
    if (paymentId && isPlainRecord(res.payment)) {
      const paymentDoc: DocumentData = { ...res.payment, id: paymentId };
      const remittance = Boolean(inp.sendRemittance || (isPlainRecord(envelope.payload) && envelope.payload.sendRemittance === true));
      intents.push(...paymentEffectIntents(ws, paymentDoc, { remittance }));
    }
  }

  if (intents.length > 0) {
    recordEffectIntents(db, intents);
  }
}

async function handleApprovalNotificationEvent(db: Firestore, envelope: DomainEventEnvelope): Promise<void> {
  const approval = extractApprovalNotice(envelope);
  if (!approval) return;
  let invoice = approval.invoiceSnapshot;
  if (!invoice) {
    const invSnap = await db.collection('invoices').doc(approval.invoiceId).get();
    invoice = invSnap.data();
  }
  if (!invoice || invoice.workspaceId !== envelope.workspaceId) return;
  await notifyApproval(db, {
    workspaceId: envelope.workspaceId,
    invoiceId: approval.invoiceId,
    invoice,
    event: approval.event,
    actorUid: envelope.actorUid,
  });
}

async function handlePaymentSideEffectsEvent(
  db: Firestore,
  envelope: DomainEventEnvelope,
): Promise<string | undefined> {
  const paymentId = resolvePaymentId(envelope);
  if (!paymentId) return undefined;
  const paySnap = await db.collection('payments').doc(paymentId).get();
  const payment = paySnap.data();
  if (!payment || payment.workspaceId !== envelope.workspaceId) return undefined;
  const sendRemittance = isPlainRecord(envelope.payload) && envelope.payload.sendRemittance === true;
  const recordedAlone = isPlainRecord(envelope.payload) && envelope.payload.recordedAlone === true;
  const actorUid = envelope.actorUid && envelope.actorUid !== 'system' ? envelope.actorUid : undefined;
  const out = await afterPaymentRecorded(db, { ...payment, id: paymentId }, actorUid,
    { remittance: sendRemittance, ...(recordedAlone ? { thankYou: false } : {}) });
  return typeof out === 'string' ? out : undefined;
}

/**
 * Runs fast local internal subscribers immediately after the owning DB transaction commits so
 * notifications, thank-you/remittance emails, and `{ remittance }` response fields complete
 * deterministically before returning HTTP 200, while returning completed subscriber IDs so the
 * detached `outboxEvents` drain skips re-running them (and retries any that threw).
 */
export async function runImmediateInternalSubscribers(
  db: Firestore,
  envelopes: readonly DomainEventEnvelope[],
): Promise<{
  fields: Record<string, unknown>;
  preCompletedByEvent: Map<string, string[]>;
}> {
  const fields: Record<string, unknown> = {};
  const preCompletedByEvent = new Map<string, string[]>();
  if (db.sandboxId || envelopes.length === 0) return { fields, preCompletedByEvent };

  for (const envelope of envelopes) {
    const done: string[] = [INTERNAL_WATERMARK_SUBSCRIBER_ID];

    if (extractApprovalNotice(envelope)) {
      try {
        await handleApprovalNotificationEvent(db, envelope);
        done.push(INTERNAL_APPROVAL_SUBSCRIBER_ID);
      } catch (err) {
        logger.warn('immediate approval notification subscriber deferred to outbox retry', {
          eventId: envelope.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (envelope.type === 'payment.received' || envelope.type === 'payment.made') {
      try {
        const remittance = await handlePaymentSideEffectsEvent(db, envelope);
        if (isPlainRecord(envelope.payload) && envelope.payload.sendRemittance === true) {
          fields.remittance = remittance;
        }
        done.push(INTERNAL_PAYMENT_SUBSCRIBER_ID);
      } catch (err) {
        logger.warn('immediate payment side-effect subscriber deferred to outbox retry', {
          eventId: envelope.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    preCompletedByEvent.set(envelope.id, done);
  }

  return { fields, preCompletedByEvent };
}

/**
 * Wires built-in internal LedgerFlow subscribers onto a `DomainEventBus` so crash-recovery sweeps
 * and `dispatchOutboxEventById` execute the exact same decoupled side effects (#1073 §2 EVT-1).
 */
export function registerInternalDomainSubscribers(bus: DomainEventBus): void {
  bus.subscribe('*', INTERNAL_WATERMARK_SUBSCRIBER_ID, (envelope) => {
    recordWorkspaceEventWatermark(envelope);
  });

  bus.subscribe(
    ['invoice.created', 'invoice.updated', 'invoice.posted', 'journal.posted'],
    INTERNAL_APPROVAL_SUBSCRIBER_ID,
    async (envelope, ctx) => {
      await handleApprovalNotificationEvent(ctx.db, envelope);
    },
  );

  bus.subscribe(
    ['payment.received', 'payment.made'],
    INTERNAL_PAYMENT_SUBSCRIBER_ID,
    async (envelope, ctx) => {
      await handlePaymentSideEffectsEvent(ctx.db, envelope);
    },
  );

  extensionRegistry.bindEventHandlers(bus, {
    runInTransaction: (db, fn) => db.runTransaction(fn),
  });
}
