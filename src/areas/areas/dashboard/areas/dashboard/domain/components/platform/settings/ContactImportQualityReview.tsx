import React, { useId, useMemo, useState } from 'react';
import type { ContactImportCleanupResult } from '../../../lib/contactImportCleanup';
import { ISO_COUNTRIES, isoCountryOptionLabel } from '../../../lib/isoCountryReference';
import { parseIsraeliAddress } from '../../../lib/israelAddressParser';
import type { ImportKind, ImportRow } from '../../../lib/recordImport';
import { useUIStore } from '../../../stores/useUIStore';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const field = 'min-h-11 rounded border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]';

/** E-36/E-37 contact-only suggestions inside the existing Settings → Import data screen. */
export default function ContactImportQualityReview({
  kind,
  sourceRows,
  cleanup,
  phoneCountry,
  onPhoneCountryChange,
  acceptEmailSuggestions,
  acceptPhoneSuggestions,
  onAcceptEmailSuggestionsChange,
  onAcceptPhoneSuggestionsChange,
}: {
  kind: Extract<ImportKind, 'customers' | 'vendors'>;
  sourceRows: readonly ImportRow[];
  cleanup: ContactImportCleanupResult;
  phoneCountry: string;
  onPhoneCountryChange: (country: string) => void;
  acceptEmailSuggestions: boolean;
  acceptPhoneSuggestions: boolean;
  onAcceptEmailSuggestionsChange: (accepted: boolean) => void;
  onAcceptPhoneSuggestionsChange: (accepted: boolean) => void;
}) {
  const t = useArea(settingsImportWords);
  const id = useId();
  const language = useUIStore(state => state.language);
  const [showIsraelSuggestions, setShowIsraelSuggestions] = useState(false);
  const addressRows = useMemo(() => sourceRows
    .map((row, index) => ({ row: index + 2, original: String(row.address ?? ''), suggestion: parseIsraeliAddress(row.address) }))
    .filter(entry => entry.original.trim()), [sourceRows]);
  const shownAddresses = addressRows.slice(0, 20);
  const shownWarnings = cleanup.warnings.slice(0, 20);
  const emailSuggestionCount = cleanup.warnings.filter(warning => warning.field === 'Email' && warning.normalized !== undefined).length;
  const phoneSuggestionCount = cleanup.warnings.filter(warning => warning.field === 'Phone' && warning.normalized !== undefined).length;

  return (
    <section aria-labelledby={`${id}-title`} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-3">
      <div>
        <h4 id={`${id}-title`} className="text-sm font-semibold text-[var(--text)]">{kind === 'customers' ? t('contactImportQualityReview.customerDataReview') : t('contactImportQualityReview.vendorDataReview')}</h4>
        <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.phoneEmailSuggestionsDoNot')}</p>
      </div>

      <div className="space-y-1">
        <label htmlFor={`${id}-phone-country`} className="block text-xs font-semibold text-[var(--text)]">{t('contactImportQualityReview.countryLocalPhoneNumbers')}</label>
        <select id={`${id}-phone-country`} value={phoneCountry} onChange={event => onPhoneCountryChange(event.target.value)} className={`input-field ${field} w-full sm:max-w-xl`}>
          <option value="">{t('contactImportQualityReview.doNotInferCountry')}</option>
          {ISO_COUNTRIES.map(country => <option key={country.alpha2} value={country.alpha2}>{isoCountryOptionLabel(country, language)}</option>)}
        </select>
        <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.explicitCountryUsedOnlySuggest')}</p>
      </div>

      {cleanup.warnings.length > 0 ? (
        <div role="region" aria-live="polite" aria-label={t('contactImportQualityReview.contactCleanupSuggestions')}>
          <p className="text-xs font-semibold text-[var(--text)]">{cleanup.warnings.length === 1 ? t('contactImportQualityReview.1CleanupNoteImportNot') : t('contactImportQualityReview.cleanupNotesImportNotBlocked', { count: cleanup.warnings.length })}</p>
          <ul className="mt-1 max-h-48 overflow-auto space-y-1 text-xs text-[var(--muted)]">
            {shownWarnings.map(warning => (
              <li key={`${warning.row}:${warning.field}`}>
                {fillNodes(t('contactImportQualityReview.row'), { row: warning.row, field: warning.field, original: <bdi>{warning.original}</bdi> })}
                {warning.normalized !== undefined && <> → <bdi>{warning.normalized}</bdi></>}. {warning.message}
              </li>
            ))}
          </ul>
          {cleanup.warnings.length > shownWarnings.length && <p className="mt-1 text-xs text-[var(--muted)]">{t('contactImportQualityReview.showingFirstNotes', { count: shownWarnings.length })}</p>}
        </div>
      ) : (
        <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.noEmailPhoneCleanupNotes')}</p>
      )}

      {emailSuggestionCount > 0 && (
        <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={acceptEmailSuggestions}
            onChange={event => onAcceptEmailSuggestionsChange(event.target.checked)}
          />
          {emailSuggestionCount === 1 ? t('contactImportQualityReview.apply1SuggestedEmailCleanup') : t('contactImportQualityReview.applySuggestedEmailCleanupsImport', { emailSuggestionCount })}
        </label>
      )}
      {phoneSuggestionCount > 0 && (
        <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={acceptPhoneSuggestions}
            onChange={event => onAcceptPhoneSuggestionsChange(event.target.checked)}
          />
          {phoneSuggestionCount === 1 ? t('contactImportQualityReview.apply1SuggestedPhoneCleanup') : t('contactImportQualityReview.applySuggestedPhoneCleanupsImport', { phoneSuggestionCount })}
        </label>
      )}
      {(emailSuggestionCount > 0 || phoneSuggestionCount > 0) && (
        <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.checkedOptionAppliesFullCount')}</p>
      )}

      <div className="space-y-2 border-t border-[var(--line)] pt-3">
        <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
          <input type="checkbox" checked={showIsraelSuggestions} onChange={event => setShowIsraelSuggestions(event.target.checked)} />
          {t('contactImportQualityReview.suggestIsraeliAddressPartsPreview')}
        </label>
        <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.parserRecognizesCommonHebrewEnglish')}</p>
        {showIsraelSuggestions && (
          <div aria-label={t('contactImportQualityReview.israeliAddressSuggestions')} className="space-y-2">
            {addressRows.length === 0 ? <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.noAddressColumnMappedThese')}</p> : (
              <>
                <p className="text-xs text-[var(--muted)]">{addressRows.length === 1 ? t('contactImportQualityReview.addressSuggestions1RowImport') : t('contactImportQualityReview.addressSuggestionsRowsImportWill', { count: addressRows.length })}</p>
                {shownAddresses.map(entry => (
                  <article key={entry.row} className="rounded border border-[var(--line)] p-2 text-xs space-y-1">
                    <p><strong>{t('contactImportQualityReview.rowOriginal', { row: entry.row })}</strong> <bdi dir="auto">{entry.original}</bdi></p>
                    <dl className="grid grid-cols-1 sm:grid-cols-3 gap-1">
                      <div><dt className="font-semibold">{t('contactImportQualityReview.streetSuggestion')}</dt><dd><bdi dir="auto">{entry.suggestion.street || t('contactImportQualityReview.notSeparated')}</bdi></dd></div>
                      <div><dt className="font-semibold">{t('contactImportQualityReview.citySuggestion')}</dt><dd><bdi dir="auto">{entry.suggestion.city || t('contactImportQualityReview.notSeparated')}</bdi></dd></div>
                      <div><dt className="font-semibold">{t('contactImportQualityReview.postalCodeSuggestion')}</dt><dd className="font-mono">{entry.suggestion.postalCode || t('contactImportQualityReview.notSeparated')}</dd></div>
                    </dl>
                    {entry.suggestion.warnings.length > 0 && <p className="text-[var(--muted)]">{entry.suggestion.warnings.join(' ')}</p>}
                  </article>
                ))}
                {addressRows.length > shownAddresses.length && <p className="text-xs text-[var(--muted)]">{t('contactImportQualityReview.showingFirstAddressSuggestions', { count: shownAddresses.length })}</p>}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
