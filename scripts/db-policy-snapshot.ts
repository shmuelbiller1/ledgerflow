/**
 * Generate or check the database policy snapshot from a migrated test database.
 *   tsx scripts/db-policy-snapshot.ts --out docs/security/db-policy.snapshot.json
 *   tsx scripts/db-policy-snapshot.ts --check docs/security/db-policy.snapshot.json
 * Uses LF_TEST_DATABASE_URL (test database only; never production).
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { buildDbPolicySnapshot, isDbPolicySnapshot } from '../src/areas/platform/domain/admin/dbPolicySnapshot';
import { dumpDbPolicy } from '../src/areas/platform/server/admin/dbPolicyCompare';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (!url) throw new Error('Set LF_TEST_DATABASE_URL to the migrated test database.');
  if (/supabase\.(co|com)$/.test(new URL(url).hostname)) {
    throw new Error('Refusing to read the policy snapshot from a Supabase database; use the CI test Postgres.');
  }
  const checkPath = arg('--check');
  const out = arg('--out') ?? (checkPath ? undefined : 'docs/security/db-policy.snapshot.json');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const dump = await dumpDbPolicy(client as unknown as { query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }> });
    const snapshot = buildDbPolicySnapshot(dump, { generatedFrom: 'supabase/migrations (CI test database)' });
    if (checkPath) {
      if (!fs.existsSync(checkPath)) throw new Error(`Snapshot not found: ${checkPath}`);
      const expected = JSON.parse(fs.readFileSync(checkPath, 'utf8')) as unknown;
      if (!isDbPolicySnapshot(expected)) throw new Error(`Invalid snapshot: ${checkPath}`);
      const equal = expected.hash === snapshot.hash
        && JSON.stringify(expected.sections) === JSON.stringify(snapshot.sections)
        && JSON.stringify(expected.counts) === JSON.stringify(snapshot.counts);
      if (!equal) {
        console.error(`Database policy snapshot differs: expected ${expected.hash}, actual ${snapshot.hash}`);
        process.exitCode = 1;
      } else {
        console.log(`Database policy snapshot matches (${snapshot.hash})`);
      }
      return;
    }
    if (!out) throw new Error('Use --out <file> or --check <file>.');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(snapshot, null, 2)}\n`);
    console.log(`Wrote ${out} (${snapshot.hash})`);
  } finally {
    await client.end();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
