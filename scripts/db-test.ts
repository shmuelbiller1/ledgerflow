/**
 * Test database for CI and local runs (a plain Postgres, never the production database):
 *   npm run db:test-setup   applies supabase/tests/plain-postgres-stub.sql, then every migration
 *   npm run test:rules      runs supabase/tests/rls.test.sql (all inside one rolled-back transaction)
 * Reads LF_TEST_DATABASE_URL, e.g. postgresql://postgres:postgres@localhost:5432/lf_test
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = process.cwd();
const url = process.env.LF_TEST_DATABASE_URL;
const SIGN_LINK_MIGRATION = '20261216090000_estimate_sign_links_server_only.sql';

type LegacySignLinkFixture = { workspaceId: string; estimateId: string; ownerUid: string; accountantUid: string; viewerUid: string; token: string };

async function seedLegacySignLinkFixture(client: pg.Client): Promise<LegacySignLinkFixture> {
  const suffix = randomBytes(6).toString('hex');
  const fixture = {
    workspaceId: `migration_sign_${suffix}`,
    estimateId: `migration_sign_${suffix}_estimate`,
    ownerUid: `migration_sign_${suffix}_owner`,
    accountantUid: `migration_sign_${suffix}_accountant`,
    viewerUid: `migration_sign_${suffix}_viewer`,
    token: `es_${randomBytes(24).toString('hex')}`,
  };
  await client.query(
    `insert into public.workspaces (id, data)
     values ($1, jsonb_build_object(
       'id', $1::text, 'uid', $2::text, 'name', 'Migration sign link test',
       'roles', jsonb_build_object($3::text, 'accountant', $4::text, 'viewer')
     ))`,
    [fixture.workspaceId, fixture.ownerUid, fixture.accountantUid, fixture.viewerUid],
  );
  await client.query(
    `insert into public.estimates (id, data)
     values ($1, jsonb_build_object(
       'id', $1::text, 'workspaceId', $2::text, 'uid', $3::text, 'number', 'MIGRATION-LEGACY',
       'status', 'sent', 'date', '2026-01-01', 'expiryDate', '2099-12-31',
       'signToken', $4::text, 'signTokenBy', $3::text, 'signTokenAt', '2026-01-01T00:00:00.000Z',
       'createdAt', '2026-01-01T00:00:00.000Z'
     ))`,
    [fixture.estimateId, fixture.workspaceId, fixture.ownerUid, fixture.token],
  );
  return fixture;
}

async function verifyLegacySignLinkInvalidation(client: pg.Client, fixture: LegacySignLinkFixture): Promise<void> {
  const privateRows = await client.query(
    `select id from public."estimateSignLinks"
      where workspace_id = $1 and (data->>'token' = $2 or data->>'tokenHash' = $3)`,
    [fixture.workspaceId, fixture.token, createHash('sha256').update(fixture.token).digest('hex')],
  );
  assert.equal(privateRows.rowCount, 0, 'the already-exposed bearer token must not be copied into the private table');

  const estimate = await client.query(
    `select not (data ?| array['signToken', 'signTokenBy', 'signTokenAt']) as cleared
       from public.estimates where id = $1`,
    [fixture.estimateId],
  );
  assert.equal(estimate.rows[0]?.cleared, true, 'legacy token metadata is removed from the estimate');

  const notices = await client.query(
    `select data from public.notifications
      where workspace_id = $1 and data->>'kind' = 'estimate.signing_links_reset'`,
    [fixture.workspaceId],
  );
  assert.equal(notices.rowCount, 1, 'only the affected workspace owner is told that old links were invalidated');
  assert.equal(notices.rows[0]?.data?.uid, fixture.ownerUid);
  assert.equal(notices.rows[0]?.data?.read, false);
  assert.equal(notices.rows[0]?.data?.linkTab, 'estimates');
  assert.match(String(notices.rows[0]?.data?.message), /no longer work.*fresh link/i);
}

async function cleanupLegacySignLinkFixture(client: pg.Client, fixture: LegacySignLinkFixture): Promise<void> {
  const linkTable = await client.query(`select to_regclass('public."estimateSignLinks"') is not null as present`);
  if (linkTable.rows[0]?.present) {
    await client.query(`delete from public."estimateSignLinks" where workspace_id = $1`, [fixture.workspaceId]);
  }
  await client.query(`delete from public.notifications where workspace_id = $1`, [fixture.workspaceId]);
  await client.query(`delete from public.estimates where id = $1`, [fixture.estimateId]);
  await client.query(`delete from public.workspaces where id = $1`, [fixture.workspaceId]);
}

async function main(command: string | undefined) {
  if (!url) throw new Error('Set LF_TEST_DATABASE_URL to a test Postgres database.');
  const host = new URL(url).hostname;
  if (command === 'setup' && /supabase\.(co|com)$/.test(host)) {
    throw new Error('Refusing to install the test stub into a Supabase database; use a local or CI Postgres.');
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    if (command === 'setup') {
      const files = [
        path.join(root, 'supabase/tests/plain-postgres-stub.sql'),
        ...fs.readdirSync(path.join(root, 'supabase/migrations')).filter(f => f.endsWith('.sql')).sort()
          .map(f => path.join(root, 'supabase/migrations', f)),
      ];
      for (const file of files) {
        const signLinkFixture = path.basename(file) === SIGN_LINK_MIGRATION
          ? await seedLegacySignLinkFixture(client)
          : null;
        try {
          await client.query(fs.readFileSync(file, 'utf8'));
          console.log(`applied ${path.relative(root, file)}`);
          if (signLinkFixture) {
            await verifyLegacySignLinkInvalidation(client, signLinkFixture);
            console.log('verified estimate signing migration invalidates exposed bearer links and notifies the owner');
          }
        } finally {
          if (signLinkFixture) await cleanupLegacySignLinkFixture(client, signLinkFixture);
        }
      }
    } else if (command === 'rls') {
      const results = await client.query(fs.readFileSync(path.join(root, 'supabase/tests/rls.test.sql'), 'utf8'));
      const all = Array.isArray(results) ? results : [results];
      const passed = all.some(r => r.rows?.some((row: Record<string, unknown>) => row.result === 'ALL RLS TESTS PASSED'));
      if (!passed) throw new Error('The RLS test script did not report success.');
      console.log('ALL RLS TESTS PASSED');
    } else {
      throw new Error('Usage: tsx scripts/db-test.ts setup|rls');
    }
  } finally {
    await client.end();
  }
}

main(process.argv[2]).catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
