/**
 * PQ-3 preparation (AI #2): inventory every caller of the legacy HS256 shared-secret sign-in path
 * (`SUPABASE_JWT_SECRET` / `alg: 'HS256'` in `src/server/auth/supabaseAuth.ts`), so PQ-3 can remove
 * it safely without breaking an unnoticed caller.
 *
 * Findings pinned here:
 *  1. Production code (`src/**` outside `src/tests/**`, `server.ts`, `api/**`, `scripts/**`, `e2e/**`,
 *     `supabase/**`, `.github/**`): ZERO callers mint HS256 sign-in tokens or read `SUPABASE_JWT_SECRET`
 *     outside the legacy verification branch in `src/server/auth/supabaseAuth.ts` (and descriptive
 *     comments in `src/server/auth/signingPolicy.ts` / `docs/security/crypto-inventory.md`).
 *  2. Test code (`src/tests/**`): an exact, named list of test helpers and test files still mint HS256
 *     JWTs or seed `process.env.SUPABASE_JWT_SECRET` for route tests. No new HS256 caller may appear.
 *  3. Runtime contract: when `SUPABASE_JWT_SECRET` is unset, `verifyIdToken` refuses any HS256 token
 *     with `AuthError('auth/invalid-id-token')` while asymmetric `SIGNIN_TOKEN_ALGORITHMS` continue to
 *     verify through `signingKeys`.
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

const SCAN_ROOTS = ['src', 'scripts', 'e2e', 'api', 'supabase', '.github', 'server.ts', 'vercel.json'];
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

  test('zero production, CI, script, SQL, or e2e files reference SUPABASE_JWT_SECRET or mint HS256 tokens outside supabaseAuth.ts', () => {
    const files = walkRepoFiles();
    assert.ok(files.length > 500, 'Repo walk must inspect the real codebase');

    const nonTestRefs: string[] = [];
    for (const rel of files) {
      if (rel.startsWith('src/tests/')) continue;
      const code = stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
      const mentionsSecret = /\bSUPABASE_JWT_SECRET\b/.test(code);
      const mentionsHs256 = /['"`]HS256['"`]/.test(code);
      if (mentionsSecret || mentionsHs256) {
        nonTestRefs.push(rel);
      }
    }

    // Only the legacy verifier branch in supabaseAuth.ts may reference HS256 / SUPABASE_JWT_SECRET in non-test code.
    assert.deepEqual(
      nonTestRefs,
      ['src/server/auth/supabaseAuth.ts'],
      `Unexpected non-test HS256 / SUPABASE_JWT_SECRET caller(s): ${nonTestRefs.join(', ')}`,
    );
  });

  test('every test helper and test file referencing HS256 or SUPABASE_JWT_SECRET matches the pinned PQ-3 migration manifest', () => {
    const testFiles = walkRepoFiles().filter(f => f.startsWith('src/tests/'));

    const helpers: string[] = [];
    const directSigners: string[] = [];
    const envOnly: string[] = [];
    const rejectionOrInventory: string[] = [];

    for (const rel of testFiles) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const code = stripComments(raw);
      const hasSecret = /\bSUPABASE_JWT_SECRET\b/.test(code);
      const hasHs256 = /['"`]HS256['"`]/.test(code);
      if (!hasSecret && !hasHs256) continue;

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
