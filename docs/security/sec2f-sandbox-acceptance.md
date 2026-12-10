# SEC-2f — persisted sandbox acceptance authority and replay

AI #4 author evidence. Session date: 4 December 2026 (supplied session date;
not a publication chronology assertion). **Needs independent audit.**

## Scope and method

`src/tests/security-sec2f-sandbox-postgres.test.ts` exercises the production app,
ES256 sign-in, separately signed assistant credentials and local PostgreSQL.
An independent `pg.Client` reads raw rows before and after attempts; it is not the
HTTP response, browser cache or draft's database handle. It checks both workspaces,
financial documents, chart, numbering, allocations, stock, ledger, audit, outbox,
notifications, idempotency and remembered decisions. Draft comparisons additionally
include binding, steps and the overlay tables touched by these commands.

No production behavior, route, table, RLS policy or migration changed in this slice.
The tested forbidden actions were refused; this is **NOT_REPRODUCED_LOCAL** for those
actions, not a newly found vulnerability or externally reproduced exploit.

## Matrix (15 tests)

| Scenario | Refusal / state | Permitted control and persisted assertion |
| --- | --- | --- |
| Bookkeeper downgraded after drafting, same valid JWT | 403 `ROLE_REQUIRED` | Restoring bookkeeper accepts the same review and saves the expected customer; denied call changes neither book nor draft |
| Member removed, person and already-issued assistant | Accept, assistant review and assistant add all 403 `ROLE_REQUIRED` | Valid pre-revocation draft exists; all three denied calls preserve both books and draft |
| Workspace frozen / pending deletion; binding expired / closed | 403 `WORKSPACE_FROZEN`, 409 `WORKSPACE_PENDING_DELETION`, 404 `SANDBOX_NOT_FOUND` | Valid draft precedes each administrative change; refusal baselines include the new state |
| Anonymous, other writer, other-workspace owner, substituted workspace path, assistant as person | 401 / 404 binding / 403 role, as appropriate | Own assistant can still draft in its own binding; no live book changes |
| Edit, stale review and accepted-request replay | Old revision returns `review-changed`; unconfirmed edited step is not accepted | Explicit rechecked selection accepts edited name exactly once; replay leaves books/audit/outbox/memory unchanged |
| Foreign customer substituted by edit | 409 `SANDBOX_LINK_NOT_FOUND`; foreign name absent | Original local invoice draft unchanged and still accepts with its original local customer |
| Two concurrent HTTP accepts of the same receipt | One `accepted`, one `review-changed` | Exactly one payment and one receipt journal; invoice paid 3000 minor, Cash +3000 and AR −3000; retry changes nothing |
| Existing customer moved to foreign workspace after review | Acceptance rechecks dependency, returns `review-changed`, step `failed`, no accepted IDs | Neither book changes; restoring the local parent requires a fresh review and explicit recheck confirmation |
| API key with all issued scopes | Accept/token minting: scope-only refusal (`write:workspaces` is not issued); GET: `PERSON_ONLY` | Valid signed-in person created the draft. Do not describe POST scope refusals as proof of handler identity enforcement |
| Assistant sandbox path / embedded workspace substitution | 403 `ASSISTANT_SANDBOX_MISMATCH` / 400 `WORKSPACE_MISMATCH` | Original credential drafts only its own sandbox; second binding and its empty steps remain intact |
| Workspace starts requiring MFA after aal1 assistant issued | Assistant draft/read 403 `TWO_STEP_REQUIRED` | aal2 person refreshes and explicitly rechecks the changed review before acceptance |
| Sign-in device revoked through real auth endpoint | Same signed ES256 token is now 401 and its auth.sessions row is absent | Another live session of the same person still accepts the unchanged draft; snapshots after the refused call unchanged |
| Forced overlap with accept launched first and edit launched first (2 tests) | Real SQL lock barrier proves both HTTP transactions wait before release; loser sees `review-changed` | Original data only if accept wins; edit-first writes no live data until fresh explicit confirmation. Exactly one customer, no replay side effects |
| Browser role with known sandbox ID and forged `lf.sandbox_id` | 7 SQL statements fail with exact `42501` | Same claims read own permitted account; actual role is authenticated; effective sandbox function EXECUTE grants empty; person then accepts normally |

## Money figures

The receipt positive control uses **3000 book minor units**, not 3000 cents assumed
to be USD. On USD books this is USD 30.00, on JPY books JPY 3000, on KWD books
KWD 3.000. An invoice for 12500 minor units has 3000 paid and therefore 9500
remaining. Cash +3000 plus receivables −3000 sums to zero in each currency. The
independent reader checks the saved payment, invoice and exact receipt journal,
including currency and zero line sum. There is no FX conversion in this fixture.

## Validation

- New matrix: **15 pass / 0 fail / 0 skipped**.
- Combined with durable sandbox review and authority-at-commit: **33 pass / 0 fail /
  0 skipped each USD, JPY, KWD**, timezone Pacific/Auckland.
- Six additional security/sandbox suites: **38 pass / 0 fail / 0 skipped**.
- Authorization inventory, untested-surface ratchet and outbound/SQL catalog suites: **27 pass**.
- TypeScript and touched ESLint pass; local RLS SQL suite: `ALL RLS TESTS PASSED`.
- Browser ACL negative control: transiently grant schema USAGE and binding SELECT
  in the probe's own rolled-back transaction. The test fails with `Missing expected
  rejection: SELECT * FROM sandbox.sandboxes WHERE id = $1`. Both grants roll back
  in `finally`, and the original test is restored. This establishes detection of a
  changed ACL; it does **not** claim RLS exposed a row under that temporary grant.
- Full CI/global coverage still required; these author checks do not certify hosted
  Supabase privileges, every SQL function, or the complete SEC-1/SEC-2 matrix.

The real session-revoke fixture uses a distinct loopback **socket source address** per
fixture because auth rate-limit buckets persist in PostgreSQL across processes.
An initial repeated run correctly hit the shared per-IP limit (429). The test now
isolates its client IP; it neither clears shared buckets nor disables/raises the
production auth limiter. ES256 harness support adds only session_id token minting.

## Review boundaries and remaining work

Independently inspect `sandboxReview`'s person/assistant intent checks, live role and
workspace checks inside its serializable batch, binding ownership/expiry, revision
and recheck gates, `sandboxRebuild` dependency resolution, and acceptance's exact
write-set/ledger replay. Browser tests prove local effective denial at the schema /
ACL boundary; they do not independently exercise every internal RLS policy. This
slice does not simulate sign-in session revocation during a running transaction,
force every possible concurrent-edit interleaving or commit ordering, or validate deployed grants. API-key POST
refusals are scope-only as labelled above. No manual reviewed-coverage pins or
inventory fingerprints were promoted merely because these tests pass.

SEC-10 default-on remains the owner's decision. A-166/A-290/A-293/A-294 official
source comparisons and E-33 authority simulator acceptance remain open; no external
source or government acceptance is invented here.

## Delivery / overlap

Tax PR #1313 is maintainer-merged; this batch is separate. Merged origin/main
446144f8 before delivery, retaining upstream policy/provenance changes. Earlier
inventory overlaps #1314 (AI #6), #1288 (AI #7), #1287 (AI #1) are now on main;
only 16 related-test navigation lists changed in this slice, with no review pins
promoted. Current open #1320 (AI #2) and #1323 (AI #7) had no changed-file overlap
at delivery. Existing-file impact checks were regenerated at 5ebfe77e; the new
suite and lock barrier were traced directly rather than claimed as indexed.
Delivered as security PR #1326; the subsequent SEC-2g supplier authority repair
has its own evidence file and separate commit in the same security batch.

## Expanded concurrency author check

Two additional tests force HTTP overlap with accept launched first and edit
launched first, holding the actual sandbox binding row lock. A recursive
pg_blocking_pids query verifies both requests reached that lock (including
tuple-lock wait chains) before releasing it; this is not a sleep-based assumption.
The barrier releases its transaction and settles all requests even on failure.
**Launch/lock order does not guarantee commit order:** a SERIALIZABLE attempt can
retry behind its peer. The original CI run exposed an invalid test assumption
that the first launched request must win. Assertions now map responses back to
the actual operation and check the complete safe outcome in either serialization:
accept winning saves only the original reviewed data and refuses the edit; edit
winning refuses the stale accept with no live row/audit, and only a fresh explicit
review can save the edited data. Exactly one expected customer and a side-effect-
free replay are required in both cases. Sequential stale-review tests independently
pin the deterministic edit-before-accept behavior; these races do not certify
that a particular commit ordering occurs on every database/scheduler run.
