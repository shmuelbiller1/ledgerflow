/**
 * E-10: conservative 1099 draft review from already-aggregated, verified payments.
 * Not an IRS paper filing form or compliant IRIS upload. Payer/recipient TINs,
 * state data, corrections and other specialized boxes require the tax workflow.
 * Thresholds come from the dated table in us1099Thresholds (IRS 1099-MISC/NEC instructions).
 */
import { threshold1099CentsFor } from './us1099Thresholds';
import { taxWords } from '../../../../locales/areas/tax-words';

export type Form1099Kind = '1099-NEC' | '1099-MISC';
export type Form1099Box = '1a' | '1' | '2' | '3' | '10';
export interface Form1099Total {
  vendorId: string;
  vendorName: string;
  form: Form1099Kind;
  box: Form1099Box;
  paidCents: number;
  tinLastFour?: string; // never store a complete TIN in this preview
}
export interface Form1099Draft {
  vendorId: string;
  vendorName: string;
  form: Form1099Kind;
  box: Form1099Box;
  amountCents: number;
  thresholdCents: number;
  taxYear: number;
  tinLastFour?: string;
  needsTaxDetails: true;
}
export interface Form1096Draft {
  form: Form1099Kind;
  taxYear: number;
  forms: number;
  totalCents: number;
}
export interface Form1099Preview {
  forms: Form1099Draft[];
  form1096: Form1096Draft[];
  excluded: number;
  /** Deliberately not an official IRS/IRIS filing export. */
  filingReady: false;
}
export const US1099_THRESHOLDS = [
  { validFrom: '1900-01-01', validTo: '2025-12-31', necCents: 60000, miscOrdinaryCents: 60000, source: 'https://www.irs.gov/businesses/small-businesses-self-employed/am-i-required-to-file-a-form-1099-or-other-information-return' },
  { validFrom: '2026-01-01', validTo: '2026-12-31', necCents: 200000, miscOrdinaryCents: 200000, source: 'https://www.irs.gov/instructions/i1099mec' },
] as const;
/**
 * The floor for a form and box in a year, read from the dated table (us1099Thresholds) so the product has
 * one answer. Special 1099-MISC royalty and attorney gross-proceeds boxes do not use the ordinary threshold.
 * AR-05 (audit #1002): a year with no published threshold throws — it is never extrapolated.
 */
export function assertTaxYear(year: number): void {
  if (!Number.isInteger(year) || year < 2020 || year > 2099) throw new Error(taxWords.t('us1099Preview.unsupported1099TaxYear'));
}
export function threshold1099Cents(year: number, form: Form1099Kind, box: Form1099Box): number {
  assertTaxYear(year);
  if (form === '1099-NEC') {
    if (box !== '1a') throw new Error(taxWords.t('us1099Preview.1099NecBoxMustBe'));
    return threshold1099CentsFor('1099-NEC', year);
  }
  if (box === '2') return threshold1099CentsFor('1099-MISC-royalties', year);
  if (box === '10') return threshold1099CentsFor('1099-MISC-attorney', year);
  if (box !== '1' && box !== '3') throw new Error(taxWords.t('us1099Preview.unsupported1099MiscBox'));
  return threshold1099CentsFor('1099-MISC-ordinary', year);
}
export function build1099Preview(totals: readonly Form1099Total[], taxYear: number): Form1099Preview {
  // validate the year even for empty input; a threshold is required only for the boxes actually present
  // (a 2027 royalty-only preview has its $10 floor while the ordinary NEC floor is not yet published)
  assertTaxYear(taxYear);
  const grouped = new Map<string, Form1099Total>();
  for (const total of totals) {
    if (!total.vendorId || !total.vendorName.trim() || !Number.isSafeInteger(total.paidCents) || total.paidCents < 0)
      throw new Error(taxWords.t('us1099Preview.invalid1099VendorWholeCent'));
    threshold1099Cents(taxYear, total.form, total.box);
    if (total.tinLastFour !== undefined && !/^\d{4}$/.test(total.tinLastFour))
      throw new Error(taxWords.t('us1099Preview.onlyFinalFourTinDigits'));
    const key = JSON.stringify([total.form, total.box, total.vendorId]);
    const current = grouped.get(key);
    const paidCents = (current?.paidCents || 0) + total.paidCents;
    if (!Number.isSafeInteger(paidCents)) throw new Error(taxWords.t('us1099Preview.1099TotalExceedsSafeCent'));
    grouped.set(key, { ...total, paidCents });
  }
  const forms: Form1099Draft[] = [];
  let excluded = 0;
  for (const row of grouped.values()) {
    const thresholdCents = threshold1099Cents(taxYear, row.form, row.box);
    if (row.paidCents < thresholdCents) { excluded++; continue; }
    forms.push({ vendorId: row.vendorId, vendorName: row.vendorName, form: row.form, box: row.box, amountCents: row.paidCents, thresholdCents, taxYear, tinLastFour: row.tinLastFour, needsTaxDetails: true });
  }
  forms.sort((a, b) => a.form.localeCompare(b.form) || a.vendorName.localeCompare(b.vendorName) || a.vendorId.localeCompare(b.vendorId));
  const form1096: Form1096Draft[] = (['1099-NEC', '1099-MISC'] as const).map(form => {
    const rows = forms.filter(row => row.form === form);
    // AR-06 (audit #1002): one payee's boxes of one form are one form (rent and royalties on one MISC)
    return { form, taxYear, forms: new Set(rows.map(row => row.vendorId)).size, totalCents: rows.reduce((sum, row) => sum + row.amountCents, 0) };
  });
  return { forms, form1096, excluded, filingReady: false };
}
/** Financial reconciliation data only. This CSV is NOT an IRIS portal template. */
export function us1099ReviewCsvRows(preview: Form1099Preview): Array<Array<string | number>> {
  // currency-fixed: USD (IRS form 1099)
  return preview.forms.map(row => [row.taxYear, row.form, row.box, row.vendorId, row.vendorName, row.tinLastFour ? '****' + row.tinLastFour : 'MISSING', (row.amountCents / 100).toFixed(2), 'REVIEW ONLY — NOT IRIS']);
}
