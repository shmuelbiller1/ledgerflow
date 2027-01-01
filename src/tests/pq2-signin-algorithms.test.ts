/**
 * PQ-2: sign-in tokens are checked against one list of algorithms (signingPolicy.ts), with the project's published
 * keys. Real keys are generated here: ES256 (today's), ES384 and ES512 (what Supabase may move to), a rotated-out
 * key, and a token that claims an algorithm its key does not declare.
 */
import test, { after, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK, type JWTPayload, type KeyLike } from 'jose';
import { AuthError, setSigningKeysForTests, verifyIdToken } from '../server/auth/supabaseAuth';
import { SIGNIN_TOKEN_ALGORITHMS } from '../server/auth/signingPolicy';

// an accepted token is looked up (email confirmed, session still signed in): that half needs the test database
const dbUrl = process.env.LF_TEST_DATABASE_URL;
if (dbUrl) process.env.DATABASE_URL = dbUrl;
const needsDb = { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' };
process.env.SUPABASE_URL = 'https://example-project.supabase.co';
const ISSUER = 'https://example-project.supabase.co/auth/v1';

async function keyPair(alg: string, kid: string) {
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' };
  return { jwk, privateKey };
}

const createdSubs: string[] = [];
async function signed(alg: string, kid: string, privateKey: KeyLike, claims: JWTPayload = { sub: crypto.randomUUID(), role: 'authenticated' }) {
  if (dbUrl && typeof claims.sub === 'string') {
    const { getDb } = await import('../server/db/firestore');
    await getDb().pool.query("insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, $2, now()) on conflict (id) do nothing", [claims.sub, `${claims.sub}@example.test`]);
    createdSubs.push(claims.sub);
  }
  return new SignJWT(claims).setProtectedHeader({ alg, kid, typ: 'JWT' }).setIssuer(ISSUER).setAudience('authenticated')
    .setIssuedAt().setExpirationTime('1h').sign(privateKey);
}

const refused = (err: unknown) => err instanceof AuthError && err.code === 'auth/invalid-id-token';

describe('PQ-2: sign-in token algorithms', () => {
  afterEach(() => setSigningKeysForTests(null));
  after(async () => {
    if (!dbUrl) return;
    const db = (await import('../server/db/firestore')).getDb();
    for (const sub of createdSubs) await db.pool.query('delete from auth.users where id = $1::uuid', [sub]);
    await db.terminate();
  });

  test('the list is the stronger curves plus today\'s, never none or a shared secret', () => {
    assert.deepEqual([...SIGNIN_TOKEN_ALGORITHMS], ['ES256', 'ES384', 'ES512', 'RS256', 'EdDSA']);
    for (const weak of ['none', 'HS256', 'HS384', 'HS512']) assert.equal(SIGNIN_TOKEN_ALGORITHMS.includes(weak), false, weak);
  });

  for (const alg of ['ES256', 'ES384', 'ES512']) {
    test(`a token signed with a published ${alg} key is accepted`, needsDb, async () => {
      const k = await keyPair(alg, `k-${alg}`);
      setSigningKeysForTests(createLocalJWKSet({ keys: [k.jwk] }));
      const decoded = await verifyIdToken(await signed(alg, `k-${alg}`, k.privateKey));
      assert.match(decoded.uid, /^[0-9a-f-]{36}$/);
    });
  }

  test('rotation: the new key works; a key removed from the published set is refused', needsDb, async () => {
    const oldKey = await keyPair('ES256', 'old');
    const newKey = await keyPair('ES384', 'new');
    const oldToken = await signed('ES256', 'old', oldKey.privateKey);
    setSigningKeysForTests(createLocalJWKSet({ keys: [oldKey.jwk, newKey.jwk] }));
    await verifyIdToken(oldToken);
    await verifyIdToken(await signed('ES384', 'new', newKey.privateKey));
    setSigningKeysForTests(createLocalJWKSet({ keys: [newKey.jwk] }));
    await assert.rejects(verifyIdToken(oldToken), refused, 'a revoked key no longer signs anyone in');
  });

  test('a token cannot claim an algorithm its published key does not declare', async () => {
    const published = await keyPair('ES256', 'same-kid');
    const attacker = await keyPair('ES384', 'same-kid');
    setSigningKeysForTests(createLocalJWKSet({ keys: [published.jwk] }));
    await assert.rejects(verifyIdToken(await signed('ES384', 'same-kid', attacker.privateKey)), refused);
  });

  test('an algorithm outside the list is refused even with a published key for it', async () => {
    const ps = await keyPair('PS256', 'ps');
    setSigningKeysForTests(createLocalJWKSet({ keys: [ps.jwk] }));
    await assert.rejects(verifyIdToken(await signed('PS256', 'ps', ps.privateKey)), refused);
  });
});
