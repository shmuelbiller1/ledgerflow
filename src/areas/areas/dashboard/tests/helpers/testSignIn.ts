/**
 * Test logins signed the way Supabase signs real ones: ES256, checked against a published public key.
 *
 * Use `new TestSignIn({ ...claims })` where you would write `new SignJWT(...)`, set the subject, issuer and times as
 * usual, and end with `.sign()`. Signing publishes the test key to the checker (`setSigningKeysForTests`), so the
 * server accepts the login; it is imported there and not above, because many suites set the environment first.
 */
import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createLocalJWKSet, SignJWT, type JWK, type JWTPayload } from 'jose';

const kid = 'test-sign-in';
const newKey = (): KeyObject => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const ownKey = newKey();
const published = createLocalJWKSet({ keys: [{ ...(createPublicKey(ownKey).export({ format: 'jwk' }) as JWK), kid, alg: 'ES256', use: 'sig' }] });

/** A key the server does not know, under the name of the one it does: for a forged login that must be refused. */
export const strangerKey = newKey;

export class TestSignIn extends SignJWT {
  constructor(claims: JWTPayload) {
    super(claims);
    this.setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' });
  }

  override async sign(key: Parameters<SignJWT['sign']>[0] = ownKey): Promise<string> {
    const { setSigningKeysForTests } = await import('../../server/auth/supabaseAuth');
    setSigningKeysForTests(published);
    return super.sign(key);
  }
}
