/**
 * H-3 post-quantum readiness:
 *  - ML-DSA-65 chosen by our crypto helper works through JWK round-trip and JWT sign/verify;
 *  - today's ES256 still works through the same helper;
 *  - the runtime OpenSSL 3.5+ completes a TLS 1.3 PSK handshake when the server allows only
 *    X25519MLKEM768 and the client keeps default settings. Older runtimes skip cleanly.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import tls from 'node:tls';
import { createLocalJWKSet, exportJWK, SignJWT, jwtVerify } from 'jose';
import {
  CLASSIC_SIGNING_ALGORITHM,
  generateSigningKeyPair,
  POST_QUANTUM_SIGNING_ALGORITHM,
  POST_QUANTUM_TLS_CURVE,
  POST_QUANTUM_TLS_GROUP,
  preferredTlsCurve,
  roundTripKey,
  runtimeSupportsPostQuantumTls,
  supportsPostQuantumSigning,
} from '../areas/platform/server/cryptoPolicy';

const openssl = process.versions.openssl;

async function signAndVerify(
  algorithm: string,
  pair: Awaited<ReturnType<typeof generateSigningKeyPair>>,
) {
  const publicKey = await roundTripKey(pair.publicKey);
  const privateKey = await roundTripKey(pair.privateKey);
  const jwk = await exportJWK(publicKey);
  const token = await new SignJWT({ sub: `h3-${algorithm}` })
    .setProtectedHeader({ alg: algorithm, typ: 'JWT' })
    .setIssuer('https://example-project.supabase.co/auth/v1')
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  const verified = await jwtVerify(token, createLocalJWKSet({ keys: [{ ...jwk, alg: algorithm, use: 'sig' }] }));
  assert.equal(verified.payload.sub, `h3-${algorithm}`);
}

test('H-3: our helper prefers ML-DSA-65 when the runtime offers it and round-trips a signed JWT', async t => {
  if (!(await supportsPostQuantumSigning())) {
    t.skip(`runtime OpenSSL ${openssl} / WebCrypto does not offer ML-DSA-65`);
    return;
  }
  const pair = await generateSigningKeyPair();
  assert.equal(pair.algorithm, POST_QUANTUM_SIGNING_ALGORITHM);
  await signAndVerify(POST_QUANTUM_SIGNING_ALGORITHM, pair);
  assert.equal(await crypto.subtle.verify(
    { name: POST_QUANTUM_SIGNING_ALGORITHM },
    await roundTripKey(pair.publicKey),
    await crypto.subtle.sign({ name: POST_QUANTUM_SIGNING_ALGORITHM }, await roundTripKey(pair.privateKey), Buffer.from('h3')),
    Buffer.from('h3'),
  ), true);
});

test('H-3: the old ES256 key type still round-trips and verifies a signed JWT', async () => {
  const pair = await generateSigningKeyPair({ preferPostQuantum: false });
  assert.equal(pair.algorithm, CLASSIC_SIGNING_ALGORITHM);
  await signAndVerify(CLASSIC_SIGNING_ALGORITHM, pair);
});

test('H-3: TLS curve choice prefers the hybrid group on OpenSSL 3.5+ and falls back on older runtimes', () => {
  assert.equal(preferredTlsCurve('3.0.13'), undefined, 'older runtime keeps Node default curves');
  if (runtimeSupportsPostQuantumTls(openssl)) {
    assert.equal(preferredTlsCurve(openssl), POST_QUANTUM_TLS_CURVE);
  } else {
    assert.equal(preferredTlsCurve(openssl), undefined);
  }
});

function runPskHandshake(): Promise<{ protocol: string | null; group: string | undefined; data: string }> {
  const psk = crypto.randomBytes(32);
  const identity = 'h3-throwaway-psk';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('post-quantum PSK handshake timed out'));
    }, 10_000);
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      fn();
      server.close();
    };
    const server = tls.createServer({
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      ecdhCurve: POST_QUANTUM_TLS_GROUP,
      pskCallback: (_socket, id) => (id === identity ? psk : null),
    }, socket => {
      socket.end('h3-ok');
    });
    server.on('tlsClientError', err => finish(() => reject(err)));
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        finish(() => reject(new Error('could not bind local TLS server')));
        return;
      }
      // Client keeps default TLS settings (protocol versions and curves); only the PSK is set.
      const client = tls.connect({
        host: '127.0.0.1',
        port: address.port,
        pskCallback: () => ({ psk, identity }),
      });
      const chunks: Buffer[] = [];
      client.on('data', chunk => chunks.push(Buffer.from(chunk)));
      client.on('error', err => finish(() => reject(err)));
      client.on('end', () => {
        const info = client.getEphemeralKeyInfo() as { name?: string } | null;
        finish(() => resolve({
          protocol: client.getProtocol(),
          group: info?.name,
          data: Buffer.concat(chunks).toString('utf8'),
        }));
      });
    });
  });
}

test('H-3: runtime OpenSSL 3.5+ completes a default-client handshake with server allowing only X25519MLKEM768', {
  skip: runtimeSupportsPostQuantumTls(openssl) ? false : `runtime OpenSSL ${openssl} is older than 3.5`,
}, async () => {
  const result = await runPskHandshake();
  assert.equal(result.protocol, 'TLSv1.3');
  assert.equal(result.group, POST_QUANTUM_TLS_GROUP, 'the client negotiated the hybrid post-quantum group');
  assert.equal(result.data, 'h3-ok');
});
