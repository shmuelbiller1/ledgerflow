/**
 * The languages the app can show — one list, in one place (I18N-1).
 *
 * Adding a language is a column, not a hunt through the screens: add its code here, run
 * `npm run i18n:export`, fill its column and run `npm run i18n:import the-filled-in.csv --lang es`
 * (the import refuses a code that is not in this list), and add the one line the compiler then asks
 * for in `load.ts`. Every screen and every server message can show it. Nothing in a screen holds
 * another language's text, so nothing else has to be found.
 *
 * `src/locales/<language>/<area>.json` holds the text; `src/locales/areas/<area>.ts` names the area.
 */
export const LANGUAGES = ['en', 'he', 'es'] as const;

/** A language code from {@link LANGUAGES}. */
export type Language = (typeof LANGUAGES)[number];

/**
 * The language the table is written in. Every other column may leave a cell blank, and a blank cell
 * shows this one (`src/locales/table.ts`), so a half-translated area never shows an empty label.
 */
export const BASE_LANGUAGE = 'en' satisfies Language;

/**
 * Languages offered in menus and pickers (the app language, help, document language, email
 * templates). A language joins this list only when its main screens are translated. A code in
 * {@link LANGUAGES} that is not here is supported by the code and the server, but people are not
 * offered it yet.
 */
export const MENU_LANGUAGES = ['en', 'he', 'es'] as const satisfies readonly Language[];

/** A language code from {@link MENU_LANGUAGES}. */
export type MenuLanguage = (typeof MENU_LANGUAGES)[number];

/** Languages written right to left. One list, read by the direction helper (`directionOf`). */
export const RTL_LANGUAGES = ['he'] as const satisfies readonly Language[];

/** The Intl locale (dates, numbers, speech) of each language. One map, read by `localeOf`. */
export const LANGUAGE_LOCALES: Readonly<Record<Language, string>> = {
  en: 'en-US',
  he: 'he-IL',
  es: 'es-ES',
};

/** The name of a language in its own words, for pickers and labels. */
export const LANGUAGE_LABELS: Readonly<Record<Language, string>> = {
  en: 'English',
  he: 'עברית (Hebrew)',
  es: 'Español (Spanish)',
};

/** The name of a language in its own words only, without the English gloss in `LANGUAGE_LABELS`. */
export function languageEndonym(language: Language): string {
  return LANGUAGE_LABELS[language].replace(/\s*\([^)]*\)\s*$/, '');
}

/** True when `value` is a language this app can show (a saved choice, a document language, an import). */
export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

/** True when `value` is a language offered in menus today. */
export function isMenuLanguage(value: unknown): value is MenuLanguage {
  return typeof value === 'string' && (MENU_LANGUAGES as readonly string[]).includes(value);
}

/** True when the language is written from right to left. */
export function isRtl(language: Language): boolean {
  return (RTL_LANGUAGES as readonly string[]).includes(language);
}

/** The Intl locale for a language (dates, numbers, speech recognition). */
export function localeOf(language: Language): string {
  return LANGUAGE_LOCALES[language];
}

/** The app language that a locale tag belongs to; an unknown tag reads English. */
export function languageOfLocale(locale: string): Language {
  const base = String(locale || '').toLowerCase().split(/[-_]/)[0];
  return isLanguage(base) ? base : BASE_LANGUAGE;
}

/**
 * One text written in any number of languages: `{ en: 'Save', he: 'שמור', es: 'Guardar' }`.
 * `localized` reads the reader's column and falls back to English, so a table that only holds some
 * languages still works in all of them.
 */
export type Localized<T = string> = Partial<Record<Language, T>> & { en: T };

/** The text of a localized value in `language`, or its English when that column is missing. */
export function localized<T>(value: Localized<T>, language: Language): T {
  return value[language] ?? value.en;
}
