import crypto from 'node:crypto';
import { z } from 'zod';
import { SecurityService } from '../../services/securityService';
import { commandStageId } from '../db/pg/commandStage';
import { DOMAIN_EVENT_TYPES } from '../events/domainEvents';
import {
  dispatchOutboxEventById,
  hasActiveOutboxLease,
  schedulePostCommitOutboxDrain,
  sweepPendingOutboxEvents,
  type OutboxDispatchOptions,
  type OutboxEventRecord,
} from '../events/outboxDispatcher';
import {
  generateWebhookSigningSecret,
  sendWebhookTestPing,
  validateWebhookTargetUrl,
  type PublicWebhookSubscription,
  type WebhookDeliveryDependencies,
  type WebhookDeliveryRecord,
  type WebhookEventFilter,
  type WebhookSubscriptionRecord,
} from '../events/webhookDeliveryService';
import type { HostResolver } from '../utils/safeFetch';
import { CommandRefusal } from '../utils/commandExecutor';
import type { AnyCommandDefinition, CommandDefinition } from './types';

export interface WebhookCommandRuntimeOverrides {
  resolver?: HostResolver;
  allowHttpForTests?: boolean;
  deliveryDeps?: WebhookDeliveryDependencies;
  dispatchOptions?: OutboxDispatchOptions;
}

let runtimeOverrides: WebhookCommandRuntimeOverrides = {};

/** Test seam allowing offline unit tests to supply deterministic DNS/fetch stubs for webhook commands. */
export function setWebhookCommandRuntimeOverridesForTests(overrides: WebhookCommandRuntimeOverrides): void {
  runtimeOverrides = overrides;
}

const WEBHOOK_EVENT_ENUM = ['*', ...DOMAIN_EVENT_TYPES] as const;
const WebhookEventChoiceSchema = z.enum(WEBHOOK_EVENT_ENUM);

function redactSubscription(record: WebhookSubscriptionRecord): PublicWebhookSubscription {
  const { signingSecretEncrypted: _redacted, ...rest } = record;
  void _redacted;
  return rest;
}

const OWNER_REFUSAL = {
  code: 'ROLE_REQUIRED',
  when: 'Your workspace role is not owner.',
  next: 'Ask a workspace owner to manage outbound webhook endpoints.',
};

const API_KEY_REFUSAL = {
  code: 'PERSON_ONLY',
  when: 'The request authenticated with an API key rather than a signed-in owner session.',
  next: 'Manage webhook destinations and signing secrets from an interactive owner session.',
};

export const webhookCreateInput = z.object({
  url: z.string().trim().min(8).max(1024),
  description: z.string().trim().max(240).optional(),
  events: z.array(WebhookEventChoiceSchema).min(1).max(50),
});

export const webhookUpdateInput = z.object({
  subscriptionId: z.string().trim().min(1).max(120),
  url: z.string().trim().min(8).max(1024).optional(),
  description: z.string().trim().max(240).optional(),
  events: z.array(WebhookEventChoiceSchema).min(1).max(50).optional(),
  enabled: z.boolean().optional(),
});

export const webhookIdInput = z.object({
  subscriptionId: z.string().trim().min(1).max(120),
});

export const webhookReplayInput = z.object({
  eventId: z.string().trim().min(1).max(160).optional(),
});

export const webhookCreateCommand: CommandDefinition<
  typeof webhookCreateInput,
  { subscription: PublicWebhookSubscription }
> = {
  name: 'webhook.create',
  input: webhookCreateInput,
  roles: ['owner'],
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  risk: 'high',
  describe: {
    sentence: 'Register an HTTPS webhook endpoint to receive HMAC-signed workspace domain events; do not use for private or internal network URLs.',
    example: {
      url: 'https://hooks.example.com/accounting-events',
      description: 'ERP invoice sync',
      events: ['invoice.posted', 'payment.received'],
    },
    refusals: [
      OWNER_REFUSAL,
      API_KEY_REFUSAL,
      {
        code: 'UNSAFE_WEBHOOK_TARGET',
        when: 'The target URL is non-HTTPS or resolves to a loopback, link-local, or private IP range.',
        next: 'Supply a publicly routable HTTPS endpoint.',
      },
    ],
  },
  async prepare(_ctx, input) {
    const normalizedUrl = await validateWebhookTargetUrl(input.url, {
      resolver: runtimeOverrides.resolver,
      allowHttpForTests: runtimeOverrides.allowHttpForTests,
    });
    return {
      normalizedUrl,
      subscriptionId: `whsub_${crypto.randomUUID().replace(/-/g, '')}`,
      signingSecret: generateWebhookSigningSecret(),
    };
  },
  async preview(_ctx, input) {
    return {
      title: 'Create webhook endpoint',
      lines: [
        `Destination: ${input.url}`,
        `Subscribed events: ${input.events.join(', ')}`,
      ],
    };
  },
  async handler(ctx, tx, input) {
    const prepared = (ctx.prepared ?? {}) as {
      normalizedUrl?: string;
      subscriptionId?: string;
      signingSecret?: string;
    };
    const normalizedUrl = prepared.normalizedUrl ?? input.url.trim();
    const id = commandStageId(
      ctx.db,
      'webhookSubscriptions',
      () => prepared.subscriptionId ?? `whsub_${crypto.randomUUID().replace(/-/g, '')}`,
    );
    const signingSecret = prepared.signingSecret ?? generateWebhookSigningSecret();
    const nowIso = new Date().toISOString();
    const dedupedEvents = [...new Set(input.events)] as WebhookEventFilter[];

    const record: WebhookSubscriptionRecord = {
      id,
      workspaceId: ctx.workspaceId,
      url: normalizedUrl,
      description: (input.description ?? '').trim().slice(0, 240),
      events: dedupedEvents,
      enabled: true,
      signingSecretEncrypted: SecurityService.encryptSensitiveField(signingSecret),
      secretLastFour: signingSecret.slice(-4),
      consecutiveFailures: 0,
      createdBy: ctx.actor,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastDeliveredAt: null,
      lastFailureReason: null,
    };

    tx.set(ctx.db.collection('webhookSubscriptions').doc(id), record);
    ctx.afterCommit(() => ({ signingSecret }));
    return { subscription: redactSubscription(record) };
  },
  audit(input, result) {
    return {
      action: 'WEBHOOK_SUBSCRIPTION_CREATED',
      entityType: 'webhookSubscription',
      entityId: result.subscription.id,
      description: `Registered webhook endpoint ${result.subscription.url}`,
      details: { url: result.subscription.url, events: input.events },
    };
  },
  inverse(_input, result) {
    return {
      command: 'webhook.delete',
      input: { subscriptionId: result.subscription.id },
    };
  },
};

export const webhookUpdateCommand: CommandDefinition<
  typeof webhookUpdateInput,
  { subscription: PublicWebhookSubscription }
> = {
  name: 'webhook.update',
  input: webhookUpdateInput,
  roles: ['owner'],
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  risk: 'high',
  describe: {
    sentence: 'Update the target URL, description, event filter, or enabled state of an existing workspace webhook; do not use to rotate the signing secret.',
    example: {
      subscriptionId: 'whsub_0123456789abcdef',
      enabled: true,
      events: ['invoice.posted', 'bill.posted'],
    },
    refusals: [
      OWNER_REFUSAL,
      API_KEY_REFUSAL,
      {
        code: 'NOT_FOUND',
        when: 'No webhook subscription with that ID exists in this workspace.',
        next: 'List workspace webhooks and pass an existing subscriptionId.',
      },
      {
        code: 'UNSAFE_WEBHOOK_TARGET',
        when: 'A new destination URL uses non-HTTPS or resolves to a private/loopback/metadata IP range.',
        next: 'Use an https:// URL pointing to a public hostname.',
      },
    ],
  },
  async prepare(_ctx, input) {
    if (input.url === undefined) return {};
    const normalizedUrl = await validateWebhookTargetUrl(input.url, {
      resolver: runtimeOverrides.resolver,
      allowHttpForTests: runtimeOverrides.allowHttpForTests,
    });
    return { normalizedUrl };
  },
  async preview(_ctx, input) {
    return {
      title: 'Update webhook endpoint',
      lines: [
        `Subscription: ${input.subscriptionId}`,
        ...(input.url ? [`New URL: ${input.url}`] : []),
        ...(input.enabled !== undefined ? [`Enabled: ${input.enabled ? 'yes' : 'no'}`] : []),
      ],
    };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('webhookSubscriptions').doc(input.subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Webhook subscription not found', 404, 'NOT_FOUND');
    }
    const prepared = (ctx.prepared ?? {}) as { normalizedUrl?: string };
    const nowIso = new Date().toISOString();
    const next: WebhookSubscriptionRecord = {
      ...current,
      ...(prepared.normalizedUrl !== undefined ? { url: prepared.normalizedUrl } : {}),
      ...(input.description !== undefined ? { description: input.description.trim().slice(0, 240) } : {}),
      ...(input.events !== undefined ? { events: [...new Set(input.events)] as WebhookEventFilter[] } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.enabled === true ? { consecutiveFailures: 0, lastFailureReason: null } : {}),
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    return { subscription: redactSubscription(next) };
  },
  audit(input, result) {
    return {
      action: 'WEBHOOK_SUBSCRIPTION_UPDATED',
      entityType: 'webhookSubscription',
      entityId: result.subscription.id,
      description: `Updated webhook endpoint ${result.subscription.url}`,
      details: { enabled: result.subscription.enabled, ...(input.events ? { events: input.events } : {}) },
    };
  },
};

export const webhookDeleteCommand: CommandDefinition<
  typeof webhookIdInput,
  { deletedId: string; url: string }
> = {
  name: 'webhook.delete',
  input: webhookIdInput,
  roles: ['owner'],
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  risk: 'high',
  describe: {
    sentence: 'Permanently remove a workspace webhook subscription so no further events are sent to it; use webhook.update with enabled=false to pause temporarily instead.',
    example: { subscriptionId: 'whsub_0123456789abcdef' },
    refusals: [
      OWNER_REFUSAL,
      API_KEY_REFUSAL,
      {
        code: 'NOT_FOUND',
        when: 'No webhook subscription with that ID exists in this workspace.',
        next: 'Refresh the webhooks list and verify the subscription ID.',
      },
    ],
  },
  async preview(_ctx, input) {
    return {
      title: 'Delete webhook endpoint',
      lines: [`Permanently delete webhook subscription ${input.subscriptionId}`],
    };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('webhookSubscriptions').doc(input.subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Webhook subscription not found', 404, 'NOT_FOUND');
    }
    tx.delete(ref);
    return { deletedId: input.subscriptionId, url: current.url };
  },
  audit(_input, result) {
    return {
      action: 'WEBHOOK_SUBSCRIPTION_DELETED',
      entityType: 'webhookSubscription',
      entityId: result.deletedId,
      description: `Deleted webhook endpoint ${result.url}`,
      details: { url: result.url },
    };
  },
};

export const webhookRotateSecretCommand: CommandDefinition<
  typeof webhookIdInput,
  { subscription: PublicWebhookSubscription }
> = {
  name: 'webhook.rotatesecret',
  input: webhookIdInput,
  roles: ['owner'],
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  risk: 'high',
  describe: {
    sentence: 'Rotate the HMAC-SHA256 signing secret of a webhook subscription and return the new secret once; do not use unless updating the receiver configuration.',
    example: { subscriptionId: 'whsub_0123456789abcdef' },
    refusals: [
      OWNER_REFUSAL,
      API_KEY_REFUSAL,
      {
        code: 'NOT_FOUND',
        when: 'No webhook subscription with that ID exists in this workspace.',
        next: 'Choose an active webhook subscription in this workspace.',
      },
    ],
  },
  async prepare() {
    return { signingSecret: generateWebhookSigningSecret() };
  },
  async preview(_ctx, input) {
    return {
      title: 'Rotate webhook signing secret',
      lines: [`Generate a new HMAC signing secret for ${input.subscriptionId}`],
    };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('webhookSubscriptions').doc(input.subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Webhook subscription not found', 404, 'NOT_FOUND');
    }
    const prepared = (ctx.prepared ?? {}) as { signingSecret?: string };
    const signingSecret = prepared.signingSecret ?? generateWebhookSigningSecret();
    const nowIso = new Date().toISOString();
    const next: WebhookSubscriptionRecord = {
      ...current,
      signingSecretEncrypted: SecurityService.encryptSensitiveField(signingSecret),
      secretLastFour: signingSecret.slice(-4),
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    ctx.afterCommit(() => ({ signingSecret }));
    return { subscription: redactSubscription(next) };
  },
  audit(_input, result) {
    return {
      action: 'WEBHOOK_SECRET_ROTATED',
      entityType: 'webhookSubscription',
      entityId: result.subscription.id,
      description: `Rotated signing secret for webhook ${result.subscription.url}`,
    };
  },
};

export const webhookTestCommand: CommandDefinition<
  typeof webhookIdInput,
  { subscriptionId: string }
> = {
  name: 'webhook.test',
  input: webhookIdInput,
  roles: ['owner'],
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  risk: 'normal',
  describe: {
    sentence: 'Send a signed synthetic test ping to a workspace webhook endpoint to verify connectivity and signature verification; do not use to replay real domain events.',
    example: { subscriptionId: 'whsub_0123456789abcdef' },
    refusals: [
      OWNER_REFUSAL,
      API_KEY_REFUSAL,
      {
        code: 'NOT_FOUND',
        when: 'No webhook subscription with that ID exists in this workspace.',
        next: 'Create a webhook subscription first.',
      },
    ],
  },
  async preview(_ctx, input) {
    return {
      title: 'Send test webhook ping',
      lines: [`Send a signed diagnostic ping to ${input.subscriptionId}`],
    };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('webhookSubscriptions').doc(input.subscriptionId);
    const snap = await tx.get(ref);
    const current = snap.data() as WebhookSubscriptionRecord | undefined;
    if (!current || current.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Webhook subscription not found', 404, 'NOT_FOUND');
    }
    ctx.afterCommit(async () => {
      const ping = await sendWebhookTestPing(
        ctx.db,
        {
          workspaceId: ctx.workspaceId,
          subscriptionId: input.subscriptionId,
          actorUid: ctx.actor,
        },
        runtimeOverrides.deliveryDeps,
      );
      return { ping };
    });
    return { subscriptionId: input.subscriptionId };
  },
  audit(input) {
    return {
      action: 'WEBHOOK_TEST_PING_SENT',
      entityType: 'webhookSubscription',
      entityId: input.subscriptionId,
      description: `Sent test webhook ping to ${input.subscriptionId}`,
    };
  },
};

export const webhookReplayCommand: CommandDefinition<
  typeof webhookReplayInput,
  { mode: 'event' | 'sweep'; eventId?: string }
> = {
  name: 'webhook.replay',
  input: webhookReplayInput,
  roles: ['owner'],
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  risk: 'normal',
  describe: {
    sentence: 'Requeue and immediately dispatch a failed or dead-lettered domain event (or sweep all due retries in the workspace); do not use to re-run accounting mutations.',
    example: { eventId: 'evt_0123456789abcdef' },
    refusals: [
      OWNER_REFUSAL,
      API_KEY_REFUSAL,
      {
        code: 'NOT_FOUND',
        when: 'An eventId was provided that does not belong to this workspace.',
        next: 'Check the failed delivery log for a valid eventId or omit eventId to sweep due workspace retries.',
      },
      {
        code: 'EVENT_IN_FLIGHT',
        when: 'The target outbox event is currently held by an active processing lease (< 5 minutes old).',
        next: 'Wait for the in-flight webhook delivery attempt to complete before replaying.',
      },
    ],
  },
  async preview(_ctx, input) {
    return {
      title: input.eventId ? 'Replay domain event delivery' : 'Sweep pending webhook retries',
      lines: [
        input.eventId
          ? `Reset and re-deliver outbox event ${input.eventId}`
          : 'Sweep due pending and retry outbox events for this workspace',
      ],
    };
  },
  async handler(ctx, tx, input) {
    if (!input.eventId) {
      ctx.afterCommit(async () => {
        const sweep = await sweepPendingOutboxEvents(ctx.db, {
          ...runtimeOverrides.dispatchOptions,
          workspaceId: ctx.workspaceId,
          limit: 50,
        });
        return { sweep };
      });
      return { mode: 'sweep' };
    }

    const eventRef = ctx.db.collection('outboxEvents').doc(input.eventId);
    const snap = await tx.get(eventRef);
    const record = snap.data() as OutboxEventRecord | undefined;
    if (!record || record.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Outbox event not found in workspace', 404, 'NOT_FOUND');
    }

    const nowDate = runtimeOverrides.dispatchOptions?.now?.() ?? new Date();
    if (hasActiveOutboxLease(record, nowDate)) {
      throw new CommandRefusal(
        'Outbox event is actively being delivered; wait for the current attempt to finish before replaying.',
        409,
        'EVENT_IN_FLIGHT',
      );
    }

    const deliveriesSnap = await tx.get(
      ctx.db
        .collection('webhookDeliveries')
        .where('workspaceId', '==', ctx.workspaceId)
        .where('eventId', '==', input.eventId),
    );

    const nowIso = nowDate.toISOString();
    tx.set(eventRef, {
      ...record,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: nowIso,
      processingStartedAt: null,
      leaseToken: null,
      completedSubscribers: record.completedSubscribers.filter(id => id !== 'webhooks.outbound'),
      lastError: null,
      deadLetteredAt: null,
      updatedAt: nowIso,
    } satisfies OutboxEventRecord);

    for (const doc of deliveriesSnap.docs) {
      const delivery = doc.data() as WebhookDeliveryRecord;
      if (delivery.status === 'failed') {
        tx.set(ctx.db.collection('webhookDeliveries').doc(doc.id), {
          ...delivery,
          status: 'pending',
          updatedAt: nowIso,
        } satisfies WebhookDeliveryRecord);
      }
    }

    const eventId = input.eventId;
    ctx.afterCommit(async () => {
      if (runtimeOverrides.dispatchOptions) {
        const dispatch = await dispatchOutboxEventById(ctx.db, eventId, runtimeOverrides.dispatchOptions);
        return { dispatch };
      }
      schedulePostCommitOutboxDrain(ctx.db, [eventId]);
      return {};
    });

    return { mode: 'event', eventId };
  },
  audit(input) {
    return {
      action: 'WEBHOOK_EVENT_REPLAYED',
      entityType: 'outboxEvent',
      entityId: input.eventId ?? 'workspace_sweep',
      description: input.eventId
        ? `Requeued outbox event ${input.eventId} for webhook delivery`
        : 'Triggered workspace webhook retry sweep',
    };
  },
};

export const webhookCommands: AnyCommandDefinition[] = [
  webhookCreateCommand as unknown as AnyCommandDefinition,
  webhookUpdateCommand as unknown as AnyCommandDefinition,
  webhookDeleteCommand as unknown as AnyCommandDefinition,
  webhookRotateSecretCommand as unknown as AnyCommandDefinition,
  webhookTestCommand as unknown as AnyCommandDefinition,
  webhookReplayCommand as unknown as AnyCommandDefinition,
];
