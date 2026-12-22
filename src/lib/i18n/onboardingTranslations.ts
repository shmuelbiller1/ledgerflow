import type { UiLanguage } from './uiLanguage';
import { EXAMPLE_EMAIL, fillOnboarding, indexTable, tableRows, tableText, translationGaps, type StringEntry, type TranslationGap } from './stringTable';
import enOnboarding from '../../locales/en/onboarding.json' with { type: 'json' };
import heOnboarding from '../../locales/he/onboarding.json' with { type: 'json' };
import { onboarding } from '../../locales/areas/onboarding';
import { areaMap } from './fromJson';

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
 * I18N-2: the rows are the two columns of `src/locales/{en,he}/onboarding.json` (they were one literal
 * here). `areaMap` registers both, so every row is `t('<id>')` as well; the module sits in the
 * `i18n-onboarding` chunk (vite.config.ts) so the entry stays inside stage6's 260 KB.
 */
const STRINGS = areaMap(onboarding, enOnboarding, heOnboarding);

export type OnboardingStringKey = keyof typeof STRINGS;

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
