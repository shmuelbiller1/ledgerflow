import { planFor, type PlanId } from './plans';

export type PaymentRail = 'card' | 'us_bank_account' | 'vendor_payout';

export interface PlatformFeeQuote {
  rail: PaymentRail;
  plan: PlanId;
  grossAmountCents: number;
  platformFeeBps: number;
  platformFeeCents: number;
  /** Null when processor cost is not known for this rail. */
  estimatedProcessorFeeCents: number | null;
  /** Null when fee liability or processor costs are unverified. */
  netToMerchantCents: number | null;
  cappedAtCents: number | null;
}

/** Pay-by-bank (ACH) platform fee cap ($5.00), keeping bank transfers cheaper than cards on large invoices. */
export const ACH_PLATFORM_FEE_CAP_CENTS = 500;

/** Legacy payout metadata quote, kept only to reproduce pre-upgrade Stripe idempotency parameters.
 * No platform payout fee is currently collected. */
export const VENDOR_PAYOUT_FEE_CENTS: Record<PlanId, number> = {
  free: 100,
  growth: 75,
  pro: 50,
  enterprise: 0,
};

/**
 * Computes the configured platform fee (`application_fee_amount`). Processor cost and merchant
 * net are unknown until the Connect liability, rates and actual settlement are verified.
 */
export function computePlatformFeeQuote(
  grossAmountCents: number,
  planInput: string | null | undefined,
  rail: PaymentRail = 'card',
): PlatformFeeQuote {
  const gross = Math.max(0, Math.round(grossAmountCents));
  const plan = planFor(planInput);
  const planId = plan.id;

  if (gross === 0) {
    return {
      rail,
      plan: planId,
      grossAmountCents: 0,
      platformFeeBps: 0,
      platformFeeCents: 0,
      estimatedProcessorFeeCents: 0,
      netToMerchantCents: 0,
      cappedAtCents: null,
    };
  }

  if (rail === 'vendor_payout') {
    // The current transfer sends the full amount. A hypothetical historical fee is not collected.
    return {
      rail,
      plan: planId,
      grossAmountCents: gross,
      platformFeeBps: 0,
      platformFeeCents: 0,
      estimatedProcessorFeeCents: null,
      netToMerchantCents: gross,
      cappedAtCents: null,
    };
  }

  if (rail === 'us_bank_account') {
    const achBps = Math.max(5, Math.floor(plan.limits.platformFeeBps / 2));
    const uncapped = Math.round((gross * achBps) / 10_000);
    const platformFeeCents = Math.min(gross, ACH_PLATFORM_FEE_CAP_CENTS, uncapped);
    return {
      rail,
      plan: planId,
      grossAmountCents: gross,
      platformFeeBps: achBps,
      platformFeeCents,
      estimatedProcessorFeeCents: null,
      netToMerchantCents: null,
      cappedAtCents: ACH_PLATFORM_FEE_CAP_CENTS,
    };
  }

  const cardBps = plan.limits.platformFeeBps;
  const platformFeeCents = Math.min(gross, Math.round((gross * cardBps) / 10_000));
  return {
    rail: 'card',
    plan: planId,
    grossAmountCents: gross,
    platformFeeBps: cardBps,
    platformFeeCents,
    estimatedProcessorFeeCents: null,
    netToMerchantCents: null,
    cappedAtCents: null,
  };
}

export interface PaymentVolumeSummary {
  month: string;
  cardVolumeCents: number;
  bankVolumeCents: number;
  vendorPayoutVolumeCents: number;
  /** Online invoice payments from old mixed-rail sessions whose rail is not known. */
  unknownOnlineVolumeCents: number;
  /** Other recorded payments that cannot be attributed to an online rail. Not in processed total. */
  unclassifiedVolumeCents: number;
  totalVolumeCents: number;
  includedVolumeCents: number;
  /** Known recorded application fees only; this is not net settlement after refunds/disputes. */
  platformFeesEarnedCents: number;
  /** Volume for which no valid platform fee was recorded, not a fee estimate. */
  platformFeeUnknownVolumeCents: number;
}

/** Aggregates monthly processed payment volume across invoice collections and vendor payouts. */
export function summarizePaymentVolume(
  payments: ReadonlyArray<{
    paymentDate?: string;
    date?: string;
    amountCents?: number;
    paymentMethod?: string;
    memo?: string;
    status?: string;
    metadata?: Record<string, unknown>;
  }>,
  month: string,
  planInput?: string | null,
): PaymentVolumeSummary {
  const plan = planFor(planInput);
  let cardVolumeCents = 0;
  let bankVolumeCents = 0;
  let vendorPayoutVolumeCents = 0;
  let unknownOnlineVolumeCents = 0;
  let unclassifiedVolumeCents = 0;
  let platformFeesEarnedCents = 0;
  let platformFeeUnknownVolumeCents = 0;

  for (const p of payments) {
    if (p.status === 'void' || p.status === 'failed') continue;
    const d = String(p.paymentDate || p.date || '').slice(0, 7);
    if (month && d !== month) continue;
    const amt = Math.max(0, Math.round(Number(p.amountCents) || 0));
    if (amt <= 0) continue;

    const method = String(p.paymentMethod || p.metadata?.rail || '').toLowerCase();
    const rawFee = p.metadata?.platformFeeCents;
    const recordedFee = typeof rawFee === 'number' ? rawFee : typeof rawFee === 'string' && /^\d+$/.test(rawFee) ? Number(rawFee) : Number.NaN;
    const feeKnown = Number.isSafeInteger(recordedFee) && recordedFee >= 0 && recordedFee <= amt;
    if (method === 'vendor_payout' || p.metadata?.payoutBatchId) {
      vendorPayoutVolumeCents += amt;
      // Processor transfers currently send the full payout and collect no fee. Old quote metadata
      // was not income; never turn a missing or quoted fee into reported revenue.

    } else if ((p.metadata?.stripeSessionId && p.metadata?.rail === 'unknown')
      // Before rail metadata was recorded, the webhook marked every Stripe receipt as card.
      // Its server-created memo is the only durable indication that the rail was not established.
      || (!p.metadata?.stripeSessionId && typeof p.memo === 'string' && /^Paid online \(Stripe cs_[^)]{1,200}\)$/.test(p.memo))) {
      unknownOnlineVolumeCents += amt;
      platformFeeUnknownVolumeCents += amt;
    } else if (method.includes('bank') || method === 'ach' || method === 'us_bank_account') {
      bankVolumeCents += amt;
      if (feeKnown) platformFeesEarnedCents += recordedFee;
      else platformFeeUnknownVolumeCents += amt;
    } else if (method === 'stripe' || method === 'card' || p.metadata?.stripeSessionId) {
      cardVolumeCents += amt;
      if (feeKnown) platformFeesEarnedCents += recordedFee;
      else platformFeeUnknownVolumeCents += amt;
    } else {
      unclassifiedVolumeCents += amt;
    }
  }

  const amounts = [unclassifiedVolumeCents, cardVolumeCents, bankVolumeCents, vendorPayoutVolumeCents, unknownOnlineVolumeCents,
    platformFeesEarnedCents, platformFeeUnknownVolumeCents, cardVolumeCents + bankVolumeCents + vendorPayoutVolumeCents + unknownOnlineVolumeCents];
  if (amounts.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error('Payment volume exceeds safe integer precision');
  return {
    month,
    cardVolumeCents,
    bankVolumeCents,
    vendorPayoutVolumeCents,
    unknownOnlineVolumeCents,
    unclassifiedVolumeCents,
    totalVolumeCents: cardVolumeCents + bankVolumeCents + vendorPayoutVolumeCents + unknownOnlineVolumeCents,
    includedVolumeCents: plan.limits.paymentVolumeCents,
    platformFeesEarnedCents,
    platformFeeUnknownVolumeCents,
  };
}
