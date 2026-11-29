/**
 * Real PostgreSQL 16 integration suite for EVT-1 & INT-1 (#1073 / PR #1078):
 * Runs against live `PostgresFirestore` when `LF_TEST_DATABASE_URL` is configured in CI.
 *
 * Verifies:
 * 1. Row-level PostgreSQL `UPDATE ... WHERE ... RETURNING` CAS claim: 5 concurrent workers racing on
 *    one `outboxEvents` row produce 1 `'delivered'` and 4 `'skipped'`, invoking subscribers once.
 * 2. PostgreSQL `leaseToken` CAS fencing: an expired worker cannot overwrite a row stolen by a second worker.
 * 3. Single-transaction PostgreSQL rollback & commit across `payment.deposit` (`transactions`, `payments`,
 *    `auditLogs`, `outboxEvents`, and `idempotencyKeys`).
 * 4. `mergeAccounts` remapping `externalEntityLinks` (`entityType === 'chartAccount'`) on real PostgreSQL.
 * 5. Indexed `.count().get()` outbox status counters and bounded `.orderBy(...).limit(...)` queries on PostgreSQL.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { paymentDepositCommand } from '../server/commands/payments';
import type { Firestore } from '../server/db/pgFirestore';
import {
  DomainEventBus,
  dispatchOutboxEventById,
  flushScheduledOutboxDrains,
  stageDomainEventsInTx,
  sweepPendingOutboxEvents,
  type OutboxEventRecord,
} from '../server/events/outboxDispatcher';
import { listWebhookDeliveries } from '../server/events/webhookDeliveryService';
import {
  claimExternalEntityLinkInTx,
  resolveInternalIdForExternalEntity,
} from '../server/integrations/externalLinks';
import {
  listSyncExceptions,
  quarantineSyncException,
} from '../server/integrations/syncQuarantine';
import { mergeAccounts } from '../server/services/accountMergeService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest } from './helpers/commandTestUtils';

const url = process.env.LF_TEST_DATABASE_URL;

describe('EVT-1 & INT-1 PostgreSQL integration invariants (#1073)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_evtpg_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = `owner_${ws}`;
  const id = (suffix: string) => `${ws}_${suffix}`;
  let db: Firestore;

  before(async () => {
    process.env.DATABASE_URL = url;
    if (!process.env.SYSTEM_SALT) {
      process.env.SYSTEM_SALT = 'test-ledgerflow-salt-32b-deterministic';
    }
    db = (await import('../server/db/firestore')).getDb() as unknown as Firestore;
    await db.collection('workspaces').doc(ws).set({
      id: ws,
      uid: OWNER,
      name: 'EVT-1 Postgres Suite',
      currency: 'USD',
      timezone: 'UTC',
      members: [OWNER],
      roles: { [OWNER]: 'owner' },
    });
  });

  after(async () => {
    await flushScheduledOutboxDrains();
    for (const table of [
      'outboxEvents',
      'webhookDeliveries',
      'webhookSubscriptions',
      'externalEntityLinks',
      'syncExceptions',
      'integrationSyncRuns',
      'integrationConnections',
      'transactions',
      'payments',
      'chartAccounts',
      'idempotencyKeys',
      'auditLogs',
      'workspaces',
    ]) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
  });

  test('PostgreSQL row-level CAS claims an outbox event once across 5 concurrent workers and fences stale leaseTokens', async () => {
    const evtId = id('evt_cas_1');
    const baseTime = new Date('2026-11-29T12:00:00.000Z');

    await db.runTransaction(async tx => {
      stageDomainEventsInTx(db as never, tx as never, [{
        id: evtId,
        type: 'invoice.posted',
        version: 1,
        workspaceId: ws,
        actorUid: OWNER,
        commandName: 'invoice.create',
        entityType: 'invoice',
        entityId: id('inv_1'),
        occurredAt: baseTime.toISOString(),
        payload: { totalCents: 10_000 },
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

    // Now test PostgreSQL leaseToken fencing when Worker 1 stalls > 5 minutes and Worker 2 steals the lease.
    const fencedEvtId = id('evt_fence_1');
    await db.runTransaction(async tx => {
      stageDomainEventsInTx(db as never, tx as never, [{
        id: fencedEvtId,
        type: 'bill.posted',
        version: 1,
        workspaceId: ws,
        actorUid: OWNER,
        commandName: 'bill.create',
        entityType: 'bill',
        entityId: id('bill_1'),
        occurredAt: baseTime.toISOString(),
        payload: {},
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
    const stolenTime = new Date(baseTime.getTime() + 6 * 60_000);
    const worker2Outcome = await dispatchOutboxEventById(db as never, fencedEvtId, { bus: fastBus, now: () => stolenTime });
    assert.equal(worker2Outcome, 'delivered');

    releaseStalled();
    const worker1Outcome = await worker1;
    assert.equal(worker1Outcome, 'skipped', 'PostgreSQL leaseToken WHERE guard rejected expired worker write');

    const stored = (await db.collection('outboxEvents').doc(fencedEvtId).get()).data() as OutboxEventRecord;
    assert.equal(stored.status, 'delivered');
    assert.equal(stored.leaseToken, null);
  });

  test('PostgreSQL payment.deposit rolls back ledger + outbox atomically on mid-tx error and commits in one tx on success', async () => {
    await db.collection('chartAccounts').doc(id('uf')).set({
      id: id('uf'),
      workspaceId: ws,
      code: '1050',
      name: 'Undeposited Funds',
      type: 'asset',
      subtype: 'undeposited_funds',
    });
    await db.collection('chartAccounts').doc(id('bank')).set({
      id: id('bank'),
      workspaceId: ws,
      code: '1000',
      name: 'Checking',
      type: 'asset',
      subtype: 'bank',
    });
    await db.collection('payments').doc(id('pay1')).set({
      id: id('pay1'),
      workspaceId: ws,
      direction: 'received',
      amountCents: 25_000,
      currency: 'USD',
      date: '2026-11-20',
      cashAccountId: id('uf'),
      status: 'completed',
    });

    const abortedPg = await runRegisteredCommand(
      fakeRequest({ uid: OWNER, email: 'owner@example.com' }, { workspaceId: ws }, id('idem_abort')),
      {
        definition: paymentDepositCommand,
        workspaceId: ws,
        input: { bankAccountId: id('bank'), paymentIds: [id('pay1')], date: '2026-11-21' },
      },
      {
        getDb: () => db as never,
        checkCapacity: async () => {},
        outboxWriter: () => {
          throw new Error('abort-tx-after-ledger-write');
        },
      },
    );
    assert.equal(abortedPg.ok, false);

    const rolledBackTxSnap = await db.collection('transactions').where('workspaceId', '==', ws).get();
    assert.equal(rolledBackTxSnap.size, 0, 'PostgreSQL rolled back ledger entry when outbox staging threw');
    const untouchedPayment = (await db.collection('payments').doc(id('pay1')).get()).data()!;
    assert.equal(untouchedPayment.depositTransactionId, undefined);

    const committed = await runRegisteredCommand(
      fakeRequest({ uid: OWNER, email: 'owner@example.com' }, { workspaceId: ws }, id('idem_ok')),
      {
        definition: paymentDepositCommand,
        workspaceId: ws,
        input: { bankAccountId: id('bank'), paymentIds: [id('pay1')], date: '2026-11-21' },
      },
      { getDb: () => db as never, checkCapacity: async () => {} },
    );
    await flushScheduledOutboxDrains();
    assert.equal(committed.ok, true);
    if (committed.ok) {
      assert.ok((committed.data as { transactionId?: string }).transactionId);
    }

    const outboxSnap = await db.collection('outboxEvents').where('workspaceId', '==', ws).where('type', '==', 'payment.deposited').get();
    assert.equal(outboxSnap.size, 1);
  });

  test('PostgreSQL mergeAccounts remaps externalEntityLinks and indexed count/limit queries return exact slices', async () => {
    await db.collection('chartAccounts').doc(id('exp_from')).set({
      id: id('exp_from'),
      workspaceId: ws,
      code: '6201',
      name: 'Software Old',
      type: 'expense',
      balanceCents: 1_000,
    });
    await db.collection('chartAccounts').doc(id('exp_into')).set({
      id: id('exp_into'),
      workspaceId: ws,
      code: '6200',
      name: 'Software',
      type: 'expense',
      balanceCents: 4_000,
    });

    await db.runTransaction(async tx => {
      await claimExternalEntityLinkInTx(db as never, tx as never, {
        workspaceId: ws,
        provider: 'xero',
        connectionId: id('conn_xero'),
        entityType: 'chartAccount',
        externalId: 'xero_acc_6201',
        proposedInternalId: id('exp_from'),
      });
    });

    const mergeResult = await mergeAccounts(db as never, {
      workspaceId: ws,
      uid: OWNER,
      email: 'owner@example.com',
      fromId: id('exp_from'),
      intoId: id('exp_into'),
    });
    assert.equal(mergeResult.changes.externalEntityLinks, 1);

    const remapped = await resolveInternalIdForExternalEntity(db as never, {
      workspaceId: ws,
      provider: 'xero',
      connectionId: id('conn_xero'),
      entityType: 'chartAccount',
      externalId: 'xero_acc_6201',
    });
    assert.equal(remapped?.internalId, id('exp_into'));

    // Verify PostgreSQL `.count().get()` and `.orderBy(...).limit(...)` on webhookDeliveries, outboxEvents, and syncExceptions.
    for (let i = 0; i < 4; i++) {
      await db.collection('webhookDeliveries').doc(id(`whd_${i}`)).set({
        id: id(`whd_${i}`),
        workspaceId: ws,
        subscriptionId: id('sub_1'),
        eventId: id(`evt_d_${i}`),
        eventType: 'invoice.posted',
        url: 'https://hooks.example.com/pg',
        status: 'succeeded',
        attempts: 1,
        httpStatus: 200,
        durationMs: 12,
        responseSnippet: null,
        lastError: null,
        createdAt: `2026-11-29T15:0${i}:00.000Z`,
        updatedAt: `2026-11-29T15:0${i}:00.000Z`,
      });
      await quarantineSyncException(db as never, {
        workspaceId: ws,
        connectionId: id('conn_xero'),
        provider: 'xero',
        entityType: 'bill',
        externalId: `xero_b_${i}`,
        reasonCode: 'UNMAPPED_ACCOUNT',
        message: `Unmapped ${i}`,
        now: () => new Date(`2026-11-29T15:1${i}:00.000Z`),
      });
    }

    const deliveredCount = (await db.collection('outboxEvents').where('workspaceId', '==', ws).where('status', '==', 'delivered').count().get()).data().count;
    assert.equal(deliveredCount >= 3, true);

    const boundedDeliveries = await listWebhookDeliveries(db as never, ws, id('sub_1'), 2);
    assert.equal(boundedDeliveries.length, 2);
    assert.equal(boundedDeliveries[0].id, id('whd_3'));

    const boundedExceptions = await listSyncExceptions(db as never, ws, { status: 'open', limit: 2 });
    assert.equal(boundedExceptions.length, 2);
    assert.equal(boundedExceptions[0].externalId, 'xero_b_3');

    const sweep = await sweepPendingOutboxEvents(db as never, { workspaceId: ws, limit: 10 });
    assert.equal(sweep.scanned, 0);
  });
});
