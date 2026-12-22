import { translateFromBundle, type ScreenStringEntry, type ScreenTranslationBundle, type SupportedUiLanguage } from './screenTranslations';
import enReportsShared from '../../locales/en/reports-shared.json';
import heReportsShared from '../../locales/he/reports-shared.json';
import { reportsShared } from '../../locales/areas/reports-shared';
import { areaRows } from './fromJson';

/**
 * D-62: the report strings that widgets outside the report screens show: the tax-capability notice in every
 * page's frame, the tax-code suggestions in the invoice and bill forms, and the table controls
 * (ReportTableScroll, export templates) that Sales and Purchases use for their lists, and the chart frame
 * (chart or table, legend) that the dashboard's charts use, and the forensic auditor on the Insights screen. They are kept here,
 * apart from the thousands of other report strings, so those screens download only these. The Reports
 * table (`REPORTS_TRANSLATION_BUNDLE`) still starts with them, so report screens read them as before.
 * `report-strings-split.test.ts` checks that every key those widgets use is here, in both languages.
 */
export const SHARED_REPORT_STRINGS: ScreenStringEntry[] = areaRows(reportsShared, enReportsShared, heReportsShared);

const SHARED_REPORT_BUNDLE: ScreenTranslationBundle = {
  screenId: 'reports',
  screenNameEn: 'Reports',
  screenNameHe: 'דוחות כספיים',
  strings: SHARED_REPORT_STRINGS,
};

/** One of the shared report strings, in the person's language (same rules as `translateReportString`). */
export function translateSharedReportString(key: string, language: SupportedUiLanguage, fallback?: string): string {
  return translateFromBundle(SHARED_REPORT_BUNDLE, key, language, fallback);
}
