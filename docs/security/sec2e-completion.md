# SEC-2e / SEC-10 executor follow-up

AI #4, 4 December 2026, PR #1237. This is targeted local evidence, not a deployment certification.

`src/tests/security-sec2e-sec10-completion.test.ts` adds five passing memory-database tests:

- Owner A cannot mutate foreign tenant targets/children across the eight record-class scenarios; Beta's
  seeded rows, audit and outbox snapshots remain unchanged.
- Viewer writes and another uploader's attachment removal are refused; bookkeeper payroll is refused.
- Flo's destructive-command admission is refused, and admitted command definitions retain the shared
  executor's foreign-target checks. This does **not** exercise PostgreSQL overlay acceptance/replay.
- Processor-backed payout refusals make zero Stripe transfers.
- Password-only owners are refused at the high-risk/two-step enablement door; a verified owner passes
  the webhook-create case, and offline sample numbering remains usable without authentication.

The new attachment test exposed a real `linkedCollection`/`linkedId` same-workspace gap in `document.save`.
Existing foreign-workspace targets are now refused inside its transaction. Nonexistent staging references
retain the established behavior pinned by `document-link-912.test.ts`.

The existing exhaustive SEC-13(j) command authorization matrix passed locally (245 registered commands).
Its live PostgreSQL subtest and `security-sec2-cross-workspace.test.ts` were skipped by their existing
`LF_TEST_DATABASE_URL` guards; those results must not be described as live RLS verification. SEC-10's
owner default-on decision and all external tax/simulator checkpoints remain outstanding.


## Persisted HTTP follow-up (prepared after #1237; separate security batch)

`security-sec2e-postgres.test.ts` supplements—not replaces—the executor tests with
`createApp()`, ES256 JWTs and an isolated PostgreSQL database. Targeted result:
**NOT_REPRODUCED** for these fifteen valid-schema, foreign-object/parent attempts:
invoice update/delete, bill update/delete, payment apply in both parent directions,
payment void, bank-line match/pay, journal edit/delete, attachment save/remove,
task status and query reply. These are seven persisted record classes (tasks/queries
count together), not eight; sandbox admission has its own existing executor suite.

Every attempt requires a 403/404 ownership refusal, or precisely 409 plus
`LINK_TARGET_NOT_FOUND` for attachment linking. A validation error or arbitrary 500
cannot pass. Raw SQL before/after checks cover both workspaces, all seeded record
collections, chart accounts, audit, outbox, numbering and notifications. Authorized
owner task completion, query reply, invoice update and bill update succeed and are
independently reread; viewer/nonmember/anonymous task writes are refused unchanged.
This is supplemental coverage, not a permitted-operation matrix for every financial
command; existing SEC-2a–2d/SEC-3–5 suites retain their own positive controls.

The follow-up found **fixture defects, not a new production authorization bypass**:

- Tasks belong in `documents` with `kind: task`, creator and assignee—not a nonexistent
  `tasks` collection. The old memory fixture could get a not-found refusal simply
  because no real task had been seeded.
- Payment direction is `received`, not `inbound`. The invalid local payment fixture
  could refuse invoice allocation as the wrong document type before tenant checking.
- Query messages use `messages`, with asker and transaction identity, not `replies`.

Corrected those original fixtures and tightened their parent/child assertions to
ownership-specific statuses/codes. Preserved every attempted action and the no-write
snapshot assertions. Refreshed only 21 inventory `relatedTests` hints for the added
file; IDs, policies, fingerprints and manual-review provenance are unchanged.

Local checks on the final batch: seven tests passed with zero skips in each of USD,
JPY and KWD (five executor tests plus two live HTTP tests); 33 neighboring tests
passed with `LF_TEST_DATABASE_URL` enabled; `npm run test:rules` passed; root types,
zero-warning touched ESLint and whitespace checks passed. No hosted database,
production data, migration, financial implementation or authorization policy changed.

**Limits / independent audit needed:** review both test files' fixture realism,
status/code discrimination, SQL snapshots and allowed controls. This does not certify
all SEC-2 route/API-key/browser/Flo combinations, a deployment, external processor
acceptance or SEC-10 default-on. SEC-1/SEC-2 remain partial until their broader review
criteria are met. Security submission is held separately from generator PR #1283
on the fixed session branch until that PR is integrated by a maintainer.
