#!/usr/bin/env node
/**
 * DEF-160: the tests the security catalog cites as evidence may not lose checks unnoticed.
 *
 * docs/security/evidence-assertions.json records, for every evidence test named in
 * docs/security/control-catalog.json, how many checks it makes (assert / expect calls; in SQL,
 * `assert` and `raise exception`). src/tests/evidence-assertions.test.ts fails when a file now makes
 * fewer checks than recorded, or when a cited file is not recorded. This script records new files and
 * raises counts; it never lowers one. A real reason to lower a count (a check moved elsewhere) means
 * re-reviewing the controls that cite the file, then editing the number by hand in the same PR.
 *
 *   node scripts/evidence-assertions.mjs          record new files, raise counts
 *   node scripts/evidence-assertions.mjs --check  only report
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const catalogPath = path.join(root, 'docs/security/control-catalog.json');
const recordPath = path.join(root, 'docs/security/evidence-assertions.json');

const CODE = /\b(?:assert(?:\.\w+)?\s*\(|expect\s*\(|t\.assert\.\w+\s*\()/g;
const SQL = /\b(?:assert\b|raise\s+exception\b)/gi;

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Comments do not run, so a commented-out check does not count. String and template literals are kept
 * whole, so a "/*" or "//" inside a string (a URL, a CSP source) is not taken for a comment (Codex on #1164).
 */
export function withoutComments(text, sql) {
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

export function countChecks(file) {
  const sql = file.endsWith('.sql');
  const text = withoutComments(readFileSync(path.join(root, file), 'utf8'), sql);
  return (text.match(sql ? SQL : CODE) ?? []).length;
}

export function citedFiles() {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const files = new Set();
  for (const control of catalog.controls) for (const file of control.evidenceTests ?? []) files.add(file);
  return [...files].sort(byCodeUnit);
}

export function compare() {
  const recorded = existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8')).files : {};
  const lower = [], unrecorded = [], raised = [];
  for (const file of citedFiles()) {
    const now = existsSync(path.join(root, file)) ? countChecks(file) : 0;
    if (!(file in recorded)) unrecorded.push([file, now]);
    else if (now < recorded[file]) lower.push([file, recorded[file], now]);
    else if (now > recorded[file]) raised.push([file, now]);
  }
  return { recorded, lower, unrecorded, raised };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const { recorded, lower, unrecorded, raised } = compare();
  for (const [f, was, now] of lower) console.error(`fewer checks: ${f} ${was} -> ${now}`);
  if (process.argv.includes('--check')) {
    for (const [f] of unrecorded) console.error(`not recorded: ${f}`);
    process.exit(lower.length || unrecorded.length ? 1 : 0);
  }
  if (lower.length) {
    console.error('An evidence test lost checks. Re-review the controls that cite it before lowering its number by hand.');
    process.exit(1);
  }
  const next = { ...recorded };
  for (const [f, n] of [...unrecorded, ...raised]) next[f] = n;
  const sorted = Object.fromEntries(Object.keys(next).sort(byCodeUnit).map(k => [k, next[k]]));
  writeFileSync(recordPath, JSON.stringify({
    note: 'DEF-160: checks per security evidence test; may only go up. node scripts/evidence-assertions.mjs',
    files: sorted,
  }, null, 2) + '\n');
  console.log(`recorded ${unrecorded.length}, raised ${raised.length}; ${Object.keys(sorted).length} files`);
}
