/**
 * A-188: which vendors are far enough along to prepare a US 1099 at year end, and what is missing.
 *
 * Read-only and honest about what a workspace record can prove:
 * - "paid this year" is the sum of posted outgoing payments in the home currency; a payment in
 *   another currency is counted and never converted, and bills that were never paid are not a
 *   payment (the money rule: an invoice is not a payment).
 * - the tax-ID column is a mask of a recorded value, never the value itself, and a recorded value
 *   is not proof that the number is correct or that the vendor is a US person.
 * - this workspace has no W-9 field, so the report does not claim a form is on file; it says the
 *   form is not recorded here and leaves that decision to the owner.
 * The threshold itself comes from the existing 1099 table (`threshold1099CentsFor`), so the report
 * and the 1099 preview read one number.
 */
import { vendorsPaid1099, type ReadinessPayment, type ReadinessVendor } from '../areas/reports/domain/vendorsPaid1099';
import { assertTaxYear } from '../areas/tax/domain/tax/us1099Preview';
import { maskRecordedTaxId } from '../areas/tax/domain/vendorTaxRecords';
import { taxWords } from '../locales/areas/tax-words';

export type { ReadinessPayment, ReadinessVendor };

export type ReadinessState = 'needs-tax-details' | 'over-threshold' | 'below-threshold';

export interface VendorReadinessRow {
  vendorId: string;
  vendor: string;
  country: string;
  /** Whole cents paid this year in the home currency. */
  paidCents: number;
  thresholdCents: number;
  overThreshold: boolean;
  taxId: { recorded: boolean; masked: string; raw: string };
  addressRecorded: boolean;
  w9Recorded: boolean;
  state: ReadinessState;
  /** What a person should look at before the form is prepared. */
  missing: string[];
}

export interface VendorReadinessReport {
  taxYear: number;
  thresholdCents: number;
  rows: VendorReadinessRow[];
  /** Vendors with a payment this year that is in another currency, so the total is incomplete. */
  skippedForeignCurrencyPayments: number;
  /** Outgoing payments left out because they are drafts, voids or not outgoing. */
  ignoredPayments: number;
  /** Vendors paid this year but not marked as 1099 vendors — flagged, never hidden. */
  unmarkedWithPayments: number;
  /** Payments dated outside the tax year. */
  outsideTaxYear: number;
}

export function vendor1099Readiness(input: {
  vendors: readonly ReadinessVendor[];
  payments: readonly ReadinessPayment[];
  taxYear: number;
  homeCurrency: string;
}): VendorReadinessReport {
  const { taxYear } = input;
  assertTaxYear(taxYear);
  const { rows: paid, thresholdCents, ...left } = vendorsPaid1099(input);
  const rows = paid.map(({ vendorId, vendor, name, paidCents, overThreshold, taxId, addressRecorded, country }): VendorReadinessRow => {
    const missing: string[] = [];
    if (!vendor) missing.push(taxWords.t('vendor1099Readiness.vendorRecordNotLoadedRemoved'));
    if (!taxId) missing.push(taxWords.t('vendor1099Readiness.noTaxIdRecordedVendor'));
    if (!addressRecorded) missing.push(taxWords.t('vendor1099Readiness.noAddressRecordedVendor'));
    if (vendor && !vendor.is1099 && !vendor.isForeign) missing.push(taxWords.t('vendor1099Readiness.vendorNotMarkedAs1099'));
    if (!country) missing.push(taxWords.t('vendor1099Readiness.noTaxCountryRecordedUs'));
    missing.push(taxWords.t('vendor1099Readiness.noW9TaxForm'));
    return {
      vendorId, vendor: name, country: country || taxWords.t('vendor1099Readiness.notRecorded'), paidCents, thresholdCents, overThreshold,
      taxId: { recorded: Boolean(taxId), masked: maskRecordedTaxId(taxId), raw: '' },
      addressRecorded, w9Recorded: false,
      state: overThreshold ? (taxId && addressRecorded ? 'over-threshold' : 'needs-tax-details') : 'below-threshold',
      missing,
    };
  });
  const unmarkedWithPayments = paid.filter(({ vendor }) => vendor && !vendor.is1099 && !vendor.isForeign).length;
  return { taxYear, thresholdCents, rows, ...left, unmarkedWithPayments };
}

export const VENDOR_1099_CSV_HEADERS = [
  'Tax year', 'Vendor', 'Vendor id', 'Tax country', 'Paid (home currency)', 'Threshold', 'Over threshold',
  'Tax ID', 'Address recorded', 'W-9 recorded', 'Readiness', 'What to check',
];

/** The CSV never carries a full tax ID: the mask is what the screen shows. */
export function vendor1099CsvRows(report: VendorReadinessReport): Array<Array<string>> {
  return report.rows.map(row => [
    String(report.taxYear), row.vendor, row.vendorId, row.country,
    // currency-fixed: USD (IRS form 1099)
    (row.paidCents / 100).toFixed(2), (row.thresholdCents / 100).toFixed(2), row.overThreshold ? 'Yes' : 'No',
    row.taxId.masked || 'Not recorded', row.addressRecorded ? 'Yes' : 'No', 'No',
    row.state, row.missing.join(' '),
  ]);
}
