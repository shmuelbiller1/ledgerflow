import type { UiLanguage } from './uiLanguage';
import { fillOnboarding, indexTable, tableRows, tableText, type StringEntry } from './stringTable';
import enSetup from '../../locales/en/setup.json';
import heSetup from '../../locales/he/setup.json';
import { setup } from '../../locales/areas/setup';
import { areaMap } from './fromJson';
import { templateNameHe } from './onboardingTemplateCopy';

/**
 * AI12-N10-01 (#838): the words of the setup wizard, in English and Hebrew.
 *
 * Kept out of `onboardingTranslations.ts` on purpose, with the chart-template names beside it in
 * `onboardingTemplateCopy.ts`: the wizard is a lazy chunk (a person sees it once, on their first
 * visit), while the sign-in and first-hour guides are on the entry path. Putting this copy in the
 * shared table put it in the first download for every visitor and took the entry bundle past its
 * size budget.
 */
const SETUP_STRINGS = areaMap(setup, enSetup, heSetup);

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

const HEBREW_MONTHS = [
  'ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני',
  'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר',
] as const;

export const ENGLISH_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** Month names for the "financial year starts in" choice: the calendar the reader selected. */
export function monthNames(language: UiLanguage): readonly string[] {
  return language === 'he' ? HEBREW_MONTHS : ENGLISH_MONTHS;
}

/** The Hebrew name for a business preset (`BUSINESS_PRESETS`), falling back to its English name. */
const PRESET_NAMES_HE: Readonly<Record<string, string>> = {
  retail: 'חנות',
  service: 'שירותים',
  realestate: 'נדל״ן',
  multi_brand_ecommerce: 'מסחר אלקטרוני',
  regional_distributor: 'הפצה',
  construction: 'בנייה',
  nonprofit: 'עמותה',
  creative: 'פרילנסר',
  software_agency: 'סוכנות',
  general: '\u05de\u05e9\u05d4\u05d5 \u05d0\u05d7\u05e8',
};

export function businessPresetName(id: string, englishName: string, language: UiLanguage): string {
  return language === 'he' ? (PRESET_NAMES_HE[id] ?? templateNameHe(id) ?? englishName) : englishName;
}
