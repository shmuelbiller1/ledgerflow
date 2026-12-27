import { currencyDigits } from './currencyMinorUnits';

/** The sign that stands inside an amount field: "$", "€", "₪". A currency whose sign is a longer word gets none, because it would cover the number. */
export function currencySign(currency: string): string {
  const sign = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(part => part.type === 'currency')?.value ?? '';
  return sign.length <= 2 ? sign : '';
}

/** Dollar currencies: a bare "$" in their books is their own dollar. */
export const DOLLAR_BOOKS: ReadonlySet<string> = new Set(['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD']);
/** What a sign typed on its own means. "¥" is read as yen, so yuan books are named by their code. */
export const SIGN_CURRENCIES: Readonly<Record<string, string>> = { '€': 'EUR', '£': 'GBP', '₪': 'ILS', '¥': 'JPY', '₹': 'INR' };

/** How a label names the books' currency: "$", "€", "¥", and the code where a sign would mean another currency (MXN, CNY, KWD). */
export function currencyName(currency: string): string {
  if (DOLLAR_BOOKS.has(currency)) return '$';
  return Object.entries(SIGN_CURRENCIES).find(([, code]) => code === currency)?.[0] ?? currency;
}

/** An amount in whole units as a person would type it: "$1,500", "¥40", "40 KWD", "-€20". The typed-entry boxes read it back in these books. */
export function typedAmountText(value: number, currency: string): string {
  const name = currencyName(currency);
  const digits = Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: currencyDigits(currency) });
  const minus = value < 0 ? '-' : '';
  return name === currency ? `${minus}${digits} ${currency}` : `${minus}${name}${digits}`;
}
