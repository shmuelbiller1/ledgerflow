/**
 * Amounts as Stripe wants them (docs.stripe.com/currencies). Stripe counts some currencies in other units than the books:
 * forint, rupiah, Colombian peso, krona and Ugandan shilling are whole units here and hundredths there, so sending our
 * number as it is would charge a hundredth of the invoice. Pure: used when a payment is opened and when it is booked.
 */
import { currencyDigits } from './currencyMinorUnits';

const codes = (list: string) => new Set(list.split(' '));
/** Whole units at Stripe too. */
const WHOLE_AT_STRIPE = codes('BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF');
/** Whole units in the books, hundredths at Stripe. */
const HUNDREDTHS_AT_STRIPE = codes('HUF ISK UGX IDR COP');
/** Thousandths at Stripe, whose last digit must be 0. */
const THOUSANDTHS_AT_STRIPE = codes('BHD JOD KWD OMR TND');

/** Stripe's decimals for a currency; undefined when it is not known to count as we do, so nothing is charged by guess. */
function stripeDigits(currency: string): number | undefined {
  const code = currency.trim().toUpperCase();
  if (WHOLE_AT_STRIPE.has(code)) return 0;
  if (HUNDREDTHS_AT_STRIPE.has(code)) return 2;
  if (THOUSANDTHS_AT_STRIPE.has(code)) return 3;
  return currencyDigits(code) === 2 ? 2 : undefined;
}

/** Our minor units as Stripe's, or null when Stripe cannot take exactly this amount in this currency. */
export function toStripeAmount(minor: number, currency: string): number | null {
  const digits = stripeDigits(currency);
  if (digits === undefined || !Number.isSafeInteger(minor)) return null;
  if (digits === 3 && minor % 10 !== 0) return null;
  const amount = minor * 10 ** (digits - currencyDigits(currency));
  return Number.isSafeInteger(amount) ? amount : null;
}

/** Stripe's amount in our minor units, rounded to a whole one; null for a currency we never charge in. */
export function fromStripeAmount(amount: number, currency: string): number | null {
  const digits = stripeDigits(currency);
  return digits === undefined || !Number.isFinite(amount) ? null : Math.round(amount / 10 ** (digits - currencyDigits(currency)));
}

/** The largest fee up to `minor` that Stripe can take: a fee is rounded down, never up. */
export function chargeableFee(minor: number, currency: string): number {
  return stripeDigits(currency) === 3 ? minor - (minor % 10) : minor;
}
