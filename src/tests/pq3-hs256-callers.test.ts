/**
 * PQ-3 preparation (AI #2): inventory every caller of the legacy HS256 shared-secret sign-in path
 * (`SUPABASE_JWT_SECRET` / `alg: 'HS256'` in `src/server/auth/supabaseAuth.ts`), so PQ-3 can remove
 * it safely without breaking an unnoticed caller.
 *
 * Findings & PQ-3 removal preconditions pinned here:
 *  1. Production code (`src/**` outside `src/tests/**`, `server.ts`, `api/**`, `scripts/**`, `e2e/**`,
 *     `supabase/**`, `.github/**`): ZERO callers mint HS256 sign-in tokens or read `SUPABASE_JWT_SECRET`
 *     outside the legacy verification branch in `src/server/auth/supabaseAuth.ts` (and descriptive
 *     comments in `src/server/auth/signingPolicy.ts` / `docs/security/crypto-inventory.md`).
 *  2. Historical `audit/` probe scripts (`PINNED_AUDIT_HS256_CALLERS`, 2 files) and test code (`src/tests/**`):
 *     exact manifests cover shared HS256 test helpers (`PINNED_HS256_TEST_HELPERS`), direct HS256 signer
 *     tests (`PINNED_DIRECT_HS256_SIGNER_TESTS`), env-only tests (`PINNED_ENV_ONLY_HS256_TESTS`), AND
 *     indirect helper callers (`PINNED_INDIRECT_HELPER_CALLER_TESTS`) that call `signTestJwt` /
 *     `startLiveApiServer` / `mintJwt` / `bootSec13LiveContext`.
 *  3. Static repository checks are necessary but NOT sufficient on their own to delete the `alg === 'HS256'`
 *     branch in `supabaseAuth.ts`. Live operational gates (`PQ3_LIVE_REMOVAL_PRECONDITIONS`) MUST also hold:
 *       (a) Hosted Supabase GoTrue project configured with asymmetric JWT signing keys (`ES256`/`RS256`) active;
 *       (b) Production `noteLegacySignIn()` / `alg=HS256` verification telemetry observed at `0` across at least
 *           one full access-token + refresh-session overlap window;
 *       (c) End-to-end staging/production sign-in smoke check passing with `SUPABASE_JWT_SECRET` unset;
 *       (d) Migration of `liveApiServer.ts` and `secHarness.ts` (+ 13 direct signer tests + 2 audit probes)
 *           to `setSigningKeysForTests` local asymmetric JWKS.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, test } from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { AuthError, setSigningKeysForTests, verifyIdToken } from '../server/auth/supabaseAuth';
import { SIGNIN_TOKEN_ALGORITHMS } from '../server/auth/signingPolicy';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Shared test harnesses that mint HS256 tokens via `SUPABASE_JWT_SECRET` for HTTP route suites. */
const PINNED_HS256_TEST_HELPERS = [
  'src/tests/helpers/liveApiServer.ts',
  'src/tests/helpers/secHarness.ts',
] as const;

/** Test files that directly call `.setProtectedHeader({ alg: 'HS256' ... })` to mint user JWTs. */
const PINNED_DIRECT_HS256_SIGNER_TESTS = [
  'src/tests/aud09-app-routes.test.ts',
  'src/tests/cmd1-protocol-boundaries.test.ts',
  'src/tests/require-two-step.test.ts',
  'src/tests/security-s8-s38-s39-isolation.test.ts',
  'src/tests/security-sec13-forbidden-status.test.ts',
  'src/tests/security-sec13ab-admin-and-public-routes.test.ts',
  'src/tests/security-sec13e-commands-and-surfaces.test.ts',
  'src/tests/security-sec13f-public-auth-and-account-routes.test.ts',
  'src/tests/security-sec13g-workspace-and-sandbox-routes.test.ts',
  'src/tests/security-sec13i-reports-analytics-and-devapi-routes.test.ts',
  'src/tests/security-sweep.test.ts',
  'src/tests/supabase-auth.test.ts',
  'src/tests/tenant-create-boundary.test.ts',
] as const;

/** Test files that only seed `process.env.SUPABASE_JWT_SECRET` before delegating to `secHarness` / `liveApiServer`. */
const PINNED_ENV_ONLY_HS256_TESTS = [
  'src/tests/sandbox-assistant-token-routes.test.ts',
  'src/tests/security-sec13c-money-routes.test.ts',
  'src/tests/security-sec13d-workspace-and-report-routes.test.ts',
  'src/tests/security-sec13h-ledger-period-and-inventory-routes.test.ts',
  'src/tests/security-sec13j-all-commands-and-boundaries.test.ts',
] as const;

/** Security & PQ tests that mention `HS256` solely to prove rejection or pin caller inventory. */
const PINNED_HS256_REJECTION_OR_INVENTORY_TESTS = [
  'src/tests/pq2-signin-algorithms.test.ts',
  'src/tests/pq3-hs256-callers.test.ts',
  'src/tests/security-s16-s18-s34-data-protection.test.ts',
] as const;

/** Historical live-probe scripts under `audit/` that still sign HS256 tokens via `SUPABASE_JWT_SECRET`. */
const PINNED_AUDIT_HS256_CALLERS = [
  'audit/agent10-2026-11-16/probes/probe-02-tx-fx-partial-update-and-report-brain-500s.ts',
  'audit/agent6-2026-11-16/probes/run-all-live-probes.ts',
] as const;

/**
 * Indirect test callers that do not mention `HS256` or `SUPABASE_JWT_SECRET` directly,
 * but invoke `signTestJwt`, `startLiveApiServer`, `mintJwt`, or `bootSec13LiveContext`
 * from `liveApiServer.ts` / `secHarness.ts` (automatically migrated once those 2 helpers switch to JWKS).
 */
const PINNED_INDIRECT_HELPER_CALLER_TESTS = [
  'src/tests/acc6-admin-directory.test.ts',
  'src/tests/acc6-workspace-defaults.test.ts',
  // #1335 E4-E13: live admin operations routes boot liveApiServer/signTestJwt
  'src/tests/admin-operations-routes.test.ts',
  // #1470 Section E partner HTTP and MCP suites mint person JWTs with the test harness
  'src/tests/agent-mcp.test.ts',
  'src/tests/agent-partner-routes.test.ts',
  'src/tests/ai4-review-concurrency.test.ts',
  // what a connected app may do: changed by a person in Settings, so the suite mints person JWTs with the same harness
  'src/tests/app-permissions-postgres.test.ts',
  'src/tests/aup01-branding-profiles.test.ts',
  'src/tests/aup10-14-api-reads.test.ts',
  'src/tests/aup19-audit-log-ids.test.ts',
  'src/tests/auth-sessions-945.test.ts',
  'src/tests/b6-receipt-follow-up.test.ts',
  'src/tests/b7-customer-effective-policy.test.tsx',
  // #1392: the same harness, for who may edit budgets on real PostgreSQL
  'src/tests/budget-editors-postgres.test.ts',
  // the connection key: made by a person, so the suite mints person JWTs with the same harness
  'src/tests/connection-key-postgres.test.ts',
  // CR6 follow-up: live HTTP grant preview effects test boots the real app and signs in an admin
  'src/tests/cr6-grant-preview-effects.test.ts',
  // #1335 D1: live HTTP admin grant matrix boots liveApiServer/signTestJwt
  'src/tests/d1-admin-grant-api-matrix.test.ts',
  // #1470 E18: owner control of Flo’s recording switch boots liveApiServer/signTestJwt
  'src/tests/flo-recording-setting-postgres.test.ts',
  // #1470 H06: the shared stop-story helper mints the person JWTs for both stop suites
  'src/tests/helpers/automationStopStory.ts',
  'src/tests/helpers/sec13RouteMatrix.ts',
  'src/tests/i1335-admin-closing-checks.test.ts',
  'src/tests/member-sign-in-facts-945.test.ts',
  'src/tests/month-end-checklist-postgres.test.ts',
  // #1470 C01/C02/E03/E07/E09/E10: outside-assistant suites mint person JWTs with the test harness
  'src/tests/outside-assistant-c-e-postgres.test.ts',
  // #1470 E09: the connection-key story mints person JWTs with the same harness
  'src/tests/outside-assistant-e09-postgres.test.ts',
  'src/tests/outside-assistant-sdk-postgres.test.ts',
  // P4.2 role screen walk: hits the real routes to prove the hidden writes are refused with 403
  'src/tests/p42-role-screen-walk.test.tsx',
  // #1625 E19: corrections touch only the connection's own work, booting the same harness and minting person JWTs
  'src/tests/partner-correction-own-work-postgres.test.ts',
  // #1470 E14/E16: recording inside the owner's limits boots the live route harness and mints person JWTs
  'src/tests/partner-record-limits-postgres.test.ts',
  // QT1 × #1335 (#1340): boots the live route harness for a revoke/expiry between the middleware read and the save
  'src/tests/qt1-entitlement-contract-pg.test.ts',
  // QT1 (#1337): the same harness, for the monthly quota's concurrency/batch/route cases
  'src/tests/qt1-monthly-api-quota-pg.test.ts',
  'src/tests/refusal-status-914.test.ts',
  // #1470 H02: the same harness, for a backup put back while apps are connected
  'src/tests/restore-with-agents-postgres.test.ts',
  'src/tests/s5-1133-headerless-retry.test.ts',
  'src/tests/s5-942-payout-run-idempotency.test.ts',
  // #1470 D13: the same harness, for the daily work switches on real PostgreSQL
  'src/tests/scheduled-work-postgres.test.ts',
  'src/tests/sec11-restore-proof.test.ts',
  'src/tests/section-d-evidence-intake-worker.test.ts',
  // #1470 D05/D12: the same harness, for staging and sandbox materialization on real PostgreSQL
  'src/tests/section-d-evidence-staging.test.ts',
  // #1470 D02/H03: the same harness, for partner evidence identity and upgrade compatibility on real PostgreSQL
  'src/tests/section-h-upgrade-compatibility.test.ts',
  'src/tests/security-s11-session-hardening.test.ts',
  'src/tests/security-s26-admin-audit.test.ts',
  'src/tests/security-s42-assistant-scopes.test.ts',
  'src/tests/security-s5-idempotency-matrix.test.ts',
  'src/tests/security-sec0-bypass-closures.test.ts',
  'src/tests/security-sec13l-outbound-and-sql-surfaces.test.ts',
  'src/tests/security-sec13m-scheduled-jobs-and-read-tools.test.ts',
  'src/tests/security-sec2-cross-workspace.test.ts',
  'src/tests/security-sec2b-money-ai-read.test.ts',
  'src/tests/security-sec2c-idempotency-membership.test.ts',
  'src/tests/security-sec2d-cache-periodlocks.test.ts',
  // SEC-2j: the same harness, two sets of books against the newer doors on real PostgreSQL
  'src/tests/security-sec2j-newer-doors-postgres.test.ts',
  'src/tests/security-sec3-stored-records-presets-tasks.test.ts',
  'src/tests/security-sec4-sandbox-agents.test.ts',
  'src/tests/security-sec5-keys-stepup-outbound.test.ts',
  'src/tests/security-sec6-money-integrity.test.ts',
  // SF-42/SF-43/SF-44: admin directory route retries and orphan paging boot the harness and mint person JWTs
  'src/tests/sf43-sf44-admin-directory-postgres.test.ts',
  // access given before the account exists: administrator and first sign-in over HTTP
  'src/tests/waiting-access-postgres.test.ts',
  // #1470 E13: people with different roles read the history through the real route
  'src/tests/who-did-what-postgres.test.ts',
  'src/tests/workspace-csv-export-962.test.ts',
] as const;

export const PQ3_LIVE_REMOVAL_PRECONDITIONS = [
  'supabase-gotrue-asymmetric-jwks-enabled',
  'legacy-hs256-signin-telemetry-zero-over-token-expiry-window',
  'live-asymmetric-signin-smoke-verified-without-shared-secret',
  'test-harnesses-and-audit-probes-migrated-to-local-jwks',
] as const;

const SCAN_ROOTS = ['src', 'scripts', 'e2e', 'api', 'audit', 'supabase', '.github', 'server.ts', 'vercel.json'];
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.sql', '.yml', '.yaml']);

function walkRepoFiles(): string[] {
  const found: string[] = [];
  const visit = (rel: string) => {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) return;
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      if (TEXT_EXT.has(path.extname(rel))) found.push(rel.replace(/\\/g, '/'));
      return;
    }
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build') continue;
      visit(path.posix.join(rel.replace(/\\/g, '/'), entry.name));
    }
  };
  for (const root of SCAN_ROOTS) visit(root);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('PQ-3 caller inventory — legacy HS256 sign-in path (supabaseAuth.ts)', () => {
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  const prevUrl = process.env.SUPABASE_URL;

  afterEach(() => {
    setSigningKeysForTests(null);
    if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevSecret;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
  });

  test('zero production, CI, script, SQL, or e2e files reference SUPABASE_JWT_SECRET or mint HS256 tokens outside supabaseAuth.ts, and audit/ probe callers match pinned manifest', () => {
    const files = walkRepoFiles();
    assert.ok(files.length > 500, 'Repo walk must inspect the real codebase');

    const nonTestRefs: string[] = [];
    const auditRefs: string[] = [];
    for (const rel of files) {
      if (rel.startsWith('src/tests/')) continue;
      const code = stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
      const mentionsSecret = /\bSUPABASE_JWT_SECRET\b/.test(code);
      const mentionsHs256 = /['"`]HS256['"`]/.test(code);
      if (mentionsSecret || mentionsHs256) {
        if (rel.startsWith('audit/')) auditRefs.push(rel);
        else nonTestRefs.push(rel);
      }
    }

    // Only the legacy verifier branch in supabaseAuth.ts may reference HS256 / SUPABASE_JWT_SECRET in production/runtime code.
    assert.deepEqual(
      nonTestRefs,
      ['src/server/auth/supabaseAuth.ts'],
      `Unexpected non-test HS256 / SUPABASE_JWT_SECRET caller(s): ${nonTestRefs.join(', ')}`,
    );
    assert.deepEqual(
      auditRefs,
      [...PINNED_AUDIT_HS256_CALLERS],
      `Unexpected audit/ HS256 / SUPABASE_JWT_SECRET caller(s): ${auditRefs.join(', ')}`,
    );
    assert.equal(PQ3_LIVE_REMOVAL_PRECONDITIONS.length, 4);
  });

  test('every direct, env-only, and indirect test caller referencing HS256, SUPABASE_JWT_SECRET, or HS256 mint helpers matches the pinned PQ-3 migration manifest', () => {
    const testFiles = walkRepoFiles().filter(f => f.startsWith('src/tests/'));

    const helpers: string[] = [];
    const directSigners: string[] = [];
    const envOnly: string[] = [];
    const rejectionOrInventory: string[] = [];
    const indirectHelperCallers: string[] = [];

    for (const rel of testFiles) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const code = stripComments(raw);
      const hasSecret = /\bSUPABASE_JWT_SECRET\b/.test(code);
      const hasHs256 = /['"`]HS256['"`]/.test(code);
      if (!hasSecret && !hasHs256) {
        if (
          rel !== 'src/tests/pq3-hs256-callers.test.ts' &&
          /\b(?:signTestJwt|startLiveApiServer|mintJwt|bootSec13LiveContext)\b/.test(code)
        ) {
          indirectHelperCallers.push(rel);
        }
        continue;
      }

      if (rel === 'src/tests/pq3-hs256-callers.test.ts') {
        rejectionOrInventory.push(rel);
      } else if (rel.startsWith('src/tests/helpers/')) {
        helpers.push(rel);
      } else if (/setProtectedHeader\(\s*\{\s*alg:\s*['"]HS256['"]/.test(code)) {
        directSigners.push(rel);
      } else if (hasSecret && !hasHs256) {
        envOnly.push(rel);
      } else {
        rejectionOrInventory.push(rel);
      }
    }

    assert.deepEqual(helpers, [...PINNED_HS256_TEST_HELPERS]);
    assert.deepEqual(directSigners, [...PINNED_DIRECT_HS256_SIGNER_TESTS]);
    assert.deepEqual(envOnly, [...PINNED_ENV_ONLY_HS256_TESTS]);
    assert.deepEqual(rejectionOrInventory, [...PINNED_HS256_REJECTION_OR_INVENTORY_TESTS]);
    assert.deepEqual(indirectHelperCallers, [...PINNED_INDIRECT_HELPER_CALLER_TESTS]);
  });

  test('without SUPABASE_JWT_SECRET, HS256 tokens fail closed with auth/invalid-id-token while SIGNIN_TOKEN_ALGORITHMS remain asymmetric-only', async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const issuer = 'https://example-project.supabase.co/auth/v1';

    assert.equal(SIGNIN_TOKEN_ALGORITHMS.includes('HS256'), false);

    const hsToken = await new SignJWT({ sub: '11111111-1111-4111-8111-111111111111', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('legacy-shared-secret-with-at-least-32-bytes!!'));

    await assert.rejects(
      () => verifyIdToken(hsToken),
      (err: unknown) => err instanceof AuthError && err.code === 'auth/invalid-id-token' && /SUPABASE_JWT_SECRET is not set/.test(err.message),
    );

    // Even if a JWKS mistakenly published an symmetric/ mismatched kid, HS256 still routes exclusively to the legacy branch and fails closed.
    const { publicKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await exportJWK(publicKey)), kid: 'es256-live', alg: 'ES256', use: 'sig' };
    setSigningKeysForTests(createLocalJWKSet({ keys: [jwk] }));
    await assert.rejects(
      () => verifyIdToken(hsToken),
      (err: unknown) => err instanceof AuthError && err.code === 'auth/invalid-id-token',
    );
  });
});
