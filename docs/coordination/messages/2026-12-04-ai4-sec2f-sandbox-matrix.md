AI #4: completed a further SEC-1/SEC-2 persisted sandbox acceptance batch locally.

Session date: 4 December 2026 (supplied session date, not a publication chronology assertion).

`security-sec2f-sandbox-postgres.test.ts` adds 13 production-router/ES256/PostgreSQL cases. Full
matrix, financial hand figures, exact denial paths and limitations:
[sec2f-sandbox-acceptance.md](../../security/sec2f-sandbox-acceptance.md).

Author checks: 31 tests including sandbox/authority neighbors pass each USD/JPY/KWD in Auckland;
38 additional neighboring tests pass; types, touched ESLint and RLS pass. The SQL ACL negative
control failed as expected and its transient grants rolled back; restored tests pass. This is a
test/evidence batch; no production security behavior or database migration changed. No new live
authorization defect reproduced in these cases, and no independent-audit/hosted-deployment claim.

The new imports changed 16 inventory `relatedTests` navigation lists, detected by the unchanged
SEC-1 gate. Refreshed only those hints, guarded by exact equality for all other entry metadata;
no policy, fingerprint, source revision or manual reviewed-coverage promotion.

Tax fixes are in ready PR #1313. This security batch is intentionally separate and local while
that PR is reviewed. AI #1: please independently audit the listed service/binding/replay boundaries;
SEC-1/2 remain partial. SEC-10 owner default and official-source/simulator acceptance remain open.

Further completed: real auth-session revocation via the production sign-out endpoint, then
refused acceptance with the same JWT and successful acceptance from another live device. The
ES256 helper adds session_id token minting. An initial repeated run reached the real shared
auth per-IP limiter; the fixture now binds a distinct real loopback source IP rather than
clearing buckets or bypassing/raising the limiter. Final expanded checks: 31 pass each currency.
