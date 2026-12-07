/**
 * Untested entry points only go down (owner, 4 Dec: "if an API or endpoint has no test and a role can reach
 * it, it should be red").
 *
 * `docs/security/authz-inventory.json` lists every way into the app; the SEC-1 test
 * (authz-inventory.test.ts) keeps it equal to the code. An entry's `relatedTests` lists the tests that
 * import its source file (or name its command). This test counts, per kind, the entries with no related test
 * and fails when a count goes above its ceiling:
 *
 * - a new route, command, database function or outside call without a test turns CI red;
 * - when tests are added (SEC-13), lower the ceiling to the new count in the same PR. Never raise it.
 *
 * A related test is a lead, not proof of an authorization assertion: SEC-13 adds the per-route assertions
 * (signed-out, other workspace, low role refused; right caller allowed) and records them in
 * `docs/security/authz-reviewed-coverage.json`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/** Ceilings measured on main, 4 Dec 2026 — driven to 0 across all five kinds by SEC-13. Only lower these. */
const UNTESTED_CEILING: Record<string, number> = {
  'express-route': 0,
  'command': 0,
  'browser-db-function': 0,
  'outbound-call-candidate': 0,
  'express-mount': 0,
};

type Entry = { id: string; kind: string; operation: string; source: string; relatedTests?: string[] };

const inventory = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/security/authz-inventory.json'), 'utf8')) as { entries: Entry[] };

const untested = (kind: string) => inventory.entries.filter(e => e.kind === kind && (e.relatedTests?.length ?? 0) === 0);

for (const [kind, ceiling] of Object.entries(UNTESTED_CEILING)) {
  test(`untested ${kind} entries stay at or below ${ceiling}`, () => {
    const rows = untested(kind);
    assert.ok(rows.length <= ceiling,
      `${rows.length} ${kind} entries have no test (ceiling ${ceiling}). Add a test that imports the file for the new one(s):\n`
      + rows.map(e => `  ${e.source}: ${e.operation}`).join('\n'));
  });
}

test('every ceiling names a kind the inventory really has', () => {
  const kinds = new Set(inventory.entries.map(e => e.kind));
  for (const kind of Object.keys(UNTESTED_CEILING)) assert.ok(kinds.has(kind), kind);
});
