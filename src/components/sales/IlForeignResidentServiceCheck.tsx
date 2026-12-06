/**
 * A-164: Israel VAT Law 5736-1975 §30(a)(5), §30(c), and VAT Regulations §12A interactive
 * calculation checklist for outbound services to a foreign resident (תושב חוץ).
 */
import React, { useMemo, useState } from 'react';
import { evaluateIlForeignResidentService } from '../../lib/tax/ilForeignResidentServices';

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
    <details className="mt-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2.5 text-xs text-[var(--muted)]">
      <summary className="cursor-pointer font-semibold text-[var(--text)]">
        Check §30(a)(5) / Reg. §12A zero-rating for services to a foreign resident
      </summary>
      <div className="mt-2 space-y-1.5">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={hasIsraeliBeneficiary}
            onChange={e => setHasIsraeliBeneficiary(e.target.checked)}
          />
          <span>An Israeli resident in Israel also benefits from the service (§30(a)(5) proviso)</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={tiesToAssetInIsrael}
            onChange={e => setTiesToAssetInIsrael(e.target.checked)}
          />
          <span>Service relates to an asset situated in Israel (§30(a)(5))</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={managedInIsrael}
            onChange={e => setManagedInIsrael(e.target.checked)}
          />
          <span>Recipient’s business or activity is managed in Israel (§30(c))</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={isTourismSection30a8}
            onChange={e => setIsTourismSection30a8(e.target.checked)}
          />
          <span>Inbound tourism / hospitality service governed by §30(a)(8)</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={hasWrittenAgreement}
            onChange={e => setHasWrittenAgreement(e.target.checked)}
          />
          <span>Written agreement naming foreign resident &amp; foreign address kept (Reg. §12A(a))</span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={hasForeignPaymentDocs}
            onChange={e => setHasForeignPaymentDocs(e.target.checked)}
          />
          <span>Foreign-resident declaration &amp; payment documentation kept (Reg. §12A(a)-(b))</span>
        </label>

        <div className="pt-1 text-[var(--text)]">
          {result.eligibleForZeroRate ? (
            <p>
              Calculation (unreviewed): qualifies for <strong>0% zero-rated</strong> under VAT Law §30(a)(5).{' '}
              {hasZeroCode && (
                <button
                  type="button"
                  onClick={() => onUseRate(0, 'zero_rated')}
                  className="underline font-semibold"
                >
                  Apply 0% zero-rated
                </button>
              )}
            </p>
          ) : (
            <div className="space-y-1">
              <p className="text-amber-600 font-medium">
                Calculation: §30(a)(5) zero-rating blocked — standard VAT{' '}
                {result.ordinaryRate !== undefined ? pct(result.ordinaryRate) : ''} applies:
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
                  Apply standard {pct(result.ordinaryRate)}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
