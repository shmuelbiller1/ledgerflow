import { z } from 'zod';
import { SecurityService } from '../../services/securityService';
import type {
  IntegrationConnectionRecord,
  PublicIntegrationConnection,
} from '../integrations/connectionVault';
import {
  createStripeConnectSyncAdapter,
  refreshStripeConnectStatus,
  startStripeConnectOnboarding,
  type StartStripeConnectOnboardingResult,
} from '../integrations/stripeConnectService';
import {
  registerIntegrationSyncAdapter,
  retryQuarantinedSyncException,
  runIntegrationConnectionSync,
} from '../integrations/syncEngine';

registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
import {
  redactSyncExceptionForClient,
  type PublicSyncExceptionRecord,
  type SyncExceptionRecord,
} from '../integrations/syncQuarantine';
import { CommandRefusal } from '../utils/commandExecutor';
import type { AnyCommandDefinition, CommandDefinition } from './types';

const ADMIN_ROLES = ['owner', 'accountant'] as const;

function integrationAdminRefusals(action: string) {
  return [
    {
      code: 'ROLE_REQUIRED',
      when: `Your workspace role is neither owner nor accountant when attempting to ${action}.`,
      next: `Ask a workspace owner or accountant to ${action}.`,
    },
    {
      code: 'PERSON_ONLY',
      when: `An API key attempted to ${action} instead of a signed-in person.`,
      next: `Sign in interactively as an owner or accountant to ${action}.`,
    },
    {
      code: 'NOT_FOUND',
      when: 'The target integration connection or sync exception does not exist in this workspace.',
      next: 'Reload the Integrations & Quarantine view and verify the record ID.',
    },
  ];
}

export const integrationSyncInput = z.object({
  workspaceId: z.string().min(1).optional(),
  connectionId: z.string().trim().min(1).max(120),
}).strict();

export const integrationSyncCommand: CommandDefinition<
  typeof integrationSyncInput,
  { connectionId: string; provider: string; triggered: true }
> = {
  name: 'integration.sync',
  apiKeyScope: 'write:workspaces',
  input: integrationSyncInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'normal',
  describe: {
    sentence: 'Run an incremental sync pass for one connected external account; do not use this command to edit books directly.',
    example: { connectionId: 'intconn_demo_1' },
    refusals: integrationAdminRefusals('run an integration sync'),
  },
  async preview(ctx, input) {
    const snap = await ctx.db.collection('integrationConnections').doc(input.connectionId).get();
    const conn = snap.data() as IntegrationConnectionRecord | undefined;
    if (!conn || conn.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Integration connection not found in this workspace.', 404, 'NOT_FOUND');
    }
    return {
      title: `Sync ${conn.displayName} (${conn.provider})`,
      lines: [
        conn.syncCursor ? `Resume from saved cursor ${conn.syncCursor}` : 'Initial sync from beginning',
        'Every pulled record validates through registered commands.',
      ],
    };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('integrationConnections').doc(input.connectionId);
    const snap = await tx.get(ref);
    const conn = snap.data() as IntegrationConnectionRecord | undefined;
    if (!conn || conn.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Integration connection not found in this workspace.', 404, 'NOT_FOUND');
    }
    if (conn.status === 'disconnected') {
      throw new CommandRefusal('Integration connection is disconnected; reconnect before syncing.', 409, 'CONNECTION_DISCONNECTED');
    }
    if (!ctx.db.sandboxId) {
      ctx.afterCommit(async () => {
        const outcome = await runIntegrationConnectionSync(ctx.db, {
          workspaceId: ctx.workspaceId,
          connectionId: input.connectionId,
          actorUser: ctx.user,
        });
        return { syncOutcome: outcome };
      });
    }
    return { connectionId: conn.id, provider: conn.provider, triggered: true as const };
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_SYNC_TRIGGERED',
      entityType: 'integrationConnection',
      entityId: result.connectionId,
      description: `Triggered incremental sync for ${result.provider} connection ${result.connectionId}`,
    };
  },
  inverse() {
    return null;
  },
};

export const integrationRetryExceptionInput = z.object({
  id: z.string().trim().min(1).max(120),
  resolutionNote: z.string().trim().max(500).optional(),
}).strict();

export const integrationRetryExceptionCommand: CommandDefinition<
  typeof integrationRetryExceptionInput,
  { exception: PublicSyncExceptionRecord; internalId: string }
> = {
  name: 'integration.retryexception',
  apiKeyScope: 'write:workspaces',
  input: integrationRetryExceptionInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'normal',
  describe: {
    sentence: 'Retry or resolve a quarantined sync exception after fixing its account, tax, or period mapping; do not use to dismiss permanently.',
    example: { id: 'syncexc_demo_1', resolutionNote: 'Mapped external revenue code 4000' },
    refusals: integrationAdminRefusals('retry a quarantined sync exception'),
  },
  async preview(ctx, input) {
    const snap = await ctx.db.collection('syncExceptions').doc(input.id).get();
    const exc = snap.data() as SyncExceptionRecord | undefined;
    if (!exc || exc.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Sync exception not found in this workspace.', 404, 'NOT_FOUND');
    }
    return {
      title: `Retry quarantined ${exc.entityType} ${exc.externalId}`,
      lines: [
        `Reason: ${exc.reasonCode}`,
        `Connection: ${exc.connectionId} (${exc.provider})`,
      ],
    };
  },
  async prepare(ctx, input) {
    const outcome = await retryQuarantinedSyncException(ctx.db, {
      workspaceId: ctx.workspaceId,
      exceptionId: input.id,
      actorUser: ctx.user,
    });
    if (!outcome.ok) {
      throw new CommandRefusal(outcome.message, outcome.status, outcome.code);
    }
    return { internalId: outcome.internalId };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('syncExceptions').doc(input.id);
    const snap = await tx.get(ref);
    const existing = snap.data() as SyncExceptionRecord | undefined;
    if (!existing || existing.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Sync exception not found in this workspace.', 404, 'NOT_FOUND');
    }
    const prepared = (ctx.prepared ?? {}) as { internalId?: string };
    if (!prepared.internalId) {
      throw new CommandRefusal('Quarantined entity could not be re-ingested.', 409, 'RETRY_UNAVAILABLE');
    }
    const nowIso = new Date().toISOString();
    const cleanedNote = input.resolutionNote
      ? SecurityService.scrubPII(input.resolutionNote).slice(0, 500)
      : `Re-ingested and linked to ${prepared.internalId}`;
    const resolved: SyncExceptionRecord = {
      ...existing,
      status: 'resolved',
      resolvedAt: nowIso,
      resolvedBy: ctx.actor,
      resolutionNote: cleanedNote,
    };
    tx.set(ref, resolved);
    return { exception: redactSyncExceptionForClient(resolved), internalId: prepared.internalId };
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_EXCEPTION_RETRIED',
      entityType: 'syncException',
      entityId: result.exception.id,
      description: `Retried quarantined ${result.exception.provider} ${result.exception.entityType} (${result.exception.externalId})`,
      details: {
        reasonCode: result.exception.reasonCode,
        connectionId: result.exception.connectionId,
        internalId: result.internalId,
      },
    };
  },
  inverse() {
    return null;
  },
};

export const integrationDismissExceptionInput = z.object({
  id: z.string().trim().min(1).max(120),
  resolutionNote: z.string().trim().max(500).optional(),
}).strict();

export const integrationDismissExceptionCommand: CommandDefinition<
  typeof integrationDismissExceptionInput,
  { exception: PublicSyncExceptionRecord }
> = {
  name: 'integration.dismissexception',
  apiKeyScope: 'write:workspaces',
  input: integrationDismissExceptionInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'normal',
  describe: {
    sentence: 'Dismiss an open sync quarantine exception as ignored so operators can clear non-applicable external records.',
    example: { id: 'syncexc_demo_1', resolutionNote: 'Void test invoice in sandbox store' },
    refusals: integrationAdminRefusals('dismiss a sync exception'),
  },
  async preview(ctx, input) {
    const snap = await ctx.db.collection('syncExceptions').doc(input.id).get();
    const exc = snap.data() as SyncExceptionRecord | undefined;
    if (!exc || exc.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Sync exception not found in this workspace.', 404, 'NOT_FOUND');
    }
    return {
      title: `Dismiss quarantined ${exc.entityType} ${exc.externalId}`,
      lines: [
        `Reason: ${exc.reasonCode}`,
        input.resolutionNote ? `Note: ${input.resolutionNote}` : 'Marks exception ignored in quarantine queue',
      ],
    };
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('syncExceptions').doc(input.id);
    const snap = await tx.get(ref);
    const existing = snap.data() as SyncExceptionRecord | undefined;
    if (!existing || existing.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Sync exception not found in this workspace.', 404, 'NOT_FOUND');
    }
    if (existing.status !== 'open') {
      throw new CommandRefusal(`Sync exception ${existing.id} is already ${existing.status}.`, 409, 'ALREADY_RESOLVED');
    }
    const nowIso = new Date().toISOString();
    const updated: SyncExceptionRecord = {
      ...existing,
      status: 'ignored',
      resolvedAt: nowIso,
      resolvedBy: ctx.actor,
      resolutionNote: input.resolutionNote
        ? SecurityService.scrubPII(input.resolutionNote).slice(0, 500)
        : 'Dismissed by operator',
    };
    tx.set(ref, updated);
    return { exception: redactSyncExceptionForClient(updated) };
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_EXCEPTION_DISMISSED',
      entityType: 'syncException',
      entityId: result.exception.id,
      description: `Dismissed quarantined ${result.exception.provider} ${result.exception.entityType} (${result.exception.externalId})`,
      details: { reasonCode: result.exception.reasonCode, connectionId: result.exception.connectionId },
    };
  },
  inverse() {
    return null;
  },
};

export const integrationStripeConnectStartInput = z.object({
  returnUrl: z.string().trim().min(8).max(500),
  refreshUrl: z.string().trim().min(8).max(500),
  country: z.string().trim().regex(/^[A-Za-z]{2}$/).optional(),
  businessEmail: z.string().trim().email().max(240).optional(),
  displayName: z.string().trim().min(1).max(160).optional(),
  cashAccountId: z.string().trim().min(1).max(120).optional(),
  revenueAccountId: z.string().trim().min(1).max(120).optional(),
  feeAccountId: z.string().trim().min(1).max(120).optional(),
}).strict();

export const integrationStripeConnectStartCommand: CommandDefinition<
  typeof integrationStripeConnectStartInput,
  StartStripeConnectOnboardingResult,
  StartStripeConnectOnboardingResult
> = {
  name: 'integration.stripeconnectstart',
  apiKeyScope: 'write:workspaces',
  input: integrationStripeConnectStartInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'high',
  describe: {
    sentence: 'Start or resume Stripe Connect business onboarding for this workspace and store the connected account in the integration vault.',
    example: {
      returnUrl: 'https://app.ledgerflow.example/settings/integrations?stripe=return',
      refreshUrl: 'https://app.ledgerflow.example/settings/integrations?stripe=refresh',
      country: 'US',
      displayName: 'Stripe US',
    },
    refusals: [
      ...integrationAdminRefusals('start Stripe Connect onboarding'),
      {
        code: 'INVALID_INPUT',
        when: 'The returnUrl, refreshUrl, or country code is invalid or non-HTTPS.',
        next: 'Pass valid HTTPS returnUrl and refreshUrl addresses and a 2-letter ISO country code.',
      },
    ],
  },
  async preview(_ctx, input) {
    return {
      title: `Onboard ${input.displayName || 'Stripe Connect'} business account`,
      lines: [
        `Country: ${(input.country || 'US').toUpperCase()}`,
        'Creates or resumes a Stripe Connect Express onboarding link and stores connection metadata in the workspace vault',
      ],
    };
  },
  async prepare(ctx, input) {
    try {
      return await startStripeConnectOnboarding(ctx.db, {
        workspaceId: ctx.workspaceId,
        actorUid: ctx.actor,
        returnUrl: input.returnUrl,
        refreshUrl: input.refreshUrl,
        ...(input.country ? { country: input.country } : {}),
        ...(input.businessEmail ? { businessEmail: input.businessEmail } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.cashAccountId ? { cashAccountId: input.cashAccountId } : {}),
        ...(input.revenueAccountId ? { revenueAccountId: input.revenueAccountId } : {}),
        ...(input.feeAccountId ? { feeAccountId: input.feeAccountId } : {}),
      });
    } catch (err) {
      const status = typeof (err as { status?: unknown })?.status === 'number' ? Number((err as { status?: number }).status) : 500;
      const code = typeof (err as { code?: unknown })?.code === 'string' ? String((err as { code?: string }).code) : 'STRIPE_CONNECT_FAILED';
      throw new CommandRefusal(err instanceof Error ? err.message : 'Stripe Connect onboarding failed', status, code);
    }
  },
  async handler(ctx) {
    const prepared = ctx.prepared as StartStripeConnectOnboardingResult | undefined;
    if (!prepared) {
      throw new CommandRefusal('Stripe Connect onboarding session was not prepared.', 500, 'STRIPE_CONNECT_FAILED');
    }
    return prepared;
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_STRIPE_CONNECT_STARTED',
      entityType: 'integrationConnection',
      entityId: result.connection.id,
      description: `Started Stripe Connect onboarding for ${result.connection.displayName}`,
      details: {
        externalAccountId: result.connection.externalAccountId,
        status: result.connection.status,
      },
    };
  },
  inverse() {
    return null;
  },
};

export const integrationStripeConnectRefreshInput = z.object({
  connectionId: z.string().trim().min(1).max(120),
}).strict();

export const integrationStripeConnectRefreshCommand: CommandDefinition<
  typeof integrationStripeConnectRefreshInput,
  { connection: PublicIntegrationConnection },
  { connection: PublicIntegrationConnection }
> = {
  name: 'integration.stripeconnectrefresh',
  apiKeyScope: 'write:workspaces',
  input: integrationStripeConnectRefreshInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'normal',
  describe: {
    sentence: 'Refresh the workspace Stripe Connect account readiness (charges, payouts, verification requirements) from Stripe.',
    example: { connectionId: 'intconn_demo_stripe' },
    refusals: integrationAdminRefusals('refresh Stripe Connect readiness'),
  },
  async preview(ctx, input) {
    const snap = await ctx.db.collection('integrationConnections').doc(input.connectionId).get();
    const conn = snap.data() as IntegrationConnectionRecord | undefined;
    if (!conn || conn.workspaceId !== ctx.workspaceId || conn.provider !== 'stripe') {
      throw new CommandRefusal('Stripe Connect connection not found in this workspace.', 404, 'NOT_FOUND');
    }
    return {
      title: `Refresh ${conn.displayName} readiness`,
      lines: [
        `Connected account: ${conn.externalAccountId ?? 'pending'}`,
        'Updates charges, payouts, and verification status in the workspace integration vault',
      ],
    };
  },
  async prepare(ctx, input) {
    try {
      return await refreshStripeConnectStatus(ctx.db, {
        workspaceId: ctx.workspaceId,
        connectionId: input.connectionId,
        actorUid: ctx.actor,
      });
    } catch (err) {
      const status = typeof (err as { status?: unknown })?.status === 'number' ? Number((err as { status?: number }).status) : 500;
      const code = typeof (err as { code?: unknown })?.code === 'string' ? String((err as { code?: string }).code) : 'STRIPE_CONNECT_FAILED';
      throw new CommandRefusal(err instanceof Error ? err.message : 'Stripe Connect status refresh failed', status, code);
    }
  },
  async handler(ctx) {
    const prepared = ctx.prepared as { connection: PublicIntegrationConnection } | undefined;
    if (!prepared) {
      throw new CommandRefusal('Stripe Connect status was not prepared.', 500, 'STRIPE_CONNECT_FAILED');
    }
    return prepared;
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_STRIPE_CONNECT_REFRESHED',
      entityType: 'integrationConnection',
      entityId: result.connection.id,
      description: `Refreshed Stripe Connect status for ${result.connection.displayName}: ${result.connection.status}`,
      details: {
        externalAccountId: result.connection.externalAccountId,
        status: result.connection.status,
      },
    };
  },
  inverse() {
    return null;
  },
};

export const integrationCommands: readonly AnyCommandDefinition[] = [
  integrationSyncCommand,
  integrationRetryExceptionCommand,
  integrationDismissExceptionCommand,
  integrationStripeConnectStartCommand,
  integrationStripeConnectRefreshCommand,
];
