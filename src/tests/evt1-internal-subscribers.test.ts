import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Firestore } from '../server/db/firestore';
import type { DomainEventEnvelope } from '../server/events/domainEvents';
import {
  clearWorkspaceEventWatermarks,
  INTERNAL_APPROVAL_SUBSCRIBER_ID,
  INTERNAL_PAYMENT_SUBSCRIBER_ID,
  INTERNAL_WATERMARK_SUBSCRIBER_ID,
  recordDomainEventEffectIntents,
  recordWorkspaceEventWatermark,
  runImmediateInternalSubscribers,
} from '../server/events/internalSubscribers';
import {
  domainEventBus,
  flushScheduledOutboxDrains,
  stageDomainEventsInTx,
  sweepPendingOutboxEvents,
} from '../server/events/outboxDispatcher';
import {
  invalidateWorkspaceReportCache,
  rememberReport,
  reportCacheSize,
} from '../server/routes/reportRoutes';
import { emailRemittance, thankForPayment } from '../server/services/documentEmailService';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { captureEffects } from '../server/services/sandboxEffects';
import { MemoryDb, workspaceId } from './helpers/commandTestUtils';

afterEach(async () => {
  setMailTransportForTests(null);
  clearWorkspaceEventWatermarks();
  invalidateWorkspaceReportCache(workspaceId);
  invalidateWorkspaceReportCache('ws-other');
  await flushScheduledOutboxDrains();
});

describe('#1073 §2 (EVT-1): Decoupled internal domain-event subscribers', () => {
  test('core money/posting services and commands do not directly import afterPaymentRecorded or notifyApproval', () => {
    const decoupledTargets = [
      'src/server/services/ledgerBulkCommit.ts',
      'src/server/commands/payments.ts',
      'src/areas/banking/commands/reconciliations.ts',
      'src/areas/banking/server/bankLineService.ts',
      'src/server/services/onlinePaymentService.ts',
    ];
    for (const rel of decoupledTargets) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.equal(src.includes('afterPaymentRecorded'), false, `${rel} must not call afterPaymentRecorded directly`);
      assert.equal(src.includes('notifyApproval'), false, `${rel} must not call notifyApproval directly`);
    }
    assert.equal(domainEventBus.hasCustomSubscribers(), false, 'built-in internal subscribers do not count as custom');
  });

  test('internal.report_cache_watermark evicts cached server reports for the mutated workspace only', () => {
    const baseSize = reportCacheSize();
    rememberReport('key-ws-target-pl', { netIncome: 1000 }, Date.now(), workspaceId);
    rememberReport('key-ws-target-bs', { assets: 5000 }, Date.now(), workspaceId);
    rememberReport('key-ws-other-pl', { netIncome: 9000 }, Date.now(), 'ws-other');
    assert.equal(reportCacheSize(), baseSize + 3);

    recordWorkspaceEventWatermark({
      id: 'evt_cache_1',
      type: 'journal.posted',
      version: 1,
      workspaceId,
      actorUid: 'u-owner',
      commandName: 'journal.create',
      entityType: 'transaction',
      entityId: 'tx-1',
      occurredAt: '2026-11-29T12:00:00.000Z',
      payload: {},
    });

    assert.equal(reportCacheSize(), baseSize + 1, 'evicted both cached reports for mutated workspace');
    assert.equal(invalidateWorkspaceReportCache('ws-other'), 1, 'other workspace cache remained intact');
  });

  test('internal.approval_notifications dispatches invoice approval notices post-commit and via outbox sweep idempotently', async () => {
    const db = new MemoryDb();
    await db.collection('workspaces').doc(workspaceId).set({
      uid: 'u-owner',
      name: 'Acme Books',
      currency: 'USD',
      members: ['u-owner', 'u-acct', 'u-book'],
      roles: { 'u-owner': 'owner', 'u-acct': 'accountant', 'u-book': 'bookkeeper' },
    });
    await db.collection('invoices').doc('inv-500').set({
      id: 'inv-500',
      workspaceId,
      number: 'INV-500',
      customerName: 'Northwind',
      amountCents: 250_000,
      currency: 'USD',
      status: 'draft',
      approval: {
        state: 'awaiting',
        thresholdCents: 100_000,
        requestedAt: '2026-11-29T12:05:00.000Z',
        requestedBy: 'u-book',
      },
    });

    const envelope: DomainEventEnvelope = {
      id: 'evt_approval_500',
      type: 'invoice.posted',
      version: 1,
      workspaceId,
      actorUid: 'u-book',
      commandName: 'document.post',
      entityType: 'invoices',
      entityId: 'inv-500',
      occurredAt: '2026-11-29T12:05:00.000Z',
      payload: {
        action: 'update',
        approvalNotice: { invoiceId: 'inv-500', event: 'requested' },
      },
    };

    await db.runTransaction(async (tx) => {
      stageDomainEventsInTx(db as unknown as Firestore, tx as never, [envelope]);
    });

    // Simulate a transient PostgreSQL/Firestore notification write failure: the approval handler
    // must reject so the outbox remains retryable rather than marking this event delivered.
    const originalCollection = db.collection.bind(db);
    let failNotificationWrite = true;
    (db as unknown as { collection: (name: string) => unknown }).collection = ((name: string) => {
      const col = originalCollection(name);
      if (name !== 'notifications') return col;
      return {
        doc: (id: string) => {
          const ref = col.doc(id);
          return {
            create: async (data: Record<string, unknown>) => {
              if (failNotificationWrite) { failNotificationWrite = false; throw new Error('temporary notification write failure'); }
              return ref.create(data);
            },
          };
        },
      };
    }) as never;
    const failedSweep = await sweepPendingOutboxEvents(db as unknown as Firestore);
    assert.equal(failedSweep.retried, 1);
    const retryRow = (await db.collection('outboxEvents').doc('evt_approval_500').get()).data();
    assert.equal(retryRow?.status, 'retry');

    // Retry after the backoff, now with the transient write failure cleared.
    const sweep = await sweepPendingOutboxEvents(db as unknown as Firestore, {
      now: () => new Date(new Date(String(retryRow?.nextAttemptAt)).getTime() + 1),
    });
    assert.equal(sweep.delivered, 1);

    const notices = db.entries('notifications');
    assert.deepEqual(
      notices.map(n => String(n.data.uid)).sort((a, b) => a.localeCompare(b)),
      ['u-acct', 'u-owner'],
      'owner and accountant notified via internal.approval_notifications subscriber',
    );
    const outboxRow = (await db.collection('outboxEvents').doc('evt_approval_500').get()).data();
    const completed = Array.isArray(outboxRow?.completedSubscribers) ? outboxRow.completedSubscribers : [];
    assert.ok(completed.includes(INTERNAL_APPROVAL_SUBSCRIBER_ID));
    assert.ok(completed.includes(INTERNAL_WATERMARK_SUBSCRIBER_ID));
  });

  test('journal.bulk approval notices are dispatched by the journal.posted approval subscriber', async () => {
    const db = new MemoryDb();
    await db.collection('workspaces').doc(workspaceId).set({
      uid: 'u-owner', name: 'Bulk Books', currency: 'USD', members: ['u-owner', 'u-acct'],
      roles: { 'u-owner': 'owner', 'u-acct': 'accountant' },
    });
    await db.collection('invoices').doc('inv-bulk').set({ workspaceId, number: 'INV-BULK', customerName: 'Northwind', currency: 'USD', amountCents: 150_000 });
    const envelope: DomainEventEnvelope = {
      id: 'evt_journal_bulk_approval', type: 'journal.posted', version: 1, workspaceId,
      actorUid: 'u-book', commandName: 'journal.bulk', entityType: 'journal', entityId: 'bulk-1',
      occurredAt: '2026-11-29T12:05:00.000Z',
      payload: { action: 'bulk', approvalNotice: { invoiceId: 'inv-bulk', event: 'requested' } },
    };
    await db.runTransaction(async tx => { stageDomainEventsInTx(db as unknown as Firestore, tx as never, [envelope]); });
    const result = await sweepPendingOutboxEvents(db as unknown as Firestore);
    assert.equal(result.delivered, 1);
    assert.deepEqual(db.entries('notifications').map(row => row.data.uid).sort(), ['u-acct', 'u-owner']);
  });

  test('internal.payment_side_effects returns remittance status, deduplicates receipt & remittance emails per paymentId, and preserves SBX-1 draft intents', async () => {
    const sentMail: MailMessage[] = [];
    setMailTransportForTests(async (msg) => {
      sentMail.push(msg);
      return { delivered: true, provider: 'test', messageId: `msg_${sentMail.length}` };
    });

    const db = new MemoryDb();
    const wsData = {
      uid: 'u-owner',
      name: 'Studio Co',
      currency: 'USD',
      members: ['u-owner', 'u-book'],
      roles: { 'u-owner': 'owner', 'u-book': 'bookkeeper' },
      reminderSettings: { enabled: false, daysAfterDue: [3], thankYou: true },
    };
    await db.collection('workspaces').doc(workspaceId).set(wsData);
    await db.collection('customers').doc('cust-1').set({ workspaceId, name: 'Client A', email: 'ap@clienta.test' });
    await db.collection('vendors').doc('vend-1').set({ workspaceId, name: 'Vendor B', email: 'billing@vendorb.test' });
    await db.collection('invoices').doc('inv-1').set({
      workspaceId,
      customerId: 'cust-1',
      customerName: 'Client A',
      number: 'INV-101',
      amountCents: 10_000,
      amountPaidCents: 10_000,
      status: 'paid',
      currency: 'USD',
    });
    await db.collection('bills').doc('bill-1').set({
      workspaceId,
      vendorId: 'vend-1',
      vendorName: 'Vendor B',
      number: 'BILL-202',
      amountCents: 6_000,
      status: 'paid',
      currency: 'USD',
    });

    const custPayment = {
      id: 'pay-cust-1',
      workspaceId,
      direction: 'received',
      contactId: 'cust-1',
      contactName: 'Client A',
      amountCents: 10_000,
      currency: 'USD',
      date: '2026-11-29',
      allocations: [{ documentId: 'inv-1', documentType: 'invoice', amountCents: 10_000 }],
    };
    const vendPayment = {
      id: 'pay-vend-1',
      workspaceId,
      direction: 'made',
      contactId: 'vend-1',
      contactName: 'Vendor B',
      amountCents: 6_000,
      currency: 'USD',
      date: '2026-11-29',
      allocations: [{ documentId: 'bill-1', documentType: 'bill', amountCents: 6_000 }],
    };
    await db.collection('payments').doc(custPayment.id).set(custPayment);
    await db.collection('payments').doc(vendPayment.id).set(vendPayment);

    const receivedEnv: DomainEventEnvelope = {
      id: 'evt_pay_in_1',
      type: 'payment.received',
      version: 1,
      workspaceId,
      actorUid: 'u-owner',
      commandName: 'payment.receive',
      entityType: 'payment',
      entityId: custPayment.id,
      occurredAt: '2026-11-29T12:10:00.000Z',
      payload: { paymentId: custPayment.id },
    };
    const madeEnv: DomainEventEnvelope = {
      id: 'evt_pay_out_1',
      type: 'payment.made',
      version: 1,
      workspaceId,
      actorUid: 'u-owner',
      commandName: 'payment.receive',
      entityType: 'payment',
      entityId: vendPayment.id,
      occurredAt: '2026-11-29T12:11:00.000Z',
      payload: { paymentId: vendPayment.id, sendRemittance: true },
    };

    const immediate = await runImmediateInternalSubscribers(db as unknown as Firestore, [receivedEnv, madeEnv]);
    assert.deepEqual(immediate.fields, { remittance: 'sent' });
    assert.deepEqual(immediate.preCompletedByEvent.get('evt_pay_in_1'), [
      INTERNAL_WATERMARK_SUBSCRIBER_ID,
      INTERNAL_PAYMENT_SUBSCRIBER_ID,
    ]);
    assert.equal(sentMail.length, 2, 'sent 1 customer receipt + 1 vendor remittance');

    // Re-running thankForPayment & emailRemittance for the same paymentId is a safe idempotent no-op:
    const retryReceipt = await thankForPayment(db as unknown as Firestore, custPayment);
    assert.deepEqual(retryReceipt, [{ invoiceId: 'inv-1', result: 'already sent' }]);
    const retryRemittance = await emailRemittance(db as unknown as Firestore, vendPayment);
    assert.equal(retryRemittance, 'sent');
    assert.equal(sentMail.length, 2, 'zero duplicate emails sent on retry');

    // Verify SBX-1 sandbox draft intent recording preserves exact EffectIntent metadata:
    const sandboxDb = Object.assign(new MemoryDb(), { sandboxId: 'sbx-preview-1' }) as unknown as Firestore;
    const captured = await captureEffects(sandboxDb, async () => {
      recordDomainEventEffectIntents(
        sandboxDb,
        wsData,
        [receivedEnv],
        { sendRemittance: false },
        { payment: custPayment, paymentId: custPayment.id },
      );
      return 'ok';
    });
    assert.deepEqual(captured.intents, [
      { kind: 'notification', action: 'payment.received', target: 'pay-cust-1' },
      { kind: 'email', action: 'payment-receipt', target: 'inv-1' },
    ]);
  });

  test('DomainEventBus retains all registered patterns per subscriber ID for invoice.* and payment.* recovery sweeps', async () => {
    const { domainEventBus } = await import('../server/events/outboxDispatcher');
    for (const evtType of ['invoice.created', 'invoice.updated', 'invoice.posted', 'journal.posted'] as const) {
      assert.ok(
        domainEventBus.matchingSubscribers(evtType).some(s => s.id === INTERNAL_APPROVAL_SUBSCRIBER_ID),
        `expected ${INTERNAL_APPROVAL_SUBSCRIBER_ID} to match ${evtType}`,
      );
    }
    for (const evtType of ['payment.received', 'payment.made'] as const) {
      assert.ok(
        domainEventBus.matchingSubscribers(evtType).some(s => s.id === INTERNAL_PAYMENT_SUBSCRIBER_ID),
        `expected ${INTERNAL_PAYMENT_SUBSCRIBER_ID} to match ${evtType}`,
      );
    }
  });

  test('publishCommandOutbox pre-claims the outbox lease in tx so overlapping sweepPendingOutboxEvents cannot duplicate receipt emails', async () => {
    const { publishCommandOutbox } = await import('../server/events/outboxDispatcher');
    const db = new MemoryDb();
    await db.collection('workspaces').doc(workspaceId).set({
      uid: 'u-owner',
      name: 'Prelease Studio',
      currency: 'USD',
      members: ['u-owner'],
      roles: { 'u-owner': 'owner' },
      reminderSettings: { enabled: false, daysAfterDue: [3], thankYou: true },
    });
    await db.collection('customers').doc('cust-prelease').set({
      workspaceId,
      name: 'Prelease Client',
      email: 'prelease@client.example',
    });
    await db.collection('invoices').doc('inv-prelease').set({
      workspaceId,
      customerId: 'cust-prelease',
      customerName: 'Prelease Client',
      number: 'INV-PRE-1',
      amountCents: 10_000,
      amountPaidCents: 10_000,
      currency: 'USD',
      status: 'paid',
    });
    const custPayment = {
      id: 'pay-prelease-1',
      workspaceId,
      direction: 'received',
      contactId: 'cust-prelease',
      contactName: 'Prelease Client',
      amountCents: 10_000,
      currency: 'USD',
      date: '2026-11-29',
      allocations: [{ documentId: 'inv-prelease', documentType: 'invoice', amountCents: 10_000 }],
    };
    await db.collection('payments').doc(custPayment.id).set(custPayment);

    let releaseMail: (() => void) | undefined;
    const mailBlocked = new Promise<void>(resolve => {
      releaseMail = resolve;
    });
    let sendCount = 0;
    setMailTransportForTests(async () => {
      sendCount++;
      await mailBlocked;
      return { delivered: true, provider: 'test', messageId: `msg-${sendCount}` };
    });

    const afterCommitCallbacks: Array<() => Promise<unknown>> = [];
    const env: DomainEventEnvelope = {
      id: 'evt_prelease_pay_1',
      type: 'payment.received',
      version: 1,
      workspaceId,
      actorUid: 'owner-1',
      commandName: 'payment.receive',
      entityType: 'payment',
      entityId: custPayment.id,
      occurredAt: '2026-11-29T12:00:00.000Z',
      payload: { paymentId: custPayment.id, sendRemittance: false },
    };

    await db.runTransaction(async tx => {
      publishCommandOutbox(
        {
          db: db as unknown as Firestore,
          afterCommit(cb) {
            afterCommitCallbacks.push(async () => cb());
          },
        },
        tx as never,
        [env],
      );
    });

    // Start immediate post-commit subscriber (blocks inside mail transport) and overlap sweepPendingOutboxEvents:
    const firstCallback = afterCommitCallbacks[0];
    assert.ok(firstCallback);
    const immediatePromise = firstCallback();
    await new Promise<void>(resolve => {
      setImmediate(resolve);
    });
    const sweepWhileBlocked = await sweepPendingOutboxEvents(db as unknown as Firestore, { workspaceId });
    assert.equal(sweepWhileBlocked.scanned, 0, 'pre-claimed processing lease prevents overlapping sweep from claiming');

    releaseMail?.();
    await immediatePromise;
    await flushScheduledOutboxDrains();
    assert.equal(sendCount, 1, 'exactly one receipt email sent despite overlapping outbox sweep');

    // Recovering an earlier approval transition after the invoice has been rejected uses the immutable invoiceSnapshot:
    await db.collection('invoices').doc('inv-snap-1').set({
      workspaceId,
      number: 'INV-SNAP-1',
      customerName: 'Snapshot Co',
      amountCents: 50_000,
      currency: 'USD',
      approval: { status: 'rejected', decidedAt: '2026-11-29T13:00:00.000Z', note: 'Wrong tax code' },
    });
    const approvedSnapEnv: DomainEventEnvelope = {
      id: 'evt_approval_snap_1',
      type: 'invoice.updated',
      version: 1,
      workspaceId,
      actorUid: 'u-acct',
      commandName: 'document.post',
      entityType: 'invoices',
      entityId: 'inv-snap-1',
      occurredAt: '2026-11-29T12:30:00.000Z',
      payload: {
        action: 'update',
        approvalNotice: {
          invoiceId: 'inv-snap-1',
          event: 'approved',
          invoiceSnapshot: {
            workspaceId,
            number: 'INV-SNAP-1',
            customerName: 'Snapshot Co',
            amountCents: 50_000,
            currency: 'USD',
            approval: { status: 'approved', decidedAt: '2026-11-29T12:30:00.000Z', note: 'Approved for Q4' },
          },
        },
      },
    };
    await db.runTransaction(async tx => {
      stageDomainEventsInTx(db as unknown as Firestore, tx as never, [approvedSnapEnv]);
    });
    await sweepPendingOutboxEvents(db as unknown as Firestore, { workspaceId });
    const snapNotice = db.entries('notifications').find(n => n.data.recordId === 'inv-snap-1');
    assert.ok(String(snapNotice?.data.message ?? '').includes('Approved for Q4'));
    assert.ok(!String(snapNotice?.data.message ?? '').includes('Wrong tax code'));
  });
});

