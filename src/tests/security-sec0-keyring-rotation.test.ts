import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { readDoc, restoreEnv, saveEnv, setTestEnv, type Db } from './helpers/secHarness';
import { SecurityService } from '../services/securityService';
import {
  currentKeyVersion, isBlobCurrent, parseBlobVersion, MIN_VERSIONED_SECRET_LENGTH,
} from '../services/encryptionKeyring';
import { ENCRYPTED_FIELD_TARGETS, reencryptEncryptedFields } from '../server/services/fieldReencryption';
import { getDb } from '../server/db/firestore';

/**
 * SEC-0(d): SYSTEM_SALT split + field-encryption key versioning (`enc:v<N>` keyring).
 *
 * The old code derived the AES key from SYSTEM_SALT — the same secret that stamps forensic
 * hashes — so rotating one rotated both, with no way to tell which key a stored blob used.
 * The keyring (src/services/encryptionKeyring.ts) separates the purposes: SYSTEM_SALT stays
 * the forensic/audit salt only, FIELD_ENCRYPTION_KEY(_VN) versions the field-encryption key,
 * blobs carry their version (`enc:vN:...`; legacy blobs stay readable), and
 * scripts/reencrypt-fields.ts migrates stored fields to the current version (dry-run first).
 * These tests pin: the legacy blob shape and its historical keys, the salt split (forensic
 * hashes are untouched by key rotation), version discovery/rotation order, fail-closed
 * handling of unknown versions and short secrets, the re-encryption job's dry-run/apply/
 * idempotence/failure reporting, and a drift net that keeps the re-encryption target list
 * in sync with every encryptSensitiveField call site.
 */

const LONG_SECRET = 'k'.repeat(48);
const LONG_SECRET_V3 = 'm'.repeat(48);
const KEY_ENV_KEYS = ['SYSTEM_SALT', 'ENCRYPTION_SECRET', 'FIELD_ENCRYPTION_KEY', 'FIELD_ENCRYPTION_KEY_V3'] as const;
type KeyEnv = Partial<Record<typeof KEY_ENV_KEYS[number], string | undefined>>;

const saveKeyEnv = (): KeyEnv => Object.fromEntries(KEY_ENV_KEYS.map(k => [k, process.env[k]]));
const restoreKeyEnv = (saved: KeyEnv): void => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};

describe('SEC-0(d): the field-encryption keyring splits SYSTEM_SALT from field keys', () => {
  it('legacy blobs keep the exact historical shape and decrypt under the historical keys', () => {
    const saved = saveKeyEnv();
    try {
      for (const k of ['FIELD_ENCRYPTION_KEY', 'FIELD_ENCRYPTION_KEY_V3'] as const) delete process.env[k];
      process.env.SYSTEM_SALT = 'legacy-salt-000000000000000000000000000000001';
      delete process.env.ENCRYPTION_SECRET;

      const blob = SecurityService.encryptSensitiveField('bank-token-abc');
      assert.equal(blob.startsWith('enc:v'), false, 'with no versioned key configured, new blobs stay in the legacy shape');
      assert.equal(blob.split(':').length, 4, 'legacy shape is enc:<iv>:<tag>:<payload>');
      assert.equal(parseBlobVersion(blob), 1, 'the parser reads the legacy shape as version 1');
      assert.equal(isBlobCurrent(blob), true, 'a legacy-only deployment encrypts at its current version');
      assert.equal(SecurityService.decryptSensitiveField(blob), 'bank-token-abc');

      // The old code fell back to ENCRYPTION_SECRET when SYSTEM_SALT was unset; those blobs
      // must keep decrypting (the GCM tag proves the candidate, so both stay in the ring).
      delete process.env.SYSTEM_SALT;
      process.env.ENCRYPTION_SECRET = 'enc-only-secret-0000000000000000000000000002';
      const blob2 = SecurityService.encryptSensitiveField('bank-token-def');
      assert.equal(blob2.split(':').length, 4);
      assert.equal(SecurityService.decryptSensitiveField(blob2), 'bank-token-def');

      // And the historical test-only fallback still decrypts when neither variable is set.
      delete process.env.ENCRYPTION_SECRET;
      const blob3 = SecurityService.encryptSensitiveField('bank-token-ghi');
      assert.equal(SecurityService.decryptSensitiveField(blob3), 'bank-token-ghi');
    } finally {
      restoreKeyEnv(saved);
    }
  });

  it('adopting a versioned key stamps enc:vN:, keeps legacy blobs readable, and leaves forensic hashes untouched', () => {
    const saved = saveKeyEnv();
    try {
      for (const k of ['FIELD_ENCRYPTION_KEY', 'FIELD_ENCRYPTION_KEY_V3'] as const) delete process.env[k];
      process.env.SYSTEM_SALT = 'legacy-salt-000000000000000000000000000000001';
      delete process.env.ENCRYPTION_SECRET;

      const legacy = SecurityService.encryptSensitiveField('token-under-old-key');
      const forensicPayload = { entity: 'invoice', id: 42, state: 'open' };
      const hashBefore = SecurityService.generateForensicHash(forensicPayload);

      process.env.FIELD_ENCRYPTION_KEY = LONG_SECRET;
      assert.equal(currentKeyVersion(), 2, 'the highest configured version becomes the current one');
      const v2 = SecurityService.encryptSensitiveField('token-under-v2');
      assert.equal(v2.startsWith('enc:v2:'), true, 'versioned blobs carry their key version');
      assert.equal(v2.split(':').length, 5);
      assert.equal(parseBlobVersion(v2), 2);
      assert.equal(isBlobCurrent(v2), true);
      assert.equal(isBlobCurrent(legacy), false, 'legacy blobs read as stale once a versioned key exists');
      assert.equal(SecurityService.decryptSensitiveField(v2), 'token-under-v2');
      assert.equal(SecurityService.decryptSensitiveField(legacy), 'token-under-old-key', 'legacy blobs stay decryptable after adoption');

      process.env.FIELD_ENCRYPTION_KEY_V3 = LONG_SECRET_V3;
      assert.equal(currentKeyVersion(), 3, 'rotation = setting the next variable; the ring picks it up');
      const v3 = SecurityService.encryptSensitiveField('token-under-v3');
      assert.equal(v3.startsWith('enc:v3:'), true);
      for (const [blob, want] of [[v3, 'token-under-v3'], [v2, 'token-under-v2'], [legacy, 'token-under-old-key']] as const) {
        assert.equal(SecurityService.decryptSensitiveField(blob), want, 'every configured version decrypts');
      }

      assert.equal(SecurityService.generateForensicHash(forensicPayload), hashBefore,
        'the salt split: rotating field-encryption keys must not move forensic hashes');
    } finally {
      restoreKeyEnv(saved);
    }
  });

  it('an unconfigured version fails closed without leaking secrets; short secrets are refused', () => {
    const saved = saveKeyEnv();
    try {
      process.env.SYSTEM_SALT = 'legacy-salt-000000000000000000000000000000001';
      process.env.FIELD_ENCRYPTION_KEY = LONG_SECRET;
      delete process.env.FIELD_ENCRYPTION_KEY_V3;
      assert.equal(MIN_VERSIONED_SECRET_LENGTH, 32);

      const v9 = SecurityService.encryptSensitiveField('x').replace(/^enc:v2:/, 'enc:v9:');
      let message = '';
      try {
        SecurityService.decryptSensitiveField(v9);
        assert.fail('an unknown key version must fail closed');
      } catch (err) {
        message = (err as Error).message;
      }
      assert.match(message, /v9/, 'the error names the missing version so the operator can fix the env');
      assert.equal(message.includes(LONG_SECRET), false, 'the error must not echo key material');

      assert.throws(() => SecurityService.decryptSensitiveField('enc:zz:zz:zz'),
        /tampered ciphertext or invalid key/, 'a malformed legacy blob is a loud failure, not silent ciphertext');
      assert.equal(SecurityService.decryptSensitiveField('enc:vQ:00:11:22'), 'enc:vQ:00:11:22',
        'a shape the keyring never produced is handed back untouched, exactly as the old code did');

      process.env.FIELD_ENCRYPTION_KEY = 'too-short';
      assert.throws(() => SecurityService.encryptSensitiveField('y'),
        /at least 32 characters/, 'short versioned secrets fail closed instead of silently deriving');
    } finally {
      restoreKeyEnv(saved);
    }
  });

  it('the re-encryption target list covers every encryptSensitiveField call site (drift net)', () => {
    // Files that route sensitive fields through SecurityService.encryptSensitiveField. A new
    // call site (or a deleted one) turns this red, so ENCRYPTED_FIELD_TARGETS gets updated in
    // the same change — otherwise the re-encryption job silently misses fields forever.
    const repoRoot = new URL('../..', import.meta.url).pathname; // ends with '/'
    const roots = ['src/server', 'src/services', 'src/kernel', 'src/lib'];
    const callSiteFiles = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') && readFileSync(full, 'utf8').includes('encryptSensitiveField(')) {
          callSiteFiles.add(full.slice(repoRoot.length)); // repo-relative with a leading '/'
        }
      }
    };
    for (const root of roots) walk(`${repoRoot}${root}`);
    callSiteFiles.delete('src/services/securityService.ts'); // the definition itself
    callSiteFiles.delete('src/server/services/fieldReencryption.ts'); // the re-encryption engine

    const coveredFiles = new Set([
      'src/server/commands/apiKeys.ts',            // users.geminiApiKeyEncrypted
      'src/server/commands/webhooks.ts',           // webhookSubscriptions.signingSecretEncrypted
      'src/server/events/webhookDeliveryService.ts',
      'src/server/integrations/connectionVault.ts', // integrationConnections.credentialsEncrypted
      'src/server/routes/plaidRoutes.ts',          // banks.access_token
    ]);
    assert.deepEqual([...callSiteFiles].sort(), [...coveredFiles].sort(),
      'a new encryptSensitiveField call site must join ENCRYPTED_FIELD_TARGETS');

    assert.deepEqual(ENCRYPTED_FIELD_TARGETS.map(t => `${t.collection}.${t.field}`).sort(), [
      'banks.access_token',
      'integrationConnections.credentialsEncrypted',
      'users.geminiApiKeyEncrypted',
      'webhookSubscriptions.signingSecretEncrypted',
    ]);
  });
});

describe('SEC-0(d): the re-encryption job migrates stored fields (needs LF_TEST_DATABASE_URL)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_s0d_${tag}`;
  const bankId = `bank0d_${tag}`;
  const hookId = `hook0d_${tag}`;
  const connId = `conn0d_${tag}`;
  const tamperedId = `hook0dt_${tag}`;
  const tokenBank = `plaid-access-${tag}`;
  const tokenHook = `hook-secret-${tag}`;
  const tokenConn = JSON.stringify({ refreshToken: `xero-${tag}` });
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const doc = () => readDoc(db);
  const targets = ENCRYPTED_FIELD_TARGETS.filter(t => t.collection !== 'users');

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('s0d');
    db = getDb();
    const keyEnv = saveKeyEnv();
    try {
      for (const k of ['FIELD_ENCRYPTION_KEY', 'FIELD_ENCRYPTION_KEY_V3'] as const) delete process.env[k];
      const legacyBlob = SecurityService.encryptSensitiveField(tokenBank);
      process.env.FIELD_ENCRYPTION_KEY = LONG_SECRET;
      const v2Blob = SecurityService.encryptSensitiveField(tokenHook);
      process.env.FIELD_ENCRYPTION_KEY_V3 = LONG_SECRET_V3;
      const v3Blob = SecurityService.encryptSensitiveField(tokenConn);
      const now = new Date().toISOString();
      await db.collection('banks').doc(bankId).set({ id: bankId, workspaceId: ws, access_token: legacyBlob, plaidInstitutionId: 'san_diego_credit_union', createdAt: now, updatedAt: now });
      await db.collection('webhookSubscriptions').doc(hookId).set({ id: hookId, workspaceId: ws, url: 'https://example.test/hook', signingSecretEncrypted: v2Blob, enabled: true, createdAt: now });
      await db.collection('integrationConnections').doc(connId).set({ id: connId, workspaceId: ws, provider: 'xero', credentialsEncrypted: v3Blob, createdAt: now });
      await db.collection('webhookSubscriptions').doc(tamperedId).set({ id: tamperedId, workspaceId: ws, url: 'https://example.test/hook2', signingSecretEncrypted: 'enc:aabbccdd:aabbccdd:aabbccdd', enabled: true, createdAt: now });
    } finally {
      restoreKeyEnv(keyEnv);
    }
  });

  after(async () => {
    for (const [collection, ids] of [
      ['banks', [bankId]],
      ['webhookSubscriptions', [hookId, tamperedId]],
      ['integrationConnections', [connId]],
    ] as const) {
      for (const id of ids) await db.collection(collection).doc(id).delete();
    }
    restoreEnv(savedEnv);
  });

  it('dry-run writes nothing; apply migrates legacy and v2 fields to the current version and is idempotent; failures are reported without plaintext', async () => {
    const keyEnv = saveKeyEnv();
    try {
      process.env.FIELD_ENCRYPTION_KEY = LONG_SECRET;
      process.env.FIELD_ENCRYPTION_KEY_V3 = LONG_SECRET_V3;

      const dry = await reencryptEncryptedFields(db, { dryRun: true, targets });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.toVersion, 3);
      assert.equal(dry.fromVersion, 1, 'the oldest stale blob was legacy');
      assert.equal(dry.reencrypted, 2, 'dry-run reports the two fields it would migrate (legacy + v2)');
      assert.equal(dry.stale, 3, 'the tampered blob also reads as stale');
      assert.equal(dry.skippedCurrent, 1, 'the already-current v3 field is skipped');
      assert.ok(dry.failed.some(f => f.documentId === tamperedId), 'the tampered legacy blob is reported, not counted as migrated');
      assert.equal(((await doc()('banks', bankId))?.access_token as string).startsWith('enc:v'), false, 'dry-run must not write');
      assert.equal(await doc()('webhookSubscriptions', hookId).then(d => (d?.signingSecretEncrypted as string).startsWith('enc:v2:')), true, 'dry-run must not write');

      const applied = await reencryptEncryptedFields(db, { dryRun: false, targets });
      assert.equal(applied.reencrypted, 2);
      assert.equal(applied.failed.length, 1);
      assert.equal(applied.failed[0].documentId, tamperedId);
      assert.match(applied.failed[0].error, /tampered|decryp/);

      const bankBlob = (await doc()('banks', bankId))?.access_token as string;
      const hookBlob = (await doc()('webhookSubscriptions', hookId))?.signingSecretEncrypted as string;
      const connBlob = (await doc()('integrationConnections', connId))?.credentialsEncrypted as string;
      assert.equal(bankBlob.startsWith('enc:v3:'), true, 'the legacy bank token moved to the current version');
      assert.equal(hookBlob.startsWith('enc:v3:'), true, 'the v2 webhook secret moved to the current version');
      assert.equal(connBlob.startsWith('enc:v3:'), true);
      assert.equal(SecurityService.decryptSensitiveField(bankBlob), tokenBank);
      assert.equal(SecurityService.decryptSensitiveField(hookBlob), tokenHook);
      assert.equal(SecurityService.decryptSensitiveField(connBlob), tokenConn);
      assert.equal((await doc()('webhookSubscriptions', tamperedId))?.signingSecretEncrypted, 'enc:aabbccdd:aabbccdd:aabbccdd',
        'a blob that cannot be decrypted is left untouched for the operator');

      const reportText = JSON.stringify(applied);
      for (const secret of [tokenBank, tokenHook, tokenConn, LONG_SECRET, LONG_SECRET_V3]) {
        assert.equal(reportText.includes(secret), false, 'the report must not carry plaintext or key material');
      }

      const again = await reencryptEncryptedFields(db, { dryRun: false, targets });
      assert.equal(again.reencrypted, 0, 'the job is idempotent: nothing left to migrate');
      assert.equal(again.skippedCurrent, 3);
      assert.equal(again.failed.length, 1);
    } finally {
      restoreKeyEnv(keyEnv);
    }
  });
});
