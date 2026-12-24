/**
 * AI credits (docs/design/AI-CREDITS.md): what an AI call costs us, plus a markup, shown as whole
 * credits. 1 credit = $0.001 of price, so 1 cent of price = 10 credits. Failed calls and answers the
 * books give without a model are never charged; the markup covers failed calls.
 */

/** Default markup on real model cost (20%); the admin can override it per workspace (`aiCreditMarkup`). */
export const DEFAULT_AI_MARKUP = 0.2;
/** Credits per cent of price. */
export const CREDITS_PER_CENT = 10;

/** Monthly included credits by plan. They reset on the 1st (UTC) and do not roll over. */
export const PLAN_AI_CREDITS: Record<string, number> = {
  free: 250,
  growth: 5_000,
  pro: 25_000,
  enterprise: 75_000,
};

/** Approved pack face values, not yet a checkout or a credit balance. Values are USD cents and
 * integer thousandths of an AI credit, so fractional credit arithmetic never uses floating point.
 * Only Pro/Enterprise may buy them; eligibility must use the eventual authoritative subscription
 * policy, not a caller-supplied plan. No purchases are enabled by this catalog alone. */
export const AI_CREDIT_PACKS = Object.freeze([
  Object.freeze({ priceUsdCents: 1_000, creditMilliunits: 10_000_000 }),
  Object.freeze({ priceUsdCents: 2_500, creditMilliunits: 25_000_000 }),
  Object.freeze({ priceUsdCents: 5_000, creditMilliunits: 50_000_000 }),
  Object.freeze({ priceUsdCents: 10_000, creditMilliunits: 100_000_000 }),
] as const);

/** Server-owned order shape for validating a future pack checkout. It is not an entitlement and
 * MUST NOT come from browser input or Stripe metadata. This helper neither authenticates the Stripe
 * event nor enforces subscription eligibility, grants, expiry, refunds or idempotency. */
export interface AiCreditPackOrder {
  checkoutSessionId: string;
  priceUsdCents: number;
  creditMilliunits: number;
}

/** A necessary, not sufficient, paid-session check for the approved catalog. The caller must obtain
 * the session from authenticated Stripe data, load the immutable server-owned order, establish the
 * paid subscription owner and eligibility, and atomically claim and reconcile the payment. */
export function matchingPaidAiPack(order: AiCreditPackOrder, session: {
  id?: unknown; mode?: unknown; payment_status?: unknown; currency?: unknown; amount_total?: unknown;
}): { creditMilliunits: number } | null {
  if (!order || typeof order.checkoutSessionId !== 'string' || !order.checkoutSessionId.trim() || !session) return null;
  const pack = AI_CREDIT_PACKS.find(item => item.priceUsdCents === order.priceUsdCents && item.creditMilliunits === order.creditMilliunits);
  if (!pack || session.id !== order.checkoutSessionId || session.mode !== 'payment' || session.payment_status !== 'paid' ||
      typeof session.currency !== 'string' || session.currency.toLowerCase() !== 'usd' || session.amount_total !== pack.priceUsdCents) return null;
  return { creditMilliunits: pack.creditMilliunits };
}

export interface PurchasedAiCreditPack {
  id: string;
  /** Canonical UTC instants, fixed when a purchase is granted. */
  purchasedAt: string;
  expiresAt: string;
  remainingMilliunits: number;
}

/**
 * Prepare (but do not persist) one allocation in integer thousandths. Included credits are spent
 * before purchased credits; eligible packs are spent oldest first, with ID as a deterministic tie
 * breaker. Expiry is an exclusive instant. An insufficient balance returns null, with no partial
 * debits. This does not define admin-grant ordering or calculate a 12-month anniversary, and MUST
 * be called under the eventual subscription-wide transactional lock before any real use.
 */
export function allocatePurchasedAiCredits(
  requestedMilliunits: number,
  includedAvailableMilliunits: number,
  packs: readonly PurchasedAiCreditPack[],
  now: Date,
): { includedMilliunits: number; packDebits: Array<{ id: string; milliunits: number }> } | null {
  const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!integer(requestedMilliunits) || !integer(includedAvailableMilliunits) || !Number.isFinite(now.getTime())) throw new Error('Invalid credit amount or time');
  const ids = new Set<string>();
  const eligible = packs.filter(pack => {
    const purchased = new Date(pack.purchasedAt);
    const expires = new Date(pack.expiresAt);
    if (typeof pack.id !== 'string' || !pack.id.trim() || ids.has(pack.id) || !integer(pack.remainingMilliunits) || !Number.isFinite(purchased.getTime()) || !Number.isFinite(expires.getTime()) ||
        purchased.toISOString() !== pack.purchasedAt || expires.toISOString() !== pack.expiresAt || purchased >= expires) throw new Error('Invalid credit pack');
    ids.add(pack.id);
    return purchased.getTime() <= now.getTime() && now.getTime() < expires.getTime();
  }).sort((a, b) => a.purchasedAt < b.purchasedAt ? -1 : a.purchasedAt > b.purchasedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const includedMilliunits = Math.min(requestedMilliunits, includedAvailableMilliunits);
  let left = requestedMilliunits - includedMilliunits;
  const packDebits: Array<{ id: string; milliunits: number }> = [];
  for (const pack of eligible) {
    if (left === 0) break;
    const milliunits = Math.min(left, pack.remainingMilliunits);
    if (milliunits > 0) packDebits.push({ id: pack.id, milliunits });
    left -= milliunits;
  }
  return left === 0 ? { includedMilliunits, packDebits } : null;
}

/** The markup for a workspace: its admin override when it is a sensible number (0–5 = 0%–500%), else the default. */
export function markupFor(ws: Record<string, unknown> | undefined): number {
  const m = Number(ws?.aiCreditMarkup);
  return Number.isFinite(m) && m >= 0 && m <= 5 && ws?.aiCreditMarkup !== undefined && ws?.aiCreditMarkup !== null ? m : DEFAULT_AI_MARKUP;
}

/** Credits for a real cost in cents, exact (a 0.06¢ call is 0.72 credits, not rounded up). */
export function creditsForCostCents(costCents: number, markup = DEFAULT_AI_MARKUP): number {
  if (!Number.isFinite(costCents) || costCents <= 0) return 0;
  return costCents * (1 + markup) * CREDITS_PER_CENT;
}

export interface AiCreditBalance {
  /** Included this month by the plan (or the admin's "treat as plan" override). */
  included: number;
  /** Granted by the admin for this month. */
  granted: number;
  used: number;
  /** Rounded down for the screen; never negative. */
  left: number;
  markup: number;
  /** The first day of next month (UTC), YYYY-MM-DD. */
  resetsOn: string;
  /** No AI limit (admin "unlimited AI" or billing bypass). */
  unlimited: boolean;
}

/**
 * The workspace's balance from its plan, its admin overrides and this month's use: `settledCredits` were
 * fixed when each call was charged; `costCentsThisMonth` is uncharged cost (older rows), priced at the current markup.
 */
export function aiCreditBalance(ws: Record<string, unknown>, costCentsThisMonth: number, now = new Date(), settledCredits = 0): AiCreditBalance {
  const planKey = String(ws.aiCreditsPlanOverride || ws.plan || 'free').toLowerCase();
  const included = PLAN_AI_CREDITS[planKey] ?? PLAN_AI_CREDITS.free;
  // A grant counts in the month it was given for (`aiCreditsGrantedMonth`, YYYY-MM) only, so one grant
  // can never be spent again after the monthly reset. Grants that carry over need the credit ledger (phase 2).
  const grantedRaw = Number(ws.aiCreditsGranted);
  const grantMonth = now.toISOString().slice(0, 7);
  const granted = Number.isFinite(grantedRaw) && grantedRaw > 0 && ws.aiCreditsGrantedMonth === grantMonth ? grantedRaw : 0;
  const markup = markupFor(ws);
  const used = creditsForCostCents(costCentsThisMonth, markup) + (Number.isFinite(settledCredits) && settledCredits > 0 ? settledCredits : 0);
  const [y, m] = grantMonth.split('-').map(Number);
  const resetsOn = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return {
    included,
    granted,
    used,
    left: Math.max(0, Math.floor(included + granted - used)),
    markup,
    resetsOn,
    unlimited: ws.aiUnlimited === true || ws.bypassBilling === true,
  };
}

/** Owner, 24 Dec 2026: every person gets 25 cents of AI once, to set up their business, on top of the plan's monthly credits. */
export const SETUP_AI_CREDITS = 25 * CREDITS_PER_CENT;
/** Credits held while a setup is being worked out: more than any plan in the setup test cost. */
export const RESERVED_SETUP_CREDITS = 30;

/**
 * Credits held for a model turn from its reservation until it is settled, so turns asked together cannot
 * spend past the balance (about one hard question on the strong model). Settlement replaces the hold with
 * the real charge, or 0 for a failed turn.
 */
export const RESERVED_TURN_CREDITS = 15;

/** The balance after `credits` more are used. */
export function settleCredits(balance: AiCreditBalance, credits: number): AiCreditBalance {
  const used = balance.used + (Number.isFinite(credits) && credits > 0 ? credits : 0);
  return { ...balance, used, left: Math.max(0, Math.floor(balance.included + balance.granted - used)) };
}
