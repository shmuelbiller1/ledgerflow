#!/usr/bin/env node
/**
 * D1 (#1335): dedicated PostgreSQL-backed admin grant matrix runner for CI.
 *
 * Runs src/tests/d1-admin-grant-api-matrix.test.ts with CI=1 so the suite FAILS (not skips) when
 * LF_TEST_DATABASE_URL is missing. Requires a disposable loopback database prepared with
 * `npm run db:test-setup`; the CI step for this script is recorded in docs/D1_ADMIN_GRANT_MATRIX.md.
 */
import { spawnSync } from 'node:child_process';

const url = process.env.LF_TEST_DATABASE_URL || '';
const loopback = (() => {
  try { return ['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname); } catch { return false; }
})();
if (!url || !loopback) {
  console.error('D1 matrix requires LF_TEST_DATABASE_URL pointing to a disposable loopback PostgreSQL database.');
  process.exit(1);
}
const result = spawnSync(
  process.execPath,
  ['--no-concurrent-sparkplug', '--no-concurrent-recompilation', '--import', 'tsx', '--test', '--test-force-exit', '--test-timeout=300000', 'src/tests/d1-admin-grant-api-matrix.test.ts'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      CI: '1',
      SYSTEM_SALT: process.env.SYSTEM_SALT || 'test-ledgerflow-salt-32b-deterministic',
    },
  },
);
process.exit(result.status ?? 1);
