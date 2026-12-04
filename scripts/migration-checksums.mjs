#!/usr/bin/env node
/**
 * DEF-067: fingerprints of every database migration (supabase/migration-checksums.json).
 *
 * A migration that has run on the live database must never change: the live database never sees the edit
 * (2 Dec: #1094 edited three, and live drifted from the files). This script only ADDS new migrations to
 * the list; it refuses to change or drop an existing fingerprint. src/tests/migration-checksums.test.ts
 * fails when a listed file changed, disappeared, or a new file is not listed yet.
 *
 *   node scripts/migration-checksums.mjs          add new migrations to the list
 *   node scripts/migration-checksums.mjs --check  only report (exit 1 on any difference)
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = path.join(root, 'supabase/migrations');
const manifestPath = path.join(root, 'supabase/migration-checksums.json');

export function fingerprint(file) {
  // Line endings do not change what the database runs; everything else does.
  const text = readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(text).digest('hex');
}

export function compare() {
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const listed = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).migrations : {};
  const changed = [], missing = [], unlisted = [];
  for (const [file, sum] of Object.entries(listed)) {
    if (!files.includes(file)) missing.push(file);
    else if (fingerprint(file) !== sum) changed.push(file);
  }
  for (const file of files) if (!(file in listed)) unlisted.push(file);
  return { files, listed, changed, missing, unlisted };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const { listed, changed, missing, unlisted } = compare();
  for (const f of changed) console.error(`changed after it ran: ${f}`);
  for (const f of missing) console.error(`removed: ${f}`);
  if (changed.length || missing.length) {
    console.error('A migration that has run must never change. Undo the edit and add a new, idempotent migration instead.');
    process.exit(1);
  }
  if (process.argv.includes('--check')) {
    for (const f of unlisted) console.error(`not listed yet: ${f}`);
    process.exit(unlisted.length ? 1 : 0);
  }
  const next = { ...listed };
  for (const f of unlisted) next[f] = fingerprint(f);
  const sorted = Object.fromEntries(Object.keys(next).sort().map(k => [k, next[k]]));
  writeFileSync(manifestPath, JSON.stringify({
    note: 'Fingerprints (sha256) of every migration. Only add; never change one. node scripts/migration-checksums.mjs',
    migrations: sorted,
  }, null, 2) + '\n');
  console.log(`added ${unlisted.length}; ${Object.keys(sorted).length} listed`);
}
