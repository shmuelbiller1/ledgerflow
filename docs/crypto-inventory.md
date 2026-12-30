# Cryptography inventory

Every place LedgerFlow signs, verifies, hashes, encrypts or compares a secret, the library and algorithm
used, who chooses it, and its post-quantum plan. Keep this file current: a new use of `crypto`/`jose`
adds a row here in the same PR. H-3 (30 Dec 2026) moved this file from `docs/security/crypto-inventory.md`.

**Rule (owner, 7 Dec):** be able to switch any algorithm in one place, with tests, without breaking old
records. Never adopt experimental cryptography, and never accept an algorithm a key does not declare.

## Runtime and libraries

| Component | Version / use | Post-quantum plan |
|---|---|---|
| Node.js runtime | Node 24 (`Dockerfile.dev` `node:24-alpine`, CI Node 24) | Ships OpenSSL 3.5+, including TLS hybrid group `X25519MLKEM768` and WebCrypto ML-KEM/ML-DSA. Keep Node 24+ on servers and dev. |
| `jose` | `^6.3.1` (same version MCP uses); JWT/JWK verification and test signing | WebCrypto `CryptoKey` API; ML-DSA-44/65/87 supported when the runtime offers it. Production sign-in/Plaid algorithms stay in the policy list until the provider publishes a PQ key. |
| `node:crypto` / WebCrypto | Random bytes, hashing, HMAC, AES-256-GCM, key helpers | Symmetric primitives are not quantum-broken at current sizes; PQ key generation is behind `cryptoPolicy.ts` with fallback. |
| TLS (Node `tls` via OpenSSL) | Outbound app TLS, Postgres, SMTP | OpenSSL 3.5+ defaults prefer `X25519MLKEM768`; explicit app TLS callers use `preferredTlsCurve()`, older runtimes keep today's defaults. |

## Public-key, signatures and key exchange

| Use | File | Library | Algorithm today | Chosen by | Post-quantum plan |
|---|---|---|---|---|---|
| Supabase sign-in tokens (people) | `src/server/auth/supabaseAuth.ts`, policy in `src/server/auth/signingPolicy.ts` | `jose` `createRemoteJWKSet` / `jwtVerify` | ES256, ES384, ES512, RS256, EdDSA (key must declare same `alg`) | Supabase | Add ML-DSA to `SIGNIN_TOKEN_ALGORITHMS` with a real-key test (`pq2-signin-algorithms.test.ts`) when Supabase offers it and publishes a compatible JWKS key. Never `none` or HMAC. |
| Plaid bank webhooks | `src/server/routes/plaidWebhookRoutes.ts` | `jose` `importJWK` / `jwtVerify` | ES256 only (Plaid's published key) | Plaid | Plaid announces; change header check and `jwtVerify` list together, with a real-key test. |
| App signing-key helper preference | `src/areas/platform/server/cryptoPolicy.ts` (`generateSigningKeyPair`) | Node `crypto.subtle` + `jose` in tests | ML-DSA-65 when WebCrypto offers it; ES256 (P-256) fallback | Runtime capability | Already prefers PQ; no production caller issues app signing keys yet. Add a policy test before using it for a real credential. |
| HMAC signatures, API/webhook secrets | `src/server/auth/assistantToken.ts`, `agentGrant.ts`, `agentSecrets.ts`, `src/lib/inviteManager.ts`, `src/server/services/recoveryCodeService.ts`, `src/server/events/webhookDeliveryService.ts`, `src/server/integrations/inboundWebhookGateway.ts`, `src/areas/email/domain/resendInboundSignature.ts`, `src/server/services/accountArchiveService.ts`, `workspaceRestoreService.ts`, `platformGrantPreview.ts` | Node `crypto.createHmac` + `timingSafeEqual` | HMAC-SHA256 (symmetric), constant-time compare | App / provider shared secret | No quantum break at current key sizes; keep HMAC-SHA256. Any provider change to ML-DSA signatures gets a new verification row and test. |
| Outgoing webhooks / provider webhook signatures | `src/server/events/webhookDeliveryService.ts`, `src/server/routes/stripeWebhookRoutes.ts` | Node HMAC; Stripe SDK | HMAC-SHA256; Stripe `constructEvent` | App / Stripe | Symmetric, no change expected; follow Stripe if it publishes a PQ signature scheme. |
| HTTPS to the app | Vercel edge/functions | Provider-managed TLS | Provider certificates; Vercel enables X25519MLKEM768 by default | Vercel | Automatic on renewal/edge rollout; no app key change. |
| HTTPS to Supabase APIs | Supabase client | Provider-managed TLS | Hybrid post-quantum key exchange for compatible clients | Supabase / Node OpenSSL | Node 24/OpenSSL 3.5+ is compatible; automatic. |
| Server → Postgres | `src/server/db/pg/poolConfig.ts` | `pg` + Node TLS | TLS 1.2+, certificate verified against `DATABASE_CA_CERT` (Supabase Root 2021 CA in prod/preview) | Supabase / Node | Postgres TLS key exchange follows Node/OpenSSL defaults (3.5+ prefers hybrid). Supabase rotates the CA → update `DATABASE_CA_CERT`. PQ-6 watches server support. |
| SMTP STARTTLS / TLS | `src/areas/platform/server/smtpClient.ts` | Node `tls.connect` | TLS 1.2+ with certificate verification; `preferredTlsCurve()` gives `X25519MLKEM768:X25519:P-256` on OpenSSL 3.5+, else Node default | App policy + mail server | Hybrid first with classic fallback on capable runtime; older runtime keeps today's choice. Track mail server and OpenSSL support. |
| Other outbound HTTPS (`safeFetch`, provider APIs) | `src/server/utils/safeFetch.ts`, provider clients | Node `https`/`fetch` | TLS with Node default groups; host pinning where configured | Node / provider | Inherits OpenSSL 3.5+ hybrid preference; no separate key pair. |

## Symmetric, hashing and at-rest encryption

| Use | File | Library | Algorithm | Post-quantum plan |
|---|---|---|---|---|
| Sensitive fields at rest | `src/services/securityService.ts`, `src/services/encryptionKeyring.ts` | Node `crypto.createCipheriv/Decipheriv` | AES-256-GCM, random 12-byte IV, auth tag, versioned keyring, cipher named since PQ-5 (`enc:vN:aes256gcm:`). Legacy shapes still decrypt; unknown cipher and tampered blobs refused; re-encryption job rewrites unnamed blobs. | Symmetric 256-bit key not broken by quantum computers; keep. A future cipher sits beside AES by name without breaking old records. No key rotation in H-3. |
| Field/crypto policy helper | `src/areas/platform/server/cryptoPolicy.ts` | Node `crypto.subtle` (WebCrypto) | ML-DSA-65 key generation when offered, ES256 fallback; JWK export/import round-trip; TLS curve probe | PQ preferred, old key type retained; tests in `src/tests/h3-post-quantum-readiness.test.ts`. |
| Flo's assistant token | `src/server/auth/assistantToken.ts` | Node `crypto.createHmac` | HMAC-SHA256, constant-time compare | No change. |
| Agent grants / secrets | `src/server/auth/agentGrant.ts`, `src/server/auth/agentSecrets.ts` | Node `crypto.createHmac` | HMAC-SHA256, constant-time compare | No change. |
| Invitations | `src/lib/inviteManager.ts` | Node `crypto.createHmac` | HMAC-SHA256 (`INVITE_SECRET`), constant-time compare | No change. |
| Recovery codes | `src/server/services/recoveryCodeService.ts` | Node `crypto.createHmac` | HMAC-SHA256, constant-time compare | No change. |
| API keys | `src/server/commands/apiKeys.ts`, `src/server/auth/apiAuthenticate.ts` | Node `crypto` | 32 random bytes, stored as SHA-256, constant-time compare | No change. |
| Outgoing webhooks | `src/server/events/webhookDeliveryService.ts` | Node `crypto.createHmac` | HMAC-SHA256 signature, random 24-byte secrets | No change. |
| Incoming integration webhooks | `src/server/integrations/inboundWebhookGateway.ts` | Node `crypto.createHmac`, SHA-256, `timingSafeEqual` | HMAC-SHA256 / SHA-256, constant-time compare | No change. |
| Resend inbound email webhook | `src/areas/email/domain/resendInboundSignature.ts` | Node `crypto.createHmac` | HMAC-SHA256, constant-time compare | No change. |
| Cron and system jobs, email webhooks | `src/server/routes/cronRoutes.ts`, `src/server/auth/systemJobAuth.ts`, `src/server/routes/emailRoutes.ts` | Node `crypto` | Shared secret, constant-time compare | No change. |
| Audit chain | `src/server/services/auditLogService.ts` | Node `crypto.createHash` | SHA-256 hash chain | No change; a future PQ audit signature is a separate design. |
| Backup/archive integrity | `src/server/services/accountArchiveService.ts`, `workspaceRestoreService.ts`, `platformGrantPreview.ts` | Node `crypto` | SHA-256 + HMAC-SHA256, constant-time compare | No change. |
| Idempotency and request fingerprints | `src/server/utils/idempotency.ts`, `commandExecutor.ts` | Node `crypto.createHash` | SHA-256 | No change. |
| Cache and dedupe keys | assistantReadCache, balanceSnapshots, importer links, etc. | Node `crypto.createHash` | SHA-256 (not security) | No change. |

## Not cryptography, but listed so nobody mistakes it for it

| Use | File | Note |
|---|---|---|
| Fallback member id from an email | `src/server/commands/workspaceApi.ts` (`workspace.addmember`) | MD5 of the email builds an id for a person with no account yet. Not a secret; an identity-design gap: PQ-4 replaces it with a pending invitation. |

## Provider watch (PQ-6, monthly)

Supabase (JWT signing algorithms, Postgres TLS key exchange), Plaid (webhook signing), Stripe (webhook signing),
Vercel (certificates), plus mail/SMTP and Node/OpenSSL runtime versions. When one offers ML-DSA / ML-KEM or
announces a date, note it in `docs/FOR_YOU.md`.

### Check log

**8 Dec 2026** (AI #1, public sources only):
- **Supabase:** no post-quantum JWT signing yet; ES384/ES512 come first, ML-DSA is the stated next step (sizes still being tested). Projects on asymmetric keys (ours: ES256, PQ-2/PQ-3) are on the upgrade path; HS256 is not, which is why PQ-3 removes it. Hybrid ML-KEM on Supabase HTTPS for compatible clients. Source: supabase.com/blog/post-quantum-cryptography-and-your-supabase-project. Action: none until ES384/ES512 ship; then add them to `SIGNIN_TOKEN_ALGORITHMS` (already listed) and nothing else changes.
- **Vercel:** X25519MLKEM768 hybrid key exchange on by default since 7 Nov 2025; no publicly trusted post-quantum certificates yet (expected 2027, rolled out automatically); certificates moving to ECDSA P-384 on renewal. Source: vercel.com/blog/vercels-response-to-the-nsa-guidance-on-post-quantum-cryptography. Action: none.
- **Plaid:** no public announcement found on post-quantum webhook signing. Action: recheck next month against Plaid's webhook-verification docs.
- **Stripe:** not checked this round (no change expected; webhook signing is HMAC-SHA256, which is not broken by quantum computers at its key size).
- Next check: early January 2027.

**30 Dec 2026 (H-3, AI #3):**
- Runtime: Node 24.22.1 ships OpenSSL 3.5.9; WebCrypto offers ML-DSA-65 / ML-KEM-768 (Node marks the WebCrypto API experimental, so no production credential uses them yet). `jose` is now `^6.3.1` and the lockfile has one copy.
- SMTP explicit TLS now prefers `X25519MLKEM768` with `X25519`/`P-256` fallback on OpenSSL 3.5+; older runtimes keep Node defaults. No Production setting, secret or key rotation changed.
- Handshake test in `src/tests/h3-post-quantum-readiness.test.ts` runs a TLS 1.3 PSK handshake with the server allowing only `X25519MLKEM768`; it skips only when the runtime OpenSSL is below 3.5. The system `openssl` CLI on the dev VM is 3.0.13 and is not the runtime under test.
