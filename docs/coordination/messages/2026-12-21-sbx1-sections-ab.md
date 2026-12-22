# 21 Dec 2026 — Sections A and B (sandbox review editing + five-location proof)

**21 Dec 2026, coding agent (Sections A/B) → Shmuel, PR #1466 owner and reviewers:**

This branch starts from `main` at `67b27a2900f537a2c879000009f894156a904763`, was rebased onto
`main` at `ed16351c0f7f2f790fc03573b5a1d2e4c8834cb6`, `608f04b91397954932f218e9ea1406133438954c`
(PR #1475 and #1474), `35fd026ee4d715965d297fd341e179a3abf79638` (PR #1478),
`3e37e75e3e87e7d359914d00783a008a5eec3e31` (after merged PR #1466 and docs refresh) and finally
`e55c2b459d1ad51c948be78bbe04542ccf74e723` (docs-only refreshes #1486/#1488/#1490, I18N plans and TRACKER)
with only the authz inventory regenerated after the #1466 rebase. It carries one PR for blueprint
Sections A (A01–A04) and B (B01–B15), issue #1470 (left open, no boxes ticked). Validated tests/CI
code head: `43f335fa89e73690694da64294074aa648600f57`; final code CI run
[`50907571603`](https://github.com/shmuelbiller1/ledgerflow/actions/runs/50907571603) is green
(27 jobs passed, 4 skipped, 0 failed; CodeQL, Schemathesis and SBOM checks also succeeded). After
the final rebase, `main` advanced only by the docs/OPEN refresh #1491 (`f6f5cba96`), which touches
no code and creates no conflict.

- **PR #1466** (Flo quality) was not messaged, pushed to or conflict-resolved; it merged on `main`
  at `265c6a1c2` before the final rebase onto `3e37e75e3`. The three shared sandbox files keep both
  step ID and execution attempt ID, the optional `preview.originalInput`, and person-only review
  routes; derived `authz-inventory.json` was regenerated after the rebase.
- **PR #1467** (`feat/commercial-pricing-admin-invoice`, `3cc4d130a412d377dcf60411a3f25b408970f809`)
  was not touched.
- No production migration, deploy, production data, Stripe, price or permission change.

Local evidence (fictional data, disposable PostgreSQL at `127.0.0.1:55432`, local Chromium):

- Focused unit/DB suite at `43f335fa8`: **98 executed, 98 passed, 0 failed, 0 skipped**, including
  the five-location DB proof ($720 payable / $0 paid receipt, duplicate excluded, no live write before
  acceptance, repeated accept writes nothing twice), atomic edit-many, failed edit rollback, #1345
  real pending-bill + ledgerHealth write + currency-change test, the failed-bill recheck regression,
  the unnamed-split location-only edit regression, the inventory-linked invoice quantity refusal
  test, and the pure planner/contract tests with explicit split/item line edits and consistent
  invoice quantity/rate values.
- Browser suite at `43f335fa8` (five-location 9 + existing FLO-15 4 + keyboard 4): **17 executed,
  17 passed, 0 failed, 0 skipped**; screenshots in `docs/design/SBX-1-baseline/`; baseline notes in
  `docs/design/SBX-1-review-edit-baseline.md`.
- Verify/ratchet set at `43f335fa8` (quality, commands baseline, sandbox SQL baseline, H-8 date
  guard, editor): **21 passed**. Authz/inventory/ratchet/frontend-inventory suite run together
  with the planner test: **52 passed total** (44 + 8), 0 failed, 0 skipped; the authz inventory
  was regenerated for the rebase and passed its gate.
- A03 status: partial. #1371: the four assistant turn execution migrations and checksums exist
  locally; hosted versions were not replayed or verified from this environment. No hosted migration
  check is claimed.
- Bots: Codex could not complete a review (usage limit), Gitar posted a usage-limit notice, and
  SonarCloud's Quality Gate passed with 0 new issues and 0 security hotspots. CodeRabbit posted 14
  original findings and 6 follow-ups on `1b931a2f5`; all 14 original findings were fixed in
  `1b931a2f5`, and the follow-up fixes landed in `edfaae031` (stable editor across review-changed
  category moves, explicit split/item line controls, Chromium coverage for Preview over a dirty
  editor and locked Escape/Cancel during pending saves, missing delivery falling back to unknown,
  five-location fixture delivery, task receipt delivery assertion, and failed-bill effect edits staying
  in recheck). A later follow-up on the line controls (invoice quantity/rate consistency and keeping
  untouched unnamed splits unchanged) was fixed in `7e5641b51`; the next follow-up kept the invoice
  item quantity and refused a fractional-rate amount, fixed in `43f335fa8`, with contract, editor and
  PostgreSQL tests including an inventory-linked item. Every bot comment was answered on the PR;
  resolved duplicate/acknowledgement follow-ups were confirmed by CodeRabbit.

Remaining: independent audit and owner decisions on partial B09/B11/B15 scope. A03 remains partial
because #1371 hosted migration versions cannot be checked from this environment. No merge or issue
closure is claimed.


## Follow-up on PR #1476 — 21 Dec 2026 review blockers

Addressed the two blockers from the review comment on head `051e3dc7a`:

1. **Projectless bills follow workspace-configured required dimensions.** No hard-coded Project/Property
   requirement. A workspace without that requirement accepts projectless bills through explicit selection
   and accept all; a workspace with a required dimension refuses a missing value in plan, selection preview
   and apply (`dimension-required` / `Choose Location`), and accepts a corrected value. Labels use the
   workspace dimension name; the fictional fixture and browser spec are five neutral locations
   (`Location 1` … `Location 5`, `e2e/sandbox-review-five-locations.spec.ts`).
2. **Authoritative cash preview and receipt amounts; unestablished figures are Unavailable.** Journal and
   other previews use preview ledger lines and chart accounts; receipts summarize committed accepted rows.
   A real PostgreSQL test compares cash, truly non-cash and mixed-batch previews and receipts to the actual
   cash-account delta. Unestablished fields display as `Unavailable` / `לא זמין` instead of a zero.

Local checks: `sandbox-review-plan.test.ts` 9/9; `sandbox-review.test.ts` 20/20 with disposable
PostgreSQL; editor + FLO-15 14/14; `npx tsc --noEmit` clean. Browser spec was renamed/updated but not
re-run here. Issue #1470 remains open and unticked; no merge, deploy, price, plan, permission or production
migration change.
