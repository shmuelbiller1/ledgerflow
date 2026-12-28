import { useId } from 'react';
import { checkVatNumber, vatFormatWarning } from '../../../areas/tax/domain/tax/vatNumberFormat';
import ExpandableSection from '../../ui/ExpandableSection';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

/** Optional, local-only guidance for an explicitly recorded VAT registration country. */
export default function VatNumberHelp({ value, country }: { value: string; country: string }) {
  const t = useArea(settingsWords);
  const helpId = useId();
  const check = checkVatNumber(value, country);
  return <ExpandableSection title={t('vatNumberHelp.euUkVatNumberFormat')} className="min-w-0" summaryDescribedBy={helpId}>
    <p id={helpId} className="text-sm text-[var(--muted)]">{t('vatNumberHelp.usesRegistrationCountryBelowNot')}</p>
    <p role="status" className="text-sm break-words">
      {vatFormatWarning(check) || (check.status === 'valid-format'
        ? <>{fillNodes(t('taxIdentifierHelp.formatMatchesRegistrationNotVerified'), { masked: <bdi dir="ltr">{check.masked}</bdi> })}</>
        : t('vatNumberHelp.enterRegistrationNumberAboveSupported'))}
    </p>
  </ExpandableSection>;
}
