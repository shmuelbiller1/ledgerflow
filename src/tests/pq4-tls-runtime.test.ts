/**
 * PQ-4: the deployed runtime can speak post-quantum TLS. It bundles OpenSSL 3.5 or later, and a TLS 1.3
 * handshake completes when the server offers only X25519MLKEM768. The handshake uses a throwaway random
 * shared secret (PSK), so no certificate is needed and nothing leaves this machine (loopback only).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';

describe('PQ-4: post-quantum TLS runtime', () => {
  test('the runtime bundles OpenSSL 3.5 or later', () => {
    const version = process.versions.openssl;
    const match = /^(\d+)\.(\d+)\./.exec(version);
    assert.ok(match, `unknown OpenSSL version: ${version}`);
    const [major, minor] = [Number(match[1]), Number(match[2])];
    assert.ok(major > 3 || (major === 3 && minor >= 5), `OpenSSL ${version} is older than 3.5`);
  });

  test('a TLS 1.3 handshake completes with X25519MLKEM768 using a throwaway PSK', { timeout: 15000 }, async () => {
    const psk = crypto.randomBytes(32);
    const identity = 'pq4-loopback';
    const server = tls.createServer({
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      // `groups` is accepted by Node 24 at runtime, but the pinned @types/node (22) does not list it.
      groups: 'X25519MLKEM768',
      pskCallback: (_socket, id) => (id === identity ? psk : null),
    } as tls.TlsOptions & { groups: string }, socket => { socket.end(); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const client = tls.connect({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      servername: 'pq4.test',
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      pskCallback: () => ({ psk, identity }),
    });
    try {
      await new Promise<void>((resolve, reject) => {
        client.once('secureConnect', resolve);
        client.once('error', reject);
      });
      assert.equal(client.getProtocol(), 'TLSv1.3');
    } finally {
      client.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
