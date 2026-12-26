/**
 * What each vendor was paid in a US tax year, and what their record holds for a 1099-NEC: the facts behind the readiness
 * report on the screen (src/lib/vendor1099Readiness.ts puts them into words) and the registered report. Payments only: a
 * bill nobody paid is not a payment, and a payment in another currency is counted, never converted.
 */
import { threshold1099CentsFor } from '../../../lib/tax/us1099Thresholds';

export interface ReadinessVendor {
  id: string;
  name: string;
  /** ISO country from the vendor's tax profile, when one is recorded. */
  country?: string;
  address?: string;
  /** The vendor is marked as a 1099 vendor on its own record. */
  is1099?: boolean;
  isForeign?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ReadinessPayment {
  contactId: string;
  contactName?: string;
  date?: string;
  amountCents: number;
  currency?: string;
  direction?: string;
  status?: string;
}

export interface VendorPaid {
  vendorId: string;
  /** null for a vendor whose record is gone; the payment stays */
  vendor: ReadinessVendor | null;
  name: string;
  paidCents: number;
  overThreshold: boolean;
  /** as recorded: shown masked, or only as "recorded" */
  taxId: string;
  addressRecorded: boolean;
  /** ISO country of the tax profile, '' when none is recorded */
  country: string;
}

export interface VendorsPaid {
  thresholdCents: number;
  /** most paid first */
  rows: VendorPaid[];
  /** Vendors with a payment this year that is in another currency, so the total is incomplete. */
  skippedForeignCurrencyPayments: number;
  /** Outgoing payments left out because they are drafts, voids or not outgoing. */
  ignoredPayments: number;
  /** Payments dated outside the tax year. */
  outsideTaxYear: number;
}

export function taxIdOf(vendor: ReadinessVendor | undefined): string {
  // the record itself first (the vendor form and imports write it there), then what older records keep beside it
  for (const place of [vendor as Record<string, unknown> | undefined, vendor?.metadata]) {
    for (const key of ['taxId', 'taxNumber', 'vatNumber', 'ein', 'businessNumber']) {
      const value = place?.[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return '';
}

function countryOf(vendor: ReadinessVendor | undefined): string {
  const country = (vendor?.metadata?.taxPlace as { country?: unknown } | null | undefined)?.country;
  return typeof country === 'string' && /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : '';
}

export function vendorsPaid1099({ vendors: list, payments, taxYear, homeCurrency }: {
  vendors: readonly ReadinessVendor[]; payments: readonly ReadinessPayment[]; taxYear: number; homeCurrency: string;
}): VendorsPaid {
  const thresholdCents = threshold1099CentsFor('1099-NEC', taxYear);
  const vendors = new Map<string, ReadinessVendor>();
  for (const vendor of list) if (vendor?.id && !vendors.has(vendor.id)) vendors.set(vendor.id, vendor);

  const paid = new Map<string, { cents: number; name: string }>();
  let ignoredPayments = 0, outsideTaxYear = 0, skippedForeignCurrencyPayments = 0;
  for (const payment of payments) {
    if (!payment || !Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0) { ignoredPayments++; continue; }
    if ((payment.direction && payment.direction !== 'made') || (payment.status && payment.status !== 'posted')) { ignoredPayments++; continue; }
    if (typeof payment.date !== 'string' || !payment.date.startsWith(`${taxYear}-`)) { outsideTaxYear++; continue; }
    if ((payment.currency || homeCurrency).toUpperCase() !== homeCurrency.toUpperCase()) { skippedForeignCurrencyPayments++; continue; }
    const current = paid.get(payment.contactId) || { cents: 0, name: '' };
    current.cents += payment.amountCents;
    current.name = current.name || payment.contactName || '';
    paid.set(payment.contactId, current);
  }

  const rows = [...paid].map(([vendorId, total]): VendorPaid => {
    const vendor = vendors.get(vendorId);
    return {
      vendorId, vendor: vendor ?? null, name: vendor?.name || total.name || vendorId, paidCents: total.cents, overThreshold: total.cents >= thresholdCents,
      taxId: taxIdOf(vendor), addressRecorded: Boolean(vendor?.address?.trim()), country: countryOf(vendor),
    };
  });
  rows.sort((a, b) => b.paidCents - a.paidCents || a.name.localeCompare(b.name) || a.vendorId.localeCompare(b.vendorId));
  return { thresholdCents, rows, skippedForeignCurrencyPayments, ignoredPayments, outsideTaxYear };
}
