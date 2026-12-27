import { optionalNonempty, trimmedText, trimmedNonempty, optionalTrimmedLabel120, optionalTrimmedLabel160, trimmedLabel120, z } from '../../lib/validation';
import { rolloutOffMessage, rolloutOn } from '../../areas/platform/domain/rolloutControls';

import { SecurityService } from '../../services/securityService';
import type {
  IntegrationConnectionRecord,
  PublicIntegrationConnection,
} from '../integrations/connectionVault';
import {
  createStripeConnectSyncAdapter,
  refreshStripeConnectStatus,
  saveStripeAccounts,
  startStripeConnectOnboarding,
  type StartStripeConnectOnboardingResult,
} from '../integrations/stripeConnectService';
import {
  createGmailComposioSyncAdapter,
  disconnectGmail,
  refreshGmailConnect,
  startGmailConnect,
  type StartGmailConnectResult,
} from '../integrations/gmailComposioService';
import {
  previewIntegrationConnectionSync,
  registerIntegrationSyncAdapter,
  retryQuarantinedSyncException,
  runIntegrationConnectionSync,
  type IntegrationSyncPreviewOutcome,
} from '../integrations/syncEngine';

registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter());
registerIntegrationSyncAdapter('gmail', createGmailComposioSyncAdapter());
import {
  redactSyncExceptionForClient,
  type PublicSyncExceptionRecord,
  type SyncExceptionRecord,
} from '../integrations/syncQuarantine';
import { clearingAccountId } from '../services/onlinePaymentService';
import { stripeConnectionOf } from '../services/onlinePaymentAccount';
import { resolveAccountRole } from '../../lib/accountUtils';
import type { ChartAccount } from '../../types';
import { CommandRefusal } from '../utils/commandExecutor';
import type { AnyCommandDefinition, CommandContext, CommandDefinition } from './types';

const ADMIN_ROLES = ['owner', 'accountant'] as const;

/**
 * The record when it belongs to this workspace, else the not-found refusal. Callers still read the record
 * themselves (fresh, inside the transaction in handlers); this only decides ownership and the refusal.
 */
export function inThisWorkspace<T extends { workspaceId: string }>(record: T | undefined, workspaceId: string, notFound: string): T {
  if (!record || record.workspaceId !== workspaceId) throw new CommandRefusal(notFound, 404, 'NOT_FOUND');
  return record;
}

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
  workspaceId: optionalNonempty,
  connectionId: trimmedLabel120,
  /** #1470 D06: map records to commands and inputs only; write nothing and keep the cursor. */
  dryRun: z.boolean().optional(),
}).strict();

export const integrationSyncCommand: CommandDefinition<
  typeof integrationSyncInput,
  { connectionId: string; provider: string; triggered: boolean; preview?: IntegrationSyncPreviewOutcome },
  IntegrationSyncPreviewOutcome | undefined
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
    const conn = inThisWorkspace(snap.data() as IntegrationConnectionRecord | undefined, ctx.workspaceId, 'Integration connection not found in this workspace.');
    return {
      title: input.dryRun ? `Preview sync ${conn.displayName} (${conn.provider})` : `Sync ${conn.displayName} (${conn.provider})`,
      lines: input.dryRun ? [
        conn.syncCursor ? `Map records from saved cursor ${conn.syncCursor}` : 'Map records from the beginning',
        'Dry run: every record is mapped and classified, and nothing is written.',
      ] : [
        conn.syncCursor ? `Resume from saved cursor ${conn.syncCursor}` : 'Initial sync from beginning',
        'Every pulled record validates through registered commands.',
      ],
    };
  },
  async prepare(ctx, input) {
    if (!input.dryRun) return undefined;
    if (ctx.db.sandboxId) {
      throw new CommandRefusal('A sync preview needs the live connection.', 409, 'LIVE_CONNECTION_REQUIRED');
    }
    const snap = await ctx.db.collection('integrationConnections').doc(input.connectionId).get();
    const conn = inThisWorkspace(snap.data() as IntegrationConnectionRecord | undefined, ctx.workspaceId, 'Integration connection not found in this workspace.');
    if (conn.status === 'disconnected') {
      throw new CommandRefusal('Integration connection is disconnected; reconnect before syncing.', 409, 'CONNECTION_DISCONNECTED');
    }
    return previewIntegrationConnectionSync(ctx.db, {
      workspaceId: ctx.workspaceId,
      connectionId: input.connectionId,
    });
  },
  async handler(ctx, tx, input) {
    const workspaceSnap = await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId));
    if (!input.dryRun && !rolloutOn(workspaceSnap.data(), 'ingestion')) {
      throw new CommandRefusal(rolloutOffMessage('ingestion'), 409, 'INGESTION_OFF');
    }
    const ref = ctx.db.collection('integrationConnections').doc(input.connectionId);
    const snap = await tx.get(ref);
    const conn = inThisWorkspace(snap.data() as IntegrationConnectionRecord | undefined, ctx.workspaceId, 'Integration connection not found in this workspace.');
    if (conn.status === 'disconnected') {
      throw new CommandRefusal('Integration connection is disconnected; reconnect before syncing.', 409, 'CONNECTION_DISCONNECTED');
    }
    if (input.dryRun) {
      const preview = ctx.prepared as IntegrationSyncPreviewOutcome | undefined;
      if (!preview) throw new CommandRefusal('The sync preview could not be prepared; run the command again.', 409, 'PREVIEW_UNAVAILABLE');
      return { connectionId: conn.id, provider: conn.provider, triggered: false, preview };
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
    return { connectionId: conn.id, provider: conn.provider, triggered: true };
  },
  audit(input, result) {
    return {
      action: input.dryRun ? 'INTEGRATION_SYNC_PREVIEWED' : 'INTEGRATION_SYNC_TRIGGERED',
      entityType: 'integrationConnection',
      entityId: result.connectionId,
      description: input.dryRun
        ? `Previewed incremental sync for ${result.provider} connection ${result.connectionId}`
        : `Triggered incremental sync for ${result.provider} connection ${result.connectionId}`,
    };
  },
  inverse() {
    return null;
  },
};

export const integrationRetryExceptionInput = z.object({
  id: trimmedLabel120,
  resolutionNote: trimmedText.max(500).optional(),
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
    const exc = inThisWorkspace(snap.data() as SyncExceptionRecord | undefined, ctx.workspaceId, 'Sync exception not found in this workspace.');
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
    const existing = inThisWorkspace(snap.data() as SyncExceptionRecord | undefined, ctx.workspaceId, 'Sync exception not found in this workspace.');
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
  id: trimmedLabel120,
  resolutionNote: trimmedText.max(500).optional(),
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
    const exc = inThisWorkspace(snap.data() as SyncExceptionRecord | undefined, ctx.workspaceId, 'Sync exception not found in this workspace.');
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
    const existing = inThisWorkspace(snap.data() as SyncExceptionRecord | undefined, ctx.workspaceId, 'Sync exception not found in this workspace.');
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

/** The accounts Stripe's money is recorded in: each has to be this workspace's own, open, and of the kind that fits. */
const STRIPE_ACCOUNT_KINDS = {
  cashAccountId: { types: ['asset'], what: 'clearing account', kind: 'an asset account' },
  payoutBankAccountId: { types: ['asset'], what: 'bank account for payouts', kind: 'a bank account' },
  feeAccountId: { types: ['expense'], what: 'fee account', kind: 'an expense account' },
  revenueAccountId: { types: ['income', 'revenue'], what: 'sales account', kind: 'an income account' },
} as const;
type StripeAccounts = Partial<Record<keyof typeof STRIPE_ACCOUNT_KINDS, string | undefined>>;

/** The clearing account the connection uses, or the one online payments use when that one is gone or was never set. */
async function stripeClearing(db: CommandContext['db'], workspaceId: string, chosen?: unknown): Promise<string> {
  const kept = typeof chosen === 'string' && chosen ? (await db.collection('chartAccounts').doc(chosen).get()).data() : undefined;
  return kept?.workspaceId === workspaceId ? String(chosen) : clearingAccountId(db, workspaceId);
}

async function checkStripeAccounts(db: CommandContext['db'], workspaceId: string, accounts: StripeAccounts): Promise<void> {
  for (const [field, { types, what, kind }] of Object.entries(STRIPE_ACCOUNT_KINDS)) {
    const id = accounts[field as keyof StripeAccounts];
    if (!id) continue;
    const account = (await db.collection('chartAccounts').doc(id).get()).data();
    const fits = account?.workspaceId === workspaceId && !account.isArchived && account.isActive !== false && (types as readonly string[]).includes(String(account.type).toLowerCase())
      && (field !== 'payoutBankAccountId' || resolveAccountRole(account as ChartAccount) === 'cash');
    if (!fits) throw new CommandRefusal(`The ${what} has to be ${kind} in this workspace that is in use.`, 422, 'ACCOUNT_NOT_USABLE');
  }
  if (accounts.payoutBankAccountId && accounts.payoutBankAccountId === accounts.cashAccountId) {
    throw new CommandRefusal('The bank account for payouts cannot be the Stripe clearing account.', 422, 'ACCOUNT_NOT_USABLE');
  }
}

export const integrationStripeConnectStartInput = z.object({
  returnUrl: trimmedText.min(8).max(500),
  refreshUrl: trimmedText.min(8).max(500),
  country: trimmedText.regex(/^[A-Za-z]{2}$/).optional(),
  businessEmail: trimmedText.email().max(240).optional(),
  displayName: optionalTrimmedLabel160,
  cashAccountId: optionalTrimmedLabel120,
  revenueAccountId: optionalTrimmedLabel120,
  feeAccountId: optionalTrimmedLabel120,
  /** the bank account Stripe pays out to: a `payout.paid` notice moves the money from the clearing (cash) account to it */
  payoutBankAccountId: optionalTrimmedLabel120,
}).strict();

export const integrationStripeConnectStartCommand: CommandDefinition<
  typeof integrationStripeConnectStartInput,
  StartStripeConnectOnboardingResult,
  StartStripeConnectOnboardingResult
> = {
  name: 'integration.stripeconnectstart',
  apiKeyScope: 'write:workspaces',
  input: integrationStripeConnectStartInput,
  // whoever connects it decides where the customers' money goes (owner, 27 Dec)
  roles: ['owner'],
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
      ...integrationAdminRefusals('start Stripe Connect onboarding').map(refusal => (refusal.code === 'ROLE_REQUIRED'
        ? { ...refusal, when: 'You are not an owner of this workspace.', next: 'Ask an owner of this workspace to connect Stripe.' }
        : refusal)),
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
    // payments, fees and payouts have to meet in one clearing account: the one online payments are booked to
    const cashAccountId = input.cashAccountId ?? await stripeClearing(ctx.db, ctx.workspaceId, (await stripeConnectionOf(ctx.db, ctx.workspaceId))?.metadata?.cashAccountId);
    await checkStripeAccounts(ctx.db, ctx.workspaceId, { ...input, cashAccountId });
    try {
      return await startStripeConnectOnboarding(ctx.db, {
        workspaceId: ctx.workspaceId,
        actorUid: ctx.actor,
        returnUrl: input.returnUrl,
        refreshUrl: input.refreshUrl,
        ...(input.country ? { country: input.country } : {}),
        ...(input.businessEmail ? { businessEmail: input.businessEmail } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        cashAccountId,
        ...(input.revenueAccountId ? { revenueAccountId: input.revenueAccountId } : {}),
        ...(input.feeAccountId ? { feeAccountId: input.feeAccountId } : {}),
        ...(input.payoutBankAccountId ? { payoutBankAccountId: input.payoutBankAccountId } : {}),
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
  connectionId: trimmedLabel120,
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

export const integrationStripeAccountsInput = z.object({
  connectionId: trimmedLabel120,
  payoutBankAccountId: optionalTrimmedLabel120,
  feeAccountId: optionalTrimmedLabel120,
  revenueAccountId: optionalTrimmedLabel120,
}).strict();

type StripeAccountsResult = { connection: PublicIntegrationConnection; before: { payoutBankAccountId?: string; feeAccountId?: string; revenueAccountId?: string } };

/** LB-04: which accounts payouts, fees and other Stripe sales are recorded in, without going through Stripe again. */
export const integrationStripeAccountsCommand: CommandDefinition<typeof integrationStripeAccountsInput, StripeAccountsResult, string> = {
  name: 'integration.stripeaccounts',
  apiKeyScope: 'write:workspaces',
  input: integrationStripeAccountsInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'normal',
  describe: {
    sentence: 'Choose the bank account Stripe pays into and the accounts its fees and other sales are recorded in; do not use it to connect Stripe.',
    example: { connectionId: 'intconn_demo_stripe', payoutBankAccountId: 'acct_checking', feeAccountId: 'acct_bank_fees' },
    refusals: [
      ...integrationAdminRefusals('choose the Stripe accounts'),
      { code: 'ACCOUNT_NOT_USABLE', when: 'An account is not in this workspace, is closed, or is of another kind.', next: 'Choose an open bank, expense or income account of this workspace.' },
    ],
  },
  async preview(ctx, input) {
    await checkStripeAccounts(ctx.db, ctx.workspaceId, input);
    return { title: 'Choose the accounts for Stripe', lines: ['Payouts, fees and other Stripe sales from now on are recorded in the chosen accounts', 'Entries already in the books stay as they are'] };
  },
  async prepare(ctx) {
    return stripeClearing(ctx.db, ctx.workspaceId, (await stripeConnectionOf(ctx.db, ctx.workspaceId))?.metadata?.cashAccountId);
  },
  async handler(ctx, tx, input) {
    const { connectionId, ...accounts } = input;
    await checkStripeAccounts(ctx.db, ctx.workspaceId, accounts);
    return saveStripeAccounts(ctx.db, tx, ctx.workspaceId, connectionId, accounts, String(ctx.prepared), message => new CommandRefusal(message, 422, 'ACCOUNT_NOT_USABLE'), () => new CommandRefusal('Stripe Connect connection not found in this workspace.', 404, 'NOT_FOUND'));
  },
  audit(input, result) {
    const { connectionId: _id, ...accounts } = input;
    return {
      action: 'INTEGRATION_STRIPE_ACCOUNTS_CHANGED', entityType: 'integrationConnection', entityId: result.connection.id,
      description: `Changed the accounts Stripe payouts, fees and sales are recorded in for ${result.connection.displayName}`,
      details: { from: result.before, to: accounts },
    };
  },
  inverse() { return null; },
};

function composioRefusal(err: unknown, fallback: string): CommandRefusal {
  const status = typeof (err as { status?: unknown })?.status === 'number' ? Number((err as { status?: number }).status) : 500;
  const code = typeof (err as { code?: unknown })?.code === 'string' ? String((err as { code?: string }).code) : 'GMAIL_CONNECT_FAILED';
  return new CommandRefusal(err instanceof Error ? err.message : fallback, status, code);
}

// one list for the three Gmail commands: the browser's command manifest keeps a single copy of it
const gmailRefusals = [
  ...integrationAdminRefusals('manage the Gmail connection'),
  {
    code: 'INTEGRATION_NOT_CONFIGURED',
    when: 'The server has no Composio key or Gmail sign-in configuration yet.',
    next: 'Ask whoever runs this app to set COMPOSIO_API_KEY and COMPOSIO_GMAIL_AUTH_CONFIG_ID.',
  },
];

export const integrationGmailConnectStartInput = z.object({
  callbackUrl: trimmedNonempty.max(2048),
  displayName: optionalTrimmedLabel120,
}).strict();

export const integrationGmailConnectStartCommand: CommandDefinition<
  typeof integrationGmailConnectStartInput,
  StartGmailConnectResult,
  StartGmailConnectResult
> = {
  name: 'integration.gmailconnectstart',
  apiKeyScope: 'write:workspaces',
  input: integrationGmailConnectStartInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'high',
  describe: {
    sentence: 'Connect Gmail read-only; attachments of new mail become Vault documents. Returns the sign-in link.',
    example: { callbackUrl: 'https://app.example/api-hub' },
    refusals: gmailRefusals,
  },
  async preview(_ctx, input) {
    return {
      title: `Connect ${input.displayName || 'Gmail'}`,
      lines: [
        'Opens Google sign-in through Composio; mail and attachments can only be read',
        'Attachments of new mail (PDFs, images, spreadsheets) are kept as Vault documents; nothing is posted',
      ],
    };
  },
  async prepare(ctx, input) {
    try {
      return await startGmailConnect(ctx.db, {
        workspaceId: ctx.workspaceId,
        actorUid: ctx.actor,
        callbackUrl: input.callbackUrl,
        ...(input.displayName ? { displayName: input.displayName } : {}),
      });
    } catch (err) {
      throw composioRefusal(err, 'Gmail connection could not start');
    }
  },
  async handler(ctx) {
    const prepared = ctx.prepared as StartGmailConnectResult | undefined;
    if (!prepared) throw new CommandRefusal('Gmail connection was not prepared.', 500, 'GMAIL_CONNECT_FAILED');
    return prepared;
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_GMAIL_CONNECT_STARTED',
      entityType: 'integrationConnection',
      entityId: result.connection.id,
      description: `Started connecting ${result.connection.displayName}`,
      details: { status: result.connection.status },
    };
  },
  inverse() {
    return null;
  },
};

export const integrationGmailConnectionInput = z.object({
  connectionId: trimmedLabel120,
}).strict();

async function gmailConnectionPreview(
  ctx: { db: { collection(name: string): { doc(id: string): { get(): Promise<{ data(): unknown }> } } }; workspaceId: string },
  connectionId: string,
): Promise<IntegrationConnectionRecord> {
  const snap = await ctx.db.collection('integrationConnections').doc(connectionId).get();
  const conn = snap.data() as IntegrationConnectionRecord | undefined;
  if (!conn || conn.workspaceId !== ctx.workspaceId || conn.provider !== 'gmail') {
    throw new CommandRefusal('Gmail connection not found in this workspace.', 404, 'NOT_FOUND');
  }
  return conn;
}

export const integrationGmailConnectRefreshCommand: CommandDefinition<
  typeof integrationGmailConnectionInput,
  { connection: PublicIntegrationConnection },
  { connection: PublicIntegrationConnection }
> = {
  name: 'integration.gmailconnectrefresh',
  apiKeyScope: 'write:workspaces',
  input: integrationGmailConnectionInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'normal',
  describe: {
    sentence: 'Check whether the Gmail sign-in finished.',
    example: { connectionId: 'intconn_demo_gmail' },
    refusals: gmailRefusals,
  },
  async preview(ctx, input) {
    const conn = await gmailConnectionPreview(ctx, input.connectionId);
    return { title: `Check ${conn.displayName}`, lines: [`Now: ${conn.status}`, 'Asks Composio whether the Google sign-in is complete'] };
  },
  async prepare(ctx, input) {
    try {
      return await refreshGmailConnect(ctx.db, { workspaceId: ctx.workspaceId, connectionId: input.connectionId, actorUid: ctx.actor });
    } catch (err) {
      throw composioRefusal(err, 'Gmail connection check failed');
    }
  },
  async handler(ctx) {
    const prepared = ctx.prepared as { connection: PublicIntegrationConnection } | undefined;
    if (!prepared) throw new CommandRefusal('Gmail connection check was not prepared.', 500, 'GMAIL_CONNECT_FAILED');
    return prepared;
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_GMAIL_CONNECT_REFRESHED',
      entityType: 'integrationConnection',
      entityId: result.connection.id,
      description: `Checked ${result.connection.displayName}: ${result.connection.status}`,
      details: { status: result.connection.status },
    };
  },
  inverse() {
    return null;
  },
};

export const integrationGmailDisconnectCommand: CommandDefinition<
  typeof integrationGmailConnectionInput,
  { connection: PublicIntegrationConnection },
  { connection: PublicIntegrationConnection }
> = {
  name: 'integration.gmaildisconnect',
  apiKeyScope: 'write:workspaces',
  input: integrationGmailConnectionInput,
  roles: [...ADMIN_ROLES],
  peopleOnly: true,
  risk: 'high',
  describe: {
    sentence: 'Disconnect Gmail; documents already imported stay.',
    example: { connectionId: 'intconn_demo_gmail' },
    refusals: gmailRefusals,
  },
  async preview(ctx, input) {
    const conn = await gmailConnectionPreview(ctx, input.connectionId);
    return { title: `Disconnect ${conn.displayName}`, lines: ['Removes the Google sign-in', 'Documents already imported stay in the Vault'] };
  },
  async prepare(ctx, input) {
    try {
      return await disconnectGmail(ctx.db, { workspaceId: ctx.workspaceId, connectionId: input.connectionId, actorUid: ctx.actor });
    } catch (err) {
      throw composioRefusal(err, 'Gmail could not be disconnected');
    }
  },
  async handler(ctx) {
    const prepared = ctx.prepared as { connection: PublicIntegrationConnection } | undefined;
    if (!prepared) throw new CommandRefusal('Gmail disconnect was not prepared.', 500, 'GMAIL_CONNECT_FAILED');
    return prepared;
  },
  audit(_input, result) {
    return {
      action: 'INTEGRATION_GMAIL_DISCONNECTED',
      entityType: 'integrationConnection',
      entityId: result.connection.id,
      description: `Disconnected ${result.connection.displayName}`,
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
  integrationStripeAccountsCommand,
  integrationGmailConnectStartCommand,
  integrationGmailConnectRefreshCommand,
  integrationGmailDisconnectCommand,
];
