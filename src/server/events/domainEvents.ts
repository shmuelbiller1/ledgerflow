import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AnyCommandDefinition, CommandAuditSummary, CommandEmittedEvent } from '../commands/types';
import type { Firestore } from '../db/firestore';
import { commandStageId } from '../db/pg/commandStage';

/**
 * Canonical catalog of domain events emitted through the transactional outbox (#1073 §2 EVT-1).
 * Subscribers and outbound webhooks subscribe to specific event types or `*` for all workspace events.
 */
export const DOMAIN_EVENT_TYPES = [
  'invoice.created',
  'invoice.updated',
  'invoice.posted',
  'invoice.voided',
  'invoice.deleted',
  'bill.created',
  'bill.updated',
  'bill.posted',
  'bill.voided',
  'bill.deleted',
  'payment.received',
  'payment.made',
  'payment.applied',
  'payment.voided',
  'journal.posted',
  'journal.edited',
  'journal.reversed',
  'period.closed',
  'period.reopened',
  'fiscal_year.closed',
  'reconciliation.completed',
  'reconciliation.reopened',
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'vendor.created',
  'vendor.updated',
  'vendor.deleted',
  'asset.created',
  'asset.disposed',
  'asset.transferred',
  'asset.depreciated',
  'payroll.posted',
  'tax_return.filed',
  'command.committed',
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export const DomainEventTypeSchema = z.enum(DOMAIN_EVENT_TYPES);

export const DomainEventEnvelopeSchema = z.object({
  id: z.string().min(1).max(160),
  type: DomainEventTypeSchema,
  version: z.literal(1),
  workspaceId: z.string().min(1).max(200),
  actorUid: z.string().min(1).max(200),
  commandName: z.string().min(1).max(120),
  entityType: z.string().min(1).max(120),
  entityId: z.string().min(1).max(300),
  occurredAt: z.string().min(1),
  idempotencyKey: z.string().max(200).optional(),
  payload: z.record(z.string(), z.unknown()),
});

export type DomainEventEnvelope = z.infer<typeof DomainEventEnvelopeSchema>;

/** Deterministic mapping from registered command names to first-class domain event types. */
const COMMAND_EVENT_MAP: Readonly<Record<string, DomainEventType>> = {
  'invoice.create': 'invoice.created',
  'invoice.update': 'invoice.updated',
  'invoice.post': 'invoice.posted',
  'invoice.void': 'invoice.voided',
  'invoice.delete': 'invoice.deleted',
  'bill.create': 'bill.created',
  'bill.update': 'bill.updated',
  'bill.post': 'bill.posted',
  'bill.void': 'bill.voided',
  'bill.delete': 'bill.deleted',
  'payment.receive': 'payment.received',
  'payment.make': 'payment.made',
  'payment.apply': 'payment.applied',
  'payment.void': 'payment.voided',
  'journal.post': 'journal.posted',
  'journal.edit': 'journal.edited',
  'journal.reverse': 'journal.reversed',
  'journal.intercompany': 'journal.posted',
  'period.close': 'period.closed',
  'period.reopen': 'period.reopened',
  'period.fiscalclose': 'fiscal_year.closed',
  'reconciliation.complete': 'reconciliation.completed',
  'reconciliation.reopen': 'reconciliation.reopened',
  'customer.create': 'customer.created',
  'customer.update': 'customer.updated',
  'customer.delete': 'customer.deleted',
  'vendor.create': 'vendor.created',
  'vendor.update': 'vendor.updated',
  'vendor.delete': 'vendor.deleted',
  'asset.create': 'asset.created',
  'asset.dispose': 'asset.disposed',
  'asset.transfer': 'asset.transferred',
  'asset.depreciate': 'asset.depreciated',
  'payroll.post': 'payroll.posted',
  'taxreturn.file': 'tax_return.filed',
};

/** Ephemeral / telemetry-only commands that should never stage outbox events. */
const SUPPRESSED_OUTBOX_COMMANDS = new Set<string>([
  'presence.beat',
  'presence.leave',
  'auditlog.append',
]);

function coerceDomainEventType(candidate: string): DomainEventType {
  const parsed = DomainEventTypeSchema.safeParse(candidate);
  return parsed.success ? parsed.data : 'command.committed';
}

function deterministicOutboxEventId(
  db: Firestore,
  workspaceId: string,
  commandName: string,
  operationId: string | undefined,
  index: number,
): string {
  if (operationId) {
    const digest = createHash('sha256')
      .update(`${workspaceId}:${commandName}:${operationId}:${index}`, 'utf8')
      .digest('hex')
      .slice(0, 32);
    return `evt_${digest}`;
  }
  return commandStageId(db, 'outboxEvents', () => `evt_${randomUUID().replace(/-/g, '')}`);
}

export interface DeriveDomainEventsContext {
  db: Firestore;
  workspaceId: string;
  actor: string;
  operationId?: string;
  occurredAt?: string;
}

/**
 * Derives zero or more typed `DomainEventEnvelope` records for a committed command execution.
 * Person-scoped commands and no-op executions (empty audit summaries and no explicit `emits`) emit nothing.
 */
export function deriveCommandDomainEvents(
  command: AnyCommandDefinition,
  ctx: DeriveDomainEventsContext,
  input: unknown,
  result: unknown,
  summaries: readonly CommandAuditSummary[],
): DomainEventEnvelope[] {
  if (command.scope === 'person') return [];
  if (!ctx.workspaceId || ctx.workspaceId.startsWith('person:')) return [];
  if (SUPPRESSED_OUTBOX_COMMANDS.has(command.name)) return [];

  const occurredAt = ctx.occurredAt ?? new Date().toISOString();
  const explicitRaw = command.emits?.(input, result);
  const explicitList: CommandEmittedEvent[] = Array.isArray(explicitRaw)
    ? explicitRaw
    : explicitRaw
      ? [explicitRaw]
      : [];

  if (explicitList.length > 0) {
    return explicitList.map((emitted, index) => ({
      id: deterministicOutboxEventId(ctx.db, ctx.workspaceId, command.name, ctx.operationId, index),
      type: coerceDomainEventType(emitted.type),
      version: 1,
      workspaceId: ctx.workspaceId,
      actorUid: ctx.actor,
      commandName: command.name,
      entityType: emitted.entityType,
      entityId: emitted.entityId,
      occurredAt,
      ...(ctx.operationId ? { idempotencyKey: ctx.operationId } : {}),
      payload: emitted.payload ?? {},
    }));
  }

  if (summaries.length === 0) return [];
  const mappedType = COMMAND_EVENT_MAP[command.name] ?? 'command.committed';

  return summaries.map((summary, index) => ({
    id: deterministicOutboxEventId(ctx.db, ctx.workspaceId, command.name, ctx.operationId, index),
    type: mappedType,
    version: 1,
    workspaceId: ctx.workspaceId,
    actorUid: ctx.actor,
    commandName: command.name,
    entityType: summary.entityType || command.name.split('.')[0] || 'record',
    entityId: summary.entityId || ctx.workspaceId,
    occurredAt,
    ...(ctx.operationId ? { idempotencyKey: ctx.operationId } : {}),
    payload: {
      action: summary.action,
      description: summary.description,
      ...(summary.details ? { details: summary.details } : {}),
    },
  }));
}
