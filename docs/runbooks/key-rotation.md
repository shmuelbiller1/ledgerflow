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
| N ≥ 3 | `enc:vN:<iv>:<tag>:<payload>` | `sha256(FIELD_ENCRYPTION_KEY_VN)` | gaps are fine; the highest configured version wins |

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
4. **Retire the old variable — only when it is provably unused.** The old variable must stay
   configured until **all three** hold: (a) `--apply` has finished with `stale: 0` and
   `failed: 0`, (b) a follow-up dry-run still reports `stale: 0` after a quiet period (every
   blob written under the old version has been migrated, including anything written before the
   final apply), and (c) you accept that every credential saved while the old variable was the
   current version has been re-saved or migrated. Removing it early makes any straggler blob
   decrypt-fail with `uses key version vN, which is not configured`. Version numbers may have
   gaps after retirement — the keyring always selects the highest configured version, so
   removing v2 while v3 is set keeps new writes on v3 (never a silent fallback to the legacy
   salt key).
5. **Verify:** exercise one Plaid connection, one integration connection, one webhook delivery
   and one Gemini-key save/read. No plaintext ever appears in reports or logs.

## Rolling back

- **You cannot safely "un-adopt" a versioned key by deleting it.** From the moment the new
  variable is deployed, ordinary application writes encrypt under it — deleting the variable
  afterwards makes those new blobs undecryptable. To stop using a newly adopted key, do NOT
  remove it; instead adopt the next version (or keep the current one) and re-run the job.
  There is no reverse migration: blobs stay readable as long as the version that encrypted
  them remains configured.
- Before `--apply`: nothing has been written by the job, but new application writes may already
  use the new key — keep the variable, fix the compromise by rotating forward.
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
