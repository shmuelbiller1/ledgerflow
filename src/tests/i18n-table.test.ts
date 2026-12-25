import test, { describe } from 'node:test';
import { BASE_LANGUAGE, isMenuLanguage, LANGUAGES } from '../locales/config';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';
import {
  applyImport,
  areaNames,
  checkImport,
  parseCsv,
  placeholderNames,
  readPlaceholderDebt,
  readAreaFile,
  readTable,
  toCsv,
  whereUsed,
} from '../../scripts/i18n-files.js';
import { hebrewTextLines } from '../../scripts/quality-metrics.js';
import enPurchases from '../locales/en/purchases.json';
import hePurchases from '../locales/he/purchases.json';

/**
 * The text table's shape and its two scripts (I18N-1).
 *
 * What this file refuses:
 *  - a language that is missing a row, or a row whose `{places}` no longer match English;
 *  - an import that would move English (a translation of last week's sentence), invent an ID, or drop
 *    a `{name}` that a caller fills in;
 *  - Hebrew written inside the code instead of a row — the ratchet, which may only go down;
 *  - a language file that would be downloaded with the page instead of when a screen needs it.
 */

const root = process.cwd();
const baseline: { hebrewTextLines?: number } = JSON.parse(
  fs.readFileSync(path.join(root, 'quality-baseline.json'), 'utf8')
);

function withTempTree(files: Record<string, string>, run: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-i18n-'));
  try {
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(dir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('the text table on disk', () => {
  test('menu languages have every area and row; other languages keep only translated rows in English order', () => {
    const table = readTable(root);
    const englishAreas = areaNames(root, BASE_LANGUAGE);
    assert.ok(englishAreas.length > 0, 'src/locales/en must hold at least one area');
    for (const language of LANGUAGES) {
      if (language === BASE_LANGUAGE) continue;
      const menuLanguage = isMenuLanguage(language);
      const areas = areaNames(root, language);
      if (menuLanguage) {
        assert.deepEqual(areas, englishAreas,
          `${language} is offered in the menu, so it must have exactly the areas English has`);
      } else {
        assert.deepEqual(areas.filter(area => !englishAreas.includes(area)), [],
          `${language} must not have an area file English does not have`);
      }
      for (const area of areas) {
        const english = readAreaFile(root, BASE_LANGUAGE, area);
        const column = readAreaFile(root, language, area);
        const englishIds = Object.keys(english);
        const ids = Object.keys(column);
        assert.ok(ids.length > 0,
          `${language}/${area}.json has no translated row — remove the file and let English fill the area`);
        assert.deepEqual(ids.filter(id => !englishIds.includes(id)), [],
          `${language}/${area}.json must not have a row English does not have`);
        const positions = ids.map(id => englishIds.indexOf(id));
        assert.deepEqual(positions, [...positions].sort((a, b) => a - b),
          `${language}/${area}.json rows must be in English order`);
        assert.deepEqual(ids.filter(id => !column[id].trim()), [],
          `${language}/${area}.json must not keep blank rows — remove them and let English fill the gap`);
        if (menuLanguage) {
          assert.deepEqual(ids, englishIds,
            `${language} is offered in the menu, so ${language}/${area}.json must have every English row`);
        }
      }
    }
    assert.ok(table.rows.length >= 10);
  });

  test('SF-19: each screen uses the same name on its menu item and title in every language', () => {
    for (const language of LANGUAGES) {
      const sales = readAreaFile(root, language, 'sales');
      const answers = readAreaFile(root, language, 'server-answers');
      const menu = readAreaFile(root, language, 'menu');
      const ledger = readAreaFile(root, language, 'ledger');
      const transactions = readAreaFile(root, language, 'transactions');
      assert.equal(sales['receivePaymentModal.receiveCustomerPayment'], answers['documents.recordPayment'],
        `${language}: payment dialog title must match the "Record a payment" menu item`);
      assert.equal(menu['registry.recurring.label'], ledger['recurringTransactionsView.recurringTransactions'],
        `${language}: recurring menu item must match the screen title`);
      assert.equal(transactions['transactionEditModalView.editLedgerEntryDetails'], transactions['transactionRow.editTransactionDetails'],
        `${language}: edit dialog title must match the row button`);
    }
  });

  test('English has no blank row, and every other column keeps English’s places', () => {
    const table = readTable(root);
    // Rows whose places differ today, each with the reason. I18N-2 moved ~4,800 sentences out of the
    // code word for word, and a few of them already dropped a place (`{n} row` / `שורה אחת`) or had no
    // place for English's plural suffix. Fixing that is a wording change, which a move may not make, so
    // each is written down here; the file may only shrink, and an entry that is no longer a mismatch
    // fails this test just like a new one would.
    // Each names exactly which places are gone, so a row listed for one cannot quietly lose another.
    const debt = readPlaceholderDebt(root);
    const seen = new Set<string>();
    for (const row of table.rows) {
      assert.ok(row.cells.en.trim() !== '', `en has no text for ${row.area}/${row.id}`);
      const expected = placeholderNames(row.cells.en);
      for (const language of table.languages) {
        if (language === 'en') continue;
        const value = row.cells[language];
        if (!value.trim()) continue; // a blank cell shows English (src/locales/table.ts)
        const same = JSON.stringify(placeholderNames(value)) === JSON.stringify(expected);
        const key = `${row.area}/${row.id}`;
        if (same) continue;
        assert.ok(debt[key], `${language} needs the same places as English in ${key} (or a line in src/locales/placeholder-debt.json that says why not)`);
        const found = placeholderNames(value);
        assert.deepEqual(found.filter(name => !expected.includes(name)), [], `${language} has a place in ${key} that English never fills in`);
        assert.deepEqual(expected.filter(name => !found.includes(name)), [...debt[key].missing].sort(), `${language} drops other places in ${key} than the ones written down`);
        assert.ok(debt[key].why.trim().length > 20, `the reason for ${key} must say what is wrong`);
        seen.add(key);
      }
    }
    const stale = Object.keys(debt).filter(key => !seen.has(key));
    assert.deepEqual(stale, [], 'these rows keep English’s places now — take them out of placeholder-debt.json');
  });

  test('every area file has a module that names it, and every module has a file', () => {
    const modules = fs.readdirSync(path.join(root, 'src/locales/areas')).filter(file => file.endsWith('.ts'));
    const declared = modules.map(file => {
      const source = fs.readFileSync(path.join(root, 'src/locales/areas', file), 'utf8');
      const match = /defineArea\(\s*'([a-z0-9-]+)'/.exec(source);
      assert.ok(match, `src/locales/areas/${file} must call defineArea('<area>', …)`);
      return match[1];
    });
    assert.deepEqual(declared.sort(), areaNames(root, 'en'), 'the area modules and src/locales/en must name the same areas');
  });

  test('the English the screens show is the table’s English, word for word', () => {
    assert.deepEqual(Object.keys(enPurchases), Object.keys(hePurchases));
    assert.equal(enPurchases['billApproval.heading'], 'Decide this bill');
    assert.equal(hePurchases['billApproval.heading'], 'החלטה על החשבונית');
    assert.equal(hePurchases['billApproval.notChanged'], 'דבר לא השתנה: החשבונית עדיין ממתינה לאישור.');
  });
});

describe('i18n:export and i18n:import', () => {
  test('a fresh export imported back changes nothing', () => {
    const csv = toCsv(readTable(root), whereUsed(root));
    const result = checkImport(root, csv, 'he');
    assert.deepEqual(result.problems, []);
    assert.equal(result.changed, 0, 'the Hebrew column is already what the export says');
    assert.deepEqual(applyImport(root, result), [], 'no file is rewritten when nothing changed');
  });

  test('the spreadsheet has a row per text, a column per language, and where each row is used', () => {
    const rows = parseCsv(toCsv(readTable(root), whereUsed(root)));
    assert.deepEqual(rows[0], ['id', 'area', 'en', 'he', 'es', 'usedIn']);
    const heading = rows.find(row => row[0] === 'billApproval.heading');
    assert.ok(heading);
    assert.equal(heading[1], 'purchases');
    assert.equal(heading[2], 'Decide this bill');
    assert.equal(heading[3], 'החלטה על החשבונית');
    assert.match(heading[5], /src\/components\/purchases\/BillApprovalDecision\.tsx/);
  });

  test('export lists every configured language, even before its folder exists', () => {
    withTempTree(
      {
        'src/locales/en/box.json': '{\n  "box.save": "Save"\n}\n',
      },
      dir => {
        const table = readTable(dir);
        assert.deepEqual(table.languages, ['en', 'he', 'es'], 'columns come from LANGUAGES, not only existing folders');
        const rows = parseCsv(toCsv(table));
        assert.deepEqual(rows[0], ['id', 'area', 'en', 'he', 'es', 'usedIn']);
        assert.equal(rows[1][3], '', 'a language without a folder exports as blank cells');
        assert.equal(rows[1][4], '', 'every configured language has a column');
        const filled = '\ufeffid,area,en,he,usedIn\nbox.save,box,Save,שמור,\n';
        const result = checkImport(dir, filled, 'he');
        assert.deepEqual(result.problems, []);
        assert.equal(result.changed, 1);
        const written = applyImport(dir, result);
        assert.equal(written.length, 1);
        assert.deepEqual(readAreaFile(dir, 'he', 'box'), { 'box.save': 'שמור' });
        const roundTrip = checkImport(dir, filled, 'he');
        assert.deepEqual(roundTrip.problems, []);
        assert.equal(roundTrip.changed, 0);
      }
    );
  });

  test('the same ID in two areas is imported by (area, id)', () => {
    withTempTree(
      {
        'src/locales/en/one.json': '{\n  "cancel": "Cancel"\n}\n',
        'src/locales/en/two.json': '{\n  "cancel": "Cancel"\n}\n',
      },
      dir => {
        const exported = parseCsv(toCsv(readTable(dir)));
        assert.equal(exported.filter(row => row[0] === 'cancel').length, 2, 'export keeps both areas');
        const filled = '\ufeffid,area,en,he,usedIn\ncancel,one,Cancel,בטל,\ncancel,two,Cancel,בטל שני,\n';
        const result = checkImport(dir, filled, 'he');
        assert.deepEqual(result.problems, []);
        assert.equal(result.changed, 2);
        applyImport(dir, result);
        assert.deepEqual(readAreaFile(dir, 'he', 'one'), { cancel: 'בטל' });
        assert.deepEqual(readAreaFile(dir, 'he', 'two'), { cancel: 'בטל שני' });
        const withoutArea = checkImport(dir, '\ufeffid,en,he\ncancel,Cancel,בטל\n', 'he');
        assert.equal(withoutArea.problems.length, 1);
        assert.match(withoutArea.problems[0], /more than one area/);
      }
    );
  });

  test('an import writes only translated rows, makes no file for an untranslated area, and fills a {} file', () => {
    withTempTree(
      {
        'src/locales/en/one.json': '{\n  "one.a": "A",\n  "one.b": "B"\n}\n',
        'src/locales/en/three.json': '{\n  "three.a": "A"\n}\n',
        'src/locales/en/two.json': '{\n  "two.a": "A"\n}\n',
        'src/locales/es/three.json': '{}\n',
        'src/locales/es/two.json': '{}\n',
      },
      dir => {
        const csv = '\ufeffid,area,en,es\none.a,one,A,Uno A\none.b,one,B,\nthree.a,three,A,\ntwo.a,two,A,Dos A\n';
        const result = checkImport(dir, csv, 'es');
        assert.deepEqual(result.problems, []);
        assert.equal(result.changed, 2);
        const written = applyImport(dir, result);
        assert.equal(written.length, 3, 'two files written and the empty file removed');
        assert.deepEqual(readAreaFile(dir, 'es', 'one'), { 'one.a': 'Uno A' }, 'an untranslated row is not stored blank');
        assert.deepEqual(readAreaFile(dir, 'es', 'two'), { 'two.a': 'Dos A' }, 'a {} file can be filled');
        assert.equal(fs.existsSync(path.join(dir, 'src/locales/es/three.json')), false,
          'an area with no translated row has no file at all');
        const roundTrip = checkImport(dir, csv, 'es');
        assert.deepEqual(roundTrip.problems, []);
        assert.equal(roundTrip.changed, 0);
      }
    );
  });

  test('a filled-in column is written to that language only', () => {
    withTempTree(
      {
        'src/locales/en/box.json': '{\n  "box.save": "Save"\n}\n',
        'src/locales/he/box.json': '{\n  "box.save": "שמור"\n}\n',
      },
      dir => {
        const csv = '\ufeffid,area,en,he\nbox.save,box,Save,שמירה\n';
        const result = checkImport(dir, csv, 'he');
        assert.deepEqual(result.problems, []);
        assert.equal(result.changed, 1);
        const written = applyImport(dir, result);
        assert.equal(written.length, 1);
        assert.deepEqual(readAreaFile(dir, 'he', 'box'), { 'box.save': 'שמירה' });
        assert.deepEqual(readAreaFile(dir, 'en', 'box'), { 'box.save': 'Save' }, 'English is never written by an import');
      }
    );
  });

  test('an unknown row, changed English, and a broken place are all refused', () => {
    withTempTree(
      {
        'src/locales/en/box.json': '{\n  "box.save": "Save {count} boxes"\n}\n',
        'src/locales/he/box.json': '{\n  "box.save": "שמור {count} ארגזים"\n}\n',
      },
      dir => {
        const unknown = checkImport(dir, '\ufeffid,area,en,he\nbox.nothing,box,Save {count} boxes,שמירה\n', 'he');
        assert.equal(unknown.problems.length, 1);
        assert.match(unknown.problems[0], /is not a row of the table/);
        assert.deepEqual(applyImport(dir, unknown), [], 'nothing is written when a row is refused');

        const changedEnglish = checkImport(dir, '\ufeffid,area,en,he\nbox.save,box,Save boxes,שמירה\n', 'he');
        assert.equal(changedEnglish.problems.length, 1);
        assert.match(changedEnglish.problems[0], /the English of "box\.save" changed since the export/);

        const missingPlace = checkImport(dir, '\ufeffid,area,en,he\nbox.save,box,Save {count} boxes,שמירה\n', 'he');
        assert.equal(missingPlace.problems.length, 1);
        assert.match(missingPlace.problems[0], /missing \{count\}/);

        const inventedPlace = checkImport(dir, '\ufeffid,area,en,he\nbox.save,box,Save {count} boxes,שמירה {name}\n', 'he');
        assert.equal(inventedPlace.problems.length, 1);
        assert.match(inventedPlace.problems[0], /\{name\}, which the text never fills in/);

        const twice = checkImport(dir, '\ufeffid,area,en,he\nbox.save,box,Save {count} boxes,שמור {count} ארגזים\nbox.save,box,Save {count} boxes,שמור {count} ארגזים\n', 'he');
        assert.equal(twice.problems.length, 1);
        assert.match(twice.problems[0], /appears twice/);

        const noColumn = checkImport(dir, '\ufeffid,area,en\nbox.save,box,Save {count} boxes\n', 'he');
        assert.equal(noColumn.problems.length, 1);
        assert.match(noColumn.problems[0], /no "he" column/);
      }
    );
  });

  test('a language the app cannot show is refused, with the line that fixes it', () => {
    const result = checkImport(root, '\ufeffid,area,en,de\nbillApproval.approve,purchases,Approve,Genehmigen\n', 'de');
    assert.equal(result.problems.length, 1, 'one problem — the language itself — not one per row');
    assert.match(result.problems[0], /not a language this app can show.*src\/locales\/config\.ts/);
    assert.deepEqual(applyImport(root, result), [], 'a refused import writes nothing');
    assert.equal(fs.existsSync(path.join(root, 'src/locales/de')), false);
  });

  test('lines with commas, quotes and newlines survive a round trip', () => {
    const rows = parseCsv('id,en\n"a.b","One, ""two""\nthree"\n');
    assert.deepEqual(rows[1], ['a.b', 'One, "two"\nthree']);
  });
});

describe('the Hebrew ratchet', () => {
  test('Hebrew written inside the code never goes up', () => {
    const current = hebrewTextLines(root);
    const limit = baseline.hebrewTextLines;
    assert.equal(typeof limit, 'number', 'quality-baseline.json must carry hebrewTextLines (run npm run ratchet:update)');
    const worst = current.files.slice(0, 8).map(entry => `${entry.file} (${entry.lines})`).join(', ');
    assert.ok(current.lines <= (limit as number),
      `Hebrew lines in code rose from ${limit} to ${current.lines}: move the text into src/locales/<language>/<area>.json ` +
      `(npm run i18n:export). Largest files today: ${worst}`);
  });

  test('the worked example holds no Hebrew and no English words', () => {
    const source = fs.readFileSync(path.join(root, 'src/components/purchases/BillApprovalDecision.tsx'), 'utf8');
    assert.doesNotMatch(source, /[\u0590-\u05FF]/);
    assert.doesNotMatch(source, /'Decide this bill'|'Approve'|'Reject'/,
      'the panel reads rows: t(\'billApproval.heading\')');
    assert.match(source, /useArea\(purchases\)/);
  });
});

describe('only the chosen language is downloaded', () => {
  test('the shared table and the server-side half pull no language file at all', () => {
    for (const entry of ['src/locales/table.ts', 'src/locales/area.ts']) {
      const result = esbuild.buildSync({
        entryPoints: [path.join(root, entry)],
        bundle: true,
        write: false,
        metafile: true,
        format: 'esm',
        platform: 'node',
        logLevel: 'silent',
      });
      const inputs = Object.keys(result.metafile?.inputs ?? {});
      assert.deepEqual(inputs.filter(file => file.endsWith('.json')), [], `${entry} holds no text: English comes from each area module`);
      assert.deepEqual(inputs.filter(file => /[\\/]react|useUIStore/.test(file)), [],
        `the server imports ${entry}, so it must not reach React or a store`);
    }
  });

  test('the loader is the one dynamic import, so the bundler makes a chunk per language and area', () => {
    const loader = fs.readFileSync(path.join(root, 'src/locales/load.ts'), 'utf8');
    for (const language of LANGUAGES.filter(code => code !== BASE_LANGUAGE)) {
      const template = `${language}: area => import(\`./${language}/\${area}.json\`)`;
      const glob = `import.meta.glob<Column>('./${language}/*.json')`;
      assert.ok(loader.includes(template) || loader.includes(glob),
        `${language}: a template import or Vite glob is what emits one chunk per language/area; a literal path would bundle every column`);
    }
    assert.doesNotMatch(loader, /import\(`\.\/(?:en|\$\{language\})\//,
      'English is in the page already: a list of its files would travel with the first screen for nothing');
    for (const file of ['src/locales/table.ts', 'src/locales/area.ts', 'src/locales/useArea.ts', 'src/locales/config.ts']) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      assert.doesNotMatch(source, /from '\.\/[a-z]{2}\/|import\(['"]\.\/[a-z]{2}\//, `${file} must not name a language file`);
    }
  });

  test('an area module carries the English column and never the other one', () => {
    const result = esbuild.buildSync({
      entryPoints: [path.join(root, 'src/locales/areas/purchases.ts')],
      bundle: true,
      write: false,
      metafile: true,
      format: 'esm',
      platform: 'node',
      logLevel: 'silent',
    });
    const inputs = Object.keys(result.metafile?.inputs ?? {}).map(file => file.split(path.sep).join('/'));
    assert.ok(inputs.some(file => file.endsWith('src/locales/en/purchases.json')), 'the English column is in the page');
    assert.deepEqual(inputs.filter(file => /src\/locales\/he\//.test(file)), [], 'the Hebrew column is fetched, never bundled eagerly');
  });
});
