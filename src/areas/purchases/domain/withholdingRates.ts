import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { taxShared } from '../../../locales/areas/tax-shared';

/**
 * CA-18: named rates of tax withheld at source, kept once and used by many vendors ("Services 20%, from 5,000 a year").
 * They stand with the tax profiles of the books (`taxProfiles.withholdingRates`); a vendor names one by its id
 * (`metadata.withholdingRate`). A rate is a suggestion on the payment, which a person may change: the vendor's own
 * certificate always comes first. Pure.
 */
export interface WithholdingRate {
  id: string;
  name: string;
  /** percent, 0 to 100, two decimals at most */
  ratePercent: number;
  /** withheld once this much is paid to the vendor in a calendar year (books' currency, minor units); none = from the first payment */
  yearlyFromCents?: number;
}

export const MAX_WITHHOLDING_RATES = 50;
export const MAX_WITHHOLDING_RATE_NAME = 60;
const RATE_ID = /^wr_[a-z0-9]{6,20}$/;

/** How two names are compared: capitals and runs of spaces do not make another rate. */
const nameKey = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** Why the list cannot be saved, or null. */
export function withholdingRatesProblem(value: unknown): string | null {
  if (!Array.isArray(value)) return taxShared.t('withholdingRates.notReadable');
  if (value.length > MAX_WITHHOLDING_RATES) return taxShared.t('withholdingRates.most', { max: MAX_WITHHOLDING_RATES });
  const names = new Set<string>(), ids = new Set<string>();
  for (const raw of value) {
    const rate = (raw || {}) as Partial<WithholdingRate>;
    const name = typeof rate.name === 'string' ? rate.name.trim() : '';
    if (!name || name.length > MAX_WITHHOLDING_RATE_NAME) return taxShared.t('withholdingRates.needsName', { max: MAX_WITHHOLDING_RATE_NAME });
    if (names.has(nameKey(name))) return taxShared.t('withholdingRates.twice', { name });
    names.add(nameKey(name));
    if (rate.id !== undefined && (typeof rate.id !== 'string' || !RATE_ID.test(rate.id) || ids.has(rate.id))) return taxShared.t('withholdingRates.idUnknown', { name });
    if (rate.id) ids.add(rate.id);
    const percent = rate.ratePercent;
    if (typeof percent !== 'number' || !(percent >= 0 && percent <= 100) || !/^\d{1,3}(\.\d{1,2})?$/.test(String(percent))) return taxShared.t('withholdingRates.percent', { name });
    const from = rate.yearlyFromCents;
    if (from !== undefined && !(Number.isSafeInteger(from) && from > 0)) return taxShared.t('withholdingRates.amount', { name });
  }
  return null;
}

/** The rates of the books, or none when what is kept cannot be read. */
export function withholdingRatesOf(taxProfiles: { withholdingRates?: unknown } | null | undefined): WithholdingRate[] {
  const kept = taxProfiles?.withholdingRates;
  return Array.isArray(kept) && withholdingRatesProblem(kept) === null ? kept as WithholdingRate[] : [];
}

/** The id of the rate a vendor names, '' for none. */
export function namedRateId(vendor: { metadata?: unknown } | null | undefined): string {
  const id = (vendor?.metadata as { withholdingRate?: unknown } | null | undefined)?.withholdingRate;
  return typeof id === 'string' ? id : '';
}

interface PaidRow { contactId?: string; direction?: string; status?: string; date?: string; amountCents?: number; currency?: string; exchangeRate?: number }

/** What was paid to one vendor in the calendar year of `date`, up to that day, with the tax withheld, in the books' currency. */
export function paidInYearCents(payments: readonly PaidRow[], vendorId: string, date: string, home: string): number {
  const year = date.slice(0, 5);
  return payments.reduce((sum, payment) => {
    if (payment.contactId !== vendorId || payment.direction !== 'made' || payment.status !== 'posted') return sum;
    if (!payment.date?.startsWith(year) || payment.date > date || !Number.isSafeInteger(payment.amountCents)) return sum;
    const currency = payment.currency || home;
    return sum + (currency === home ? payment.amountCents! : convertMinorUnits(payment.amountCents!, payment.exchangeRate || 1, currency, home));
  }, 0);
}
