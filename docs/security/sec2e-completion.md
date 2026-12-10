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

## Expanded persisted batch — 4 December 2026

This section supersedes the earlier follow-up's scope/results; the earlier seven-test
result describes its original version, not the expanded suite. Generator #1283 is
merged; security remains a separate submission requiring independent review.

**Production defect reproduced and fixed:** an owner could update an existing local
invoice's `customerId` to a real customer in another workspace. The command returned
200 and persisted that foreign reference. `prepareLedgerBulkCommit` now reads each
nonempty customer/vendor reference on the merged document **inside the commit
transaction**, before ledger/audit writes, for invoices, bills, customer credits and
vendor credits. A real foreign party, or a real party without a workspace, yields
403. Missing legacy/staged party references retain their established behavior; this
is an ownership check, not a new requirement to create every party first. Deletes
remain available to remove invalid legacy documents. No route, scope, schema, RLS
policy or financial calculation was weakened, and no migration is required.

Expanded `security-sec2e-postgres.test.ts` evidence:

- Fifteen foreign command attempts for an owner session. The all-issued-scopes
  workspace key reaches ownership checks on twelve commands; `tasks.status`,
  `query.reply` and `document.remove` instead require the unissued
  `write:workspaces` scope and are explicitly asserted as scope-only denials.
  Legacy workspace-write key refusals are also scope evidence, not handler
  ownership evidence. Anonymous, read-only-key and viewer command denials remain. Viewer
  query replies remain intentionally permitted and are checked for persistence.
- Eleven legacy HTTP write paths receive foreign-target/role/scope probes, alongside
  permitted invoice/bill edits, bank notes, tasks/replies, attachment removal and
  draft journal edit/delete controls. Independent apps isolate API limiter state;
  the shared PDF limiter key resets only between independent test matrices, not in
  production and not to accept 429 as authorization evidence.
- Local children cannot acquire foreign customers/vendors, bank-match transactions
  or attachment parents. All four document families receive create/update party
  substitution attempts through command and legacy saves, with sessions and keys
  (**32 refusals**) and permitted local-reference updates. A prepared invoice save
  also fails when the stored customer moves workspaces before commit, even though
  the update payload does not include `customerId`.
- **300 authenticated SQL probes**: twelve record fixtures, five actors (owner,
  accountant, bookkeeper, viewer and the reverse-workspace owner), and five write
  paths (UPDATE/DELETE/INSERT/`lf_update`/`lf_delete`). Own-row SELECTs prove fixture
  visibility; foreign-row SELECTs must be empty. Only permission errors, narrowly
  specified hidden-update errors or verified no-op deletes pass. Before rolling
  back a successful no-op, the same transaction rereads **all** snapshot tables
  with the privileged test role to rule out uncommitted ledger/audit/outbox effects.
  Anonymous SQL/RPC checks supplement this matrix.
- Snapshots include both books, documents, chart, audit, outbox, numbering,
  notifications, allocation operations, payment allocations and idempotency keys.
- A real receipt of **15000 minor units**, application of **5000**, and void proves
  invoice/payment balances of **10000** before void, invoice paid balance **0**
  after void, individually balanced journals, cash **+15000** / receivables **−15000**
  before void and cash/receivable payment net **0** afterward.
  These are book minor units in USD/JPY/KWD, never assumed two-decimal amounts.

Local validation on the expanded version: **12 passed / 0 failed / 0 skipped in each
of USD, JPY and KWD**; **86 neighboring tests passed / 0 skipped** (posting, credits,
authority-at-commit, SEC-2, SEC-10 and SEC-13l); authorization inventory **13 passed**;
RLS SQL suite passed; root TypeScript and zero-warning touched ESLint passed.
TypeScript required a 3584 MiB heap after the default heap exhausted memory.
Only 46 discovery `relatedTests` hints were refreshed; manual reviewed-coverage,
source provenance, policies and fingerprints were not rewritten.

**Needs independent audit:** `prepareLedgerBulkCommit` party-reference reads and
all added test matrices, especially legacy/staged-reference compatibility, merged
updates, commit-time authority, no-op SQL behavior and financial positive controls.
Existing SEC-13l catalog tests cover effective local routine grants/search paths;
local plain PostgreSQL is not certification of hosted Supabase grants/deployment.
SEC-1/2 remain partial. SEC-10 owner default-on, official tax-source checkpoints
A-166/A-290/A-293/A-294 and E-33 external simulator acceptance remain blockers.

## CI follow-up and author self-audit

The Auckland full-tier run exposed a test-boundary race with detached outbox
delivery from a preceding permitted control. The follow-up explicitly drains those
successful deliveries before subsequent refusal baselines and after each test,
without removing any snapshot fields or weakening no-write assertions. A gated
real-subscriber regression raises the live suite to **13 tests**. Auckland combined
security/outbox/sandbox checks pass **30/30 in each USD/JPY/KWD**, three additional
live repeats pass **13/13**, and **51** neighboring checks pass. The separate KWD
stock-sequence race is fixed by merged #1292. See the [root-cause and author audit](../coordination/messages/2026-12-04-ai4-1289-ci-self-audit.md).
Independent review and final-head GitHub CI remain necessary.
