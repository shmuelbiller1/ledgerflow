/**
 * Supabase records a migration by the number before the first underscore. Two files with the same
 * number collide: the second is refused or skipped on the live database. 20261203010000 was used
 * twice on 3 Dec (support-ticket tags and Flo turn results); the unapplied one was renumbered.
 * The one older pair below was already applied under that number and is left as it is.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const KNOWN_APPLIED_DUPLICATES = new Set(['20261123100000']);

test('every migration has its own version number', () => {
  const files = fs.readdirSync(path.resolve(process.cwd(), 'supabase/migrations')).filter(f => f.endsWith('.sql'));
  const seen = new Map<string, string[]>();
  for (const file of files) {
    const version = file.split('_')[0];
    seen.set(version, [...(seen.get(version) || []), file]);
  }
  const clashes = [...seen.entries()].filter(([version, list]) => list.length > 1 && !KNOWN_APPLIED_DUPLICATES.has(version));
  assert.deepEqual(clashes, [], 'Give the new migration a later version number');
});
