/**
 * The languages the app can show — one list, in one place (I18N-1).
 *
 * Adding a language is a column, not a code change: add its code here, run
 * `npm run i18n:import the-filled-in.csv --lang es` (the import refuses a code that is not in this
 * list), and every screen and every server message can show it. Nothing in a screen holds another
 * language's text, so nothing else has to be found and edited.
 *
 * `src/locales/<language>/<area>.json` holds the text; `src/locales/areas/<area>.ts` names the area.
 */
export const LANGUAGES = ['en', 'he'] as const;

/** A language code from {@link LANGUAGES}. */
export type Language = (typeof LANGUAGES)[number];

/**
 * The language the table is written in. Every other column may leave a cell blank, and a blank cell
 * shows this one (`src/locales/table.ts`), so a half-translated area never shows an empty label.
 */
export const BASE_LANGUAGE: Language = 'en';

/** True when `value` is a language this app can show (a saved choice, a document language, an import). */
export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}
