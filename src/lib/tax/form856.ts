import { taxWords } from '../../locales/areas/tax-words';
import { isWithholdingPayment, withheldFromVendors, YMD, type WithheldFromVendor as Form856Row, type WithholdingPayment as Form856Payment } from '../../areas/reports/domain/withheldFromVendors';
/**
 * A-23 (PLAN IL-5): the yearly report of tax withheld at source from vendor payments — Israel's
 * Form 856 (טופס 856). The report lists, per vendor for one tax year: what was paid, what was
 * withheld and the certificate number(s) the payments relied on, so a person can fill the form and
 * hand the vendor their certificate.
 *
 * Read-only arithmetic over recorded payments (withheldCents/withholdingRatePercent/
 * withholdingCertificate, landed 11 Oct). Nothing is filed, nothing is posted, and a payment
 * without a certificate number is reported as needing attention rather than guessed. Pure.
 */

export type { WithholdingPayment as Form856Payment, WithheldFromVendor as Form856Row } from '../../areas/reports/domain/withheldFromVendors';

export interface Form856Summary {
  vendors: number;
  payments: number;
  paidCents: number;
  withheldCents: number;
  missingCertificates: number;
}

/** The tax year a payment belongs to (empty when the date is not a date). */
export function form856Year(date: string): string {
  return YMD.test(String(date).slice(0, 10)) ? String(date).slice(0, 4) : '';
}

export const isForm856Payment = isWithholdingPayment;

/** The report rows for one year, by vendor name. */
export const form856Rows = (payments: Form856Payment[], year: string): Form856Row[] => withheldFromVendors(payments, date => form856Year(date) === year);

export function form856Summary(rows: Form856Row[]): Form856Summary {
  return {
    vendors: rows.length,
    payments: rows.reduce((s, r) => s + r.payments, 0),
    paidCents: rows.reduce((s, r) => s + r.paidCents, 0),
    withheldCents: rows.reduce((s, r) => s + r.withheldCents, 0),
    missingCertificates: rows.reduce((s, r) => s + r.missingCertificates, 0),
  };
}

/**
 * What a person still has to collect before the form is complete, in the order it matters:
 * certificate numbers for payments that lack them, then vendors with no tax id on the record.
 */
export function form856Notes(rows: Form856Row[]): string[] {
  const notes: string[] = [];
  const missing = rows.reduce((s, r) => s + r.missingCertificates, 0);
  if (missing) notes.push(missing === 1 ? taxWords.t('form856.1PaymentYearHaveNo') : taxWords.t('form856.paymentsYearHaveNoCertificate', { missing }));
  const noTaxId = rows.filter(r => !r.taxId);
  if (noTaxId.length) notes.push(noTaxId.length === 1 ? taxWords.t('form856.1VendorHasNoTax', { noTaxId: noTaxId.map(r => r.name).join(', ') }) : taxWords.t('form856.vendorsHaveNoTaxId', { count: noTaxId.length, noTaxId: noTaxId.map(r => r.name).join(', ') }));
  if (!notes.length && rows.length) notes.push(taxWords.t('form856.everyReportedPaymentHasCertificate'));
  return notes;
}

export const FORM_856_CSV_HEADERS = ['Vendor', 'Tax id', 'Payments', 'Paid', 'Base', 'Withheld', 'Effective rate %', 'Certificates', 'Months', 'Missing certificates'];

export function form856CsvRows(rows: Form856Row[]): Array<Array<string | number>> {
  return rows.map(r => [
    // currency-fixed: ILS (Form 856 is an Israeli filing, in shekels by law)
    r.name, r.taxId, r.payments, r.paidCents / 100, r.baseCents / 100, r.withheldCents / 100, // currency-fixed: ILS (Form 856)
    r.effectiveRatePercent, r.certificates.join(' '), r.months.join(' '), r.missingCertificates,
  ]);
}
