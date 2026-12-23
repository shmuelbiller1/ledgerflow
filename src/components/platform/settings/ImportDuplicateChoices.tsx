import React from 'react';

/**
 * J-3: after "Check", each customer or vendor row the server found already there (same name, email or tax
 * number) with three choices: skip it (the default), update the existing record with the file's values, or
 * add it anyway as a second record. Update is offered only when the row matches exactly one record. The
 * choices are sent with the import (`duplicates`); a row left alone is skipped, as before.
 */
import type { DuplicateChoice, ImportMatch } from '../../../lib/importDuplicateChoices';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
export type { DuplicateChoice, ImportMatch } from '../../../lib/importDuplicateChoices';

export interface ImportDuplicateChoicesProps {
  noun: 'customer' | 'vendor';
  matches: readonly ImportMatch[];
  choices: Readonly<Record<number, DuplicateChoice>>;
  onChange: (row: number, choice: DuplicateChoice) => void;
  disabled?: boolean;
}

const ON_WORDS: Record<ImportMatch['on'][number], string> = { get name() { return settingsImportWords.t('importDuplicateChoices.name'); }, get email() { return settingsImportWords.t('importDuplicateChoices.email'); }, get taxId() { return settingsImportWords.t('importDuplicateChoices.taxNumber'); } };

export default function ImportDuplicateChoices({ noun: side, matches, choices, onChange, disabled }: ImportDuplicateChoicesProps) {
  const t = useArea(settingsImportWords);
  const noun = side === 'customer' ? t('importDuplicateChoices.customer') : t('importDuplicateChoices.vendor');
  if (matches.length === 0) return null;
  const chosen = matches.map(m => choices[m.row] || 'skip');
  const updates = chosen.filter(c => c === 'update').length;
  const creates = chosen.filter(c => c === 'create').length;
  return (
    <fieldset disabled={disabled} data-testid="import-duplicate-choices" className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
      <legend className="px-1 text-xs font-bold text-[var(--text)]">{matches.length === 1 ? t('importDuplicateChoices.alreadyThere1Row') : t('importDuplicateChoices.alreadyThereRows', { count: matches.length })}</legend>
      <p className="text-xs text-[var(--muted)]">
        {side === 'customer' ? t('importDuplicateChoices.theseRowsMatchCustomerYou') : t('importDuplicateChoices.theseRowsMatchVendorYou')}
      </p>
      <ul className="space-y-2">
        {matches.map(match => {
          const choice = choices[match.row] || 'skip';
          const single = match.existing.length === 1;
          const existingName = match.existing.map(e => e.name).join(', ');
          const name = `duplicate-row-${match.row}`;
          return (
            <li key={match.row} className="text-xs text-[var(--text)] space-y-1">
              <p id={`${name}-label`}>
                {t('importDuplicateChoices.rowAlreadyThereAsSame', { row: match.row, label: match.label, existingName, on: match.on.map(f => ON_WORDS[f]).join(' and ') })}
              </p>
              <div role="radiogroup" aria-labelledby={`${name}-label`} className="flex flex-wrap gap-x-4 gap-y-1">
                <label className="inline-flex items-center gap-1.5 min-h-11">
                  <input type="radio" name={name} value="skip" checked={choice === 'skip'} onChange={() => onChange(match.row, 'skip')} />
                  {t('importDuplicateChoices.skip')}
                </label>
                <label className={`inline-flex items-center gap-1.5 min-h-11 ${single ? '' : 'text-[var(--muted)]'}`}>
                  <input type="radio" name={name} value="update" checked={choice === 'update'} disabled={!single} onChange={() => onChange(match.row, 'update')} />
                  {single ? <>{t('importDuplicateChoices.update', { existingName })}</> : <>{side === 'customer' ? t('importDuplicateChoices.updateMatchesCustomersChooseOne', { count: match.existing.length }) : t('importDuplicateChoices.updateMatchesVendorsChooseOne', { count: match.existing.length })}</>}
                </label>
                <label className="inline-flex items-center gap-1.5 min-h-11">
                  <input type="radio" name={name} value="create" checked={choice === 'create'} onChange={() => onChange(match.row, 'create')} />
                  {t('importDuplicateChoices.addAnyway')}
                </label>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-[var(--muted)]" role="status">
        {t('importDuplicateChoices.skippedUpdateAddAnyway', { value: matches.length - updates - creates, updates, creates })}
      </p>
    </fieldset>
  );
}
