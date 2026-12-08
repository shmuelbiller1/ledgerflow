/**
 * C-92: every on-screen report column on the walk surface answers in Hebrew.
 *
 * The registry's 171 report titles were already bilingual; this closes the column half for the
 * surface C-93 walks (reporting/, ledger/, finance/ report screens): no raw `header: '…'` literal
 * may remain in a grid column — each goes through `reportText(key, english)` so the Hebrew table
 * answers, and every key used that way must carry a non-English Hebrew entry.
 *
 * Two exemptions, both deliberate:
 *  - `'#'` — the row-number column, language-neutral;
 *  - export-file columns (`{ header, key, width }` for `exportToExcel`) — they name columns in
 *    downloaded spreadsheets, where the English headers are the pinned, formula-safe contract.
 */
// Source-level pin: it reads the same module list the C-93 walk mounts, straight from disk.
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { translateReportString } from '../lib/i18n/reportTranslations';
import { reportScreenPaths } from './helpers/reportScreens';

/** Export columns name the file, not the screen: `{ header, key, width }` is that shape. */
function isExportColumn(source: string, at: number): boolean {
  const window = source.slice(at, at + 160);
  return /\bkey:/.test(window) && /\bwidth:/.test(window);
}

test('C-92: every grid column header on the report surface is a reportText key with Hebrew', () => {
  const files = reportScreenPaths();
  assert.ok(files.length >= 150, `expected the report surface, found ${files.length} modules`);

  const rawLiterals: string[] = [];
  const missingHebrew: string[] = [];
  let keyed = 0;

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const pattern = /header:\s*(?:'([^']+)'|"([^"]+)")/g;
    for (const match of source.matchAll(pattern)) {
      const literal = match[1] ?? match[2] ?? '';
      if (literal === '#') continue;
      if (isExportColumn(source, match.index ?? 0)) continue;
      rawLiterals.push(`${file.replace(/^src\//, '')}: ${literal}`);
    }
    for (const match of source.matchAll(/header:\s*reportText\(\s*'([^']+)'/g)) {
      keyed += 1;
      const key = match[1];
      const he = translateReportString(key, 'he', '');
      const en = translateReportString(key, 'en', '');
      if (!he.trim() || he === en || !/[֐-׿]/.test(he)) {
        missingHebrew.push(`${file.replace(/^src\//, '')}: ${key}`);
      }
    }
  }

  assert.deepEqual(rawLiterals, [], `raw column literals left (wrap with reportText):\n${rawLiterals.join('\n')}`);
  assert.deepEqual(missingHebrew, [], `column keys without Hebrew:\n${missingHebrew.join('\n')}`);
  assert.ok(keyed >= 100, `expected the keyed column surface, found ${keyed} reportText headers`);
});
