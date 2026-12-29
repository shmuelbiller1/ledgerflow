/** Shared setup for the Stripe invoice-payment tests. */
import { afterEach } from 'node:test';
import type { Firestore } from '../../server/db/firestore';
import { flushScheduledOutboxDrains } from '../../server/events/outboxDispatcher';
import { setStripeConnectClientForTests } from '../../server/integrations/stripeConnectService';
import { MemoryDb } from './commandTestUtils';

export class StripeTestDb extends MemoryDb {
  async tables(): Promise<Set<string>> {
    return new Set(['integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions', 'integrationInboxEvents', 'outboxEvents', 'stockMoves', 'paymentAllocations']);
  }
}
export const live = (db: MemoryDb) => db as unknown as Firestore;
export type Row = { id: string; amount: number; fee: number; net: number; currency: string; created: number; type: string; status: string; description: string; source?: unknown };

/** Clears the Stripe test client and key, and drains scheduled work after each test. */
export function registerStripeTestCleanup(): void {
  const savedKey = process.env.STRIPE_SECRET_KEY;
  afterEach(async () => {
    setStripeConnectClientForTests(null);
    if (savedKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = savedKey;
    await flushScheduledOutboxDrains();
  });
}
