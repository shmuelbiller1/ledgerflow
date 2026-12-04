#!/usr/bin/env node
/**
 * DEF-067: fingerprints of every database migration (supabase/migration-checksums.json).
 *
 * A migration that has run on the live database must never change: the live database never sees the edit
 * (2 Dec: #1094 edited three, and live drifted from the files). This script only ADDS new migrations, at
 * the end of `order`, and refuses to change or drop an existing fingerprint or to add a migration whose name
 * sorts before one already listed (a fresh database would run it earlier than the live one did).
 * src/tests/migration-checksums.test.ts checks the same rules.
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
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function fingerprint(file) {
  // Line endings do not change what the database runs; everything else does.
  const text = readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(text).digest('hex');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort(byCodeUnit);
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { migrations: {}, order: [] };
  const listed = manifest.migrations;
  const order = manifest.order ?? Object.keys(listed).sort(byCodeUnit);
  const changed = Object.keys(listed).filter(f => files.includes(f) && fingerprint(f) !== listed[f]);
  const missing = Object.keys(listed).filter(f => !files.includes(f));
  const unlisted = files.filter(f => !(f in listed));
  const newest = order.at(-1) ?? '';
  const backdated = unlisted.filter(f => f <= newest);
  for (const f of changed) console.error(`changed after it ran: ${f}`);
  for (const f of missing) console.error(`removed: ${f}`);
  for (const f of backdated) console.error(`backdated: ${f} sorts before ${newest}, which has already run; rename it with a later timestamp`);
  if (changed.length || missing.length || backdated.length) {
    console.error('A migration that has run must never change, and a new one must sort after every listed one.');
    process.exit(1);
  }
  if (process.argv.includes('--check')) {
    for (const f of unlisted) console.error(`not listed yet: ${f}`);
    process.exit(unlisted.length ? 1 : 0);
  }
  const next = { ...listed };
  for (const f of unlisted) next[f] = fingerprint(f);
  writeFileSync(manifestPath, JSON.stringify({
    note: 'Fingerprints (sha256) of every migration, and the order they were added. Only add; never change one. node scripts/migration-checksums.mjs',
    order: [...order, ...unlisted],
    migrations: Object.fromEntries(Object.keys(next).sort(byCodeUnit).map(k => [k, next[k]])),
  }, null, 2) + '\n');
  console.log(`added ${unlisted.length}; ${Object.keys(next).length} listed`);
}
