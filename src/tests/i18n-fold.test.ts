import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readAreaFile, readTable } from '../../scripts/i18n-files.js';
import { loadAreaText } from '../locales/load';
import { readText } from '../locales/table';
import { REPORTS_TRANSLATION_BUNDLE, translateReportString } from '../lib/i18n/reportTranslations';
import { SHARED_REPORT_STRINGS } from '../lib/i18n/reportTranslationsShared';
import { MORE_REPORT_STRINGS, R11_REPORT_STRINGS } from '../lib/i18n/reportTranslationsMore';
import { EVEN_MORE_REPORT_STRINGS } from '../lib/i18n/reportTranslationsMore2';
import { LAST_REPORT_STRINGS } from '../lib/i18n/reportTranslationsMore3';
import { FIFTH_REPORT_STRINGS } from '../lib/i18n/reportTranslationsMore4';
import { REPORT_STRINGS_5 } from '../lib/i18n/reportTranslationsMore5';
import { REPORT_STRINGS_6 } from '../lib/i18n/reportTranslationsMore6';
import { REPORT_STRINGS_7 } from '../lib/i18n/reportTranslationsMore7';
import { REPORT_STRINGS_8 } from '../lib/i18n/reportTranslationsMore8';
import { REPORT_STRINGS_9 } from '../lib/i18n/reportTranslationsMore9';
import { OVERVIEW_TRANSLATIONS, overviewText } from '../lib/i18n/overviewTranslations';
import { ONBOARDING_STRINGS, onboardingText } from '../lib/i18n/onboardingTranslations';
import { SCREEN_TEXT_PARTS } from '../lib/i18n/screens';
import { SETUP_TRANSLATIONS, setupText } from '../lib/i18n/setupTranslations';

/**
 * I18N-2: the tables that were written in TypeScript are rows of the text table now.
 *
 * The move was allowed to change no word, so this file asks exactly that: every count is the count the
 * table held before the move, every row the modules answer is the row in the JSON files (English and
 * Hebrew), and an ID reaches the same sentence through the old reader and through the table's `t()`.
 */

const root = process.cwd();

const FOLDED_AREAS = [
  'reports-shared', 'reports-r11', 'reports-more', 'reports-more2', 'reports-more3', 'reports-more4',
  'reports-more5', 'reports-more6', 'reports-more7', 'reports-more8', 'reports-more9', 'reports-main',
  'overview', 'onboarding', 'setup',
  // the screens' smaller text parts (G-6 round 2), each a `screenTextPart('<screen>', …)`
  'screen-forensics-audit-trail', 'screen-forensics-audit', 'screen-forensics-data-health', 'screen-help-view',
  'screen-overview-dashboard', 'screen-planning-budgets', 'screen-planning-forecast', 'screen-settings',
  'screen-support', 'screen-transactions-attachments', 'screen-transactions-drill-down',
  'screen-transactions-journal-toolbar', 'screen-transactions-linked-record', 'screen-transactions-record-notes',
];

/** The counts on the day of the move: a row that disappears would change one of these. */
const COUNTS: Record<string, number> = {
  'screen-strings': 343,
  'screen-help': 234,
  'reports-shared': 69, // twenty rows went with the made-up scan figures of the old entry checks; no screen names them
  'reports-r11': 40,
  'reports-more': 563, // two rows added: unexplained cash label and description (TB-9)
  'reports-more2': 510,
  'reports-more3': 458, // three rows added: stock bought to resell, in the use-tax estimate
  'reports-more4': 680,
  'reports-more5': 577,
  'reports-more6': 665,
  'reports-more7': 93,
  'reports-more8': 22,
  'reports-more9': 50,
  'reports-main': 486, // the label picker's six rows moved to `common`: a list screen reads them too (D-62); three rows added: statement empty states and PDF button name (SF-38, SF-39); two rows added: tax-by-rate reclaimable caption and In costs column (TB-20); nine rows added for the cash flow sections and drill-down (F-26)
  overview: 72,
  onboarding: 73, // two rows added for waiting labels (password reset, policy acceptance)
  setup: 159, // two for sending answers back to the connected AI; 40 added with "Let Flo set up your books"; one added: setup.loading waiting label; eleven for the Connect your AI setup step; two for try/still; thirty-one for plan disclosures; one added: repairs not done yet; five for the setup review link errors and missing books; ten for the connected-AI check, business-kind proposal and chart-gap notes
  'screen-forensics-audit': 31, // "Security protocols active" was a fixed 4, not a check
  'screen-forensics-audit-trail': 22,
  'screen-forensics-data-health': 17,
  'screen-help-view': 20,
  'screen-overview-dashboard': 10,
  'screen-planning-budgets': 56,
  'screen-planning-forecast': 31,
  'screen-settings': 17,
  'screen-support': 59,
  'screen-transactions-attachments': 21,
  'screen-transactions-drill-down': 32,
  'screen-transactions-journal-toolbar': 37, // five rows added: the In/Out totals view switch and its labels
  'screen-transactions-linked-record': 61,
  'screen-transactions-record-notes': 32,
};

describe('I18N-2: the folded tables', () => {
  test('each area is a column pair: the same rows, in the same order, in both languages', () => {
    for (const area of FOLDED_AREAS) {
      const en = readAreaFile(root, 'en', area);
      const he = readAreaFile(root, 'he', area);
      assert.deepEqual(Object.keys(he), Object.keys(en), `${area}: Hebrew must hold English's rows, in order`);
      assert.equal(Object.keys(en).length, COUNTS[area], `${area}: the rows the move carried`);
    }
  });

  test('the table has every moved row, and no English or Hebrew cell is blank', () => {
    const table = readTable(root);
    const byArea = new Map<string, number>();
    for (const row of table.rows) byArea.set(row.area, (byArea.get(row.area) ?? 0) + 1);
    for (const area of FOLDED_AREAS) {
      assert.equal(byArea.get(area), COUNTS[area], `${area}: every row is read by the table`);
      for (const row of table.rows.filter(entry => entry.area === area)) {
        assert.ok(row.cells.en.trim(), `${area}/${row.id} has no English`);
        assert.ok(row.cells.he.trim(), `${area}/${row.id} has no Hebrew`);
      }
    }
  });

  test('the readers answer the files, word for word, in both languages', () => {
    const samples: [string, string][] = [
      ['reports-main', 'title'],
      ['reports-more', 'r.still-owed-one'],
      ['reports-more2', 'r.n-row'],
      ['reports-more4', 'r.cap.badge.calc'],
      ['reports-more6', 'r.group-close-status'],
      ['reports-r11', 'r.load-full-range'],
    ];
    for (const [area, id] of samples) {
      const en = readAreaFile(root, 'en', area)[id];
      const he = readAreaFile(root, 'he', area)[id];
      if (en === undefined) continue;
      assert.equal(translateReportString(id, 'en'), en, `${area}/${id} in English`);
      if (he !== undefined) assert.equal(translateReportString(id, 'he'), he, `${area}/${id} in Hebrew`);
    }
    const overviewKey = Object.keys(readAreaFile(root, 'en', 'overview'))[0];
    assert.equal(overviewText(overviewKey as never, 'en'), readAreaFile(root, 'en', 'overview')[overviewKey]);
    assert.equal(overviewText(overviewKey as never, 'he'), readAreaFile(root, 'he', 'overview')[overviewKey]);
    const onboardingKey = Object.keys(readAreaFile(root, 'en', 'onboarding'))[0];
    assert.equal(onboardingText(onboardingKey as never, 'he'), readAreaFile(root, 'he', 'onboarding')[onboardingKey]);
    const setupKey = Object.keys(readAreaFile(root, 'en', 'setup'))[0];
    assert.equal(setupText(setupKey as never, 'he'), readAreaFile(root, 'he', 'setup')[setupKey]);
  });

  test('the arrays the screens import still hold every row, in the order they did', () => {
    assert.equal(REPORTS_TRANSLATION_BUNDLE.strings.length, 4213, 'the Reports bundle: the rows it had before the move, and the ones added since'); // +2: tax-by-rate reclaimable caption and In costs column (TB-20); +9: cash flow sections and drill-down (F-26); +2: unexplained cash label and description (TB-9)
    assert.equal(SHARED_REPORT_STRINGS.length, 69);
    assert.equal(R11_REPORT_STRINGS.length, 40);
    assert.equal(MORE_REPORT_STRINGS.length, 3658);
    assert.equal(EVEN_MORE_REPORT_STRINGS.length, 510);
    assert.equal(LAST_REPORT_STRINGS.length, 458);
    assert.equal(FIFTH_REPORT_STRINGS.length, 680);
    assert.equal(REPORT_STRINGS_5.length, 577);
    assert.equal(REPORT_STRINGS_6.length, 665);
    assert.equal(REPORT_STRINGS_7.length, 93);
    assert.equal(REPORT_STRINGS_8.length, 22);
    assert.equal(REPORT_STRINGS_9.length, 50);
    assert.equal(OVERVIEW_TRANSLATIONS.length, 72);
    assert.equal(ONBOARDING_STRINGS.length, 73, 'two rows added for waiting labels (password reset, policy acceptance)');
    assert.equal(SETUP_TRANSLATIONS.length, 159, 'two for sending answers to the connected AI; eleven rows added for the Connect your AI setup step; two for try/still in setup; thirty-one for all plan disclosures; one for repairs not done yet; five for setup review link errors and missing books; ten for the connected-AI check, business-kind proposal and chart-gap notes');
    assert.equal(SCREEN_TEXT_PARTS.length, 14, 'the screens’ text parts');
    assert.equal(SCREEN_TEXT_PARTS.reduce((total, part) => total + part.strings.length, 0), 446, 'their rows');
    // the shared table is first in the bundle, as it was: a key listed twice kept the first copy
    assert.equal(REPORTS_TRANSLATION_BUNDLE.strings[0].key, SHARED_REPORT_STRINGS[0].key);
    assert.equal(REPORTS_TRANSLATION_BUNDLE.strings.at(-1)?.key, MORE_REPORT_STRINGS.at(-1)?.key);
  });

  test('a moved row is reachable by its ID through the table itself', async () => {
    assert.equal(readText('reports-more2', 'r.n-row', undefined, 'he'), readAreaFile(root, 'he', 'reports-more2')['r.n-row']);
    assert.equal(readText('overview', 'firstHour.region', undefined, 'en'), 'First-hour bookkeeping guide');
    await loadAreaText('he', 'purchases');
    assert.equal(readText('purchases', 'billApproval.heading', undefined, 'he'), 'החלטה על החשבונית');
  });

  test('every area has the module that names it, and the module carries the English column', () => {
    for (const area of FOLDED_AREAS) {
      const file = path.join(root, 'src', 'locales', 'areas', `${area}.ts`);
      const source = fs.readFileSync(file, 'utf8');
      assert.match(source, new RegExp(`defineArea\\('${area}'`), `src/locales/areas/${area}.ts must name its area`);
      assert.doesNotMatch(source, /locales\/he\//, 'an area module carries the English column, never the other one');
    }
  });
});
