/**
 * OPEN-027 (#1325, #1096): a later Stripe sync must book charges made after the first sync.
 * OPEN-028 (#1325, #1097): retrying a failed payout's sync exception must never book the payout.
 * #1325 (#1097, payout.paid): a payout without a currency is not booked in dollars.
 * H2 (#1372): an amount in another currency than the books' is quarantined, not booked at 1:1.
 */
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { integrationStripeConnectRefreshCommand, integrationStripeConnectStartCommand } from '../server/commands/integrations';
import type { Firestore } from '../server/db/firestore';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import {
  createStripeConnectSyncAdapter,
  createStripeConnectWebhookProcessor,
  parseStripeSyncCursor,
  setStripeConnectClientForTests,
  type StripeConnectClientLike,
} from '../server/integrations/stripeConnectService';
import { registerIntegrationSyncAdapter, retryQuarantinedSyncException, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import { resolveSyncException, syncExceptionDocId } from '../server/integrations/syncQuarantine';
import type { PublicIntegrationConnection } from '../server/integrations/connectionVault';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

class StripeTestDb extends MemoryDb {
  async tables(): Promise<Set<string>> {
    return new Set(['integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions', 'integrationInboxEvents', 'outboxEvents', 'stockMoves', 'paymentAllocations']);
  }
}

afterEach(async () => {
  setStripeConnectClientForTests(null);
  await flushScheduledOutboxDrains();
});

type Btxn = { id: string; amount: number; fee: number; net: number; currency: string; created: number; type: string; status: string; description: string };
const charge = (id: string, created: number, currency = 'usd'): Btxn => ({
  id, amount: 10000, fee: 320, net: 9680, currency, created, type: 'charge', status: 'available', description: `Order ${id}`,
});

/** A fake Stripe that lists like the real one: newest first, `created.gte` and `starting_after`, `limit` rows a page. */
function fakeStripe(rows: Btxn[]): StripeConnectClientLike & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    accounts: {
      async create() {
        return { id: 'acct_open027', charges_enabled: false, payouts_enabled: false, details_submitted: false, default_currency: 'usd', business_profile: { name: 'Acme' } };
      },
      async retrieve() {
        return { id: 'acct_open027', charges_enabled: true, payouts_enabled: true, details_submitted: true, default_currency: 'usd', requirements: { disabled_reason: null }, business_profile: { name: 'Acme' } };
      },
    },
    accountLinks: { async create() { return { url: 'https://connect.stripe.com/setup/s/acct_open027/test', expires_at: 1800000000 }; } },
    balanceTransactions: {
      async list(params) {
        calls.push(params);
        let list = [...rows].sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : -1));
        if (params.created?.gte !== undefined) list = list.filter(r => r.created >= params.created!.gte!);
        if (params.starting_after) {
          const at = list.findIndex(r => r.id === params.starting_after);
          list = at < 0 ? [] : list.slice(at + 1);
        }
        return { data: list.slice(0, params.limit), has_more: list.length > params.limit };
      },
    },
  };
}

async function connect(db: StripeTestDb, stripe: StripeConnectClientLike, currency = 'USD'): Promise<string> {
  seedWorkspace(db, workspaceId, { twoStepVerified: true, currency });
  await db.collection('chartAccounts').doc('acc_stripe_cash').set({ workspaceId, name: 'Stripe Clearing', code: '1050', type: 'asset', role: 'cash' });
  await db.collection('chartAccounts').doc('acc_stripe_rev').set({ workspaceId, name: 'Online Sales', code: '4010', type: 'income', role: 'revenue' });
  await db.collection('chartAccounts').doc('acc_bank').set({ workspaceId, name: 'Bank', code: '1000', type: 'asset', role: 'cash' });
  setStripeConnectClientForTests(stripe);
  const twoFactorOwner = { ...owner, twoFactorVerified: true, amr: [{ method: 'pwd' }, { method: 'totp' }] };
  const startInput = {
    returnUrl: 'https://app.ledgerflow.example/integrations?done=1',
    refreshUrl: 'https://app.ledgerflow.example/integrations?refresh=1',
    country: 'US',
    cashAccountId: 'acc_stripe_cash',
    revenueAccountId: 'acc_stripe_rev',
  };
  const deps = runnerDependencies(db);
  const started = await runRegisteredCommand(fakeRequest(twoFactorOwner as never, startInput), { definition: integrationStripeConnectStartCommand, workspaceId, input: startInput }, deps);
  if (!started.ok) throw new Error(`start failed: ${JSON.stringify(started)}`);
  const connectionId = (started.data as { connection: { id: string } }).connection.id;
  const refreshInput = { connectionId };
  const refreshed = await runRegisteredCommand(fakeRequest(owner, refreshInput), { definition: integrationStripeConnectRefreshCommand, workspaceId, input: refreshInput }, deps);
  if (!refreshed.ok) throw new Error('refresh failed');
  return connectionId;
}

async function sync(db: StripeTestDb, connectionId: string) {
  const result = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
  assert.equal(result.kind, 'completed');
  if (result.kind !== 'completed') throw new Error('sync did not complete');
  return result.run;
}

async function postedTransactions(db: StripeTestDb) {
  const snap = await db.collection('transactions').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => d.data() as { status?: string; description?: string; currency?: string });
}

async function openExceptions(db: StripeTestDb) {
  const snap = await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as { status: string; reasonCode: string; message: string; externalId: string }) })).filter(e => e.status === 'open');
}


/** A connected book with a payout bank account mapped, and a builder for its payout webhook events. */
async function payoutBook(db: StripeTestDb, stripe: ReturnType<typeof fakeStripe>, currency: string) {
  const connectionId = await connect(db, stripe, currency);
  const ref = db.collection('integrationConnections').doc(connectionId);
  const current = (await ref.get()).data() as { metadata?: Record<string, unknown> };
  await ref.set({ ...current, metadata: { ...(current.metadata ?? {}), payoutBankAccountId: 'acc_bank' } });
  const connection = (await ref.get()).data() as PublicIntegrationConnection;
  const event = (id: string, eventType: string, object: Record<string, unknown>) => ({
    db: db as unknown as Firestore,
    connection,
    provider: 'stripe' as const,
    externalEventId: id,
    eventType,
    payload: { livemode: (connection.metadata as { livemode?: boolean }).livemode ?? true, account: connection.externalAccountId, data: { object } },
    rawBody: Buffer.from('{}'),
  });
  return { connectionId, connection, event };
}

describe('Stripe Connect sync (OPEN-027, OPEN-028, H2)', () => {
  test('OPEN-027: a charge made after the first sync is booked by the next sync', async () => {
    const db = new StripeTestDb();
    const rows = [charge('txn_1', 1764400000), charge('txn_2', 1764400100)];
    const stripe = fakeStripe(rows);
    const connectionId = await connect(db, stripe);
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const first = await sync(db, connectionId);
      assert.equal(first.importedCount, 2);
      rows.push(charge('txn_3', 1764500000));
      const second = await sync(db, connectionId);
      assert.equal(second.importedCount, 1, 'the new charge is booked');
      const third = await sync(db, connectionId);
      assert.equal(third.importedCount, 0, 'nothing is booked twice');
      assert.equal((await postedTransactions(db)).length, 3);
    } finally {
      unregister();
    }
  });

  test('OPEN-027: a run that pages through more than one page still reaches charges made later', async () => {
    const db = new StripeTestDb();
    const rows = Array.from({ length: 5 }, (_, i) => charge(`txn_p${i}`, 1764400000 + i * 10));
    const stripe = fakeStripe(rows);
    const connectionId = await connect(db, stripe);
    const adapter = createStripeConnectSyncAdapter({ stripe });
    const connection = (await db.collection('integrationConnections').doc(connectionId).get()).data() as PublicIntegrationConnection;
    const page1 = await adapter.pullPage({ db: db as unknown as Firestore, connection, credentials: {}, cursor: null, pageSize: 2, bookCurrency: 'USD' });
    assert.deepEqual(page1.records.map(r => r.externalId), ['txn_p4', 'txn_p3']);
    const page2 = await adapter.pullPage({ db: db as unknown as Firestore, connection, credentials: {}, cursor: page1.nextCursor, pageSize: 2, bookCurrency: 'USD' });
    const page3 = await adapter.pullPage({ db: db as unknown as Firestore, connection, credentials: {}, cursor: page2.nextCursor, pageSize: 2, bookCurrency: 'USD' });
    assert.deepEqual([...page2.records, ...page3.records].map(r => r.externalId), ['txn_p2', 'txn_p1', 'txn_p0']);
    assert.equal(page3.hasMore, false);
    rows.push(charge('txn_new', 1764600000));
    const next = await adapter.pullPage({ db: db as unknown as Firestore, connection, credentials: {}, cursor: page3.nextCursor, pageSize: 2, bookCurrency: 'USD' });
    assert.ok(next.records.some(r => r.externalId === 'txn_new'), 'the next run lists the new charge');
    assert.ok(!next.records.some(r => r.externalId === 'txn_p0'), 'and not the old ones below the floor');
  });

  test('OPEN-027: an old cursor (a bare id) starts again from the beginning instead of stopping', () => {
    assert.deepEqual(parseStripeSyncCursor('txn_old_cursor', 999), { v: 2, floor: 0, top: 0, after: null, wide: 999 });
    assert.deepEqual(parseStripeSyncCursor(null, 999), { v: 2, floor: 0, top: 0, after: null, wide: 0 });
    assert.deepEqual(parseStripeSyncCursor('{"v":2,"floor":10,"top":20,"after":"txn_a","wide":5}', 999), { v: 2, floor: 10, top: 20, after: 'txn_a', wide: 5 });
  });

  test('H2: a charge in another currency than the books is quarantined, not booked at 1:1', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([charge('txn_eur', 1764400000, 'eur'), charge('txn_usd', 1764400100, 'usd')]);
    const connectionId = await connect(db, stripe, 'USD');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const run = await sync(db, connectionId);
      assert.equal(run.importedCount, 1);
      assert.equal(run.quarantinedCount, 1);
      const posted = await postedTransactions(db);
      assert.equal(posted.length, 1);
      const exceptions = await openExceptions(db);
      assert.equal(exceptions.length, 1);
      assert.equal(exceptions[0].externalId, 'txn_eur');
      assert.equal(exceptions[0].reasonCode, 'CURRENCY_MISMATCH');
      assert.match(exceptions[0].message, /EUR.*USD/);
    } finally {
      unregister();
    }
  });

  test('payout.paid without a currency, or in another currency, is quarantined and not booked in dollars', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const { connection, event: payoutEvent } = await payoutBook(db, stripe, 'ILS');
    assert.equal((connection.metadata as Record<string, unknown>).payoutBankAccountId, 'acc_bank');
    const processor = createStripeConnectWebhookProcessor();
    const event = (id: string, object: Record<string, unknown>) => payoutEvent(id, 'payout.paid', object);
    await processor(event('evt_1', { id: 'po_nocur', amount: 5000, arrival_date: 1764400000 }));
    await processor(event('evt_2', { id: 'po_usd', amount: 5000, currency: 'usd', arrival_date: 1764400000 }));
    assert.equal((await postedTransactions(db)).length, 0, 'neither payout is booked');
    const exceptions = await openExceptions(db);
    assert.deepEqual(exceptions.map(e => [e.externalId, e.reasonCode]).sort(), [['po_nocur', 'CURRENCY_MISMATCH'], ['po_usd', 'CURRENCY_MISMATCH']]);

    // A retry still refuses while the currencies differ.
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      for (const exc of exceptions) {
        await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: exc.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      }
      assert.equal((await postedTransactions(db)).length, 0, 'a retry does not book them either');
    } finally {
      unregister();
    }
  });

  test('LB-14: a payout in forints is booked in forints, also from an item saved with Stripe\'s own amount', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const { connection, event: payoutEvent } = await payoutBook(db, stripe, 'HUF');
    await createStripeConnectWebhookProcessor()(payoutEvent('evt_huf', 'payout.paid', { id: 'po_huf', amount: 500_000, currency: 'huf', arrival_date: 1764400000 }));
    const id = syncExceptionDocId({ workspaceId, connectionId: connection.id, entityType: 'transaction', externalId: 'po_old_huf', reasonCode: 'UNMAPPED_ACCOUNT' });
    const at = new Date().toISOString();
    await db.collection('syncExceptions').doc(id).set({ id, workspaceId, connectionId: connection.id, provider: 'stripe', entityType: 'transaction', externalId: 'po_old_huf', reasonCode: 'UNMAPPED_ACCOUNT',
      message: 'parked before amounts were converted', status: 'open', createdAt: at, updatedAt: at, sanitizedPayload: { kind: 'stripe_payout', payoutId: 'po_old_huf', amountCents: 700_000, amount: 700_000, currency: 'HUF', date: '2025-11-29' } });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const retried = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(retried.ok, true, JSON.stringify(retried));
    } finally { unregister(); }
    assert.deepEqual((await postedTransactions(db)).map(t => Math.max(...((t as unknown as { lines: unknown }).lines as Array<{ amountCents: number }>).map(l => l.amountCents))).sort((a, b) => a - b), [5_000, 7_000]);
  });

  test('OPEN-028: retrying a failed payout exception does not book the payout', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const { connection } = await payoutBook(db, stripe, 'USD');
    await createStripeConnectWebhookProcessor()({
      db: db as unknown as Firestore,
      connection,
      provider: 'stripe',
      externalEventId: 'evt_fail',
      eventType: 'payout.failed',
      payload: {
        livemode: (connection.metadata as { livemode?: boolean }).livemode ?? true,
        account: connection.externalAccountId,
        data: { object: { id: 'po_failed', amount: 7000, currency: 'usd', failure_code: 'account_closed' } },
      },
      rawBody: Buffer.from('{}'),
    });
    const [exc] = await openExceptions(db);
    assert.equal(exc?.externalId, 'po_failed');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: exc.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
    } finally {
      unregister();
    }
    assert.equal((await postedTransactions(db)).length, 0, 'money that never arrived is not booked');
  });
  test('audit B1: a charge refused for currency is booked by a retry once the workspace currency is set', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([charge('txn_a', 1764400000), charge('txn_b', 1764490000)]);
    const connectionId = await connect(db, stripe, 'USD');
    await db.collection('workspaces').doc(workspaceId).update({ currency: '' });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const first = await sync(db, connectionId);
      assert.equal(first.quarantinedCount, 2);
      assert.equal((await postedTransactions(db)).length, 0);
      await db.collection('workspaces').doc(workspaceId).update({ currency: 'USD' });
      const excA = (await openExceptions(db)).find(e => e.externalId === 'txn_a');
      assert.ok(excA, 'txn_a is waiting');
      const retried = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: excA.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(retried.ok, true, JSON.stringify(retried));
      assert.equal((await postedTransactions(db)).length, 1);
    } finally {
      unregister();
    }
  });

  test('audit B2: a row already booked before the fix is not sent to be recorded again by hand', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([charge('txn_old_eur', 1764400000, 'eur')]);
    const connectionId = await connect(db, stripe, 'USD');
    // As main booked it: a 1:1 entry linked to the Stripe id.
    const unregisterOld = registerIntegrationSyncAdapter('stripe', {
      async pullPage(params) {
        const page = await createStripeConnectSyncAdapter({ stripe }).pullPage({ ...params, bookCurrency: 'EUR' });
        return page;
      },
    });
    try {
      assert.equal((await sync(db, connectionId)).importedCount, 1);
    } finally {
      unregisterOld();
    }
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const run = await sync(db, connectionId);
      assert.equal(run.importedCount, 0);
      assert.equal((await postedTransactions(db)).length, 1, 'nothing booked twice');
      const [exc] = await openExceptions(db);
      assert.equal(exc?.reasonCode, 'CURRENCY_MISMATCH');
      assert.match(exc.message, /already booked earlier/);
      assert.doesNotMatch(exc.message, /record it by hand/);
    } finally {
      unregister();
    }
  });

  test('audit B3: an ignored currency exception stays ignored on later syncs', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([charge('txn_eur_only', 1764400000, 'eur')]);
    const connectionId = await connect(db, stripe, 'USD');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      await sync(db, connectionId);
      const [exc] = await openExceptions(db);
      await resolveSyncException(db as unknown as Firestore, { workspaceId, exceptionId: exc.id, actorUid: owner.uid, status: 'ignored', resolutionNote: 'recorded by hand' });
      const again = await sync(db, connectionId);
      assert.equal(again.quarantinedCount, 0);
      assert.equal((await openExceptions(db)).length, 0, 'the ignored item is not reopened');
    } finally {
      unregister();
    }
  });

  test('review on #1428: a replayed payout keeps an ignored exception closed, and names an entry it already booked', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const { event } = await payoutBook(db, stripe, 'USD');
    const processor = createStripeConnectWebhookProcessor();
    // booked while the books were in dollars
    await processor(event('evt_ok', 'payout.paid', { id: 'po_old', amount: 5000, currency: 'usd', arrival_date: 1764400000 }));
    assert.equal((await postedTransactions(db)).length, 1);
    await db.collection('workspaces').doc(workspaceId).update({ currency: 'EUR' });
    await processor(event('evt_replay', 'payout.paid', { id: 'po_old', amount: 5000, currency: 'usd', arrival_date: 1764400000 }));
    const [linked] = await openExceptions(db);
    assert.equal(linked?.reasonCode, 'CURRENCY_MISMATCH');
    assert.match(linked.message, /already booked earlier, as entry /);
    // a person ignores it; Stripe sends the same event again: it stays ignored
    await resolveSyncException(db as unknown as Firestore, { workspaceId, exceptionId: linked.id, actorUid: owner.uid, status: 'ignored', resolutionNote: 'corrected by hand' });
    await processor(event('evt_replay_2', 'payout.paid', { id: 'po_old', amount: 5000, currency: 'usd', arrival_date: 1764400000 }));
    assert.equal((await openExceptions(db)).length, 0, 'the ignored payout is not reopened');
    assert.equal((await postedTransactions(db)).length, 1, 'nothing booked twice');
  });

  test('owner review on #1428: a record parked before this release, with only its stored command, keeps the currency rule', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const connectionId = await connect(db, stripe, 'USD');
    const id = syncExceptionDocId({ workspaceId, connectionId, entityType: 'transaction', externalId: 'txn_legacy_eur', reasonCode: 'VALIDATION_REFUSED' });
    const at = new Date().toISOString();
    await db.collection('syncExceptions').doc(id).set({
      id, workspaceId, connectionId, provider: 'stripe', entityType: 'transaction', externalId: 'txn_legacy_eur', reasonCode: 'VALIDATION_REFUSED',
      message: 'journal.create refused', status: 'open', occurrences: 1, firstSeenAt: at, lastSeenAt: at, resolvedAt: null, resolvedBy: null, resolutionNote: null,
      // the pre-release diagnostics: no kind, only the row's own fields
      sanitizedPayload: { id: 'txn_legacy_eur', type: 'charge', currency: 'eur', amount: 10000, fee: 0, net: 10000 },
      retryTarget: { commandName: 'journal.create', externalVersion: null, contentHash: 'h', input: {
        date: '2026-03-01', description: 'Stripe charge', currency: 'EUR', exchangeRate: 1,
        lines: [{ accountId: 'acc_cash', amountCents: 10000 }, { accountId: 'acc_rev', amountCents: -10000 }] } },
    });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const retried = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(retried.ok, false);
      assert.equal((retried as { code?: string }).code, 'CURRENCY_MISMATCH');
    } finally {
      unregister();
    }
    assert.equal((await postedTransactions(db)).length, 0, 'no 1:1 journal from the stored command');
  });

  test('owner review on #1428: a row a person marked ignored is not imported once its first refusal no longer applies', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([charge('txn_eur_hand', 1764400000, 'eur')]);
    const connectionId = await connect(db, stripe, 'USD');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      await sync(db, connectionId);
      const [exc] = await openExceptions(db);
      assert.equal(exc?.reasonCode, 'CURRENCY_MISMATCH');
      // recorded by hand, then marked ignored; later the books move to euros, so the currency check passes
      await resolveSyncException(db as unknown as Firestore, { workspaceId, exceptionId: exc.id, actorUid: owner.uid, status: 'ignored', resolutionNote: 'recorded by hand' });
      await db.collection('workspaces').doc(workspaceId).update({ currency: 'EUR' });
      const again = await sync(db, connectionId);
      assert.equal(again.importedCount, 0, 'the hand-recorded charge is not booked a second time');
      assert.equal((await postedTransactions(db)).length, 0);
      assert.equal((await openExceptions(db)).length, 0, 'and no new exception invites a retry');
    } finally {
      unregister();
    }
  });

  test('a payout parked for its currency is closed when Stripe later reports it failed', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const { event: payoutEvent } = await payoutBook(db, stripe, 'USD');
    const processor = createStripeConnectWebhookProcessor();
    const event = payoutEvent;
    await processor(event('evt_paid', 'payout.paid', { id: 'po_x', amount: 5000, currency: 'eur', arrival_date: 1764400000 }));
    await processor(event('evt_failed', 'payout.failed', { id: 'po_x', amount: 5000, currency: 'eur', failure_code: 'account_closed' }));
    await db.collection('workspaces').doc(workspaceId).update({ currency: 'EUR' });
    const parked = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs
      .map(d => d.data() as { id: string; reasonCode: string; status: string })
      .find(e => e.reasonCode === 'CURRENCY_MISMATCH');
    assert.equal(parked?.status, 'ignored');
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const retried = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: parked!.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(retried.ok, false);
    } finally {
      unregister();
    }
    assert.equal((await postedTransactions(db)).length, 0);
  });
  test('audit: a payout.paid that arrives after payout.failed books nothing and reopens nothing', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([]);
    const { event: payoutEvent } = await payoutBook(db, stripe, 'USD');
    const processor = createStripeConnectWebhookProcessor();
    const event = payoutEvent;
    // Mapped accounts and the books' own currency: on its own this paid event would book at once.
    await processor(event('evt_failed', 'payout.failed', { id: 'po_late', amount: 5000, currency: 'usd', failure_code: 'account_closed' }));
    await processor(event('evt_paid_late', 'payout.paid', { id: 'po_late', amount: 5000, currency: 'usd', arrival_date: 1764400000 }));
    assert.equal((await postedTransactions(db)).length, 0, 'money that never arrived is not booked');
    const open = await openExceptions(db);
    assert.deepEqual(open.map(e => e.reasonCode), ['VALIDATION_REFUSED'], 'only the failure is waiting');
  });
  test('M1: refunds and Stripe fees are booked; payouts are left to their webhook; other types wait for a person', async () => {
    const db = new StripeTestDb();
    await db.collection('chartAccounts').doc('acc_stripe_fee').set({ workspaceId, name: 'Stripe fees', code: '6100', type: 'expense' });
    const row = (id: string, type: string, amount: number, fee: number, created: number): Btxn => ({
      id, amount, fee, net: amount - fee, currency: 'usd', created, type, status: 'available', description: `${type} ${id}`,
    });
    const stripe = fakeStripe([
      row('txn_sale', 'charge', 10000, 320, 1764400000),
      row('txn_refund', 'refund', -4000, 0, 1764400100),
      row('txn_fee', 'stripe_fee', -500, 0, 1764400200),
      row('txn_payout', 'payout', -5180, 0, 1764400300),
      row('txn_adj', 'adjustment', -1500, 0, 1764400400),
    ]);
    const connectionId = await connect(db, stripe, 'USD');
    const current = (await db.collection('integrationConnections').doc(connectionId).get()).data() as { metadata?: Record<string, unknown> };
    await db.collection('integrationConnections').doc(connectionId).set({ ...current, metadata: { ...(current.metadata ?? {}), feeAccountId: 'acc_stripe_fee' } });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const run = await sync(db, connectionId);
      assert.equal(run.importedCount, 3, 'sale, refund and fee');
      assert.equal(run.quarantinedCount, 1, 'the adjustment');
      const posted = await db.collection('transactions').where('workspaceId', '==', workspaceId).get();
      const byDescription = new Map(posted.docs.map(d => {
        const t = d.data() as { description: string; lines: Array<{ accountId: string; amountCents: number }> };
        return [t.description, t.lines] as const;
      }));
      assert.deepEqual(byDescription.get('refund txn_refund')?.map(l => [l.accountId, l.amountCents]), [['acc_stripe_cash', -4000], ['acc_stripe_rev', 4000]]);
      assert.deepEqual(byDescription.get('stripe_fee txn_fee')?.map(l => [l.accountId, l.amountCents]), [['acc_stripe_cash', -500], ['acc_stripe_fee', 500]]);
      assert.equal([...byDescription.keys()].some(k => k.includes('txn_payout')), false, 'a payout is not booked from the balance list');
      const [exc] = await openExceptions(db);
      assert.equal(exc?.externalId, 'txn_adj');
      assert.equal(exc.reasonCode, 'VALIDATION_REFUSED');
    } finally {
      unregister();
    }
  });

  test('M1: a Stripe fee with no fee account waits for one; an upgraded connection does not book old refunds', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([
      { id: 'txn_old_refund', amount: -4000, fee: 0, net: -4000, currency: 'usd', created: 1764400000, type: 'refund', status: 'available', description: 'old refund' },
      { id: 'txn_new_fee', amount: -500, fee: 0, net: -500, currency: 'usd', created: 4102444800, type: 'stripe_fee', status: 'available', description: 'fee' },
    ]);
    const connectionId = await connect(db, stripe, 'USD');
    const current = (await db.collection('integrationConnections').doc(connectionId).get()).data() as Record<string, unknown>;
    await db.collection('integrationConnections').doc(connectionId).set({ ...current, syncCursor: 'txn_legacy_cursor' });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      const run = await sync(db, connectionId);
      assert.equal(run.importedCount, 0);
      assert.equal((await postedTransactions(db)).length, 0, 'the refund from before the upgrade is not booked');
      const exceptions = await openExceptions(db);
      assert.deepEqual(exceptions.map(e => [e.externalId, e.reasonCode]).sort(), [['txn_new_fee', 'UNMAPPED_ACCOUNT'], ['txn_old_refund', 'VALIDATION_REFUSED']]);
      // Listed, not lost: one retry books it once a person has checked it was not entered by hand.
      const old = exceptions.find(e => e.externalId === 'txn_old_refund')!;
      assert.match(old.message, /entered by hand/);
      const retried = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: old.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(retried.ok, true, JSON.stringify(retried));
      assert.equal((await postedTransactions(db)).length, 1);
    } finally {
      unregister();
    }
  });

  test('review on #1428: an old fee parked for its missing fee account still asks about a hand entry before a retry books it', async () => {
    const db = new StripeTestDb();
    const stripe = fakeStripe([
      { id: 'txn_old_fee', amount: -500, fee: 0, net: -500, currency: 'usd', created: 1764400000, type: 'stripe_fee', status: 'available', description: 'old fee' },
    ]);
    const connectionId = await connect(db, stripe, 'USD');
    const ref = db.collection('integrationConnections').doc(connectionId);
    const current = (await ref.get()).data() as { metadata?: Record<string, unknown> } & Record<string, unknown>;
    await ref.set({ ...current, syncCursor: 'txn_legacy_cursor', metadata: { ...(current.metadata ?? {}), feeAccountId: '' } });
    const unregister = registerIntegrationSyncAdapter('stripe', createStripeConnectSyncAdapter({ stripe }));
    try {
      await sync(db, connectionId);
      const [unmapped] = await openExceptions(db);
      assert.equal(unmapped?.reasonCode, 'UNMAPPED_ACCOUNT');
      assert.match(unmapped.message, /entered by hand/);
      // the person adds a fee account and retries the mapping item: it is not booked yet, it asks first
      const now = (await ref.get()).data() as { metadata?: Record<string, unknown> } & Record<string, unknown>;
      await db.collection('chartAccounts').doc('acc_fees').set({ workspaceId, name: 'Stripe fees', code: '6100', type: 'expense' });
      await ref.set({ ...now, metadata: { ...(now.metadata ?? {}), feeAccountId: 'acc_fees' } });
      const first = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: unmapped.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(first.ok, false);
      assert.equal((await postedTransactions(db)).length, 0);
      const ask = (await openExceptions(db)).find(e => e.reasonCode === 'VALIDATION_REFUSED');
      assert.match(ask?.message ?? '', /entered by hand/);
      // answering that one books it, once
      const booked = await retryQuarantinedSyncException(db as unknown as Firestore, { workspaceId, exceptionId: ask!.id, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(booked.ok, true, JSON.stringify(booked));
      assert.equal((await postedTransactions(db)).length, 1);
    } finally {
      unregister();
    }
  });
});
