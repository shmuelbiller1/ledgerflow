import { taxWords } from '../../locales/areas/tax-words';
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

/** One recorded payment (the part of Payment the report reads). */
export interface Form856Payment {
  id: string;
  date: string;
  /** received = from a customer; made = to a vendor (only 'made' counts here) */
  direction?: 'received' | 'made';
  contactId: string;
  contactName?: string;
  /** the vendor's tax id as recorded, when the workspace has it */
  contactTaxId?: string;
  /** the gross payment, VAT included — the base withholding applies to (record 60 field 11) */
  amountCents: number;
  /** VAT inside the payment, when the workspace knows it (shown for review; not taken off the base) */
  vatCents?: number;
  /** a voided payment was never made: it leaves the report (IL-01) */
  status?: string;
  withheldCents?: number;
  withholdingRatePercent?: number;
  withholdingCertificate?: string;
}

export interface Form856Row {
  contactId: string;
  name: string;
  taxId: string;
  payments: number;
  /** everything paid to this vendor in the year */
  paidCents: number;
  /** the VAT-inclusive gross the rate applied to (IL-02: VAT is not taken off) */
  baseCents: number;
  withheldCents: number;
  /** the effective rate over the year: withheld ÷ base, two decimals */
  effectiveRatePercent: number;
  /** the certificate numbers seen, in first-seen order */
  certificates: string[];
  /** months (YYYY-MM) in which money was paid */
  months: string[];
  /** payments in the year with no certificate number recorded */
  missingCertificates: number;
}

export interface Form856Summary {
  vendors: number;
  payments: number;
  paidCents: number;
  withheldCents: number;
  missingCertificates: number;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** The tax year a payment belongs to (empty when the date is not a date). */
export function form856Year(date: string): string {
  return YMD.test(String(date).slice(0, 10)) ? String(date).slice(0, 4) : '';
}

/**
 * A payment the report includes: money out to a vendor, not voided, with tax withheld on it or made
 * under a recorded 0% exemption certificate — covered payments are reported even at 0% (IL-02).
 * A voided payment's cash and withholding lines were reversed, so it was never paid (IL-01).
 */
export function isForm856Payment(payment: Form856Payment): boolean {
  if (payment.direction === 'received' || payment.status === 'void') return false;
  return Number(payment.withheldCents) > 0 || payment.withholdingRatePercent === 0;
}

/** The report rows for one year (default: the year of `onDate`), by vendor name. */
export function form856Rows(payments: Form856Payment[], year: string): Form856Row[] {
  const rows = new Map<string, Form856Row>();
  for (const payment of payments) {
    if (!isForm856Payment(payment) || form856Year(payment.date) !== year) continue;
    const base = Math.max(0, payment.amountCents);
    const row = rows.get(payment.contactId) || {
      contactId: payment.contactId, name: payment.contactName || payment.contactId, taxId: payment.contactTaxId || '',
      payments: 0, paidCents: 0, baseCents: 0, withheldCents: 0, effectiveRatePercent: 0, certificates: [], months: [], missingCertificates: 0,
    };
    if (!row.taxId && payment.contactTaxId) row.taxId = payment.contactTaxId;
    row.payments += 1;
    row.paidCents += payment.amountCents;
    row.baseCents += base;
    row.withheldCents += Number(payment.withheldCents) || 0;
    const certificate = String(payment.withholdingCertificate || '').trim();
    if (certificate) { if (!row.certificates.includes(certificate)) row.certificates.push(certificate); }
    else row.missingCertificates += 1;
    const month = String(payment.date).slice(0, 7);
    if (YMD.test(String(payment.date).slice(0, 10)) && !row.months.includes(month)) row.months.push(month);
    rows.set(payment.contactId, row);
  }
  return [...rows.values()]
    // a ratio, not money: withheld ÷ base, as a percentage with two decimals
    .map(row => ({ ...row, effectiveRatePercent: row.baseCents > 0 ? Math.round((row.withheldCents / row.baseCents) * 10_000) / 100 : 0 })) // currency-fixed: ratio (withheld ÷ base, as a percent, not money)
    .sort((a, b) => a.name.localeCompare(b.name));
}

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
