import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convertFolder } from '../../scripts/i18n-convert.js';

/**
 * The I18N codemod's safety contract: dry-run writes nothing, the real run moves only proven
 * pairs/templates (wording unchanged), it is idempotent, and Hebrew-only text, comments and keys
 * stay in the code and appear in the review list instead.
 */
describe('i18n:convert', () => {
  test('dry-run, conversion, review list and idempotence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-convert-'));
    try {
      const component = path.join(dir, 'src/components/demo/Widget.tsx');
      fs.mkdirSync(path.dirname(component), { recursive: true });
      const source = [
        "import { useUIStore } from '../../stores/useUIStore';",
        '',
        "const note = { en: 'Edit details', he: 'עריכת פרטים' } as const;",
        '',
        'export function Widget({ name }: { name: string }) {',
        "  const language = useUIStore(state => state.language);",
        '  const label = language === \'he\' ? note.he : note.en;',
        "  const msg = language === 'he' ? `שלום ${name}` : `Hello ${name}`;",
        '  return <div>{label}{msg}<span>טקסט בלבד</span>{/* הערה */}<input id="שם" /></div>;',
        '}',
        '',
        'export function helper(language: string) {',
        "  return language === 'he' ? 'עזרה' : 'Help';",
        '}',
        '',
      ].join('\n');
      fs.writeFileSync(component, source);

      const dry = convertFolder({ folder: 'src/components/demo', dryRun: true }, dir);
      assert.equal(dry.convertedExpressions, 2);
      assert.equal(dry.newRows, 2);
      assert.equal(fs.readFileSync(component, 'utf8'), source, 'dry-run writes nothing');
      assert.equal(fs.existsSync(path.join(dir, 'src/locales/en/demo.json')), false, 'dry-run writes no table file');

      const real = convertFolder({ folder: 'src/components/demo' }, dir);
      assert.equal(real.convertedExpressions, 2);
      assert.equal(real.newRows, 2);
      assert.deepEqual(real.changedFiles, ['src/components/demo/Widget.tsx']);
      const en = JSON.parse(fs.readFileSync(path.join(dir, 'src/locales/en/demo.json'), 'utf8'));
      const he = JSON.parse(fs.readFileSync(path.join(dir, 'src/locales/he/demo.json'), 'utf8'));
      assert.deepEqual(Object.keys(en), Object.keys(he));
      assert.deepEqual([...Object.values(en)].sort(), ['Edit details', 'Hello {name}'].sort());
      assert.deepEqual([...Object.values(he)].sort(), ['עריכת פרטים', 'שלום {name}'].sort());
      const converted = fs.readFileSync(component, 'utf8');
      assert.match(converted, /useArea\(demo\)/);
      assert.match(converted, /t\('[^']+'\)/);
      assert.match(converted, /t\('[^']+', \{ name: name \}\)/);
      assert.doesNotMatch(converted, /note\.he|note\.en|const note/, 'the pair declaration is removed when every use moved');
      assert.match(converted, /טקסט בלבד/, 'Hebrew-only text is never rewritten');
      assert.match(converted, /\/\* הערה \*\//, 'Hebrew in comments is never touched');
      assert.match(converted, /id="שם"/, 'a Hebrew key or id is never touched');
      assert.match(converted, /language === 'he' \? 'עזרה' : 'Help'/, 'a helper without useArea stays untouched: area.t would not load the column');

      const reviewCsv = fs.readFileSync(path.join(dir, 'i18n-review/demo.csv'), 'utf8');
      const rows = reviewCsv.trim().split('\n').slice(1).map(line => line.split(','));
      assert.ok(rows.some(row => row[1] === 'd-plain' && row[6] === 'needs-human-check'));
      assert.ok(rows.some(row => row[1] === 'f-comment' && row[6] === 'do-not-touch'));
      assert.ok(rows.some(row => row[1] === 'f-key' && row[6] === 'do-not-touch'));

      const second = convertFolder({ folder: 'src/components/demo' }, dir);
      assert.equal(second.convertedExpressions, 0);
      assert.equal(second.newRows, 0);
      assert.deepEqual(second.changedFiles, []);
      assert.equal(fs.readFileSync(component, 'utf8'), converted, 'second run changes nothing');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('preserves grouped arithmetic in concatenated messages', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-convert-'));
    try {
      const component = path.join(dir, 'src/components/demo/Total.tsx');
      fs.mkdirSync(path.dirname(component), { recursive: true });
      const source = [
        "import { useUIStore } from '../../stores/useUIStore';",
        '',
        'export function Total({ a, b }: { a: number; b: number }) {',
        '  const language = useUIStore(state => state.language);',
        "  const label = language === 'he' ? 'סך: ' + (a + b) : 'Total: ' + (a + b);",
        '  return <div>{label}</div>;',
        '}',
        '',
      ].join('\n');
      fs.writeFileSync(component, source);

      const result = convertFolder({ folder: 'src/components/demo' }, dir);
      assert.equal(result.convertedExpressions, 1);
      assert.equal(result.newRows, 1);
      const en = JSON.parse(fs.readFileSync(path.join(dir, 'src/locales/en/demo.json'), 'utf8'));
      const he = JSON.parse(fs.readFileSync(path.join(dir, 'src/locales/he/demo.json'), 'utf8'));
      const [id] = Object.keys(en);
      assert.match(en[id], /^Total: \{[A-Za-z_$][\w$]*\}$/, 'one placeholder for the grouped sum');
      assert.match(he[id], /^סך: \{[A-Za-z_$][\w$]*\}$/);
      assert.equal(he[id].slice('סך: '.length), en[id].slice('Total: '.length), 'both columns use the same placeholder');
      const converted = fs.readFileSync(component, 'utf8');
      assert.match(converted, /\{ \w+: a \+ b \}/, 'the sum stays one value expression, not two values');
      assert.doesNotMatch(converted, /\{ \w+: a, \w+: b \}/, 'a and b are not split into separate placeholders');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('resolves same-named bilingual objects by lexical scope', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-convert-'));
    try {
      const component = path.join(dir, 'src/components/demo/Buttons.tsx');
      fs.mkdirSync(path.dirname(component), { recursive: true });
      const source = [
        "import { useUIStore } from '../../stores/useUIStore';",
        '',
        'export function SaveButton() {',
        '  const language = useUIStore(state => state.language);',
        "  const copy = { en: 'Save', he: 'שמור' } as const;",
        "  return <button>{language === 'he' ? copy.he : copy.en}</button>;",
        '}',
        '',
        'export function DeleteButton() {',
        '  const language = useUIStore(state => state.language);',
        "  const copy = { en: 'Delete', he: 'מחיקה' } as const;",
        "  return <button>{language === 'he' ? copy.he : copy.en}</button>;",
        '}',
        '',
      ].join('\n');
      fs.writeFileSync(component, source);

      const result = convertFolder({ folder: 'src/components/demo' }, dir);
      assert.equal(result.convertedExpressions, 2);
      assert.equal(result.newRows, 2);
      const en = JSON.parse(fs.readFileSync(path.join(dir, 'src/locales/en/demo.json'), 'utf8'));
      const he = JSON.parse(fs.readFileSync(path.join(dir, 'src/locales/he/demo.json'), 'utf8'));
      assert.deepEqual(Object.values(en).sort(), ['Delete', 'Save']);
      assert.deepEqual(Object.values(he).sort(), ['מחיקה', 'שמור']);
      const converted = fs.readFileSync(component, 'utf8');
      assert.doesNotMatch(converted, /copy\.he|copy\.en/, 'both local pair declarations were converted and removed');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
