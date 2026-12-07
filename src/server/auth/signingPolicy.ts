/**
 * PQ-2 (docs/security/crypto-inventory.md): the one list of public-key algorithms a person's sign-in token may be
 * signed with. Supabase chooses the algorithm and publishes its keys (JWKS); we accept only these, and only when
 * the published key itself declares the same algorithm (jose matches a token to a key by `kid` and `alg`).
 *
 * To follow Supabase to a new algorithm (ES384/ES512 now; ML-DSA when it is offered and jose supports it), add it
 * here with a test that signs with a real key of that kind. Never add `none`, and never an HMAC algorithm: the
 * legacy shared secret (HS256) is a separate, explicit path (PQ-3).
 */
export const SIGNIN_TOKEN_ALGORITHMS: readonly string[] = Object.freeze(['ES256', 'ES384', 'ES512', 'RS256', 'EdDSA']);
