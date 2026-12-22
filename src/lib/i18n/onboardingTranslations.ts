import type { UiLanguage } from './uiLanguage';
import { EXAMPLE_EMAIL, fillOnboarding, indexTable, tableRows, tableText, translationGaps, type StringEntry, type TranslationGap } from './stringTable';
import enOnboarding from '../../locales/en/onboarding.json';
import heOnboarding from '../../locales/he/onboarding.json';

/**
 * AI12-N10-01 (#838): the words on the four screens a person meets before they have any books —
 * sign-in/sign-up, the setup wizard, the first-hour guide and the first-week checklist — in English
 * and Hebrew.
 *
 * Before this table those four screens changed the document language and direction but printed
 * English only, so somebody who chose Hebrew read "Create Account" and "1. Choose accounts" in an
 * RTL page. The table carries copy, accessible names and errors; what people type and what the
 * templates write into their chart of accounts (account names, label names, customer names) stays
 * exactly as stored and is never translated here.
 *
 * The English column is also the fallback the components pass, so a missing entry still shows the
 * English sentence rather than a key. `onboardingTranslationGaps()` lists any gap for the guard test.
 */

export type OnboardingStringEntry = StringEntry;
export { EXAMPLE_EMAIL, fillOnboarding, translationGaps };

/**
 * I18N-2: the rows come from the two columns, built here rather than through `areaMap`: this module is
 * in the first download (the sign-up screens need it before any screen is opened), and pulling the area
 * helper in kept `stringTable` in that file instead of its own chunk, which took the app chunk 1.4 KB
 * over its 260 KB test. `src/locales/areas/onboarding.ts` is what puts the rows in the table for `t()`.
 */
const STRINGS: Record<keyof typeof enOnboarding, { en: string; he: string }> = Object.fromEntries(
  (Object.keys(enOnboarding) as (keyof typeof enOnboarding)[]).map(key => [
    key,
    { en: enOnboarding[key], he: heOnboarding[key] ?? '' },
  ]),
);

export type OnboardingStringKey = keyof typeof enOnboarding;

export const ONBOARDING_STRINGS: readonly OnboardingStringEntry[] = tableRows(STRINGS);

const BY_KEY = indexTable(STRINGS);

/**
 * The sentence for a key in the selected language.
 *
 * The table holds both languages, so a component does not repeat its English sentence as an argument:
 * a second copy of every sentence in every screen is code the entry bundle has to download and keep in
 * step with the table. A key the table does not know falls back to the key's last segment rather than
 * vanishing, and the guard tests fail first.
 */
export function onboardingText(key: OnboardingStringKey, language: UiLanguage): string {
  return tableText(BY_KEY, key, language);
}

/** `onboardingText` with placeholders filled in one step. */
export function onboardingTextWith(
  key: OnboardingStringKey,
  language: UiLanguage,
  values: Readonly<Record<string, string | number>>,
): string {
  return fillOnboarding(onboardingText(key, language), values);
}

export type OnboardingTranslationGap = TranslationGap;

/** The shared table's own gaps (each screen-specific table is checked with `translationGaps`). */
export function onboardingTranslationGaps(
  entries: readonly OnboardingStringEntry[] = ONBOARDING_STRINGS,
): OnboardingTranslationGap[] {
  return translationGaps(entries);
}
