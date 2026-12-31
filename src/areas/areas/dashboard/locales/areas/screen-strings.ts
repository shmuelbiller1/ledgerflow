import { defineArea } from '../area';
import en from '../en/screen-strings.json';

/**
 * I18N-2: the per-screen string table `translateScreenString` reads — one row per screen string,
 * `name.<screen>` for a screen's own name. It was eleven arrays of `{ key, en, he }` inside
 * `src/lib/i18n/screenTranslations.ts`; the words are in `src/locales/{en,he}/screen-strings.json` now.
 * One area rather than twelve: every extra file in an area is a chunk in the preload list of each of
 * the screens that import the table, which costs more than the text it carries.
 */
export const screenStrings = defineArea('screen-strings', en);
