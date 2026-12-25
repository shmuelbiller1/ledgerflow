import fs from 'node:fs';
import path from 'node:path';
import { LANGUAGES, isLanguage } from '../src/locales/config';
import { LOCALES_DIR, applyImport, checkImport, readTable } from './i18n-files.js';

/**
 * Reads a filled-in column back into the table: `npm run i18n:import file.csv --lang es` (I18N-1).
 *
 * It refuses — and writes nothing — when a row is not in the table, when the English of a row has
 * changed since the export, or when a `{placeholder}` no longer matches English (see
 * `scripts/i18n-files.ts` for why each of those matters). A new language is one line in
 * `src/locales/config.ts` and this command; no screen names a language.
 *
 * Options: `--lang <code>` (required), `--dry-run` (report, write nothing).
 */
function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const file = process.argv.slice(2).find(value => !value.startsWith('--') && value !== argument('--lang'));
const language = argument('--lang');
const dryRun = process.argv.includes('--dry-run');

if (!file || !language) {
  console.error('Usage: npm run i18n:import <file.csv> --lang <code> [--dry-run]');
  console.error(`Languages this app can show: ${LANGUAGES.join(', ')} (src/locales/config.ts).`);
  process.exit(1);
}
if (!fs.existsSync(file)) {
  console.error(`No such file: ${file}. Run npm run i18n:export first.`);
  process.exit(1);
}

if (!isLanguage(language)) {
  console.error(`"${language}" is not a language this app can show yet.`);
  console.error(`Add it to LANGUAGES in src/locales/config.ts (${LANGUAGES.join(', ')}), then run this again.`);
  process.exit(1);
}

const result = checkImport(process.cwd(), fs.readFileSync(file, 'utf8'), language);
if (result.problems.length > 0) {
  console.error(`${result.problems.length} problem${result.problems.length === 1 ? '' : 's'} — nothing was written:`);
  for (const problem of result.problems.slice(0, 50)) console.error(`  · ${problem}`);
  if (result.problems.length > 50) console.error(`  · … and ${result.problems.length - 50} more`);
  process.exit(1);
}

const table = readTable();
const filled = table.rows.filter(row => (result.written[row.area]?.[row.id] ?? '').trim() !== '').length;
if (dryRun) {
  console.log(`Would write ${result.changed} changed cells into ${LOCALES_DIR}/${language}/ (${filled}/${table.rows.length} rows filled). Nothing was written (--dry-run).`);
  process.exit(0);
}

const files = applyImport(process.cwd(), result);
if (files.length === 0) {
  console.log(`No change: ${LOCALES_DIR}/${language}/ already matches ${path.basename(file)} (${filled}/${table.rows.length} rows filled).`);
  process.exit(0);
}
console.log(`Wrote ${result.changed} changed cells in ${files.length} file${files.length === 1 ? '' : 's'}:`);
for (const written of files) console.log(`  · ${path.relative(process.cwd(), written)}`);
console.log(`${filled}/${table.rows.length} rows filled in ${language}; a missing row shows English.`);
