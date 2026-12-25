# H01 — test matrix evidence

- **Issue:** #1470, item **H01** — “Run the test matrix below on the current head. Include real disposable PostgreSQL evidence, browser journeys, accessibility and visual checks.”
- **Branch:** `ai3/h01-test-matrix`, created from `origin/main` at `6428e3743bf73548237c01ef9cfdc44b9c0634a5` (25 Dec 2026).
- **Tested code head:** `6428e3743bf73548237c01ef9cfdc44b9c0634a5`; this file is the only change on top of it.
- **Result:** all 6 matrix rows ran and passed. **0 failed, 0 skipped.** No real fault was found, so no rule, baseline, limit or timeout was changed and no test was skipped.
- **CI:** CI is triggered by the pull request for this branch; no CI run link was available when this file was written (the turn ended after the push without waiting for CI). The command output below is the evidence for each row.

## Environment

- **PostgreSQL:** throwaway local server, `127.0.0.1:55433`, database `h01_test`, created fresh for this run with `LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55433/h01_test`. Only fictional test data was used; no live site or live database was touched.
- **Database setup:** `npm run db:test-setup` — **pass**, **140 migrations applied**, including `verified estimate signing migration invalidates exposed bearer links and notifies the owner` (`SETUP_EXIT:0`).
- **Running unit/DB checks:** `NODE_ENV=test ENCRYPTION_SECRET=test-ledgerflow-encr-secret-32ch SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55433/h01_test node --no-concurrent-sparkplug --no-concurrent-recompilation --import tsx --test --test-force-exit --test-timeout=300000 --test-reporter=spec <files>`.
- **Browser checks:** Chromium against the local dev server at `http://localhost:3000` with `LF_EXTERNAL_WEB_SERVER=1`, `--project=chromium --workers=1`.

## Matrix rows

| Row | Proof | What ran | Executed | Passed | Failed | Skipped | Result |
|---|---|---|---:|---:|---:|---:|---|
| 1 | Review UX | `src/tests/sandbox-review-screen.test.tsx`; browser journeys `e2e/sandbox-review-flo15.spec.ts`, `e2e/sandbox-review-keyboard.spec.ts`, `e2e/sandbox-review-five-locations.spec.ts`; accessibility/visual `e2e/contrast.spec.ts` | 6 + 17 + 29 | 6 + 17 + 29 | 0 | 0 | passed |
| 2 | Actual accounting | `src/tests/sandbox-review.test.ts`, `src/tests/sandbox-db.test.ts` on disposable PostgreSQL; plus `npm run test:accounting` on disposable PostgreSQL | 30 + 158 | 30 + 158 | 0 | 0 | passed |
| 3 | Access and data handling | `src/tests/sandbox-assistant-token-routes.test.ts`, `src/tests/assistant-field-policy.test.ts`, `src/tests/flo-tool-boundary.test.ts`, `src/tests/sandbox-step-admission.test.ts`; plus `npm run test:rules` | 24 + RLS script | 24 + `ALL RLS TESTS PASSED` | 0 | 0 | passed |
| 4 | Sources and delivery | `src/tests/int1-composio-gmail.test.ts`, `src/tests/int1-gateway-sync-and-ingestion.test.tsx`, `src/tests/plaid-sync-ingest.test.ts`, `src/tests/outbox-and-webhooks.test.ts`; plus `npm run test:integrations` | 61 + 58 | 61 + 58 | 0 | 0 | passed |
| 5 | Background work | `src/tests/aud05-job-registry.test.ts`, `src/tests/security-sec13m-scheduled-jobs-and-read-tools.test.ts` | 20 | 20 | 0 | 0 | passed |
| 6 | Interface stability | `src/tests/commands-generated.test.ts`, `src/tests/route-contract.test.ts`; plus `npm run test:commands` on disposable PostgreSQL; `npx tsc --noEmit`; `npm run ui:inventory` | 5 + 54 + typecheck + inventory | 5 + 54 + exit 0 + exit 0 | 0 | 0 | passed |

### Row 1 — Review UX

What ran:
- `src/tests/sandbox-review-screen.test.tsx` — **6/6 passed** (`ROW1_UNIT_EXIT:0`).
  - Covers listing server-described steps, books with the draft applied through the sandbox tool, conflicts, accept-selected revision/step handling, rechecked steps, short-draft single Accept, long high-risk previews, and the assistant opening the selected draft.
- Browser journeys/accessibility/visual matrix — **17/17 passed** (`ROW1_E2E_EXIT:0`, `17 passed (21.6s)`):
  - `e2e/sandbox-review-flo15.spec.ts` — **4 passed**: reconciliation draft accepted and live Trial Balance matches preview; high-risk `period.close` confirmation plus two-step sign-in and isolation from adjacent steps; `period.unlock` refused by the real admission gate leaving the draft empty; viewer refusal and needs-recheck Undo behaviour.
  - `e2e/sandbox-review-keyboard.spec.ts` — **4 passed**: keyboard navigation to every Preview/Accept/Remove, Enter/Escape focus handling, Escape over a dirty editor, locked Cancel/Escape while saving, and a 50-layout high-risk review reachable at 390px.
  - `e2e/sandbox-review-five-locations.spec.ts` — **9 passed**: fictional five-location case (duplicate excluded, one location fixed, five ready, `$720` payable / `$0` paid receipt, no live write before acceptance) plus 8 baseline checks at 390px/1280px, light/dark, English and Hebrew RTL with no horizontal overflow. Screenshots were regenerated only as local artifacts; tracked baseline images were restored and not committed.
- Accessibility/visual contrast check — `e2e/contrast.spec.ts`: **29/29 passed** (`CONTRAST_EXIT:0`, `29 passed (1.0m)`). Axe `color-contrast` checks ran for all light/dark views; every view reported 0 failing nodes.

Output excerpts:
```text
ℹ tests 6
ℹ pass 6
ℹ fail 0
ℹ skipped 0
```
```text
17 passed (21.6s)
```
```text
[contrast] dark:Help 0
29 passed (1.0m)
```

### Row 2 — Actual accounting

What ran:
- `src/tests/sandbox-review.test.ts` + `src/tests/sandbox-db.test.ts` against the disposable PostgreSQL database — **30/30 passed**, **0 skipped** (`ROW2_EXIT:0`, `duration_ms 15193`).
  - Covered: customer → invoice → receipt dependency commit; overlay report changes; edits/reordering/invalid order/removal; changed record and newly closed period refusals; settings invalidation; failed bill recheck; live refusal rollback of first step, audit and delivery; membership/auth/expiry fail-closed; task capacity; dropped connection retry; lost COMMIT acknowledgment never replayed; transactional retry allocation; quota refusal; parallel appends; five-location proof with `$720` payable and `$0` paid receipt; projectless bills; cash/non-cash/mixed journal receipts; bulk location edit; ledger-health refresh vs currency change; plus sandbox database handle isolation, merged filters/cursors/count, atomic batches, overlay/live locking, base versions, ledger guards, connection role reset, and closed/expired sandbox refusal.
- `npm run test:accounting` with `LF_TEST_DATABASE_URL` — **158/158 passed**, **0 skipped** (`TEST_ACCOUNTING_DB_EXIT:0`).

Output excerpts:
```text
ℹ tests 30
ℹ suites 2
ℹ pass 30
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```
```text
ℹ tests 158
ℹ pass 158
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```

### Row 3 — Access and data handling

What ran:
- `src/tests/sandbox-assistant-token-routes.test.ts`, `src/tests/assistant-field-policy.test.ts`, `src/tests/flo-tool-boundary.test.ts`, `src/tests/sandbox-step-admission.test.ts` against disposable PostgreSQL — **24/24 passed**, **0 skipped** (`ROW3_EXIT:0`).
  - Covered: real route inventory and assistant-token refusal/allowance on every write route; explicit field-policy decisions, nested/inherited/open metadata, runtime projections, list/get/search and cursor refusal; locked Flo command list, forbidden areas, runtime offer boundaries and candidate/exclusion inventory; sandbox step admission, high-risk two-step acceptance, plan exhaustion, transactional replay slot, stock-moving steps and outside-books refusal.
- `npm run test:rules` against the same disposable database — **passed** (`TEST_RULES_EXIT:0`): `ALL RLS TESTS PASSED`.

Output excerpts:
```text
ℹ tests 24
ℹ suites 5
ℹ pass 24
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```
```text
ALL RLS TESTS PASSED
```

### Row 4 — Sources and delivery

What ran:
- `src/tests/int1-composio-gmail.test.ts`, `src/tests/int1-gateway-sync-and-ingestion.test.tsx`, `src/tests/plaid-sync-ingest.test.ts`, `src/tests/outbox-and-webhooks.test.ts` against disposable PostgreSQL — **61/61 passed**, **0 skipped** (`ROW4_EXIT:0`).
  - Covered: Gmail/Composio duplicate and reconnect paths; inbound webhook gateway, leased sync runner, command ingestion, retries and serialization; Plaid cursor ordering, duplicates, corrections, multi-account/currency, chunking and lease contention; transactional outbox, replay/rollback, subscriber checkpoints, dead-letter replay, stale lease recovery, signed outbound webhooks, SSRF guards, HMAC verification, fanout deduplication and bounded response reading.
- `npm run test:integrations` with `LF_TEST_DATABASE_URL` — **58/58 passed**, **0 skipped** (`TEST_INTEGRATIONS_EXIT:0`).

Output excerpts:
```text
ℹ tests 61
ℹ suites 11
ℹ pass 61
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```
```text
ℹ tests 58
ℹ pass 58
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```

### Row 5 — Background work

What ran:
- `src/tests/aud05-job-registry.test.ts`, `src/tests/security-sec13m-scheduled-jobs-and-read-tools.test.ts` against disposable PostgreSQL — **20/20 passed**, **0 skipped** (`ROW5_EXIT:0`).
  - Covered: job registry declarations, standalone/start-up/cron wiring, schedules and Vercel cron parity, live `GET /api/cron/daily` auth and idempotency, leased claim behaviour, two-server claim race, all 15 assistant-read-tool declarations and schemas, cross-workspace isolation, live sandbox HTTP read tools (foreign/cross-tenant refusals and own-workspace success), and live batch drafting authorization (401/403/201).

Output excerpt:
```text
ℹ tests 20
ℹ suites 7
ℹ pass 20
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```

### Row 6 — Interface stability

What ran:
- `src/tests/commands-generated.test.ts` + `src/tests/route-contract.test.ts` — **5/5 passed**, **0 skipped** (`ROW6_FILES_EXIT:0`).
  - Covered: stable generated command numbering, browser-safe SDK inputs, generated metadata/OpenAPI/SDK matching the registry, usable examples/hooks/role/risk/Gemini declarations, and client fetch endpoint route contract.
- `npm run test:commands` with `LF_TEST_DATABASE_URL` — **54/54 passed**, **0 skipped** (`TEST_COMMANDS_DB_EXIT:0`). (An earlier run without the DB URL skipped the database case; the rerun executed it and passed.)
- `npx tsc --noEmit` — **pass** (`TYPES_EXIT:0`).
- `npm run ui:inventory` — **pass** (`UI_INVENTORY_EXIT:0`): `Inventory: 4905 JSX candidates across 3048 source files; wrote artifacts/frontend-control-inventory.json and artifacts/frontend-control-inventory.md`.
- `npm run commands:generate` was **not run**: this task changed no command artifacts.

Output excerpts:
```text
ℹ tests 5
ℹ pass 5
ℹ fail 0
ℹ skipped 0
```
```text
ℹ tests 54
ℹ pass 54
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
```
```text
TYPES_EXIT:0
UI_INVENTORY_EXIT:0
```

## Pre-push gate

- `npm run ready` on the docs-only diff — **READY: 168 tests passed. (40 seconds)** (`READY_EXIT:0`).

## Faults and follow-up

- **Real faults found in these rows:** none.
- **Rows that found a fault:** none; therefore no fix commit is included.
- **Not run:** no matrix row was marked not run. `npm run commands:generate` was not run because no command artifacts were changed. Full CI is left to the pull request run.
