# H09 — closing list for #1470

Source: the #1470 tracker body as read on 26 December 2026. Each row matches the tracker as written
there: status comes from its checkbox (`[x]` done, `[~]` partly done, `[ ]` not done), and the PR
numbers and commits are the ones the tracker names. Evidence is the test, document or browser
journey named in the row; where the tracker names none, the row says "no linked proof".

This document does not close the tracker and does not tick any box in #1470.

## Release status

**Release is not certified.** 6 of 85 tracker items are open: 4 partly done (C01, D02, D13, E09) and
2 not done (H07, H09). 79 are done.

D02 is counted as partly done because its row text records a gap, although its checkbox is ticked
after #1770 fixed that gap.

Independent review is not recorded as one closing approval in the tracker. F04 names independent
review in its own row (fixed in #1527); no separate independent-review record is linked in #1470.

Gate and matrix pages on main: `docs/RELEASE_GATE.md`, `docs/FIRST_TESTERS_GATE.md`
(Status: NOT CERTIFIED) and `docs/AGENT_PROVIDER_MATRIX.md`. The older draft #1807 cited the same
pages.

## Items

### A · Confirm the baseline and coordinate ongoing work

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| A01 | Record current main, affected branches and owners. Coordinate #1466 and #1467 before touching shared files. | Done | #1476 (c404c49) | Document `docs/design/SBX-1-review-edit-baseline.md` |
| A02 | Run live-read, sandbox, editing, selection, rejection, replay, rollback and high-risk tests against a disposable database. Record executed and skipped counts. | Done | #1476 (c404c49) | Tracker records sandbox-review and Flo-quality tests on a fresh database, 22 Dec: 131 run, 131 passed, 0 skipped (files not named) |
| A03 | Reconcile #1371 against migration definitions and a working authenticated turn. Check #1345 with a health refresh and a genuine financial change. Avoid blindly replaying migrations. | Done | #1476 (c404c49) | no linked proof (tracker records checks on 16 Dec) |
| A04 | Capture a fictional-data browser baseline and document remaining gaps across desktop, mobile, English, Hebrew RTL and both themes. | Done | #1476 (c404c49) | Screenshots in `docs/design/SBX-1-baseline/`; gaps in the baseline document |

### B · Make review editable and Accept all trustworthy

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| B01 | Extend the current review page and shared safe review contract. Reuse the existing control family. | Done | #1476 (c404c49) | `sandboxReviewContract.ts` |
| B02 | Open the intended draft from Flo, sidebar and notifications. Verify scope after account changes and show pending counts. | Done | #1476 (c404c49), #1535 (b4a5343b0) | no linked proof |
| B03 | Show evidence, submitting app, company, date, currency, before and after, paid amount, liabilities and source freshness. | Done | #1476 (c404c49), #1535 (b4a5343b0) | no linked proof |
| B04 | Separate ready items, missing information, probable duplicates, separate confirmations and completed items. | Done | #1476 (c404c49) | `sandboxReviewPlan.ts` |
| B05 | Add a typed bill proposal editor using the existing sandbox PUT route. Preserve untouched fields, original suggestions and source identity. | Done | #1476 (c404c49) | `SandboxStepEditor.tsx` |
| B06 | Support cancel, reload, keyboard editing, error recovery and unsaved input. Disable approval during pending edits. | Done | #1476 (c404c49) | `sandbox-review-editor.test.tsx`; browser journey `e2e/sandbox-review-keyboard.spec.ts` |
| B07 | Rebuild the financial preview and affected dependencies on the server after edits. Require a fresh decision when effects change. | Done | #1476 (c404c49) | `sandboxRebuild.ts` |
| B08 | Wire up reorder with keyboard controls and dependency validation. Preserve existing drag-and-drop behavior. | Done | #1476 (c404c49) | no linked proof |
| B09 | Provide bulk edits of any dimension (location, project, department, vehicle, client job or whatever the workspace defines) and category with one revision and atomic validation. | Done | #1540 (54ab28976); first part #1476 (c404c49) | no linked proof |
| B10 | Share one server selection algorithm between displayed counts and acceptance. Show implicit prerequisites and test transitive exclusions. | Done | #1476 (c404c49) | no linked proof (tracker names a three-deep exclusion test, file not linked) |
| B11 | Distinguish all ready in the draft, selected records and all filter matches across pages. Display record counts separately from internal steps. | Done | #1540 (54ab28976); first part #1476 (c404c49) | no linked proof |
| B12 | Preserve human-only approval, separate high-risk confirmation, two-step verification, explicit rechecks and existing role restrictions. | Done | #1476 (c404c49) | no linked proof |
| B13 | Provide remove selected, reject remaining, safe undo or correction, and receipts with accepted and skipped reasons. | Done | #1476 (c404c49) | no linked proof |
| B14 | Prove the five-location fixture with a duplicate exclusion and one dimension correction. Accept five bills in one action for $720 payable and $0 paid. | Done | #1476 (c404c49) | Five-location test on real PostgreSQL and in the browser (file not linked) |
| B15 | Extend verified editors to invoice, expense, journal and matching workflows. Provide a safe fallback for unsupported commands. | Done | #1540 (54ab28976); first part #1476 (c404c49) | no linked proof |

### C · Share one permission and operation layer

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| C01 | Extract typed readers from Express dispatch with amount, evidence, refusal and policy parity. | Partly done | #1500 (6e9c530), #1587 (1c94fef5c) | no linked proof |
| C02 | Derive allowed operations from current command definitions, runtime role, grant, policy, plan and sandbox admission. Recheck every call. | Done | #1500 (6e9c530); rest #1587 (1c94fef5c) | no linked proof |
| C03 | Keep discovery, direct calls, batch calls, edits and replay consistent. Exclude prohibited operations from generated partner tools. | Done | #1500 (6e9c530); partner tools #1523 (33213c5d1) | `agent-operations-boundary.test.ts` |
| C04 | Label posted versus draft-inclusive figures with dates and scope. Verify record links in the current workspace. | Done | #1528 (42126c140) | no linked proof |
| C05 | Complete the #1029 field review across results, previews, documents, free text, filters, errors, links and caches using synthetic fixtures. | Done | #1530 (10ef1fece); dashboard address #1532 (042fad1b9) | no linked proof |
| C06 | Partition cached reads by effective access and revision. Recheck permissions on hits and invalidate on revocation. | Done | #1500 (6e9c530) | no linked proof |
| C07 | Validate the same question through Flo and a test client. Preserve older clients until parity and migration are proven. | Done | #1500 (6e9c530) | no linked proof |

### D · Collect evidence and run work in the background

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| D01 | Distinguish Vault evidence, sandbox proposals, live draft records, posted bills, payments and delivery effects. | Done | #1583 (06912ad53) | no linked proof |
| D02 | Introduce versioned source identity and provenance across Gmail, direct uploads and outside assistants. Support multiple documents per bill and multiple bills per document. | Partly done (box ticked) | #1504 (5301a6e07), #1559 (994764063), #1585 (c23ef2323); gap fixed in #1770 (dbefaf057) | no linked proof |
| D03 | Detect exact duplicates, probable matches, corrected documents and existing records. Keep similar bills on different dimension values distinct. | Done | #1504 (5301a6e07), #1545 (f8dd80cf8); fixed in #1567 (998991eb7) | no linked proof |
| D04 | Prevent a manual save and an automated proposal from posting the same source twice. Return the original receipt on retry. | Done | #1504 (5301a6e07), #1545 (f8dd80cf8); fixed in #1555 (bc82d026a) | no linked proof |
| D05 | Prepare bills from authorized Gmail Vault references. Retain existing manual staging and guest behavior. | Done | #1504 (5301a6e07), #1543 (267e7a699); fixed in #1586 (dd74e218b) | no linked proof |
| D06 | Separate mapping from live ingestion for existing integrations. Keep assistant input on the draft path. | Done | #1584 (26104a06b); fixed in #1748 (d5b2d6f37) | no linked proof (owner accepted the gap on 23 Dec; tracker names no test) |
| D07 | Preserve bank-feed identity, partial settlements and source cursors. Propose a match when a bank line relates to an existing bill. | Done | #1573 (51a7e9422), #1577 (dc808b4be), #1591 (4407ce1ad); fixed in #1615 (a9aa1dd7d) | `docs/PLAN.md` §20 (owner, 23 Dec); no linked test |
| D08 | Implement one reusable durable job runner using the F-24 design, workspace-scoped storage, access rules and additive migrations. | Done | #1504 (5301a6e07) | no linked proof |
| D09 | Persist run limits, checkpoints, item versions, idempotency keys, leases, bounded retries and exceptions. Make stale workers harmless. | Done | #1504 (5301a6e07), #1543 (267e7a699); fixed in #1583 (06912ad53) | no linked proof |
| D10 | Run independent work past uncertain items. Validate source content and keep provider calls outside database transactions. | Done | #1504 (5301a6e07) | no linked proof |
| D11 | Expose Run now, progress, pause, resume, stop, budget expiry and actionable failures. Test with the browser closed. | Done | #1504 (5301a6e07), #1557 (e2ac805e0); fixed in #1616 (f436e19a9) | no linked proof |
| D12 | Materialize candidates in a human-owned sandbox with fresh access. Handle expired drafts and occupied slots without losing work. | Done | #1586 (dd74e218b) | no linked proof |
| D13 | Schedule opt-in preparation with verified runtime cadence. Integrate recovery, outbox and redacted notifications. | Partly done | #1504 (5301a6e07), #1567 (998991eb7) | no linked proof |
| D14 | Reserve and settle actual model usage once. Separate external tool consumption, storage and Flo costs. Honor current entitlements. | Done | #1504 (5301a6e07), #1616 (f436e19a9); finished in #1802 (625008444) | no linked proof (owner question on showing our cost is in #1810) |
| D15 | Prove recovery after provider failure, concurrent workers, lost responses, revocation and exhausted quotas. | Done | #1504 (5301a6e07), #1545 (f8dd80cf8); fixed in #1616 (f436e19a9) | no linked proof |

### E · Connect outside assistants through one interface

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| E01 | Implement client registration and explicit, expiring per-workspace consent with source, field, purpose, operation and budget limits. | Done | #1523 (33213c5d1) | no linked proof |
| E02 | Validate OAuth identity, audience, scope, current membership and grant lifecycle. Keep developer, human and sandbox credentials separate. | Done | #1523 (33213c5d1) | no linked proof |
| E03 | Expose versioned HTTP capabilities, scoped reports, evidence submission, work requests, drafting, review links and status. | Done | #1523 (33213c5d1); rest #1587 (1c94fef5c) | no linked proof |
| E04 | Verify a partner can submit evidence using its own authorized sources without sharing mailbox credentials or reconnecting the source. | Done | #1523 (33213c5d1) | no linked proof |
| E05 | Provide a thin remote MCP adapter over the same services, with runtime discovery and version negotiation. | Done | #1523 (33213c5d1) | no linked proof |
| E06 | Publish filtered schemas, sample client, error contracts, retry behavior, pagination and compatibility fixtures. | Done | #1523 (33213c5d1) | Contract, fixtures and sample client in `sdk/` |
| E07 | Add connected-app settings with last access, usage, schedules, errors and immediate revocation. Block further access through caches and workers. | Done | #1523 (33213c5d1); rest #1587 (1c94fef5c) | no linked proof |
| E08 | Prove a real partner can submit and track work while approval, live posting and payment remain unavailable to its credentials. | Done | #1523 (33213c5d1); real-app proof 25 Dec | Document `docs/AGENT_PROVIDER_MATRIX.md` (Claude on the web, test books, 25 Dec) |
| E09 | Maintain a tested compatibility matrix for additional clients and connectors. Offer file import where integration is unavailable. | Partly done | #1523 (33213c5d1), #1587 (1c94fef5c); Claude tested 25 Dec | Document `docs/AGENT_PROVIDER_MATRIX.md` |
| E10 | Support accountant handoff with explicit review authority, separate projections and a single active decision claim. | Done | #1587 (1c94fef5c) | no linked proof |
| E11 | Let a connected app read the books in full, at the level the owner chose: reports with detail, entries, invoices, bills, customers, vendors and bank lines. Keep supplier tax numbers and full bank numbers hidden. | Done | #1595 (6ae21f11b) | Owner decision `docs/PLAN.md` §21; no linked test |
| E12 | Let a connected app prepare every action Flo can prepare, through the same admission list and checks, for a person to accept, change or drop. A few tools (read, search for an action, prepare, record, status) and not one per action. | Done | #1595 (6ae21f11b); #1605 (15a7dc547) | `docs/PLAN.md` §21, §22; no linked test |
| E13 | One page "Who did what" (the audit trail made easy): each connected agent has its own name and light background colour, people stay plain but can be filtered by name and role; filter by name, change and undo (one line or a whole run), and what waits or was refused. The sign-in page asks what to call the connection. Everyday screens show nothing extra. The server writes who, why, from what and who allowed it. | Done | #1597 (f3c1f767b) | Owner decision `docs/PLAN.md` §21; no linked test |
| E14 | Record alone inside the owner's limits, sharing the switch, limits and marks of §20 step 3; outside them the work becomes a draft. Off at the start. The owner said yes on 24 Dec; being built in #1625. | Done | #1625 (957f58c2b), #1645 (76c228208) | `docs/PLAN.md` §21; no linked test |
| E15 | A link from the outside app that opens exactly the prepared work, already checked, with one Accept button, also on a phone. One running draft for each connection, so a steady agent does not use up a person's three drafts. | Done | #1597 (f3c1f767b) | `docs/PLAN.md` §22; no linked test |
| E16 | Recording what the person approved on the outside app's screen, in two steps (prepare, then record that same work). LedgerFlow cannot see that press, so it is off at the start, has the limits of E14 and is marked "through (name of the connection)". | Done | #1625 (957f58c2b) | `docs/PLAN.md` §22; no linked test |
| E17 | Fewer interruptions: a waiting draft is checked again by itself when nothing about it changed; an agent asks its questions together, once, and an answer can become a rule; at most one notice a day, and only when something needs a person. | Done | #1605 (15a7dc547) | `docs/PLAN.md` §22; no linked test |
| E18 | Flo gets the same switch and the same limits as an outside app that records alone (E14): one list of allowed work, one set of limits, one piece of code for both. Off at the start, one switch for Flo in a set of books, with its own amounts. Today #1625 gives the switch to outside apps only, and Flo always waits for a person. After #1625. | Done | #1644 (cf3518609) | `docs/PLAN.md` §21, §22; no linked test |
| E19 | The owner chooses what an app, or Flo, may record by itself: one switch for each kind of work, changed any time, beside the kinds of work it may prepare (E12). Common work starts on when recording alone is turned on; new customers and vendors, new accounts in the chart and rules start off and can be turned on; paying, payroll, refunds, sending, filing, deleting, bank details, access and closed months have no switch and always ask. The switches are where they are needed: in Settings, inside Flo, beside work that waited because its kind is off, and on "Who did what"; one setting behind all of them, changed only by the owner and never by Flo or an app. Built with E14 or right after it. | Done | #1644 (cf3518609) | `docs/PLAN.md` §21; no linked test |

### F · Approve large runs with one decision

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| F01 | Persist immutable candidate versions and bounded previews without raising the current sandbox limits. | Done | #1527 (0cd5048a0) | `section-f-review-manifest.test.ts` |
| F02 | Partition by workspace, dependencies and shared writes. Keep inseparable groups together or block with a reason. | Done | #1527 (0cd5048a0) | Partition and dependency tests in `section-f-review-manifest.test.ts` |
| F03 | Freeze the precise selection, versions, source, order, amounts, effects, policy, identities and expiry. Exclude late arrivals. | Done | #1527 (0cd5048a0) | Freeze, version and expiry tests in `section-f-review-manifest.test.ts` |
| F04 | Authorize exact groups from one signed-in decision after independent review of the new authorization boundary. | Done | #1527 (0cd5048a0) | Named reviewer and person-only route tests in `section-f-manifest-postgres.test.ts` |
| F05 | Revalidate access, source, period, limits, dependencies and preview before each apply. Pause changed or revoked work. | Done | #1527 (0cd5048a0) | Revalidation and paused-group tests in `section-f-review-manifest.test.ts` |
| F06 | Commit records, source claims, audit, outbox and receipts atomically per group. Resolve uncertain commits by receipt. | Done | #1527 (0cd5048a0) | Transactional receipt tests in `section-f-manifest-postgres.test.ts` |
| F07 | Show partial completion and cancellation clearly. Retry delivery independently and require normal corrections for completed postings. | Done | #1527 (0cd5048a0) | Receipt and delivery tests in `section-f-review-manifest.test.ts` |
| F08 | Pass the 1,200-item recovery scenario with a late 1,201st item, interrupted workers, expired overlay and stale group. | Done | #1527 (0cd5048a0) | 120-step PostgreSQL groups and late-item recovery in `section-f-manifest-postgres.test.ts` |
| F09 | Extend to named workspaces only after single-workspace proof. Verify authority and report independent results per company. | Done | #1562 (ec3aae2ab) | no linked proof |

### G · Explain financial results with evidence

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| G01 | Share budget and actual calculations with journal-line evidence. Preserve current sign conventions and posting rules. | Done | #1562 (ec3aae2ab) | no linked proof |
| G02 | Return period, basis, currency, budget, actual, variance and authorized source links. Retain exact totals across pages. | Done | #1562 (ec3aae2ab) | no linked proof |
| G03 | Attribute actuals by any dimension and by entity using saved allocations. Report unassigned amounts and missing budgets honestly. | Done | #1562 (ec3aae2ab) | no linked proof |
| G04 | Build independently authorized read-only group reporting while preserving sandbox and developer-key restrictions. | Done | #1527 (0cd5048a0) | Group-report authorization tests in `section-f-financial-answers.test.ts` |
| G05 | Reconcile translated member contributions, eliminations, missing members and incomplete results. Refuse unsupported financial conclusions. | Done | #1527 (0cd5048a0) | Elimination, missing-member and coverage tests in `section-f-financial-answers.test.ts` |
| G06 | Prove $600 budget, $720 actual, −$120 variance and $70 month-over-month increase as different figures. Repeat with credits, split lines, FX and revoked access. | Done | #1562 (ec3aae2ab) | no linked proof |

### H · Verify, release and maintain

| ID | Title | Status | Merged PR (commit) | Evidence |
|---|---|---|---|---|
| H10 | (medium) Saving a draft can be refused under parallel load: PostgreSQL stops one of two unrelated saves (40001) and the 16 tries in `SANDBOX_BATCH_RETRIES` can run out. Seen in CI on #1535 (one test, passed on re-run) and again on a developer machine with two database test files at once. Find which reads make unrelated workspaces conflict, and fix that rather than adding tries. | Done | #1541 (082bfcf9) | no linked proof |
| H01 | Run the test matrix below on the current head. Include real disposable PostgreSQL evidence, browser journeys, accessibility and visual checks. | Done | #1780 (1563b3e6f) | Matrix table in the #1470 body: 167 test files (1,366 tests) and 53 browser tests, 0 failed, 0 skipped |
| H02 | Verify restoration and isolation with fictional data before enabling real records. | Done | #1780 (1563b3e6f) | no linked proof |
| H03 | Test upgrades with an older client and outstanding drafts. Regenerate derived artifacts and reject incompatible silent changes. | Done | #1585 (c23ef2323) | no linked proof (tracker says tested on a real database, file not linked) |
| H04 | Roll out review, ingestion, jobs, one external client and bulk approval independently with workspace controls. | Done | #1780 (1563b3e6f) | no linked proof; open draft PR #1858 adds workspace rollout controls and is not merged |
| H05 | Monitor duplicate attempts, preview mismatches, job age, retries, correction rates, usage and cost without exposing sensitive records. | Done | #1583 (06912ad53); fixed in #1748 (d5b2d6f37) | no linked proof |
| H06 | Exercise stop switches, revoke outstanding authority, reconcile uncertain outcomes and preserve receipts during rollback. | Done | #1780 (1563b3e6f) | no linked proof |
| H07 | Add each new source, model, command or partner through its shared owner. Retire redundant paths after migration evidence. | Not done | none (tracker names no PR) | no linked proof; open draft PR #1860 adds it and is not merged |
| H08 | Expand proven workflows to bank matching, receipts and month-end checklists. Keep high-risk actions and external delivery separately controlled. | Done | #1562 (ec3aae2ab), #1577, #1591, #1615 (a9aa1dd7d), #1770, #1780 (1563b3e6f) | `docs/PLAN.md` §20 (owner, 23 Dec); no linked test |
| H09 | Link merged PRs, test evidence, release status, remaining exclusions and independent review before closing the tracker. | Not done | none (tracker names no PR) | This document, `docs/H09-CLOSING-LIST.md`, is the draft closing list; it does not prove H09 is done |

## Partly done items: what is done, what is left, what covers the gap

- **C01** — Done: #1500 (6e9c530) gives one service that runs all 15 read tools with the same limits;
  outside apps use the same shared reports since #1587 (1c94fef5c). Left: reports and balances still
  go through their Express routers inside the service (the last 33 handlers). Gap: owner decision of
  25 Dec — "It stays this way". The tracker says moving those handlers changes nothing a person or an
  app can see, and the one real fault (Flo waiting for ever for a report as a file) is repaired in its
  own change.
- **D02** — Done: #1504 (5301a6e07) gives Gmail Vault files a content hash, version and source
  identity; #1559 (994764063) makes direct uploads use the same identity and keeps unclear scans open
  for a person; #1585 (c23ef2323) shares identity with outside assistants and lets one file hold
  several bills. Left: several files for one bill. Gap: the tracker says this is fixed in #1770
  (dbefaf057), where an app sends all files of one bill together and no page becomes a second bill;
  the tracker box is ticked. The tracker quotes no owner decision for D02.
- **D13** — Done: #1504 (5301a6e07) adds daily recovery and the notice; since #1567 (998991eb7) an
  owner turns on daily draft-bill preparation in Settings → Schedule; its migration was live on
  23 Dec. Left: one watched daily run there. Gap: no owner decision or issue is named in the tracker;
  D13 stays open as written.
- **E09** — Done: the compatibility matrix is in `docs/AGENT_PROVIDER_MATRIX.md`, with file import as
  the fallback (#1523, 33213c5d1); an app can find the sign-in and register by itself, checked with the
  official MCP client (#1587, 1c94fef5c); Claude Code and Claude on the web are tested since 25 Dec.
  Left: ChatGPT and Cursor. Gap: no owner decision or issue is quoted in the tracker; E09 stays open
  as written. Open PR #1816 adds E09 material and is not merged.

## Owner decisions still needed

The older draft PR #1807 also added owner questions to `docs/FOR_YOU.md`. Two of its five questions
are no longer open under the tracker today: H04 is ticked done with #1780 (draft #1858 adds
workspace rollout controls), and D14 is ticked done with #1802 (the owner question on showing our
cost is in #1810). These three questions remain, and are now in `docs/FOR_YOU.md` under
"26 Dec — H09 closing tracker":

- **E09** — ChatGPT and Cursor are not live-tested. Default: leave them untested and mark them
  unsupported.
- **D13** — one watched daily run is still left. Default: record D13 as not done and leave the live
  run for after testers.
- **Independent review** — no separate independent sign-off for the whole H set is in `main`.
  Default: do not close #1470 until independent review signs off.

No item is explicitly deferred by the owner with a linked issue in the tracker. C01 has the 25 Dec
owner decision that the shared layer stays as it is.

## Evidence from the older draft #1807

The older draft PR [#1807](https://github.com/shmuelbiller1/ledgerflow/pull/1807)
(`docs/H09-CLOSING-EVIDENCE.md`, dated 25 Dec against main `2f1e5d2d0`) has an 85-row table with
per-row test file pointers. Its status column is out of date: it counts 77 done, treats H04 and D14
differently, and lists draft PRs #1791, #1794, #1796 and #1799 that the 26 Dec tracker no longer
names. This page keeps the tracker statuses from 26 Dec. The table below carries over file pointers
from #1807 that exist in `origin/main` and were placed on rows where this page says "no linked
proof". Each file is given by #1807 as proof for that row. Files that exist only on unmerged branches
(for example `docs/H01-EVIDENCE.md`, `src/tests/h02-restore-isolation-postgres.test.ts` and
`docs/H07-EVIDENCE.md`) and the old page name itself are not carried.

| Item | Test file pointers from #1807 |
| --- | --- |
| A03 | `src/tests/sandbox-db.test.ts`, `src/tests/sandbox-review-corrections.test.ts` |
| B02 | `src/tests/sandbox-review-screen.test.tsx`, `e2e/sandbox-review-flo15.spec.ts` |
| B03 | `src/tests/sandbox-review-contract.test.ts`, `src/tests/sandbox-review-screen.test.tsx` |
| B08 | `src/tests/sandbox-review.test.ts`, `e2e/sandbox-review-keyboard.spec.ts` |
| B09 | `src/tests/sandbox-review-many.test.tsx`, `src/tests/sandbox-batch-isolation.test.ts` |
| B10 | `src/tests/sandbox-review-plan.test.ts` |
| B11 | `src/tests/sandbox-review-many.test.tsx` |
| B12 | `src/tests/sandbox-review.test.ts`, `src/tests/security-sec2f-sandbox-postgres.test.ts` |
| B13 | `src/tests/sandbox-review-corrections.test.ts`, `src/tests/sandbox-effects.test.ts` |
| B15 | `src/tests/sandbox-review-editor.test.tsx`, `src/tests/sandbox-review-flo15.test.tsx` |
| C01 | `src/tests/agent-operations-boundary.test.ts`, `src/tests/outside-assistant-books-postgres.test.ts` |
| C02 | `src/tests/agent-grant-auth.test.ts`, `src/tests/outside-assistant-c-e-postgres.test.ts` |
| C04 | `src/tests/outside-assistant-books-postgres.test.ts` |
| C05 | `docs/security/flo-authz-evidence-rereview.md`, `src/tests/agent-partner-contract.test.ts` |
| C06 | `src/tests/outside-assistant-c-e-postgres.test.ts`, `src/tests/agent-grant-auth.test.ts` |
| C07 | `src/tests/outside-assistant-c-e-postgres.test.ts`, `src/tests/outside-assistant-sdk-postgres.test.ts` |
| D01 | `src/tests/section-d-evidence-safety.test.ts` |
| D02 | `src/tests/section-d-evidence-parsing.test.ts`, `src/tests/section-d-evidence-intake-worker.test.ts` |
| D03 | `src/tests/duplicate-bills.test.ts`, `src/tests/section-d-evidence-safety.test.ts` |
| D04 | `src/tests/idempotency-identity.test.ts`, `src/tests/section-d-evidence-intake-worker.test.ts` |
| D05 | `src/tests/int1-composio-gmail.test.ts`, `src/tests/section-d-evidence-staging.test.ts` |
| D06 | `src/tests/section-d-mapping-preview-postgres.test.ts` |
| D08 | `src/tests/section-d-evidence-intake-worker.test.ts`, `src/tests/aud05-job-registry.test.ts` |
| D09 | `src/tests/section-d-pause.test.ts`, `src/tests/section-d-scheduled-preparation.test.ts` |
| D10 | `src/tests/section-d-evidence-parsing.test.ts`, `src/tests/section-d-mapping-preview-postgres.test.ts` |
| D11 | `src/tests/section-d-pause.test.ts`, `src/tests/section-d-pause-panel.test.tsx`, `src/tests/d11-d15-ai-allowance.test.ts` |
| D12 | `src/tests/section-d-evidence-staging.test.ts`, `src/tests/sandbox-review-plan.test.ts` |
| D13 | `src/tests/section-d-scheduled-preparation.test.ts`, `src/tests/section-f-scheduled-workflows-postgres.test.ts` |
| D14 | `src/tests/d11-d15-ai-allowance.test.ts`, `src/tests/w11-daily-usage-limit.test.ts` |
| D15 | `src/tests/d11-d15-ai-allowance.test.ts`, `src/tests/section-d-pause.test.ts` |
| E01 | `src/tests/agent-grant-auth.test.ts`, `src/tests/connection-key-postgres.test.ts`, `src/tests/outside-assistant-c-e-postgres.test.ts` |
| E02 | `src/tests/agent-grant-auth.test.ts`, `src/tests/agent-partner-routes.test.ts` |
| E03 | `src/tests/outside-assistant-c-e-postgres.test.ts`, `src/tests/agent-partner-routes.test.ts` |
| E04 | `src/tests/outside-assistant-c-e-postgres.test.ts` |
| E05 | `src/tests/agent-mcp.test.ts` |
| E07 | `src/tests/connection-key-ui.test.tsx`, `src/tests/outside-assistant-c-e-postgres.test.ts` |
| E10 | `src/tests/section-gh-named-approval-postgres.test.ts`, `src/tests/section-gh-named-approval-route.test.ts` |
| F09 | `src/tests/section-f-financial-answers.test.ts`, `src/tests/section-gh-budget-evidence-postgres.test.ts` |
| G01 | `src/tests/budget-actual.test.ts`, `src/tests/section-gh-budget-evidence-postgres.test.ts` |
| G02 | `src/tests/section-gh-budget-evidence-postgres.test.ts`, `src/tests/section-f-financial-answers.test.ts` |
| G03 | `src/tests/section-f-financial-answers.test.ts`, `src/tests/section-gh-budget-evidence-postgres.test.ts` |
| G06 | `src/tests/section-f-financial-answers.test.ts`, `src/tests/section-gh-budget-evidence-postgres.test.ts` |
| H02 | `src/tests/restore-with-agents-postgres.test.ts` |
| H03 | `src/tests/section-h-upgrade-compatibility.test.ts` |
| H04 | `src/tests/scheduled-work-postgres.test.ts`, `src/tests/automation-stop-postgres.test.ts`, `src/tests/scheduled-work-ui.test.tsx` |
| H05 | `src/tests/section-h-monitoring-postgres.test.ts` |
| H06 | `src/tests/automation-stop-postgres.test.ts`, `src/tests/h06-stop-receipts-postgres.test.ts`, `docs/H06-EVIDENCE.md` |
| H07 | `src/tests/agent-partner-contract.test.ts`, `src/tests/agent-mcp.test.ts`, `src/tests/agent-partner-routes.test.ts` |
| H10 | `src/tests/sandbox-batch-isolation.test.ts` |

## Remaining exclusions

The tracker lists no separate exclusion table beyond these rows. The open work is the four partly
done items above and the two not done items H07 and H09. Release is not certified while those six
items stay open.
