/**
 * Stripe Connect business onboarding & payout/charge sync adapter (`#1073 §3 INT-1`).
 */
import { fromStripeAmount } from '../../lib/stripeAmount';
import crypto from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { guardEffect } from '../services/sandboxEffects';
import { getStripe, type Stripe } from '../services/stripeService';
import { ingestExternalRecordViaCommand } from './commandIngestion';
import {
  disconnectIntegrationConnection,
  getIntegrationCredentials,
  listIntegrationConnections,
  markConnectionReauthRequired,
  upsertIntegrationConnection,
  type IntegrationConnectionRecord,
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
import { bookedInvoicePayment, invoicePaymentItem, platformTransferOf, type StripeInvoicePaymentClient } from './stripeInvoicePayments';
import { recordStripeInvoicePayment, type StripeInvoiceSession } from '../services/onlinePaymentService';
import { recordInvoicePaymentFailed } from '../services/paymentFailureService';
import { eligibleForAch, refusedAchCapability, summarizeStripeAccount, US_BANK_ACH_CAPABILITY } from '../services/onlinePaymentAccount';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { BRAND_NAME } from '../../config/brand';
import {
  balanceRowFromSaved,
  buildBalanceTransactionItem,
  buildPayoutSyncItem,
  currencyRefusal,
  FLOOR_LOOKBACK_SECONDS,
  parseStripeSyncCursor,
  PAYOUT_BALANCE_TYPES,
  type StripeSyncCursor,
  inBookUnits,
  unknownUnits,
} from './stripeBalanceItems';

export { parseStripeSyncCursor } from './stripeBalanceItems';

interface StripeAccountSnapshot {
  id: string;
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  default_currency?: string | null;
  country?: string | null;
  capabilities?: { us_bank_account_ach_payments?: unknown } | null;
  requirements?: { disabled_reason?: string | null } | null;
  business_profile?: { name?: string | null } | null;
  controller?: { fees?: { payer?: string | null } | null } | null;
}

export interface StripeConnectClientLike extends StripeInvoicePaymentClient {
  accounts: {
    create(params: Stripe.AccountCreateParams, options?: { idempotencyKey?: string }): Promise<StripeAccountSnapshot>;
    retrieve(accountId: string): Promise<StripeAccountSnapshot>;
  };
  accountLinks: {
    create(params: Stripe.AccountLinkCreateParams): Promise<{ url: string; expires_at: number }>;
  };
  balanceTransactions?: {
    list(
      params: { limit: number; starting_after?: string; created?: { gte?: number }; expand?: string[] },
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
        /** the charge or refund behind the row (expanded) */
        source?: unknown;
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

async function createOnboardingAccount(
  stripe: StripeConnectClientLike,
  baseAccount: Stripe.AccountCreateParams,
  attempts: Array<NonNullable<Stripe.AccountCreateParams['capabilities']>>,
  createKey: string,
): Promise<StripeAccountSnapshot> {
  let lastError: unknown;
  for (let i = 0; i < attempts.length; i += 1) {
    try {
      return await stripe.accounts.create({ ...baseAccount, capabilities: attempts[i] }, { idempotencyKey: i === 0 ? createKey : `${createKey}_card` });
    } catch (err) {
      lastError = err;
      if (i === attempts.length - 1 || !refusedAchCapability(err)) break;
    }
  }
  throw lastError;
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
  payoutBankAccountId?: string;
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
  const all = (await listIntegrationConnections(db, input.workspaceId)).filter(c => c.provider === 'stripe');
  const existingStripe = all.find(c => c.status !== 'disconnected' && c.externalAccountId);
  // two people (or two tabs) starting at once get one Stripe account and one connection
  const attempt = crypto.createHash('sha256').update(`${input.workspaceId}:${all.length}`).digest('hex').slice(0, 32);

  const baseAccount: Stripe.AccountCreateParams = {
    // CR-D1: direct charges are paid by the business, not the platform (legacy type: express is application_express).
    controller: { fees: { payer: 'account' }, losses: { payments: 'stripe' }, requirement_collection: 'stripe', stripe_dashboard: { type: 'express' } },
    country,
    ...(input.businessEmail ? { email: input.businessEmail } : {}),
    metadata: { workspaceId: input.workspaceId },
  };
  const cardCapabilities = { card_payments: { requested: true }, transfers: { requested: true } };
  const acct = existingStripe?.externalAccountId
    ? await stripe.accounts.retrieve(existingStripe.externalAccountId)
    : await createOnboardingAccount(stripe, baseAccount, eligibleForAch(country)
      ? [{ ...cardCapabilities, [US_BANK_ACH_CAPABILITY]: { requested: true } }, cardCapabilities]
      : [cardCapabilities], `connect_${attempt}_${country}`);
  const connectedAccountId = acct.id;
  const summary = summarizeStripeAccount(acct);
  const link = await stripe.accountLinks.create({
    account: connectedAccountId,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: 'account_onboarding',
  });

  const existingCredentials = await loadSavedCredentials(db, input.workspaceId, existingStripe?.id);
  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: existingStripe?.id ?? `intconn_stripe_${attempt}`,
    provider: 'stripe',
    displayName: input.displayName?.trim() || existingStripe?.displayName || summary.businessName || `Stripe (${connectedAccountId})`,
    externalAccountId: connectedAccountId,
    status: summary.chargesEnabled && summary.detailsSubmitted ? 'connected' : 'pending_auth',
    scopes: ['stripe.connect.express', 'read_balance_transactions'],
    credentials: { ...existingCredentials, extra: { ...(existingCredentials?.extra ?? {}), connectedAccountId } },
    // only what this changes: the rest is merged as it is saved now
    metadata: {
      connectType: 'express',
      ...(existingStripe?.metadata?.country ? {} : { country }),
      chargesEnabled: summary.chargesEnabled,
      payoutsEnabled: summary.payoutsEnabled,
      detailsSubmitted: summary.detailsSubmitted,
      defaultCurrency: summary.defaultCurrency,
      ...(summary.feesPayer ? { feesPayer: summary.feesPayer } : {}),
      usBankAccountAchPayments: summary.usBankAccountAchPayments,
      ...(input.cashAccountId ? { cashAccountId: input.cashAccountId } : {}),
      ...(input.revenueAccountId ? { revenueAccountId: input.revenueAccountId } : {}),
      ...(input.feeAccountId ? { feeAccountId: input.feeAccountId } : {}),
      ...(input.payoutBankAccountId ? { payoutBankAccountId: input.payoutBankAccountId } : {}),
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
  const summary = summarizeStripeAccount(retrieved);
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
    // only the status: an account chosen while Stripe was answering stays chosen
    metadata: {
      chargesEnabled: summary.chargesEnabled,
      payoutsEnabled: summary.payoutsEnabled,
      detailsSubmitted: summary.detailsSubmitted,
      defaultCurrency: summary.defaultCurrency,
      ...(summary.feesPayer ? { feesPayer: summary.feesPayer } : {}),
      usBankAccountAchPayments: summary.usBankAccountAchPayments,
      disabledReason,
    },
    actorUid: input.actorUid,
    now: input.now,
  });

  return { connection };
}


/** Saves the chosen accounts on the connection, as it is inside the transaction. */
export async function saveStripeAccounts<A extends { payoutBankAccountId?: string; feeAccountId?: string; revenueAccountId?: string }>(
  db: Firestore, tx: Transaction, workspaceId: string, connectionId: string, accounts: A, clearing: string, notUsable: (message: string) => Error, notFound: () => Error,
): Promise<{ connection: PublicIntegrationConnection; before: A }> {
  const ref = db.collection('integrationConnections').doc(connectionId);
  const record = (await tx.get(ref)).data() as IntegrationConnectionRecord | undefined;
  if (!record || record.workspaceId !== workspaceId || record.provider !== 'stripe' || record.status === 'disconnected') throw notFound();
  if ((accounts.payoutBankAccountId || record.metadata?.payoutBankAccountId) === clearing) {
    throw notUsable('The bank account for payouts cannot be the Stripe clearing account.');
  }
  const chosen = Object.fromEntries(Object.entries(accounts).filter(([, id]) => Boolean(id))) as Record<string, string>;
  const before = Object.fromEntries(Object.keys(chosen).map(field => [field, record.metadata?.[field] ?? null])) as unknown as A;
  const next = { metadata: { ...record.metadata, ...chosen, cashAccountId: clearing }, updatedAt: new Date().toISOString() };
  tx.update(ref, next);
  const { credentialsEncrypted: _secret, ...connection } = { ...record, ...next };
  return { connection, before };
}

/** Review on #1428: a refund or fee from before this connection booked them waits for a person, whatever else refuses it. */
function historicalItem(item: ExternalSyncItem, btxn: { type: string; id: string }): ExternalSyncItem {
  const note = `Stripe ${btxn.type} ${btxn.id} is from before ${BRAND_NAME} booked Stripe refunds and fees.`;
  const ask = 'If it was not entered by hand, retry this item to book it; if it was, mark it ignored.';
  return {
    ...item,
    diagnosticPayload: { ...item.diagnosticPayload, historical: true },
    refusal: item.refusal
      ? { ...item.refusal, message: `${item.refusal.message} ${note} Before retrying, check it was not entered by hand.` }
      : { reasonCode: 'VALIDATION_REFUSED', message: `${note} ${ask}` },
  };
}

export function createStripeConnectSyncAdapter(
  deps: { stripe?: StripeConnectClientLike } = {},
): IntegrationSyncAdapter {
  return {
    async pullPage({ db, connection, cursor, pageSize, bookCurrency }) {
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
          expand: ['data.source'],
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
      for (const listed of page.data) {
        const btxn = inBookUnits(listed);
        // Payouts are booked from their own webhook (payout.paid / payout.failed), never twice here.
        if (PAYOUT_BALANCE_TYPES.has(btxn.type) || btxn.amount === 0) continue;
        const item = buildBalanceTransactionItem(connection.workspaceId, btxn, { cashAccountId, revenueAccountId, feeAccountId }, bookCurrency);
        const transfer = await platformTransferOf(stripe, btxn, connectedAccountId);
        if (transfer) {
          const payment = await bookedInvoicePayment(db, connection.workspaceId, transfer.paymentIntentId);
          // A direct charge without invoice metadata and without a booked online payment is the business's own sale.
          if (!transfer.directCharge || payment || transfer.invoiceCharge) {
            const invoiceItem = invoicePaymentItem(item, btxn, transfer, payment, { cashAccountId, feeAccountId });
            if (invoiceItem) records.push(invoiceItem);
            continue;
          }
        }
        if (btxn.type !== 'charge' && btxn.type !== 'payment' && btxn.created < position.wide) {
          // Made before this connection booked refunds and fees: it may already have been entered by hand, so
          // it is listed instead of booked; the row remembers it, so a retry after another refusal (a missing
          // fee account, the currency) asks again before booking (review on #1428)
          records.push(historicalItem(item, btxn));
          continue;
        }
        records.push(item);
      }

      return { records, nextCursor: JSON.stringify(nextPosition), hasMore: page.has_more };
    },
    async fetchEntity({ db, connection, entityType, externalId, exception, bookCurrency }) {
      if (entityType !== 'transaction') return null;
      const saved = asObj(exception?.sanitizedPayload);
      const meta = asObj(connection.metadata);
      if (saved.kind === 'stripe_balance_transaction') {
        const row = balanceRowFromSaved(saved, externalId);
        const cashAccountId = typeof meta.cashAccountId === 'string' ? meta.cashAccountId : '';
        const revenueAccountId = typeof meta.revenueAccountId === 'string' ? meta.revenueAccountId : '';
        const feeAccountId = typeof meta.feeAccountId === 'string' ? meta.feeAccountId : '';
        if (!row || !cashAccountId || !revenueAccountId) return null;
        const built = buildBalanceTransactionItem(connection.workspaceId, row, { cashAccountId, revenueAccountId, feeAccountId }, bookCurrency);
        if (saved.invoicePayment === true) {
          const paymentIntentId = typeof saved.paymentIntentId === 'string' ? saved.paymentIntentId : null;
          const transfer = { transferId: typeof saved.transferId === 'string' ? saved.transferId : '', paymentIntentId, refund: saved.transferRefund === true };
          const item = invoicePaymentItem(built, row, transfer, await bookedInvoicePayment(db, connection.workspaceId, paymentIntentId), { cashAccountId, feeAccountId });
          if (!item) throw httpErr('The payment is in the books now and Stripe took no fee, so there is nothing left to book. Dismiss this item.', 422, 'NOTHING_TO_BOOK');
          return item;
        }
        // a historical row parked for another reason is not booked by that retry: it asks about a hand entry first;
        // retrying the item that asks (VALIDATION_REFUSED) is the person's answer
        if (saved.historical === true && exception?.reasonCode !== 'VALIDATION_REFUSED') return historicalItem(built, row);
        return saved.historical === true ? { ...built, diagnosticPayload: { ...built.diagnosticPayload, historical: true } } : built;
      }
      // OPEN-028 (#1097): only a paid payout parked for its account mapping or currency is booked on
      // retry. A failed payout's record also carries a payoutId; booking it would post money that never arrived.
      if (!saved.kind && exception?.retryTarget) {
        // owner review on #1428: a record parked before this release carries only its stored command; that
        // command is held to the same currency rule as a rebuilt row, so it is never booked at 1:1
        const stored = asObj(exception.retryTarget.input);
        const legacyCurrency = String(stored.currency ?? saved.currency ?? '').trim().toUpperCase();
        const refusal = currencyRefusal(legacyCurrency, bookCurrency, `Stripe record ${externalId}`);
        if (refusal) throw httpErr(refusal.message, 422, refusal.reasonCode);
        return null;
      }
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
      const savedAmount =
        typeof saved.amountCents === 'number' && Number.isFinite(saved.amountCents)
          ? Math.round(saved.amountCents)
          : typeof saved.amount === 'number' && Number.isFinite(saved.amount)
            ? Math.round(saved.amount)
            : 0;
      const currency = typeof saved.currency === 'string' && saved.currency.trim() ? saved.currency.trim().toUpperCase() : '';
      // a payout saved before amounts were converted holds Stripe's own units
      const amountCents = saved.units === 'book' ? savedAmount : fromStripeAmount(savedAmount, currency);
      if (!payoutId || savedAmount <= 0) return null;

      const item = buildPayoutSyncItem({
        workspaceId: connection.workspaceId,
        payoutId,
        amountCents: amountCents ?? savedAmount,
        currency,
        dateIso: typeof saved.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.date) ? saved.date : new Date().toISOString().slice(0, 10),
        description: typeof saved.description === 'string' && saved.description.trim() ? saved.description.trim() : `Stripe payout ${payoutId}`,
        clearingAccountId,
        payoutBankAccountId,
      });
      const refusal = currencyRefusal(currency, bookCurrency ?? '', `Stripe payout ${payoutId}`) ?? (amountCents === null ? unknownUnits(`Stripe payout ${payoutId}`, currency) : null);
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

    // CR-D1: direct-charge Checkout sessions run on the connected account, so their events arrive on the Connect webhook.
    const invoiceId = asObj(obj.metadata).invoiceId;
    if (/^checkout\.session\.(completed|async_payment_succeeded|async_payment_failed)$/.test(eventType) && typeof invoiceId === 'string' && invoiceId) {
      // the account was signed for this workspace only: it may not report a payment on another workspace's invoice
      const invoice = (await db.collection('invoices').doc(invoiceId).get()).data();
      if (invoice && invoice.workspaceId !== connection.workspaceId) {
        throw httpErr('Stripe checkout invoice does not belong to the workspace of the connected account', 422, 'STRIPE_ACCOUNT_MISMATCH');
      }
      // S-05: a customer's bank payment that did not go through arrives here too for a direct charge
      if (eventType === 'checkout.session.async_payment_failed') await recordInvoicePaymentFailed(db, ctx.externalEventId, eventType, obj as unknown as Parameters<typeof recordInvoicePaymentFailed>[3]);
      else await recordStripeInvoicePayment(db, ctx.externalEventId, eventType, obj as unknown as StripeInvoiceSession);
      return;
    }

    if (eventType === 'account.updated') {
      if (connection.status === 'disconnected') return;
      const chargesEnabled = Boolean(obj.charges_enabled);
      const payoutsEnabled = Boolean(obj.payouts_enabled);
      const detailsSubmitted = Boolean(obj.details_submitted);
      const reqs = asObj(obj.requirements);
      const controller = asObj(obj.controller);
      const controllerFees = asObj(controller.fees);
      const feesPayer = typeof controllerFees.payer === 'string' && controllerFees.payer.trim() ? controllerFees.payer.trim() : null;
      const capabilities = asObj(obj.capabilities);
      const achValue = capabilities[US_BANK_ACH_CAPABILITY];
      const usBankCapability = typeof achValue === 'string' && achValue.trim() ? achValue.trim() : null;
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
            ...(feesPayer ? { feesPayer } : {}),
            usBankAccountAchPayments: usBankCapability,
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
      const amountCents = fromStripeAmount(rawAmount, currency);
      // amounts are saved in the books' units, and say so, for the retry
      const saved = amountCents === null ? { amountCents: rawAmount, amount: rawAmount } : { amountCents, amount: amountCents, units: 'book' };
      const refusal = currencyRefusal(currency, bookCurrencyFrom(wsSnap.data()) ?? '', `Stripe payout ${payoutId}`) ?? (amountCents === null ? unknownUnits(`Stripe payout ${payoutId}`, currency) : null);
      if (refusal) {
        // a payout booked before this check existed names its entry, so that entry is corrected, not doubled
        const link = await findExternalEntityLink(db, { workspaceId: connection.workspaceId, provider: 'stripe', connectionId: connection.id, entityType: 'transaction', externalId: payoutId });
        await quarantineSyncException(db, {
          workspaceId: connection.workspaceId,
          connectionId: connection.id,
          provider: 'stripe',
          entityType: 'transaction',
          externalId: payoutId,
          reasonCode: refusal.reasonCode,
          message: link
            ? `${refusal.message} It was already booked earlier, as entry ${link.internalId}: correct that entry instead of recording it again, then mark this item resolved.`
            : refusal.message,
          payload: { kind: 'stripe_payout', payoutId, ...saved, currency, date: dateIso, description },
          keepClosed: true,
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
          payload: { kind: 'stripe_payout', payoutId, ...saved, currency, date: dateIso, description },
          keepClosed: true,
        });
        return;
      }

      const item = buildPayoutSyncItem({
        workspaceId: connection.workspaceId,
        payoutId,
        amountCents: saved.amountCents,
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
