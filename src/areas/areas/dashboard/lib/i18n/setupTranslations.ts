import type { UiLanguage } from './uiLanguage';
import { fillOnboarding, indexTable, tableRows, tableText, type StringEntry } from './stringTable';
import enSetup from '../../locales/en/setup.json';
import heSetup from '../../locales/he/setup.json';
import esSetup from '../../locales/es/setup.json';
import { setup } from '../../locales/areas/setup';
import { areaMap } from './fromJson';
import { templateNameHe } from './onboardingTemplateCopy';
import { setupChoicesRows } from '../../locales/both/setup-choices';
import { localized } from '../../locales/config';

/**
 * AI12-N10-01 (#838): the words of the setup wizard, in English and Hebrew.
 *
 * Kept out of `onboardingTranslations.ts` on purpose, with the chart-template names beside it in
 * `onboardingTemplateCopy.ts`: the wizard is a lazy chunk (a person sees it once, on their first
 * visit), while the sign-in and first-hour guides are on the entry path. Putting this copy in the
 * shared table put it in the first download for every visitor and took the entry bundle past its
 * size budget.
 */
const SETUP_STRINGS = areaMap(setup, enSetup, heSetup, esSetup);

export type SetupStringKey = keyof typeof SETUP_STRINGS;

export const SETUP_TRANSLATIONS: readonly StringEntry[] = tableRows(SETUP_STRINGS);

const BY_KEY = indexTable(SETUP_STRINGS);

/** The wizard's sentence for a key; the table is the one place both languages live. */
export function setupText(key: SetupStringKey, language: UiLanguage): string {
  return tableText(BY_KEY, key, language);
}

/** `setupText` with `{name}` placeholders filled: amounts, counts and names are not translated. */
export function setupTextWith(
  key: SetupStringKey,
  language: UiLanguage,
  values: Readonly<Record<string, string | number>>,
): string {
  return fillOnboarding(setupText(key, language), values);
}

const MONTHS = [
  'month.1', 'month.2', 'month.3', 'month.4', 'month.5', 'month.6',
  'month.7', 'month.8', 'month.9', 'month.10', 'month.11', 'month.12',
] as const;

/** Month names for the "financial year starts in" choice: the calendar the reader selected. */
export function monthNames(language: UiLanguage): readonly string[] {
  return MONTHS.map(month => setupChoicesRows[month][language]);
}

/** The Hebrew name for a business preset (`BUSINESS_PRESETS`), falling back to its English name. */
export function businessPresetName(id: string, englishName: string, language: UiLanguage): string {
  const row = (setupChoicesRows as Readonly<Record<string, { he: string; es?: string } | undefined>>)[`preset.${id}`];
  return localized({ en: englishName, he: row?.he ?? templateNameHe(id) ?? englishName, es: row?.es ?? englishName }, language);
}
