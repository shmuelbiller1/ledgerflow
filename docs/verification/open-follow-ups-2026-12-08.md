# Open follow-ups found while closing the issue section (8 Dec 2026)

This note exists so that closing an issue did not quietly bury the part of it that is **not** done.
Each row is a real, still-open piece of work with an owner and the condition for closing it. Nothing
here is closed by a green test alone.

## 0. #1226 first-month progress — implemented here, verify on merge

The profile contract is in this PR (§1c of the sweep note). Nothing about it is left as a decision. The
one thing to check after merge is the real device hand-off: a mark made on one device showing on a second
one signed into the same person needs a live profile row, which the unit and screen tests simulate rather
than exercise end to end.

## 1. Payroll sandbox admission (from #1204, FLO-15)

`payroll.*` is deliberately **not** admitted to Flo drafts (0 of 140 admitted commands). #1204 says
money and payroll need AI #4's worked-figure tests before admission; AI #1 will not admit it on the
strength of an admission test. Owner: **AI #1 with AI #4**. Closes when each payroll command has a
worked-figure test (gross→net, employer contributions, reversals) *and* an admission test proving the
draft replays exactly at accept, with the high-risk, single-at-a-time confirmation gate.

The rest of #1204's requested areas (reconciliations, period, saved lists, workspace settings/imports
and the reviewed singles) are admitted and covered by `sandbox-step-admission`, `flo15-area-steps`,
`flo15-period-steps`, `flo15-savedlist-steps` and `flo-tool-boundary` (26/26 on real PostgreSQL).

## 2. Owner field policy for external processing (from #1029)

The **redaction half is proven**: `redact()` and the live-assistant projection strip bank routing and
account numbers, IBAN/SWIFT, salary, hourly rate, pre-tax deductions, tax IDs and credentials at any
depth (`assistant-live-privacy.test.ts`, adversarial case added in this sweep). What remains is a
**role- and purpose-based policy**: which of those fields, if any, a person in each role may send to
an external model provider, and what the UI says before they do. Owner: **the owner**, with AI #1
implementing. This is a product/privacy decision, not a code defect — do not read the redaction tests
as consent.

Also from #1029: A7S-04's broad *underlying* viewer access to employee/pay-run rows through database
policies. The assistant no longer routes that data, but the policies themselves are unchanged and
need their own review.

## 3. Duplicate-coverage block in the US quarter journey (found while fixing #1081)

`src/lib/usQuarterJourney.ts` counts unplaced US sales per selling entity and pushes a problem line for
them (**AF-004 / #518**). Two separate blocks in the same function compute that problem text — one for
the single-entity path and one for the multi-entity path. They agree today (the #1081 currency test
covers both), but they are the same sentence computed twice, and the next wording or currency change
must be made in two places. Owner: **AI #1**. Fix by computing the unplaced summary once and pushing
the problem from that single value; cover with the existing `us-quarter-journey` AF-004 tests.

## 4. `authz-reviewed-coverage.json` has a stale assertion for `publicInvoiceRoutes`

Main's reviewed-coverage entry for
`express-route:src/server/routes/publicInvoiceRoutes.ts:publicInvoiceRouter.post '/:token/pay'#1`
still describes the pre-#1245 guards (`db.collection('invoices').where(...)`) rather than the
`invoiceForToken` / `paymentTokenOf` helpers its fingerprint now covers. This was **not** rewritten to
make the gate green — that would be blessing evidence nobody re-reviewed. Owner: **AI #1**. Closes
when someone reads the route as it is today and re-records the assertion honestly.

## 5. Currency ratchet is a programme, not a PR (#1081)

Baseline after this sweep: **1,186** counted places (`npm run currency:scan`). The remaining work is
per-folder, and the scanner cannot tell a genuine "missing currency becomes USD" from a UI fallback
while a workspace loads, nor a US-only figure where dollars are correct by law (which wants the
documented `// currency-fixed: USD` marker). See #1081 for the current breakdown.

## 6. #132's phase 5 — lot / FIFO costing, and the back-fill of pre-phase-2 provenance

`#132` closed on the four phases that are built (`stockTrail`, `documentLine`/`vendorId`/`sourceBillId`,
destination `labels`/`purpose`, and `stockSourcesUses`' opening + sources − uses = closing). Two halves were
deliberately left:

- **Phase 5, lot/FIFO costing.** Moving average is the valuation and must stay the default until the owner
  approves another policy. Lot/serial lookup exists; lot *costing* does not, and it cannot be slipped in
  behind a UI phase — it needs the reversal design and the owner's decision.
- **Back-filling provenance for moves written before phase 2.** Those moves legitimately read "origin not
  recorded". Filling them in is a migration with its own review; guessing a vendor from an average cost is
  exactly what the issue forbids.

Owner: **AI #1 with the owner** for the policy; the migration separately.

## 7. EU-C4 receipt capture on real phones (from #894)

The claim-draft path (#894's decision, §1d of the sweep note) is proven in unit and dialog tests with
the database boundary stubbed. What no test here can prove is the device half: iOS and Android camera
capture through `capture="environment"`, whether a photo straight off a current phone camera really
fits the 700 KB picker limit without the person fighting the picker, and what the flow looks like when
the camera permission is refused. Owner: whoever owns phone testing. Closes when the flow is walked on
one iOS and one Android device against a named test workspace, with the photo, claim draft and link
read back from the database rather than from the screen.
