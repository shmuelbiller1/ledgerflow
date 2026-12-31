/**
 * Tax held back from what vendors were paid, vendor by vendor: the facts behind the yearly Form 856 worksheet
 * (src/areas/tax/domain/tax/form856.ts) and the registered report. Recorded payments only; nothing is filed, posted or guessed.
 */
/** One recorded payment (the part of Payment the report reads). */
export interface WithholdingPayment {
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

export interface WithheldFromVendor {
  contactId: string;
  name: string;
  taxId: string;
  payments: number;
  /** everything paid to this vendor in the period */
  paidCents: number;
  /** the VAT-inclusive gross the rate applied to (IL-02: VAT is not taken off) */
  baseCents: number;
  withheldCents: number;
  /** the effective rate over the period: withheld ÷ base, two decimals */
  effectiveRatePercent: number;
  /** the certificate numbers seen, in first-seen order */
  certificates: string[];
  /** months (YYYY-MM) in which money was paid */
  months: string[];
  /** payments with no certificate number recorded */
  missingCertificates: number;
}

export const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A payment the report includes: money out to a vendor, not voided, with tax withheld on it or made
 * under a recorded 0% exemption certificate — covered payments are reported even at 0% (IL-02).
 * A voided payment's cash and withholding lines were reversed, so it was never paid (IL-01).
 */
export function isWithholdingPayment(payment: WithholdingPayment): boolean {
  if (payment.direction === 'received' || payment.status === 'void') return false;
  return Number(payment.withheldCents) > 0 || payment.withholdingRatePercent === 0;
}

/** The payments whose day the caller counts, by vendor name. */
export function withheldFromVendors(payments: readonly WithholdingPayment[], counts: (date: string) => boolean): WithheldFromVendor[] {
  const rows = new Map<string, WithheldFromVendor>();
  for (const payment of payments) {
    if (!isWithholdingPayment(payment) || !counts(payment.date)) continue;
    const row = rows.get(payment.contactId) || {
      contactId: payment.contactId, name: payment.contactName || payment.contactId, taxId: payment.contactTaxId || '',
      payments: 0, paidCents: 0, baseCents: 0, withheldCents: 0, effectiveRatePercent: 0, certificates: [], months: [], missingCertificates: 0,
    };
    if (!row.taxId && payment.contactTaxId) row.taxId = payment.contactTaxId;
    row.payments += 1;
    row.paidCents += payment.amountCents;
    row.baseCents += Math.max(0, payment.amountCents);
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
    .map(row => ({ ...row, effectiveRatePercent: row.baseCents > 0 ? Math.round((row.withheldCents / row.baseCents) * 10_000) / 100 : 0 })) // currency-fixed: ratio (withheld ÷ base, as a percent, not an amount)
    .sort((a, b) => a.name.localeCompare(b.name));
}
