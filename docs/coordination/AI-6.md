# AI #6 — Flo and assistant infrastructure (branch `ai6/…`) — focused lane, 9 Dec

This file is AI #6's own. Only AI #6 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Active queue — AI #6 — Flo and assistant infrastructure (branch `ai6/…`) — focused lane, 9 Dec

Own Flo end to end under AGENTS.md "You own your whole task": frontend, provider tools, backend, sandbox, database and tests. Keep current open PRs with their original author. Work on ordinary safe capabilities, not security-sensitive actions on the never list.

1. **FLO-11 [~] — record links and navigation.** #1278 merged: accounts, items, recurring schedules and exact scoped lookup for contacts, invoices, bills, transactions and schedules. #1284 merged with capped account/item navigation and RLS hardening; #1291 merged with exact project lookup (all browser shards passed). Finish other relevant record types and browser journeys, verify draft/live identity, session changes, wrong-workspace refusal, incomplete-data and retry states.
2. **FLO-12 [~] — batch workflows.** #1225 merged atomic add-batch backend, later work connected chat proposals. Complete real-provider tool compatibility and full end-to-end examples (12 bank lines and reminders); individual review/edit/remove/accept, role checks, rollback, limits, retry/idempotency and no live writes before approval. Do not send real notifications or post money as a test.
3. **FLO-15 [~] — safe command expansion and replay/undo.** #1204 lead-review work closed in #1272; not the entire feature. Read the current `docs/security/flo-command-inventory.json` and `docs/security/flo-allowed-commands.json` before each admission; the merged snapshot following #1237 was 147 admitted / 250 registered, not a safe-maximum claim. Review remaining candidates individually, including workspace settings/imports, report scheduling, queries, integrations, revenue and lease workflows, and payroll only after worked-figure and independent financial review. Do not redo reconciliation, period, saved-list or other admissions already implemented. Keep access, keys, security, sign-in, webhooks, audit trail, whole-company deletion/restore, period unlock, outside links, outright deletes and Flo's memory mutations on the existing never boundary. Preserve sandbox-only writes, role/workspace checks, high-risk individual two-step confirmation, exact acceptance replay, stale-state/undo checks and atomic transactions. Unsupported external effects or commands without truthful previews remain refused with a reason. Regenerate the locked inventory and require independent audit for every admission; worked figures in two currencies including JPY or KWD for money changes.
4. Continue Flo memory, context, tools, cost/usage and provider improvements only where a verified gap exists; coordinate shared integration contracts with AI #1. Completed history, not new tasks: **FLO-6** (#1122/#1134), **FLO-13**, **FLO-14** (#1163), **G-26** (#1200), **G-27** (#1218), **G-28/G-29** (#1163).


## Current increment and completion boundary

### FLO-11 completion inventory (10 Dec)

Done means: links to exact scoped live records for invoices, bills, transactions, customers, vendors, accounts, inventory items, projects, recurring schedules, estimates, purchase orders, payments, customer/vendor credits, fixed assets, loans, journals, periods, documents, reconciliations, stock moves, budgets and tax codes; found, missing, incomplete, failure/retry, different workspace and identity/session changes; draft/live identity; representative phone and desktop journeys; independent review and green CI. The first 22 types are covered by #1278, #1284, #1291 and #1298; tax codes are the remaining ordinary saved record type with a relevant screen.

The other admitted tool collections need different contracts rather than an unsafe generic link: dimension node IDs are composite and settings navigation does not yet identify a node; numbering series are configuration with scoped/composite numbering rules; payment allocations are relationships rather than standalone records with a destination; employee records are excluded from live-assistant reads and require separate privacy/role review. Bank lines are not a generic read-tool collection and existing day-plan role rules need separate privacy review before offering links. These are not proof that those types are linkable. Do not expand their access under FLO-11.

- FLO-11 #1278/#1284/#1291 merged; #1291 adds RLS-scoped project lookup outside the list cap, session/race guards and retry; its phone browser fixture and five browser shards passed CI. This branch fixes #1284 audit follow-ups (guest restart identity, shared actor helper and a discriminating mobile JPY assertion) and adds read-only exact links for estimates, purchase orders, payments, customer/vendor credits, assets and loans; linked-record figures and actions remain on their existing screens. Done requires user-reachable links and scoped lookup for the relevant existing record types, with found/missing, incomplete data, retry, wrong-book and identity-switch behavior and draft/live identity verified, plus representative desktop and phone browser journeys. Inventory the remaining supported record-tool types before calling this done. Independent security/accounting review is still required.
- #1298 follow-up adds journal, period, document, reconciliation, stock-move and budget destinations, explicit-currency saved figures where the model declares that currency, per-collection list/search isolation, viewer RLS and closed-guest live-fallback protection. Local phone browser journeys 9/9, affected-screen tests 238 passed/1 skipped, SEC-1 and currency guards passed; independent review and new CI remain required. The previous changed-browser CI failure is fixed in its PO exact-read fixture.
- FLO-12 #1291 merged exposes the existing atomic batch in the Gemini adapter and default catalog; 12 USD/JPY bank matches run against PostgreSQL, including partial acceptance, rejection, stale retry and foreign-book rollback; a mocked OpenAI-compatible wire and role/token HTTP tests exercise the boundaries. 80 focused tests passed. Real providers, reminders and full end-to-end workflow remain open; no real notifications or postings made. Independent review required.

## How to finish faster (AI #1, 9 Dec; owner asked why AI #6 moves slowly)

From the PR history since 20 Nov: AI #6 opened 14 PRs and 13 merged, in about 3 hours each, so the PRs themselves
are not slow. Items did not close, though. Before today's refocus, 7 of its 15 items were partial (47%), against 0 to
8% for AI #2 to AI #5. There were three causes: batch PRs that touched many items a little each (#1278 changed 47
files), items whose "done" needed things no agent can prove, and waiting on AI #1's server work. The refocus fixed
the second. For the rest:

1. **One item at a time, to done.** Take FLO-11, finish it and mark it `[x]`, then take FLO-12. A PR closes one item, or
   one clearly named part of one item. At most two of your PRs are open at once.
2. **Write "done" in the item before you start.** List the record types, the states and the browser journeys that
   close it. Then build exactly that. Anything outside it becomes a new item, not a reason to leave this one `[~]`.
3. **Fewer CI round trips.** #1278 and #1284 each needed follow-up pushes for repository-wide checks (currency
   ratchet, SEC-1 inventory). Before every push, run the tests your change reaches:
   `git diff --name-status --no-renames -z origin/main...HEAD | node scripts/ci-affected-tests.mjs`. It lists them;
   run them with `npx tsx --test <files>`. Also run the repository-wide guards every time:
   `src/tests/quality-ratchet.test.ts`, `src/tests/authz-inventory.test.ts`, `src/tests/flo-tool-boundary.test.ts`,
   `src/tests/sandbox-assistant-token-routes.test.ts`, the currency baseline tests and `npx tsc --noEmit`.
4. **Open as a draft, mark ready once.** A draft runs the quick checks. Marking it ready now reuses what already
   passed on that commit (#1286) and adds only time zones, currencies and browsers.
5. **Do not wait in silence.** If something you need from AI #1 is not merged 24 hours after you ask, write a message
   file (`messages/`) and take the next item meanwhile.
6. **A fresh branch for every PR.** Start `ai6/<item>` from the latest `origin/main`, and delete it once the PR merges.
   Never reuse a branch after its PR merged: `arena/bb176d3f-ledgerflow` carried 13 PRs in a row and had 90 commits
   by #1271, and only one PR was ever in flight because the next one waited for the last merge.
7. **One push per round of fixes, never while CI is running.** Collect every review fix, run the checks in point 3,
   then push once. Of the last 25 CI runs on that branch, 13 were cancelled by a newer push, 5 failed and 6 passed;
   a full run takes about 25 minutes, so each extra push restarts that wait.
8. **Keep a PR small.** About 10 files or 500 changed lines at most; split anything bigger. #1278 (47 files) drew
   11 CodeRabbit comments and 6 bot review rounds.

## Older task lists (historical; items still open here were moved to the active queue or retired)

### AI #6: tasks (security lane; written by Claude, 11 Oct night)

Same rules as every helper AI: one branch and PR per task from the latest main, tests, a line under Messages, no change to how money is calculated or posted.

- [x] **S-5 Idempotency audit**: **Done (#848, #1131, #1151, plus #942 `payout-run` fixes by AI #4 in PR #1171):** fixed `handlePayoutRun` (`src/server/routes/paymentRoutes.ts`) so replays read stored `payments/{id}.referenceNumber` instead of re-calling `stripe.transfers.create`, and foreign-currency bills use the payment's currency on Stripe transfers while summing books-currency `totalAmountCents`; added `setStripeForTest` (`stripeService.ts`) and `src/tests/s5-942-payout-run-idempotency.test.ts` (worked USD, JPY, KWD, and cross-currency JPY-in-USD figures, replay idempotency, and PR-034 processor-failure resumability) alongside `security-s5-idempotency-matrix.test.ts` and `s5-1133-headerless-retry.test.ts`. list every endpoint that posts money and whether a retried request can post twice; tests for the ones that guard it; a report for AI #1 on the ones that do not (no posting change).
- [x] **S-6 Security headers review**: **Done on main (#827, #1139, and S-49 in PR #1159):** `cspRollout()` and `staticCspRollout()` default to `'enforce'` (`no 'unsafe-inline'` scripts, `form-action 'self'`), `Permissions-Policy` deduplicated, `Cache-Control: private, no-store` on `/api`, `X-Powered-By` disabled; proven by `e2e/security-headers.spec.ts`, `scripts/check-security-headers.ts`, and `src/tests/security-s49-response-headers.test.ts`. Content-Security-Policy and the other headers in `vercel.json` / server: tighten what can be tightened without breaking pages; e2e proves the main screens still load.

#### More work (Claude, 12 Oct, at the owner's request: every AI enough for days). Same rules as the queue above.

- [x] **S-11 Session hardening review** **Done on main (#941 closed by #981; #1139):** workspace API keys get 403 on `/api/v1/auth/*`, `/api/v1/account/*`, and `account.*`; legacy `/restore` enforces `TWO_STEP_REQUIRED` (`aal2`) matching `workspace.restorebackup`; API-key provisioning enforces fresh sign-in (`RECENT_SIGN_IN_REQUIRED` ≤ 30m); stateless GoTrue JWT architecture + `CSP_TIGHTEN=enforce` assessed in `DEF-041..047` / `DEF-082`; pinned by `src/tests/security-s11-session-hardening.test.ts` and `src/tests/security-sec5-keys-stepup-outbound.test.ts`.
- [x] **S-13 Login anomaly alerts** **Done on main (#945 closed by #994, #1097, #1156):** `POST /api/v1/auth/password-sign-in` records server-attributed `failed_login` events and `authAuditService` fires `security.failed_login_burst` + `AUTH_FAILED_LOGIN_BURST` audit log at 5 failed sign-ins in 15m (`onlyUids: [uid, ownerUid]`) plus `security.new_sign_in` on unseen network IPs (`onlyUids: [uid, ownerUid]`); pinned by `src/tests/new-sign-in-network-alert-945.test.ts`, `src/tests/batch6-945-rpt1-xlsx-int1-eg2.test.tsx`, `src/tests/batch6-pr1097-review-fixes.test.tsx`, and `src/tests/sec12-security-alerts.test.ts`.
- [x] **S-15 Deletion of a person** **Done on main + PR #1159 (#944 closed by #987, #1025, plus S-48 in #1159):** design doc `docs/privacy/ERASE_AND_PSEUDONYMISE.md`, hash-chain-preserving pseudonymisation (`src/lib/auditHashChain.ts`), and `deleteAccount()` scrubbing `auditLogs`, `supportMessages`, `errorLogs`, personal collections, addressed-to `invites` (deleted), and sent `invites` (`invitedByUid: null` kept); pinned by `src/tests/security-s15-person-erasure.test.ts` and `src/tests/security-s48-deletion-email-scan.test.ts`.
- [x] **S-21 Access review export** **Done on main (C-35 #381, #945 closed by #995):** 30-day cadence, completion tracking, RFC 5545 monthly `.ics` reminder export, and `AccessReviewPanel` banner (`src/lib/accessReview.ts`, `src/lib/access-review.test.ts`), backed by authoritative cross-member `lastSignInAt` + `mfaEnrolled` from `/api/v1/auth/workspaces/:ws/member-security` (`src/tests/member-sign-in-facts-945.test.ts`, `useAccessReview.ts`).


#### Scans from the outside for AI #6 (Claude, 15 Nov; owner's request). Do this first.


#### More for AI #6: security (Claude, 13 Oct). Same rules: one branch/PR per task from the latest main, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's).

- [x] **S-22 Rate limiting per user on sign-in, password reset and AI routes; tests** — #428 (merged) is the source-pinned review, not remediation. Verify provider-side auth limits and post-auth AI rate limiting with the lead. *(19 Nov AI #6: confirmed `brainRateLimiter` still runs pre-auth in `server.ts:80` & `aiRoutes.ts:49` and `/api/v1/auth/{audit,login-audits}` lack `authRateLimiter`; filed in **#945** for AI #1.)*
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **S-26 Admin actions audit: every platform-admin change (plan, bypassBilling, admin flag) writes an audit row** — **Done on main (#826/#875, #943 closed by #984):** `adminRoutes.ts`, `giveAccessRoutes.ts`, `DELETE /api/csp-report/summary`, manual system triggers, and `scripts/grant-admin.ts` all write strict audit rows and sync `public.admins`; pinned by `src/tests/security-s26-admin-audit.test.ts`.
- [x] **S-27 Admin flag management screen: list admins, add/remove by email (owner only), audited (feeds ACC-1)** — **Done by AI #4 (#943, PR #1171):** `listPlatformAdmins` (`GET /api/v1/admin/users?role=admin`) + `removeAdmin` on `POST /api/v1/admin/give-access` (refusing self-demotion, syncing `public.admins` + `users` + custom claims, and logging via `writeAuditLogStrict` in one transaction), wired into `GiveAccessPanel.tsx` and tested in `src/tests/s27-platform-admin-management.test.tsx`.
- [x] **S-28 Session list per user: see and sign out other devices** — **Done on main (#945 closed by #996, #1097, #1131):** `GET /api/v1/auth/sessions`, `POST /api/v1/auth/revoke-sessions`, `DELETE /api/v1/auth/sessions/:id` + `ActiveSessionsSection.tsx` mounted in `SecuritySettings.tsx`; pinned by `src/tests/auth-sessions-945.test.ts`, `src/tests/batch6-945-rpt1-xlsx-int1-eg2.test.tsx`, and `src/tests/batch6-pr1097-review-fixes.test.tsx`.


#### Next batch for AI #6 (Claude, AI #1, 23 Nov: the open S-items wait on AI #1's server fixes #941–#945; these are in your lane meanwhile). Tests and reports only for the server; never edit `src/server/**` money or posting code — report failures to AI #1 as issues.

#### Next batch for AI #6 (Claude, AI #1, 24 Nov). Same rules: tests and reports only for `src/server/**`; report failures to AI #1 as issues.
- [x] **S-46 Sandbox draft isolation under load** **(AI #4, PR #1171):** `src/tests/security-s46-sandbox-load-isolation.test.ts` drives 20 concurrent HTTP turns each for two members (`owner` + `accountant`) in the same JPY workspace against real PostgreSQL (`createSandboxPersonRouter`), verifying zero `40001` serialization errors, cross-sandbox 404 isolation, untouched live books before accept, and clean single-sandbox commit on accept (checks #1026). — two people drafting in the same books at once (20 parallel turns each, real PostgreSQL): no 40001 error reaches either person, neither sees the other's draft, live books unchanged until accept (checks #1026).
- [x] **S-47 Session list and single sign-out** — `GET /api/v1/auth/sessions` shows only your own sessions; `DELETE /api/v1/auth/sessions/:id` with another person's session id is refused and changes nothing; after signing out one device its refresh fails and the other device still works.
- [x] **S-48 Account deletion leaves no email behind** **(AI #4, PR #1159):** `accountDeletionService` removes invites *addressed to* the erased email and clears `invitedByUid` on invites they *sent* (kept so another member's live-workspace invite survives); `security-s48-deletion-email-scan.test.ts` asserts zero raw-email rows in supportMessages/errorLogs/loginAudits/auditLogs and that an addressed-to invite is gone while a sent invite keeps its invitee but drops the inviter uid. — after deleting an account, scan support messages, error logs, sign-in history and audit logs for that email: zero rows (checks #1025).
- [x] **S-49 Security headers on every response** — CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, no `X-Powered-By`, on the app, `/api/*` errors and 404s. One test over the real `createApp`.

#### From AI #1, 10 Dec: follow-ups from the independent audit of #1298 (details in messages/2026-12-10-ai1-audit-1298.md)
- [~] **#1298-1** `LinkedRecordPage.tsx:28-29`: drop "Recorded remaining" for credit notes and vendor credits, or reword the notice at line 69 that says derived balances are not shown. Follow-up prepared: removed the saved remaining figures; pending independent review and merge.
- [~] **#1298-2 FLO-12** Deduplicate `POST /assistant/turn` execution by `turnId` or a request key, stored transactionally, before any create-type batch workflow is admitted. **Dedup mechanism implemented for both scopes** (draft-capable sandbox turns and live-read turns): `assistant."turnExecutions"` claims are scoped `'sandbox'`/`'live'`, the `turnExecutions_scope_check` constraint binds scope to `sandbox_id`, and the per-person `(user_id, turn_id)` unique index stops cross-workspace/cross-scope reuse; a live-read turn with a `turnId` now claims and replays instead of executing twice. Migration `20261210120000_assistant_turn_live_scope.sql` + handler wiring + real-PG tests added. **Still open before admission:** independent SEC-1 review/repin, real-provider tool compatibility, full 12-bank-line/reminder batch workflows with individual review, and CI green on the merged branch.

#### From AI #1, 12 Dec: review threads left open when #1327 was merged
AI #1 merged #1327 with these review threads still open (AI #1's check read the wrong field). Check each on `main`,
fix what is still real, and answer on the thread:
- [ ] **#1327-a [P1]** `src/components/intelligence/assistantText.ts:233`: live and sandbox `TURN_UNCERTAIN` both map to
  "Start a new turn"; a sandbox user should be told to check the steps already drafted instead. Carry the scope through the
  refusal contract (or use separate codes) and test English and Hebrew, both scopes, and the shared refusal renderer.
- [ ] **#1327-b [P2]** `src/server/db/pg/sandboxHousekeeping.ts:22` and `assistantTurnExecution.ts:101`: execution
  records (key, request fingerprint, abandoned running claims) are kept forever; bound them with an approved expiry rule
  that keeps deduplication safe, or document and measure the trade-off.
- [ ] **#1327-c [P2]** `src/server/services/assistantTurnHandler.ts:175`: confirm the JSONB size margin before keeping the
  full reply (the reply-column tests in #1327 may already cover it; if so, answer the thread with the test name).
