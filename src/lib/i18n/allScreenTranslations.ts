import { REPORTS_TRANSLATION_BUNDLE } from './reportTranslations';
import { MAIN_SCREEN_TRANSLATIONS, type ScreenTranslationBundle } from './screenTranslations';

/**
 * G-6 / G-22: all 12 screens' translation tables, in their usual order (Reports after Reconciliation), for the
 * coverage audit in Accessibility & Language and the translation guards. D-62: kept apart from
 * screenTranslations.ts, so importing this — and with it every report string — is a choice a screen makes.
 */
const reportsAt = MAIN_SCREEN_TRANSLATIONS.findIndex(bundle => bundle.screenId === 'reconciliation') + 1;
export const SCREEN_TRANSLATION_TABLE: readonly ScreenTranslationBundle[] = [
  ...MAIN_SCREEN_TRANSLATIONS.slice(0, reportsAt),
  REPORTS_TRANSLATION_BUNDLE,
  ...MAIN_SCREEN_TRANSLATIONS.slice(reportsAt),
];
