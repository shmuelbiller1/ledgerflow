/**
 * BM-04 + BH-02: how money is stored (docs/design/BM-04-currency-minor-units.md). Every amount is a whole number of
 * the **minor units of its own currency** — the ISO 4217 exponent: cents for USD (2), whole yen for JPY (0), fils for
 * KWD (3). A document keeps its amounts in its own currency; its entries are in the books' currency. Converting is
 * therefore the exchange rate (major units of the books per major unit of the document) times 10^(books' digits −
 * document's digits), so ¥10,000 at 0.0067 is $67.00 = 6,700 cents, not 670,000. Pure: no stores, used on both sides.
 */

/** ISO 4217 currencies with three decimals (Intl gives some of them fewer: IQD). */
// one string per table keeps the first app chunk small (it loads this module)
const codes = (list: string) => new Set(list.split(' '));
export const THREE_DECIMAL_CURRENCIES = codes('BHD IQD JOD KWD LYD OMR TND');
/** Four decimals (accounting units). */
export const FOUR_DECIMAL_CURRENCIES = codes('CLF UYW');
/** No decimals. */
export const ZERO_DECIMAL_CURRENCIES = codes(
  'ADP AFN ALL BIF BYR CLP COP DJF ESP GNF HUF IDR IRR ISK ITL JPY KMF KPW KRW LAK LBP LUF MGA MGF MMK MRO PKR PYG RWF SLL SOS STD SYP TMM TRL UGX UYI VND VUV XAF XOF XPF YER ZMK ZWD',
);

/** Common world currencies offered on documents (ISO 4217). One list for every document form. */
export const WORLD_CURRENCIES = ['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD', 'NZD', 'JPY', 'CHF', 'CNY', 'HKD', 'SGD', 'INR', 'SEK',
  'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'TRY', 'ZAR', 'BRL', 'MXN', 'ARS', 'CLP', 'COP', 'AED', 'SAR', 'KRW', 'TWD', 'THB', 'PHP', 'IDR', 'MYR',
  'KWD', 'BHD', 'OMR', 'JOD', 'TND', 'QAR', 'EGP', 'MAD', 'NGN', 'KES', 'GHS', 'VND', 'BDT', 'UAH', 'ISK'] as const;

/**
 * The number of decimals a currency's amounts are stored in: a fixed table, the same one the database's balance
 * check uses (`public.lf_currency_digits`, a test keeps the two equal). It is not read from Intl: Intl's answer
 * depends on the runtime's ICU data (Node 24 gives HUF 0 where older ICU gives 2), and stored amounts must not
 * change meaning with a Node or browser upgrade (#1087, Codex on #1085). 2 when unknown or not given.
 * Display uses the same table (moneyFormat.getCurrencyFractionDigits), so what is shown matches what is stored.
 */
export function currencyDigits(currency?: string | null): number {
  const code = String(currency || '').trim().toUpperCase();
  return THREE_DECIMAL_CURRENCIES.has(code) ? 3 : FOUR_DECIMAL_CURRENCIES.has(code) ? 4 : ZERO_DECIMAL_CURRENCIES.has(code) ? 0 : 2;
}

/**
 * The factor that turns minor units of `from` into minor units of `to` at `rate` (major `to` per major `from`):
 * rate × 10^(digits(to) − digits(from)). The same currency, or two of the same digits, is the rate itself.
 */
export function minorUnitRate(rate: number, from?: string | null, to?: string | null): number {
  const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const shift = currencyDigits(to) - currencyDigits(from);
  return shift === 0 ? r : r * 10 ** shift;
}

/**
 * An amount times a rate to a whole minor unit: half away from zero, so that both sides of an entry get the same amount
 * (`Math.round` takes 44.5 to 45 and -44.5 to -44). The database does the same (`round(numeric)`, 20261225030000). It has the
 * exact product; here an exact half can come out a hair below itself (110,750 × 0.646 = 71,544.499999999985), so that much is added.
 */
export function roundConverted(value: number): number {
  const size = Math.abs(value);
  return Math.sign(value) * Math.round(size + Math.max(1e-9, size * 2 ** -51)) || 0;
}

/** Minor units of `from` converted to minor units of `to`, rounded half away from zero to a whole unit. */
export function convertMinorUnits(amount: number, rate: number, from?: string | null, to?: string | null): number {
  return roundConverted((Number(amount) || 0) * minorUnitRate(rate, from, to));
}

/** Minor units as major units for an input field (¥1,000 → 1000; KWD 12.345 → 12.345; $12.30 → 12.3). */
export function minorToMajor(amount: number, currency?: string | null): number {
  return (Number(amount) || 0) / 10 ** currencyDigits(currency);
}

/** The step of an amount field: 1 for yen, 0.001 for dinars, 0.01 otherwise. */
export function amountStep(currency?: string | null): string {
  const digits = currencyDigits(currency);
  return digits === 0 ? '1' : (1 / 10 ** digits).toFixed(digits);
}

/** What books that never named a currency are kept in, in the browser and on the server. The one place it is decided. */
export const UNNAMED_BOOKS_CURRENCY = 'USD';

/**
 * The open books' currency in the browser (useLedgerStore keeps it on window); USD on the server or before
 * books load. One copy for money formatting and conversion (CUR-1, #1081).
 */
export function openBooksCurrency(): string {
  return (typeof window !== 'undefined' && (window as Window & { __ledgerBaseCurrency?: string }).__ledgerBaseCurrency) || UNNAMED_BOOKS_CURRENCY;
}
