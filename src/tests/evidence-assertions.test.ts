/**
 * DEF-160 (SEC-7 catalog): a test cited as security evidence may not lose checks unnoticed.
 *
 * `docs/security/evidence-assertions.json` records how many checks each evidence test makes; the counts
 * only go up (`node scripts/evidence-assertions.mjs`). A file that now makes fewer checks fails here, so
 * whoever weakens an evidence test must re-review the controls that cite it and lower the number by hand
 * in the same PR, where the reviewer sees it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'docs/security/control-catalog.json'), 'utf8')) as { controls: Array<{ id: string; evidenceTests?: string[] }> };
const recorded = (JSON.parse(fs.readFileSync(path.join(root, 'docs/security/evidence-assertions.json'), 'utf8')) as { files: Record<string, number> }).files;

const CODE = /\b(?:assert(?:\.\w+)?\s*\(|expect\s*\(|t\.assert\.\w+\s*\()/g;
const SQL = /\b(?:assert\b|raise\s+exception\b)/gi;
/**
 * Comments do not run, so a commented-out check does not count. String and template literals are kept
 * whole, so a "/*" or "//" inside a string (a URL, a CSP source) is not taken for a comment (Codex on #1164); the same code as scripts/evidence-assertions.mjs.
 */
function withoutComments(text: string, sql: boolean): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "'" || c === '"' || (c === '`' && !sql)) {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' && !sql ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if ((!sql && c === '/' && next === '/') || (sql && c === '-' && next === '-')) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const checks = (file: string) => {
  const sql = file.endsWith('.sql');
  return (withoutComments(fs.readFileSync(path.join(root, file), 'utf8'), sql).match(sql ? SQL : CODE) ?? []).length;
};

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cited = [...new Set(catalog.controls.flatMap(control => control.evidenceTests ?? []))].sort(byCodeUnit);
const citedBy = (file: string) => catalog.controls.filter(control => control.evidenceTests?.includes(file)).map(control => control.id);

test('every cited evidence test is recorded (node scripts/evidence-assertions.mjs)', () => {
  assert.deepEqual(cited.filter(file => !(file in recorded)), []);
});

test('no evidence test makes fewer checks than recorded', () => {
  const weaker = cited.filter(file => file in recorded && checks(file) < recorded[file])
    .map(file => `${file}: ${recorded[file]} -> ${checks(file)} (cited by ${citedBy(file).join(', ')})`);
  assert.deepEqual(weaker, [], 'Re-review the controls that cite these files before lowering their numbers by hand.');
});

test('every evidence test makes at least one check', () => {
  assert.deepEqual(cited.filter(file => checks(file) === 0), []);
});
