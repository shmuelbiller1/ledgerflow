# SBX-1 review editing and five-location proof (Sections A and B)

This file records the Section A baseline and the Section B proof for the blueprint
"LedgerFlow as the accounting system for AI agents" (tracking issue #1470). It is documentation of
local evidence only: no production database, hosted deployment, Stripe, price or permission change.

Validated code revision: `43f335fa89e73690694da64294074aa648600f57` (21 Dec 2026, after the final
rebase onto `main` at `e55c2b459d1ad51c948be78bbe04542ccf74e723`, which includes merged PR #1466,
the docs refreshes and the final re-review follow-up fix).
GitHub CI run [`50907571603`](https://github.com/shmuelbiller1/ledgerflow/actions/runs/50907571603)
completed successfully: 27 CI jobs passed, 4 skipped, 0 failed; CodeQL, Schemathesis and SBOM checks
also succeeded. Earlier runs
[`50898387020`](https://github.com/shmuelbiller1/ledgerflow/actions/runs/50898387020) and
[`50893484647`](https://github.com/shmuelbiller1/ledgerflow/actions/runs/50893484647) were green
before the final rebases. The first CI run on `744ca5692` exposed an array-index key, two lint
suppressions, two raw document SQL queries, one unreviewed read-only POST route and raw stored dates
in the editor; commit `f254940e2` fixed those causes. The 14 original CodeRabbit findings were fixed
in `1b931a2f5`; the re-review follow-ups (stable editor across review-changed moves, split/item line
controls, Chromium Escape coverage, delivery fallback, and failed-bill effect edits staying in
recheck) were fixed in `edfaae031`; the line-control follow-ups (invoice quantity/rate consistency,
untouched unnamed splits, and preserving inventory item quantity with a whole-cent refusal) were
fixed in `7e5641b51` and `43f335fa8`. Each comment was answered on PR #1476. The authz inventory was
regenerated after the #1466 rebase with the repository recipe.

## A01 — baseline and branch coordination

- Base `main` at the start of this branch: `67b27a2900f537a2c879000009f894156a904763`; rebased onto `ed16351c0f7f2f790fc03573b5a1d2e4c8834cb6`, then `608f04b91397954932f218e9ea1406133438954c` (PR #1475 and #1474), then `35fd026ee4d715965d297fd341e179a3abf79638` (PR #1478, docs/OPEN refresh), then `3e37e75e3e87e7d359914d00783a008a5eec3e31` (after merged PR #1466 and docs refresh) and finally `e55c2b459d1ad51c948be78bbe04542ccf74e723` (docs-only main refreshes #1486/#1488/#1490, I18N plans and TRACKER) with no remaining conflicts. The only rebase conflict was `docs/security/authz-inventory.json`, resolved by regenerating the inventory from the rebased tree with the documented recipe; the final docs-only rebase did not change code or the inventory. After that rebase, `main` advanced only by the docs/OPEN refresh #1491 (`f6f5cba96`), which touches no code and creates no conflict.
- Validated tests/CI code revision: `43f335fa89e73690694da64294074aa648600f57`. No PR #1466 or #1467 branch was touched.
- PR #1466 (`arena/0a2c8194-ledgerflow`, Flo quality) belongs to an external agent and was not
  messaged, pushed to, or conflict-resolved. Its fetched head is
  `40223657fc2fa9f97bf4d6bcd70c8f1a5293e418` (the blueprint/issue text names `8ea37313`; this
  discrepancy is recorded, not resolved here).
- PR #1467 (`feat/commercial-pricing-admin-invoice`) is waiting on Shmuel and was not pushed to;
  head `3cc4d130a412d377dcf60411a3f25b408970f809` matches the brief.
- The 17 shared paths named by the blueprint include `server.ts`, job registry/schedule files,
  route/access inventories, `package.json`/`package-lock.json`, generated command artifacts and many
  component/test files. This change touches only the sandbox review surface: the three files PR
  #1466 also edits are kept compatible by keeping both step ID and execution attempt ID (attempt
  fields untouched), adding only an optional preview field (`originalInput`) and new person-only
  routes. A rebase onto PR #1466's final sandbox files is expected if it lands first; derived files
  are regenerated with the repository tools (`npm run ui:inventory`, command generator only if
  command artifacts change).
- This change adds no production migration.

## A02 — disposable PostgreSQL baseline and final tests

Baseline before edits (disposable embedded PostgreSQL 19 at `127.0.0.1:55432`, migrations applied
with `npm run db:test-setup`): 43 executed, 43 passed, 0 failed, 0 skipped across the focused
sandbox review/DB/route/admission/FLO-15/screen files.

Final focused unit/DB suite at `43f335fa8` (including the new pure planner/contract tests, the
five-location DB proof, the edit-many/rollback proof, the #1345 regression, the failed-bill recheck
regression, the invoice quantity/rate consistency and inventory-linked item refusal tests, the
unnamed-split location-only edit test, and the review-screen editor tests): **98 executed, 98 passed,
0 failed, 0 skipped**.

Final browser suite at `43f335fa8` (Chromium headless shell, Vite dev server, fictional data):
`e2e/sandbox-review-five-locations.spec.ts` (9 tests, including the five-location scenario and the 8-cell
baseline matrix), `e2e/sandbox-review-flo15.spec.ts` (4 tests) and
`e2e/sandbox-review-keyboard.spec.ts` (4 tests, including Preview over a dirty editor and Escape
and Cancel locked during a pending save): **17 executed, 17 passed, 0 failed, 0 skipped**.

Verify/ratchet set at `43f335fa8` (quality, commands baseline, sandbox SQL baseline, H-8 date display
guard and editor): **21 passed**. Authz/inventory/ratchet/frontend-inventory suite, run together with
the planner test: **52 passed total** (44 authz/inventory plus 8 planner), 0 failed, 0 skipped.
`npm run lint:types` passed and focused ESLint reported 0 errors and 0 warnings.

## A03 — #1371 and #1345 checks (status: partial)

- **Status:** partial. #1345 is verified with real PostgreSQL evidence; #1371 cannot be verified on
the hosted database from this environment, and no hosted migration was replayed.
- **#1371 (assistant turn execution migrations):** the definitions are present in
  `supabase/migrations/20261210100000_assistant_turn_executions.sql`,
  `20261210110000_assistant_turn_key_scope.sql`, `20261210120000_assistant_turn_live_scope.sql` and
  `20261210130000_assistant_turn_abandoned_state.sql`, and `supabase/migration-checksums.json` lists
  those versions (10 Dec). The hosted migration versions in the issue text
  (`20261215213913/15/19/23`) cannot be checked from this environment and no migration was replayed.
- **#1345 (Flo draft invalidated by ledger-health row writes):** the existing SQL-version test
  remains, and a real pending-bill rollout test now updates the live workspace `ledgerHealth` row,
  verifies the review revision/state stay unchanged, then changes workspace currency and verifies
  the review is invalidated without a live write.

## A04 — fictional browser baseline and remaining gaps

Screenshots under `docs/design/SBX-1-baseline/` are from the five-location fixture at:

- desktop 1280×900 and mobile 390×844;
- English LTR and Hebrew RTL (`dir="rtl"`, Hebrew UI store language);
- light and dark themes (`html.light` / `html.dark`);
- before acceptance and with the receipt after accepting all five.

Baseline findings in the captured fictional states:

- Desktop English light: summary, Ready (4), Needs your input (E-105, missing location), Duplicates
  (E-102, same evidence) and the trial balance with the draft applied are readable in one column.
  The repaired state shows `Accept all 5 ready · $720.00`; the post-accept view shows the receipt
  with accepted records, payable `$720.00`, paid `$0.00`, cash effect `$0.00`, the duplicate skipped
  and no external delivery.
- Mobile 390 in English and Hebrew RTL has no horizontal document overflow; step actions wrap, and
  the summary and trial balance remain usable. The scope of the controls stays inside the viewport.
- Dark theme keeps the documented tokens (`--surface`, `--text`, `--muted`, `--line`, `--brass`).
- Remaining gaps documented from the baseline (not blockers for this PR):
  - Storybook/visual-regression baselines for this screen are not added; the screenshots here are
    local Chromium/DejaVu-font evidence, not pixel comparisons, and CI fonts may differ.
  - Native checkbox controls at 390 px inherit the app's 44 px touch rule and can render as large
    native squares in dark mode; they are functional and labelled, but a custom shared checkbox
    visual would be a design-system follow-up.
  - Mixed-direction content (Latin command names and document IDs inside Hebrew rows) is readable
    with `<bdi>` around identifiers, but a full Hebrew data fixture would give better RTL typography
    evidence.
  - The receipt lists raw record IDs (UUIDs in real data); a friendlier linked record summary is a
    follow-up, not part of this proof.
  - Browser coverage was run locally with a manually provisioned Chromium headless shell and
    user-space libraries; GitHub CI remains the merge gate.

## Five-house proof at the validated revision

Fixture: five fictional bills (`E-101` to `E-105`) plus one duplicate of `E-102` that carries the same
protected source evidence. `E-105` starts without a property.

- Before the fix, the plan shows 4 ready bills and `$540.00`; the duplicate is excluded and `E-105`
  is in Needs your input (`dimension-required`, "Choose Location").
- The location-only edit gives `E-105` the correct location in the fixture ("Location 5"); the plan
  then shows **5 ready bills** and **`$720.00` payable**.
- Accept all five writes **5 live bills**, **5 transactions**, **AP `-$720.00`** and **cash `$0.00`**.
  The receipt returns **`$720.00` payable**, **`$0.00` paid**, accepted records/steps and the skipped
  duplicate reason. **No live write exists before acceptance.**
- A repeated accept with the old revision returns `review-changed` and writes nothing twice.
- Evidence: pure planner test (`src/tests/sandbox-review-plan.test.ts`), real disposable-PostgreSQL
  test (`src/tests/sandbox-review.test.ts`: "five-location proof: duplicate stays excluded, fixing one
  property makes 5 ready, accepting all records $720 payable and $0 paid with a receipt") and browser
  test (`e2e/sandbox-review-five-locations.spec.ts`: "five-location case: correct one location, accept all
  five, $720 payable / $0 paid receipt, no live write before acceptance"). All passed at `43f335fa8`.

## B01–B15 — five-location proof and implementation map

- **One server calculation:** `src/server/commands/sandboxReviewPlan.ts` classifies steps, finds
  exact/probable duplicates, applies the two-step high-risk gate, computes transitive prerequisite
  closures and amounts, and builds both the display plan and the explicit selection plan. The
  review screen and `applySelection` use the same function.
- **Typed editor:** `src/components/ledger/SandboxStepEditor.tsx` edits bill, invoice and journal
  proposals using shared controls and the shared money input, including explicit split-line controls
  for multi-split bills and item-line controls for invoices. It stays mounted in one stable slot
  across category moves so a `review-changed` refresh keeps unsaved text. It sends the merged full
  input and revision only to `PUT /api/v1/workspaces/:workspaceId/sandboxes/:sandboxId/steps/:stepId`;
  protected source identity, workspace and record IDs are refused, and the original proposal is kept
  in `preview.originalInput`.
- **Fresh decisions:** a property-only bill edit (compared with the input it replaces) keeps the
  recorded figures and becomes ready; other edits that can change effects stay `needs-recheck`,
  including an effect-changing edit to a previously failed bill or invoice. Live changes still
  require explicit confirmation.
- **Bulk edit and reorder:** `POST .../steps/edit-many` edits only proposed bills' `projectId` /
  `accountId` in one draft transaction and refuses atomically; `PUT .../steps/order` uses the
  existing draft order route. The screen's bulk bar states which selected rows change and which are
  excluded.
- **Selection preview:** `POST .../plan` is read-only and returns prerequisite count, records,
  internal steps, amounts and refusals for the exact selection, including `confirmRechecked` for
  selected `needs-recheck` steps. Approval buttons are disabled while busy, dirty or the editor is
  open; fields lock while a save is pending.
- **Receipt:** an acceptance response carries accepted IDs, skipped reasons, record/step counts,
  amounts, outcomes, delivery state (`none`/`pending`/`unknown` from recorded effects; a missing
  field renders as unavailable, never as no delivery), `decidedBy`/`decidedAt`, and `empty`; the
  screen labels proposal amounts as not posted totals. No live write occurs before acceptance; a
  repeated accept with the old revision returns `review-changed` and writes nothing twice.


## 21 Dec 2026 follow-up — two review blockers (PR #1476)

- **Required dimensions are workspace-configured, not hard-coded.** A projectless bill is accepted in a
  workspace with no required dimension (explicit selection and accept all). When the workspace configures
  a required dimension (for example Location on the expense account), a missing value stays in Needs your
  input with reason `dimension-required` and message `Choose Location`; selection preview and accept both
  refuse it (`SANDBOX_INPUT_REQUIRED`), and a corrected value is accepted by preview and apply. UI labels
  use the workspace's configured dimension name (English `Location`, Hebrew fallback `פרויקט`), never
  "property". The fictional fixture is now five locations (`location-1` … `location-5`).
- **Preview and receipt report authoritative cash effects; unknown figures are Unavailable.** A cash journal
  preview and receipt report the cash-account delta (for example `-$180.00`), a truly non-cash journal
  reports a calculated `$0.00`, and a mixed batch of five bills plus both journals reports the same cash
  delta as the actual cash account. Supported previews use preview ledger lines and chart accounts; receipts
  summarize committed accepted rows. A step whose effects cannot be established marks the affected fields
  `unestablishedFields` and the UI shows **Unavailable** / `לא זמין`, not a false zero.
- **Tests:** `sandbox-review-plan.test.ts` 9/9, `sandbox-review.test.ts` (disposable PostgreSQL) 20/20,
  `sandbox-review-editor.test.tsx` + `sandbox-review-flo15.test.tsx` 14/14, `npx tsc --noEmit` clean.
  The browser spec was renamed to `e2e/sandbox-review-five-locations.spec.ts` and screenshots to
  `five-locations-*`; it was not re-run in this follow-up.
