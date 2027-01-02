/**
 * Phase 3 fault plans on the runtime ports (fakes only, fictional data):
 *  - the same webhook delivered twice records one payment;
 *  - a refund webhook before its payment is held, never applied early, then applied in order;
 *  - a crash after the provider call before the commit: the retry with the same idempotency key
 *    records the payment and sends no second transfer.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  applyWebhookEvent, createTransferLedger, createWebhookInbox, runPayoutAttempt,
  type PaymentWebhookEvent,
} from '../areas/platform/domain/lifecycles/webhookRetry';
import { createFaultRuntime, plannedWebhookDeliveries } from './fakes/faultRuntime';

const NOW = 1_800_000_000_000;

function paymentEvent(id: string, paymentId = 'pay_1'): PaymentWebhookEvent {
  return { id, type: 'payment_intent.succeeded', paymentId, amountMinor: 4800, currency: 'USD' };
}

function refundEvent(id: string, paymentId = 'pay_1'): PaymentWebhookEvent {
  return { id, type: 'charge.refunded', paymentId, amountMinor: 1200, currency: 'USD' };
}

describe('phase 3: webhook and retry fault plans', () => {
  test('the same webhook delivered twice records one payment and ignores the duplicate', () => {
    const runtime = createFaultRuntime({ now: NOW, faults: { deliveredTwice: ['evt_pay'] } });
    const deliveries = plannedWebhookDeliveries([paymentEvent('evt_pay')], runtime.faults);
    assert.deepEqual(deliveries.map(event => event.id), ['evt_pay', 'evt_pay']);
    let inbox = createWebhookInbox();
    for (const event of deliveries) inbox = applyWebhookEvent(inbox, event);
    assert.equal(Object.keys(inbox.payments).length, 1);
    assert.equal(inbox.payments.pay_1.amountMinor, 4800);
    assert.deepEqual(inbox.duplicateEventIds, ['evt_pay']);
    assert.equal(inbox.payments.pay_1.sourceEventIds.filter(id => id === 'evt_pay').length, 1);
  });

  test('a refund webhook before its payment is held and applied in order once the payment arrives', () => {
    const runtime = createFaultRuntime({ now: NOW, faults: { reorder: ['evt_refund'] } });
    const ordered = plannedWebhookDeliveries([paymentEvent('evt_pay'), refundEvent('evt_refund')], runtime.faults);
    assert.deepEqual(ordered.map(event => event.id), ['evt_refund', 'evt_pay']);
    let inbox = createWebhookInbox();
    inbox = applyWebhookEvent(inbox, ordered[0]);
    assert.equal(Object.keys(inbox.payments).length, 0, 'no payment exists yet');
    assert.equal(inbox.pendingRefunds.length, 1);
    assert.deepEqual(inbox.outOfOrderEventIds, ['evt_refund']);
    inbox = applyWebhookEvent(inbox, ordered[1]);
    assert.equal(inbox.pendingRefunds.length, 0);
    assert.equal(inbox.payments.pay_1.refundedMinor, 1200);
    assert.deepEqual(inbox.payments.pay_1.sourceEventIds, ['evt_pay', 'evt_refund']);
  });

  test('crash after the provider call before commit: the retry with the same idempotency key records the payment and sends no second transfer', async () => {
    const key = 'payout_ws_fict_op_1';
    const runtime = createFaultRuntime({
      now: NOW,
      faults: { crashAfter: { port: 'stripe', call: 1 } },
    });
    // First attempt: the provider creates the transfer, then the process stops before the commit.
    await assert.rejects(
      () => runtime.stripe.createTransfer!({ idempotencyKey: key, amount: 4800, currency: 'usd' }),
      /crashed after provider call/,
    );
    assert.equal(runtime.transfers.length, 1, 'provider holds exactly one transfer');
    let ledger = createTransferLedger();
    const crashed = runPayoutAttempt({ idempotencyKey: key, paymentId: 'pay_1', amountMinor: 4800, crashBeforeCommit: true }, ledger);
    ledger = crashed.ledger;
    assert.equal(crashed.outcome.state, 'sent_uncommitted');
    assert.deepEqual(ledger.payments, {}, 'nothing committed before the crash');

    // Retry with the same idempotency key: the provider returns the existing transfer, no second one.
    const retryTransfer = await runtime.stripe.createTransfer!({ idempotencyKey: key, amount: 4800, currency: 'usd' });
    assert.equal(retryTransfer.id, runtime.transfers[0].providerTransferId);
    assert.equal(runtime.transfers.length, 1, 'no second transfer');
    const retried = runPayoutAttempt({ idempotencyKey: key, paymentId: 'pay_1', amountMinor: 4800, crashBeforeCommit: false }, ledger);
    ledger = retried.ledger;
    assert.equal(retried.outcome.state, 'committed');
    assert.equal(retried.outcome.providerTransferId, runtime.transfers[0].providerTransferId);
    assert.deepEqual(ledger.payments.pay_1, { providerTransferId: runtime.transfers[0].providerTransferId, amountMinor: 4800 });
    assert.equal(ledger.transfers.length, 1);
    // Asking again is already committed: no transfer, no new payment row.
    const again = runPayoutAttempt({ idempotencyKey: key, paymentId: 'pay_1', amountMinor: 4800, crashBeforeCommit: false }, ledger);
    assert.equal(again.outcome.state, 'committed');
    assert.equal(again.ledger.transfers.length, 1);
  });

  test('the fault plan can fail or time out the Nth port call and move the clock', async () => {
    const runtime = createFaultRuntime({
      now: NOW,
      faults: { failOnCall: { port: 'stripe', call: 2, mode: 'timeout' }, moveClockMs: 5_000 },
    });
    assert.equal(runtime.clock.now(), NOW + 5_000);
    const first = await runtime.stripe.createTransfer!({ idempotencyKey: 'k1', amount: 100 });
    assert.ok(first.id);
    await assert.rejects(
      () => runtime.stripe.createTransfer!({ idempotencyKey: 'k2', amount: 100 }),
      (error: unknown) => (error as { code?: string }).code === 'ETIMEDOUT',
    );
    runtime.clock.advance(30_000);
    assert.equal(runtime.clock.now(), NOW + 35_000);
  });
});
