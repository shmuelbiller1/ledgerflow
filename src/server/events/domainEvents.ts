import { randomUUID } from 'node:crypto';
import { nonempty, id200, unknownDict, z } from '../../lib/validation';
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
  'payment.refunded',
  'payment.deposited',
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
  id: nonempty.max(160),
  type: DomainEventTypeSchema,
  version: z.literal(1),
  workspaceId: id200,
  actorUid: id200,
  commandName: nonempty.max(120),
  entityType: nonempty.max(120),
  entityId: nonempty.max(300),
  occurredAt: nonempty,
  idempotencyKey: z.string().max(200).optional(),
  payload: unknownDict,
});

export type DomainEventEnvelope = z.infer<typeof DomainEventEnvelopeSchema>;

/**
 * Mapping from registered command names (`src/server/commands/*`) to first-class domain event types.
 * Commands whose event type depends on input/result fields (`document.post`, `payment.receive`,
 * `contact.delete`, `reconciliations.clear`) are refined in `resolveImplicitEvents` below.
 */
const EVENT_COMMANDS: Partial<Record<DomainEventType, readonly string[]>> = {
  'invoice.created': ['invoice.create'],
  'invoice.updated': ['invoice.update', 'invoice.writeoff', 'invoice.writeoffreverse', 'invoice.spread', 'invoice.spreadundo'],
  'invoice.posted': ['invoice.post'],
  'invoice.voided': ['invoice.void'],
  'invoice.deleted': ['invoice.delete'],
  'bill.created': ['bill.create'],
  'bill.updated': ['bill.update', 'bill.spread', 'bill.spreadundo'],
  'bill.posted': ['bill.post'],
  'bill.voided': ['bill.void'],
  'bill.deleted': ['bill.delete'],
  'payment.received': ['payment.receive', 'reconciliations.banklinepay'],
  'payment.made': ['payment.make'],
  'payment.applied': ['payment.apply', 'payment.creditapply', 'payment.creditsautoapply'],
  'payment.refunded': ['payment.creditrefund'],
  'payment.deposited': ['payment.deposit'],
  'payment.voided': ['payment.void'],
  'journal.posted': ['journal.create', 'journal.post', 'journal.bulk', 'journal.intercompany', 'period.fxrevaluation'],
  'journal.edited': ['journal.edit', 'journal.recategorize', 'journal.batchupdate'],
  'journal.reversed': ['journal.reverse', 'payroll.undo', 'period.fxrevaluationundo'],
  'journal.deleted': ['journal.delete'],
  'period.closed': ['period.close', 'period.relock'],
  'period.reopened': ['period.reopen', 'period.unlock'],
  'fiscal_year.closed': ['period.yearclose', 'period.fiscalclose'],
  'reconciliation.completed': ['reconciliations.complete', 'reconciliations.reconcile', 'reconciliation.complete'],
  'reconciliation.reopened': ['reconciliation.reopen'],
  'customer.created': ['customer.create'],
  'customer.updated': ['customer.update'],
  'customer.deleted': ['customer.delete'],
  'vendor.created': ['vendor.create'],
  'vendor.updated': ['vendor.update'],
  'vendor.deleted': ['vendor.delete'],
  'asset.created': ['asset.create', 'asset.placeservice', 'asset.costaddition'],
  'asset.disposed': ['asset.dispose'],
  'asset.transferred': ['asset.transfer'],
  'asset.depreciated': ['asset.depreciate', 'period.depreciation'],
  'payroll.posted': ['payroll.run', 'payroll.approve', 'payroll.posting', 'payroll.import', 'payroll.post'],
  'tax_return.filed': ['tax.file', 'taxreturn.file'],
};

const COMMAND_EVENT_MAP: Readonly<Record<string, DomainEventType>> = Object.freeze(
  Object.fromEntries(
    Object.entries(EVENT_COMMANDS).flatMap(([eventType, commands]) =>
      (commands ?? []).map(cmd => [cmd, eventType as DomainEventType]),
    ),
  ),
);

/** Ephemeral telemetry, meta-webhook, and credential-lifecycle commands that should never stage outbox events. */
const SUPPRESSED_OUTBOX_COMMANDS = new Set<string>([
  'presence.beat',
  'presence.leave',
  'auditlog.append',
  'apikey.provision',
  'apikey.rename',
  'apikey.revoke',
  'apikey.revokepersonal',
  'user.aikeyset',
  'user.aikeyremove',
  'payroll.posting',
  'payroll.approval',
  'webhook.create',
  'webhook.update',
  'webhook.delete',
  'webhook.test',
  'webhook.replay',
  'webhook.rotatesecret',
  'integration.sync',
  'integration.retryexception',
  'integration.dismissexception',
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
  if (commandName === 'reconciliations.banklinepay' && isPlainRecord(result)) {
    if (result.direction === 'made') return 'payment.made';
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
 * from `command.audit`), including payment applications/voids, period closes/reopens/depreciation/FX,
 * fixed-asset lifecycle commands, document adjustments, payroll runs, tax filings, and batch journal updates.
 */
function deriveAuditlessCommandEvents(
  commandName: string,
  input: unknown,
  result: unknown,
): CommandEmittedEvent[] {
  const inp = isPlainRecord(input) ? input : {};
  const res = isPlainRecord(result) ? result : {};

  // Service-level idempotent replays or explicit no-ops never emit duplicate domain events.
  if (res.replayed === true || res.noop === true || res.unchanged === true) {
    return [];
  }

  if (commandName === 'document.post' && res.committed === true) {
    const collection = String(inp.collection ?? '');
    const docId = String(inp.docId ?? '');
    if (!docId) return [];
    const type = resolveDynamicEventType(commandName, input, result);
    const approval = isPlainRecord(res.approvalNotice) && typeof res.approvalNotice.invoiceId === 'string' && typeof res.approvalNotice.event === 'string'
      ? {
          approvalNotice: {
            invoiceId: res.approvalNotice.invoiceId,
            event: res.approvalNotice.event,
            ...(isPlainRecord(res.approvalNotice.invoiceSnapshot) ? { invoiceSnapshot: res.approvalNotice.invoiceSnapshot } : {}),
          },
        }
      : {};
    return [{
      type,
      entityType: collection || 'document',
      entityId: docId,
      payload: { action: String(inp.action ?? 'post'), ...approval },
    }];
  }
  if (commandName === 'contact.delete' && !inp.checkOnly) {
    const side = String(inp.side ?? '');
    const entityId = String(inp.id ?? '');
    if (!entityId || (side !== 'customer' && side !== 'vendor')) return [];
    return [{
      type: side === 'customer' ? 'customer.deleted' : 'vendor.deleted',
      entityType: side,
      entityId,
      payload: { action: `${side.toUpperCase()}_DELETED` },
    }];
  }

  // Payments & credits (`src/server/commands/payments.ts`)
  if (commandName === 'payment.apply') {
    const paymentId = String(inp.paymentId ?? res.paymentId ?? '');
    if (!paymentId) return [];
    return [{
      type: 'payment.applied',
      entityType: 'payment',
      entityId: paymentId,
      payload: {
        allocationsCount: Array.isArray(inp.allocations) ? inp.allocations.length : 0,
        ...(typeof res.appliedCents === 'number' ? { appliedCents: res.appliedCents } : {}),
        ...(typeof res.currency === 'string' ? { currency: res.currency } : {}),
      },
    }];
  }
  if (commandName === 'payment.creditapply') {
    const creditId = String(inp.creditId ?? '');
    if (!creditId) return [];
    return [{
      type: 'payment.applied',
      entityType: 'credit',
      entityId: creditId,
      payload: { kind: inp.kind, documentId: inp.documentId, amountCents: inp.amountCents, currency: res.currency ?? inp.currency },
    }];
  }
  if (commandName === 'payment.creditrefund') {
    const creditId = String(inp.creditId ?? '');
    if (!creditId) return [];
    return [{
      type: 'payment.refunded',
      entityType: 'credit',
      entityId: creditId,
      payload: {
        kind: inp.kind,
        amountCents: inp.amountCents,
        cashAccountId: inp.cashAccountId,
        currency: res.currency ?? inp.currency,
        ...(typeof res.transactionId === 'string' ? { transactionId: res.transactionId } : {}),
      },
    }];
  }
  if (commandName === 'payment.creditsautoapply') {
    const apps = Array.isArray(res.applications) ? res.applications : [];
    const totalCents = typeof res.totalCents === 'number' ? res.totalCents : 0;
    if (apps.length === 0 || totalCents <= 0) return [];
    const currencyTotals = Array.isArray(res.currencyTotals) ? res.currencyTotals : [];
    return [{
      type: 'payment.applied',
      entityType: 'credit',
      entityId: String(inp.partyId ?? 'workspace'),
      // The legacy total spans currencies on multi-currency books. Preserve it for compatibility
      // and provide the amounts grouped in the currencies the credits were actually settled in.
      payload: { kind: inp.kind, applicationsCount: apps.length, totalCents, currencyTotals },
    }];
  }
  if (commandName === 'payment.deposit') {
    const entityId = String(res.depositId ?? res.transactionId ?? inp.bankAccountId ?? '');
    if (!entityId) return [];
    return [{
      type: 'payment.deposited',
      entityType: 'deposit',
      entityId,
      payload: {
        paymentCount: Array.isArray(inp.paymentIds) ? inp.paymentIds.length : 0,
        ...(typeof res.totalCents === 'number' ? { totalCents: res.totalCents } : {}),
        currency: res.currency ?? inp.currency,
        ...(typeof inp.bankAccountId === 'string' ? { bankAccountId: inp.bankAccountId } : {}),
      },
    }];
  }
  if (commandName === 'payment.void') {
    const paymentId = String(inp.paymentId ?? '');
    if (!paymentId) return [];
    return [{
      type: 'payment.voided',
      entityType: 'payment',
      entityId: paymentId,
      payload: { ...(typeof inp.reason === 'string' && inp.reason ? { reason: inp.reason } : {}) },
    }];
  }

  // Accounting periods (`src/server/commands/periods.ts`)
  if (commandName === 'period.close') {
    const month = String(inp.month ?? res.month ?? '');
    if (!month) return [];
    return [{
      type: 'period.closed',
      entityType: 'period',
      entityId: month,
      payload: { month, mode: inp.mode },
    }];
  }
  if (commandName === 'period.reopen') {
    const month = String(inp.month ?? res.month ?? '');
    if (!month) return [];
    return [{
      type: 'period.reopened',
      entityType: 'period',
      entityId: month,
      payload: { month, reason: inp.reason },
    }];
  }
  if (commandName === 'period.unlock') {
    const fromDate = String(inp.fromDate ?? '');
    const toDate = String(inp.toDate ?? '');
    if (!fromDate || !toDate) return [];
    return [{
      type: 'period.reopened',
      entityType: 'period',
      entityId: `${fromDate}..${toDate}`,
      payload: { fromDate, toDate },
    }];
  }
  if (commandName === 'period.relock') {
    return [{
      type: 'period.closed',
      entityType: 'period',
      entityId: 'relock',
      payload: { action: 'PERIOD_RELOCKED' },
    }];
  }
  if (commandName === 'period.depreciation') {
    const txId = typeof res.transactionId === 'string' && res.transactionId ? res.transactionId : null;
    if (!txId) return [];
    return [{
      type: 'asset.depreciated',
      entityType: 'period',
      entityId: String(inp.month ?? res.month ?? txId),
      payload: { transactionId: txId, totalCents: res.totalCents, currency: res.currency ?? inp.currency, assets: res.assets },
    }];
  }
  if (commandName === 'period.fxrevaluation') {
    if (res.posted !== true) return [];
    const date = String(res.date ?? inp.date ?? 'fx');
    return [{
      type: 'journal.posted',
      entityType: 'fxRevaluation',
      entityId: String(res.transactionId ?? date),
      payload: { date },
    }];
  }
  if (commandName === 'period.fxrevaluationundo') {
    const date = String(inp.date ?? res.date ?? 'fx');
    return [{
      type: 'journal.reversed',
      entityType: 'fxRevaluation',
      entityId: String(res.transactionId ?? date),
      payload: { date },
    }];
  }

  // Fixed assets (`src/areas/assets/commands/assets.ts`)
  if (commandName === 'asset.dispose' || commandName === 'asset.transfer' || commandName === 'asset.placeservice' || commandName === 'asset.costaddition') {
    const assetId = String(inp.assetId ?? res.assetId ?? '');
    if (!assetId) return [];
    return [{
      type: COMMAND_EVENT_MAP[commandName] ?? 'command.committed',
      entityType: 'asset',
      entityId: assetId,
      payload: { command: commandName, ...(typeof res.transactionId === 'string' ? { transactionId: res.transactionId } : {}) },
    }];
  }

  // Document adjustments (`src/server/commands/documentAdjustments.ts`)
  if (commandName === 'invoice.writeoff' || commandName === 'invoice.writeoffreverse' || commandName === 'invoice.spread' || commandName === 'invoice.spreadundo') {
    const invoiceId = String(inp.invoiceId ?? '');
    if (!invoiceId) return [];
    return [{
      type: 'invoice.updated',
      entityType: 'invoice',
      entityId: invoiceId,
      payload: { adjustment: commandName },
    }];
  }
  if (commandName === 'bill.spread' || commandName === 'bill.spreadundo') {
    const billId = String(inp.billId ?? '');
    if (!billId) return [];
    return [{
      type: 'bill.updated',
      entityType: 'bill',
      entityId: billId,
      payload: { adjustment: commandName },
    }];
  }

  // Payroll (`src/server/commands/payroll.ts`) & Tax (`src/areas/tax/commands/tagAndTax.ts`)
  if (commandName === 'payroll.run') {
    if (res.awaitingApproval === true) return [];
    const payRunId = String(res.payRunId ?? inp.date ?? '');
    if (!payRunId) return [];
    return [{
      type: 'payroll.posted',
      entityType: 'payRun',
      entityId: payRunId,
      payload: { date: inp.date, grossCents: res.grossCents, netCents: res.netCents, currency: res.currency ?? inp.currency },
    }];
  }
  if (commandName === 'payroll.approve') {
    const payRunId = String(inp.payRunId ?? res.payRunId ?? '');
    if (!payRunId) return [];
    return [{
      type: 'payroll.posted',
      entityType: 'payRun',
      entityId: payRunId,
      payload: {
        approved: true,
        ...(typeof res.date === 'string' ? { date: res.date } : {}),
        ...(typeof res.costCents === 'number' ? { costCents: res.costCents } : {}),
        ...(typeof res.currency === 'string' ? { currency: res.currency } : {}),
      },
    }];
  }
  if (commandName === 'payroll.undo') {
    if (res.withdrawn === true) return [];
    const payRunId = String(inp.payRunId ?? '');
    if (!payRunId) return [];
    const ledgerTransaction = isPlainRecord(res.ledgerTransaction) ? res.ledgerTransaction : {};
    return [{
      type: 'journal.reversed',
      entityType: 'payRun',
      entityId: payRunId,
      payload: {
        undone: true,
        ...(typeof res.date === 'string' ? { date: res.date } : {}),
        ...(typeof res.totalAmountCents === 'number' ? { totalAmountCents: res.totalAmountCents } : {}),
        ...(typeof ledgerTransaction.currency === 'string' ? { currency: ledgerTransaction.currency } : {}),
      },
    }];
  }
  if (commandName === 'tax.file') {
    const returnId = String(res.id ?? res.returnId ?? `${inp.startDate ?? ''}..${inp.endDate ?? ''}`);
    return [{
      type: 'tax_return.filed',
      entityType: 'taxReturn',
      entityId: returnId,
      payload: { startDate: inp.startDate, endDate: inp.endDate, registration: inp.registration },
    }];
  }

  // Multi-entry journal operations (`src/server/commands/transactions.ts`)
  if (commandName === 'journal.recategorize') {
    const changes = Array.isArray(inp.changes) ? inp.changes : [];
    if (changes.length === 0) return [];
    const firstId = isPlainRecord(changes[0]) ? String(changes[0].id ?? 'batch') : 'batch';
    return [{
      type: 'journal.edited',
      entityType: 'transaction',
      entityId: firstId,
      payload: { count: changes.length },
    }];
  }
  if (commandName === 'journal.batchupdate') {
    const updated = typeof res.updated === 'number' ? res.updated : 0;
    if (updated <= 0) return [];
    const updates = Array.isArray(inp.updates) ? inp.updates : [];
    const firstId = isPlainRecord(updates[0]) ? String(updates[0].id ?? 'batch') : 'batch';
    return [{
      type: 'journal.edited',
      entityType: 'transaction',
      entityId: firstId,
      payload: { updated },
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
  /** The step was recorded by an app alone, with no person in it: sending email waits. */
  recordedAlone?: boolean;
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
  const res = isPlainRecord(result) ? result : {};
  const inp = isPlainRecord(input) ? input : {};
  const approvalExtra = isPlainRecord(res.approvalNotice)
    && typeof res.approvalNotice.invoiceId === 'string'
    && typeof res.approvalNotice.event === 'string'
    ? {
        approvalNotice: {
          invoiceId: res.approvalNotice.invoiceId,
          event: res.approvalNotice.event,
          ...(isPlainRecord(res.approvalNotice.invoiceSnapshot) ? { invoiceSnapshot: res.approvalNotice.invoiceSnapshot } : {}),
        },
      }
    : {};
  const paymentExtra = (command.name === 'payment.receive' || command.name === 'reconciliations.banklinepay')
    ? {
      ...(typeof res.paymentId === 'string' && res.paymentId ? { paymentId: res.paymentId } : {}),
      ...(inp.sendRemittance === true ? { sendRemittance: true } : {}),
      ...(ctx.recordedAlone ? { recordedAlone: true } : {}),
    }
    : {};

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
      ...approvalExtra,
      ...paymentExtra,
    },
  }));
}
