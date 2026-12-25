import { BASE_LANGUAGE, type Language } from './config';

/**
 * The one text table, at run time (I18N-1).
 *
 * A *row* is a readable ID such as `billApproval.heading`; a *column* is a language. The English
 * column of every area is registered the moment its area module is imported (`defineArea`); every
 * other column arrives later, one file per area, from `src/locales/load.ts`. So a screen always has
 * text to draw on its first paint, and a language other than English costs one small download.
 *
 * This module is deliberately plain: no React, no `fetch`, no dynamic `import`. The server imports it
 * too (emails, PDFs, refusals — I18N-8), and it must not drag a browser loader into that bundle.
 */

/** One area's rows: readable IDs to text. */
export type TextTable = Record<string, string>;

/** The places in a row that get filled in: `{name}`, `{count}`. Values are never translated; an old record's missing value leaves its place empty. */
export type TextValues = Record<string, string | number>;

const tables = new Map<string, TextTable>();
const listeners = new Set<() => void>();
const areaNames = new Set<string>();
const areaListeners = new Set<(area: string) => void>();
let chosen: Language = BASE_LANGUAGE;
let version = 0;

function tableKey(language: Language, area: string): string {
  return `${language}/${area}`;
}

/** Re-draws everything that shows text. */
export function textChanged(): void {
  version++;
  for (const listener of listeners) listener();
}

/**
 * Puts one area's column in the table: English from the area module, another language from its file
 * (`loadAreaText`) or from a caller that already holds it (the server, and tests).
 */
export function registerAreaText(language: Language, area: string, table: TextTable): void {
  putAreaText(language, area, table);
  textChanged();
}

/** The same without the re-draw: the caller has more to come and says `textChanged` once. */
export function putAreaText(language: Language, area: string, table: TextTable): void {
  tables.set(tableKey(language, area), table);
}

/**
 * The English column of an area, put in the table when its module is imported. It re-draws nothing: no screen can
 * be showing rows that were not in the page until now, and a lazy screen's module would otherwise re-draw every
 * other screen each time one is opened.
 */
export function registerArea(area: string, english: TextTable): void {
  tables.set(tableKey(BASE_LANGUAGE, area), english);
  areaNames.add(area);
  for (const listener of areaListeners) listener(area);
}

/** Every area whose module is in the page. */
export function definedAreas(): string[] {
  return [...areaNames];
}

/** Told of each area as its module arrives (the browser loader fetches the chosen language's column then). */
export function onAreaDefined(listener: (area: string) => void): void {
  areaListeners.add(listener);
}

/** One area's column, or `undefined` while it is not in the page yet. */
export function areaText(language: Language, area: string): TextTable | undefined {
  return tables.get(tableKey(language, area));
}

/** The language screens are showing. */
export function chosenLanguage(): Language {
  return chosen;
}

/**
 * Changes the language of the table and re-draws the screens that read it. Screens also follow the
 * saved choice on their own (`useArea` reads it from the store); this is how anything outside React —
 * a message built in a helper, a test — says which column to read.
 */
export function setChosenLanguage(language: Language): void {
  if (adoptLanguage(language)) textChanged();
}

/**
 * Adopts the language a screen is being drawn in, so its own text is never one frame behind the
 * store. It does not notify — the caller is rendering, and telling other components to re-render
 * from inside a render is what React refuses. Returns true when it changed.
 */
export function adoptLanguage(language: Language): boolean {
  if (chosen === language) return false;
  chosen = language;
  return true;
}

export function subscribeText(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Counts every change to the table, so a screen can re-draw when text arrives or the language changes. */
export function textVersion(): number {
  return version;
}

/**
 * Fills `{name}` places from values. A place with no value is left as it is, visible, rather than
 * silently becoming "undefined" — the format test refuses a column whose places do not match English.
 */
export function fillPlaceholders(text: string, values?: TextValues): string {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name] ?? '') : whole
  );
}

/**
 * The plural category of `count` in `language` (`one`, `few`, `many`, `other`, …), from `Intl.PluralRules`.
 * A language with more than two plural forms gets its own category for each form; a language or tag
 * the runtime does not know reads `other`, which is also the fallback when a form is not written.
 */
export function pluralCategory(language: Language, count: number): Intl.LDMLPluralRule {
  try {
    return new Intl.PluralRules(language).select(count);
  } catch {
    return 'other';
  }
}

/** One cell of an area's column: the translated text when it is filled, else the English text. */
function cellOf(area: string, id: string, language: Language): string | undefined {
  const translated = language === BASE_LANGUAGE ? undefined : areaText(language, area)?.[id];
  if (translated && translated.trim()) return translated;
  const english = areaText(BASE_LANGUAGE, area)?.[id];
  return english && english.trim() ? english : undefined;
}

/**
 * A plural row: `id.one`, `id.few`, `id.many`, `id.other` are sibling rows beside `id`. A language with
 * two, three or six plural forms writes the forms it needs; a missing form falls to `id.other`, then to
 * the plain `id` row. Returns undefined when no plural sibling exists, so the plain row is read as before.
 */
function readPlural(area: string, id: string, count: number, language: Language): string | undefined {
  const category = pluralCategory(language, count);
  const row = cellOf(area, `${id}.${category}`, language) ?? cellOf(area, `${id}.other`, language);
  return row;
}

/**
 * One row in one language: the chosen column if it has text, else the English column when that has
 * text, else the ID itself (visible on screen, and the guard test refuses a row that is not there).
 * When `values.count` is a number and the area has plural rows (`id.one`, `id.other`, …), the form
 * for that count is read first (see `readPlural`); otherwise the row is read as it always was.
 */
export function readText(
  area: string,
  id: string,
  values?: TextValues,
  language: Language = chosen
): string {
  if (values && typeof values.count === 'number') {
    const plural = readPlural(area, id, values.count, language);
    if (plural !== undefined) return fillPlaceholders(plural, values);
  }
  const text = cellOf(area, id, language) ?? id;
  return fillPlaceholders(text, values);
}

/** Every row that has no text in `language` (blank cells fall back to English, and the test counts them). */
export function blankRows(language: Language, area: string): string[] {
  const rows = areaText(BASE_LANGUAGE, area);
  if (!rows) return [];
  const column = areaText(language, area) ?? {};
  return Object.keys(rows).filter(id => !(column[id] ?? '').trim());
}
