import React from 'react';
import { exemptionOn } from '../../areas/tax/domain/taxExemption';
import type { TaxJurisdictionPart } from '../../areas/tax/domain/tax/resolveLineTax';
import TaxPlaceSuggestion from './TaxPlaceSuggestion';
import AllocationNumberField from './AllocationNumberField';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

/**
 * On an invoice (T-05): the customer is tax-exempt, with the certificate's number, and a button to
 * charge no tax while tax is charged; or their certificate ran out, so tax is charged again.
 */
export default function TaxExemptionNotice({ customer, date, charging, onNoTax, lineLabels, lineCategories, currentRate = 0, currentTreatment, salesTreatments, onUseRate, allocation }: {
  customer?: { id?: string; name?: string; metadata?: unknown; address?: string } | null;
  date: string;
  /** whether the invoice charges tax now */
  charging: boolean;
  onNoTax: () => void;
  /** PLAN §6: the first line's labels (its entity), what the invoice charges now and how to change it */
  lineLabels?: Record<string, string>;
  currentRate?: number;
  /** CON-1: each line's item tax category ('' for an item with none, null for a line with no item) */
  lineCategories?: Array<string | null | undefined>;
  /** CON-3: the current code's treatment and the treatments the workspace has sales codes for */
  currentTreatment?: string;
  salesTreatments?: string[];
  onUseRate?: (rate: number, treatment?: 'zero_rated' | 'exempt', parts?: TaxJurisdictionPart[], source?: string) => void;
  /** IL-6: the invoice's figures and its allocation number */
  allocation?: { netCents: number; taxCents: number; currency: string; exchangeRate?: number; value: string; onChange: (value: string) => void };
}) {
  const t = useArea(salesWords);
  const found = exemptionOn(customer, date);
  const suggestion = <>
    {onUseRate && <TaxPlaceSuggestion customer={customer} date={date} lineLabels={lineLabels} lineCategories={lineCategories} currentRate={currentRate} currentTreatment={currentTreatment} salesTreatments={salesTreatments} exempt={found?.state === 'exempt'} onUseRate={onUseRate} />}
    {allocation && <AllocationNumberField customer={customer} date={date} {...allocation} />}
  </>;
  if (!found) return suggestion;
  const { state, certificate } = found;
  if (state === 'expired') {
    return <><p role="status" className="text-xs text-[var(--warn)]">{t('taxExemptionNotice.theirTaxExemptionCertificateRan', { number: certificate.number, expires: certificate.expires ?? '' })}</p>{suggestion}</>;
  }
  return (
    <><p role="status" className="text-xs text-[var(--muted)]">
      {certificate.expires ? t('taxExemptionNotice.taxExemptCertificateGoodUntil', { number: certificate.number, expires: certificate.expires }) : t('taxExemptionNotice.taxExemptCertificate', { number: certificate.number })}
      {charging && <> <button type="button" onClick={onNoTax} className="underline font-semibold text-[var(--text)]">{t('taxExemptionNotice.chargeNoTax')}</button></>}
    </p>{suggestion}</>
  );
}
