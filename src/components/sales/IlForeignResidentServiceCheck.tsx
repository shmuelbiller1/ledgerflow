/**
 * A-164: Israel VAT Law 5736-1975 §30(a)(5), §30(c), and VAT Regulations §12A interactive
 * calculation checklist for outbound services to a foreign resident (תושב חוץ).
 */
import React, { useMemo, useState } from 'react';
import { evaluateIlForeignResidentService } from '../../areas/tax/domain/tax/ilForeignResidentServices';
import ExpandableSection from '../ui/ExpandableSection';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

const pct = (rate: number) => `${Math.round(rate * 100000) / 1000}%`;

export interface IlForeignResidentServiceCheckProps {
  date: string;
  buyerCountry?: string;
  salesTreatments?: string[];
  onUseRate: (rate: number, treatment?: 'zero_rated' | 'exempt') => void;
}

export function IlForeignResidentServiceCheck({
  date,
  buyerCountry,
  salesTreatments,
  onUseRate,
}: IlForeignResidentServiceCheckProps) {
  const t = useArea(salesWords);
  const [hasIsraeliBeneficiary, setHasIsraeliBeneficiary] = useState(false);
  const [tiesToAssetInIsrael, setTiesToAssetInIsrael] = useState(false);
  const [isTourismSection30a8, setIsTourismSection30a8] = useState(false);
  const [managedInIsrael, setManagedInIsrael] = useState(false);
  const [hasWrittenAgreement, setHasWrittenAgreement] = useState(true);
  const [hasForeignPaymentDocs, setHasForeignPaymentDocs] = useState(true);

  const result = useMemo(
    () =>
      evaluateIlForeignResidentService({
        date,
        netAmountMinor: 10_000,
        currency: 'ILS',
        buyerCountry,
        isManagedOutsideIsrael: !managedInIsrael,
        hasIsraeliBeneficiary,
        tiesToAssetInIsrael,
        isTourismSection30a8,
        hasWrittenAgreement,
        hasForeignPaymentDocs,
      }),
    [
      date,
      buyerCountry,
      managedInIsrael,
      hasIsraeliBeneficiary,
      tiesToAssetInIsrael,
      isTourismSection30a8,
      hasWrittenAgreement,
      hasForeignPaymentDocs,
    ],
  );

  const hasZeroCode = !salesTreatments || salesTreatments.includes('zero_rated');

  return (
    <ExpandableSection title={t('ilForeignResidentServiceCheck.check305Reg12a')} className="mt-1.5 bg-[var(--panel)] text-xs text-[var(--muted)]">
      <div className="space-y-1.5">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={hasIsraeliBeneficiary}
            onChange={e => setHasIsraeliBeneficiary(e.target.checked)}
          />
          <span>{t('ilForeignResidentServiceCheck.israeliResidentIsraelAlsoBenefits')}</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={tiesToAssetInIsrael}
            onChange={e => setTiesToAssetInIsrael(e.target.checked)}
          />
          <span>{t('ilForeignResidentServiceCheck.serviceRelatesAssetSituatedIsrael')}</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={managedInIsrael}
            onChange={e => setManagedInIsrael(e.target.checked)}
          />
          <span>{t('ilForeignResidentServiceCheck.recipientsBusinessActivityManagedIsrael')}</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={isTourismSection30a8}
            onChange={e => setIsTourismSection30a8(e.target.checked)}
          />
          <span>{t('ilForeignResidentServiceCheck.inboundTourismHospitalityServiceGoverned')}</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={hasWrittenAgreement}
            onChange={e => setHasWrittenAgreement(e.target.checked)}
          />
          <span>{t('ilForeignResidentServiceCheck.writtenAgreementNamingForeignResident')}</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={hasForeignPaymentDocs}
            onChange={e => setHasForeignPaymentDocs(e.target.checked)}
          />
          <span>{t('ilForeignResidentServiceCheck.foreignResidentDeclarationPaymentDocumentation')}</span>
        </label>

        <div className="pt-1 text-[var(--text)]">
          {result.eligibleForZeroRate ? (
            <p>
              {fillNodes(t('ilForeignResidentServiceCheck.calculationUnreviewedQualifiesUnderVat'), { zeroRated: <strong>{t('ilForeignResidentServiceCheck.zeroRated')}</strong> })}{' '}
              {hasZeroCode && (
                <button
                  type="button"
                  onClick={() => onUseRate(0, 'zero_rated')}
                  className="underline font-semibold"
                >
                  {t('ilForeignResidentServiceCheck.applyzeroRated')}
                </button>
              )}
            </p>
          ) : (
            <div className="space-y-1">
              <p className="text-[var(--warn)] font-medium">
                {t('ilForeignResidentServiceCheck.calculation305ZeroRating', { pct: result.ordinaryRate !== undefined ? pct(result.ordinaryRate) : '' })}
              </p>
              <ul className="list-disc ps-4 text-[var(--muted)]">
                {[...result.disqualifyingReasons, ...result.missingReg12ADocs].map(reason => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              {result.ordinaryRate !== undefined && (
                <button
                  type="button"
                  onClick={() => onUseRate(result.ordinaryRate!)}
                  className="underline font-semibold text-[var(--text)]"
                >
                  {t('ilForeignResidentServiceCheck.applyStandard', { pct: pct(result.ordinaryRate) })}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </ExpandableSection>
  );
}
