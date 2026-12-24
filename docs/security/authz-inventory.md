# Agent #20 — authorization inventory and first evidence slice

**Date:** 2026-12-01. **Application revision inspected:** `1a86fe0bead55c9c28ec8215cd511d43203bf1d8`.
**Status:** SEC-1 discovery/coverage gate implemented; effective per-operation policy review remains **in progress**.
This is not a launch approval or an exhaustive correctness/security audit. No server, financial calculation,
database migration, production setting, test allowance or security baseline is changed by this PR.

## What the inventory establishes

At its original 2026-12-01 baseline, [`authz-inventory.json`](authz-inventory.json) recorded **1,224 source/registry entries across 223 source files**, plus **399 distinct actually mounted Express method/path pairs**. The inventory was regenerated on 2026-12-22 after the Section G/H work (#1470): it now records **1,454 source/registry entries across 265 source files** and **502 actually mounted method/path pairs**. These are different measurements, not independent APIs. One loop, router alias or command can expose multiple paths. A function can appear
at several boundaries. Historical SQL replacements are counted separately, not as currently callable RPCs.

| Boundary | Entries | Discovery basis |
|---|---:|---|
| Express local route registrations | 384 | TypeScript AST; includes chained builders and unresolved expressions |
| Express mounts / middleware registrations | 107 | AST, including the root server |
| Registered commands | 255 | Actual default registry, not a copied SDK list |
| Command-derived assistant proposal candidates | 256 | Same registry + actual proposed-tool naming function; not all available to every turn |
| Assistant read tools | 15 | Actual read-tool registry |
| Browser DB exported functions | 83 | AST in `src/lib/db`; includes pure/guest/auth helpers, not just live writes |
| Browser RPC call sites | 6 | AST; retains dynamic function/argument expressions |
| SQL function definitions | 92 | Migration source history, including replaced definitions |
| Scheduled jobs / cron endpoint definitions | 17 / 1 | Job-registry object declarations |
| Provisionable API-key scopes | 11 | Actual scope registry; not the set of all command scope strings |
| Outbound call candidates | 95 | Recognized transports and provider SDK bindings; includes false positives |

The runtime route list expands real nested mounts and loop-generated registrations without starting a listener.
It covers all routes registered by `createApp()` in the test configuration, including the sandbox acceptance,
webhook and cron addresses. Dynamically dispatched routers inside request handlers are **not** thereby proven
reachable/complete. The static scan supplies additional navigation evidence for those handlers.

### Evidence semantics

- `evidence: SOURCE_PATTERN` means discovery, **not** successful authorization or exploit reproduction.
- `policy` references the top-level `policies` dictionary. Each profile records caller, workspace source,
  role-check location and privileged-connection status. **UNKNOWN is intentional**, not a claim of no guard.
- For commands, `details` records actual roles, person/workspace scope, API-key restrictions, recent-sign-in
  requirement, risk, platform-admin override, capacity, date gate and input-authorization hook presence.
  Person-scoped roles are informational; they do not grant a workspace role.
- Route middleware/guard names are **candidates**. Their existence does not prove correct ordering, inherited
  mount policy, target-record ownership, child-record authority or transactional reauthorization.
- `relatedTests` is computed when a test runs and is not stored in the file (24 Dec 2026). It finds exact module imports or command-name literals. This can miss indirect coverage and can
  include a test without a relevant assertion. **It is not verified coverage.** Manual assertion evidence lives
  separately in `authz-reviewed-coverage.json`, initially empty. Regeneration never overwrites that file; each
  association pins the entry ID, source fingerprint, policy and metadata, plus actual tests/assertions/revision.
  Changed source or metadata makes the evidence stale and fails the gate until a reviewer rechecks it.
- `line` is computed too, not stored: an edit higher up in a file no longer changes the list. Local route `line` values are source positions. Supplemental registry/tool entries use the owning module's
  first line as an anchor, not an asserted definition position; factory-built commands can point to the registry.
- The 7 expression-valued local route registrations retain their expressions rather than silently disappearing.
- SQL definitions are discovery candidates, not a SQL parser's effective grant/policy graph. Later migration
  replacement, overloads, explicit grants, trigger reachability and applied deployment state need separate review.
- Outbound detection is a candidate scan, **not** proof that every possible SDK alias, re-export, dynamic import,
  extension, low-level socket, injected transport or provider wrapper has been enumerated.
- The source SHA pins application code, not the inventory's own future commit. Updating the snapshot does not
  advance the audit revision or certify changed code. Production migrations have **not** been queried.

## Regression gate

`src/tests/authz-inventory.test.ts` fails on added/deleted discovered surfaces, route-handler fingerprints,
command policy metadata drift, or a changed actual mounted method/path list. It also exercises the discovery
code with comments/string false positives, dynamic paths, computed verbs, chained routes, SQL definitions,
RPCs, nested/shared mounts and cleanup on exceptions. Non-string/mixed-array mount paths fail closed;
pathless middleware factories remain middleware. SQL fingerprints include attributes after quoted bodies,
while strings, comments and body text cannot masquerade as SECURITY DEFINER attributes. These are still
source-discovery candidates, not a full PostgreSQL grammar or effective privilege analysis.

The runtime enumerator patches the **shared owner** of `Router.use`, not one returned router instance's private
prototype. Mounts are recorded per parent/child edge; a router shared by `/a/left` and `/b/right` must not invent
`/a/right` or `/b/left`. Unresolved non-string runtime routes and missing mount evidence fail closed.

The runtime helper requires `NODE_ENV=test`, replaces DB connection variables with a closed loopback endpoint,
never starts a listener, never sends API requests and restores environment/prototype instrumentation in `finally`.
`createApp()`'s optional global-config read fails against that local endpoint and is caught by the application;
no real database is used for enumeration. Use a fresh process so already imported routers are not missed.

### Reproduce / update after reviewing the diff

```sh
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic \
  npx tsx --test --test-force-exit src/tests/authz-inventory.test.ts
```

Regeneration is deliberately explicit; ordinary tests never rewrite the inventory. From the repository root:

```sh
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx -e '
import fs from "node:fs";
import { collectAuthzInventory, recordedSurface, AUTHZ_POLICIES } from "./src/tests/helpers/authzInventory.ts";
import { collectRuntimeRoutes } from "./src/tests/helpers/authzRuntimeRoutes.ts";
const file = "docs/security/authz-inventory.json";
const previous = JSON.parse(fs.readFileSync(file, "utf8"));
collectRuntimeRoutes().then(runtimeRoutes => {
  fs.writeFileSync(file, JSON.stringify({ ...previous,
    policies: AUTHZ_POLICIES, entries: collectAuthzInventory().map(recordedSurface), runtimeRoutes
  }, null, 2) + "\n");
}).catch(error => { console.error(error); process.exitCode = 1; });
'
```

Review every addition/removal and changed policy. Do not just regenerate to make a failing gate green.
The gate does not detect arbitrary new outbound abstractions or prove target authorization in unchanged helpers.

## Executed evidence (not inferred from filenames)

A fresh **local PostgreSQL 17.7** database, `lf_agent20_test`, was created only for this audit. The approved
`npm run db:test-setup` installed the plain-Postgres auth stub and **80 migration files** in filename order.
This is not a live Supabase deployment check. Temporary binaries/data/logs are ignored and not committed.

| Check | Result |
|---|---|
| New inventory/parser/runtime-route tests | **13 passed; 0 failed; 0 skipped** |
| `npm run test:rules` on disposable DB | **ALL RLS TESTS PASSED** |
| Existing S-11 session-hardening, S-8/S-38/S-39 tenant/role/RLS isolation, sandbox review, sandbox assistant-token routes, sandbox effects, `safeFetch.test.ts` | **32 passed; 0 failed; 0 skipped** |
| Existing `safeFetch-pinning.test.ts` | **7 passed; 0 failed; 0 skipped** |
| TypeScript | Passed with `NODE_OPTIONS=--max-old-space-size=3072`; default heap first exhausted memory |
| ESLint on added test/helper files | Passed with zero warnings |
| Source/CI utility tests (including doc-selector expected-list update) | **115 passed; 0 failed; 0 skipped** |
| Full suite, browser journeys, JPY/KWD matrices, deployed Supabase grants | Not established by these targeted runs; inspect this PR's CI separately |

The 32-test command used `NODE_ENV=test`, `LF_TEST_DATABASE_URL` pointing only to the disposable DB,
`SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic`, `ENCRYPTION_SECRET=test-ledgerflow-encr-secret-32ch`,
and `npx tsx --test --test-force-exit --test-concurrency=1` with these files:

```text
src/tests/security-s11-session-hardening.test.ts
src/tests/security-s8-s38-s39-isolation.test.ts
src/tests/sandbox-review.test.ts
src/tests/sandbox-assistant-token-routes.test.ts
src/tests/sandbox-effects.test.ts
src/server/utils/safeFetch.test.ts
```

These existing assertions include real HTTP refusals and independent SQL checks for selected boundaries, as well
as sandbox rollback/replay/stale-record cases. They are **not** the entire SEC-2 actor/record/path matrix.
The historical S-11 file header describes old findings: its four active tests now pass at the pinned revision.
Do not report those historical comments as currently reproduced account-takeover or restore vulnerabilities.

### Duplicate reconciliation / lead handoff

The already tracked outbound-address guard finding **#1081 / PR-016** was independently reproduced at the pinned
base with a self-owned local HTTP canary. No production endpoint, metadata service or customer data was contacted.
The proposed implementation fetched from **PR #1094 at `39db7bb15e6c4fcafe2db96ad9a338557b9c0a23`** also failed
that local canary; the PR was notified in [this review handoff](https://github.com/shmuelbiller1/ledgerflow/pull/1094#issuecomment-7303946700).
This is **REPRODUCED_LOCAL**, not a new finding, not externally reproduced and not a deployment-wide severity claim.
No duplicate patch or public exploit recipe is added here. Agent #1 owns server corrections; test the final fix
against the independent listener, not just a successful validation call. The fuller owner handoff is kept outside
tracked files. Draft private-advisory creation was attempted but GitHub denied it (403); no advisory was created.

## Financial-boundary map for the next slice (not reviewed/certified money results)

Document inputs (amount + currency + date + tax mode) → command schema/role/workspace/period gate → authoritative
posting service and transaction → ledger/audit/outbox → reconciliation and reports → export/restore.
For each hop, SEC-6 must record the actual money unit and target workspace, independently expected journal lines,
and persisted before/after results. A green isolated formatter or report test cannot establish this whole path.
Existing payment/restore/tax regression fixtures from #1095 must be checked before adding overlapping cases.
No handoff's third-party accounting hypothesis is being asserted as a LedgerFlow defect.

## Five highest-risk paths not fully established by this slice

1. **Caller-controlled outbound destinations** — `src/server/commands/webhooks.ts`, `src/server/events/` and
   `src/server/utils/safeFetch.ts`: finish the #1081 PR-016 fix/retest; trace current destination allowlists,
   registration → stored subscription → worker delivery, credentials and sandbox effect refusal. The local
   utility failure alone does not establish an externally reachable SSRF.
2. **Privileged record writes / wrong-object authority** — `src/server/utils/commandExecutor.ts`, payment/document
   commands and their services: the executor checks the invocation workspace, but each target/child must match
   its actual stored workspace inside the write transaction. Complete SEC-2's actor/path matrix with unchanged
   ledger, audit and outbox assertions; do not extrapolate the selected isolation tests to every command.
3. **Sandbox acceptance after revocation or edits** — `src/server/routes/sandboxRoutes.ts`,
   `src/server/commands/sandboxReview.ts`, `src/server/db/pg/sandboxReviewStore.ts`: source and selected tests show
   binding locks, revision checks and transactional review, but the complete session-revocation, role-change,
   foreign-child, concurrent-edit and replay matrix has not been independently run here.
4. **Browser RPC / effective SQL authority** — `src/lib/db/firestore.ts` and all current `lf_*` definitions:
   local migrations/RLS passed, but enumerate effective EXECUTE grants, current function bodies, table policies,
   JWT/member/owner and child-record checks. Compare local results with deployment state through the lead;
   historical SQL declarations do not establish effective live privileges.
5. **High-risk legacy/API-key parity and financial atomicity** — account/key/security/restore/purge routes,
   command executor, background jobs and posting services: extend the passing S-11 controls to fresh/stale aal2,
   revocation during commit, every API-key scope, and concurrent double payment. Require exact minor-unit journal
   expectations (including JPY/KWD/FX), and zero ledger/audit/outbox change for every refused operation.

## Review follow-up

AI #1 and CodeRabbit findings were addressed together: SQL trailing attributes/body masking, unsupported
mount refusal, separate durable manual coverage evidence, pathless factory classification, and command capacity
metadata. SHA-256 source fingerprints are retained; no password/key is hashed. Registry entries now fingerprint
their owning static source file while their actual runtime metadata is also compared structurally. The new
doc-reading suite is added to the pinned docs-only selector test, not excluded from it.

## AI #4 follow-up, 4 December 2026 (PR #1237)

The current source inventory has 1,261 entries. This follow-up retains the distinction between discovered
surfaces, manually associated assertions, memory-database execution and live PostgreSQL/deployed authority.
Changed fingerprints were re-reviewed with unchanged role/scope/risk metadata; receipt staging and foreign
attachment-link checks add behavior tests rather than treating snapshot regeneration as authorization proof.
See [the executor follow-up](sec2e-completion.md) for exactly what ran and what remains unverified. The open
consignment, credit-issuance and dunning review findings mean this PR is not a launch/security sign-off.

## AI #4 author matrix extension — sandbox acceptance (SEC-2f)

The author-run persisted matrix in [sec2f-sandbox-acceptance.md](sec2f-sandbox-acceptance.md)
adds 15 HTTP/PostgreSQL tests for live role/membership changes, administrative freezes/deletion,
binding expiry/closure, edited reviews, foreign parents, simultaneous receipt acceptance, replay,
assistant binding/assurance and the browser SQL boundary. It supplements highest-risk paths 3 and 4
above; it does not mark them independently audited or fully closed. Raw snapshots include both
books and draft overlays; the receipt control asserts exact book-minor-unit journals across
USD/JPY/KWD. API-key POST denials are explicitly scope-only. Effective local sandbox routine EXECUTE
grants and seven denied SQL statements are checked, not extrapolated to hosted privileges or all
internal policies. Sixteen automatic `relatedTests` navigation lists were refreshed; source revision,
policy/source fingerprints and manual reviewed-coverage were not changed.

2026-12-22 (#1500 review): `reauthorizeAgentCaller` now refuses when the live workspace row cannot be read, and
`executeAgentRead` applies the read limits again to the fresh row. Both are in `agentOperations.ts`, so the
whole-file fingerprint of its entries changed. The reviewed proposal-tool entries were re-pinned: the edit touches
only the read path, not any tool declaration or draft admission.

2026-12-22 (#1513 currency fixes): payroll command entries and two Plaid routes were re-pinned. `payroll.ts` gained
one documented refusal; `plaidRoutes.ts` now takes the book currency without a dollar fallback. Roles, scopes and
membership checks did not change.
2026-12-22 (#1513 payouts): the payout route entries and `integration.stripeconnectstart` were re-pinned. The route
takes the book currency without a dollar fallback and undoes a payment whose transfer was refused; the command gained
`payoutBankAccountId`. Roles, scopes and membership checks did not change.

2026-12-22 (#1513 records and access): item card save, account merge, tag change, vendor update, the portal and
signing error answers and the payout transfer changed. Re-pinned with the same roles and scopes. `vendor.update`
now alerts owners and records masked before/after bank details.

2026-12-22 (#1516): one pathless mount added in `securityMiddleware.ts` (`withoutServerFaultDetails`), so the two
reviewed records after it moved down one position, unchanged. The mount inventory is 112 (113 once #1504's workspace mount is merged in).

