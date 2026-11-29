import type { DomainEventBus } from './outboxDispatcher';
import type { DomainEventEnvelope, DomainEventType } from './domainEvents';

/** Accounting mutation events that invalidate cached workspace report / balance read models. */
const LEDGER_AFFECTING_EVENTS = new Set<DomainEventType>([
  'invoice.created',
  'invoice.posted',
  'invoice.voided',
  'invoice.deleted',
  'invoice.updated',
  'bill.created',
  'bill.posted',
  'bill.voided',
  'bill.deleted',
  'bill.updated',
  'payment.received',
  'payment.made',
  'payment.applied',
  'payment.voided',
  'payment.refunded',
  'payment.deposited',
  'journal.posted',
  'journal.edited',
  'journal.reversed',
  'journal.deleted',
  'period.closed',
  'period.reopened',
  'fiscal_year.closed',
  'reconciliation.completed',
  'reconciliation.reopened',
  'asset.created',
  'asset.disposed',
  'asset.transferred',
  'asset.depreciated',
  'payroll.posted',
  'tax_return.filed',
]);

export interface WorkspaceEventWatermark {
  lastEventId: string;
  lastEventType: DomainEventType;
  occurredAt: string;
  generation: number;
}

const workspaceWatermarks = new Map<string, WorkspaceEventWatermark>();
const MAX_TRACKED_WORKSPACES = 2_000;

/**
 * Returns the latest in-process ledger mutation watermark observed via the transactional outbox
 * for a workspace, allowing read caches and developer diagnostics to detect stale projections
 * without coupling core money services to cache layers.
 */
export function getWorkspaceEventWatermark(workspaceId: string): WorkspaceEventWatermark | undefined {
  return workspaceWatermarks.get(workspaceId);
}

export function clearWorkspaceEventWatermarks(): void {
  workspaceWatermarks.clear();
}

export function recordWorkspaceEventWatermark(envelope: DomainEventEnvelope): void {
  if (!LEDGER_AFFECTING_EVENTS.has(envelope.type)) return;
  const prev = workspaceWatermarks.get(envelope.workspaceId);
  if (prev?.lastEventId === envelope.id) return;
  if (!prev && workspaceWatermarks.size >= MAX_TRACKED_WORKSPACES) {
    const oldestKey = workspaceWatermarks.keys().next().value;
    if (oldestKey !== undefined) workspaceWatermarks.delete(oldestKey);
  }
  workspaceWatermarks.set(envelope.workspaceId, {
    lastEventId: envelope.id,
    lastEventType: envelope.type,
    occurredAt: envelope.occurredAt,
    generation: (prev?.generation ?? 0) + 1,
  });
}

/**
 * Registers built-in internal domain event subscribers on a `DomainEventBus`.
 * Because each subscriber has its own checkpoint in `outboxEvents.completedSubscribers`, a slow or
 * failing external webhook never blocks or re-runs internal subscribers.
 */
export function registerInternalDomainSubscribers(bus: DomainEventBus): () => void {
  return bus.subscribe('*', 'internal.report_cache_watermark', (envelope) => {
    recordWorkspaceEventWatermark(envelope);
  });
}
