/**
 * Stripe Connect business onboarding & payout/charge sync adapter (`#1073 §3 INT-1`).
 */
import type { Firestore } from '../db/firestore';
import { guardEffect } from '../services/sandboxEffects';
import { getStripe, type Stripe } from '../services/stripeService';
import { ingestExternalRecordViaCommand } from './commandIngestion';
import {
  disconnectIntegrationConnection,
  getIntegrationCredentials,
  listIntegrationConnections,
  markConnectionReauthRequired,
  upsertIntegrationConnection,
  type PublicIntegrationConnection,
} from './connectionVault';
import { findExternalEntityLink } from './externalLinks';
import {
  registerInboundWebhookProcessor,
  type InboundWebhookContext,
  type InboundWebhookProcessor,
} from './inboundWebhookGateway';
import {
  hasIntegrationSyncAdapter,
  registerIntegrationSyncAdapter,
  type ExternalSyncItem,
  type IntegrationSyncAdapter,
} from './syncEngine';
import { quarantineSyncException, resolveSyncException, syncExceptionDocId } from './syncQuarantine';
import { bookCurrencyFrom } from '../../lib/bookCurrency';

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
    create(params: Stripe.AccountLinkCreateParams): Promise<{ url: string; expires_at: number }>;
  };
  balanceTransactions?: {
    list(
      params: { limit: number; starting_after?: string; created?: { gte?: number } },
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
  return explicit ?? stripeConnectClientOverride ?? (getStripe() as unknown as StripeConnectClientLike);
}

function httpErr(message: string, status: number, code: string, cause?: unknown): Error {
  return Object.assign(new Error(message), { status, code, ...(cause !== undefined ? { cause } : {}) });
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function assertSafeRedirectUrl(rawUrl: string, fieldName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw httpErr(`${fieldName} must be a valid URL`, 400, 'INVALID_INPUT', err);
  }
  const localHttp = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !localHttp) {
    throw httpErr(`${fieldName} must use HTTPS`, 400, 'INVALID_INPUT');
  }
  return parsed.toString();
}

function summarizeAccount(acct: {
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  default_currency?: string | null;
  business_profile?: { name?: string | null } | null;
}) {
  return {
    chargesEnabled: Boolean(acct.charges_enabled),
    payoutsEnabled: Boolean(acct.payouts_enabled),
    detailsSubmitted: Boolean(acct.details_submitted),
    defaultCurrency: acct.default_currency ? acct.default_currency.toUpperCase() : null,
    businessName: acct.business_profile?.name ?? null,
  };
}

async function loadSavedCredentials(db: Firestore, workspaceId: string, connectionId?: string) {
  if (!connectionId) return undefined;
  return getIntegrationCredentials(db, workspaceId, connectionId)
    .then(r => r.credentials)
    .catch(() => undefined);
}

async function resolveOwnerUid(db: Firestore, connection: { workspaceId: string; createdBy?: string }): Promise<string> {
  const wsSnap = await db.collection('workspaces').doc(connection.workspaceId).get();
  const uid = wsSnap.data()?.uid;
  return typeof uid === 'string' && uid ? uid : connection.createdBy || 'system:stripe-webhook';
}

function buildPayoutSyncItem(opts: {
  workspaceId: string;
  payoutId: string;
  amountCents: number;
  currency: string;
  dateIso: string;
  description: string;
  clearingAccountId: string;
  payoutBankAccountId: string;
}): ExternalSyncItem {
  const { workspaceId, payoutId, amountCents, currency, dateIso, description, clearingAccountId, payoutBankAccountId } = opts;
  return {
    entityType: 'transaction',
    externalId: payoutId,
    externalVersion: 'paid',
    commandName: 'journal.create',
    input: {
      transaction: {
        workspaceId,
        date: dateIso,
        description,
        currency,
        totalAmountCents: amountCents,
        status: 'completed',
        type: 'actual',
        lines: [
          { accountId: payoutBankAccountId, amountCents, description },
          { accountId: clearingAccountId, amountCents: -amountCents, description },
        ],
      },
    },
    diagnosticPayload: {
      kind: 'stripe_payout',
      payoutId,
      amountCents,
      amount: amountCents,
      currency,
      date: dateIso,
      description,
    },
  };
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
  const returnUrl = assertSafeRedirectUrl(input.returnUrl, 'returnUrl');
  const refreshUrl = assertSafeRedirectUrl(input.refreshUrl, 'refreshUrl');
  const country = (input.country ?? 'US').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw httpErr('country must be a 2-letter ISO code', 400, 'INVALID_INPUT');

  guardEffect({ kind: 'integration', action: 'stripe.connect.onboard', target: input.workspaceId }, db);

  const stripe = resolveStripeClient(deps.stripe);
  const existingStripe = (await listIntegrationConnections(db, input.workspaceId)).find(
    c => c.provider === 'stripe' && c.status !== 'disconnected' && c.externalAccountId,
  );

  const acct = existingStripe?.externalAccountId
    ? await stripe.accounts.retrieve(existingStripe.externalAccountId)
    : await stripe.accounts.create({
        type: 'express',
        country,
        ...(input.businessEmail ? { email: input.businessEmail } : {}),
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        metadata: { workspaceId: input.workspaceId },
      });
  const connectedAccountId = acct.id;
  const summary = summarizeAccount(acct);
  const link = await stripe.accountLinks.create({
    account: connectedAccountId,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: 'account_onboarding',
  });

  const existingCredentials = await loadSavedCredentials(db, input.workspaceId, existingStripe?.id);
  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: existingStripe?.id,
    provider: 'stripe',
    displayName: input.displayName?.trim() || existingStripe?.displayName || summary.businessName || `Stripe (${connectedAccountId})`,
    externalAccountId: connectedAccountId,
    status: summary.chargesEnabled && summary.detailsSubmitted ? 'connected' : 'pending_auth',
    scopes: ['stripe.connect.express', 'read_balance_transactions'],
    credentials: { ...existingCredentials, extra: { ...(existingCredentials?.extra ?? {}), connectedAccountId } },
    metadata: {
      ...((existingStripe?.metadata ?? {}) as Record<string, string | number | boolean | null>),
      connectType: 'express',
      country,
      chargesEnabled: summary.chargesEnabled,
      payoutsEnabled: summary.payoutsEnabled,
      detailsSubmitted: summary.detailsSubmitted,
      defaultCurrency: summary.defaultCurrency,
      ...(input.cashAccountId ? { cashAccountId: input.cashAccountId } : {}),
      ...(input.revenueAccountId ? { revenueAccountId: input.revenueAccountId } : {}),
      ...(input.feeAccountId ? { feeAccountId: input.feeAccountId } : {}),
    },
    actorUid: input.actorUid,
    now: input.now,
  });

  return { connection, onboardingUrl: link.url, expiresAt: new Date(link.expires_at * 1000).toISOString() };
}

export async function refreshStripeConnectStatus(
  db: Firestore,
  input: { workspaceId: string; connectionId: string; actorUid: string; now?: () => Date },
  deps: { stripe?: StripeConnectClientLike } = {},
): Promise<{ connection: PublicIntegrationConnection }> {
  guardEffect({ kind: 'integration', action: 'stripe.connect.refresh', target: input.connectionId }, db);

  const current = (await listIntegrationConnections(db, input.workspaceId)).find(
    c => c.id === input.connectionId && c.provider === 'stripe',
  );
  if (!current?.externalAccountId) {
    throw httpErr('Stripe Connect connection not found in this workspace', 404, 'NOT_FOUND');
  }

  const retrieved = await resolveStripeClient(deps.stripe).accounts.retrieve(current.externalAccountId);
  const summary = summarizeAccount(retrieved);
  const disabledReason = retrieved.requirements?.disabled_reason ?? null;
  const existingCredentials = await loadSavedCredentials(db, input.workspaceId, current.id);

  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: current.id,
    provider: 'stripe',
    displayName: current.displayName,
    externalAccountId: current.externalAccountId,
    status: disabledReason ? 'reauth_required' : summary.chargesEnabled && summary.detailsSubmitted ? 'connected' : 'pending_auth',
    scopes: current.scopes,
    credentials: {
      ...existingCredentials,
      extra: { ...(existingCredentials?.extra ?? {}), connectedAccountId: current.externalAccountId },
    },
    metadata: {
      ...current.metadata,
      chargesEnabled: summary.chargesEnabled,
      payoutsEnabled: summary.payoutsEnabled,
      detailsSubmitted: summary.detailsSubmitted,
      defaultCurrency: summary.defaultCurrency,
      disabledReason,
    },
    actorUid: input.actorUid,
    now: input.now,
  });

  return { connection };
}

/**
 * OPEN-027 (#1096): Stripe lists balance transactions newest first. The sync used to page with
 * `starting_after` and keep the oldest id as its cursor, so after the first run every later run asked
 * only for rows older than that one, and no new charge or fee was ever booked.
 *
 * The cursor now holds a floor (`created` in seconds): each run lists everything created at or after
 * it, newest first, paging down with `starting_after`; when the run reaches the end, the floor moves
 * up to the newest row seen. Rows on the floor's own second are listed again and skipped as unchanged
 * (the import is idempotent by id and content). An old cursor (a bare id) starts again from the
 * beginning once, which books whatever the old cursor missed.
 */
interface StripeSyncCursor {
  v: 2;
  floor: number;
  top: number;
  after: string | null;
  /**
   * M1 (#1372): refunds, Stripe fees and other balance types are booked automatically only from this
   * time (seconds) on. On a connection that synced before they were booked, older ones are listed as
   * exceptions (a retry books one), so a refund someone already entered by hand is not booked twice;
   * a new connection books them all (0).
   */
  wide: number;
}

/** A row Stripe makes visible a little after its `created` time is still listed by the next run. */
const FLOOR_LOOKBACK_SECONDS = 3600;

export function parseStripeSyncCursor(cursor: string | null, nowSeconds = Math.floor(Date.now() / 1000)): StripeSyncCursor {
  if (cursor && cursor.startsWith('{')) {
    try {
      const parsed = JSON.parse(cursor) as Partial<StripeSyncCursor>;
      if (parsed.v === 2 && Number.isSafeInteger(parsed.floor) && Number.isSafeInteger(parsed.top)) {
        return {
          v: 2,
          floor: parsed.floor as number,
          top: parsed.top as number,
          after: typeof parsed.after === 'string' && parsed.after ? parsed.after : null,
          wide: Number.isSafeInteger(parsed.wide) ? (parsed.wide as number) : nowSeconds,
        };
      }
    } catch { /* an unreadable cursor starts again from the beginning */ }
  }
  // No cursor: a connection's first sync books every type. An old or unreadable cursor: the sync
  // already ran, so the newly booked types start now.
  return { v: 2, floor: 0, top: 0, after: null, wide: cursor ? nowSeconds : 0 };
}

/** H2 (#1372): why a Stripe amount in `currency` cannot be booked in these books, or null when it can. */
function currencyRefusal(currency: string, bookCurrency: string | undefined, what: string): ExternalSyncItem['refusal'] | null {
  if (!bookCurrency) {
    const detail = `${what} is in ${currency || 'no currency'}, and the workspace has no currency set.`;
    return { reasonCode: 'CURRENCY_MISMATCH', detail, message: `${detail} Set the workspace currency, then retry this item.` };
  }
  if (!currency) {
    const detail = `${what} has no currency.`;
    return { reasonCode: 'CURRENCY_MISMATCH', detail, message: `${detail} It is not booked.` };
  }
  if (currency !== bookCurrency) {
    const detail = `${what} is in ${currency}, but the books are in ${bookCurrency}.`;
    return {
      reasonCode: 'CURRENCY_MISMATCH',
      detail,
      message: `${detail} It is not booked at 1:1; record it by hand at the rate used, then mark this item ignored.`,
    };
  }
  return null;
}

interface StripeBalanceRow {
  id: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  created: number;
  type: string;
  status?: string | null;
  description?: string | null;
}

/** Balance types that are payouts: booked from the payout webhooks, not from the balance list. */
const PAYOUT_BALANCE_TYPES = new Set(['payout', 'payout_cancel', 'payout_failure', 'payout_minimum_balance_hold', 'payout_minimum_balance_release']);
/** Sales and their refunds go against revenue (a refund as a reduction); Stripe's own fees to the fee account. */
const SALE_BALANCE_TYPES = new Set(['charge', 'payment', 'refund', 'payment_refund']);
const FEE_BALANCE_TYPES = new Set(['stripe_fee', 'tax_fee']);

function balanceKind(type: string): 'sale' | 'fee' | 'other' {
  if (SALE_BALANCE_TYPES.has(type)) return 'sale';
  if (FEE_BALANCE_TYPES.has(type)) return 'fee';
  return 'other';
}

/**
 * The journal entry for one Stripe balance transaction. The diagnostic payload keeps every field the
 * entry is built from (`kind: 'stripe_balance_transaction'`), so a row quarantined for its currency
 * can be rebuilt on retry once the books can take it (#1372 H2, audit B1).
 */
function buildBalanceTransactionItem(
  workspaceId: string,
  btxn: StripeBalanceRow,
  accounts: { cashAccountId: string; revenueAccountId: string; feeAccountId: string },
  bookCurrency: string | undefined,
): ExternalSyncItem {
  const { cashAccountId, revenueAccountId, feeAccountId } = accounts;
  const dateIso = new Date(btxn.created * 1000).toISOString().slice(0, 10);
  const currency = btxn.currency.toUpperCase();
  const description = btxn.description?.trim() || `Stripe ${btxn.type} ${btxn.id}`;
  const what = `Stripe ${btxn.type} ${btxn.id}`;
  const kind = balanceKind(btxn.type);
  // M1 (#1372): a balance type this sync cannot place is listed for a person instead of being skipped,
  // so the clearing account's difference from the payouts can be explained.
  const refusal = currencyRefusal(currency, bookCurrency, what)
    ?? (kind === 'other'
      ? { reasonCode: 'VALIDATION_REFUSED' as const, message: `${what} is not booked automatically: record it by hand against the Stripe clearing account, then mark this item resolved.` }
      : kind === 'fee' && !feeAccountId
        ? { reasonCode: 'UNMAPPED_ACCOUNT' as const, message: `${what} is a Stripe fee, and the connection has no fee account: set one, then retry this item.` }
        : null);
  const lines = kind === 'fee'
    ? [
        { accountId: cashAccountId, amountCents: btxn.net, description },
        { accountId: feeAccountId, amountCents: -btxn.net, description },
      ]
    : btxn.fee !== 0 && feeAccountId
      ? [
          { accountId: cashAccountId, amountCents: btxn.net, description },
          { accountId: feeAccountId, amountCents: btxn.fee, description: `Stripe fee (${btxn.id})` },
          { accountId: revenueAccountId, amountCents: -btxn.amount, description },
        ]
      : [
          { accountId: cashAccountId, amountCents: btxn.net, description },
          { accountId: revenueAccountId, amountCents: -btxn.net, description },
        ];
  return {
    entityType: 'transaction',
    externalId: btxn.id,
    externalVersion: btxn.status ?? 'available',
    commandName: 'journal.create',
    input: {
      transaction: {
        workspaceId,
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
      kind: 'stripe_balance_transaction',
      id: btxn.id,
      type: btxn.type,
      currency,
      amount: btxn.amount,
      fee: btxn.fee,
      net: btxn.net,
      created: btxn.created,
      status: btxn.status ?? null,
      description: btxn.description ?? null,
    },
    ...(refusal ? { refusal } : {}),
  };
}

/** A saved balance-transaction payload as the row it came from, or null when it is not one. */
function balanceRowFromSaved(saved: Record<string, unknown>, externalId: string): StripeBalanceRow | null {
  const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
  const amount = int(saved.amount);
  const fee = int(saved.fee);
  const net = int(saved.net);
  const created = int(saved.created);
  const type = typeof saved.type === 'string' ? saved.type : '';
  const currency = typeof saved.currency === 'string' ? saved.currency.trim() : '';
  if (saved.id !== externalId || amount === null || fee === null || net === null || created === null) return null;
  if (!type || PAYOUT_BALANCE_TYPES.has(type) || amount === 0 || net !== amount - fee) return null;
  return {
    id: externalId,
    amount,
    fee,
    net,
    currency,
    created,
    type,
    status: typeof saved.status === 'string' ? saved.status : null,
    description: typeof saved.description === 'string' ? saved.description : null,
  };
}

export function createStripeConnectSyncAdapter(
  deps: { stripe?: StripeConnectClientLike } = {},
): IntegrationSyncAdapter {
  return {
    async pullPage({ connection, cursor, pageSize, bookCurrency }) {
      const stripe = resolveStripeClient(deps.stripe);
      const connectedAccountId = connection.externalAccountId;
      if (!stripe.balanceTransactions || !connectedAccountId) {
        return { records: [], nextCursor: cursor, hasMore: false };
      }
      const meta = connection.metadata ?? {};
      const cashAccountId = typeof meta.cashAccountId === 'string' ? meta.cashAccountId : '';
      const revenueAccountId = typeof meta.revenueAccountId === 'string' ? meta.revenueAccountId : '';
      const feeAccountId = typeof meta.feeAccountId === 'string' ? meta.feeAccountId : '';
      if (!cashAccountId || !revenueAccountId) {
        throw httpErr(
          'Configure cashAccountId and revenueAccountId on the Stripe connection before syncing',
          400,
          'MISSING_STRIPE_ACCOUNT_MAPPING',
        );
      }

      const position = parseStripeSyncCursor(cursor);
      const page = await stripe.balanceTransactions.list(
        {
          limit: pageSize,
          ...(position.floor > 0 ? { created: { gte: position.floor } } : {}),
          ...(position.after ? { starting_after: position.after } : {}),
        },
        { stripeAccount: connectedAccountId },
      );
      let top = position.top;
      for (const btxn of page.data) if (Number.isSafeInteger(btxn.created) && btxn.created > top) top = btxn.created;
      const last = page.data.at(-1)?.id;
      const nextPosition: StripeSyncCursor = page.has_more && last
        ? { v: 2, floor: position.floor, top, after: last, wide: position.wide }
        : { v: 2, floor: Math.max(position.floor, top - FLOOR_LOOKBACK_SECONDS, 0), top, after: null, wide: position.wide };

      const records: ExternalSyncItem[] = [];
      for (const btxn of page.data) {
        // Payouts are booked from their own webhook (payout.paid / payout.failed), never twice here.
        if (PAYOUT_BALANCE_TYPES.has(btxn.type) || btxn.amount === 0) continue;
        const item = buildBalanceTransactionItem(connection.workspaceId, btxn, { cashAccountId, revenueAccountId, feeAccountId }, bookCurrency);
        if (btxn.type !== 'charge' && btxn.type !== 'payment' && btxn.created < position.wide && !item.refusal) {
          // Made before this connection booked refunds and fees: it may already have been entered by
          // hand, so it is listed instead of booked. A retry books it; resolving it leaves it out.
          records.push({
            ...item,
            refusal: {
              reasonCode: 'VALIDATION_REFUSED',
              message: `Stripe ${btxn.type} ${btxn.id} is from before LedgerFlow booked Stripe refunds and fees. If it was not entered by hand, retry this item to book it; if it was, mark it resolved.`,
            },
          });
          continue;
        }
        records.push(item);
      }

      return { records, nextCursor: JSON.stringify(nextPosition), hasMore: page.has_more };
    },
    async fetchEntity({ connection, entityType, externalId, exception, bookCurrency }) {
      if (entityType !== 'transaction') return null;
      const saved = asObj(exception?.sanitizedPayload);
      const meta = asObj(connection.metadata);
      if (saved.kind === 'stripe_balance_transaction') {
        const row = balanceRowFromSaved(saved, externalId);
        const cashAccountId = typeof meta.cashAccountId === 'string' ? meta.cashAccountId : '';
        const revenueAccountId = typeof meta.revenueAccountId === 'string' ? meta.revenueAccountId : '';
        const feeAccountId = typeof meta.feeAccountId === 'string' ? meta.feeAccountId : '';
        if (!row || !cashAccountId || !revenueAccountId) return null;
        return buildBalanceTransactionItem(connection.workspaceId, row, { cashAccountId, revenueAccountId, feeAccountId }, bookCurrency);
      }
      // OPEN-028 (#1097): only a paid payout parked for its account mapping or currency is booked on
      // retry. A failed payout's record also carries a payoutId; booking it would post money that never arrived.
      if (saved.kind !== 'stripe_payout') return null;
      const clearingAccountId = typeof meta.cashAccountId === 'string' ? meta.cashAccountId.trim() : '';
      const payoutBankAccountId = typeof meta.payoutBankAccountId === 'string' ? meta.payoutBankAccountId.trim() : '';
      if (!clearingAccountId || !payoutBankAccountId) {
        throw httpErr(
          'Configure cashAccountId and payoutBankAccountId on the Stripe connection before retrying.',
          422,
          'UNMAPPED_ACCOUNT',
        );
      }
      const payoutId = typeof saved.payoutId === 'string' && saved.payoutId.trim() ? saved.payoutId.trim() : externalId;
      const rawAmount =
        typeof saved.amountCents === 'number' && Number.isFinite(saved.amountCents)
          ? Math.round(saved.amountCents)
          : typeof saved.amount === 'number' && Number.isFinite(saved.amount)
            ? Math.round(saved.amount)
            : 0;
      if (!payoutId || rawAmount <= 0) return null;
      const currency = typeof saved.currency === 'string' && saved.currency.trim() ? saved.currency.trim().toUpperCase() : '';

      const item = buildPayoutSyncItem({
        workspaceId: connection.workspaceId,
        payoutId,
        amountCents: rawAmount,
        currency,
        dateIso: typeof saved.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.date) ? saved.date : new Date().toISOString().slice(0, 10),
        description: typeof saved.description === 'string' && saved.description.trim() ? saved.description.trim() : `Stripe payout ${payoutId}`,
        clearingAccountId,
        payoutBankAccountId,
      });
      const refusal = currencyRefusal(currency, bookCurrency ?? '', `Stripe payout ${payoutId}`);
      return refusal ? { ...item, refusal } : item;
    },
  };
}

export function registerStripeConnectSyncAdapter(
  deps: { stripe?: StripeConnectClientLike } = {},
): () => void {
  return registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter(deps));
}

function eventDateIso(obj: Record<string, unknown>): string {
  const sec =
    typeof obj.arrival_date === 'number' && Number.isFinite(obj.arrival_date)
      ? obj.arrival_date
      : typeof obj.created === 'number' && Number.isFinite(obj.created)
        ? obj.created
        : Math.floor(Date.now() / 1000);
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

/** Whether Stripe already reported this payout failed (its failure exception or its reversal link). */
async function payoutAlreadyFailed(
  db: Firestore,
  connection: { id: string; workspaceId: string },
  payoutId: string,
): Promise<boolean> {
  const link = await findExternalEntityLink(db, {
    workspaceId: connection.workspaceId,
    provider: 'stripe',
    connectionId: connection.id,
    entityType: 'transaction',
    externalId: payoutId,
  });
  if (link?.externalVersion === 'failed') return true;
  const failureId = syncExceptionDocId({ workspaceId: connection.workspaceId, connectionId: connection.id, entityType: 'transaction', externalId: payoutId, reasonCode: 'VALIDATION_REFUSED' });
  const failure = (await db.collection('syncExceptions').doc(failureId).get()).data() as { workspaceId?: string; sanitizedPayload?: Record<string, unknown> } | undefined;
  return failure?.workspaceId === connection.workspaceId && typeof failure.sanitizedPayload?.failureCode === 'string';
}

export function createStripeConnectWebhookProcessor(): InboundWebhookProcessor {
  return async (ctx: InboundWebhookContext): Promise<void> => {
    const { db, connection, eventType, payload } = ctx;
    const obj = asObj(asObj(payload.data).object);
    const connMeta = asObj(connection.metadata);
    const expectedLivemode =
      typeof connMeta.livemode === 'boolean'
        ? connMeta.livemode
        : !/^[sr]k_test_/i.test(process.env.STRIPE_SECRET_KEY ?? '');
    if (typeof payload.livemode !== 'boolean' || payload.livemode !== expectedLivemode) {
      throw httpErr(
        `Stripe webhook livemode mismatch: expected livemode=${String(expectedLivemode)}, received ${String(payload.livemode)}`,
        422,
        'STRIPE_LIVEMODE_MISMATCH',
      );
    }

    const expectedAccountId = typeof connection.externalAccountId === 'string' ? connection.externalAccountId.trim() : '';
    const payloadAccountId = typeof payload.account === 'string' ? payload.account.trim() : '';
    if (!expectedAccountId || payloadAccountId !== expectedAccountId) {
      throw httpErr('Stripe webhook account does not match the workspace connected account', 422, 'STRIPE_ACCOUNT_MISMATCH');
    }
    if (eventType === 'account.updated' && (typeof obj.id !== 'string' || obj.id.trim() !== expectedAccountId)) {
      throw httpErr('Stripe account.updated object id does not match the workspace connected account', 422, 'STRIPE_ACCOUNT_MISMATCH');
    }

    if (eventType === 'account.application.deauthorized') {
      await disconnectIntegrationConnection(db, connection.workspaceId, connection.id);
      return;
    }

    if (eventType === 'account.updated') {
      if (connection.status === 'disconnected') return;
      const chargesEnabled = Boolean(obj.charges_enabled);
      const payoutsEnabled = Boolean(obj.payouts_enabled);
      const detailsSubmitted = Boolean(obj.details_submitted);
      const reqs = asObj(obj.requirements);
      const disabledReason = typeof reqs.disabled_reason === 'string' && reqs.disabled_reason.trim() ? reqs.disabled_reason.trim() : null;
      const needsReauth =
        disabledReason !== null && (disabledReason.startsWith('requirements.past_due') || disabledReason.startsWith('rejected.'));
      let wasDisconnected = false;
      const nowIso = new Date().toISOString();

      await db.runTransaction(async tx => {
        const ref = db.collection('integrationConnections').doc(connection.id);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const existing = asObj(snap.data());
        if (existing.status === 'disconnected') {
          wasDisconnected = true;
          return;
        }
        const nextStatus = needsReauth
          ? 'reauth_required'
          : chargesEnabled && detailsSubmitted
            ? 'connected'
            : (existing.status ?? connection.status);
        tx.set(ref, {
          ...existing,
          metadata: {
            ...asObj(existing.metadata),
            chargesEnabled,
            payoutsEnabled,
            detailsSubmitted,
            disabledReason,
            onboardingComplete: chargesEnabled && detailsSubmitted,
          },
          status: nextStatus,
          ...(nextStatus === 'connected' ? { lastError: null } : {}),
          updatedAt: nowIso,
        });
      });
      if (needsReauth && !wasDisconnected) {
        await markConnectionReauthRequired(
          db,
          connection.workspaceId,
          connection.id,
          `Stripe Connect account requires attention (${disabledReason})`,
        );
      }
      return;
    }

    if (eventType === 'payout.failed') {
      const payoutId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : ctx.externalEventId;
      const failureCode = typeof obj.failure_code === 'string' ? obj.failure_code : 'payout_failed';
      const failureMessage =
        typeof obj.failure_message === 'string' && obj.failure_message.trim()
          ? obj.failure_message.trim()
          : `Stripe payout ${payoutId} failed (${failureCode})`;
      const existingLink = await findExternalEntityLink(db, {
        workspaceId: connection.workspaceId,
        provider: 'stripe',
        connectionId: connection.id,
        entityType: 'transaction',
        externalId: payoutId,
      });

      if (existingLink) {
        if (existingLink.externalVersion === 'failed') return;
        const origSnap = await db.collection('transactions').doc(existingLink.internalId).get();
        if (origSnap.exists && !origSnap.data()?.reversalEventId) {
          const reversalDate = eventDateIso(obj);
          const ownerUid = await resolveOwnerUid(db, connection);
          const revInput = (id: string) => ({
            id,
            requestedWorkspaceId: connection.workspaceId,
            reversalDate,
            reason: failureMessage,
          });
          await ingestExternalRecordViaCommand({
            db,
            workspaceId: connection.workspaceId,
            actorUser: { uid: ownerUid },
            connectionId: connection.id,
            provider: 'stripe',
            entityType: 'transaction',
            externalId: payoutId,
            externalVersion: 'failed',
            commandName: 'journal.reverse',
            input: revInput(existingLink.internalId),
            onExistingLink: link => ({ commandName: 'journal.reverse', input: revInput(link.internalId) }),
            diagnosticPayload: {
              payoutId,
              failureCode,
              amount: obj.amount ?? null,
              currency: obj.currency ?? null,
              reversedTransactionId: existingLink.internalId,
            },
          });
          return;
        }
      }

      // A paid payout parked for its mapping or currency must not be booked by a later retry once
      // Stripe says the payout failed: the money never arrived (#1325 #1097 audit).
      for (const reasonCode of ['UNMAPPED_ACCOUNT', 'CURRENCY_MISMATCH'] as const) {
        const exceptionId = syncExceptionDocId({ workspaceId: connection.workspaceId, connectionId: connection.id, entityType: 'transaction', externalId: payoutId, reasonCode });
        const parked = (await db.collection('syncExceptions').doc(exceptionId).get()).data() as { workspaceId?: string; status?: string } | undefined;
        if (parked?.workspaceId === connection.workspaceId && parked.status === 'open') {
          await resolveSyncException(db, {
            workspaceId: connection.workspaceId,
            exceptionId,
            actorUid: 'system',
            status: 'ignored',
            resolutionNote: `Stripe reported payout ${payoutId} as failed (${failureCode}); it is not booked.`,
          });
        }
      }

      await quarantineSyncException(db, {
        workspaceId: connection.workspaceId,
        connectionId: connection.id,
        provider: 'stripe',
        entityType: 'transaction',
        externalId: payoutId,
        reasonCode: 'VALIDATION_REFUSED',
        message: failureMessage,
        payload: { payoutId, failureCode, amount: obj.amount ?? null, currency: obj.currency ?? null },
      });
      return;
    }

    if (eventType === 'payout.paid') {
      const payoutId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      const rawAmount = typeof obj.amount === 'number' && Number.isFinite(obj.amount) ? Math.round(obj.amount) : 0;
      if (!payoutId || rawAmount <= 0) return;
      // Stripe does not promise event order, and a failed delivery is sent again later: a paid event
      // that arrives after Stripe said the payout failed books nothing and reopens nothing.
      if (await payoutAlreadyFailed(db, connection, payoutId)) return;

      const clearingAccountId = typeof connMeta.cashAccountId === 'string' ? connMeta.cashAccountId.trim() : '';
      const payoutBankAccountId = typeof connMeta.payoutBankAccountId === 'string' ? connMeta.payoutBankAccountId.trim() : '';
      // #1097 (line 585) / H2 (#1372): no dollar guess, and no 1:1 booking of a payout in another currency.
      const currency = typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim().toUpperCase() : '';
      const dateIso = eventDateIso(obj);
      const description = typeof obj.description === 'string' && obj.description.trim() ? obj.description.trim() : `Stripe payout ${payoutId}`;
      const wsSnap = await db.collection('workspaces').doc(connection.workspaceId).get();
      const refusal = currencyRefusal(currency, bookCurrencyFrom(wsSnap.data()) ?? '', `Stripe payout ${payoutId}`);
      if (refusal) {
        await quarantineSyncException(db, {
          workspaceId: connection.workspaceId,
          connectionId: connection.id,
          provider: 'stripe',
          entityType: 'transaction',
          externalId: payoutId,
          reasonCode: refusal.reasonCode,
          message: refusal.message,
          payload: { kind: 'stripe_payout', payoutId, amountCents: rawAmount, amount: rawAmount, currency, date: dateIso, description },
        });
        return;
      }

      if (!clearingAccountId || !payoutBankAccountId) {
        await quarantineSyncException(db, {
          workspaceId: connection.workspaceId,
          connectionId: connection.id,
          provider: 'stripe',
          entityType: 'transaction',
          externalId: payoutId,
          reasonCode: 'UNMAPPED_ACCOUNT',
          message: 'Stripe payout received before cashAccountId and payoutBankAccountId were mapped on the connection.',
          payload: { kind: 'stripe_payout', payoutId, amountCents: rawAmount, amount: rawAmount, currency, date: dateIso, description },
        });
        return;
      }

      const item = buildPayoutSyncItem({
        workspaceId: connection.workspaceId,
        payoutId,
        amountCents: rawAmount,
        currency,
        dateIso,
        description,
        clearingAccountId,
        payoutBankAccountId,
      });
      const ownerUid = await resolveOwnerUid(db, connection);
      await ingestExternalRecordViaCommand({
        db,
        workspaceId: connection.workspaceId,
        actorUser: { uid: ownerUid },
        connectionId: connection.id,
        provider: 'stripe',
        entityType: 'transaction',
        externalId: payoutId,
        externalVersion: 'paid',
        commandName: item.commandName,
        input: item.input,
        diagnosticPayload: item.diagnosticPayload,
      });
    }
  };
}

export function registerStripeConnectWebhookProcessor(): () => void {
  const unregSync = hasIntegrationSyncAdapter('stripe') ? null : registerStripeConnectSyncAdapter();
  const unregWebhook = registerInboundWebhookProcessor('stripe', createStripeConnectWebhookProcessor());
  return () => {
    unregWebhook();
    unregSync?.();
  };
}
