import Decimal from 'decimal.js';
import { currencyDigits, openBooksCurrency, UNNAMED_BOOKS_CURRENCY } from './currencyMinorUnits';
import { getIsoCurrency } from './isoCurrencyReference';
import { readBrowserWorkspacePrefs } from './workspacePrefs';
import { isPlainDecimal } from './textShape';
import { startupWords } from '../locales/areas/startup';
import { chosenLanguage } from '../locales/table';

// Set default rounding mode to HALF_UP (standard financial rounding)
Decimal.set({ rounding: Decimal.ROUND_HALF_UP });

export interface MoneyDisplaySettings {
  locale?: string;
  negativeStyle?: 'minus' | 'accounting';
}

/**
 * Money written with its currency **code** rather than a symbol ("ILS 10,000.00"), locale-grouped and
 * in the currency's own minor digits, with a plain space after the code. For tax forms, journey
 * summaries and receipts whose reader must know which currency the figure is in. Display only.
 */
export function formatMoneyCode(cents: number | null | undefined, currency: string, settings: MoneyDisplaySettings = {}): string {
  const amount = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  const digits = currencyDigits(currency);
  const accounting = settings.negativeStyle === 'accounting' && amount < 0;
  const value = (accounting ? Math.abs(amount) : amount) / 10 ** digits;
  let text: string;
  try {
    let locale: string | undefined;
    try { if (settings.locale) locale = Intl.getCanonicalLocales(settings.locale)[0]; } catch { /* browser default */ }
    text = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  } catch { text = `${currency} ${value.toFixed(digits)}`; }
  // A plain space between code and figure: this text goes into sentences, CSV cells and form notes
  // where a no-break space is an invisible difference (Intl uses one).
  text = text.replace(/[\u00A0\u202F]/g, ' ');
  const written = accounting ? `(${text})` : text;
  // in a line that reads from the right, a minus or a bracket would move to the other end of the figure
  return amount < 0 && chosenLanguage() === 'he' ? `\u200E${written}\u200E` : written;
}

/** Display only. The caller supplies currency minor-unit precision; no amount is written back. */
export function moneyText(cents: number | null | undefined, currency: string, digits: number, settings: MoneyDisplaySettings = {}): string {
  const amount = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  let locale: string | undefined;
  try { if (settings.locale && settings.locale.length <= 64) locale = Intl.getCanonicalLocales(settings.locale)[0]; } catch { /* retain the browser default */ }
  const accounting = settings.negativeStyle === 'accounting' && amount < 0;
  let text: string;
  try {
    text = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format((accounting ? Math.abs(amount) : amount) / 10 ** digits);
  } catch { text = `${currency} ${((accounting ? Math.abs(amount) : amount) / 10 ** digits).toFixed(digits)}`; }
  const written = accounting ? `(${text})` : text;
  // in a line that reads from the right, a minus or a bracket would move to the other end of the figure
  return amount < 0 && chosenLanguage() === 'he' ? `\u200E${written}\u200E` : written;
}

/** Number styles offered (BB-05, BM-01..BM-03); the workspace may keep another valid one. */
export const MONEY_LOCALES = [
  { value: '', get label() { return startupWords.t('moneyFormat.browsers'); } },
  { value: 'en-US', label: 'United States' },
  { value: 'en-GB', label: 'United Kingdom' },
  { value: 'he-IL', label: 'Israel' },
  { value: 'de-DE', label: 'Germany' },
  { value: 'fr-FR', label: 'France' },
  { value: 'es-ES', label: 'Spain' },
  { value: 'it-IT', label: 'Italy' },
  { value: 'nl-NL', label: 'Netherlands' },
  { value: 'de-CH', label: 'Switzerland' },
  { value: 'en-IN', label: 'India' },
  { value: 'ja-JP', label: 'Japan' },
] as const;

/** The decimals amounts in this currency are stored and shown with (BM-04: src/lib/currencyMinorUnits.ts). */
export const getCurrencyFractionDigits: (currency?: string) => number = currencyDigits;

export const getCurrencyDivisor = (currency?: string): number => 10 ** currencyDigits(currency);

/**
 * Pure explicit-context currency formatter for backend and pure domain callers.
 * Never touches window or frontend stores; pass workspace currency and moneyDisplay explicitly.
 */
export function formatMoney(
  cents: number | undefined | null,
  currency: string | null | undefined,
  moneyDisplay?: MoneyDisplaySettings,
): string {
  const targetCurrency = currency || UNNAMED_BOOKS_CURRENCY;
  return moneyText(cents, targetCurrency, getCurrencyFractionDigits(targetCurrency), moneyDisplay);
}

const readWindowBaseCurrency = openBooksCurrency;

/** Numeric chart value in the same major units as formatCurrency; never parse display text. */
export function currencyChartValue(cents: number, currency: string | null | undefined): number {
  const target = currency || readWindowBaseCurrency();
  return cents / getCurrencyDivisor(target);
}

/**
 * On a right-to-left page "-$12.00" is drawn as "$12.00-": the sign has no direction of its own. A mark nobody sees
 * keeps it in front. Amounts written the Hebrew way bring their own marks, and `parseAmount…` drops them all.
 */
const signFirst = (text: string): string =>
  (typeof document !== 'undefined' && document.documentElement?.dir === 'rtl' && /^[-+(\u2212]/.test(text) ? `\u200E${text}` : text);

export function formatCurrency(
  cents: number | undefined | null,
  currency: string | null | undefined,
  moneyDisplay?: MoneyDisplaySettings,
): string {
  const targetCurrency = currency || readWindowBaseCurrency();
  const resolvedDisplay = moneyDisplay ?? readBrowserWorkspacePrefs()?.moneyDisplay;
  return signFirst(formatMoney(cents, targetCurrency, resolvedDisplay));
}

/**
 * Safe currency formatter for amounts already in dollars / major units.
 */
export function formatDollars(
  dollars: number | undefined | null,
  currency: string | null | undefined,
  moneyDisplay?: MoneyDisplaySettings,
): string {
  const safeDollars = (dollars === undefined || dollars === null || Number.isNaN(dollars)) ? 0 : dollars;
  const targetCurrency = currency || readWindowBaseCurrency();
  const divisor = getCurrencyDivisor(targetCurrency);
  return formatCurrency(safeDollars * divisor, targetCurrency, moneyDisplay);
}

/**
 * An amount with its direction as text, not only colour (E-26): "+$12.00" for money in,
 * "−$12.00" (minus sign) for money out, no sign when neither. `cents` is the size (any sign).
 */
export function formatSignedAmount(
  cents: number,
  direction: 'in' | 'out' | 'none',
  currency: string | null | undefined,
  moneyDisplay?: MoneyDisplaySettings,
): string {
  const sign = direction === 'in' ? '+' : direction === 'out' ? '\u2212' : '';
  return signFirst(`${sign}${formatCurrency(Math.abs(cents || 0), currency, moneyDisplay)}`);
}

/**
 * Accurately formats minor units as a plain decimal string without binary float issues, for CSV exports
 * and amount inputs. Example: 1005 -> "10.05". MU-01: with a currency, its own minor-unit exponent is
 * used (JPY 1005 -> "1005", KWD 1005 -> "1.005"); without one, cents. NaN, null and -0 read as 0;
 * Infinity is refused (AF-010-F6): it is never a real amount, and writing it out would put a wrong figure
 * in an export.
 */
export function formatDecimal(cents: number, currency?: string | null): string {
  const digits = currencyDigits(currency); // 2 when no currency is given
  // NaN, null and -0 read as 0; BigInt throws a RangeError for Infinity and never writes exponent form.
  const n = BigInt(Math.round(cents) || 0);
  const text = `${n < 0 ? -n : n}`.padStart(digits + 1, '0');
  return (n < 0 ? '-' : '') + (digits ? text.slice(0, -digits) + '.' + text.slice(-digits) : text);
}

/**
 * Amount text as typed or pasted: direction marks dropped (he-IL money text carries them), no-break spaces made
 * plain, and Arabic-Indic / Persian digits read as the digits they are (AF-010-F4: '١٢٣٫٤٥' is 123.45, never 0),
 * with the Arabic decimal and thousands separators as '.' and ','.
 */
function plainAmountText(val: string): string {
  return String(val).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(/[\u00A0\u202F]/g, ' ').replace(/\u2019/g, "'")
    .replace(/[٠-٬۰-۹]/g, c => '0123456789%.,'[c.charCodeAt(0) % 16]).trim(); // U+0660–U+066C, U+06F0–U+06F9
}

/** Whether the books' money locale (or the browser's) writes the decimal with a comma, as de-DE and fr-FR do. */
export function localeWritesDecimalComma(localeOverride?: string): boolean {
  try {
    const wanted = localeOverride !== undefined ? localeOverride : readBrowserWorkspacePrefs()?.moneyDisplay?.locale;
    const locale = wanted && wanted.length <= 64 ? Intl.getCanonicalLocales(wanted)[0] : undefined;
    return new Intl.NumberFormat(locale).formatToParts(1.5).find(part => part.type === 'decimal')?.value === ',';
  } catch {
    return false;
  }
}

/**
 * AF-011: many locales write the decimal with a comma ('12,50', '1.234,56', '1 234,56 €'). The comma is the
 * decimal point only when it is the last separator and the currency's full minor-unit precision follows it.
 * Normalization only, not validation. TruthEngine reuses this rule on numeric literals
 * rather than maintaining a different separator heuristic (DC1 / PR-046).
 */
export function normalizeAmountSeparators(text: string, opts: { complete?: boolean; locale?: string; currency?: string } = {}): string {
  const digits = currencyDigits(opts.currency);
  // Keep the expression static for audit scanners; parsing precision is bounded below by the currency rules.
  const m = text.match(/^([^\d,.]*)(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ ']\d{3})+|\d+),(\d{1,4})([^\d,.]*)$/);
  if (!m) return text;
  const commaDecimal = localeWritesDecimalComma(opts.locale);
  const decimalDigits = Math.max(2, digits); // JPY can still parse localized fractional input, then round to whole yen.
  if (m[3].length > decimalDigits) return text;
  // Three trailing digits after a comma are grouping in decimal-point locales, even for pasted text.
  if (m[3].length === 3 && !commaDecimal) return text;
  // Completed localized input must carry the currency's full minor-unit precision.
  if (opts.complete && commaDecimal && m[3].length !== decimalDigits) return text;
  if (opts.complete && /^\d{1,3}$/.test(m[2]) && !commaDecimal) return text;
  return `${m[1]}${m[2].replace(/\./g, '')}.${m[3]}${m[4]}`;
}

export function isAmountText(val: string, opts: { complete?: boolean; locale?: string; currency?: string } = {}): boolean {
  const text = normalizeAmountSeparators(plainAmountText(val), opts);
  const inner = text.replace(/^\(/, '').replace(/\)$/, '').trim();
  if (!/\d/.test(inner)) return false;
  // No real amount is this long; the patterns below would only slow down on such text.
  if (inner.length > 48) return false;
  if ((inner.match(/[-+]/g) || []).length > 1) return false;
  if (opts.complete) {
    if (text.startsWith('(') !== text.endsWith(')')) return false;
    return /^[-+]?\s*(?:[A-Za-z]{1,3}\s*)?\p{Sc}?\s*[-+]?\s*(?:\d{1,3}(?:([, '])\d{3})?(?:\1\d{3})*|\d{1,2}(?:,\d{2})+,\d{3}|\d+)?(?:\.\d*)?\s*(?:[A-Za-z]{1,3}\s*)?\p{Sc}?$/u.test(inner); // NOSONAR: S8786 — bounded input (<=48 chars) money parser with backreference
  }
  return /^[-+]?\s*(?:[A-Za-z]{1,3}\s*)?\p{Sc}?\s*[-+]?\s*(?:\d+(?:[, ']\d{0,3})*)?(?:\.\d*)?\s*(?:[A-Za-z]{1,3}\s*)?\p{Sc}?$/u.test(inner); // NOSONAR: S8786 — bounded input money parser; trailing quantifiers all optional
}

/**
 * MU-01: the scaling is the minor-unit exponent of `opts.currency` (BM-04: whole yen, three-decimal
 * dinars), not a fixed 100 — a typed "1000000" in a JPY workspace is ¥1,000,000 = 1,000,000 minor units,
 * and "1000.125" in a KWD workspace is 1,000,125 fils. Without a currency the books' two-decimal
 * convention stays (cents).
 */
export function parseAmountToCents(val: string | number | undefined | null, opts: { locale?: string; currency?: string } = {}): number {
  if (val === undefined || val === null || val === '') return 0;
  const divisor = 10 ** currencyDigits(opts.currency);
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return 0;
    return new Decimal(val).mul(divisor).round().toNumber();
  }
  const text = normalizeAmountSeparators(plainAmountText(val), { locale: opts.locale, currency: opts.currency });
  if (!/\d/.test(text)) return 0;
  if (/\d[\s\p{L}\p{Sc}]*[+*/×÷=][\s\p{L}\p{Sc}(]*\d/u.test(text)) throw new Error(startupWords.t('moneyFormat.notAmount', { text }));
  const cleanStr = text.replace(/[^0-9.-]/g, '');
  if (!isPlainDecimal(cleanStr)) throw new Error(startupWords.t('moneyFormat.notAmount', { text }));
  const minorUnits = new Decimal(cleanStr).mul(divisor).round().toNumber();
  return text.startsWith('(') ? -Math.abs(minorUnits) : minorUnits;
}

/**
 * Typed amount text as minor units, or null when it is blank or not a finished amount ('1.2.3', '1,2', '(100').
 * For screens that read an amount while drawing or before saving: never throws, never turns a typo into 0.
 * `opts.currency` scales by the currency's minor-unit exponent (MU-01); without it, cents.
 */
export function readAmountCents(val: string | null | undefined, opts: { locale?: string; currency?: string } = {}): number | null {
  const text = val == null ? '' : String(val);
  if (!text.trim() || !isAmountText(text, { complete: true, locale: opts.locale, currency: opts.currency })) return null;
  const letters = plainAmountText(text).replace(/[A-Za-z]{1,3}(?=\s*\p{Sc})/gu, '').match(/[A-Za-z]+/g) || [];
  if (letters.some(w => w.length !== 3 || !getIsoCurrency(w))) return null;
  try {
    // currency-fixed: the caller's, in opts
    return parseAmountToCents(text, opts);
  } catch {
    return null;
  }
}
