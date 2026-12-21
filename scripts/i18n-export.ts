import fs from 'node:fs';
import path from 'node:path';
import { BASE_LANGUAGE } from '../src/locales/config';
import { LOCALES_DIR, readTable, toCsv, whereUsed } from './i18n-files.js';

/**
 * Writes the whole text table as one spreadsheet: `npm run i18n:export` (I18N-1).
 *
 * One row per text with its readable ID, one column per language, and a `usedIn` column naming the
 * files that show it. A translator fills a column; `npm run i18n:import file.csv --lang es` reads it
 * back — new languages never touch a screen.
 *
 * Columns: id, area, en, he, …, usedIn. Starts with a UTF-8 BOM so Excel shows the Hebrew column as
 * Hebrew. Options: `--out <file>` (default `i18n.csv`).
 */
function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

const out = argument('--out', 'i18n.csv');
const table = readTable();
if (table.rows.length === 0) {
  console.error(`No rows found under ${LOCALES_DIR}. Nothing to export.`);
  process.exit(1);
}

const csv = toCsv(table, whereUsed());
fs.writeFileSync(path.resolve(out), csv);

const perLanguage = table.languages
  .map(language => {
    const filled = table.rows.filter(row => (row.cells[language] ?? '').trim() !== '').length;
    return `${language} ${filled}/${table.rows.length}`;
  })
  .join(' · ');
const areaCount = `${table.areas.length} area${table.areas.length === 1 ? '' : 's'}`;
console.log(`${table.rows.length} rows (${areaCount}) → ${out}`);
console.log(`filled cells: ${perLanguage}`);
console.log(`English is the column other columns are checked against (${BASE_LANGUAGE}).`);
console.log(`Next: translate a column, then npm run i18n:import ${out} --lang <code>`);
