import type { Language } from '../../locales/config';
import en from '../../locales/en/screen-strings.json';
import he from '../../locales/he/screen-strings.json';
import { screenStrings } from '../../locales/areas/screen-strings';
import { areaRows } from './fromJson';

export type SupportedUiLanguage = Language;

export type TranslatedScreenId =
  | 'overview'
  | 'transactions'
  | 'sales'
  | 'purchases'
  | 'banking'
  | 'reconciliation'
  | 'reports'
  | 'planning'
  | 'forensics'
  | 'settings'
  | 'help'
  | 'support';

/**
 * D-62: the screens whose strings live in this small table. The report strings (thousands of rows) are in
 * `reportTranslations.ts` and are read with `translateReportString`, so a screen that needs a few words of
 * its own no longer downloads every report's strings. `src/tests/helpers/allScreenTranslations.ts` joins both for the
 * coverage audit.
 */
export type MainTranslatedScreenId = Exclude<TranslatedScreenId, 'reports'>;

export interface ScreenStringEntry {
  key: string;
  en: string;
  he: string;
}

export interface ScreenTranslationBundle {
  screenId: TranslatedScreenId;
  screenNameEn: string;
  screenNameHe: string;
  strings: readonly ScreenStringEntry[];
}

/**
 * G-6: Structured English/Hebrew translation table across the main screens without altering default English behavior.
 * G-22: Inspected by `auditScreenTranslations` to list coverage and any missing target translations per screen.
 * D-62: every screen but Reports; `SCREEN_TRANSLATION_TABLE` in `src/tests/helpers/allScreenTranslations.ts` has all 12.
 */
/**
 * I18N-2: the rows of the per-screen string table, read from `src/locales/{en,he}/screen-strings.json`
 * (the words were eleven arrays in this file). `name.<screen>` is a screen's own name; every other row is
 * `<screen>.<key>`, so one column serves all eleven screens and each bundle asks for its own slice.
 */
const SCREEN_STRINGS = areaRows(screenStrings, en, he);

/** One screen's rows, in the file's own order, with the screen's prefix taken off the key. */
function stringsOf(screenId: string): ScreenStringEntry[] {
  const prefix = `${screenId}.`;
  return SCREEN_STRINGS.filter(row => row.key.startsWith(prefix)).map(row => ({
    key: row.key.slice(prefix.length),
    en: row.en,
    he: row.he,
  }));
}

/** The screen's name in both languages, from the `name.<screen>` rows. */
function screenName(id: string): { screenNameEn: string; screenNameHe: string } {
  const row = SCREEN_STRINGS.find(entry => entry.key === `name.${id}`);
  if (!row) throw new Error(`no name for the ${id} screen in src/locales/en/screen-strings.json`);
  return { screenNameEn: row.en, screenNameHe: row.he };
}

const OVERVIEW_STRINGS = stringsOf('overview');
const TRANSACTIONS_STRINGS = stringsOf('transactions');
const SALES_STRINGS = stringsOf('sales');
const PURCHASES_STRINGS = stringsOf('purchases');
const BANKING_STRINGS = stringsOf('banking');
const RECONCILIATION_STRINGS = stringsOf('reconciliation');
const PLANNING_STRINGS = stringsOf('planning');
const FORENSICS_STRINGS = stringsOf('forensics');
const SETTINGS_STRINGS = stringsOf('settings');
const HELP_STRINGS = stringsOf('help');
const SUPPORT_STRINGS = stringsOf('support');

export const MAIN_SCREEN_TRANSLATIONS: readonly ScreenTranslationBundle[] = [
  {
    screenId: 'overview',
    ...screenName('overview'),
    strings: OVERVIEW_STRINGS,
  },
  {
    screenId: 'transactions',
    ...screenName('transactions'),
    strings: TRANSACTIONS_STRINGS,
  },
  {
    screenId: 'sales',
    ...screenName('sales'),
    strings: SALES_STRINGS,
  },
  {
    screenId: 'purchases',
    ...screenName('purchases'),
    strings: PURCHASES_STRINGS,
  },
  {
    screenId: 'banking',
    ...screenName('banking'),
    strings: BANKING_STRINGS,
  },
  {
    screenId: 'reconciliation',
    ...screenName('reconciliation'),
    strings: RECONCILIATION_STRINGS,
  },
  {
    screenId: 'planning',
    ...screenName('planning'),
    strings: PLANNING_STRINGS,
  },
  {
    screenId: 'forensics',
    ...screenName('forensics'),
    strings: FORENSICS_STRINGS,
  },
  {
    screenId: 'settings',
    ...screenName('settings'),
    strings: SETTINGS_STRINGS,
  },
  {
    screenId: 'help',
    ...screenName('help'),
    strings: HELP_STRINGS,
  },
  {
    screenId: 'support',
    ...screenName('support'),
    strings: SUPPORT_STRINGS,
  },
];

export function translateScreenString(
  screenId: MainTranslatedScreenId,
  key: string,
  language: SupportedUiLanguage,
  fallback?: string,
): string {
  return translateFromBundle(MAIN_SCREEN_TRANSLATIONS.find(entry => entry.screenId === screenId), key, language, fallback);
}

/** One string from one bundle: the Hebrew when asked and present, else the English, else the fallback, else the key. */
export function translateFromBundle(
  bundle: ScreenTranslationBundle | undefined,
  key: string,
  language: SupportedUiLanguage,
  fallback?: string,
): string {
  const found = bundle?.strings.find(item => item.key === key);
  if (!found) return fallback ?? key;
  const candidate = language === 'he' ? found.he : language === 'en' ? found.en : ((found as Partial<Record<Language, string>>)[language] ?? found.en);
  return candidate.trim() ? candidate : (found.en || fallback || key);
}

export interface ScreenTranslationAuditRow {
  screenId: TranslatedScreenId;
  screenNameEn: string;
  screenNameHe: string;
  totalKeys: number;
  translatedHeCount: number;
  untranslatedKeys: string[];
  coveragePercent: number;
}

/**
 * G-22: Lists translated and untranslated keys per screen across English and Hebrew,
 * plus optional extra screen keys supplied at inspection time.
 */
export function auditScreenTranslations(
  bundles: readonly ScreenTranslationBundle[],
): ScreenTranslationAuditRow[] {
  return bundles.map(bundle => {
    const untranslatedKeys = bundle.strings
      .filter(entry => !entry.he.trim())
      .map(entry => entry.key);
    const totalKeys = bundle.strings.length;
    const translatedHeCount = totalKeys - untranslatedKeys.length;
    const coveragePercent = totalKeys === 0 ? 100 : Math.round((translatedHeCount / totalKeys) * 100);
    return {
      screenId: bundle.screenId,
      screenNameEn: bundle.screenNameEn,
      screenNameHe: bundle.screenNameHe,
      totalKeys,
      translatedHeCount,
      untranslatedKeys,
      coveragePercent,
    };
  });
}
