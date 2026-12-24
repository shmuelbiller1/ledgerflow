import type { Area } from '../../locales/area';
import type { Language } from '../../locales/config';
import { registerAreaText, type TextTable } from '../../locales/table';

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

function register<Keys extends string>(area: Area<Keys>, en: TextTable, he: TextTable): void {
  registerAreaText('en', area.name, en);
  registerAreaText('he', area.name, he);
}

/** One area's rows as `{ key, en, he }`, in the English column's own order. */
export function areaRows<Keys extends string>(
  area: Area<Keys>,
  en: Record<Keys, string>,
  he: Record<Keys, string>,
): { key: Keys; en: string; he: string }[] {
  register(area, en, he);
  return (Object.keys(en) as Keys[]).map(key => ({ key, en: en[key], he: he[key] ?? '' }));
}

/** One area's rows as the keyed map the onboarding-style tables use: `{ key: { en, he } }`. */
export function areaMap<Keys extends string>(
  area: Area<Keys>,
  en: Record<Keys, string>,
  he: Record<Keys, string>,
): Record<Keys, ColumnPair> {
  register(area, en, he);
  const byKey = {} as Record<Keys, ColumnPair>;
  for (const key of Object.keys(en) as Keys[]) byKey[key] = { en: en[key], he: he[key] ?? '' };
  return byKey;
}
