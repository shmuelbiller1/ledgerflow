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

export async function connectedPaymentAccount(db: Firestore, workspaceId: unknown): Promise<string | null> {
  if (typeof workspaceId !== 'string' || !workspaceId || !paymentsReady()) return null;
  const connection = await stripeConnectionOf(db, workspaceId);
  const id = connection?.externalAccountId?.trim();
  return id && connection?.status === 'connected' && connection.metadata?.chargesEnabled === true ? id : null;
}
