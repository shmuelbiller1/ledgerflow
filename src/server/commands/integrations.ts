import { z } from 'zod';
import { SecurityService } from '../../services/securityService';
import type { IntegrationConnectionRecord } from '../integrations/connectionVault';
import {
  retryQuarantinedSyncException,
  runIntegrationConnectionSync,
} from '../integrations/syncEngine';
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
      runnerDependencies: { checkCapacity: async () => {} },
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

export const integrationCommands: readonly AnyCommandDefinition[] = [
  integrationSyncCommand,
  integrationRetryExceptionCommand,
  integrationDismissExceptionCommand,
];
