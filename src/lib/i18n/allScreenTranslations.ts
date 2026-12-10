import { REPORTS_TRANSLATION_BUNDLE } from './reportTranslations';
import { MAIN_SCREEN_TRANSLATIONS, type ScreenTranslationBundle } from './screenTranslations';
import type { ScreenTextPart } from './screenText';
import { SCREEN_TEXT_PARTS } from './screens';

/**
 * G-6 / G-22: all 12 screens' translation tables, in their usual order (Reports after Reconciliation), for the
 * coverage audit in Accessibility & Language and the translation guards. D-62: kept apart from
 * screenTranslations.ts, so importing this — and with it every report string — is a choice a screen makes.
 * G-6 (10 Dec 2026): a screen whose words live in a module of its own (`screens/`) has them added to its bundle
 * here, after the bundle's own strings, so the panel and the guards still see one table per screen.
 */
export function withScreenTextParts(
  bundles: readonly ScreenTranslationBundle[],
  parts: readonly ScreenTextPart[],
): ScreenTranslationBundle[] {
  return bundles.map(bundle => {
    const extra = parts.filter(part => part.screenId === bundle.screenId).flatMap(part => part.strings);
    return extra.length ? { ...bundle, strings: [...bundle.strings, ...extra] } : bundle;
  });
}

const reportsAt = MAIN_SCREEN_TRANSLATIONS.findIndex(bundle => bundle.screenId === 'reconciliation') + 1;
export const SCREEN_TRANSLATION_TABLE: readonly ScreenTranslationBundle[] = withScreenTextParts([
  ...MAIN_SCREEN_TRANSLATIONS.slice(0, reportsAt),
  REPORTS_TRANSLATION_BUNDLE,
  ...MAIN_SCREEN_TRANSLATIONS.slice(reportsAt),
], SCREEN_TEXT_PARTS);
