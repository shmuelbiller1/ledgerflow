import fs from 'node:fs';
import path from 'node:path';
import { BASE_LANGUAGE, LANGUAGES, isLanguage } from '../src/locales/config';

/**
 * Reading and writing the text table on disk — the half of I18N-1 that is not the app (I18N-1).
 *
 * `src/locales/<language>/<area>.json` is one column per language, one file per area, one row per
 * readable ID. This module turns those files into rows for the spreadsheet (`i18n:export`), takes a
 * filled-in spreadsheet back (`i18n:import`), and refuses the three imports that would quietly break a
 * screen: an ID that is not a row, English that has changed since the export, and places
 * (`{name}`) that no longer match English. The rules live here, not in the two scripts, so the tests
 * can call them directly.
 */

export const LOCALES_DIR = path.join('src', 'locales');
export const AREAS_DIR = path.join('src', 'locales', 'areas');

/** One row of the table: an ID, the area it belongs to, and its text in every language. */
export interface LocaleRow {
  id: string;
  area: string;
  /** Every language's text; a language missing the row, or a blank cell, is `''`. */
  cells: Record<string, string>;
}

export interface LocaleTable {
  languages: string[];
  areas: string[];
  rows: LocaleRow[];
}

/** The language folders that exist under `src/locales` (`en`, `he`, …), in a stable order. */
export function languageDirs(rootDir = process.cwd()): string[] {
  const dir = path.join(rootDir, LOCALES_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => isLanguage(name))
    .sort((a, b) => (a === BASE_LANGUAGE ? -1 : b === BASE_LANGUAGE ? 1 : a.localeCompare(b, 'en')));
}

/** The area files a language has (`purchases.json` → `purchases`), in a stable order. */
export function areaNames(rootDir = process.cwd(), language: string = BASE_LANGUAGE): string[] {
  const dir = path.join(rootDir, LOCALES_DIR, language);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => entry.name.slice(0, -'.json'.length))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

export function areaPath(rootDir: string, language: string, area: string): string {
  return path.join(rootDir, LOCALES_DIR, language, `${area}.json`);
}

/** One area's column, or `{}` when the language has no file for it yet. */
export function readAreaFile(rootDir: string, language: string, area: string): Record<string, string> {
  const file = areaPath(rootDir, language, area);
  if (!fs.existsSync(file)) return {};
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  const table: Record<string, string> = {};
  if (parsed && typeof parsed === 'object') {
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') table[id] = value;
    }
  }
  return table;
}

/**
 * One area file's exact text. Rows follow the English column's order, so a translator's file lines up
 * with the English one and a diff shows only the words that changed.
 */
export function renderAreaFile(rootDir: string, language: string, area: string, table: Record<string, string>): string {
  const englishOrder = Object.keys(readAreaFile(rootDir, BASE_LANGUAGE, area));
  const rest = Object.keys(table)
    .filter(id => !englishOrder.includes(id))
    .sort((a, b) => a.localeCompare(b, 'en'));
  const ordered: Record<string, string> = {};
  for (const id of [...englishOrder.filter(id => id in table), ...rest]) ordered[id] = table[id];
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export function writeAreaFile(rootDir: string, language: string, area: string, table: Record<string, string>): void {
  const file = areaPath(rootDir, language, area);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderAreaFile(rootDir, language, area, table));
}

/** Every row of the table, area by area, ID by ID, with every existing language's cell. */
export function readTable(rootDir = process.cwd()): LocaleTable {
  const languages = [BASE_LANGUAGE, ...LANGUAGES.filter(language => language !== BASE_LANGUAGE)];
  const areas = areaNames(rootDir, BASE_LANGUAGE);
  const columns = new Map<string, Record<string, string>>();
  for (const language of languages) {
    for (const area of areas) columns.set(`${language}/${area}`, readAreaFile(rootDir, language, area));
  }
  const rows: LocaleRow[] = [];
  for (const area of areas) {
    const english = columns.get(`${BASE_LANGUAGE}/${area}`) ?? {};
    for (const id of Object.keys(english)) {
      const cells: Record<string, string> = {};
      for (const language of languages) cells[language] = columns.get(`${language}/${area}`)?.[id] ?? '';
      rows.push({ id, area, cells });
    }
  }
  return { languages, areas, rows };
}

/** The `{places}` in a row, sorted — the values a caller has to fill in. */
export function placeholderNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/\{(\w+)\}/g)) names.add(match[1]);
  return [...names].sort((a, b) => a.localeCompare(b, 'en'));
}

/** A translated row that has no place for some of English's `{names}`: exactly which ones, and why. */
export interface PlaceholderDebt { missing: string[]; why: string }

export function readPlaceholderDebt(rootDir: string): Record<string, PlaceholderDebt> {
  const file = path.join(rootDir, 'src', 'locales', 'placeholder-debt.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, PlaceholderDebt> : {};
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * The whole table as one spreadsheet: `id, area, en, he, …, usedIn`.
 *
 * It starts with a UTF-8 BOM so Excel shows the Hebrew column as Hebrew rather than as mojibake, and
 * `usedIn` names the files that use the row so a translator can see where the words appear.
 */
export function toCsv(table: LocaleTable, usedIn: Map<string, string[]> = new Map()): string {
  const languages = [BASE_LANGUAGE, ...table.languages.filter(language => language !== BASE_LANGUAGE)];
  const header = ['id', 'area', ...languages, 'usedIn'];
  const lines = [header.map(csvCell).join(',')];
  for (const row of table.rows) {
    const used = (usedIn.get(`${row.area}/${row.id}`) ?? []).join(' ');
    lines.push([row.id, row.area, ...languages.map(language => row.cells[language] ?? ''), used].map(csvCell).join(','));
  }
  return `\ufeff${lines.join('\n')}\n`;
}

/** Splits a CSV file (quoted cells, doubled quotes, commas and newlines inside quotes) into rows. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\ufeff/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(cells => cells.some(value => value.trim() !== ''));
}

/**
 * The files that use each row, as `area/id` → file list, read from the screens' `t('…')` calls.
 *
 * A file's IDs belong to the areas whose module it imports (`locales/areas/<area>`), which is what
 * keeps two areas' `cancel` rows apart.
 */
export function whereUsed(rootDir = process.cwd()): Map<string, string[]> {
  const found = new Map<string, Set<string>>();
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['tests', 'node_modules', 'dist'].includes(entry.name)) walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.|\/locales\//.test(full.split(path.sep).join('/'))) continue;
      const source = fs.readFileSync(full, 'utf8');
      const areas = new Set([...source.matchAll(/locales\/areas\/([a-z0-9-]+)/g)].map(match => match[1]));
      if (areas.size === 0) continue;
      const relative = path.relative(rootDir, full).split(path.sep).join('/');
      for (const match of source.matchAll(/\bt\(\s*'([^']+)'/g)) {
        for (const area of areas) {
          const key = `${area}/${match[1]}`;
          const files = found.get(key) ?? new Set<string>();
          files.add(relative);
          found.set(key, files);
        }
      }
    }
  };
  walk(path.join(rootDir, 'src'));
  return new Map([...found].map(([key, files]) => [key, [...files].sort((a, b) => a.localeCompare(b, 'en'))]));
}

export interface ImportResult {
  language: string;
  /** Cell values that will be written, per area and ID: only rows the spreadsheet filled in. */
  written: Record<string, Record<string, string>>;
  problems: string[];
  changed: number;
  cleared: number;
}

/**
 * Checks a filled-in spreadsheet against the table, refusing the imports that would break a screen.
 *
 * `en` must be unchanged (a translation is of the English that was exported; if the English moved, the
 * translation has to be checked again), every ID must be a row, and the `{places}` must match English
 * exactly — a missing one leaves `{name}` visible, an invented one can never be filled.
 */
export function checkImport(rootDir: string, csvText: string, language: string): ImportResult {
  const problems: string[] = [];
  const table = readTable(rootDir);
  // The rows whose places already differ, with the reason (I18N-2 moved them as they were: no wording
  // change, so a sentence that dropped a place keeps dropping it). `src/tests/i18n-table.test.ts`
  // refuses a new one and refuses an entry that has stopped being a mismatch.
  const debt = readPlaceholderDebt(rootDir);
  const result: ImportResult = { language, written: {}, problems, changed: 0, cleared: 0 };

  if (!isLanguage(language)) {
    problems.push(`"${language}" is not a language this app can show. Add it to LANGUAGES in src/locales/config.ts first (${LANGUAGES.join(', ')}).`);
    return result;
  }
  if (!fs.existsSync(path.join(rootDir, LOCALES_DIR, BASE_LANGUAGE))) {
    problems.push(`There is no ${LOCALES_DIR}/${BASE_LANGUAGE} folder: the English column is the one every other column is checked against.`);
    return result;
  }

  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    problems.push('The file is empty.');
    return result;
  }
  const header = rows[0].map(cell => cell.trim());
  const idColumn = header.indexOf('id');
  const enColumn = header.indexOf('en');
  const targetColumn = header.indexOf(language);
  const areaColumn = header.indexOf('area');
  if (idColumn === -1 || enColumn === -1) {
    problems.push(`The file must have "id" and "en" columns (found: ${header.join(', ')}). Run npm run i18n:export and fill its "${language}" column.`);
    return result;
  }
  if (targetColumn === -1) {
    problems.push(`The file has no "${language}" column (found: ${header.join(', ')}). Export again, fill that column, import it back.`);
    return result;
  }

  const byKey = new Map(table.rows.map(row => [`${row.area}/${row.id}`, row]));
  const byId = new Map<string, LocaleRow[]>();
  for (const row of table.rows) {
    const list = byId.get(row.id) ?? [];
    list.push(row);
    byId.set(row.id, list);
  }
  const seen = new Set<string>();

  rows.slice(1).forEach((cells, index) => {
    const line = index + 2;
    const id = (cells[idColumn] ?? '').trim();
    if (!id) return;
    const area = areaColumn === -1 ? '' : (cells[areaColumn] ?? '').trim();
    const candidates = byId.get(id) ?? [];
    let row: LocaleRow | undefined;
    if (area) {
      row = byKey.get(`${area}/${id}`);
      if (!row) {
        if (candidates.length === 0) {
          problems.push(`line ${line}: "${id}" is not a row of the table (nothing would show it).`);
        } else {
          const actual = candidates.map(candidate => candidate.area).join(', ');
          problems.push(`line ${line}: "${id}" is in area "${actual}", not "${area}".`);
        }
        return;
      }
    } else {
      if (candidates.length === 0) {
        problems.push(`line ${line}: "${id}" is not a row of the table (nothing would show it).`);
        return;
      }
      if (candidates.length > 1) {
        problems.push(`line ${line}: "${id}" is in more than one area (${candidates.map(candidate => candidate.area).join(', ')}); fill in the area column.`);
        return;
      }
      row = candidates[0];
    }
    const rowKey = `${row.area}/${id}`;
    if (seen.has(rowKey)) {
      problems.push(`line ${line}: "${id}" in area "${row.area}" appears twice; the later row would win silently.`);
      return;
    }
    seen.add(rowKey);
    const importedEnglish = cells[enColumn] ?? '';
    if (importedEnglish !== row.cells[BASE_LANGUAGE]) {
      problems.push(`line ${line}: the English of "${id}" changed since the export ("${row.cells[BASE_LANGUAGE]}" → "${importedEnglish}"). Export again and check the translation against the new English.`);
      return;
    }
    const value = cells[targetColumn] ?? '';
    if (value.trim() === '') return;
    const expected = placeholderNames(row.cells[BASE_LANGUAGE]);
    const found = placeholderNames(value);
    const missing = expected.filter(name => !found.includes(name));
    const invented = found.filter(name => !expected.includes(name));
    const recorded = debt[`${row.area}/${id}`]?.missing ?? [];
    if (invented.length > 0 || missing.some(name => !recorded.includes(name))) {
      const parts: string[] = [];
      if (missing.length > 0) parts.push(`missing ${missing.map(name => `{${name}}`).join(', ')}`);
      if (invented.length > 0) parts.push(`has ${invented.map(name => `{${name}}`).join(', ')}, which the text never fills in`);
      problems.push(`line ${line}: "${id}" ${parts.join(' and ')}.`);
      return;
    }
    result.written[row.area] = { ...(result.written[row.area] ?? {}), [id]: value };
    const previous = row.cells[language] ?? '';
    if (previous !== value) {
      result.changed++;
      if (value.trim() === '') result.cleared++;
    }
  });

  return result;
}

/**
 * Writes the imported column into `src/locales/<language>/<area>.json`: only translated rows are
 * stored, a cell the spreadsheet left empty keeps the text that is already there, and an area with
 * no translated row has no file at all (English fills its rows).
 */
export function applyImport(rootDir: string, result: ImportResult): string[] {
  if (result.problems.length > 0) return [];
  const writtenFiles: string[] = [];
  for (const area of areaNames(rootDir, BASE_LANGUAGE)) {
    const english = readAreaFile(rootDir, BASE_LANGUAGE, area);
    const existing = readAreaFile(rootDir, result.language, area);
    const imported = result.written[area] ?? {};
    const next: Record<string, string> = {};
    for (const id of Object.keys(english)) {
      const value = imported[id] ?? existing[id] ?? '';
      if (value.trim()) next[id] = value;
    }
    const file = areaPath(rootDir, result.language, area);
    const exists = fs.existsSync(file);
    if (Object.keys(next).length === 0) {
      if (!exists) continue;
      fs.rmSync(file);
      writtenFiles.push(file);
      continue;
    }
    const before = exists ? fs.readFileSync(file, 'utf8') : '';
    if (before === renderAreaFile(rootDir, result.language, area, next)) continue;
    writeAreaFile(rootDir, result.language, area, next);
    writtenFiles.push(file);
  }
  return writtenFiles;
}
