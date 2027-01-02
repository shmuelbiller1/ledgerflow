/**
 * Pure outbox delivery lifecycle (spec section "3. Model checking the lifecycles").
 * States: pending, processing, retry, delivered, dead letter.
 * Back-off steps: 30 s, 2 min, 10 min, 1 h, then the 1 h step repeats.
 *
 * No database calls, no I/O and no clock read: the caller passes time from the phase 0 Runtime
 * clock. The machine records every accepted subscriber success and every recipient delivery so
 * tests can prove:
 *  - each subscriber succeeds at most once per event;
 *  - the recipient is checked on every attempt, so a notice is not delivered to a recipient who
 *    left between attempts.
 */

export type OutboxStatus = 'pending' | 'processing' | 'retry' | 'delivered' | 'dead_letter';

/** Deterministic back-off schedule in milliseconds: 30 s, 2 min, 10 min, 1 h. */
export const OUTBOX_BACKOFF_MS = Object.freeze([30_000, 120_000, 600_000, 3_600_000] as const);

export const OUTBOX_MAX_ATTEMPTS = 5;

/** A processing lease older than this may be claimed again, the same as the dispatcher today. */
export const OUTBOX_STALE_LEASE_MS = 5 * 60 * 1000;

export interface OutboxRecipient {
  id: string;
}

export interface OutboxEventState {
  id: string;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: number | null;
  processingStartedAt: number | null;
  completedSubscribers: string[];
  /** Every accepted subscriber success, in order; a repeated success is never appended. */
  subscriberSuccessLog: string[];
  /** Failures reported during the current processing attempt. */
  attemptFailures: string[];
  lastError: string | null;
  deliveredAt: number | null;
  deadLetteredAt: number | null;
  recipients: OutboxRecipient[];
  /** Notice recipients already delivered to; each recipient is delivered to at most once. */
  deliveredTo: string[];
  /** Every recipient check, including skipped inactive recipients, for the model test. */
  recipientChecks: Array<{ recipientId: string; at: number; active: boolean; delivered: boolean }>;
}

export function createOutboxEvent(input: {
  id: string;
  at: number;
  maxAttempts?: number;
  recipients?: readonly OutboxRecipient[];
}): OutboxEventState {
  return {
    id: input.id,
    status: 'pending',
    attempts: 0,
    maxAttempts: input.maxAttempts ?? OUTBOX_MAX_ATTEMPTS,
    nextAttemptAt: input.at,
    processingStartedAt: null,
    completedSubscribers: [],
    subscriberSuccessLog: [],
    attemptFailures: [],
    lastError: null,
    deliveredAt: null,
    deadLetteredAt: null,
    recipients: [...(input.recipients ?? [])],
    deliveredTo: [],
    recipientChecks: [],
  };
}

/** Back-off delay for an attempt count: 30 s, 2 min, 10 min, then 1 h. */
export function outboxBackoffMs(attempts: number): number {
  const index = Math.min(Math.max(0, attempts - 1), OUTBOX_BACKOFF_MS.length - 1);
  return OUTBOX_BACKOFF_MS[index];
}

/** True when the event can be claimed at `at`: pending/retry and due, or a stale processing lease. */
export function canClaimOutbox(state: OutboxEventState, at: number): boolean {
  if (state.status === 'delivered' || state.status === 'dead_letter') return false;
  if (state.status === 'processing') {
    return state.processingStartedAt !== null && at - state.processingStartedAt >= OUTBOX_STALE_LEASE_MS;
  }
  return state.nextAttemptAt !== null && state.nextAttemptAt <= at;
}

/** Claim the event for processing: attempts goes up by one and the lease starts at `at`. */
export function claimOutbox(state: OutboxEventState, at: number): OutboxEventState {
  if (!canClaimOutbox(state, at)) return state;
  return {
    ...state,
    status: 'processing',
    attempts: state.attempts + 1,
    processingStartedAt: at,
    attemptFailures: [],
  };
}

/** Record one subscriber outcome during processing. Completed subscribers are never run again. */
export function recordSubscriberOutcome(
  state: OutboxEventState,
  subscriberId: string,
  outcome: { ok: boolean; error?: string },
): OutboxEventState {
  if (state.status !== 'processing') return state;
  if (state.completedSubscribers.includes(subscriberId)) return state;
  if (outcome.ok) {
    return {
      ...state,
      completedSubscribers: [...state.completedSubscribers, subscriberId],
      subscriberSuccessLog: [...state.subscriberSuccessLog, subscriberId],
    };
  }
  const error = outcome.error ?? 'subscriber failed';
  if (state.attemptFailures.includes(`${subscriberId}: ${error}`)) return state;
  return { ...state, attemptFailures: [...state.attemptFailures, `${subscriberId}: ${error}`] };
}

/**
 * Finish the current processing attempt at `at`. No failures means delivered; failures move to
 * retry with the next back-off step, or to dead letter when maxAttempts is reached.
 */
export function finishOutboxAttempt(state: OutboxEventState, at: number): OutboxEventState {
  if (state.status !== 'processing') return state;
  if (state.attemptFailures.length === 0) {
    return {
      ...state,
      status: 'delivered',
      processingStartedAt: null,
      nextAttemptAt: null,
      lastError: null,
      deliveredAt: at,
    };
  }
  const lastError = state.attemptFailures.join(' | ');
  const exhausted = state.attempts >= state.maxAttempts;
  if (exhausted) {
    return {
      ...state,
      status: 'dead_letter',
      processingStartedAt: null,
      lastError,
      deadLetteredAt: at,
    };
  }
  return {
    ...state,
    status: 'retry',
    processingStartedAt: null,
    nextAttemptAt: at + outboxBackoffMs(state.attempts),
    lastError,
  };
}

/**
 * Check every recipient against live authority on this attempt. `isActive` answers from the live
 * directory at attempt time; an inactive recipient is skipped and logged, other recipients still
 * get the notice. A recipient already delivered to is never delivered to twice.
 */
export function deliverNoticeRecipients(
  state: OutboxEventState,
  at: number,
  isActive: (recipientId: string) => boolean,
): OutboxEventState {
  if (state.deliveredTo.length >= state.recipients.length) return state;
  const deliveredTo = [...state.deliveredTo];
  const checks = [...state.recipientChecks];
  for (const recipient of state.recipients) {
    if (deliveredTo.includes(recipient.id)) continue;
    const active = isActive(recipient.id);
    const delivered = active;
    if (delivered) deliveredTo.push(recipient.id);
    checks.push({ recipientId: recipient.id, at, active, delivered });
  }
  return { ...state, deliveredTo, recipientChecks: checks };
}

/** Replay a dead letter event back to pending so a later claim may deliver it. */
export function replayDeadLetter(state: OutboxEventState, at: number): OutboxEventState {
  if (state.status !== 'dead_letter') return state;
  return {
    ...state,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: at,
    processingStartedAt: null,
    attemptFailures: [],
    lastError: null,
    deadLetteredAt: null,
  };
}
