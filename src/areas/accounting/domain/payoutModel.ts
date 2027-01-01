/**
 * Pure payout model (phase 1): plans vendor payouts once per operation, posts balanced minor-unit
 * entries, and sizes the processor amount from the currency's minor units. No I/O and no clock.
 */
import { currencyDigits } from '../../../lib/currencyMinorUnits';

export const PAYOUT_COOLING_OFF_HOURS = 24;
export const PAYOUT_COOLING_OFF_MS = PAYOUT_COOLING_OFF_HOURS * 60 * 60 * 1000;

export interface PayoutRequest {
  workspaceId: string;
  operationId: string;
  vendorId: string;
  amountMinor: number;
  currency: string;
  allocations: ReadonlyArray<{ documentId: string; amountMinor: number }>;
}

export interface PlannedPayout extends PayoutRequest {
  amountMinor: number;
  currency: string;
}

export interface PayoutPlan {
  accepted: PlannedPayout[];
  skippedPaid: string[];
  skippedDuplicate: string[];
  rejected: Array<{ operationId: string; reason: 'invalid_amount' | 'invalid_allocation' }>;
}

function validMinor(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0;
}

/** Keep the first request per operation id, skip already-paid ids, and refuse invalid minor units. */
export function planPayouts(requests: readonly PayoutRequest[], paidOperationIds: ReadonlySet<string>): PayoutPlan {
  const accepted: PlannedPayout[] = [];
  const skippedPaid: string[] = [];
  const skippedDuplicate: string[] = [];
  const rejected: PayoutPlan['rejected'] = [];
  const seen = new Set<string>();
  for (const request of requests) {
    if (seen.has(request.operationId)) {
      skippedDuplicate.push(request.operationId);
      continue;
    }
    seen.add(request.operationId);
    if (paidOperationIds.has(request.operationId)) {
      skippedPaid.push(request.operationId);
      continue;
    }
    if (!validMinor(request.amountMinor)) {
      rejected.push({ operationId: request.operationId, reason: 'invalid_amount' });
      continue;
    }
    if (!request.allocations.every(allocation => validMinor(allocation.amountMinor))) {
      rejected.push({ operationId: request.operationId, reason: 'invalid_allocation' });
      continue;
    }
    const allocated = request.allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
    if (allocated > request.amountMinor) {
      rejected.push({ operationId: request.operationId, reason: 'invalid_allocation' });
      continue;
    }
    accepted.push(request);
  }
  return { accepted, skippedPaid, skippedDuplicate, rejected };
}

export interface LedgerLine {
  accountId: string;
  amountCents: number;
}

export interface PayoutLedgerEntry {
  operationId: string;
  currency: string;
  lines: LedgerLine[];
}

/** One balanced entry per accepted payout: vendor payable down, cash down, in whole minor units. */
export function payoutLedgerEntry(
  payout: PlannedPayout,
  cashAccountId: string,
  payableAccountId: string,
): PayoutLedgerEntry {
  if (!validMinor(payout.amountMinor)) throw new Error('Payout amount must be a positive safe integer');
  return {
    operationId: payout.operationId,
    currency: payout.currency,
    lines: [
      { accountId: payableAccountId, amountCents: -payout.amountMinor },
      { accountId: cashAccountId, amountCents: payout.amountMinor },
    ],
  };
}

/**
 * Stripe's minor-unit exponent for a currency. Most currencies match the books; HUF is stored
 * whole in the books and sent in hundredths to Stripe (phase 1 policy in the payout model).
 */
const PROCESSOR_EXTRA_DIGITS: Readonly<Record<string, number>> = Object.freeze({ HUF: 2 });

export function processorPayoutAmount(amountMinor: number, currency: string): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new Error('Payout amount must be a non-negative safe integer');
  const code = currency.trim().toUpperCase();
  const appDigits = currencyDigits(code);
  const processorDigits = appDigits + (PROCESSOR_EXTRA_DIGITS[code] ?? 0);
  const scaled = amountMinor * 10 ** (processorDigits - appDigits);
  if (!Number.isSafeInteger(scaled)) throw new Error('Processor amount exceeds safe integer minor units');
  return scaled;
}

/** Remaining cooling-off time before a payout may leave; 0 once the window has passed. */
export function payoutCoolingOffRemainingMs(firstAttemptAt: number | null | undefined, now: number): number {
  if (typeof firstAttemptAt !== 'number' || !Number.isFinite(firstAttemptAt)) return 0;
  return Math.max(0, firstAttemptAt + PAYOUT_COOLING_OFF_MS - now);
}

export function payoutMayLeave(firstAttemptAt: number | null | undefined, now: number): boolean {
  return payoutCoolingOffRemainingMs(firstAttemptAt, now) === 0;
}
