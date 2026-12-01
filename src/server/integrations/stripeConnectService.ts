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
import {
  listIntegrationConnections,
  upsertIntegrationConnection,
  type PublicIntegrationConnection,
} from './connectionVault';
import {
  registerIntegrationSyncAdapter,
  type ExternalSyncItem,
  type IntegrationSyncAdapter,
} from './syncEngine';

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
