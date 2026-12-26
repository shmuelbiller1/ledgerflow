/**
 * Real PostgreSQL 16 integration suite for EVT-1 & INT-1 (#1073 / PR #1078):
 * Runs against live `PostgresFirestore` when `LF_TEST_DATABASE_URL` is configured in CI.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { paymentDepositCommand } from '../server/commands/payments';
import type { Firestore } from '../server/db/pgFirestore';
import {
  DomainEventBus, dispatchOutboxEventById, flushScheduledOutboxDrains,
  stageDomainEventsInTx, sweepPendingOutboxEvents, type OutboxEventRecord,
} from '../server/events/outboxDispatcher';
import { listWebhookDeliveries } from '../server/events/webhookDeliveryService';
import { claimExternalEntityLinkInTx, resolveInternalIdForExternalEntity } from '../server/integrations/externalLinks';
import { ingestExternalRecordViaCommand } from '../server/integrations/commandIngestion';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import {
  handleInboundProviderWebhook,
  registerInboundWebhookProcessor,
  signShopifyWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import {
  registerIntegrationSyncAdapter,
  runIntegrationConnectionSync,
} from '../server/integrations/syncEngine';
import { listSyncExceptions, quarantineSyncException } from '../server/integrations/syncQuarantine';
import { mergeAccounts } from '../server/services/accountMergeService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest } from './helpers/commandTestUtils';

const url = process.env.LF_TEST_DATABASE_URL;
/** Other test files deliver every event that is due in this database. Two years ahead, none of them takes these. */
const AHEAD = new Date(Date.now() + 730 * 86_400_000);

describe('EVT-1 & INT-1 PostgreSQL integration invariants (#1073)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_evtpg_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = `owner_${ws}`;
  const id = (suffix: string) => `${ws}_${suffix}`;
  let db: Firestore;

  before(async () => {
    process.env.DATABASE_URL = url;
    if (!process.env.SYSTEM_SALT) process.env.SYSTEM_SALT = 'test-ledgerflow-salt-32b-deterministic';
    db = (await import('../server/db/firestore')).getDb() as unknown as Firestore;
    await db.collection('workspaces').doc(ws).set({
      id: ws, uid: OWNER, name: 'EVT-1 Postgres Suite', currency: 'USD', timezone: 'UTC', members: [OWNER], roles: { [OWNER]: 'owner' }, rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } },
    });
  });

  after(async () => {
    await flushScheduledOutboxDrains();
    for (const table of [
      'integrationInboxEvents', 'outboxEvents', 'webhookDeliveries', 'webhookSubscriptions',
      'externalEntityLinks', 'syncExceptions', 'integrationSyncRuns', 'integrationConnections',
      'customers', 'invoices', 'transactions', 'payments', 'chartAccounts', 'idempotencyKeys', 'auditLogs', 'workspaces',
    ]) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
  });

  test('PostgreSQL journal approval outbox retries a transient notification write failure', async () => {
    const evtId = id('evt_journal_approval_retry');
    const invoiceId = id('invoice_approval_retry');
    const occurredAt = new Date().toISOString();
    const envelope = {
      id: evtId, type: 'journal.posted' as const, version: 1 as const, workspaceId: ws, actorUid: id('bookkeeper'),
      commandName: 'journal.bulk', entityType: 'journal', entityId: id('journal_retry'), occurredAt,
      payload: {
        action: 'bulk',
        approvalNotice: {
          invoiceId, event: 'requested',
          invoiceSnapshot: {
            id: invoiceId, workspaceId: ws, number: 'INV-RETRY', amountCents: 12_000, currency: 'USD',
            approval: { state: 'awaiting', requestedAt: occurredAt },
          },
        },
      },
    };
    await db.runTransaction(async tx => { stageDomainEventsInTx(db as never, tx as never, [envelope], { now: AHEAD }); });

    let failOnce = true;
    const failingDb = new Proxy(db, {
      get(target, property) {
        if (property === 'collection') return (name: string) => {
          const collection = target.collection(name);
          if (name !== 'notifications') return collection;
          return new Proxy(collection, {
            get(col, member) {
              if (member !== 'doc') {
                const value = Reflect.get(col, member, col);
                return typeof value === 'function' ? value.bind(col) : value;
              }
              return (recordId: string) => {
                const ref = collection.doc(recordId);
                return new Proxy(ref, {
                  get(record, operation) {
                    if (operation === 'create') return async (data: Record<string, unknown>) => {
                      if (failOnce) { failOnce = false; throw new Error('transient notification insert failure'); }
                      return ref.create(data);
                    };
                    const value = Reflect.get(record, operation, record);
                    return typeof value === 'function' ? value.bind(record) : value;
                  },
                });
              };
            },
          });
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const first = await sweepPendingOutboxEvents(failingDb as never, { workspaceId: ws, limit: 10, now: () => AHEAD });
    assert.equal(first.retried, 1);
    const retry = (await db.collection('outboxEvents').doc(evtId).get()).data()!;
    assert.equal(retry.status, 'retry');
    assert.match(String(retry.lastError), /transient notification insert failure/);

    const second = await sweepPendingOutboxEvents(db as never, {
      workspaceId: ws, limit: 10, now: () => new Date(new Date(retry.nextAttemptAt).getTime() + 1),
    });
    assert.equal(second.delivered, 1);
    assert.equal((await db.collection('notifications').where('workspaceId', '==', ws).where('eventKey', '==', `approval:${invoiceId}:requested:${occurredAt}`).get()).size, 1);
    assert.equal((await db.collection('outboxEvents').doc(evtId).get()).data()?.status, 'delivered');
  });

  test('PostgreSQL row-level CAS claims an outbox event once across 5 concurrent workers and fences stale leaseTokens', async () => {
    const evtId = id('evt_cas_1');
    const baseTime = AHEAD;

    await db.runTransaction(async tx => {
      stageDomainEventsInTx(db as never, tx as never, [{
        id: evtId, type: 'invoice.posted', version: 1, workspaceId: ws, actorUid: OWNER,
        commandName: 'invoice.create', entityType: 'invoice', entityId: id('inv_1'), occurredAt: baseTime.toISOString(), payload: { totalCents: 10_000 },
      }], { now: baseTime });
    });

    let subscriberInvocations = 0;
    const bus = new DomainEventBus();
    bus.subscribe('invoice.posted', 'pg.concurrent.sub', async () => {
      subscriberInvocations++;
      await new Promise(resolve => setTimeout(resolve, 25));
    });

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () => dispatchOutboxEventById(db as never, evtId, { bus, now: () => baseTime })),
    );
    assert.equal(outcomes.filter(o => o === 'delivered').length, 1, 'exactly 1 worker wins PostgreSQL row-level CAS');
    assert.equal(outcomes.filter(o => o === 'skipped').length, 4, 'other 4 workers skip cleanly');
    assert.equal(subscriberInvocations, 1, 'subscriber invoked exactly once');

    const fencedEvtId = id('evt_fence_1');
    await db.runTransaction(async tx => {
      stageDomainEventsInTx(db as never, tx as never, [{
        id: fencedEvtId, type: 'bill.posted', version: 1, workspaceId: ws, actorUid: OWNER,
        commandName: 'bill.create', entityType: 'bill', entityId: id('bill_1'), occurredAt: baseTime.toISOString(), payload: {},
      }], { now: baseTime });
    });

    let releaseStalled!: () => void;
    const stalledBarrier = new Promise<void>(resolve => { releaseStalled = resolve; });
    let claimedBarrierReady!: () => void;
    const claimedBarrier = new Promise<void>(resolve => { claimedBarrierReady = resolve; });

    const slowBus = new DomainEventBus();
    slowBus.subscribe('bill.posted', 'pg.slow.sub', async () => {
      claimedBarrierReady();
      await stalledBarrier;
      throw new Error('late failure from expired worker');
    });

    const worker1 = dispatchOutboxEventById(db as never, fencedEvtId, { bus: slowBus, now: () => baseTime });
    await claimedBarrier;

    const fastBus = new DomainEventBus();
    fastBus.subscribe('bill.posted', 'pg.slow.sub', () => {});
    const worker2Outcome = await dispatchOutboxEventById(db as never, fencedEvtId, {
      bus: fastBus,
      now: () => new Date(baseTime.getTime() + 6 * 60_000),
    });
    assert.equal(worker2Outcome, 'delivered');

    releaseStalled();
    assert.equal(await worker1, 'skipped', 'PostgreSQL leaseToken WHERE guard rejected expired worker write');

    const stored = (await db.collection('outboxEvents').doc(fencedEvtId).get()).data() as OutboxEventRecord;
    assert.equal(stored.status, 'delivered');
    assert.equal(stored.leaseToken, null);
  });

  test('PostgreSQL payment.deposit rolls back ledger + outbox atomically on mid-tx error and commits in one tx on success', async () => {
    await db.collection('chartAccounts').doc(id('uf')).set({ id: id('uf'), workspaceId: ws, code: '1050', name: 'Undeposited Funds', type: 'asset', subtype: 'undeposited_funds' });
    await db.collection('chartAccounts').doc(id('bank')).set({ id: id('bank'), workspaceId: ws, code: '1000', name: 'Checking', type: 'asset', subtype: 'bank' });
    await db.collection('payments').doc(id('pay1')).set({
      id: id('pay1'), workspaceId: ws, direction: 'received', amountCents: 25_000, currency: 'USD',
      date: '2026-11-20', cashAccountId: id('uf'), status: 'completed',
    });

    const abortedPg = await runRegisteredCommand(
      fakeRequest({ uid: OWNER, email: 'owner@example.com' }, { workspaceId: ws }, id('idem_abort')),
      { definition: paymentDepositCommand, workspaceId: ws, input: { bankAccountId: id('bank'), paymentIds: [id('pay1')], date: '2026-11-21' } },
      { getDb: () => db as never, checkCapacity: async () => {}, outboxWriter: () => { throw new Error('abort-tx-after-ledger-write'); } },
    );
    assert.equal(abortedPg.ok, false);
    assert.equal((await db.collection('transactions').where('workspaceId', '==', ws).get()).size, 0);
    assert.equal((await db.collection('payments').doc(id('pay1')).get()).data()!.depositTransactionId, undefined);

    const committed = await runRegisteredCommand(
      fakeRequest({ uid: OWNER, email: 'owner@example.com' }, { workspaceId: ws }, id('idem_ok')),
      { definition: paymentDepositCommand, workspaceId: ws, input: { bankAccountId: id('bank'), paymentIds: [id('pay1')], date: '2026-11-21' } },
      { getDb: () => db as never, checkCapacity: async () => {} },
    );
    await flushScheduledOutboxDrains();
    await sweepPendingOutboxEvents(db as never, { workspaceId: ws, limit: 10 });
    assert.equal(committed.ok, true);
    assert.equal((await db.collection('outboxEvents').where('workspaceId', '==', ws).where('type', '==', 'payment.deposited').get()).size, 1);
  });

  test('PostgreSQL mergeAccounts remaps externalEntityLinks and indexed count/limit queries return exact slices', async () => {
    await db.collection('chartAccounts').doc(id('exp_from')).set({ id: id('exp_from'), workspaceId: ws, code: '6201', name: 'Software Old', type: 'expense', balanceCents: 1_000 });
    await db.collection('chartAccounts').doc(id('exp_into')).set({ id: id('exp_into'), workspaceId: ws, code: '6200', name: 'Software', type: 'expense', balanceCents: 4_000 });
    await db.runTransaction(tx => claimExternalEntityLinkInTx(db as never, tx as never, {
      workspaceId: ws, provider: 'xero', connectionId: id('conn_xero'), entityType: 'chartAccount', externalId: 'xero_acc_6201', proposedInternalId: id('exp_from'),
    }));

    const mergeResult = await mergeAccounts(db as never, { workspaceId: ws, uid: OWNER, email: 'owner@example.com', fromId: id('exp_from'), intoId: id('exp_into') });
    assert.equal(mergeResult.changes.externalEntityLinks, 1);

    const remapped = await resolveInternalIdForExternalEntity(db as never, {
      workspaceId: ws, provider: 'xero', connectionId: id('conn_xero'), entityType: 'chartAccount', externalId: 'xero_acc_6201',
    });
    assert.equal(remapped?.internalId, id('exp_into'));

    for (let i = 0; i < 4; i++) {
      await db.collection('webhookDeliveries').doc(id(`whd_${i}`)).set({
        id: id(`whd_${i}`), workspaceId: ws, subscriptionId: id('sub_1'), eventId: id(`evt_d_${i}`), eventType: 'invoice.posted',
        url: 'https://hooks.example.com/pg', status: 'succeeded', attempts: 1, httpStatus: 200, durationMs: 12,
        responseSnippet: null, lastError: null, createdAt: `2026-11-29T15:0${i}:00.000Z`, updatedAt: `2026-11-29T15:0${i}:00.000Z`,
      });
      await quarantineSyncException(db as never, {
        workspaceId: ws, connectionId: id('conn_xero'), provider: 'xero', entityType: 'bill',
        externalId: `xero_b_${i}`, reasonCode: 'UNMAPPED_ACCOUNT', message: `Unmapped ${i}`,
        now: () => new Date(`2026-11-29T15:1${i}:00.000Z`),
      });
    }

    const beforeDelivered = (await db.collection('outboxEvents').where('workspaceId', '==', ws).where('status', '==', 'delivered').count().get()).data().count;
    await db.runTransaction(async tx => {
      stageDomainEventsInTx(db as never, tx as never, [{
        id: id('evt_cnt_1'), type: 'invoice.posted', version: 1, workspaceId: ws, actorUid: OWNER,
        commandName: 'account.merge', entityType: 'chartAccount', entityId: id('exp_into'),
        occurredAt: '2026-11-29T15:00:00.000Z', payload: {},
      }], { now: AHEAD });
    });
    assert.equal(await dispatchOutboxEventById(db as never, id('evt_cnt_1'), { bus: new DomainEventBus(), now: () => AHEAD }), 'delivered');
    const deliveredCount = (await db.collection('outboxEvents').where('workspaceId', '==', ws).where('status', '==', 'delivered').count().get()).data().count;
    assert.equal(deliveredCount, beforeDelivered + 1);

    const boundedDeliveries = await listWebhookDeliveries(db as never, ws, id('sub_1'), 2);
    assert.equal(boundedDeliveries.length, 2);
    assert.equal(boundedDeliveries[0].id, id('whd_3'));

    const boundedExceptions = await listSyncExceptions(db as never, ws, { status: 'open', limit: 2 });
    assert.equal(boundedExceptions.length, 2);
    assert.equal(boundedExceptions[0].externalId, 'xero_b_3');
    assert.equal((await sweepPendingOutboxEvents(db as never, { workspaceId: ws, limit: 10 })).scanned, 0);
  });

  test('PostgreSQL integrationInboxEvents CAS deduplicates 5 concurrent webhook deliveries and fences syncLeaseToken', async () => {
    const now = new Date('2026-11-29T18:00:00.000Z');
    const secret = 'whsec_pg_inbound_secret_5566';
    const conn = await upsertIntegrationConnection(db as never, {
      connectionId: id('conn_pg_shop'),
      workspaceId: ws,
      actorUid: OWNER,
      provider: 'shopify',
      displayName: 'PG Shopify',
      credentials: { webhookSecret: secret, accessToken: 'shpat_pg_1234' },
      now: () => now,
    });

    let processorRuns = 0;
    const unregisterWh = registerInboundWebhookProcessor('shopify', async () => {
      processorRuns++;
      await new Promise(resolve => setTimeout(resolve, 25));
    });
    const unregisterSync = registerIntegrationSyncAdapter('shopify', {
      async pullPage() {
        await new Promise(resolve => setTimeout(resolve, 25));
        return { records: [], nextCursor: 'pg_cur_1', hasMore: false };
      },
    });

    try {
      const rawBody = Buffer.from(JSON.stringify({ id: 999888, type: 'orders/paid' }), 'utf8');
      const sig = signShopifyWebhookPayload(secret, rawBody);
      const outcomes = await Promise.all(
        Array.from({ length: 5 }, () =>
          handleInboundProviderWebhook({
            db: db as never,
            provider: 'shopify',
            connectionId: conn.id,
            rawBody,
            headers: {
              'x-shopify-hmac-sha256': sig,
              'x-shopify-webhook-id': 'pg_evt_999',
              'x-shopify-topic': 'orders/paid',
              'x-shopify-triggered-at': now.toISOString(),
            },
            now: () => now,
          }),
        ),
      );
      assert.equal(processorRuns, 1, 'live Postgres CAS ran webhook processor once across 5 concurrent requests');
      assert.equal(outcomes.filter(o => o.httpStatus === 200 && 'deduplicated' in o.body && !o.body.deduplicated).length, 1);

      const hufDigits = await db.pool.query<{ d: number }>(`select public.lf_currency_digits('HUF') as d`);
      assert.equal(hufDigits.rows[0]?.d, 0, 'SQL lf_currency_digits matches Node Intl currencyDigits(HUF) = 0');

      const syncOutcomes = await Promise.all([
        runIntegrationConnectionSync(db as never, { workspaceId: ws, connectionId: conn.id, now: () => now }),
        runIntegrationConnectionSync(db as never, { workspaceId: ws, connectionId: conn.id, now: () => now }),
      ]);
      assert.equal(syncOutcomes.filter(o => o.kind === 'completed').length, 1);
      assert.equal(syncOutcomes.filter(o => o.kind === 'busy').length, 1);

      const [ingA, ingB] = await Promise.all([
        ingestExternalRecordViaCommand({
          db: db as never,
          workspaceId: ws,
          actorUser: { uid: OWNER, email_verified: true },
          connectionId: conn.id,
          provider: 'shopify',
          entityType: 'customer',
          externalId: 'pg_race_cust_1',
          externalVersion: 'v1',
          commandName: 'customer.create',
          input: { customer: { name: 'PG Serialized Co', email: 'v1@pg.example' } },
          onExistingLink: existing => ({
            commandName: 'customer.update',
            input: { id: existing.internalId, data: { email: 'v1@pg.example' } },
          }),
          runnerDependencies: { checkCapacity: async () => {} },
          now: () => now,
        }),
        ingestExternalRecordViaCommand({
          db: db as never,
          workspaceId: ws,
          actorUser: { uid: OWNER, email_verified: true },
          connectionId: conn.id,
          provider: 'shopify',
          entityType: 'customer',
          externalId: 'pg_race_cust_1',
          externalVersion: 'v2',
          commandName: 'customer.create',
          input: { customer: { name: 'PG Serialized Co', email: 'v2@pg.example' } },
          onExistingLink: existing => ({
            commandName: 'customer.update',
            input: { id: existing.internalId, data: { email: 'v2@pg.example' } },
          }),
          runnerDependencies: { checkCapacity: async () => {} },
          now: () => now,
        }),
      ]);
      assert.deepEqual([ingA.status, ingB.status], ['imported', 'updated']);
      const custCount = await db.pool.query<{ count: string }>(
        `select count(*)::text as count from public."customers" where workspace_id = $1`,
        [ws],
      );
      assert.equal(Number(custCount.rows[0]?.count ?? 0), 1);
    } finally {
      unregisterWh();
      unregisterSync();
    }
  });
});
