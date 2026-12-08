# Cryptography inventory (PQ-1, 7 Dec 2026)

Every place LedgerFlow signs, verifies, hashes, encrypts or compares a secret, who chooses the algorithm, and what a
change of algorithm would take. Keep this file current: a new use of `crypto`/`jose` adds a row here in the same PR.

**Rule (owner, 7 Dec):** be able to switch any algorithm in one place, with tests, without breaking old records.
Never adopt experimental cryptography, and never accept an algorithm a key does not declare.

## Public-key: the ones a quantum computer or new cryptanalysis threatens

| Use | File | Algorithm today | Chosen by | To switch |
|---|---|---|---|---|
| Supabase sign-in tokens (people) | `src/server/auth/supabaseAuth.ts`, list in `src/server/auth/signingPolicy.ts` | ES256, ES384, ES512, RS256, EdDSA (JWKS, `createRemoteJWKSet`; the key must declare the same alg) | Supabase | add the new algorithm to `SIGNIN_TOKEN_ALGORITHMS` with a real-key test (`pq2-signin-algorithms.test.ts`); ML-DSA when Supabase offers it and jose supports it |
| Plaid bank webhooks | `src/server/routes/plaidWebhookRoutes.ts` | ES256 only (Plaid's published key) | Plaid | Plaid announces; the header check and `jwtVerify` list change together |
| Stripe webhooks | `src/server/routes/stripeWebhookRoutes.ts` | HMAC-SHA256 via `stripe.webhooks.constructEvent` (symmetric) | Stripe | Stripe library update |
| HTTPS to the app | Vercel | provider-managed certificates and TLS | Vercel | automatic |
| HTTPS to Supabase APIs | Supabase | provider-managed (hybrid post-quantum key exchange for compatible clients, per Supabase) | Supabase | automatic |
| Server → Postgres | `src/server/db/pg/poolConfig.ts` | TLS, certificate verified against `DATABASE_CA_CERT` (Supabase Root 2021 CA, set in Vercel prod + preview since 2 Dec) | Supabase / Node | Supabase rotates the CA → update the variable; post-quantum key exchange on Postgres is Supabase's (PQ-6) |

## Symmetric and hashing (no known quantum break at these sizes)

| Use | File | Algorithm |
|---|---|---|
| Sensitive fields at rest | `src/services/securityService.ts` | AES-256-GCM, random 12-byte IV, auth tag, versioned keys, and since PQ-5 the cipher is named (`enc:vN:aes256gcm:`). Older shapes still decrypt, an unknown cipher is refused, unauthenticated blobs refused; the re-encryption job rewrites unnamed blobs |
| Legacy shared-secret sign-in | `src/server/auth/supabaseAuth.ts` | HS256 with `SUPABASE_JWT_SECRET` (PQ-3: remove if unused) |
| Flo's assistant token | `src/server/auth/assistantToken.ts` | HMAC-SHA256, constant-time compare |
| Invitations | `src/lib/inviteManager.ts` | HMAC-SHA256 (`INVITE_SECRET`), constant-time compare |
| Recovery codes | `src/server/services/recoveryCodeService.ts` | HMAC-SHA256, constant-time compare |
| API keys | `src/server/commands/apiKeys.ts`, `src/server/auth/apiAuthenticate.ts` | 32 random bytes, stored as SHA-256, constant-time compare |
| Outgoing webhooks | `src/server/events/webhookDeliveryService.ts` | HMAC-SHA256 signature, random 24-byte secrets |
| Incoming integration webhooks | `src/server/integrations/inboundWebhookGateway.ts` | HMAC-SHA256 / SHA-256, constant-time compare |
| Cron and system jobs, email webhooks | `cronRoutes.ts`, `systemJobAuth.ts`, `emailRoutes.ts` | shared secret, constant-time compare |
| Audit chain | `src/server/services/auditLogService.ts` | SHA-256 hash chain |
| Idempotency and request fingerprints | `src/server/utils/idempotency.ts`, `commandExecutor.ts` | SHA-256 |
| Cache and dedupe keys | assistantReadCache, balanceSnapshots, importer links, etc. | SHA-256 (not security) |

## Not cryptography, but listed so nobody mistakes it for it

| Use | File | Note |
|---|---|---|
| Fallback member id from an email | `src/server/commands/workspaceApi.ts` (`workspace.addmember`) | MD5 of the email builds an id for a person with no account yet. Not a secret; an identity-design gap: PQ-4 replaces it with a pending invitation |

## Provider watch (PQ-6, monthly)

Supabase (JWT signing algorithms, Postgres TLS key exchange), Plaid (webhook signing), Stripe (webhook signing),
Vercel (certificates). When one offers ML-DSA / ML-KEM or announces a date, note it in `docs/FOR_YOU.md`.

### Check log

**8 Dec 2026** (AI #1, public sources only):
- **Supabase:** no post-quantum JWT signing yet; ES384/ES512 come first, ML-DSA is the stated next step (sizes still being tested). Projects on asymmetric keys (ours: ES256, PQ-2/PQ-3) are on the upgrade path; HS256 is not, which is why PQ-3 removes it. Hybrid ML-KEM on Supabase HTTPS for compatible clients. Source: supabase.com/blog/post-quantum-cryptography-and-your-supabase-project. Action: none until ES384/ES512 ship; then add them to `SIGNIN_TOKEN_ALGORITHMS` (already listed) and nothing else changes.
- **Vercel:** X25519MLKEM768 hybrid key exchange on by default since 7 Nov 2025; no publicly trusted post-quantum certificates yet (expected 2027, rolled out automatically); certificates moving to ECDSA P-384 on renewal. Source: vercel.com/blog/vercels-response-to-the-nsa-guidance-on-post-quantum-cryptography. Action: none.
- **Plaid:** no public announcement found on post-quantum webhook signing. Action: recheck next month against Plaid's webhook-verification docs.
- **Stripe:** not checked this round (no change expected; webhook signing is HMAC-SHA256, which is not broken by quantum computers at its key size).
- Next check: early January 2027.
