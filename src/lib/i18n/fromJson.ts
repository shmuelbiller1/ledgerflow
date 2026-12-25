import type { Area } from '../../locales/area';
import { BASE_LANGUAGE, isLanguage, type Language } from '../../locales/config';
import { readText, registerAreaText, type TextTable } from '../../locales/table';

/**
 * I18N-2: the tables that were written in TypeScript, read from the one text table's files.
 *
 * A legacy table (`REPORT_STRINGS_5`, `SCREEN_STRINGS`, …) was an array or an object of English and
 * Hebrew sentences inside a `.ts` file. The words now live in `src/locales/en/<area>.json` and
 * `src/locales/he/<area>.json` — one column per language, like every other row in the table — and
 * these two helpers put the columns back together for the callers that are still synchronous.
 *
 * Both helpers register the columns with the table (`registerAreaText`), so a row moved here is a row
 * `t(id)` and the server can read too, and both keep the file's own key order, so a lookup that took
 * the first of two copies of a key still takes the same one.
 *
 * They are deliberately tiny and React-free: the server imports the report strings as well.
 */

/** One row in every language: what a `label: { en, he }` written in the code used to be. */
export type ColumnPair = Record<Language, string>;

function register<Keys extends string>(area: Area<Keys>, en: TextTable, he: TextTable, es?: TextTable): void {
  registerAreaText('en', area.name, en);
  registerAreaText('he', area.name, he);
  if (es) registerAreaText('es', area.name, es);
}

/** One area's rows as `{ key, en, he }`, in the English column's own order. */
export function areaRows<Keys extends string>(
  area: Area<Keys>,
  en: Record<Keys, string>,
  he: Record<Keys, string>,
  es?: Record<Keys, string>,
): { key: Keys; en: string; he: string; [language: string]: unknown }[] {
  register(area, en, he, es);
  return (Object.keys(en) as Keys[]).map(key => {
    const english = en[key] ?? '';
    const hebrew = he[key] ?? '';
    return new Proxy({ key, en: english, he: hebrew } as { key: Keys; en: string; he: string }, {
      get(target, prop, receiver) {
        if (prop === 'key') return key;
        if (typeof prop === 'string' && isLanguage(prop)) {
          if (prop === BASE_LANGUAGE) return english;
          if (prop === 'he') return hebrew;
          return readText(area.name, key, undefined, prop);
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as { key: Keys; en: string; he: string; [language: string]: unknown };
  });
}

/**
 * One area's rows as the keyed map the onboarding-style tables use: `{ key: { en, he, es, … } }`.
 * Each row answers every configured language (`Language`), reading the column from the one text
 * table (`readText`) and falling back to English when that language has not been loaded or has a
 * blank cell. So `row[language]` is enough in a screen, a server message or a PDF, for any language.
 */
export function areaMap<Keys extends string>(
  area: Area<Keys>,
  en: Record<Keys, string>,
  he: Record<Keys, string>,
  es?: Record<Keys, string>,
): Record<Keys, ColumnPair> {
  register(area, en, he, es);
  const byKey = {} as Record<Keys, ColumnPair>;
  for (const key of Object.keys(en) as Keys[]) {
    const english = en[key] ?? '';
    const hebrew = he[key] ?? '';
    byKey[key] = new Proxy({ en: english, he: hebrew } as TextTable, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && isLanguage(prop)) {
          if (prop === BASE_LANGUAGE) return english;
          return readText(area.name, key, undefined, prop);
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as ColumnPair;
  }
  return byKey;
}
