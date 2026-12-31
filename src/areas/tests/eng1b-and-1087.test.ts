process.env.ENCRYPTION_SECRET ||= 'test-ledgerflow-encr-secret-32ch';
process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';

import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as accountingKernel from '../accounting';
import { queryAskCommand, queryCloseCommand, queryReplyCommand } from '../server/commands/clientQueries';
import { integrationRetryExceptionCommand } from '../server/commands/integrations';
import { rmaMoveCommand, rmaRequestCommand } from '../server/commands/returns';
import type { Firestore } from '../server/db/firestore';
import type { DomainEventEnvelope } from '../server/events/domainEvents';
import { registerInternalDomainSubscribers } from '../server/events/internalSubscribers';
import {
  DomainEventBus,
  flushScheduledOutboxDrains,
  publishCommandOutbox,
  sweepPendingOutboxEvents,
} from '../server/events/outboxDispatcher';
import { ingestExternalRecordViaCommand } from '../server/integrations/commandIngestion';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import {
  handleInboundProviderWebhook,
  registerInboundWebhookProcessor,
  signShopifyWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import { quarantineSyncException } from '../server/integrations/syncQuarantine';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

function expandDottedPatch(current: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const expanded: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(patch)) {
    if (!key.includes('.')) {
      expanded[key] = val;
      continue;
    }
    const parts = key.split('.');
    const rootKey = parts[0]!;
    const baseRoot =
      (expanded[rootKey] as Record<string, unknown> | undefined) ??
      (current[rootKey] && typeof current[rootKey] === 'object'
        ? (JSON.parse(JSON.stringify(current[rootKey])) as Record<string, unknown>)
        : {});
    let cursor: Record<string, unknown> = baseRoot;
    for (let i = 1; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const existing = cursor[seg];
      const nextObj =
        existing && typeof existing === 'object' && !Array.isArray(existing)
          ? { ...(existing as Record<string, unknown>) }
          : {};
      cursor[seg] = nextObj;
      cursor = nextObj;
    }
    cursor[parts[parts.length - 1]!] = val;
    expanded[rootKey] = baseRoot;
  }
  return expanded;
}

class Eng1bTestDb extends MemoryDb {
  private readonly knownTables = new Set([
    'integrationConnections',
    'externalEntityLinks',
    'integrationSyncRuns',
    'syncExceptions',
    'integrationInboxEvents',
    'outboxEvents',
    'stockMoves',
    'paymentAllocations',
  ]);

  async tables(): Promise<Set<string>> {
    return new Set(this.knownTables);
  }

  override apply(write: Parameters<MemoryDb['apply']>[0]): void {
    if (write.method === 'update' && write.data && Object.keys(write.data).some(k => k.includes('.'))) {
      const existing = this.read(write.path) ?? {};
      super.apply({ ...write, data: expandDottedPatch(existing, write.data) });
      return;
    }
    super.apply(write);
  }
}

afterEach(async () => {
  await flushScheduledOutboxDrains();
});

describe('#1087: PR #1085 Codex follow-up regression coverage', () => {
  test('Shopify native base64 HMAC verifies raw body and 503 missing-processor leaves inbox reclaimable', async () => {
    const db = new Eng1bTestDb();
    seedWorkspace(db);
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      provider: 'shopify',
      displayName: 'Shopify Store',
      status: 'connected',
      credentials: { webhookSecret: 'shpss_live_secret_123456' },
      actorUid: owner.uid,
    });

    const rawBody = Buffer.from(JSON.stringify({ id: 'ord_991', total_price: '42.00' }), 'utf8');
    const hmac = signShopifyWebhookPayload('shpss_live_secret_123456', rawBody);

    registerInboundWebhookProcessor('shopify', null as unknown as Parameters<typeof registerInboundWebhookProcessor>[1]);
    const now = new Date('2026-11-29T15:00:00.000Z');
    const unready = await handleInboundProviderWebhook({
      db: db as unknown as Firestore,
      provider: 'shopify',
      connectionId: conn.id,
      rawBody,
      headers: {
        'x-shopify-hmac-sha256': hmac,
        'x-shopify-webhook-id': 'wh_991',
        'x-shopify-topic': 'orders/paid',
        'x-shopify-triggered-at': now.toISOString(),
      },
      now: () => now,
    });
    assert.equal(unready.httpStatus, 503);

    let processedCount = 0;
    const unregister = registerInboundWebhookProcessor('shopify', async () => {
      processedCount += 1;
    });
    try {
      const ready = await handleInboundProviderWebhook({
        db: db as unknown as Firestore,
        provider: 'shopify',
        connectionId: conn.id,
        rawBody,
        headers: {
          'x-shopify-hmac-sha256': hmac,
          'x-shopify-webhook-id': 'wh_991',
          'x-shopify-topic': 'orders/paid',
          'x-shopify-triggered-at': now.toISOString(),
        },
        now: () => now,
      });
      assert.equal(ready.httpStatus, 200);
      assert.equal(processedCount, 1);
    } finally {
      unregister();
    }
  });

  test('legacy .update retryTarget replays cleanly against an existing externalEntityLinks row', async () => {
    const db = new Eng1bTestDb();
    seedWorkspace(db);
    const deps = runnerDependencies(db);
    const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
      workspaceId,
      provider: 'xero',
      displayName: 'Xero Org',
      status: 'connected',
      credentials: { accessToken: 'xero_tok_1234' },
      actorUid: owner.uid,
    });

    const first = await ingestExternalRecordViaCommand({
      db: db as unknown as Firestore,
      workspaceId,
      provider: 'xero',
      connectionId: conn.id,
      entityType: 'customer',
      externalId: 'xero_cust_77',
      actorUser: owner,
      commandName: 'customer.create',
      input: { customer: { name: 'Initial Name', email: 'initial@example.com' } },
      runnerDependencies: deps,
    });
    assert.equal(first.status, 'imported');
    if (first.status !== 'imported') throw new Error('Expected imported status');

    const exc = await quarantineSyncException(db as unknown as Firestore, {
      workspaceId,
      connectionId: conn.id,
      provider: 'xero',
      entityType: 'customer',
      externalId: 'xero_cust_77',
      reasonCode: 'VALIDATION_REFUSED',
      message: 'Temporary validation error',
      retryTarget: {
        commandName: 'customer.update',
        input: { data: { name: 'Updated Via Legacy Retry' } },
        externalVersion: 'v2',
      },
    });

    const retried = await runRegisteredCommand(
      fakeRequest(owner, { id: exc.id }),
      {
        definition: integrationRetryExceptionCommand,
        workspaceId,
        input: { id: exc.id },
      },
      deps,
    );
    assert.equal(retried.ok, true);
    if (retried.ok) {
      const retriedData = retried.data as { exception: { status: string } };
      assert.equal(retriedData.exception.status, 'resolved');
    }
    const updatedCustomer = (await db.collection('customers').doc(first.internalId).get()).data();
    assert.equal(updatedCustomer?.name, 'Updated Via Legacy Retry');
  });

  test('publishCommandOutbox pre-claimed lease blocks overlapping sweepPendingOutboxEvents duplicate delivery', async () => {
    const db = new Eng1bTestDb();
    seedWorkspace(db);
    const afterCommitFns: Array<() => Promise<unknown>> = [];
    const envelope: DomainEventEnvelope = {
      id: 'evt_lease_race_1',
      type: 'invoice.created',
      workspaceId,
      entityType: 'invoice',
      entityId: 'inv_1',
      commandName: 'invoice.create',
      occurredAt: '2026-11-29T12:00:00.000Z',
      actorUid: owner.uid,
      idempotencyKey: 'op_lease_1',
      version: 1,
      payload: { totalAmountCents: 5000 },
    };

    await db.runTransaction(async tx => {
      publishCommandOutbox(
        {
          db: db as unknown as Firestore,
          afterCommit(cb) {
            afterCommitFns.push(async () => cb());
          },
        },
        tx as unknown as Parameters<typeof publishCommandOutbox>[1],
        [envelope],
      );
    });

    const swept = await sweepPendingOutboxEvents(db as unknown as Firestore, {
      now: () => new Date('2026-11-29T12:00:01.000Z'),
    });
    assert.equal(swept.scanned, 0);
    assert.equal(swept.delivered, 0);

    for (const fn of afterCommitFns) await fn();
    await flushScheduledOutboxDrains();

    const stored = (await db.collection('outboxEvents').doc('evt_lease_race_1').get()).data();
    assert.equal(stored?.status, 'delivered');

    const bus = new DomainEventBus();
    const seenTypes: string[] = [];
    registerInternalDomainSubscribers(bus);
    bus.subscribe(['invoice.created', 'invoice.updated'], 'test_multi', async ev => {
      seenTypes.push(ev.type);
    });
    await bus.emit(envelope, { db: db as unknown as Firestore });
    assert.deepEqual(seenTypes, ['invoice.created']);
  });
});

describe('#1073 §7 (ENG-1b): Single-Transaction Command Composition & Pure Accounting Kernel Barrels', () => {
  test('rma.request/rma.move and query.ask/reply/close execute inside commandExecutor single transaction', async () => {
    const db = new Eng1bTestDb();
    seedWorkspace(db);
    await db.collection('customers').doc('cust_rma_1').set({
      workspaceId,
      name: 'Buyer Co',
      metadata: {},
    });
    await db.collection('invoices').doc('inv_rma_1').set({
      workspaceId,
      customerId: 'cust_rma_1',
      number: 'INV-700',
      status: 'sent',
      items: [{ id: 'line_1', itemId: 'item_1', description: 'Widget', quantity: 5 }],
    });
    await db.collection('transactions').doc('tx_q_1').set({
      workspaceId,
      date: '2026-11-25',
      description: 'Wire transfer',
      totalAmountCents: 45000,
      currency: 'USD',
    });

    const deps = runnerDependencies(db);
    let txCount = 0;
    const origRunTx = db.runTransaction.bind(db);
    db.runTransaction = (async fn => {
      txCount += 1;
      return origRunTx(fn);
    }) as typeof db.runTransaction;

    const rmaReqInput = {
      customerId: 'cust_rma_1',
      invoiceId: 'inv_rma_1',
      reason: 'Defective unit',
      lines: [{ invoiceLineId: 'line_1', quantity: 1 }],
      requestKey: 'rma_req_key_001',
    };
    const rmaCreated = await runRegisteredCommand(
      fakeRequest(owner, rmaReqInput),
      {
        definition: rmaRequestCommand,
        workspaceId,
        input: rmaReqInput,
      },
      deps,
    );
    assert.equal(rmaCreated.ok, true);
    if (!rmaCreated.ok) throw new Error('Expected RMA request ok');
    assert.equal(txCount, 1);
    const rmaId = ((rmaCreated.data as { record: { id: string } }).record).id;

    const accountant = {
      uid: 'u-acct',
      email: 'acct@example.com',
      aal: 'aal2' as const,
      auth_time: Math.floor(Date.now() / 1000),
    };
    const wsSnap = await db.collection('workspaces').doc(workspaceId).get();
    await db.collection('workspaces').doc(workspaceId).set({
      ...wsSnap.data(),
      members: [owner.uid, accountant.uid],
      roles: { [owner.uid]: 'owner', [accountant.uid]: 'accountant' },
    });
    txCount = 0;
    const rmaMoveIn = {
      customerId: 'cust_rma_1',
      rmaId,
      action: 'approve' as const,
      expectedStatus: 'requested' as const,
      requestKey: 'rma_move_key_001',
    };
    const rmaMoved = await runRegisteredCommand(
      fakeRequest(accountant, rmaMoveIn),
      {
        definition: rmaMoveCommand,
        workspaceId,
        input: rmaMoveIn,
      },
      deps,
    );
    assert.equal(rmaMoved.ok, true);
    assert.equal(txCount, 1);

    txCount = 0;
    const askIn = { transactionId: 'tx_q_1', question: 'Which vendor sent this wire?' };
    const asked = await runRegisteredCommand(
      fakeRequest(owner, askIn),
      {
        definition: queryAskCommand,
        workspaceId,
        input: askIn,
      },
      deps,
    );
    assert.equal(asked.ok, true);
    if (!asked.ok) throw new Error('Expected query ask ok');
    assert.equal(txCount, 1);
    const queryId = ((asked.data as { query: { id: string } }).query).id;
    assert.ok(queryId.startsWith('cq_'));

    txCount = 0;
    const replyIn = { queryId, text: 'Confirmed: Acme International.' };
    const replied = await runRegisteredCommand(
      fakeRequest(accountant, replyIn),
      {
        definition: queryReplyCommand,
        workspaceId,
        input: replyIn,
      },
      deps,
    );
    assert.equal(replied.ok, true);
    assert.equal(txCount, 1);

    txCount = 0;
    const closeIn = { queryId };
    const closed = await runRegisteredCommand(
      fakeRequest(owner, closeIn),
      {
        definition: queryCloseCommand,
        workspaceId,
        input: closeIn,
      },
      deps,
    );
    assert.equal(closed.ok, true);
    assert.equal(txCount, 1);

    assert.equal(accountingKernel.money.currencyDigits('KWD'), 3);
    assert.equal(accountingKernel.money.currencyDigits('JPY'), 0);
    assert.equal(typeof accountingKernel.posting.findPostingMismatches, 'function');
  });
});
