import React, { useEffect, useId, useRef, useState } from 'react';
import { formatCurrency } from '../../lib/utils';
import { calculateDocumentTax } from '../../lib/documentMath';
import { withheldCents, withholdingOn } from '../../lib/tax/withholding';
import type { DocumentTaxInput } from '../../lib/documentMath';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';

export interface Withholding { withheldCents: number; ratePercent: number; certificate?: string }

/**
 * Tax withheld at source on a payment to a vendor (PLAN IL-5): the rate from the vendor's
 * certificate (Vendors → Edit) or typed here, on the part of each bill paid that is not VAT. The
 * vendor gets the rest; the server books the withheld tax as owed. Home currency only.
 * ISS-156: a rate taken from the certificate follows the certificate valid on the payment's date — moving the date
 * past its expiry clears it (a rate must then be typed, as on a fresh payment), moving it back brings the rate back.
 * A rate the person typed is theirs: a date change keeps it, a vendor change starts again. The certificate's number
 * is sent only with its own rate.
 */
export default function WithholdingField({ vendor, date, allocations, bills, currency, onChange, onUserEdit }: {
  vendor?: { metadata?: unknown } | null;
  date: string;
  /** bill id → cents paid on it */
  allocations: Record<string, number>;
  bills: Array<DocumentTaxInput & { id: string; amountCents?: number }>;
  currency: string;
  onChange: (w: Withholding | null) => void;
  onUserEdit?: () => void;
}) {
  const t = useArea(purchases);
  const id = useId();
  const found = withholdingOn(vendor, date);
  const inherited = found?.state === 'good' ? String(found.certificate.ratePercent) : '';
  // what the inherited rate came from: the vendor and the certificate in force on the date
  const source = JSON.stringify([found?.state, found?.certificate.number, found?.certificate.ratePercent]);
  const [rate, setRate] = useState<string>(inherited);
  const [typed, setTyped] = useState(false);
  const [shown, setShown] = useState({ vendor, source });
  if (vendor !== shown.vendor || (source !== shown.source && !typed)) {
    setShown({ vendor, source });
    setRate(inherited);
    setTyped(false);
  } else if (source !== shown.source) {
    setShown({ vendor, source });
  }

  const ratePercent = Number(rate);
  const valid = rate !== '' && Number.isFinite(ratePercent) && ratePercent >= 0 && ratePercent <= 100;
  let paid = 0;
  let vat = 0;
  for (const [billId, cents] of Object.entries(allocations)) {
    const bill = bills.find(b => b.id === billId);
    if (!bill || cents <= 0) continue;
    paid += cents;
    const total = bill.amountCents || 0;
    vat += total > 0 ? Math.round(cents * calculateDocumentTax(bill) / total) : 0;
  }
  const withheld = valid ? withheldCents(paid, vat, ratePercent) : 0;
  const certificate = found?.state === 'good' && ratePercent === found.certificate.ratePercent ? found.certificate.number : undefined;

  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; });
  useEffect(() => {
    onChangeRef.current(withheld > 0 ? { withheldCents: withheld, ratePercent, ...(certificate ? { certificate } : {}) } : null);
  }, [withheld, ratePercent, certificate]);

  return (
    <div className="p-3 rounded-lg border border-[var(--line)] text-xs space-y-1">
      <label htmlFor={id} className="font-semibold text-[var(--text)]">{t('withholdingField.taxWithheldSource')}</label>
      <input id={id} type="number" min="0" max="100" step="0.01" value={rate} onChange={e => { setRate(e.target.value); setTyped(e.target.value !== ''); onUserEdit?.(); }} placeholder="0"
        className="input-field w-24 ms-2 px-2 py-1 bg-[var(--panel)] border border-[var(--line)] rounded-md font-mono text-right" />
      {found?.state === 'good' && <p className="text-[var(--muted)]">{found.certificate.expires ? t('withholdingField.certificateGoodUntil', { number: found.certificate.number || '', ratePercent: found.certificate.ratePercent, expires: found.certificate.expires }) : t('withholdingField.certificate', { number: found.certificate.number || '', ratePercent: found.certificate.ratePercent })}</p>}
      {found?.state === 'expired' && <p role="status" className="text-[var(--warn)]">{t('withholdingField.theirWithholdingCertificateRanOut', { expires: found.certificate.expires ?? '' })}</p>}
      {withheld > 0 && <p role="status">{t('withholdingField.withheldBeforeVatVendorGets', { amount: formatCurrency(withheld, currency), amount2: formatCurrency(paid - vat, currency), amount3: formatCurrency(paid - withheld, currency) })}</p>}
    </div>
  );
}
