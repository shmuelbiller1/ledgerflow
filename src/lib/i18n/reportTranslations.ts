/** EU-G1: the Reports screen's strings (kept apart from screenTranslations.ts to stay under the file-size limit). */
import { translateFromBundle, type ScreenTranslationBundle, type SupportedUiLanguage } from './screenTranslations';
import { MORE_REPORT_STRINGS } from './reportTranslationsMore';
import { SHARED_REPORT_STRINGS } from './reportTranslationsShared';
import enReportsMain from '../../locales/en/reports-main.json';
import heReportsMain from '../../locales/he/reports-main.json';
import { reportsMain } from '../../locales/areas/reports-main';
import { areaRows } from './fromJson';

export const REPORTS_TRANSLATION_BUNDLE: ScreenTranslationBundle = {
  screenId: 'reports',
  screenNameEn: 'Reports',
  screenNameHe: 'דוחות כספיים',
  strings: [
    ...SHARED_REPORT_STRINGS,
    ...areaRows(reportsMain, enReportsMain, heReportsMain),
    ...MORE_REPORT_STRINGS,
  ],
};

/**
 * D-62: one report string. Only report screens import this, so the report strings (the largest translation
 * table) come with them and not with every screen that needs a few translated words.
 */
export function translateReportString(key: string, language: SupportedUiLanguage, fallback?: string): string {
  return translateFromBundle(REPORTS_TRANSLATION_BUNDLE, key, language, fallback);
}
