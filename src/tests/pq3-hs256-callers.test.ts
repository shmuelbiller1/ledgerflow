/**
 * PQ-3: the old shared-secret sign-in (HS256 with `SUPABASE_JWT_SECRET`) is gone. Supabase signs logins with ES256
 * and we check them against its published keys. Two things are held here:
 *  1. a login signed with a shared secret is refused, also when that secret is still set on the server, and also when
 *     the "secret" is our own public key (the classic trick of passing off a public key as a shared secret);
 *  2. nothing in the program or its tests reads that secret or signs with it again.
 *
 * `audit/` is not scanned: its probe scripts are a record of old audits and are not run.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, afterEach, describe, test } from 'node:test';
import { createLocalJWKSet, exportJWK, exportSPKI, generateKeyPair, SignJWT, type JWK } from 'jose';
import { AuthError, setSigningKeysForTests, verifyIdToken } from '../server/auth/supabaseAuth';
import { TestSignIn } from './helpers/testSignIn';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbUrl = process.env.LF_TEST_DATABASE_URL;
if (dbUrl) process.env.DATABASE_URL = dbUrl;
const URL_OF_PROJECT = 'https://example-project.supabase.co';
const ISSUER = `${URL_OF_PROJECT}/auth/v1`;
const OLD_SECRET = 'old-shared-secret-with-at-least-32-bytes!!';

/** Files that may say the words: this one, and those that prove such a token is refused. */
const MAY_NAME_IT = new Set([
  'src/tests/pq2-signin-algorithms.test.ts',
  'src/tests/pq3-hs256-callers.test.ts',
  'src/tests/security-s16-s18-s34-data-protection.test.ts',
]);

const refused = (err: unknown) => err instanceof AuthError && err.code === 'auth/invalid-id-token';
const claims = () => ({ sub: crypto.randomUUID(), role: 'authenticated', aal: 'aal2' });
const shared = (secret: string, kid?: string) => new SignJWT(claims())
  .setProtectedHeader({ alg: 'HS256', typ: 'JWT', ...(kid ? { kid } : {}) })
  .setIssuer(ISSUER).setAudience('authenticated').setIssuedAt().setExpirationTime('1h')
  .sign(new TextEncoder().encode(secret));

describe('PQ-3: the old shared-secret sign-in is gone', () => {
  const before = { secret: process.env.SUPABASE_JWT_SECRET, url: process.env.SUPABASE_URL };
  const put = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };

  afterEach(() => {
    setSigningKeysForTests(null);
    put('SUPABASE_JWT_SECRET', before.secret);
    put('SUPABASE_URL', before.url);
  });
  after(async () => { if (dbUrl) await (await import('../server/db/firestore')).getDb().terminate(); });

  test('a login signed with the shared secret is refused, also when the server still has that secret', async () => {
    process.env.SUPABASE_URL = URL_OF_PROJECT;
    const { publicKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'live', alg: 'ES256', use: 'sig' };
    setSigningKeysForTests(createLocalJWKSet({ keys: [jwk] }));
    for (const secret of [OLD_SECRET, undefined]) {
      put('SUPABASE_JWT_SECRET', secret);
      await assert.rejects(verifyIdToken(await shared(OLD_SECRET)), refused);
      await assert.rejects(verifyIdToken(await shared(OLD_SECRET, 'live')), refused, 'under the name of the published key');
    }
    await assert.rejects(verifyIdToken(await shared(await exportSPKI(publicKey), 'live')), refused, 'the public key used as a secret');
    await assert.rejects(verifyIdToken(await shared(JSON.stringify(jwk), 'live')), refused, 'the published key used as a secret');
  });

  test('the same person with an ES256 login gets in', { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' }, async () => {
    process.env.SUPABASE_URL = URL_OF_PROJECT;
    const person = claims();
    const token = await new TestSignIn(person).setIssuer(ISSUER).setAudience('authenticated').setIssuedAt().setExpirationTime('1h').sign();
    assert.equal((await verifyIdToken(token)).uid, person.sub);
  });

  test('nothing reads the old secret or signs with it', () => {
    const found: string[] = [];
    let read = 0;
    const visit = (rel: string) => {
      const full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) return;
      if (fs.statSync(full).isDirectory()) {
        for (const name of fs.readdirSync(full)) if (!['node_modules', 'dist', 'build'].includes(name)) visit(`${rel}/${name}`);
        return;
      }
      if (rel !== '.env.example' && !/\.(ts|tsx|js|mjs|cjs|json|sql|ya?ml)$/.test(rel)) return;
      read += 1;
      const code = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (!MAY_NAME_IT.has(rel) && /\bSUPABASE_JWT_SECRET\b|['"`]HS256['"`]/.test(code)) found.push(rel);
    };
    for (const root of ['src', 'scripts', 'e2e', 'api', 'supabase', '.github', 'server.ts', 'vercel.json', '.env.example']) visit(root);
    assert.ok(read > 500, `only ${read} files were read: the scan is broken, so nothing was checked`);
    assert.deepEqual(found, []);
  });
});
