import { useId, useState } from 'react';
import { checkIsraeliIdentifier, israeliIdentifierWarning } from '../../../areas/tax/domain/tax/israeliIdentifiers';
import { checkUsTaxId, usTaxIdWarning } from '../../../areas/tax/domain/tax/usTaxIdFormat';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

type Format = '' | 'identity' | 'company' | 'ein' | 'ssn';

/** Optional local guidance: never infers an ID type or changes the registration. */
export default function TaxIdentifierHelp({ value }: { value: string }) {
  const t = useArea(settingsWords);
  const [format, setFormat] = useState<Format>('');
  const helpId = useId();
  const check = format === 'identity' || format === 'company'
    ? checkIsraeliIdentifier(value, format)
    : format ? checkUsTaxId(value, format) : null;
  const warning = !format ? null : format === 'identity' || format === 'company'
    ? israeliIdentifierWarning(checkIsraeliIdentifier(value, format))
    : usTaxIdWarning(checkUsTaxId(value, format));
  return <div className="space-y-2 min-w-0">
    <label className="block">{t('taxIdentifierHelp.checkNumberAs')}
      <select className="input-field min-h-11 w-full rounded border bg-[var(--surface)] px-2"
        value={format} aria-describedby={helpId} onChange={event => setFormat(event.target.value as Format)}>
        <option value="">{t('taxIdentifierHelp.noFormatCheck')}</option>
        <option value="identity">{t('taxIdentifierHelp.israeliIdentityNumber')}</option>
        <option value="company">{t('taxIdentifierHelp.israeliCompanyNumber')}</option>
        <option value="ein">{t('taxIdentifierHelp.usEin')}</option>
        <option value="ssn">{t('taxIdentifierHelp.usSsn')}</option>
      </select>
    </label>
    <p id={helpId} className="text-sm text-[var(--muted)]">{t('taxIdentifierHelp.chooseIdentifierTypeFromYour')}</p>
    <p role="status" className="text-sm break-words">
      {warning || (check?.state === 'valid-format'
        ? <>{fillNodes(t('taxIdentifierHelp.formatMatchesRegistrationNotVerified'), { masked: <bdi dir="ltr">{check.masked}</bdi> })}</>
        : format ? t('taxIdentifierHelp.enterRegistrationNumberAboveCheck') : '')}
    </p>
  </div>;
}
