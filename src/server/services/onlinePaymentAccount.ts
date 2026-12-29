/**
 * The business's own connected Stripe account: the only place an invoice payment may go. Without one the checkout
 * would run on the platform's account, and the money would land with the platform while the books marked the invoice
 * paid. So anything short of exactly one account that Stripe lets take payments means no online payment.
 */
import type { Firestore } from '../db/firestore';
import { listIntegrationConnections, type PublicIntegrationConnection } from '../integrations/connectionVault';
import { paymentsReady } from './stripeService';

export async function stripeConnectionOf(db: Firestore, workspaceId: string): Promise<PublicIntegrationConnection | null> {
  const open = (await listIntegrationConnections(db, workspaceId)).filter(c => c.provider === 'stripe' && c.status !== 'disconnected');
  return open.length === 1 ? open[0] : null;
}

export const US_BANK_ACH_CAPABILITY = 'us_bank_account_ach_payments';

export function achCapabilityOf(acct: { capabilities?: { us_bank_account_ach_payments?: unknown } | null }): string | null {
  const value = acct.capabilities?.us_bank_account_ach_payments;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Stripe offers US bank account (ACH) payments to United States connected accounts. */
export function eligibleForAch(country: string): boolean {
  return country.trim().toUpperCase() === 'US';
}

/** Stripe refused the ACH capability itself; the account can still onboard for cards. */
export function refusedAchCapability(err: unknown): boolean {
  const e = err as { statusCode?: unknown; message?: unknown; raw?: { message?: unknown } } | null;
  const message = `${typeof e?.message === 'string' ? e.message : ''} ${typeof e?.raw?.message === 'string' ? e.raw.message : ''}`;
  return [400, 422].includes(Number(e?.statusCode)) && /us_bank_account_ach_payments|capabilit/i.test(message);
}

export interface ConnectedPaymentRails {
  accountId: string;
  /** Stripe says the connected account can take US bank account payments now. */
  bankTransfer: boolean;
}

/** The one place that decides whether the business's own Stripe account can take online payments. */
export async function connectedPaymentRails(db: Firestore, workspaceId: unknown): Promise<ConnectedPaymentRails | null> {
  if (typeof workspaceId !== 'string' || !workspaceId || !paymentsReady()) return null;
  const connection = await stripeConnectionOf(db, workspaceId);
  const id = connection?.externalAccountId?.trim();
  // CR-D1: direct charges are only safe on accounts where Stripe takes its fees from the business, not from LedgerFlow.
  if (!(id && connection?.status === 'connected' && connection.metadata?.chargesEnabled === true
    && connection.metadata?.feesPayer === 'account')) return null;
  return { accountId: id, bankTransfer: connection.metadata?.usBankAccountAchPayments === 'active' };
}

export async function connectedPaymentAccount(db: Firestore, workspaceId: unknown): Promise<string | null> {
  return (await connectedPaymentRails(db, workspaceId))?.accountId ?? null;
}

export function summarizeStripeAccount(acct: {
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  default_currency?: string | null;
  business_profile?: { name?: string | null } | null;
  controller?: { fees?: { payer?: string | null } | null } | null;
  capabilities?: { us_bank_account_ach_payments?: unknown } | null;
}) {
  const feesPayer = acct.controller?.fees?.payer;
  return {
    chargesEnabled: Boolean(acct.charges_enabled),
    payoutsEnabled: Boolean(acct.payouts_enabled),
    detailsSubmitted: Boolean(acct.details_submitted),
    defaultCurrency: acct.default_currency ? acct.default_currency.toUpperCase() : null,
    businessName: acct.business_profile?.name ?? null,
    feesPayer: typeof feesPayer === 'string' && feesPayer.trim() ? feesPayer.trim() : null,
    usBankAccountAchPayments: achCapabilityOf(acct),
  };
}
