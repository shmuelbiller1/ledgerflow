import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { areaVariable, convertFolder, hasHebrew, slugId } from '../../scripts/i18n-convert.js';
import { readAreaFile } from '../../scripts/i18n-files.js';

/**
 * `npm run i18n:convert` (I18N-1): the script that moves a folder's English/Hebrew pairs into the table.
 *
 * Every test asks the same two questions the owner asked of the move: is the wording identical before
 * and after, and did the script leave alone anything it could not recognise for sure?
 */

function withTree(files: Record<string, string>, run: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-convert-'));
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

const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

describe('i18n:convert — the pieces', () => {
  test('IDs are readable and stable', () => {
    assert.equal(slugId('Bill approval'), 'bill.approval');
    assert.equal(slugId('Save & close'), 'save.close');
    assert.equal(slugId("Today's report"), 'todays.report');
    assert.equal(slugId('…'), 'text');
    assert.equal(areaVariable('bill-approval'), 'billApproval');
    assert.equal(areaVariable('sales'), 'sales');
    assert.equal(hasHebrew('שלום'), true);
    assert.equal(hasHebrew('Hello'), false);
  });
});

describe('i18n:convert — a language choice', () => {
  const component = `import React from 'react';
import { useUIStore } from '../../stores/useUIStore';

/** A panel. */
export function Panel() {
  const language = useUIStore(s => s.language);
  const heading = language === 'he' ? 'שלום' : 'Hello';
  return <h2>{heading}</h2>;
}
`;

  test('the pair becomes a row, the choice becomes t(…), and the words do not change', () => {
    withTree({ 'src/components/demo/Panel.tsx': component }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.equal(report.area, 'demo');
      assert.deepEqual(report.rows, [{ id: 'hello', en: 'Hello', he: 'שלום' }]);
      assert.deepEqual(readAreaFile(dir, 'en', 'demo'), { hello: 'Hello' });
      assert.deepEqual(readAreaFile(dir, 'he', 'demo'), { hello: 'שלום' },
        'the Hebrew a screen shows is the same text as before the move');

      const after = read(dir, 'src/components/demo/Panel.tsx');
      assert.match(after, /const t = useArea\(demo\);/);
      assert.match(after, /const heading = t\('hello'\);/);
      assert.doesNotMatch(after, /שלום|'Hello'/, 'nothing of the pair is left in the screen');
      assert.match(after, /import \{ useArea \} from '\.\.\/\.\.\/locales\/useArea';/);
      assert.match(after, /import \{ demo \} from '\.\.\/\.\.\/locales\/areas\/demo';/);
      assert.match(read(dir, 'src/locales/areas/demo.ts'), /export const demo = defineArea\('demo', en\);/);
    });
  });

  test('a second run adds no row twice and rewrites nothing', () => {
    withTree({ 'src/components/demo/Panel.tsx': component }, dir => {
      convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      const first = read(dir, 'src/components/demo/Panel.tsx');
      const again = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.deepEqual(again.rows, []);
      assert.deepEqual(again.rewritten, []);
      assert.equal(read(dir, 'src/components/demo/Panel.tsx'), first);
    });
  });

  test('a choice inside an inner arrow gets the hook at the component top, once', () => {
    const source = `import React from 'react';

export function Panel() {
  const language = useUIStore(s => s.language);
  const nameOf = (uid?: string | null): string => {
    if (!uid) return language === 'he' ? 'מישהו' : 'someone';
    return uid;
  };
  return <p>{nameOf(null)}</p>;
}
`;
    withTree({ 'src/components/demo/Panel.tsx': source }, dir => {
      convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      const after = read(dir, 'src/components/demo/Panel.tsx');
      assert.equal(after.match(/const t = useArea\(demo\);/g)?.length, 1, 'one hook, at the component');
      assert.doesNotMatch(after, /const t = demo\.t;/, 'a hook and a module-level t would shadow each other');
      assert.match(after, /if \(!uid\) return t\('someone'\);/);
    });
  });

  test('a language flag the move leaves unused is reported, not silently left behind', () => {
    const source = `export function Panel() {
  const language = useUIStore(s => s.language);
  const he = language === 'he';
  return <p>{he ? 'הערה' : 'Note'}</p>;
}
`;
    withTree({ 'src/components/demo/Panel.tsx': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.equal(report.rows.length, 1);
      assert.match(report.unsure.map(entry => entry.reason).join(' '), /`he` only chose between the two texts/);
    });
  });

  test('a dry run writes nothing and still prints the plan', () => {
    withTree({ 'src/components/demo/Panel.tsx': component }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo', dryRun: true });
      assert.equal(report.rows.length, 1);
      assert.equal(report.written.length, 2, 'the plan names the two files it would write');
      assert.equal(fs.existsSync(path.join(dir, 'src/locales/en/demo.json')), false);
      assert.equal(read(dir, 'src/components/demo/Panel.tsx'), component);
    });
  });

  test('a plain module gets `const t = <area>.t` after its imports, and the choice is rewired', () => {
    const module = `const labels = { rtl: true };

export function title() {
  return getLanguage() === 'he' ? 'דוחות' : 'Reports';
}
`;
    withTree({ 'src/lib/thing.ts': module }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/lib', area: 'thing' });
      assert.equal(report.area, 'thing');
      const after = read(dir, 'src/lib/thing.ts');
      assert.match(after, /const t = thing\.t;/);
      assert.match(after, /return t\('reports'\);/);
      assert.deepEqual(readAreaFile(dir, 'he', 'thing'), { reports: 'דוחות' });
    });
  });
});

describe('i18n:convert — what it refuses to guess', () => {
  test('a conditional that does not say it is a language choice is listed, not changed', () => {
    const source = `export function Note({ isRtl }: { isRtl: boolean }) {
  return <p>{isRtl ? 'הערה' : 'Note'}</p>;
}
`;
    withTree({ 'src/components/demo/Note.tsx': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.equal(report.rows.length, 0);
      const reasons = report.unsure.map(entry => entry.reason).join(' ');
      assert.match(reasons, /the condition does not say how it is a language choice/);
      assert.match(reasons, /Hebrew string in a shape this script does not recognise/);
      assert.equal(read(dir, 'src/components/demo/Note.tsx'), source);
    });
  });

  test('a helper that is handed the language is listed, not rewired (the letter keeps the caller\'s language)', () => {
    const source = `export function reminderDraft(amountText: string, language: 'en' | 'he') {
  const missing = language === 'he' ? 'לא נרשם' : 'not recorded';
  return \`\${missing}: \${amountText}\`;
}
`;
    withTree({ 'src/lib/tax/certificateReminder.ts': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/lib/tax' });
      assert.equal(report.rows.length, 0, 'no row: the wording would otherwise move without its wiring');
      const reasons = report.unsure.map(entry => entry.reason).join(' ');
      assert.match(reasons, /`language` is a parameter — the caller picks the language/);
      assert.equal(read(dir, 'src/lib/tax/certificateReminder.ts'), source, 'byte for byte the same file');
    });
  });

  test('a screen given its language as a prop is listed, not rewired', () => {
    const source = `export function Panel({ language }: { language: 'en' | 'he' }) {
  return <p>{language === 'he' ? 'שלום' : 'Hello'}</p>;
}
`;
    withTree({ 'src/components/demo/Panel.tsx': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.equal(report.rows.length, 0);
      assert.match(report.unsure.map(entry => entry.reason).join(' '), /`language` is a parameter/);
      assert.equal(read(dir, 'src/components/demo/Panel.tsx'), source);
    });
  });

  test('the same English with a different Hebrew is two rows, not one overwriting the other', () => {
    const source = `export function Panel() {
  const language = useUIStore(s => s.language);
  return <p>{language === 'he' ? 'שמור' : 'Save'} / {language === 'he' ? 'שמירה' : 'Save'}</p>;
}
`;
    withTree({ 'src/components/demo/Panel.tsx': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.deepEqual(report.rows.map(row => row.he).sort(), ['שמור', 'שמירה'].sort());
      assert.equal(new Set(report.rows.map(row => row.id)).size, 2, 'two IDs, so neither wording is lost');
      assert.deepEqual(readAreaFile(dir, 'he', 'demo'), { save: 'שמור', 'save-2': 'שמירה' });
      assert.deepEqual(readAreaFile(dir, 'en', 'demo'), { save: 'Save', 'save-2': 'Save' });
      const after = read(dir, 'src/components/demo/Panel.tsx');
      assert.match(after, /t\('save'\)/);
      assert.match(after, /t\('save-2'\)/);
    });
  });

  test('an English/Hebrew pair with no key is listed, not changed', () => {
    const source = `export const LABELS = [
  { en: 'Cash', he: 'מזומן' },
];
`;
    withTree({ 'src/components/demo/labels.ts': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.equal(report.rows.length, 0);
      assert.match(report.unsure.map(entry => entry.reason).join(' '), /no `key` or `id`/);
      assert.equal(read(dir, 'src/components/demo/labels.ts'), source);
    });
  });

  test('a file that already reads another table is left alone, and the table it reads is named', () => {
    const source = `import { useArea } from '../../locales/useArea';
import { purchases } from '../../locales/areas/purchases';

export function Panel() {
  const t = useArea(purchases);
  const language = useUIStore(s => s.language);
  return <p>{t('reason')} {language === 'he' ? 'שלום' : 'Hello'}</p>;
}
`;
    withTree({ 'src/components/demo/Panel.tsx': source, 'src/locales/en/purchases.json': '{"reason":"Reason"}' }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo', area: 'demo' });
      assert.equal(report.rows.length, 0, 'no row in `demo` that `purchases` would answer with its own');
      assert.equal(report.rewritten.length, 0);
      assert.equal(read(dir, 'src/components/demo/Panel.tsx'), source, 'not one byte of the screen changes');
      const reasons = report.unsure.map(entry => entry.reason).join(' ');
      assert.match(reasons, /already reads the `purchases` table/);
      assert.match(reasons, /--area purchases/);
      assert.equal(fs.existsSync(path.join(dir, 'src/locales/en/demo.json')), false, 'nothing was written at all');
    });
  });

  test('a file that already uses the name t for something else is left alone', () => {
    const source = `import { t as legacy } from '../../locales/i18n';

const t = legacy;

export function Panel() {
  const language = useUIStore(s => s.language);
  return <p>{language === 'he' ? 'שלום' : 'Hello'}</p>;
}
`;
    withTree({ 'src/components/demo/Panel.tsx': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/components/demo' });
      assert.equal(report.changes[0].action, 'table', 'the row is written');
      assert.equal(report.rewritten.length, 0);
      assert.equal(read(dir, 'src/components/demo/Panel.tsx'), source);
      assert.match(report.unsure[0].reason, /already uses a name `t`/);
    });
  });
});

describe('i18n:convert — a table of rows', () => {
  test('rows keep their own key as their ID, and the code that reads them is listed', () => {
    const source = `export const REPORT_STRINGS = [
  { key: 'title', en: 'Reports', he: 'דוחות' },
  { key: 'action.exportCsv', en: 'Export CSV', he: 'ייצוא CSV' },
];
`;
    withTree({ 'src/lib/i18n/reportStrings.ts': source }, dir => {
      const report = convertFolder({ rootDir: dir, folder: 'src/lib/i18n', area: 'reports' });
      assert.deepEqual(report.rows.map(row => row.id), ['action.exportCsv', 'title']);
      assert.deepEqual(readAreaFile(dir, 'en', 'reports'), { title: 'Reports', 'action.exportCsv': 'Export CSV' });
      assert.deepEqual(readAreaFile(dir, 'he', 'reports'), { title: 'דוחות', 'action.exportCsv': 'ייצוא CSV' },
        'same words, same IDs — a reader can look a row up by the key it already uses');
      assert.ok(report.changes.every(change => change.action === 'table'));
      assert.equal(read(dir, 'src/lib/i18n/reportStrings.ts'), source, 'a reader that reads .en/.he is a person\'s change');
    });
  });
});
