/**
 * DEF-067 (SEC-7 catalog): a migration that has run must never change.
 *
 * The live database runs each migration once. Editing the file afterwards changes nothing live, so the
 * files and the live schema drift apart silently (2 Dec: #1094 edited three already-applied migrations).
 * `supabase/migration-checksums.json` holds a sha256 fingerprint of every migration; this test fails when
 * a listed file changed or disappeared, and when a new migration is not listed yet
 * (add it with `node scripts/migration-checksums.mjs`, which only ever adds).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(process.cwd(), 'supabase/migrations');
const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'supabase/migration-checksums.json'), 'utf8')) as { migrations: Record<string, string>; order: string[] };
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort(byCodeUnit);
const fingerprint = (file: string) => createHash('sha256').update(fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n')).digest('hex');

test('no migration that has run was edited', () => {
  const changed = Object.entries(manifest.migrations).filter(([file, sum]) => files.includes(file) && fingerprint(file) !== sum).map(([file]) => file);
  assert.deepEqual(changed, [], 'These migrations changed after they ran. Undo the edit and add a new, idempotent migration instead.');
});

test('no migration that has run was removed', () => {
  const removed = Object.keys(manifest.migrations).filter(file => !files.includes(file));
  assert.deepEqual(removed, [], 'A migration that has run must stay in supabase/migrations.');
});

test('every migration is fingerprinted (new ones: node scripts/migration-checksums.mjs)', () => {
  const unlisted = files.filter(file => !(file in manifest.migrations));
  assert.deepEqual(unlisted, [], 'Add the new migration(s) with: node scripts/migration-checksums.mjs');
});

test('migrations were added in name order, so a fresh database runs them in the order live did', () => {
  // `order` is append-only (scripts/migration-checksums.mjs). A migration added later with an earlier
  // name (backdated) would run before ones that already ran live; it breaks this order.
  assert.deepEqual([...manifest.order].sort(byCodeUnit), manifest.order, 'a migration was added out of name order (backdated): rename it with a later timestamp');
  assert.deepEqual([...manifest.order].sort(byCodeUnit), Object.keys(manifest.migrations).sort(byCodeUnit), 'order and fingerprints list different migrations');
});
