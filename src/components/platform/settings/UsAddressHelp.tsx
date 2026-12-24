import { useId, useState } from 'react';
import { parseUsStateAndZip, US_POSTAL_REGIONS, type UsAddressProblem } from '../../../lib/usAddressStateZip';
import ExpandableSection from '../../ui/ExpandableSection';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const problems: Record<UsAddressProblem, string> = {
  get 'no-region'() { return settingsWords.t('usAddressHelp.addRecognizableStateBesideZip'); },
  get 'invalid-region'() { return settingsWords.t('usAddressHelp.reviewStateNameTwoLetter'); },
  get 'invalid-zip'() { return settingsWords.t('usAddressHelp.reviewZipUseFiveDigits'); },
  get 'foreign-country'() { return settingsWords.t('usAddressHelp.addressOutsideUsReviewWithout'); },
  get 'ambiguous-address'() { return settingsWords.t('usAddressHelp.moreThanOneAddressWas'); },
  get 'conflicting-fields'() { return settingsWords.t('usAddressHelp.addressFieldsDisagreeReviewThem'); },
  get 'military-mail'() { return settingsWords.t('usAddressHelp.militaryMailNeedsReviewNo'); },
};

export default function UsAddressHelp({ onUse }: { onUse: (value: { state: string; postalCode: string }) => void }) {
  const t = useArea(settingsWords);
  const [address, setAddress] = useState('');
  const helpId = useId(), addressId = useId();
  const result = parseUsStateAndZip({ address, country: 'US' });
  const canUse = result.status === 'parsed' && result.regionKind === 'state' && Boolean(result.state && result.postalCode);
  function copy() {
    if (result.status === 'parsed' && result.regionKind === 'state' && result.state && result.postalCode)
      onUse({ state: result.state, postalCode: result.postalCode });
  }
  return <ExpandableSection title={t('usAddressHelp.readStateZipFromUs')} className="min-w-0 space-y-2">
    <label htmlFor={addressId} className="block">{t('usAddressHelp.usAddressRead')}</label>
      <textarea id={addressId} rows={3} dir="auto" value={address} aria-describedby={helpId}
        onChange={event => setAddress(event.target.value)}
        className="input-field min-h-11 w-full rounded border bg-[var(--surface)] text-[var(--text)] p-2" />
    <p id={helpId} className="text-sm text-[var(--muted)]">{t('usAddressHelp.localRecognitionOnlyDoesNot')}</p>
    <p role="status" className="text-sm break-words">{result.issue ? problems[result.issue]
      : canUse && result.state ? <>{fillNodes(t('usAddressHelp.recognizedZip'), { part: <bdi dir="ltr">{US_POSTAL_REGIONS[result.state]} ({result.state})</bdi>, postalCode: <bdi dir="ltr">{result.postalCode}</bdi> })}</>
      : address.trim() ? t('usAddressHelp.stateCompleteZipNeededTerritories') : t('usAddressHelp.enterOneAddressSeeSuggestion')}</p>
    <button type="button" disabled={!canUse} onClick={copy}
      className="btn-tonal min-h-11 px-3">{t('usAddressHelp.useStateZipDraft')}</button>
  </ExpandableSection>;
}
