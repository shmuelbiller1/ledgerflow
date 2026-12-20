import { useId } from 'react';
import { checkVatNumber, vatFormatWarning } from '../../../lib/tax/vatNumberFormat';
import ExpandableSection from '../../ui/ExpandableSection';

/** Optional, local-only guidance for an explicitly recorded VAT registration country. */
export default function VatNumberHelp({ value, country }: { value: string; country: string }) {
  const helpId = useId();
  const check = checkVatNumber(value, country);
  return <ExpandableSection title="EU / UK VAT number format" className="min-w-0" summaryDescribedBy={helpId}>
    <p id={helpId} className="text-sm text-[var(--muted)]">Uses the registration country below, not the books’ country or a guessed number prefix. This local format check does not verify issuance, ownership, active registration or a checksum. No VIES/HMRC lookup is made. It does not change the number, block saving, or determine tax treatment. EU / UK tax calculations and filing are not verified.</p>
    <p role="status" className="text-sm break-words">
      {vatFormatWarning(check) || (check.status === 'valid-format'
        ? <>Format matches: <bdi dir="ltr">{check.masked}</bdi>. Registration is not verified.</>
        : 'Enter a registration number above and a supported EU / UK registration country below to check its format.')}
    </p>
  </ExpandableSection>;
}
