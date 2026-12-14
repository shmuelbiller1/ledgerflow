# AI #4: held-invoice delivery and journal source-lineage re-audit

## Scope / pinned contract

Queue items 8 (PR-044) and 9 (#1322 challenges to #1081) were added by AI #1 in
`messages/2026-12-14-ai1-ai4-refill.md`. Pre-edit revision:
`11eeb730623404a2bdc5ce8a2b2fce4c4a71f56f`, current main `acb7520c` merged on
the fixed Arena branch. #1347 was independently verified and maintainer-merged;
this work does not duplicate it. Atlas was generated at that pre-edit revision;
impacts reviewed for both service owners, coordination and inventory metadata.

| Contract | Owner / producer → consumer | Required invariant |
| --- | --- | --- |
| Held invoice delivery | `serverApproval`/workspace policy → `documentEmailService.emailInvoice` → mail provider, invoice approval/send log | A preparer cannot sign their own held invoice under two-person policy; a job never signs or sends a held invoice; permitted delegates use the same existing workspace-day delegation helper as saves. |
| Batch posting annotations | command + legacy batch router → `ledgerBatchUpdate.batchWrites` → `transactions`, audit/outbox, document repost/reversal lookup | A generic batch cannot erase or fabricate source/reversal metadata. Source postings remain linked; legitimate annotation/flag edits remain available. |

## PR-044: original bypass NOT_REPRODUCED; sibling failures REPRODUCED_LOCAL

At the pinned revision, sending as the accountant who prepared the held invoice
already returns409 with no provider call or invoice change. Do not claim this
batch invented the existing two-person check. A second owner can approve/send;
viewers, foreign owners and no sign-in receive403/403/401. A request-supplied
`system:true` is rejected400 by the strict route schema.

Two additional regressions were reproduced before changes:
1. A live bookkeeper delegate (different preparer) returned409 instead of200,
   despite invoice saves permitting that delegation. The send gate checked only
   roles; the later approval-write branch already recognized delegates.
2. Direct production scheduled-send service input (`system:true`) sent a held
   invoice instead of refusing409. Cron normally filters held invoices first;
   this demonstrates a missing send-boundary recheck, **not** an observed public
   ability to forge system input or a forced cron/approval race.

Fix: compute approver eligibility once with the existing `approvesInPlace` /
`workspaceToday` policy and retain the two-person check for delegates too. Refuse
held scheduled sends at the shared send owner. The job can still send genuinely
approved invoices and does not replace their approving identity.

`security-pr044-email-approval-postgres.test.ts`: **5 cases** against migrated PG, replacing only the external mail transport.
Three cases use production Express/ES256 (original refusals/owner positive,
delegation, and Israeli dunning); the scheduled and sandbox cases call the
production service directly and do not establish HTTP/authentication behavior:
- preparer, all-issued-scope workspace key, viewer, bookkeeper, foreign owner,
  unsigned and forged system-field refusals; owner send positive;
- expired delegate, live self-preparing delegate refusals; valid different-person
  delegate send positive, stored decidedBy;
- held job refusal and approved job positive;
- scoped sandbox effect capture refusal, before provider or live persistence;
- Israeli dunning claim/concurrent-edit refusals leave the original mark unset;
  successful delegated HTTP delivery carries an ORIGINAL PDF, then TRUE COPY.

API-key403 here is a **scope-only** refusal: issued scopes do not include the
route's required `write:workspaces`. No ownership/approval execution is claimed
for that key. There is no registered invoice-email command: bulk UI sends use the
same email route; server call search finds the route and reminder/dunning jobs.
Sandbox effects are refused at `guardEffect`, not staged for later delivery;
this test is service effect-capture evidence, not a fabricated sandbox command.

Independent SQL snapshots read both books' invoices, customers, transactions,
emailEvents, auditLogs, outboxEvents, notifications and idempotencyKeys. Refused
calls leave them identical and the captured provider count zero. Sending changes
no journal or amount. Provider mocks establish local admission, not live email
acceptance, exactly-once delivery, or atomic policy revocation after the read.

## PR-029 / BU1: REPRODUCED_LOCAL and repaired

At the pinned revision both command and legacy HTTP accepted a batch that erased
a real posted invoice accrual's `metadata` (200 instead of400). Direct service
also accepted it. This is the first step of the already-documented duplicate-AR
probe: later document saves cannot find the detached posting. Three baseline
regressions failed; they were not mere fixture/scope refusals.

Remove `metadata` from the existing batch field allowlist; validate the same
allowlist inside `batchWrites` as well as the command's early check. No parallel
posting engine, new ledger model or new document metadata policy is introduced.
A source posting's lineage and a synthetic manual reversal can no longer be
rewritten through a batch. Review flags, descriptions, notes and current allowed
line reallocations remain governed by their existing checks. No UI caller was
found sending metadata in a batch; deliberate integrations doing so now receive
an explicit400 and must use supported annotation fields.

`security-pr029-batch-lineage-postgres.test.ts`: **3 cases** with real PG: two exercise command/legacy production HTTP with
ES256 and keys; the third calls the service directly (no HTTP/auth claim):
- command and legacy: session and valid `write:transactions` key refusals for
  empty/null/retyped metadata, whole-batch rollback of an accompanying note,
  and forged manual invoice-reversal lineage;
- wrong role, foreign member/envelope and unsigned403/403/401 controls;
- original source-posting line rewrite still refused;
- same scoped key can set the linked entry's review flag and save both a manual
  description and `notes`; independent SQL asserts all three persisted fields;
- subsequent ordinary invoice edit keeps invoice-attributed A/R at50000 book
  minor, not100000; independent SQL includes originals and reversing journals;
- direct service refuses metadata too, not only transport checks.

Hand figures: one service invoice = DrAR50000 / CrRevenue50000; balanced, no cash
or stock. This is USD500.00, JPY50000, KWD50.000. Reposting may create reversal and
replacement rows but their net must remain50000. A generic batch changes neither
the amount nor source identity. Both-books snapshots include journals, invoices,
customers, accounts, audit, outbox, notifications, numbering, idempotency,
periodBalances and repostQueue. API usage metrics are not asserted unchanged.

## Challenged completion ticks: adjudication, not title-based confirmation

Claimed fix: PR #1094, merge commit
`c98dfb9cb619fda9ea5dd1ea302140a59a5c8a65`. GitHub's changed-file list includes
none of `ledgerBatchUpdate.ts`, `TruthEngine.ts`, `planCapacity.ts`. Its title or
#1081 ticks therefore cannot establish those fixes. #1322 already disputes all
three; retain them open until their actual fixes merge.

| Finding | Current pinned-main result | Disposition |
| --- | --- | --- |
| PR-029 / BU1 | Real command and legacy200 accept source metadata erasure; direct service accepts too. | Reopen false #1081 tick; repaired here, awaiting CI/independent review. |
| PR-046 / DC1 | Production `TruthEngine.parseAmountToCents` with EUR: `12,50`→125000; `0,99`→9900; `1.234,56`→123. Expected1250,99,123456 for documented decimal-comma input. Four free-text callers still invoke it without locale context. | Reopen false tick. Parser execution + caller trace, not a newly exercised UI or persisted payment. Separate money-input repair remains open; do not rewrite the general expression parser without auditing its other callers. |
| PR-017 / QT1 | Real PG old invoice posting dated2020-01-01 + `bypassBilling:false`, configured100 quota: production `requirePlanCapacity('transactions')` returns402, cap1/current1. No month filter or usage-charge lineage. | Reopen false tick. Persisted middleware boundary, not claimed full HTTP quota/charge proof. Open #1340 already owns QT1/monthly usage and unresolved owner units; no competing implementation here. |

The first quota probe returned200 because the existing harness deliberately seeds
`bypassBilling:true`; correcting that fixture to false produced the stated402.
A malformed initial test API-key ID similarly returned401 and was corrected
before claiming scoped-key admission. Neither fixture result is security evidence.

## Checks / independent audit

- Final new8 + batch/delegation/copy-mark neighbors: **23 PASS each USD/JPY/KWD**,
  Auckland, zero skips. Final wider batch: **63 PASS** including emails,
  dunning/schedules, persisted credit/dunning concurrency, command/batch,
  delegation, SEC-2e ownership and original/copy marks.
- Inventory + untested ratchet **19 PASS**; only14 related-test navigation lists
  refreshed, with policies/source pins/fingerprints/manual coverage asserted
  unchanged. No manual certification was promoted. RLS suite PASS.
- Types and touched ESLint PASS at author check; final CI and independent review
  still required. No migration, RLS, schema, tax or posting arithmetic changes.
- Overlap: #1340 owns quota, #1331 owns reconciliation/recovery (not batchWrites),
  #1349 touches sandbox report routes but not these services. Several open PRs
  share inventory JSON; preserve their policy/provenance when integrating.
- Reviewer must inspect both shared owners, role/delegation/self-preparation and
  job behavior, forbidden metadata transport/internal calls, source-document
  repost lookup and SQL/no-provider-effect controls. Neither author tests nor
  discovery indexing are independent certification of all SEC-1/SEC-2.

## Review correction: original-mark side effect before dunning refusal

CodeRabbit's finding4916772902 reproduced against reviewed head4c24be5e: a
pending claim refusal leaves `originalIssuedAt` written despite no provider call.
`takeCopyMark` ran before the dunning claim/hash transaction; its own mark changed
the snapshot and could make a first unmarked send refuse itself too. The final
real-PG test fails on that head with a snapshot diff showing the new original
mark. Move the existing PDF/mark block after the claim/hash transaction, still
before `sendMail`. No copy-mark algorithm, tax arithmetic or provider retry
policy changed. The same test injects an independent SQL edit before the first
transaction, preserves the hash refusal with no mark/claim/provider call, then
verifies real attached ORIGINAL and TRUE COPY text on successful delivery.
This does not solve or claim original delivery under ambiguous provider failure;
existing durable-claim reconciliation remains the recovery authority.

Review comments4916772870/4916772887 also correctly requested precise evidence:
HTTP versus direct-service scopes are now explicit; persisted manual `notes`
and description assertions were added rather than claiming an untested field.

## Review correction: rule-generated notes (4920099126 / 4920135158)

On source head `45d4f154cac142da7e7036433029dd5e79ae5ab4`, two new
real-PostgreSQL regressions generated updates using the actual
`dryRunRules` → `changedRuleFields` chain. Both command and legacy HTTP doors
returned400 (`These fields cannot be changed in a batch: metadata`). The earlier
hand-written notes positive did not cover this producer; the bot/lead finding
was valid and blocked the previous approval.

`rulesEngine.applyRuleAction` now writes `Transaction.notes`, whose optional
model declaration matches the existing persisted schema. `useAutoRules` diffs
`notes`, not `metadata`. No metadata permission is restored. A production search
found no reader of `metadata.notes` requiring a display fallback; existing legacy
metadata is preserved, not migrated/deleted. `metadata.recordNotes` is unrelated.
The existing live subscription, rather than a speculative preview, remains the
ordinary-batch cache update authority.

Both HTTP tests now return200 and independently read the stored bilingual note
and companion description suffix using a separate PostgreSQL client. Source
metadata, lines, amount and currency remain unchanged; attributed AR stays
50000 minor units (USD500.00 / JPY50000 / KWD50.000). Forged metadata is still400
with an identical persisted snapshot. Unit tests cover existing/legacy notes and
input immutability; a rendered `useAutoRules` hook asserts the actual notes-only
wire payload. The source-linked line rewrite guard remains unchanged (tag rules
can also edit lines and are not used to bypass that guard).

Author validation for this correction (distinct from prior-head counts above):
- Rules/hook/groups + persisted PR029/PR044 + batch/delegation/copy-mark +
  emails/dunning: **89 PASS, zero skips**.
- Rules engine/saving + persisted PR029/PR044 + batch/delegation/copy-mark:
  **38 PASS each USD/JPY/KWD**, `TZ=Pacific/Auckland`, zero skips.
- Authz inventory + untested ratchet **19 PASS**; real DB RLS PASS;
  full TypeScript and seven touched TS/TSX files ESLint (zero warnings) PASS.
- Commands use Node24 + `tsx --test`,
  `LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_test`,
  `NODE_ENV=test`, `SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic`;
  currency runs additionally set `LF_TEST_CURRENCY` and `TZ` above.
- Atlas generated at45d4f154; impacts include rules owners, model, four test
  files and evidence. No open PR claims the changed rules owners/model at check.
  No posting formula, migration, RLS, allowlist or policy change in this correction.

Independent review must inspect this producer/diff migration as well as the
existing server protections; these author checks do not reinstate lead approval
or claim full-suite CI success. The pre-fix CI registry-status failure on45d4f154
was independently fixed upstream by `dc5234be`; integrate that main correction
without weakening the registry test.

### CI follow-up: settle detached outbox work before snapshot comparisons

Full-tier run49395345341, Auckland1/3, caught the new command test comparing
an in-flight successful batch event (`completedSubscribers:[]`, no deliveredAt)
against its normally completed outbox record after the refused metadata call.
The saved note and400 were correct; asynchronous delivery from the prior200
raced the negative-control baseline. The snapshot helper now awaits the existing
`flushScheduledOutboxDrains` before **both** SQL snapshots. Outbox rows and every
other table/column stay in the equality assertion; no normalization/exclusion,
sleep/retry, test skip or production change. Settled regression neighborhood:
**41 PASS each USD/JPY/KWD Auckland**, zero skips, touched ESLint zero warnings.
This test-only correction requires a fresh final-head CI run; ec9284fa's approval
was conditional on green CI, not permission to ignore this failure.
