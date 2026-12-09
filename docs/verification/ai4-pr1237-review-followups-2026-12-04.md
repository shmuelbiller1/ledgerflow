# AI #4 — PR #1237 accounting and delivery review follow-ups

Branch: `arena/6bfff051-ledgerflow`. This supplements the earlier PR evidence; it does not certify a deployment or a live mail/tax provider.

## Review changes

- **4842965841 — complete posting coordinates.** Consignment accruals retain invoice-line project/property/entity/location and item/vendor/source references. Settlement clearing, COGS variance, tax and AP are allocated from the authoritative source payable coordinates, including canonical split allocations. The final AP control balances each coordinate, avoiding independent-rounding penny imbalances.
- **4842965851 — immutable stock ownership.** Holdings and receive/return checks filter by vendor. A rack with supplier-owned historical moves cannot change supplier even at zero holdings; an invoice reversal therefore cannot turn A's restored units into B's stock. Canonical and aliased locations are checked.
- **4842965865 — historical cost and FX.** Reposting retains original unit cost/terms currency/base amounts in cohorts. Additional units use current terms; reductions consume original cohorts deterministically. Currency-changing additions require a separate sale instead of mixing terms. Existing ledger entries are reversed, not rewritten.
- **4842965928 — transactional credit issuance.** The issuance transaction re-reads invoice eligibility, customer, currency and aggregate issued credits. Standalone credits remain distinct. Real PostgreSQL SERIALIZABLE overlap permits one full credit and refuses the other with 409.
- **4842965938 — durable dunning.** A deterministic workspace/invoice/step claim commits before sending. Provider idempotency keys are supplied where supported. Pending/ambiguous outcomes block automatic replay. After 15 minutes, only a workspace owner can record provider evidence and reconcile delivery or authorize another attempt. Recovery uses the existing invoice-email protocol endpoint, is bound to the claim's invoice and is exercised over HTTP; mail transport is a test double, not live-provider acceptance.

## Worked figures

- JPY: six units at ¥2,200 accrue ¥13,200. Changing current terms to ¥3,000 does not reprice those six. A seventh unit makes ¥16,200; reduction to five preserves ¥11,000. The corresponding KWD figures are 132.000, 162.000 and 110.000 KWD.
- EUR terms in USD books: six × EUR22 × 1.10 = USD145.20 remains USD145.20 after terms become EUR30 and FX becomes 1.25. A seventh unit adds USD37.50, giving USD182.70. Five original units retain USD121.00. Unchanged units retain EUR terms after the rack's current currency changes.
- Source coordinates weighted 1:2 allocate a three-minor-unit accrual as 1 and 2. Both +1 and −1 minor-unit settlement variances retain account totals and zero net at every project × entity × property × location coordinate, in JPY and KWD.
- Real PostgreSQL concurrent credit drafts: two ¥10,000 (or KWD100.000) credits against one invoice issue exactly ¥10,000 (or KWD100.000) in aggregate; one succeeds, one returns 409.

## Executed locally

All SQL migrations were applied to an isolated PostgreSQL 17.12 test instance. No production database was used.

- Initial targeted selection: **63 passed, 0 failed, 0 skipped** (A-185, A-70, BF-05, E-50, A-183, live concurrency/recovery, quality/currency/refusals, authorization inventory and untested ratchet).
- Separate live SEC-13(j)/inventory/concurrency/consignment/dunning selection: **39 passed, 0 failed, 0 skipped**. Includes wrong-scope API keys and authenticated-role RPC RLS.
- Separate live SEC-2/SEC-5 selection: **10 passed** (workspace isolation, keys, step-up and outbound checks).
- Generated-command and server-source-boundary selection: **5 passed**. Final generated-command + built artifact/bundle selection: **19 passed**. Standalone source: **4,097,836/4,100,000 bytes**. No source ceiling was raised.
- Clean production build passed. Client gzip budgets: first load **316.1/360 KB**, all JS **3250.2/3300 KB**, max chunk **248.8/300 KB**, CSS **36.4/60 KB**.
- Standard root TypeScript check and touched-file ESLint (zero warnings) pass. Full ESLint completed with only the two existing allowed `any` warnings. An additional, non-CI `tsc -p tsconfig.node.json --noEmit` probe fails on unchanged Vite config inputs/target (TS6307/TS2802); this is not counted as a pass and neither config was changed.
- New Chromium receipt-entry/focus/escape regression: **1 passed**.

## Delivery protocol correction discovered by the broader suite

The full local run caught two additional command-migration assertions: a separate recovery URL would increase non-command write registrations. Removed that URL instead of increasing either ratchet or adding an exception. Recovery is now an owner-only state-machine operation on the existing invoice-email delivery protocol, with mandatory claim/invoice identity matching. For example, POST the following body to `/api/v1/workspaces/:workspaceId/emails/invoices/:invoiceId`:

```json
{"reconciliation":{"claimId":"the claim ID from the email log","sent":true,"evidence":"Provider confirms the recorded message was accepted"}}
```

This never sends mail. `sent: false` authorizes a later explicit send only after verified non-delivery. An active claim still cannot be released within 15 minutes. All three legacy email-protocol write sites remain visible to the unchanged command-migration ratchet; the protocol description now covers recovery.

Correction verification: **51 passed / 0 skipped**, including command-migration/protocol gates, live PostgreSQL concurrency/HTTP recovery (401/403/400/409/200), email delivery regression suites and both authz inventories. Root TypeScript and changed-file zero-warning ESLint pass. Both server artifacts were rebuilt; the generated/built-boundary selection is **19 passed**. The broader run completed: **9,529 tests, 9,511 passed, 3 failed, 15 existing skips**. Two failures were these now-corrected routing-policy assertions; the third was the unchanged 1,500 ms cold-module-import timing assertion in `report-speed-12m.test.tsx`. An isolated run also failed at 2,404.58 ms; an independent `git archive origin/main` tree reproduced the same timing assertion at 4,310.63 ms in this sandbox. Neither the test nor its budgets were changed. This is not a passing full-suite claim.

## Incoming review: parent invoice mutations and generated code

- **4844833023:** Parent invoice updates/deletes now read linked issued credits transactionally, including unapplied balances. A reduction below their full total, unissuing, deletion, or customer/currency change is refused with 409 and a correction workflow. JPY/KWD tests prove every refused mutation leaves invoice/postings unchanged and that voiding an unused linked credit first permits a subsequent reduction. Real PostgreSQL overlaps a ¥10,000 invoice reduction to ¥5,000 with issuance of a ¥8,000 waiting credit (KWD100.000 → 50.000 versus an 80.000 credit): exactly one commits and the other returns 409, preserving the invariant in either order.
- **4844620669 (CodeQL):** Removed the command-name-data interpolation from the generated schema-name module entirely. Its type imports `RegisteredCommandName`; its runtime derives names from the registry. No command name is embedded as executable TypeScript at the flagged site. The generated-artifact parity tests pass; remote CodeQL re-analysis is still required.
- Receipt parsing/staging controls now load lazily only after pressing Receipt inbox. The lightweight launcher stays inside Record Bill. The real nested-dialog focus/escape test passes after this change.

Final combined correction selection: **71 passed / 0 failed / 0 skipped**, covering parent/credit concurrency, consignment, dunning/email/recovery, both command-routing assertions, inventories/ratchets, generator parity and bundle boundaries. Root TypeScript and all changed-file ESLint (zero warnings) pass. A fresh production build, **19** generated/built artifact assertions and unchanged client/server budgets pass.

## Browser limitation and CI handoff

The earlier CI screenshot changes came from an extra purchases-header button and invoice-row action. The purchases and sales list sources now match `origin/main` byte-for-byte. Receipt inbox is still reachable from **Record Bill → Receipt inbox**, and draft credit remains on the invoice detail page. The PR description must reflect those entry points.

The three existing screenshot assertions still differ locally with sandbox Chromium 158 (the lockfile's Playwright expects Chromium 159), missing externally fetched fonts and different system-font fallback. Inspected diffs affect text across shared chrome as well as the page, not only the feature. **This is not a local screenshot pass.** No screenshot, threshold, quality allowance, test skip or bundle ceiling was changed to mask a regression. Remote browser shard **5/5 passed in 5m57s** on `c6c37e4d` (run **48113382596**, job **147645297342**), confirming all three previously failing screenshots without rebaselining. Browser shard 1/5 also passed. Subsequent server/protocol/parent-credit and lazy-launcher changes still require their own final-head CI confirmation.

SEC-10 default-on remains an owner decision. Government tax/simulator integrations remain externally gated; none is claimed verified here.

## Final-head CI and legacy workflow follow-up

Run **48120346071** on `2b3df9ff` passed production build, lint/type/database rules, Sonar and CodeQL ("No new alerts in code changed by this pull request"); all review threads resolved. The formerly failing browser shard **5/5 passed again in 4m29s**. Unit shards 2/4, 3/4 and 4/4 passed.

Unit shard 1/4 and KWD shard 2/3 found a legacy test expecting an invoice deletion to orphan its issued linked credit. The test now verifies the intended correction workflow, not a weaker guard: first deletion returns 409 with unchanged invoice/postings (USD220.00 A/R); voiding the unused USD110.00 linked credit restores USD330.00; a distinct, legitimate standalone USD110.00 credit remains; deleting the corrected invoice reverses its USD330.00 entry, preserving the original final **−USD110.00** standalone balance and deletion audit. Closed-period deletion and applied-credit protections remain asserted.

The production guard is unchanged. Latest combined selection: **78 passed, 0 failed, 0 skipped**. Separate JPY/KWD-environment runs of the legacy/credit/concurrency selection: **12 passed each**, no skips. Root TypeScript and zero-warning ESLint on the changed test pass. The full earlier local run and independent main timing limitation above remain accurately reported; no new full-suite pass is claimed. Final test-only follow-up still needs its own CI completion.

## Merge reconciliation with main 871d1734

Both coordination histories and authorization-test evidence are preserved. The 1,261 authorization surfaces retain their IDs, policies and details; reviewed coverage reports no problems. Upstream exact Flo admissions remain, while `inventory.consignmentmove` stays denied and is explicitly classified in the exhaustive inventory (245 registered / 140 admitted / 105 denied).

The merged server source initially measured 4,107,867 B, above the unchanged 4,100,000 B limit. Shared immutable Zod field validators and pure complete-schema factories remove duplicate and unused construction, without changing validation. All **35 exported schemas** were compared against the pre-refactor source: exact input and output JSON schemas match. New tests cover required/optional/default differences, JPY/KWD document bounds, signed journal values and unused-schema tree shaking. Final source measurement: **4,098,899 B**. Production build and unchanged client budgets pass: total JS **3,247.5 / 3,300 KiB** gzip.

Merged targeted selection: **119 passed / 0 failed / 0 skipped**. Separate JPY and KWD selections: **14 passed each**. Root TypeScript passes with a 3 GiB Node heap (the first default-heap attempt exhausted memory); zero-warning ESLint passes for all merged source/test files. Generator parity, authorization ratchets, Flo boundaries, PostgreSQL credit/concurrency/consignment and receipt readiness are included. This is not a full-suite or final-head CI claim.

Main advanced to 08d64ba1 during validation; its Gmail-inbox integration will be reconciled locally before the next push, not pushed as a partial known fix.

## Final merge reconciliation with main 08d64ba1 (Gmail pilot)

Main advanced while the first merge was being checked. Its three Gmail connection commands and provider guards are retained. Conflicted generated schemas/manifests were **regenerated from the merged registry**, not resolved by dropping either side. The CodeQL-safe runtime schema-name generator remains intact. The merged registry has **248 commands: 140 admitted / 108 denied**; all three Gmail connection commands and the branch consignment command are explicitly denied in the exhaustive Flo inventory. SEC-13's independent fixtures retain both sets of commands; its count assertions cover 226 workspace-scoped and 22 person-scoped commands.

The additional upstream server code initially reached **4,129,580 B**, above the unchanged source limit. `src/lib/validation.ts` now shares Zod's namespace across production schema modules; 125 namespace-import-only edits were mechanically compared to the merge index, and the schema file is separately checked for exact JSON contract parity. The shared namespace uses the **same original Zod constructors/functions**, with explicit identity assertions, not a replacement validation layer. The static ISO table uses compact delimited rows: **all 179 currency objects compare exactly equal** to the original, and the existing independently pinned SHA-256/static-table test passes unchanged (including numeric-code leading zeroes, JPY/KWD digits and null units). No currency values, validators, policies, financial calculations or quality limits changed.

Authorization inventory: **1,267 surfaces**, identical ID set, policies and details to the automatically merged inventory. Manually re-reviewed import-only fingerprints for 496 existing assertion associations after proving those invariants; preserved test mappings, assertion text and review provenance. Reviewed coverage problems: **[]**. Generated-artifact parity passes.

Final checks for this merged tree:
- **159 passed / 0 failed / 0 skipped** in the combined targeted selection, including live PostgreSQL SEC-13 checks across all 248 commands, new Gmail pilot tests (mocked provider), Flo admission/replay boundaries, receipt readiness, credit/consignment/concurrency, authz ratchets, generator parity, static-table equivalence and server/serverless bundle boundaries.
- Separate **JPY and KWD: 14 passed each**, no skips; final schema/constructor-identity assertions **2 passed**.
- Root TypeScript passes (3 GiB Node heap); ESLint passes with zero warnings on all **138** merged/modified non-generated TypeScript files, plus the final added constructor assertions.
- Node 24 production build passes; unchanged client budgets pass (**3,248.5 / 3,300 KiB** total JS gzip).
- Final server source: **4,099,236 / 4,100,000 B**. Only 764 B of headroom remains; future features need further real size reductions rather than a raised limit.

No full-suite/final-head GitHub CI pass or live Gmail/provider/government certification is claimed. SEC-10 owner-default and external-provider gates remain unchanged. PR #1237 is not merged by this agent.

## Red-CI reconciliation and self-audit (main 2e2c7c15)

The failing-head CI run was **48133956240** on **41a97ffd**. Inspected annotations identify two causes: A-183's visible attachment preview sometimes missed Escape before its passive effect installed the listener, and the filtered Vercel context exceeded its unchanged 20 MiB limit (20.05 MiB). Currency/time-zone failures repeat those same assertions; the accounting/coverage job failed its prerequisite `Require every part to pass` step, before coverage collection. All five browser shards passed on that head. This is not final-head CI evidence.

Merged main **2e2c7c15b3286dbd14adebd3396c1d349d26f542**, resolving all eight conflicting files without discarding upstream work. Flo is exhaustively checked at **248 registered / 138 admitted / 110 denied**, retaining upstream admission restrictions and the branch's consignment denial. Upstream deployment-context exclusions are preserved and the original context-boundary assertions pass. No CI gate, test allowance or bundle budget was relaxed by this follow-up; `perf/budgets.json` matches upstream main exactly.

Self-audit corrections:
- Dialog keyboard ownership and the current close callback now install in layout effects. A new regression dispatches Escape from a later layout effect: it failed before the correction and passes afterward. Existing nested-dialog and focus-return assertions remain.
- Staged attachment preview lifetimes now survive StrictMode's setup/cleanup replay, discard older reads, and invalidate pending reads when dismissed or removed. Controlled out-of-order reads prove an older image cannot replace the latest preview or reopen a dismissed dialog.
- Receipt digest/save and file-upload lifetimes bind to account, workspace and sample session. Away-and-back switches permanently invalidate the action, with an abort signal forwarded to the command request. Receipt UI drafts remount on identity/book changes; a late upload cannot overwrite newer manually edited text. An abort is not a claim that an already accepted server save can be rolled back.
- Draft-credit creation refuses a different-book invoice, rechecks scope after number allocation, rereads the latest loaded credits, and prevents stale completion from navigating. The existing document transport and transactional server validation remain authoritative; no client cache is treated as complete financial history.
- Dunning's transaction checks the canonical fresh invoice snapshot against the one used to prepare the email, not only amount and due date. A changed buyer with the same balance/date is refused in JPY/KWD cases. Reconciliation fails closed for missing, malformed, future or too-young claim timestamps.

The merged server source initially exceeded its unchanged **4,100,000 B** budget. Shared exact refusal descriptions, frozen role sets and identical immutable Zod primitives remove duplication; compact EU VAT rows preserve the pinned canonical static-table digest. **All 316 generated command artifacts compare byte-for-byte with the pre-optimization snapshot**, including input schema ordering. Permanent primitive-equivalence tests compare exact input/output JSON schemas, parsed values and error issues across undefined/null, trimmed/empty strings, length boundaries, integer bounds, nonfinite values, day shapes and slash refinements. Constructor identity and unused-schema tree shaking remain tested.

Authorization reconciliation retains **1,267 surfaces** with exactly the same IDs, policies and details as the merged inventory. **510** changed-source assertion fingerprints were re-reviewed after those invariants and generated contracts were checked. Coverage retains all **1,265** upstream associations plus branch-only consignment, and six branch-specific evidence improvements (receipt/vault, email reconciliation and strict forbidden statuses). Original test ordering, assertion text, review revisions, reviewer notes and deployment-unverified flags are preserved from the relevant parent, not fabricated by regeneration. Coverage problems are **[]**; this is not deployed-policy certification.

Local evidence for this tree:
- Combined **329 passed / 0 failed / 0 skipped** across 50 test files, including live PostgreSQL SEC-13 run/preview boundaries across all 248 commands, Flo admission/replay/undo subsets, credit/stock/concurrency, receipt/readiness, dunning, dialog/StrictMode races, generated artifacts and built/serverless boundaries.
- Separate **JPY and KWD: 25 passed each**, no skips, for document/credit/concurrency/dunning/async cases.
- After adding primitive-equivalence coverage and preserving parent review provenance: **22 passed**, including both authorization inventories/ratchets and all three schema-sharing tests.
- Root TypeScript passes (3 GiB heap); merged/modified TypeScript ESLint passes with zero warnings. Production build passes on Node 24. Live PostgreSQL RLS checks report **ALL RLS TESTS PASSED**.
- Source bundle **4,099,509 / 4,100,000 B** (only **491 B headroom**); production client **3,251.8 KiB** total JS gzip, below both the earlier 3,300 KiB ceiling and upstream's current budget. Source/built boundary and client budget checks pass without changing their limits.

GitHub review threads were refreshed during the audit: none unresolved. A fresh final-head CI run is still required after the complete batch is pushed. No full-suite, external-mail/provider, government simulator or SEC-10 owner-gate approval is claimed; AI #4 does not merge this PR.

The full repository lint command also completed: TypeScript passed, and ESLint reported **0 errors / 2 existing warnings** (`supabaseAuth.ts`, `db/pg/values.ts`), within its unchanged two-warning allowance. Both new/extended regression files separately pass zero-warning ESLint. A final regeneration comparison still reports **316 byte-identical artifacts**.

## Fresh CI feedback on f720318d: explicit legacy callers and animated focus return

Fresh run **48345123236** passed production build, lint/types/database rules, CodeQL, Sonar, cross-engine security, browser shards 2/4/5, and multiple unit/timezone/currency shards. It then ended **cancelled**, with these observed failures (not a green CI claim):

1. Upstream's new PQ-3 exact HS256 migration manifest had not inventoried two existing branch test callers. Added `security-sec13-forbidden-status.test.ts` to direct signers and `ai4-review-concurrency.test.ts` to indirect `startLiveApiServer` callers. The direct-signer documentation count is now 13. Production's zero-caller restriction, exact manifest comparisons, asymmetric-only algorithm policy and live-removal preconditions are unchanged.
2. Browser shards 1/3 exposed a regression from the earlier layout-effect move: budget drill-down and reconciliation review did not return focus. Reproduced the actual budget browser assertion locally and instrumented focus calls: layout cleanup focused the opener, then React's mutation-phase selection restoration focused the still-connected animated-exit control again. Keyboard listeners, dialog registration and focus entry remain before paint; only return-focus cleanup runs in a separate passive effect, using the opener captured at entry. This retains the immediate-Escape correction without competing with React's selection restoration.

Added a deterministic retained-exit DOM regression. It **fails against f720318d's hook** (`Exit control` focused instead of opener), and passes with the split lifecycle. No browser assertion, screenshot, retry count or tolerance was changed.

Follow-up validation:
- **45 passed / 0 failed / 0 skipped**, including the new focus regression, immediate Escape, StrictMode/out-of-order previews, receipt/scope races, unsaved forms, both PQ-2/PQ-3 suites, strict forbidden-status HTTP checks and real PostgreSQL credit concurrency. The first local combined invocation omitted the database URL and skipped five existing PQ-2 DB cases; the final run supplied it and all 45 executed.
- **14 real Chromium browser tests passed**, including both CI-failing tests, receipt entry, feedback focus return, named invoice/customer/bill/vendor/credit dialogs and their accessibility checks, estimate accessibility, chart-template desktop/phone and reconciliation wizard. The sandbox browser version is not the CI browser version; this is local functional evidence, not screenshot-baseline certification. Generated evidence screenshots were restored, not committed/rebaselined.
- Root TypeScript, changed-file zero-warning ESLint, a fresh Node24 production build and unchanged client budgets pass (**3,251.8 KiB** total JS gzip). No server code changed in this follow-up.
- Main remains **2e2c7c15** and no unresolved review threads appeared. The complete correction batch needs its own fresh-head CI; no merge or external/SEC-10 certification is claimed.

## Latest-main reconciliation and second self-audit (`f0310065`)

The previously pushed `4823727a` completed CI run `48351365018` successfully. Main then advanced to `f0310065840e96204d26b07f965a85af43650547`, producing fresh conflicts; that older green result is not verification of this merge.

### Conflict and security review

- Resolved all 264 index-unmerged paths. Rebuilt generated command artifacts from the reconciled registry rather than picking stale generated output. The hand-merged command implementations preserve upstream transaction-local template replacement/removal, staged IDs, branding writes and rate behavior, as well as this branch's shared role/refusal contracts.
- Preserved upstream first-month checklist merge/no-op behavior and sign-in refusal metadata. Checklist tests cover two devices, cross-book retention, idempotent marks and caller-owned profile identity.
- The exhaustive Flo inventory is **248 registered / 147 admitted / 101 denied**. `inventory.consignmentmove` remains explicitly excluded; the upstream template/branding/rates, query messaging, opening-balance and standard-cost admission changes are retained, not silently backed out to make the merge easier. The targeted PostgreSQL suites exercise their actual admission/review/replay/refusal boundaries. This is not independent approval of every upstream feature or provider behavior.
- Authorization reconciliation preserves all **1,267 surface IDs/policies/details** and the **1,266 reviewed entries**, including original review provenance and the branch's intentional overrides. Updated source fingerprints reflect the reviewed merge and exact primitive extraction; strict reviewed coverage is empty. No policy exemption or gate was added.

### Real source reduction, not a higher ceiling

The merged source initially measured **4,115,098 bytes**, above the unchanged **4,100,000-byte** ceiling. It now measures **4,099,747 bytes** (253 bytes of headroom). This remains very tight; future changes need genuine reductions rather than another increase.

- Factored the three duplicate business-template constructors into `businessTemplateRows.ts`, with readable fixed-column static rows. Existing canonical digests still verify every expanded template; numeric positions/weights remain numbers and account codes remain strings. Empty optional config columns represent the original absent values. Before conversion, all data was checked for delimiter/newline/escape ambiguity and finite numeric values.
- Reused 13 additional exact Zod primitive definitions in 101 files that already import the shared validation module. An AST reverse-expansion audit reconstructs **all 101 original source files exactly, excluding import syntax only**. All **35 exported schema input/output contracts** are unchanged, and all **316 generated command artifacts** match the pre-extraction merged-tree contents byte for byte. The shared-validator regression compares parsing, defaults, boundaries, refinement errors and input/output schemas against the original expressions. No validation was weakened.
- Compacted only the 12 static payroll bracket row literals, not the calculations, rates, dates or sources. Deep comparison against the pre-edit merged module confirmed all three full exported tables are identical. Added pinned pre-edit export hashes alongside the existing static-table regression, plus ran the independent payroll worked-figure tests. These hashes were captured before changing the representation, not generated from replacement outputs as a new expected result.
- Ran the currency scanner's tightening operation after deduplication. The existing counts decreased; no accepted-pattern count increased and no new exception was added.

### Verification on the reconciled tree

- **570 passed / 0 failed / 0 skipped**, 77 selected test files, sequential Node 24 run with fresh built output and isolated PostgreSQL. Includes all prior review selections, new-main changed tests, live SEC-13 route/command/RLS matrices, Flo admission/replay, opening-balance/standard-cost worked figures, consignment, dunning/concurrent credits, async UI identity, checklist/readiness, financial reports, generated artifacts, static equivalence and source/serverless/deployment boundaries.
- The earlier parallel attempt had a screen timing failure while full-repository lint competed for CPU. The unchanged timing test passed alone, then the entire selection passed sequentially. The initial overlapping build was killed by sandbox resource pressure; the isolated fresh production build succeeded. Neither failure was converted into a skip or a wider threshold.
- Real Chromium browser follow-up: **14 passed**, including the prior dialog focus failures, nested receipt inbox, accessibility checks, phone budget feedback and reconciliation language. No screenshot baseline or browser assertion was changed. This is the local Chromium executable, not independent cross-engine certification.
- Additional currency-selected dunning/credit/limit tests: **13 passed in JPY and 13 passed in KWD**, zero skips. The live concurrency and consignment tests independently exercise both currencies.
- Root TypeScript passed. Changed-file ESLint passed with zero warnings; full ESLint reported only the two existing allowed `any` warnings, zero errors. Live PostgreSQL RLS script reported **ALL RLS TESTS PASSED**.
- Fresh Node 24 production build and unchanged performance-budget check passed: first-load **319.4/360 KiB**, total JS **3253.4/3310 KiB**, maximum chunk **229.9/300 KiB**, CSS **36.4/60 KiB**. No budget/ceiling file was changed by this reconciliation.

Final-head GitHub CI and new bot feedback must still be checked after the complete batch is pushed. Provider/government and SEC-10 owner verification gates remain open; AI #4 does not merge its own PR.

### Final non-application main update (`174e073b`)

Main advanced once more during the completed validation batch. Integrated `174e073b2478c36d68f5c5bb01e64b10f37b2afd` without conflicts: only coordination/agent documentation and the CI affected-test selector changed (six files; no application, schema, migration or bundle input changed). The selector now follows data-file dependencies and uses the upstream non-backtracking import pattern. Its **9 tests passed**. The application tested above is unchanged by this final merge.

## Further main movement: currency ratchet and CI draft tiers (`adfe2024`)

Main advanced again after `45383013` was pushed, making that head conflict with `adfe202491e7cc846d7f39a3bacc4f665bcffda7`. Resolved the four generated-evidence conflicts (currency baseline/sites and authorization inventory/review coverage), preserving both main's actual currency fixes and this branch's lower counts. The intercompany implementation auto-merged: retained main's fail-closed missing-currency checks and normalized commit-time currency revalidation together with the branch's exact shared schemas.

- Currency counts now: USD fallback **211/239**, missing-currency **7/292**, fixed-hundred **96/69**, fixed-two-decimals **49/18** (owner/screens). Counts are no higher than either applicable parent; no exception added.
- Preserved **1,267 authz IDs/policies/details**, **1,266 review entries/provenance**, strict coverage empty. Exactly one additional fingerprint changed, the reviewed `journal.intercompany` implementation. No authorization policy changed.
- Kept upstream CI draft/ready behavior exactly as merged; no workflow change relative to main. **68 CI-selector/cancellation/scope tests passed**, plus touched-file ESLint and root TypeScript.
- Fresh Node 24 production build and unchanged budgets passed: server source **4,098,803/4,100,000 bytes**; total client JS **3254.1/3310 KiB**, first load **319.4/360**, maximum chunk **229.9/300**, CSS **36.4/60**.
- **229 passed / 0 failed / 0 skipped** across 35 impacted financial/currency/command/authz/generated/bundle tests. Three legacy audit suites require the exact dedicated loopback database fixture (`55439/lf_test`); provisioned a separate isolated PostgreSQL instance, applied every migration and ran the complete selection there so those tests genuinely executed rather than counting their original gated run as coverage. Includes intercompany eliminations, historic aging and Form 856 void/zero-certificate behavior.
- Additional changed-upstream selection: **47 passed in JPY and 47 passed in KWD**, including the real-database W3/W4 worked figures. Preliminary no-database runs are superseded by these zero-skip live runs.

The prior 570-test/14-Chromium evidence is for `45383013`; these new tests/builds validate this additional main merge. Final-head CI must complete independently. No own-PR merge, provider certification, gate relaxation or test quarantine.

## Recurring-conflict root cause and PR-size reduction (`c3a505a7`)

The next main merge added the G-17 vendor link commands/tables and CI shard planning. It produced **297 conflict paths**, almost entirely generated command files. Rather than continue resolving that global churn unchanged, this batch fixes its cause:

- The generator numbered shared fragments by their position in one globally sorted list, and numbered manifest imports by global command position. Adding an unrelated command shifted identifiers throughout other areas.
- Restored main's readable generator output/exports, removing this branch's generated-format compaction divergence. Added a frozen compatibility seed for the **324 existing fragment IDs and 249 existing command aliases** from main. New fragment IDs are full SHA-256s of canonical content; new command aliases use their unique validated command names. Neither depends on list position, a Git checkout, an external service or previously generated files. The seed is an explicit build input retained by `.vercelignore`.
- New regression registers two previously unknown commands ahead of the existing list, introduces a new shared schema, and verifies every existing per-command schema and area manifest remains byte-identical. Unregistering them reconstructs all original artifacts. **Fails with the old main generator, passes with this change.** Existing generated-contract tests independently compare every expanded schema/metadata entry against the live registry.
- Compared with latest main, generated schema/manifest changes dropped from **314 files in the preceding PR diff to 9**. The overall PR diff dropped from **567 to 267 files** at this reconciliation checkpoint. No stock, credit, delivery or authorization fixes were discarded to reduce that count. Real edits to the same shared files can still conflict; this removes positional renumbering, not every possible merge conflict.

Merged the new vendor portal commands while keeping both those commands and supplier-owned consignment outside Flo. Exhaustive counts are **250 registered / 147 admitted / 103 denied**. Preserved the new migration and pinned authorization policies, original review provenance, and all branch security/financial safeguards. Inventory is **1,271 surfaces / 1,266 reviews**, strict reviewed coverage empty; the four new surfaces are inherited from main, not newly independently certified here.

Validation: **89 tests passed / zero skips**, including the real migrated PostgreSQL G-17 link/RLS suite, the full 250-command SEC-13(j) matrix, live concurrency, consignment, Flo admission, generated/stable-ID contracts, authz, static-table/schema equivalence, deployment context and server/serverless boundaries. Also **59 CI-script tests passed**, root types and touched-file zero-warning ESLint passed. Fresh Node 24 build and client budgets passed: **3255.4/3310 KiB JS**, **319.4/360** first-load, **229.9/300** largest chunk and **36.4/60** CSS. Server source is **4,121,034 bytes** against main's inherited 4,200,000-byte ceiling (raised upstream in #1279, not by this fix). No ceiling was increased here. Filtered deployment context is **20,950,638 / 20,971,520 bytes**, including the compatibility seed; headroom is narrow.

Applied only the new upstream migration to the already migrated isolated `55439/lf_test` database. An attempted full fixture setup was non-idempotent (`lf_rules` already exists); it is not counted as a successful fresh setup. No hosted database was modified. An early context-size run over the still-unmerged Git index double-counted conflict stages; after resolving/staging the index and including the seed, both the standalone deployment checks and the final full selection passed without changing the limit.

Final-head CI and independent review remain required. No own-PR merge or provider certification.

### Final conflict-free refresh (`c55d40c4`)

Integrated `c55d40c4f30eb7d253d8978676a50e85bc35104a` before pushing the completed batch. This merge was **conflict-free**, including the authorization inventory. Retained upstream F-9 cash/deposit/transfer/opening-document guards, Flo UI tests and bank/tax endpoint suites. Ran their affected selection plus generated/stable-ID, authz and deployment checks: **59 passed / 0 skipped**. Root types and touched-file ESLint passed. Fresh production build and unchanged budgets passed again; final client JS is **3256.5/3310 KiB**. Final filtered deployment context is **20,952,650/20,971,520 bytes**. The schema/manifest diff remains **9 files**, the overall diff **267 files**. The preceding 89-test result covers the G-17/security/generator reconciliation; this additional selection checks the subsequently merged UI/report changes. Final-head GitHub CI remains pending, not claimed green.
