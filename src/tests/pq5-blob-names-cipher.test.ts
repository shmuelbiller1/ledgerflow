/**
 * PQ-5: field-encryption blobs name their cipher, so a future cipher can sit beside AES-256-GCM without
 * breaking old records. Blobs written before the name existed still decrypt; a cipher this deployment does
 * not know is refused rather than tried as AES; and the re-encryption job sees unnamed blobs as stale.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { SecurityService } from '../services/securityService';
import { FIELD_CIPHER, isBlobCurrent, parseBlob } from '../services/encryptionKeyring';

const KEYS = ['SYSTEM_SALT', 'FIELD_ENCRYPTION_KEY', 'FIELD_ENCRYPTION_KEY_V3'] as const;
const saved: Record<string, string | undefined> = {};
before(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.SYSTEM_SALT = 'pq5-salt-0000000000000000000000000000000001';
  process.env.FIELD_ENCRYPTION_KEY = 'p'.repeat(48);
  delete process.env.FIELD_ENCRYPTION_KEY_V3;
});
after(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

/** The same blob without the cipher name: the shape every versioned write had before PQ-5. */
const unnamed = (blob: string) => blob.replace(`:${FIELD_CIPHER}:`, ':');

test('a new versioned blob names its cipher and round-trips', () => {
  const blob = SecurityService.encryptSensitiveField('acct-token');
  assert.match(blob, /^enc:v2:aes256gcm:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
  assert.deepEqual({ ...parseBlob(blob), iv: '', tag: '', payload: '' }, { version: 2, cipher: 'aes256gcm', named: true, iv: '', tag: '', payload: '' });
  assert.equal(SecurityService.decryptSensitiveField(blob), 'acct-token');
  assert.equal(isBlobCurrent(blob), true);
});

test('a versioned blob written before the cipher was named still decrypts, and counts as stale', () => {
  const old = unnamed(SecurityService.encryptSensitiveField('old-token'));
  assert.equal(old.split(':').length, 5);
  assert.equal(parseBlob(old)?.named, false);
  assert.equal(SecurityService.decryptSensitiveField(old), 'old-token');
  assert.equal(isBlobCurrent(old), false, 'the re-encryption job rewrites it with the cipher named');
});

test('a cipher this deployment does not know is refused, never tried as AES', () => {
  const foreign = SecurityService.encryptSensitiveField('x').replace(`:${FIELD_CIPHER}:`, ':mlkem768:');
  assert.throws(() => SecurityService.decryptSensitiveField(foreign), /cipher "mlkem768", which this deployment does not support/);
  assert.equal(isBlobCurrent(foreign), false);
});

test('tampering under the named cipher still fails the auth tag', () => {
  const blob = SecurityService.encryptSensitiveField('y');
  const parts = blob.split(':');
  parts[5] = parts[5].replace(/^./, c => (c === '0' ? '1' : '0'));
  assert.throws(() => SecurityService.decryptSensitiveField(parts.join(':')), /tampered ciphertext or invalid key/);
});

test('shapes the keyring never produced are left alone, as before', () => {
  for (const odd of ['enc:vQ:00:11:22', 'enc:v2:AES:00:11:22', 'enc:v2:a:b:c:d:e', 'plain text']) {
    assert.equal(parseBlob(odd), null, odd);
    assert.equal(SecurityService.decryptSensitiveField(odd), odd);
  }
});
