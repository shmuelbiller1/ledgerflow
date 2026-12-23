/**
 * How much money went through online payments this month, against the amount in the plan (#1423 CR6).
 * The owner decided (23 Dec): passing it only gives a warning. Nothing here is asked before a payment, so neither the
 * amount nor a failed count can hold one back.
 */
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatTzDate } from '../../lib/calendarDate';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { formatMoney } from '../../lib/moneyFormat';
import { planFor } from '../../lib/plans';
import { resolveEffectiveEntitlement } from '../../lib/entitlements';
import type { Firestore } from '../db/firestore';
import { logger } from '../utils/logger';
import { lookupFreeFxRate } from './freeFxRates';
import { notify } from './notificationService';
import { workspaceGrantState, workspaceOwnerUids } from './platformGrantService';

type RateLookup = (from: string, to: string, date: string) => Promise<number | undefined>;
type Books = Record<string, unknown>;

export interface PaymentVolumeUsage {
  /** the money that moved this month, in the books' currency */
  used: number;
  /** the plan's amount in the same currency; null when there is no exchange rate to compare with */
  limit: number | null;
  currency: string;
  /** payments left out of `used` because they have no exchange rate */
  uncounted: number;
}

/**
 * Money that really went through the card or bank processor: a checkout paid online, or a payout that was sent.
 * Voiding the entry later does not bring that money back, so the entry's own status is not asked.
 */
const MOVED_ONLINE = `(coalesce(data->'metadata'->>'stripeSessionId', '') <> '' or data->'payoutTransfer'->>'state' = 'sent')`;
/** A payout counts when its transfer was sent, which can be another month than the date a person gave the payment. */
const SENT_AT = `data->'payoutTransfer'->>'firstAttemptAt'`;
const PAID_MONTH = `left(coalesce(${SENT_AT}, data->>'paymentDate', data->>'date', ''), 7)`;

const positive = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Plan amounts are in US dollars. Books that name no currency are read in the plan's. */
// currency-fixed: USD (the plan table's own currency)
const PLAN_CURRENCY = 'USD';

export const paymentMonth = (ws: Books, now: Date): string =>
  formatTzDate(now, typeof ws.timezone === 'string' ? ws.timezone : 'UTC').slice(0, 7);

const DAY_MS = 86_400_000;

export async function paymentVolumeUsage(db: Firestore, workspaceId: string, ws: Books, planLimitCents: number, now = new Date(), lookupRate: RateLookup = lookupFreeFxRate): Promise<PaymentVolumeUsage> {
  const currency = bookCurrencyFrom(ws) ?? PLAN_CURRENCY;
  const month = paymentMonth(ws, now);
  // a sending time is in UTC: the months on either side are read too, and the books' own month is asked below
  const first = Date.parse(`${month}-01T00:00:00.000Z`);
  const utcMonths = [new Date(first - DAY_MS).toISOString().slice(0, 7), month, new Date(first + 32 * DAY_MS).toISOString().slice(0, 7)];
  const { rows } = await db.pool.query(
    `select upper(trim(coalesce(data->>'currency', ''))) as currency, coalesce(data->>'paymentExchangeRate', data->>'exchangeRate') as rate,
            ${SENT_AT} as "sentAt", sum((data->>'amountCents')::numeric) as amount, count(*)::int as n
       from ${db.tableSource('payments')}
      where workspace_id = $1 and ${MOVED_ONLINE} and (${PAID_MONTH} = $2 or (${SENT_AT} is not null and ${PAID_MONTH} = any($3)))
      group by 1, 2, 3`,
    [workspaceId, month, utcMonths],
  );
  let used = 0;
  let uncounted = 0;
  for (const row of rows as Array<{ currency: string; rate: string | null; sentAt: string | null; amount: string; n: number }>) {
    if (row.sentAt && paymentMonth(ws, new Date(row.sentAt)) !== month) continue;
    const from = row.currency || currency;
    const rate = from === currency ? 1 : positive(row.rate);
    if (rate === undefined) uncounted += row.n;
    else used += from === currency ? Number(row.amount) : convertMinorUnits(Number(row.amount), rate, from, currency);
  }
  const own = positive(ws.maxMonthlyPaymentVolumeCents);
  if (own !== undefined) return { used, limit: own, currency, uncounted };
  if (currency === PLAN_CURRENCY) return { used, limit: planLimitCents, currency, uncounted };
  const rate = positive(await lookupRate(PLAN_CURRENCY, currency, `${month}-01`).catch(() => undefined));
  return { used, limit: rate === undefined ? null : convertMinorUnits(planLimitCents, rate, PLAN_CURRENCY, currency), currency, uncounted };
}

/** Daily: tell the owners, once a month, that the plan's amount is passed. Payments go on as before. */
export async function warnPaymentVolume(db: Firestore, now = new Date(), lookupRate: RateLookup = lookupFreeFxRate): Promise<number> {
  // one day back reaches every time zone's current month; each workspace's own month is asked below
  const { rows } = await db.pool.query(
    `select distinct workspace_id as id from ${db.tableSource('payments')} where ${MOVED_ONLINE} and ${PAID_MONTH} >= $1`,
    [new Date(now.getTime() - DAY_MS).toISOString().slice(0, 7)],
  );
  let told = 0;
  for (const { id } of rows as Array<{ id: string }>) {
    try {
      const ws = (await db.collection('workspaces').doc(id).get()).data();
      if (!ws || ws.deletedAt) continue;
      const grants = await workspaceGrantState(db, ws, id, now);
      if (grants.bypassed) continue;
      const { effectivePlan } = resolveEffectiveEntitlement(
        { ...ws, id, ownerUids: workspaceOwnerUids(ws), plan: String(ws.plan ?? 'free').toLowerCase() }, grants.covering, now);
      const plan = planFor(effectivePlan);
      const usage = await paymentVolumeUsage(db, id, ws, plan.limits.paymentVolumeCents, now, lookupRate);
      if (usage.limit === null || usage.used <= usage.limit) continue;
      const money = (amount: number) => formatMoney(amount, usage.currency);
      told += await notify(db, {
        workspaceId: id, workspace: ws, kind: 'plan.payment_volume',
        title: 'Online payments passed the amount in your plan',
        message: `${money(usage.used)} went through online payments this month. The ${plan.name} plan includes ${money(usage.limit)}. Your payments keep working. If this is your normal month, look at the plans in Settings → Billing & Plan.`,
        eventKey: `plan.payment_volume:${paymentMonth(ws, now)}`,
      });
    } catch (err) {
      logger.warn('payment volume not counted', { workspaceId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return told;
}
