import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMigrationDrift, fetchLiveMigrations, migrationName, type RepoMigration } from '../../scripts/migration-drift';

const now = new Date('2026-12-17T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const file = (f: string, addedAt: Date | null): RepoMigration => ({ file: f, name: migrationName(f), addedAt });

test('#1371: names are compared without their numbers (live versions are apply times)', () => {
  assert.equal(migrationName('20261216090000_estimate_sign_links_server_only.sql'), 'estimate_sign_links_server_only');
  assert.equal(migrationName('20261130020000_db1_projections'), 'db1_projections');
  const r = evaluateMigrationDrift([file('20261216090000_a.sql', hoursAgo(100))], [{ version: '20261216231621', name: 'a' }], now);
  assert.deepEqual(r, { ok: true, pending: [], overdue: [], liveOnly: [], repoCount: 1, liveCount: 1 });
});

test('#1371: a migration merged inside the grace window is pending, not a failure (applied after merge)', () => {
  const r = evaluateMigrationDrift([file('1_new.sql', hoursAgo(3))], [], now, 24);
  assert.equal(r.ok, true);
  assert.deepEqual(r.pending, ['1_new.sql']);
});

test('#1371: a migration still not applied after the grace window fails the check', () => {
  const r = evaluateMigrationDrift([file('1_old.sql', hoursAgo(25)), file('2_unknown.sql', null)], [], now, 24);
  assert.equal(r.ok, false);
  assert.deepEqual(r.overdue, ['1_old.sql', '2_unknown.sql']);
});

test('#1371: a live migration missing from the repo fails the check', () => {
  const r = evaluateMigrationDrift([], [{ version: '1', name: 'hand_made' }], now);
  assert.equal(r.ok, false);
  assert.deepEqual(r.liveOnly, ['hand_made']);
});

test('#1371: the history request sends the token only to the Management API and refuses bad input', async () => {
  let seen = '';
  const fake = (async (url: string, init: RequestInit) => {
    seen = `${url} ${(init.headers as Record<string, string>).Authorization}`;
    return Response.json([{ version: '1', name: 'init' }]);
  }) as unknown as typeof fetch;
  assert.deepEqual(await fetchLiveMigrations('sbxxbbscuwmlkvcvkbxi', 'tok', fake), [{ version: '1', name: 'init' }]);
  assert.equal(seen, 'https://api.supabase.com/v1/projects/sbxxbbscuwmlkvcvkbxi/database/migrations Bearer tok');
  await assert.rejects(fetchLiveMigrations('bad/ref', 'tok', fake), /Invalid/);
  await assert.rejects(fetchLiveMigrations('sbxxbbscuwmlkvcvkbxi', ' ', fake), /required/);
  const failing = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(fetchLiveMigrations('sbxxbbscuwmlkvcvkbxi', 'tok', failing), /HTTP 401/);
});
