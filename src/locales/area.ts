import { BASE_LANGUAGE, type Language } from './config';
import { readText, registerAreaText, type TextValues } from './table';

/**
 * One area of the text table — a group of screens' rows, with its English column in the page from the
 * start (I18N-1).
 *
 * An area is declared next to the English column it owns (`src/locales/areas/purchases.ts`), and the
 * screens that show it import that module. Two things follow from that one line:
 *
 *  - the English text travels in the chunk of the screens that use it, exactly where today's inline
 *    strings were, so moving text into the table does not grow the first download;
 *  - the IDs are a TypeScript union (`keyof` the English column), so `t('billApproval.save')` that is
 *    not a row is a compile error and can never show another row's wording.
 */
export interface Area<Ids extends string = string> {
  /** The file name the text lives under: `src/locales/<language>/<name>.json`. */
  readonly name: string;
  /**
   * The row's text in the language being shown: the chosen column once it is in the page, English
   * while it is not (or when that cell is blank), and the ID itself if the row does not exist.
   * The third argument is for the server and for tests — a screen leaves it out.
   */
  readonly t: (id: Ids, values?: TextValues, language?: Language) => string;
}

/**
 * Declares an area from its English column. The English table is registered here, so every later
 * `t()` call (in any language) has something to fall back to.
 */
export function defineArea<Table extends Record<string, string>>(
  name: string,
  english: Table
): Area<keyof Table & string> {
  registerAreaText(BASE_LANGUAGE, name, english);
  return {
    name,
    t: (id, values, language) => readText(name, id, values, language),
  };
}
