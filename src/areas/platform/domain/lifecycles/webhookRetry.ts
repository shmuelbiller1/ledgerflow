/**
 * Pure webhook inbox and payment retry rules used by the phase 3 fault-plan tests.
 *
 * - The same Stripe webhook delivered twice records at most one payment (payment-once).
 * - A refund webhook that arrives before its payment is held, never applied as a refund of a
 *   payment that does not exist; it applies in order once the payment arrives.
 * - A transfer that succeeded at the provider before the commit crashed is recognized again by
 *   the same idempotency key: the retry records the payment and sends no second transfer.
 *
 * No I/O, no clock and no provider call inside these helpers.
 */

export type PaymentWebhookEvent =
  | { id: string; type: 'payment_intent.succeeded'; paymentId: string; amountMinor: number; currency: string }
  | { id: string; type: 'charge.refunded'; paymentId: string; amountMinor: number; currency: string };

export interface RecordedPayment {
  paymentId: string;
  amountMinor: number;
  currency: string;
  refundedMinor: number;
  sourceEventIds: string[];
}

export interface WebhookInboxState {
  processedEventIds: string[];
  payments: Record<string, RecordedPayment>;
  /** Refunds that arrived before their payment, kept in arrival order. */
  pendingRefunds: Array<Extract<PaymentWebhookEvent, { type: 'charge.refunded' }>>;
  duplicateEventIds: string[];
  outOfOrderEventIds: string[];
}

export function createWebhookInbox(): WebhookInboxState {
  return { processedEventIds: [], payments: {}, pendingRefunds: [], duplicateEventIds: [], outOfOrderEventIds: [] };
}

function applyRefund(state: WebhookInboxState, event: Extract<PaymentWebhookEvent, { type: 'charge.refunded' }>): WebhookInboxState {
  const existing = state.payments[event.paymentId];
  if (!existing) return state;
  return {
    ...state,
    payments: {
      ...state.payments,
      [event.paymentId]: {
        ...existing,
        refundedMinor: existing.refundedMinor + event.amountMinor,
        sourceEventIds: [...existing.sourceEventIds, event.id],
      },
    },
    processedEventIds: [...state.processedEventIds, event.id],
  };
}

/**
 * Apply one webhook event in arrival order. A duplicate event id changes nothing. A refund before
 * its payment is held in pendingRefunds and applied when the matching payment arrives.
 */
export function applyWebhookEvent(state: WebhookInboxState, event: PaymentWebhookEvent): WebhookInboxState {
  if (state.processedEventIds.includes(event.id)) {
    return { ...state, duplicateEventIds: [...state.duplicateEventIds, event.id] };
  }
  if (event.type === 'payment_intent.succeeded') {
    if (state.payments[event.paymentId]) {
      // A second, different event id for the same payment never records it twice.
      return {
        ...state,
        processedEventIds: [...state.processedEventIds, event.id],
        duplicateEventIds: [...state.duplicateEventIds, event.id],
      };
    }
    const payment: RecordedPayment = {
      paymentId: event.paymentId,
      amountMinor: event.amountMinor,
      currency: event.currency,
      refundedMinor: 0,
      sourceEventIds: [event.id],
    };
    let next: WebhookInboxState = {
      ...state,
      payments: { ...state.payments, [event.paymentId]: payment },
      processedEventIds: [...state.processedEventIds, event.id],
    };
    const waiting = next.pendingRefunds.filter(refund => refund.paymentId === event.paymentId);
    if (waiting.length > 0) {
      next = { ...next, pendingRefunds: next.pendingRefunds.filter(refund => refund.paymentId !== event.paymentId) };
      for (const refund of waiting) next = applyRefund(next, refund);
    }
    return next;
  }
  if (!state.payments[event.paymentId]) {
    return {
      ...state,
      pendingRefunds: [...state.pendingRefunds, event],
      outOfOrderEventIds: [...state.outOfOrderEventIds, event.id],
    };
  }
  return applyRefund(state, event);
}

export type TransferOutcome =
  | { state: 'not_sent' }
  | { state: 'sent_uncommitted'; providerTransferId: string }
  | { state: 'committed'; providerTransferId: string; paymentId: string };

export interface TransferLedger {
  transfers: Array<{ idempotencyKey: string; providerTransferId: string; amountMinor: number }>;
  payments: Record<string, { providerTransferId: string; amountMinor: number }>;
}

export function createTransferLedger(): TransferLedger {
  return { transfers: [], payments: {} };
}

/**
 * One attempt to send a payout transfer and commit its payment. The provider keeps at most one
 * transfer per idempotency key. A crash after the provider call leaves the transfer unrecorded in
 * the payment ledger; a retry with the same key finds the provider transfer and records it once
 * without sending a second transfer.
 */
export function runPayoutAttempt(input: {
  idempotencyKey: string;
  paymentId: string;
  amountMinor: number;
  crashBeforeCommit: boolean;
}, ledger: TransferLedger): { ledger: TransferLedger; outcome: TransferOutcome } {
  let next: TransferLedger = {
    transfers: [...ledger.transfers],
    payments: { ...ledger.payments },
  };
  const existing = next.payments[input.paymentId];
  if (existing) {
    return { ledger: next, outcome: { state: 'committed', providerTransferId: existing.providerTransferId, paymentId: input.paymentId } };
  }
  let transfer = next.transfers.find(entry => entry.idempotencyKey === input.idempotencyKey);
  if (!transfer) {
    transfer = {
      idempotencyKey: input.idempotencyKey,
      providerTransferId: `tr_fake_${next.transfers.length + 1}`,
      amountMinor: input.amountMinor,
    };
    next = { ...next, transfers: [...next.transfers, transfer] };
  }
  if (input.crashBeforeCommit) {
    return { ledger: next, outcome: { state: 'sent_uncommitted', providerTransferId: transfer.providerTransferId } };
  }
  next = {
    ...next,
    payments: {
      ...next.payments,
      [input.paymentId]: { providerTransferId: transfer.providerTransferId, amountMinor: input.amountMinor },
    },
  };
  return { ledger: next, outcome: { state: 'committed', providerTransferId: transfer.providerTransferId, paymentId: input.paymentId } };
}
