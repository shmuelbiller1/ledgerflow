/**
 * Stripe Connect business onboarding & payout/charge sync adapter (`#1073 §3 INT-1`).
 *
 * Stores connected Stripe accounts (`acct_...`) in the workspace's `integrationConnections`
 * vault (`connectionVault.ts`) instead of relying solely on global `STRIPE_SECRET_KEY`,
 * guards all external Stripe API calls via `guardEffect` (`SBX-1`), and ingests balance
 * transactions through registered commands (`transaction.create`) + `externalEntityLinks`.
 */
import type { Firestore } from '../db/firestore';
import { guardEffect } from '../services/sandboxEffects';
import { getStripe, type Stripe } from '../services/stripeService';
import { ingestExternalRecordViaCommand } from './commandIngestion';
import {
  disconnectIntegrationConnection,
  listIntegrationConnections,
  markConnectionReauthRequired,
  upsertIntegrationConnection,
  type PublicIntegrationConnection,
} from './connectionVault';
import {
  registerInboundWebhookProcessor,
  type InboundWebhookContext,
  type InboundWebhookProcessor,
} from './inboundWebhookGateway';
import {
  registerIntegrationSyncAdapter,
  type ExternalSyncItem,
  type IntegrationSyncAdapter,
} from './syncEngine';
import { quarantineSyncException } from './syncQuarantine';

export interface StripeConnectClientLike {
  accounts: {
    create(params: Stripe.AccountCreateParams): Promise<{
      id: string;
      charges_enabled?: boolean;
      payouts_enabled?: boolean;
      details_submitted?: boolean;
      default_currency?: string | null;
      business_profile?: { name?: string | null } | null;
    }>;
    retrieve(accountId: string): Promise<{
      id: string;
      charges_enabled?: boolean;
      payouts_enabled?: boolean;
      details_submitted?: boolean;
      default_currency?: string | null;
      requirements?: { disabled_reason?: string | null } | null;
      business_profile?: { name?: string | null } | null;
    }>;
  };
  accountLinks: {
    create(params: Stripe.AccountLinkCreateParams): Promise<{
      url: string;
      expires_at: number;
    }>;
  };
  balanceTransactions?: {
    list(
      params: { limit: number; starting_after?: string },
      options?: { stripeAccount?: string },
    ): Promise<{
      data: Array<{
        id: string;
        amount: number;
        fee: number;
        net: number;
        currency: string;
        created: number;
        type: string;
        status?: string;
        description?: string | null;
      }>;
      has_more: boolean;
    }>;
  };
}

let stripeConnectClientOverride: StripeConnectClientLike | null = null;

export function setStripeConnectClientForTests(client: StripeConnectClientLike | null): void {
  stripeConnectClientOverride = client;
}

function resolveStripeClient(explicit?: StripeConnectClientLike): StripeConnectClientLike {
  if (explicit) return explicit;
  if (stripeConnectClientOverride) return stripeConnectClientOverride;
  return getStripe() as unknown as StripeConnectClientLike;
}

function assertSafeOnboardingRedirectUrl(rawUrl: string, fieldName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw Object.assign(new Error(`${fieldName} must be a valid URL`), {
      status: 400,
      code: 'INVALID_INPUT',
      cause: err,
    });
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw Object.assign(new Error(`${fieldName} must use HTTPS`), {
      status: 400,
      code: 'INVALID_INPUT',
    });
  }
  return parsed.toString();
}

export interface StartStripeConnectOnboardingInput {
  workspaceId: string;
  actorUid: string;
  returnUrl: string;
  refreshUrl: string;
  country?: string;
  businessEmail?: string;
  displayName?: string;
  cashAccountId?: string;
  revenueAccountId?: string;
  feeAccountId?: string;
  now?: () => Date;
}

export interface StartStripeConnectOnboardingResult {
  connection: PublicIntegrationConnection;
  onboardingUrl: string;
  expiresAt: string;
}

export async function startStripeConnectOnboarding(
  db: Firestore,
  input: StartStripeConnectOnboardingInput,
  deps: { stripe?: StripeConnectClientLike } = {},
): Promise<StartStripeConnectOnboardingResult> {
  const returnUrl = assertSafeOnboardingRedirectUrl(input.returnUrl, 'returnUrl');
  const refreshUrl = assertSafeOnboardingRedirectUrl(input.refreshUrl, 'refreshUrl');
  const country = (input.country ?? 'US').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    throw Object.assign(new Error('country must be a 2-letter ISO code'), {
      status: 400,
      code: 'INVALID_INPUT',
    });
  }

  guardEffect(
    {
      kind: 'integration',
      action: 'stripe.connect.onboard',
      target: input.workspaceId,
    },
    db,
  );

  const stripe = resolveStripeClient(deps.stripe);
  const existingConnections = await listIntegrationConnections(db, input.workspaceId);
  const existingStripe = existingConnections.find(
    c => c.provider === 'stripe' && c.status !== 'disconnected' && c.externalAccountId,
  );

  let connectedAccountId: string;
  let accountSummary: {
    chargesEnabled: boolean;
    payoutsEnabled: boolean;
    detailsSubmitted: boolean;
    defaultCurrency: string | null;
    businessName: string | null;
  };

  if (existingStripe?.externalAccountId) {
    const retrieved = await stripe.accounts.retrieve(existingStripe.externalAccountId);
    connectedAccountId = retrieved.id;
    accountSummary = {
      chargesEnabled: Boolean(retrieved.charges_enabled),
      payoutsEnabled: Boolean(retrieved.payouts_enabled),
      detailsSubmitted: Boolean(retrieved.details_submitted),
      defaultCurrency: retrieved.default_currency ? retrieved.default_currency.toUpperCase() : null,
      businessName: retrieved.business_profile?.name ?? null,
    };
  } else {
    const created = await stripe.accounts.create({
      type: 'express',
      country,
      ...(input.businessEmail ? { email: input.businessEmail } : {}),
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
      metadata: { workspaceId: input.workspaceId },
    });
    connectedAccountId = created.id;
    accountSummary = {
      chargesEnabled: Boolean(created.charges_enabled),
      payoutsEnabled: Boolean(created.payouts_enabled),
      detailsSubmitted: Boolean(created.details_submitted),
      defaultCurrency: created.default_currency ? created.default_currency.toUpperCase() : null,
      businessName: created.business_profile?.name ?? null,
    };
  }

  const link = await stripe.accountLinks.create({
    account: connectedAccountId,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: 'account_onboarding',
  });

  const prevMeta = (existingStripe?.metadata ?? {}) as Record<string, string | number | boolean | null>;
  const status =
    accountSummary.chargesEnabled && accountSummary.detailsSubmitted ? 'connected' : 'pending_auth';

  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: existingStripe?.id,
    provider: 'stripe',
    displayName:
      input.displayName?.trim() ||
      existingStripe?.displayName ||
      accountSummary.businessName ||
      `Stripe (${connectedAccountId})`,
    externalAccountId: connectedAccountId,
    status,
    scopes: ['stripe.connect.express', 'read_balance_transactions'],
    credentials: {
      extra: { connectedAccountId },
    },
    metadata: {
      ...prevMeta,
      connectType: 'express',
      country,
      chargesEnabled: accountSummary.chargesEnabled,
      payoutsEnabled: accountSummary.payoutsEnabled,
      detailsSubmitted: accountSummary.detailsSubmitted,
      defaultCurrency: accountSummary.defaultCurrency,
      ...(input.cashAccountId ? { cashAccountId: input.cashAccountId } : {}),
      ...(input.revenueAccountId ? { revenueAccountId: input.revenueAccountId } : {}),
      ...(input.feeAccountId ? { feeAccountId: input.feeAccountId } : {}),
    },
    actorUid: input.actorUid,
    now: input.now,
  });

  return {
    connection,
    onboardingUrl: link.url,
    expiresAt: new Date(link.expires_at * 1000).toISOString(),
  };
}

export async function refreshStripeConnectStatus(
  db: Firestore,
  input: {
    workspaceId: string;
    connectionId: string;
    actorUid: string;
    now?: () => Date;
  },
  deps: { stripe?: StripeConnectClientLike } = {},
): Promise<{ connection: PublicIntegrationConnection }> {
  guardEffect(
    {
      kind: 'integration',
      action: 'stripe.connect.refresh',
      target: input.connectionId,
    },
    db,
  );

  const connections = await listIntegrationConnections(db, input.workspaceId);
  const current = connections.find(c => c.id === input.connectionId && c.provider === 'stripe');
  if (!current || !current.externalAccountId) {
    throw Object.assign(new Error('Stripe Connect connection not found in this workspace'), {
      status: 404,
      code: 'NOT_FOUND',
    });
  }

  const stripe = resolveStripeClient(deps.stripe);
  const retrieved = await stripe.accounts.retrieve(current.externalAccountId);
  const chargesEnabled = Boolean(retrieved.charges_enabled);
  const payoutsEnabled = Boolean(retrieved.payouts_enabled);
  const detailsSubmitted = Boolean(retrieved.details_submitted);
  const disabledReason = retrieved.requirements?.disabled_reason ?? null;

  const nextStatus = disabledReason
    ? 'reauth_required'
    : chargesEnabled && detailsSubmitted
      ? 'connected'
      : 'pending_auth';

  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: current.id,
    provider: 'stripe',
    displayName: current.displayName,
    externalAccountId: current.externalAccountId,
    status: nextStatus,
    scopes: current.scopes,
    credentials: {
      extra: { connectedAccountId: current.externalAccountId },
    },
    metadata: {
      ...current.metadata,
      chargesEnabled,
      payoutsEnabled,
      detailsSubmitted,
      defaultCurrency: retrieved.default_currency ? retrieved.default_currency.toUpperCase() : null,
      disabledReason,
    },
    actorUid: input.actorUid,
    now: input.now,
  });

  return { connection };
}

/**
 * Builds the `IntegrationSyncAdapter` for Stripe Connect balance transactions.
 * Maps each settled charge/payment balance transaction into a balanced `transaction.create`
 * command invocation (net cash + Stripe fee vs gross revenue) deduplicated by `externalEntityLinks`.
 */
export function createStripeConnectSyncAdapter(
  deps: { stripe?: StripeConnectClientLike } = {},
): IntegrationSyncAdapter {
  return {
    async pullPage({ connection, cursor, pageSize }) {
      const stripe = resolveStripeClient(deps.stripe);
      if (!stripe.balanceTransactions) {
        return { records: [], nextCursor: cursor, hasMore: false };
      }
      const connectedAccountId = connection.externalAccountId;
      if (!connectedAccountId) {
        return { records: [], nextCursor: cursor, hasMore: false };
      }
      const meta = connection.metadata ?? {};
      const cashAccountId = typeof meta.cashAccountId === 'string' ? meta.cashAccountId : '';
      const revenueAccountId = typeof meta.revenueAccountId === 'string' ? meta.revenueAccountId : '';
      const feeAccountId = typeof meta.feeAccountId === 'string' ? meta.feeAccountId : '';

      if (!cashAccountId || !revenueAccountId) {
        throw Object.assign(
          new Error('Configure cashAccountId and revenueAccountId on the Stripe connection before syncing'),
          { status: 400, code: 'MISSING_STRIPE_ACCOUNT_MAPPING' },
        );
      }

      const page = await stripe.balanceTransactions.list(
        {
          limit: pageSize,
          ...(cursor ? { starting_after: cursor } : {}),
        },
        { stripeAccount: connectedAccountId },
      );

      const records: ExternalSyncItem[] = [];
      for (const btxn of page.data) {
        if (btxn.type !== 'charge' && btxn.type !== 'payment') continue;
        if (btxn.amount === 0) continue;

        const dateIso = new Date(btxn.created * 1000).toISOString().slice(0, 10);
        const currency = btxn.currency.toUpperCase();
        const description = btxn.description?.trim() || `Stripe ${btxn.type} ${btxn.id}`;

        const lines: Array<{ accountId: string; amountCents: number; description: string }> = [];
        if (btxn.fee !== 0 && feeAccountId) {
          lines.push(
            { accountId: cashAccountId, amountCents: btxn.net, description },
            { accountId: feeAccountId, amountCents: btxn.fee, description: `Stripe fee (${btxn.id})` },
            { accountId: revenueAccountId, amountCents: -btxn.amount, description },
          );
        } else {
          lines.push(
            { accountId: cashAccountId, amountCents: btxn.net, description },
            { accountId: revenueAccountId, amountCents: -btxn.net, description },
          );
        }

        records.push({
          entityType: 'transaction',
          externalId: btxn.id,
          externalVersion: btxn.status ?? 'available',
          commandName: 'journal.create',
          input: {
            transaction: {
              workspaceId: connection.workspaceId,
              date: dateIso,
              description,
              currency,
              totalAmountCents: Math.abs(btxn.amount),
              status: 'completed',
              type: 'actual',
              lines,
            },
          },
          diagnosticPayload: {
            id: btxn.id,
            type: btxn.type,
            currency,
            amount: btxn.amount,
            fee: btxn.fee,
            net: btxn.net,
          },
        });
      }

      const lastId = page.data.at(-1)?.id ?? cursor;
      return {
        records,
        nextCursor: lastId,
        hasMore: page.has_more,
      };
    },
  };
}

export function registerStripeConnectSyncAdapter(
  deps: { stripe?: StripeConnectClientLike } = {},
): () => void {
  return registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter(deps));
}

function asPlainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Stripe Connect inbound webhook lifecycle processor (`#1073 §3 INT-1` Phase 2).
 *
 * Handles:
 *  - `account.updated`: updates connected-account capabilities & onboarding state in `integrationConnections`,
 *    marking `reauth_required` when Stripe disables the account for past-due or rejected requirements.
 *  - `account.application.deauthorized`: marks the workspace's Stripe connection `disconnected`.
 *  - `payout.paid`: posts an idempotent clearing-to-bank transfer (`journal.create`) via `externalEntityLinks`,
 *    or quarantines `UNMAPPED_ACCOUNT` when `cashAccountId` / `payoutBankAccountId` is not yet configured.
 *  - `payout.failed`: records a diagnostic exception in `syncExceptions` for operator triage.
 */
export function createStripeConnectWebhookProcessor(): InboundWebhookProcessor {
  return async (ctx: InboundWebhookContext): Promise<void> => {
    const { db, connection, eventType, payload } = ctx;
    const dataWrapper = asPlainObject(payload.data);
    const obj = asPlainObject(dataWrapper.object);
    const nowIso = new Date().toISOString();

    if (eventType === 'account.application.deauthorized') {
      await disconnectIntegrationConnection(db, connection.workspaceId, connection.id);
      return;
    }

    if (eventType === 'account.updated') {
      const chargesEnabled = Boolean(obj.charges_enabled);
      const payoutsEnabled = Boolean(obj.payouts_enabled);
      const detailsSubmitted = Boolean(obj.details_submitted);
      const reqs = asPlainObject(obj.requirements);
      const disabledReason =
        typeof reqs.disabled_reason === 'string' && reqs.disabled_reason.trim()
          ? reqs.disabled_reason.trim()
          : null;

      const needsReauth =
        disabledReason !== null &&
        (disabledReason.startsWith('requirements.past_due') || disabledReason.startsWith('rejected.'));
      if (needsReauth) {
        await markConnectionReauthRequired(
          db,
          connection.workspaceId,
          connection.id,
          `Stripe Connect account requires attention (${disabledReason})`,
        );
      }
      await db.runTransaction(async tx => {
        const ref = db.collection('integrationConnections').doc(connection.id);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const existing = asPlainObject(snap.data());
        const prevMeta = asPlainObject(existing.metadata);
        const nextMeta: Record<string, unknown> = {
          ...prevMeta,
          chargesEnabled,
          payoutsEnabled,
          detailsSubmitted,
          disabledReason,
          onboardingComplete: chargesEnabled && detailsSubmitted,
        };
        const nextStatus = needsReauth
          ? 'reauth_required'
          : chargesEnabled && detailsSubmitted
            ? 'connected'
            : (existing.status ?? connection.status);
        tx.set(ref, {
          ...existing,
          metadata: nextMeta,
          status: nextStatus,
          ...(nextStatus === 'connected' ? { lastError: null } : {}),
          updatedAt: nowIso,
        });
      });
      return;
    }

    if (eventType === 'payout.failed') {
      const payoutId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : ctx.externalEventId;
      const failureCode = typeof obj.failure_code === 'string' ? obj.failure_code : 'payout_failed';
      const failureMessage =
        typeof obj.failure_message === 'string' && obj.failure_message.trim()
          ? obj.failure_message.trim()
          : `Stripe payout ${payoutId} failed (${failureCode})`;
      await quarantineSyncException(db, {
        workspaceId: connection.workspaceId,
        connectionId: connection.id,
        provider: 'stripe',
        entityType: 'transaction',
        externalId: payoutId,
        reasonCode: 'VALIDATION_REFUSED',
        message: failureMessage,
        payload: {
          payoutId,
          failureCode,
          amount: obj.amount ?? null,
          currency: obj.currency ?? null,
        },
      });
      return;
    }

    if (eventType === 'payout.paid') {
      const payoutId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      const rawAmount = typeof obj.amount === 'number' && Number.isFinite(obj.amount) ? Math.round(obj.amount) : 0;
      if (!payoutId || rawAmount <= 0) return;

      const meta = (connection.metadata ?? {}) as Record<string, unknown>;
      const clearingAccountId = typeof meta.cashAccountId === 'string' ? meta.cashAccountId.trim() : '';
      const payoutBankAccountId =
        typeof meta.payoutBankAccountId === 'string' ? meta.payoutBankAccountId.trim() : '';
      const currency =
        typeof obj.currency === 'string' && obj.currency.trim()
          ? obj.currency.trim().toUpperCase()
          : 'USD';

      if (!clearingAccountId || !payoutBankAccountId) {
        await quarantineSyncException(db, {
          workspaceId: connection.workspaceId,
          connectionId: connection.id,
          provider: 'stripe',
          entityType: 'transaction',
          externalId: payoutId,
          reasonCode: 'UNMAPPED_ACCOUNT',
          message:
            'Stripe payout received before cashAccountId and payoutBankAccountId were mapped on the connection.',
          payload: {
            payoutId,
            amount: rawAmount,
            currency,
          },
        });
        return;
      }

      const arrivalSec =
        typeof obj.arrival_date === 'number' && Number.isFinite(obj.arrival_date)
          ? obj.arrival_date
          : typeof obj.created === 'number' && Number.isFinite(obj.created)
            ? obj.created
            : Math.floor(Date.now() / 1000);
      const dateIso = new Date(arrivalSec * 1000).toISOString().slice(0, 10);
      const description =
        typeof obj.description === 'string' && obj.description.trim()
          ? obj.description.trim()
          : `Stripe payout ${payoutId}`;

      const wsSnap = await db.collection('workspaces').doc(connection.workspaceId).get();
      const ownerUid =
        typeof wsSnap.data()?.uid === 'string' && wsSnap.data()?.uid
          ? String(wsSnap.data()?.uid)
          : connection.createdBy || 'system:stripe-webhook';

      await ingestExternalRecordViaCommand({
        db,
        workspaceId: connection.workspaceId,
        actorUser: { uid: ownerUid },
        connectionId: connection.id,
        provider: 'stripe',
        entityType: 'transaction',
        externalId: payoutId,
        externalVersion: 'paid',
        commandName: 'journal.create',
        input: {
          transaction: {
            workspaceId: connection.workspaceId,
            date: dateIso,
            description,
            currency,
            totalAmountCents: rawAmount,
            status: 'completed',
            type: 'actual',
            lines: [
              { accountId: payoutBankAccountId, amountCents: rawAmount, description },
              { accountId: clearingAccountId, amountCents: -rawAmount, description },
            ],
          },
        },
        diagnosticPayload: {
          payoutId,
          amount: rawAmount,
          currency,
          date: dateIso,
        },
      });
    }
  };
}

export function registerStripeConnectWebhookProcessor(): () => void {
  return registerInboundWebhookProcessor('stripe', createStripeConnectWebhookProcessor());
}
