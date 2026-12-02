# Field-encryption key rotation (SEC-0d)

How LedgerFlow separates the field-encryption key from `SYSTEM_SALT`, how encrypted fields are
versioned (`enc:v<N>` keyring), and the exact rotation procedure — including the re-encryption
job — when a key needs changing.

## Background: what changed and why

Historically one secret did two unrelated jobs:

- **Forensic/audit salt** — `SYSTEM_SALT` HMACs entity state for integrity verification
  (`SecurityService.generateForensicHash`), stamps transactions, signs account archives and
  recovery-code hashes, and pseudonymises deleted people.
- **Field-encryption key** — the same `SYSTEM_SALT` (falling back to `ENCRYPTION_SECRET`) was
  SHA-256'd into the AES-256-GCM key that encrypts Plaid bank tokens, integration credential
  payloads, webhook signing secrets and personal Gemini keys.

That coupling meant rotating `SYSTEM_SALT` for audit hygiene silently made every stored
ciphertext undecryptable, and no blob recorded which key had encrypted it.

The keyring (`src/services/encryptionKeyring.ts`) splits the purposes:

| Version | Blob shape | Key source | Notes |
| --- | --- | --- | --- |
| 1 (legacy) | `enc:<iv>:<tag>:<payload>` | `sha256(SYSTEM_SALT)`, else `sha256(ENCRYPTION_SECRET)` | decrypt-only once any versioned key exists |
| 2 | `enc:v2:<iv>:<tag>:<payload>` | `sha256(FIELD_ENCRYPTION_KEY)` | minimum 32 characters |
| N ≥ 3 | `enc:vN:<iv>:<tag>:<payload>` | `sha256(FIELD_ENCRYPTION_KEY_VN)` | versions must be contiguous (set V3 before V4) |

The **current version** is the highest configured one; new ciphertexts always use it. Decryption
never guesses for versioned blobs: the blob names its version, and an unconfigured version fails
closed with an error that names the version only. `SYSTEM_SALT` no longer touches encryption
once a versioned key is configured — rotating field keys does not move forensic hashes, and vice
versa.

Encrypted-field inventory (all writes go through `SecurityService.encryptSensitiveField`; a drift
test in `src/tests/security-sec0-keyring-rotation.test.ts` keeps this list and the call sites in
sync):

- `banks.access_token` — Plaid bank access tokens
- `integrationConnections.credentialsEncrypted` — integration credential vault payloads
- `webhookSubscriptions.signingSecretEncrypted` — webhook signing secrets
- `users.geminiApiKeyEncrypted` — personal Gemini API keys

## When to rotate

- **FIELD_ENCRYPTION_KEY suspected compromised** — adopt a new version immediately (below), then
  treat the old value as burned until every blob has migrated and the variable is removed.
- **Routine rotation** — adopt a new version on your own schedule; the job makes it cheap.
- **Never rotate SYSTEM_SALT casually** — it changes forensic hashes, recovery-code hashes and
  deletion pseudonyms, breaking verification of existing records. That is a separate, escalated
  procedure (not covered here); rotating field-encryption keys does not require touching it.

## Rotation procedure

1. **Generate and set the next version's variable** (32+ characters, e.g.
   `openssl rand -base64 36`):
   - current is unset → set `FIELD_ENCRYPTION_KEY` (becomes v2).
   - current is v2 → set `FIELD_ENCRYPTION_KEY_V3`. Keep the previous variable in place.
   - Deploy the environment change. New writes now use the new version immediately; old blobs
     stay readable via the ring.
2. **Dry-run the re-encryption job** (writes nothing):
   ```bash
   DATABASE_URL="postgresql://..." npx tsx scripts/reencrypt-fields.ts
   ```
   Check the report: `stale` fields to migrate, `skippedCurrent` already fine, `failed` blobs
   that could not be decrypted (each is left untouched and identified by collection + id).
3. **Apply:**
   ```bash
   DATABASE_URL="postgresql://..." npx tsx scripts/reencrypt-fields.ts --apply
   ```
   Re-run until `stale: 0` (the job is idempotent). Exit code 1 means failures remain — resolve
   them (e.g. fix/rotate the affected integration manually, delete the stale row) before
   retiring any key variable.
4. **Retire the old variable** only after a clean report (`stale: 0`, `failed: 0`) on a run
   where the old version is no longer the minimum present: remove
   `FIELD_ENCRYPTION_KEY(_VN)` from the environment and deploy. Blobs encrypted under retired
   versions should no longer exist; if one surfaces later, decryption fails with
   `uses key version vN, which is not configured` — restore the variable temporarily and repeat
   the job.
5. **Verify:** exercise one Plaid connection, one integration connection, one webhook delivery
   and one Gemini-key save/read. No plaintext ever appears in reports or logs.

## Rolling back

- Before retiring anything: deleting the *new* variable and redeploying is safe — new writes
  return to the previous version and old blobs were never modified by a dry-run.
- After a failed `--apply`: failed blobs are untouched by definition; successfully migrated
  blobs stay readable as long as the version that encrypted them remains configured.

## If decryption errors appear at runtime

`Decryption failed: tampered ciphertext or invalid key` — the blob was modified or the key that
encrypted it is gone. Do not regenerate keys to "fix" it; restore the correct variable (check the
error's version hint), re-run the job's dry-run, and treat any blob that still fails as a
corruption incident (see `docs/runbooks/incident.md`).

## Tests

`src/tests/security-sec0-keyring-rotation.test.ts` pins the legacy shape, the salt split,
version discovery, fail-closed behaviour, the job's dry-run/apply/idempotence/failure reporting,
and the call-site drift net.
