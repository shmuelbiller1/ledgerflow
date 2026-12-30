import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { AnyCommandDefinition, CommandDefinition } from '../server/commands/types';
import { documentPostCommand } from '../server/commands/documentPost';
import { journalCreateCommand } from '../server/commands/ledger';
import { paymentReceiveCommand } from '../server/commands/payments';
import { periodYearCloseCommand } from '../server/commands/periods';
import { completeReconciliationCommand } from '../areas/banking/commands/reconciliations';
import { contactDeleteCommand } from '../server/commands/workspaceHousekeeping';
import type { Firestore } from '../server/db/firestore';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { deriveCommandDomainEvents, DOMAIN_EVENT_TYPES } from '../server/events/domainEvents';
import {
  computeNextRetryAt,
  DomainEventBus,
  dispatchOutboxEventById,
  flushScheduledOutboxDrains,
  publishCommandOutbox,
  replayDeadLetterOutboxEvent,
  stageDomainEventsInTx,
  sweepPendingOutboxEvents,
  type OutboxEventRecord,
} from '../server/events/outboxDispatcher';
import {
  createWebhookSubscription,
  deliverDomainEventToWebhooks,
  listWebhookDeliveries,
  listWebhookSubscriptions,
  revokeWebhookSubscription,
  rotateWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../server/events/webhookDeliveryService';
import type { HostResolver } from '../server/utils/safeFetch';
import { fakeRequest, MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const publicResolver: HostResolver = async () => [{ address: '93.184.216.34', family: 4 }];
const loopbackResolver: HostResolver = async () => [{ address: '127.0.0.1', family: 4 }];
const metadataResolver: HostResolver = async () => [{ address: '169.254.169.254', family: 4 }];

const invoicePostInput = z.object({
  workspaceId: z.string(),
  invoiceId: z.string(),
  amountCents: z.number().int().positive(),
  shouldFail: z.boolean().optional(),
}).strict();

const testInvoicePostCommand: CommandDefinition<typeof invoicePostInput, { invoiceId: string; status: 'posted' }> = {
  name: 'invoice.post',
  input: invoicePostInput,
  roles: ['owner', 'accountant'],
  async handler(ctx, tx, input) {
    tx.set(ctx.db.collection('invoices').doc(input.invoiceId), {
      workspaceId: ctx.workspaceId,
      amountCents: input.amountCents,
      status: 'sent',
    });
    if (input.shouldFail) {
      throw new Error('Simulated mid-transaction failure');
    }
    return { invoiceId: input.invoiceId, status: 'posted' };
  },
  async preview(_ctx, input) {
    return { title: `Post invoice ${input.invoiceId}`, lines: [`Amount: ${input.amountCents}`] };
  },
  audit(input) {
    return {
      action: 'INVOICE_POSTED',
      entityType: 'invoice',
      entityId: input.invoiceId,
      description: `Posted invoice ${input.invoiceId}`,
      details: { amountCents: input.amountCents },
    };
  },
  inverse() {
    return null;
  },
  risk: 'normal',
  describe: {
    sentence: 'Post an invoice in the test harness.',
    example: { workspaceId, invoiceId: 'inv-1', amountCents: 12500 },
    refusals: [{ code: 'INVALID_INPUT', when: 'Input is invalid.', next: 'Supply valid fields.' }],
  },
};

describe('Transactional outbox & domain event bus (#1073 EVT-1)', () => {
  test('catalog exposes canonical accounting lifecycle domain events', () => {
    for (const expected of [
      'invoice.created',
      'invoice.posted',
      'payment.received',
      'journal.posted',
      'period.closed',
      'reconciliation.completed',
    ] as const) {
      assert.ok(DOMAIN_EVENT_TYPES.includes(expected), `missing ${expected}`);
    }
  });

  test('command runner stages outboxEvents in the command transaction, drains post-commit, and skips replays/rollbacks', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const asFirestore = db as unknown as Firestore;

    // 1. Mid-transaction handler failure rolls back both the invoice and any outbox row.
    const failed = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId, invoiceId: 'inv-rollback', amountCents: 5000, shouldFail: true }, 'op-fail'),
      {
        definition: testInvoicePostCommand,
        workspaceId,
        input: { workspaceId, invoiceId: 'inv-rollback', amountCents: 5000, shouldFail: true },
      },
      {
        getDb: () => asFirestore,
        auditWriter: async () => 'audit-ok',
        checkCapacity: async () => {},
      },
    );
    assert.equal(failed.ok, false);
    assert.equal(db.entries('invoices').length, 0);
    assert.equal(db.entries('outboxEvents').length, 0, 'failed transaction leaves zero outbox events');

    // 2. Successful execution stages outboxEvents inside tx and drains immediately after commit.
    const succeeded = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId, invoiceId: 'inv-101', amountCents: 25000 }, 'op-101'),
      {
        definition: testInvoicePostCommand,
        workspaceId,
        input: { workspaceId, invoiceId: 'inv-101', amountCents: 25000 },
      },
      {
        getDb: () => asFirestore,
        auditWriter: async () => 'audit-ok',
        checkCapacity: async () => {},
      },
    );
    assert.equal(succeeded.ok, true);
    await flushScheduledOutboxDrains();
    assert.equal(db.directWriteCount, 0, 'all outbox writes run inside transactions');

    const outboxRows = db.entries('outboxEvents');
    assert.equal(outboxRows.length, 1);
    const staged = outboxRows[0].data as unknown as OutboxEventRecord;
    assert.equal(staged.type, 'invoice.posted');
    assert.equal(staged.status, 'delivered');
    assert.equal(staged.envelope.entityId, 'inv-101');
    assert.equal(staged.envelope.idempotencyKey, 'op-101');

    // 3. Idempotent replay returns replayed: true without staging a second outbox row.
    const replayed = await runRegisteredCommand(
      fakeRequest(owner, { workspaceId, invoiceId: 'inv-101', amountCents: 25000 }, 'op-101'),
      {
        definition: testInvoicePostCommand,
        workspaceId,
        input: { workspaceId, invoiceId: 'inv-101', amountCents: 25000 },
      },
      {
        getDb: () => asFirestore,
        auditWriter: async () => 'audit-ok',
        checkCapacity: async () => {},
      },
    );
    assert.equal(replayed.ok, true);
    if (replayed.ok) assert.equal(replayed.replayed, true);
    assert.equal(db.entries('outboxEvents').length, 1, 'replay does not duplicate outbox events');
  });

  test('sandbox handles and suppressed telemetry commands never stage outbox events', async () => {
    const db = new MemoryDb();
    const sandboxDb = Object.assign(Object.create(db), { sandboxId: '11111111-1111-1111-1111-111111111111' }) as Firestore;

    const events = deriveCommandDomainEvents(
      testInvoicePostCommand,
      { db: sandboxDb, workspaceId, actor: owner.uid, operationId: 'op-sbx' },
      { workspaceId, invoiceId: 'inv-sbx', amountCents: 1000 },
      { invoiceId: 'inv-sbx', status: 'posted' },
      [{ action: 'INVOICE_POSTED', entityType: 'invoice', entityId: 'inv-sbx', description: 'Posted' }],
    );
    let afterCommitScheduled = false;
    await db.runTransaction(async tx => {
      const staged = publishCommandOutbox(
        { db: sandboxDb, afterCommit: () => { afterCommitScheduled = true; } },
        tx as unknown as Parameters<typeof publishCommandOutbox>[1],
        events,
      );
      assert.deepEqual(staged, []);
    });
    assert.equal(afterCommitScheduled, false);
    assert.equal(db.entries('outboxEvents').length, 0);

    const presenceEvents = deriveCommandDomainEvents(
      { ...testInvoicePostCommand, name: 'presence.beat' },
      { db: db as unknown as Firestore, workspaceId, actor: owner.uid },
      {},
      {},
      [{ action: 'BEAT', entityType: 'presence', entityId: owner.uid, description: 'Beat' }],
    );
    assert.deepEqual(presenceEvents, []);
  });

  test('subscriber checkpointing isolates failures, backs off deterministically, dead-letters, and replays', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;
    const bus = new DomainEventBus();

    let subACalls = 0;
    let subBCalls = 0;
    let subBShouldFail = true;

    bus.subscribe('invoice.posted', 'analytics.projection', () => {
      subACalls++;
    });
    bus.subscribe('invoice.posted', 'partner.sync', () => {
      subBCalls++;
      if (subBShouldFail) {
        throw new Error('Upstream unavailable for user alice@example.com');
      }
    });

    let currentNow = new Date('2026-11-29T12:00:00.000Z');
    const envelope = {
      id: 'evt_isolated_1',
      type: 'invoice.posted' as const,
      version: 1 as const,
      workspaceId,
      actorUid: owner.uid,
      commandName: 'invoice.post',
      entityType: 'invoice',
      entityId: 'inv-500',
      occurredAt: currentNow.toISOString(),
      payload: { amountCents: 9900 },
    };

    await db.runTransaction(async tx => {
      stageDomainEventsInTx(asFirestore, tx as unknown as Parameters<typeof stageDomainEventsInTx>[1], [envelope], {
        maxAttempts: 2,
        now: currentNow,
      });
    });

    // Attempt 1: subA succeeds, subB fails -> status='retry', completedSubscribers=['analytics.projection'], PII scrubbed
    const first = await dispatchOutboxEventById(asFirestore, envelope.id, { bus, now: () => currentNow });
    assert.equal(first, 'retry');
    assert.equal(subACalls, 1);
    assert.equal(subBCalls, 1);

    const afterFirst = db.read(`outboxEvents/${envelope.id}`) as unknown as OutboxEventRecord;
    assert.equal(afterFirst.status, 'retry');
    assert.deepEqual(afterFirst.completedSubscribers, ['analytics.projection']);
    assert.equal(afterFirst.nextAttemptAt, computeNextRetryAt(1, currentNow));
    assert.doesNotMatch(afterFirst.lastError ?? '', /alice@example\.com/, 'PII is scrubbed from outbox error logs');

    // Before backoff expires, sweep skips the event.
    currentNow = new Date('2026-11-29T12:00:10.000Z');
    const earlySweep = await sweepPendingOutboxEvents(asFirestore, { bus, now: () => currentNow });
    assert.equal(earlySweep.scanned, 0);
    assert.equal(subBCalls, 1);

    // Attempt 2 (maxAttempts=2) still failing -> transitions to dead_letter without re-running subA!
    currentNow = new Date('2026-11-29T12:00:31.000Z');
    const secondSweep = await sweepPendingOutboxEvents(asFirestore, { bus, now: () => currentNow });
    assert.equal(secondSweep.deadLettered, 1);
    assert.equal(subACalls, 1, 'already-completed subscriber is not re-invoked on retry');
    assert.equal(subBCalls, 2);

    const deadLettered = db.read(`outboxEvents/${envelope.id}`) as unknown as OutboxEventRecord;
    assert.equal(deadLettered.status, 'dead_letter');
    assert.ok(deadLettered.deadLetteredAt);

    // Operator fixes partner.sync and replays dead_letter event -> delivers cleanly, still calling subA only once total.
    subBShouldFail = false;
    currentNow = new Date('2026-11-29T12:05:00.000Z');
    await replayDeadLetterOutboxEvent(asFirestore, workspaceId, envelope.id, () => currentNow);
    const replaySweep = await sweepPendingOutboxEvents(asFirestore, { bus, now: () => currentNow });
    assert.equal(replaySweep.delivered, 1);
    assert.equal(subACalls, 1);
    assert.equal(subBCalls, 3);
  });

  test('stale processing leases older than 5 minutes are reclaimed by the sweeper', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;
    const bus = new DomainEventBus();
    let handled = 0;
    bus.subscribe('*', 'noop', () => { handled++; });

    const stuckStart = new Date('2026-11-29T10:00:00.000Z');
    db.seed('outboxEvents/evt_stuck', {
      id: 'evt_stuck',
      workspaceId,
      type: 'journal.posted',
      status: 'processing',
      attempts: 1,
      maxAttempts: 5,
      nextAttemptAt: stuckStart.toISOString(),
      processingStartedAt: stuckStart.toISOString(),
      completedSubscribers: [],
      lastError: null,
      createdAt: stuckStart.toISOString(),
      updatedAt: stuckStart.toISOString(),
      envelope: {
        id: 'evt_stuck',
        type: 'journal.posted',
        version: 1,
        workspaceId,
        actorUid: owner.uid,
        commandName: 'journal.post',
        entityType: 'transaction',
        entityId: 'tx-1',
        occurredAt: stuckStart.toISOString(),
        payload: {},
      },
    });

    // Fresh lease (2 minutes later) is not stolen
    const freshSweep = await sweepPendingOutboxEvents(asFirestore, {
      bus,
      now: () => new Date('2026-11-29T10:02:00.000Z'),
    });
    assert.equal(freshSweep.scanned, 0);

    // Stale lease (6 minutes later) is reclaimed and delivered
    const staleSweep = await sweepPendingOutboxEvents(asFirestore, {
      bus,
      now: () => new Date('2026-11-29T10:06:00.000Z'),
    });
    assert.equal(staleSweep.delivered, 1);
    assert.equal(handled, 1);
  });
});

describe('Signed outbound webhooks & SSRF guards (#1073 EVT-1)', () => {
  test('HMAC-SHA256 signatures verify in constant time and reject tampering or replay-window drift', () => {
    const secret = 'whsec_test_secret_1234567890abcdef';
    const body = JSON.stringify({ id: 'evt_1', type: 'payment.received', amountCents: 4200 });
    const ts = 1_795_000_000;
    const header = signWebhookPayload(secret, ts, body);

    assert.equal(verifyWebhookSignature(secret, header, body, { nowSec: ts + 60 }), true);
    assert.equal(verifyWebhookSignature(secret, header, `${body} `, { nowSec: ts + 60 }), false, 'tampered body rejected');
    assert.equal(verifyWebhookSignature('whsec_wrong', header, body, { nowSec: ts + 60 }), false, 'wrong secret rejected');
    assert.equal(verifyWebhookSignature(secret, header, body, { nowSec: ts + 600, toleranceSec: 300 }), false, 'stale timestamp rejected');
  });

  test('webhook subscription creation enforces HTTPS + SSRF target checks and encrypts secrets at rest', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;

    await assert.rejects(
      () => createWebhookSubscription(asFirestore, {
        workspaceId,
        actorUid: owner.uid,
        url: 'http://hooks.example.com/ledgerflow',
        events: ['invoice.posted'],
      }, { resolver: publicResolver }),
      /HTTPS/,
    );

    await assert.rejects(
      () => createWebhookSubscription(asFirestore, {
        workspaceId,
        actorUid: owner.uid,
        url: 'https://localhost.example.com/hook',
        events: ['invoice.posted'],
      }, { resolver: loopbackResolver }),
      /SSRF Prevention.*forbidden IP 127\.0\.0\.1/,
    );

    await assert.rejects(
      () => createWebhookSubscription(asFirestore, {
        workspaceId,
        actorUid: owner.uid,
        url: 'https://metadata.example.com/latest',
        events: ['*'],
      }, { resolver: metadataResolver }),
      /SSRF Prevention.*forbidden IP 169\.254\.169\.254/,
    );

    const created = await createWebhookSubscription(asFirestore, {
      workspaceId,
      actorUid: owner.uid,
      url: 'https://hooks.partner.example/ledgerflow',
      description: 'ERP invoice sync',
      events: ['invoice.posted', 'payment.received'],
    }, { resolver: publicResolver });

    assert.match(created.signingSecret, /^whsec_[0-9a-f]{48}$/);
    assert.equal(created.subscription.secretLastFour, created.signingSecret.slice(-4));
    assert.equal('signingSecretEncrypted' in created.subscription, false);

    // Raw DB row stores AES-256-GCM ciphertext (`enc:...`), never plaintext signingSecret.
    const rawStored = db.read(`webhookSubscriptions/${created.subscription.id}`) as Record<string, unknown>;
    assert.match(String(rawStored.signingSecretEncrypted), /^enc:/);
    assert.equal(String(rawStored.signingSecretEncrypted).includes(created.signingSecret), false);

    // Secret rotation and listing preserve redaction.
    const rotated = await rotateWebhookSecret(asFirestore, workspaceId, created.subscription.id);
    assert.notEqual(rotated.signingSecret, created.signingSecret);
    const listed = await listWebhookSubscriptions(asFirestore, workspaceId);
    assert.equal(listed.length, 1);
    assert.equal('signingSecretEncrypted' in listed[0], false);

    await revokeWebhookSubscription(asFirestore, workspaceId, created.subscription.id);
    const afterRevoke = await listWebhookSubscriptions(asFirestore, workspaceId);
    assert.equal(afterRevoke[0].enabled, false);
  });

  test('multi-subscription fanout signs headers and deduplicates already-succeeded endpoints across retries', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;
    const fixedNow = new Date('2026-11-29T15:00:00.000Z');

    const subA = await createWebhookSubscription(asFirestore, {
      workspaceId,
      actorUid: owner.uid,
      url: 'https://erp-a.example.com/webhooks',
      events: ['invoice.posted'],
    }, { resolver: publicResolver, now: () => fixedNow });

    const subB = await createWebhookSubscription(asFirestore, {
      workspaceId,
      actorUid: owner.uid,
      url: 'https://erp-b.example.com/webhooks',
      events: ['*'],
    }, { resolver: publicResolver, now: () => fixedNow });

    const callsByUrl = new Map<string, Array<{ headers: Record<string, string>; body: string }>>();
    let subBFailOnce = true;

    const fakeFetch = async (url: string, options: { headers?: HeadersInit; body?: BodyInit | null }) => {
      const headers = Object.fromEntries(new Headers(options.headers).entries());
      const body = String(options.body ?? '');
      const list = callsByUrl.get(url) ?? [];
      list.push({ headers, body });
      callsByUrl.set(url, list);

      if (url.includes('erp-b') && subBFailOnce) {
        subBFailOnce = false;
        return new Response('upstream gateway timeout for bob@example.com', { status: 503 });
      }
      return new Response('{"received":true}', { status: 200 });
    };

    const envelope = {
      id: 'evt_fanout_1',
      type: 'invoice.posted' as const,
      version: 1 as const,
      workspaceId,
      actorUid: owner.uid,
      commandName: 'invoice.post',
      entityType: 'invoice',
      entityId: 'inv-900',
      occurredAt: fixedNow.toISOString(),
      payload: { amountCents: 150000 },
    };

    // First pass: subA returns 200, subB returns 503 -> throws so outbox schedules a retry.
    await assert.rejects(
      () => deliverDomainEventToWebhooks(asFirestore, envelope, {
        fetchImpl: fakeFetch,
        resolver: publicResolver,
        now: () => fixedNow,
      }),
      /HTTP 503/,
    );
    assert.equal(callsByUrl.get('https://erp-a.example.com/webhooks')?.length, 1);
    assert.equal(callsByUrl.get('https://erp-b.example.com/webhooks')?.length, 1);

    // Second pass (retry): subA is already marked succeeded and is NOT called again; subB succeeds!
    const retryResult = await deliverDomainEventToWebhooks(asFirestore, envelope, {
      fetchImpl: fakeFetch,
      resolver: publicResolver,
      now: () => fixedNow,
    });
    assert.deepEqual(retryResult, { attempted: 1, succeeded: 1, failed: 0 });
    assert.equal(callsByUrl.get('https://erp-a.example.com/webhooks')?.length, 1, 'subA was not called a second time');
    assert.equal(callsByUrl.get('https://erp-b.example.com/webhooks')?.length, 2, 'subB was retried and succeeded');

    // Verify signed headers received by subA & subB with their respective secrets!
    const callA = callsByUrl.get('https://erp-a.example.com/webhooks')![0];
    assert.equal(callA.headers['x-ledgerflow-event'], 'invoice.posted');
    assert.equal(
      verifyWebhookSignature(subA.signingSecret, callA.headers['x-ledgerflow-signature'], callA.body, {
        nowSec: Math.floor(fixedNow.getTime() / 1000),
      }),
      true,
    );

    const callB = callsByUrl.get('https://erp-b.example.com/webhooks')![1];
    assert.equal(
      verifyWebhookSignature(subB.signingSecret, callB.headers['x-ledgerflow-signature'], callB.body, {
        nowSec: Math.floor(fixedNow.getTime() / 1000),
      }),
      true,
    );

    const deliveries = await listWebhookDeliveries(asFirestore, workspaceId);
    assert.equal(deliveries.length, 2);
    assert.ok(deliveries.every(d => d.status === 'succeeded'));
  });

  test('maps real registered lifecycle commands (reconciliations.complete, period.yearclose, journal.create, document.post, payment.receive, contact.delete)', () => {
    const db = new MemoryDb() as unknown as Firestore;
    const ctx = { db, workspaceId, actor: owner.uid };

    const reconEvents = deriveCommandDomainEvents(
      completeReconciliationCommand as unknown as AnyCommandDefinition,
      ctx,
      { accountId: 'acc_bank', statementDate: '2026-10-31', statementBalanceCents: 10000, reconciledTransactionIds: ['tx_1'] },
      { reconciliationId: 'rec_1', completedAt: '2026-11-01T00:00:00Z', reconciledCount: 1 },
      [{ action: 'RECONCILIATION_COMPLETED', entityType: 'reconciliation', entityId: 'rec_1', description: 'Completed' }],
    );
    assert.equal(reconEvents[0]?.type, 'reconciliation.completed');

    const yearCloseEvents = deriveCommandDomainEvents(
      periodYearCloseCommand as unknown as AnyCommandDefinition,
      ctx,
      { closingDate: '2025-12-31', lockPeriod: true },
      { workspaceId, yearStart: '2025-01-01', closingDate: '2025-12-31', lockPeriod: true },
      [{ action: 'FISCAL_YEAR_CLOSE', entityType: 'workspace', entityId: workspaceId, description: 'Year closed' }],
    );
    assert.equal(yearCloseEvents[0]?.type, 'fiscal_year.closed');

    const journalEvents = deriveCommandDomainEvents(
      journalCreateCommand as unknown as AnyCommandDefinition,
      ctx,
      { transaction: { id: 'tx_9', date: '2026-11-01', lines: [] } },
      { transaction: { id: 'tx_9', date: '2026-11-01', totalAmountCents: 5000 } },
      [{ action: 'TRANSACTION_CREATED', entityType: 'transaction', entityId: 'tx_9', description: 'Created entry' }],
    );
    assert.equal(journalEvents[0]?.type, 'journal.posted');

    const docPostInvoice = deriveCommandDomainEvents(
      documentPostCommand as unknown as AnyCommandDefinition,
      ctx,
      { collection: 'invoices', docId: 'inv_77', action: 'create' },
      { committed: true, transactions: [] },
      [{ action: 'DOCUMENT_CREATED', entityType: 'invoices', entityId: 'inv_77', description: 'Posted invoice' }],
    );
    assert.equal(docPostInvoice[0]?.type, 'invoice.posted');

    const docDeleteBill = deriveCommandDomainEvents(
      documentPostCommand as unknown as AnyCommandDefinition,
      ctx,
      { collection: 'bills', docId: 'bill_77', action: 'delete' },
      { committed: true, transactions: [] },
      [],
    );
    assert.equal(docDeleteBill[0]?.type, 'bill.deleted');

    const vendorPayment = deriveCommandDomainEvents(
      paymentReceiveCommand as unknown as AnyCommandDefinition,
      ctx,
      {},
      { paymentId: 'pay_1', payment: { direction: 'made', amountCents: 4000 } },
      [{ action: 'PAYMENT_MADE', entityType: 'payment', entityId: 'pay_1', description: 'Paid vendor' }],
    );
    assert.equal(vendorPayment[0]?.type, 'payment.made');

    const deletedVendor = deriveCommandDomainEvents(
      contactDeleteCommand as unknown as AnyCommandDefinition,
      ctx,
      { side: 'vendor', id: 'ven_9' },
      {},
      [],
    );
    assert.equal(deletedVendor[0]?.type, 'vendor.deleted');

    const dryCheckContact = deriveCommandDomainEvents(
      contactDeleteCommand as unknown as AnyCommandDefinition,
      ctx,
      { side: 'vendor', id: 'ven_9', checkOnly: true },
      { deletable: true },
      [],
    );
    assert.deepEqual(dryCheckContact, []);
  });

  test('implicit-idempotency commands allocate distinct event IDs after replay-window expiry so repeated installments deliver twice', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    const asFirestore = db as unknown as Firestore;

    let webhookCalls = 0;
    await createWebhookSubscription(asFirestore, {
      workspaceId,
      actorUid: owner.uid,
      url: 'https://installments.example.com/hook',
      events: ['payment.received'],
    }, { resolver: publicResolver });

    const installmentInput = z.object({ workspaceId: z.string(), amountCents: z.number().int().positive() }).strict();
    let seq = 0;
    const installmentCommand: CommandDefinition<typeof installmentInput, { paymentId: string; payment: { direction: 'received' } }> = {
      name: 'payment.receive',
      input: installmentInput,
      roles: ['owner'],
      implicitIdempotency: true,
      async handler(ctx, tx, input) {
        const paymentId = `pay_${++seq}`;
        tx.set(ctx.db.collection('payments').doc(paymentId), { workspaceId: ctx.workspaceId, amountCents: input.amountCents });
        return { paymentId, payment: { direction: 'received' } };
      },
      async preview() {
        return { title: 'Receive installment', lines: [] };
      },
      audit(_input, result) {
        return { action: 'PAYMENT_RECEIVED', entityType: 'payment', entityId: result.paymentId, description: 'Installment received' };
      },
      inverse: () => null,
      risk: 'normal',
      describe: {
        sentence: 'Record an installment payment.',
        example: { workspaceId, amountCents: 10000 },
        refusals: [{ code: 'INVALID_INPUT', when: 'Invalid amount.', next: 'Fix amount.' }],
      },
    };

    const deps = {
      getDb: () => asFirestore,
      auditWriter: async () => 'audit-ok',
      checkCapacity: async () => {},
      outboxWriter: (ctx: { db: Firestore; afterCommit(cb: () => Promise<void> | void): void }, tx: Parameters<typeof stageDomainEventsInTx>[1], envelopes: Parameters<typeof stageDomainEventsInTx>[2]) => {
        const ids = stageDomainEventsInTx(ctx.db, tx, envelopes);
        ctx.afterCommit(async () => {
          for (const id of ids) {
            await dispatchOutboxEventById(ctx.db, id, {
              webhookDeps: {
                resolver: publicResolver,
                fetchImpl: async () => {
                  webhookCalls++;
                  return new Response('ok', { status: 200 });
                },
              },
            });
          }
        });
        return ids;
      },
    };

    const payload = { workspaceId, amountCents: 10000 };

    // 1st installment
    const first = await runRegisteredCommand(fakeRequest(owner, payload), { definition: installmentCommand, workspaceId, input: payload }, deps);
    assert.equal(first.ok, true);
    assert.equal(webhookCalls, 1);

    // Immediate headerless retry within IMPLICIT_REPLAY_WINDOW_MS replays without new event or webhook
    const immediateRetry = await runRegisteredCommand(fakeRequest(owner, payload), { definition: installmentCommand, workspaceId, input: payload }, deps);
    assert.equal(immediateRetry.ok, true);
    if (immediateRetry.ok) assert.equal(immediateRetry.replayed, true);
    assert.equal(webhookCalls, 1);
    assert.equal(db.entries('outboxEvents').length, 1);

    // Expire the stored idempotency record (> 10 minutes old) to simulate a genuine second installment
    const expiredIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    for (const entry of db.entries('idempotencyKeys')) {
      db.seed(`idempotencyKeys/${entry.id}`, {
        ...entry.data,
        createdAt: expiredIso,
        updatedAt: expiredIso,
      });
    }

    const second = await runRegisteredCommand(fakeRequest(owner, payload), { definition: installmentCommand, workspaceId, input: payload }, deps);
    assert.equal(second.ok, true);
    if (second.ok) assert.equal(second.replayed, false);
    assert.equal(db.entries('outboxEvents').length, 2, 'second execution creates a distinct outbox event');
    assert.equal(webhookCalls, 2, 'second execution delivers a second webhook notification');
  });

  test('webhook response-body reader enforces byte limit and deadline and cancels oversized or stalled streams', async () => {
    const db = new MemoryDb();
    const asFirestore = db as unknown as Firestore;
    const fixedNow = new Date('2026-11-29T16:00:00.000Z');

    await createWebhookSubscription(asFirestore, {
      workspaceId,
      actorUid: owner.uid,
      url: 'https://streaming-hook.example.com/events',
      events: ['invoice.posted'],
    }, { resolver: publicResolver, now: () => fixedNow });

    // Case 1: 400 KB streaming response is capped at maxResponseBytes (512 B) and cancelled immediately.
    let oversizedPulls = 0;
    let oversizedCancelled = false;
    const oversizedFetch = async () => {
      const chunk = new Uint8Array(300).fill(65); // 'A'
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          oversizedPulls++;
          if (oversizedPulls > 1000) {
            controller.close();
            return;
          }
          controller.enqueue(chunk);
        },
        cancel() {
          oversizedCancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    };

    await deliverDomainEventToWebhooks(asFirestore, {
      id: 'evt_oversized_body',
      type: 'invoice.posted',
      version: 1,
      workspaceId,
      actorUid: owner.uid,
      commandName: 'invoice.post',
      entityType: 'invoice',
      entityId: 'inv-big',
      occurredAt: fixedNow.toISOString(),
      payload: {},
    }, {
      fetchImpl: oversizedFetch,
      resolver: publicResolver,
      now: () => fixedNow,
      maxResponseBytes: 512,
      bodyTimeoutMs: 500,
    });

    assert.equal(oversizedCancelled, true, 'oversized stream was cancelled once byte cap was reached');
    assert.ok(oversizedPulls <= 4, `expected at most a couple of pulls before cancellation, got ${oversizedPulls}`);

    // Case 2: Slowloris stream that sends headers promptly and hangs forever on body read cancels at bodyTimeoutMs.
    let stalledCancelled = false;
    const stalledFetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('partial-ack'));
        },
        pull() {
          return new Promise<void>(() => {
            // Intentionally never resolves until cancelled.
          });
        },
        cancel() {
          stalledCancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    };

    const startedAt = Date.now();
    const stalledResult = await deliverDomainEventToWebhooks(asFirestore, {
      id: 'evt_stalled_body',
      type: 'invoice.posted',
      version: 1,
      workspaceId,
      actorUid: owner.uid,
      commandName: 'invoice.post',
      entityType: 'invoice',
      entityId: 'inv-slow',
      occurredAt: fixedNow.toISOString(),
      payload: {},
    }, {
      fetchImpl: stalledFetch,
      resolver: publicResolver,
      now: () => fixedNow,
      maxResponseBytes: 2048,
      bodyTimeoutMs: 30,
    });
    const elapsedMs = Date.now() - startedAt;

    assert.deepEqual(stalledResult, { attempted: 1, succeeded: 1, failed: 0 });
    assert.equal(stalledCancelled, true, 'stalled body stream was cancelled at bodyTimeoutMs');
    assert.ok(elapsedMs < 1500, `stalled body read bounded promptly (${elapsedMs}ms)`);
  });
});
