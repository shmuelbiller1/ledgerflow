import { randomUUID } from 'node:crypto';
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
  'journal.deleted',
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

/**
 * Mapping from registered command names (`src/server/commands/*`) to first-class domain event types.
 * Commands whose event type depends on input/result fields (`document.post`, `payment.receive`,
 * `contact.delete`, `reconciliations.clear`) are refined in `resolveImplicitEvents` below.
 */
const COMMAND_EVENT_MAP: Readonly<Record<string, DomainEventType>> = {
  'invoice.create': 'invoice.created',
  'invoice.update': 'invoice.updated',
  'invoice.post': 'invoice.posted',
  'invoice.void': 'invoice.voided',
  'invoice.delete': 'invoice.deleted',
  'invoice.writeoff': 'invoice.updated',
  'invoice.writeoffreverse': 'invoice.updated',
  'invoice.spread': 'invoice.updated',
  'invoice.spreadundo': 'invoice.updated',
  'bill.create': 'bill.created',
  'bill.update': 'bill.updated',
  'bill.post': 'bill.posted',
  'bill.void': 'bill.voided',
  'bill.delete': 'bill.deleted',
  'bill.spread': 'bill.updated',
  'bill.spreadundo': 'bill.updated',
  'payment.receive': 'payment.received',
  'payment.make': 'payment.made',
  'payment.apply': 'payment.applied',
  'payment.creditapply': 'payment.applied',
  'payment.creditsautoapply': 'payment.applied',
  'payment.creditrefund': 'payment.applied',
  'payment.deposit': 'payment.applied',
  'payment.void': 'payment.voided',
  'reconciliations.banklinepay': 'payment.received',
  'journal.create': 'journal.posted',
  'journal.post': 'journal.posted',
  'journal.bulk': 'journal.posted',
  'journal.intercompany': 'journal.posted',
  'journal.edit': 'journal.edited',
  'journal.recategorize': 'journal.edited',
  'journal.batchupdate': 'journal.edited',
  'journal.reverse': 'journal.reversed',
  'journal.delete': 'journal.deleted',
  'period.close': 'period.closed',
  'period.relock': 'period.closed',
  'period.reopen': 'period.reopened',
  'period.unlock': 'period.reopened',
  'period.yearclose': 'fiscal_year.closed',
  'period.fiscalclose': 'fiscal_year.closed',
  'period.depreciation': 'asset.depreciated',
  'reconciliations.complete': 'reconciliation.completed',
  'reconciliations.reconcile': 'reconciliation.completed',
  'reconciliation.complete': 'reconciliation.completed',
  'reconciliation.reopen': 'reconciliation.reopened',
  'customer.create': 'customer.created',
  'customer.update': 'customer.updated',
  'customer.delete': 'customer.deleted',
  'vendor.create': 'vendor.created',
  'vendor.update': 'vendor.updated',
  'vendor.delete': 'vendor.deleted',
  'asset.create': 'asset.created',
  'asset.placeservice': 'asset.created',
  'asset.costaddition': 'asset.created',
  'asset.dispose': 'asset.disposed',
  'asset.transfer': 'asset.transferred',
  'asset.depreciate': 'asset.depreciated',
  'payroll.run': 'payroll.posted',
  'payroll.posting': 'payroll.posted',
  'payroll.import': 'payroll.posted',
  'payroll.post': 'payroll.posted',
  'tax.file': 'tax_return.filed',
  'taxreturn.file': 'tax_return.filed',
};

/** Ephemeral telemetry and credential-lifecycle commands that should never stage outbox events. */
const SUPPRESSED_OUTBOX_COMMANDS = new Set<string>([
  'presence.beat',
  'presence.leave',
  'auditlog.append',
  'apikey.provision',
  'apikey.revoke',
  'apikey.revokepersonal',
  'user.aikeyset',
  'user.aikeyremove',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function coerceDomainEventType(candidate: string): DomainEventType {
  const parsed = DomainEventTypeSchema.safeParse(candidate);
  return parsed.success ? parsed.data : 'command.committed';
}

function allocateOutboxEventId(
  db: Firestore,
  index: number,
  allocateEventId?: (index: number) => string,
): string {
  if (allocateEventId) return allocateEventId(index);
  return commandStageId(db, 'outboxEvents', () => `evt_${randomUUID().replace(/-/g, '')}`);
}

function resolveDynamicEventType(
  commandName: string,
  input: unknown,
  result: unknown,
): DomainEventType {
  if (commandName === 'payment.receive' && isPlainRecord(result) && isPlainRecord(result.payment)) {
    if (result.payment.direction === 'made') return 'payment.made';
    return 'payment.received';
  }
  if (commandName === 'document.post' && isPlainRecord(input)) {
    const collection = String(input.collection ?? '');
    const action = String(input.action ?? '');
    if (collection === 'invoices') return action === 'delete' ? 'invoice.deleted' : 'invoice.posted';
    if (collection === 'bills') return action === 'delete' ? 'bill.deleted' : 'bill.posted';
    return 'command.committed';
  }
  if (commandName === 'reconciliations.clear' && isPlainRecord(result) && result.undo === true) {
    return 'reconciliation.reopened';
  }
  return COMMAND_EVENT_MAP[commandName] ?? 'command.committed';
}

/**
 * Handles registered commands whose underlying service writes its own audit log (returning `null`
 * from `command.audit`), such as `document.post` deletions and `contact.delete` removals.
 */
function deriveAuditlessCommandEvents(
  commandName: string,
  input: unknown,
  result: unknown,
): CommandEmittedEvent[] {
  if (commandName === 'document.post' && isPlainRecord(input) && isPlainRecord(result) && result.committed === true) {
    const collection = String(input.collection ?? '');
    const docId = String(input.docId ?? '');
    if (!docId) return [];
    const type = resolveDynamicEventType(commandName, input, result);
    return [{
      type,
      entityType: collection || 'document',
      entityId: docId,
      payload: { action: String(input.action ?? 'post') },
    }];
  }
  if (commandName === 'contact.delete' && isPlainRecord(input) && !input.checkOnly) {
    const side = String(input.side ?? '');
    const entityId = String(input.id ?? '');
    if (!entityId || (side !== 'customer' && side !== 'vendor')) return [];
    return [{
      type: side === 'customer' ? 'customer.deleted' : 'vendor.deleted',
      entityType: side,
      entityId,
      payload: { action: `${side.toUpperCase()}_DELETED` },
    }];
  }
  return [];
}

export interface DeriveDomainEventsContext {
  db: Firestore;
  workspaceId: string;
  actor: string;
  operationId?: string;
  occurredAt?: string;
  /**
   * Optional per-execution allocator so retries of the same serializable transaction reuse the
   * same `evt_*` ID while genuinely new executions (including after `IMPLICIT_REPLAY_WINDOW_MS`)
   * receive fresh, distinct `evt_*` IDs.
   */
  allocateEventId?: (index: number) => string;
}

/**
 * Derives zero or more typed `DomainEventEnvelope` records for a committed command execution.
 * Person-scoped commands and no-op executions emit nothing.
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

  const effectiveExplicit = explicitList.length > 0
    ? explicitList
    : summaries.length === 0
      ? deriveAuditlessCommandEvents(command.name, input, result)
      : [];

  if (effectiveExplicit.length > 0) {
    return effectiveExplicit.map((emitted, index) => ({
      id: allocateOutboxEventId(ctx.db, index, ctx.allocateEventId),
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
  const mappedType = resolveDynamicEventType(command.name, input, result);

  return summaries.map((summary, index) => ({
    id: allocateOutboxEventId(ctx.db, index, ctx.allocateEventId),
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
