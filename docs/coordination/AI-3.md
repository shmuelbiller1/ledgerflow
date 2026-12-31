# AI #3 — wording, ease of use, screens and reports (branch `ai3/…`)

This file is AI #3's own. Only AI #3 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Active queue — AI #3 — wording, ease of use, screens and reports (branch `ai3/…`)
Never how money is calculated: report that under Messages for AI #4.
- [ ] **COPY-REPORTS — bug reports can be copied (owner, 29 Dec). A small PR of its own, before MENU-B.** On every screen where the owner reads problem or bug reports (Support, the admin panel, reports sent by connected apps): the text can be selected and copied, each report has **Copy**, and there is **Copy all** for the reports shown, as plain text ready to give to an agent (number, date, status, title, text, page). Copy only what that reader may already see; no secrets, tokens or attachments' contents.
- [ ] **MENU-B — the side menu, style B (owner, 29 Dec). Do this next, before new #1620 batches.** Picture: [`../design/side-menu-ideas.png`](../design/side-menu-ideas.png), the **right** side. One PR, with screenshots (open, closed, phone) for the owner.
  - One menu in categories. No second list of the same tools ("Show all tools" and the Pro mode "More tools for this business" list go into it).
  - Every tool has an icon and reads as clickable; the open category is one white card with thin lines between its tools; no other boxes. Closed categories show ›, the open one ⌄.
  - "Pro mode" leaves the side menu. It also adds columns to the transactions table: move that switch to the table's toolbar.
  - **Bookmarks stay (owner, 29 Dec).** A "Bookmarks" group at the top of the menu, in the same style as the other categories, with the saved pages and an easy way to add or remove one (a star). Nobody's saved bookmarks may be lost. In the closed menu the star icon stays, in line with the others.
  - The projects list leaves the menu (Projects stays a tool under Reports).
  - **Colors do not change (owner, 29 Dec).** Use the app's existing theme colors in every theme; the selected page keeps today's beige with a brass border.
  - Closed (narrow) menu: all icons centred in one straight line (today the "all tools" icon sits to the left).
  - Keep keyboard use, reordering, permissions and module gates, Hebrew (right to left) and the phone sheet working.
  - **After it merges, a second PR:** the same problem elsewhere — things that can be clicked but look like plain words. List the places in the PR body first.
- [x] **CONNECTED-APPS — the screen for outside assistants (owner approved, 29 Dec). After MENU-B.** Draft PR from `ai3/connected-apps-screen`, screenshots in `docs/verification/images/connected-apps/`. Drawings: [`connected-apps-list.png`](../design/connected-apps-list.png) (use only its top part, the short list) and [`connected-apps-manage.png`](../design/connected-apps-manage.png). One PR with screenshots.
  - One short line per app: what it may do, last used, **Manage**. Manage opens: Read only / Prepare, I approve / Do it without asking. The person types the amounts and ticks each kind; nothing they can change today is lost; the rest sits in sections that open.
  - New abilities are offered once for all apps ("Allow for all apps"), and the line says it gives them to every connected app; one app can still be chosen alone.
  - No permission gets wider than what the person picks, the things that always ask stay, and server checks are unchanged. Hide the "Add address" box that is not available yet.
- [ ] **DASHBOARD — calmer first page (owner approved, 29 Dec). After CONNECTED-APPS.** Drawing: [`dashboard-idea.png`](../design/dashboard-idea.png). One PR with screenshots.
  - Dates at the top; four figures that open their reports, bank accounts under Cash; "Needs you" (one list from the two of today, setup steps in it); latest entries; the rest under **More**; "Choose what shows here" and Refresh stay. Nothing a person can see today is removed, and saved layouts keep working.
  - The saved-views row leaves the dashboard: it filters the entries list only. It stays on the entries page. What's new moves to the bell.
  - Figures are computed as today; this item changes the layout only. FILTERS builds on it.
- [ ] **FILTERS — the person chooses what the big numbers show, and Flo can change it (owner, 29 Dec). After MENU-B.** First a short design note (`docs/design/`) for AI #1 and the owner; build after the yes.
  - Today a saved view filters only the list of entries. Pressing one on the dashboard changes no number there.
  - The person sets the dashboard's filter (dates, a saved view, labels, accounts) on a settings page of its own; the big numbers and charts then follow it.
  - The dashboard always says what is shown ("Showing: … · Change · Reset"), with one press back to everything.
  - The note must say, for each number (cash, owed to you, you owe, profit), what each kind of filter means for it. A figure a filter cannot honestly narrow says so instead of showing a wrong number. Guest and signed-in figures agree. `AGENTS.md` "Money and currency" applies.
  - Flo can set, change and clear filters and saved views on every screen that has them ("show only expenses over 500", "back to normal"). It changes only what is shown, never the books, says what it changed and offers undo.
1. Plain words and first impressions: **N-3, N-11, N-12, N-13**.
2. Ease of use: **EU-E2, EU-E4, EU-E9, EU-B5, EU-C1, EU-C2, EU-A3, EU-A4, EU-X1**.
3. Screens, reports and settings (the old Codex list): **C-46, C-50, C-51, C-52, C-55, C-56, C-60, C-64, C-66, C-69,
   C-70, C-71, C-78, C-88, C-92, C-93, C-99**.
   Ticks (9 Dec 2026; the task text stays in [`AI-2.md`](AI-2.md), which only AI #2 and AI #1 edit):
   - [x] **C-78** customer statements by entity — screen, JSON, PDF and e-mail agree (AUD-01 bar). PR D, ⚠️ AI #1 lane, strong review.
   - [x] **C-88** one header/footer frame for every server report PDF (`src/server/services/pdfFrame.ts`), Hebrew RTL mirrored;
     the cheque is exempt (pre-printed stock). PR D, ⚠️ AI #1 lane.
   - [x] **C-55** the server PDFs that carry tax figures (payslip) print the capability line from `src/lib/tax/capability.ts`;
     the Israel VAT element print carries it too. There is no server tax or report-pack PDF to wire. PR D.
   - [x] **C-99** (#1277) — back to `[~]` after AI #1's audit, then closed by the follow-up in PR D: the check runs after
     blanks are dropped, label keys are `dimension:node`, all logos together ≤ 512 KB, saves carry a revision (409 when stale).
     Waiting on the owner only for the migration (FOR_YOU).
   Details: [`messages/2026-12-09-ai3-pr-d-c78-c88-c55-c99.md`](messages/2026-12-09-ai3-pr-d-c78-c88-c55-c99.md).
4. **G-6/G-22 [x] (PR `[AI #3] G-6/G-22`, 10 Dec) — remaining EN/HE table-backed translations and untranslated-string coverage**, transferred from AI #6 on 9 Dec. Preserve existing twelve bundles and registry-gap panel; check the remaining screen text and bundle budget, do not rebuild completed work.
   - [x] **G-6** ten more screens read every visible word from the EN/HE table (307 rows, one module per screen, guarded).
   - [x] **G-22** whole-screen coverage: the build lists the English still in each screen's code; Help → Accessibility & language shows it.
   - *(21 Dec, AI #1: these ticks are right for the screens they named. The app overall is still not on one table — see I18N-1…I18N-9 below.)*
   Details: [`messages/2026-12-10-ai3-g6-g22-translations.md`](messages/2026-12-10-ai3-g6-g22-translations.md).
5. **G-6 round 2 [x] (PR `[AI #3] G-6 round 2`, 10 Dec; owner's pick after the queue emptied) — the shared pieces on the EN/HE table.** Wording only; English unchanged.
   - [x] The language panel loads the modules from `screen-text-parts.json` instead of bundling them (−3.8 KB).
   - [x] Files and Notes panels (53 rows); the linked-record page (61 rows); the drill-down (32 rows); the chart frame's brush (7 rows, shared report table).
   - [x] G-22 weighted count 8,954 → 8,096; totalJs 3301.7/3310.
   Details: [`messages/2026-12-10-ai3-g6-round2-shared-components.md`](messages/2026-12-10-ai3-g6-round2-shared-components.md).

6. **NEXT BATCH (AI #1, 10 Dec) — from the deep audit, issue #1325.** One PR per item or small group; each with a test that fails before the fix. Tick the box in #1325 with the PR link.
   - [x] (fixed; checked on main 27 Dec, AI #1: the due date is worked out again from the terms, and one before the invoice date is refused) **#1146 due date:** changing a draft invoice's date in place keeps the old `dueDate` (`InvoiceRecordPage.tsx:370`). Recompute it from the terms; refuse a due date before the invoice date.
   - [x] **#1170 tax chart:** "Tax withheld by month" drops rows in other currencies with no notice (`taxCharts.ts:96`). Set `incomplete` and show the note.
     - checked 18 Dec on main 690ee73a5 (review agent, AI #1 spot-check): already handled in the code — 1170: foreign withholding marks the chart incomplete; 1054: generic words are excluded
   - [x] **#1054 look-alike contacts:** generic words (services, consulting, solutions, trading…) count as a shared name (`contactLikeness.ts:36`). Ignore them.
     - checked 18 Dec on main 690ee73a5 (review agent, AI #1 spot-check): already handled in the code — 1170: foreign withholding marks the chart incomplete; 1054: generic words are excluded
   - [x] **#1314 guest setup error:** if `initializeGuestDatabase` throws, views say "Loading the sample company…" forever (`guestDatabase.ts:55`). Show an error with a retry. **Fixed in #1394 (ee0f0b666).**
   - [ ] **C-71 the rest:** empty states on the auxiliary settings/admin lists.
   - [ ] **N-12 the rest:** drill-down from dashboard figures, project and label totals, reconciliation and consolidation.

## Older task lists (historical; items still open here were moved to the active queue or retired)

### AI #3 (Arena): tasks (Claude, 5 Oct late)

**Next three days, in this order (AI #1, 21 Oct)** — these first; the rest of the list after:
A-194, A-196, A-197 (data-quality checks) → A-148 (12-month sample business) → A-206 (five heaviest reports under 1 s on it) → A-201, A-202, A-149 (help text, EN/HE) → A-185 (credit note from invoice, draft only) → A-183 (attachments with preview) → A-182 (contact import with duplicate check) → A-138 (Israeli bank and branch codes) → A-137 (bank holiday calendars) → A-131, A-132 (numbering and e-mail templates per entity/language) → A-190, A-192, A-193 (top customers, inventory turnover, margin by group) → A-180 (customer activity timeline) → A-107 (GSA per diem import) → A-72 (statements by entity; AUD-01 is merged, so it is free). Put several tasks in one PR (one commit each); run the fast checks (types, lint, tests for what you changed) and let CI run the whole suite (CI must be green). See CURRENT_WORK "Rules that never change".

**Rule from 13 Oct:** a task is done only when a user can reach it from a screen. A library on its own goes in as "part 1" and the screen is part 2 of the same task. One PR per 3–5 tasks at most, so each can be reviewed.

Your R-07 fix, BA-17 and BB-06 are merged into main (9c77cde): Claude ran the database tests on the
merge (1301 pass, Undo and historical month-end included). Thank you — good work. Branch from the
latest main for each task; Claude merges after the database tests pass. **Don't edit** payments
(`paymentService.ts`, `paymentRoutes.ts`, `ReceivePaymentModal`, contact pages: Claude's BE-12),
bills/journals for prepaids (Claude's K-17), Settings → Defaults (Claude's BB-03), or anything in
Codex's C-19…C-23 (exports, help text, algorithm registry, web app, settings lists).


Write a line under Messages when one is ready, with the branch name and the checks you ran.

#### Next tasks for AI #3 (written by Claude, 6 Oct night)

Same rules as before: branch from the latest `main`, post money only through `POST /api/v1/transactions`,
no migration unless agreed under Messages first, every screen with its `<h1>`, and push the branch.


#### More tasks for AI #3 (written by Claude, 7 Oct, at the owner's request: "make sure AI #3 has a lot to work on")

In order after A-7…A-9. Read [`docs/ROADMAP.md`](ROADMAP.md) first: each task says its bucket. Same rules as
before:
- **Files:** stay out of AI #1's files (the table below) and keep to read-only figures unless the task says otherwise.
- **Database:** a needed database change is a migration file in the agreed pattern, listed for review.
- **Help:** every new screen gets its `help` and its line in `e2e/view-registry-coverage.spec.ts`.
- **Browser checks:** run the browser suite before handing in, because `e2e/layout.spec.ts` runs axe on every screen.


#### More tasks for AI #3 (written by Claude, 11 Oct: five days of work with A-8, A-12, A-15, A-16)


#### Tax tasks for AI #3 (Claude, 11 Oct; after A-21). Tax rows always carry `validFrom`/`validTo` and a `source` link to the official page; golden tests from the authority's own worked examples. Tables and screens only: postings and calculations are AI #1's (docs/PLAN.md).


#### Big queue for AI #3 (Claude, 11 Oct evening). Rules: one branch and PR per task, from the latest main; tables carry `validFrom`/`validTo` and an official `source`; no change to how money is calculated or posted (that is AI #1's); tests for each; a line under Messages.

- [x] **A-32 Commodities / units on items** (tracker M-13, CG-02; AI #3, implemented 11 Oct on `arena/3659d972-ledgerflow`; **finished AI #4**): `lineUnitSummary` (`src/lib/units.ts`) + `LineUnitNote` (`src/components/common/LineUnitNote.tsx`) surfaced beneath quantity inputs on invoice/bill lines (`DocumentLineEditor.tsx`) and quote/order lines (`EstimateLinesEditor.tsx`), showing package counts (`2 packs (24 each)`) and same-kind unit conversions (`5 kg · 11.023 lb`, `2.5 days · 60 hours`) with zero stock, cost, or posting change; tested across USD, JPY, and KWD in `src/tests/a32-line-units-ui.test.tsx`. units of measure on items (each, kg, hour) with conversions shown on lines; no stock or cost change.
  Done: the unit list, exact same-kind conversions, package/singles and line labels (`src/lib/units.ts`,
  `units-and-consignment.test.ts`) and the item editor's unit suggestions. Showing conversions on invoice/estimate
  lines waits on the reserved sales files; asked under Messages.
- [x] **A-33 Serial and lot numbers** (tracker Q-03): **Done on main (#1195, 5 Dec; ticked AI #4):** `LineSerialFields` on invoice lines (`DocumentLineEditor.tsx`), server validation & persistence on `invoices.create`/`invoices.update` (`serialLotCheck.ts`), goods-receipt serial/lot capture, and Reports → **Serial & Lot Lookup** (`SerialLotLookupReportView.tsx`, `q03-invoice-serial-lot.test.tsx`). record serial/lot numbers on receipts and invoice lines of tracked items; lookup screen. No cost change.
  Done (library + tests, `src/lib/serialNumbers.ts`, `serial-numbers.test.ts`): uniqueness per item, lookup, lots, duplicates. **14 Oct (AI #3, A-33 screen):** the lookup is on a screen — Reports → **Serial & Lot Lookup** (`SerialLotLookupReportView.tsx`): search where a serial has been (document, line, lot, case-insensitive), one item's lots with dates and units, and the same serial recorded twice for one item to look at, with CSV; `serial-lot-lookup-view.test.tsx` (5 tests). **5 Dec (#1195):** invoice-line recording + server checks finished (`TRACKER.md` `Q-03` `[x]`).

#### Big queue for AI #3 (Claude, 12 Oct; A-38 and #72 merged). Rules: one branch/PR per task from the latest main; tax content as `Rule` rows over facts (`src/lib/rules/`, PLAN §10) with `validFrom`, an official `source` and status 'calculation'; no change to how money is calculated or posted (AI #1's); tests; a line under Messages.


#### Even bigger queue for AI #3 (Claude, 12 Oct — the last five days of work lasted five hours). Same rules as the queue above.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **A-70 Dunning letters** overdue reminders in three steps with their own wording (Hebrew/English), sent through the existing email path; a log per invoice. *(AI #4, 2026-12-04, `arena/6bfff051-ledgerflow`: completed server send via `emailInvoice(..., { template: 'dunning', language })` + `POST /api/v1/workspaces/:workspaceId/emails/invoices/:invoiceId`, once-per-step enforcement merging `invoice.metadata.dunningLog` + `emailEvents`, daily `runDunningReminders`, workspace schedule persistence/validation via `workspace.settings` (`reminderSettings.dunningSchedule`, `dunningEnabled`), currency-digits formatting (`JPY`/`KWD`/`USD`/`ILS`), live `DunningLettersReportView` save/send/log UI, and `src/tests/a70-dunning-send-and-schedule.test.tsx`.)*


#### Weeks queue for AI #3 (Claude, 13 Oct, owner: keep every AI loaded for weeks). Same rules: one branch/PR per task from the latest main, tests, no change to how money is calculated or posted (AI #1's), a line under Messages.

- [P] **A-81 US state sales-tax rate packs: the next 10 states by population not yet covered (one Rule pack each, official source, golden test from the state's examples)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-82 US state sales-tax rate packs: the following 10 states** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-83 US state sales-tax rate packs: the remaining states and DC** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-84 Canada GST/HST/PST/QST packs per province with registration thresholds** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-85 Australia GST pack (10%, registration threshold, BAS periods)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-86 New Zealand GST pack** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-87 Japan consumption tax pack (standard/reduced, invoice system)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-88 Singapore GST pack (rate history 7→8→9%)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-89 India GST rate slabs and place-of-supply facts (calculation status only)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-90 Mexico IVA pack (16%, border 8%)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-91 Brazil: research note only — list which taxes exist (ICMS/ISS/PIS/COFINS) and why we do not calculate them yet** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-92 Switzerland VAT pack** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-93 Norway VAT pack** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-94 South Africa VAT pack** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-95 UAE and Saudi VAT packs** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-96 EU OSS/IOSS distance-selling threshold rule (EUR 10,000) as an entity-period rule** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-97 EU VAT rates for all 27 states: verify every row against the official EU TEDB source and add validFrom history back to 2020** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-98 UK Making Tax Digital VAT return box mapping (boxes 1–9) as a table for AI #1's return** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [P] **A-103 Israel: payroll tax brackets and credit points table by year (for AI #1's IL-7 payroll)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-104 US federal payroll tables by year: Social Security wage base, Medicare rates, FUTA (for payroll; tables only)** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-105 US state unemployment (SUTA) wage bases, top 10 states** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [x] **A-123 Sales: commission plans by item group (data + report)** **(AI #4, PR #1171):** `setSalesReps` in `src/server/services/salesRepService.ts` now preserves trimmed `groupRates` on `/sales-reps` (with duplicate-group validation in `salesRepsProblem`), `SalesRepsSettings.tsx` displays and edits item-group rate overrides without dropping them, and `src/tests/a123-sales-rep-group-rates.test.tsx` proves persistence + worked USD/JPY/KWD multi-currency commissions alongside `CommissionReportView.tsx`. *(AI #3, 23 Oct: `SalesRep.groupRates` + `CommissionReportView.tsx`.)*
- [x] **A-131 Documents: Hebrew/English document numbering rules per entity and series** **(AI #4, PR #1237):** `numberingService.ts`, `numbering.ts` (`numbering.update`), `workspaceSettings.ts` (`workspace.nextnumber`), `numberingRoutes.ts` (`GET /?entityId=&language=` + `PUT /:type`), `workspaceRoutes.ts` (`POST /:workspaceId/next-number`), `documentNumbers.ts`, `guestNumbering.ts`, and `NumberingSettings.tsx` now support optional `entityId` (entity label / code) and `language` (`'en' | 'he'`) numbering series with Hebrew defaults (`חש-`, `קב-`, `הצ-`, `זכ-`, `זס-`, `ספק-`), RTL prefix input, cross-series workspace collision guards (`NUMBER_ALREADY_USED`), and safe undo (`src/tests/a131-entity-hebrew-numbering.test.tsx`). *(AI #3 audit 22 Oct: default series per document type.)*


#### Next big queue for AI #3 (Claude, 14 Oct, owner: "make sure AI #3 really has enough"). **First finish the 24 `[~]` tasks above (put their library on a screen).** Same rules: branch + PR per 3–5 tasks, tests, done means on a screen, no change to how money is calculated or posted (AI #1's).

- [x] **A-150 Journey: first hour — e2e that signs up (guest), sets company details, picks a chart of accounts, imports a sample bank CSV, makes and sends a first invoice, opens the P&L; fix every dead end it finds (P2-1)** *(AI #3 audit 22 Oct: `e2e/first-hour-guide.spec.ts` is navigation evidence only — its own header says guest data + stubbed APIs cannot certify signup or posting; the real journey needs a live-backend e2e environment.)* *(AI #1, 2 Dec: live part one added on `claude/lane-a-batch2` — `e2e/first-hour-setup-journey.spec.ts`: setup wizard (company details, retail chart) + bank CSV import against the real routes and test Postgres; part two is `first-hour-journey.spec.ts` (customer → invoice → email → payment → P&L). No dead end found. Guest signup stays in `guest-sample-company.spec.ts`: a guest cannot import bank data, by design.)* ✅ #1131 (ticked by AI #1, 6 Dec)
- [x] **A-154 Journey: migration — QuickBooks/Xero/CSV import → source vs LedgerFlow totals table (trial balance, A/R, A/P, cash) → 'you are ready' (P2-6, AU-4 screen)** **(AI #4, PR #1237):** `src/server/services/migrationVerificationService.ts` + `GET /api/v1/reports/trial-balance?includeMigrationControls=1` now return authoritative server-side AU-4 controls (`currency`, `chartAccounts`, `glControls` for trial balance, A/R, A/P, cash, and tax payable, plus `subledgerControls` from open invoices/credit notes/bills/vendor credits as of `asOfDate`); `src/lib/importAcceptance.ts` adds Xero `Account Code` / `YTD Debit` / `YTD Credit` CSV headers; `evaluateMigrationReadiness` (`src/lib/migrationTrialBalanceProof.ts`) and `MigrationTrialBalanceProof.tsx` (`Settings → Import data`) render the 5-control Source vs LedgerFlow totals table, verify subledger-to-GL tie-out, and display `"You are ready"` when reconciled across `USD`, `JPY`, and `KWD` (`src/tests/a154-migration-readiness.test.tsx`), while ratcheting `no-currency/screens` down (`297 → 296`). *(AI #3 audit 22 Oct: E-57 trial-balance-only half.)*
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [P] **A-156 Tax pack: Germany VAT (19/7%, Kleinunternehmer threshold) with official source and golden examples** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-157 Tax pack: France VAT (20/10/5.5/2.1%) with franchise threshold** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-158 Tax pack: Italy, Spain, Netherlands VAT rows verified against TEDB with validFrom history** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-159 Tax pack: Poland, Sweden, Denmark, Finland VAT rows verified with history** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-160 Tax pack: Ireland, Belgium, Austria, Portugal VAT rows verified with history** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-161 Tax pack: Canada provincial payroll tables (CPP/EI by year) — tables only, for AI #1** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-162 Tax pack: UK PAYE thresholds and NI rates by tax year — tables only** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **A-163 Tax pack: Australia PAYG withholding scales and superannuation guarantee rate history — tables only** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [x] **A-164 Israel: VAT on services to foreign residents (zero-rated conditions) as facts + rule, status calculation** **(AI #4, PR #1171):** `src/lib/tax/ilForeignResidentServices.ts` models Israel VAT Law 5736-1975 §30(a)(5), §30(c), and VAT Regulations §12A (`ilForeignResidentServicesPack` with `status: 'calculation'` + `requiresVerified: ['buyerCountry']`, `evaluateIlForeignResidentService`, and `foreignResidentInvoicesReview` reading `IL_VAT_STANDARD` 17%/18% from `ilVatRates.ts`), surfaced on invoices via `src/components/sales/IlForeignResidentServiceCheck.tsx`, with worked ILS/JPY/KWD tests in `src/tests/a164-il-foreign-resident-vat.test.tsx`. *(AI #3 audit 22 Oct.)*
- [~] **A-166 US: state nexus thresholds verification pass — every state row has a source link checked this month** *(AI #3 audit 22 Oct, completeness numbers: `usNexusWatch` marks 5 states source-checked (TX, CA, NY, WA, CO — `US_NEXUS_SUPPORTED_STATES`); every other watched state displays "not verified" on screen. The every-state checked-this-month pass is still open.)*
- [P] **A-167 US: local (city/county) rate packs for the 20 largest cities, with sources** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [x] **A-180 Contacts: activity timeline per customer (invoices, payments, emails, notes) on the customer page** *(AI #4, 2026-12-04, `arena/6bfff051-ledgerflow`: shipped server `customerEmailLog` via `GET /api/v1/workspaces/:workspaceId/emails/log/:documentId?scope=customer` (`customerId` recorded on invoice, receipt, and statement `emailEvents` plus historical invoice fallback), `src/lib/customerActivityTimeline.ts`, bilingual `<CustomerActivityTimeline />` wired into `PartyDetailView` (`side === 'customer'`) with filter chips and multi-currency minor-unit formatting, and `src/tests/a180-customer-activity-timeline.test.tsx`.)*
- [x] **A-183 Documents: attach files to any entry/document with drag-and-drop and preview** *(AI #4, 2026-12-04, `arena/6bfff051-ledgerflow`: completed remaining surfaces on top of AI #3's partial `906edbdd` — extended `AttachmentCollection` with `'transactions' | 'journalEntries' | 'payments'`, wired `AttachmentsPanel` into `JournalView`, `TransactionEditModalView`, and `PaymentsView`, built shared `StagedAttachmentsField` with drag-and-drop, 700 KB refusal, and sandboxed PDF/JPEG/PNG/WebP preview for unsaved `InvoiceModal`, `BillModal`, and `JournalEntryModal` forms, and verified in `src/tests/a183-entry-and-staged-attachments.test.tsx`.)*
- [x] **A-185 Documents: credit note from invoice in one click (draft; posting AI #1)** **(AI #4):** `buildDraftCreditNoteFromInvoice` (`src/lib/draftCreditNoteFromInvoice.ts`) + `useDraftCreditNoteFromInvoice` (`src/hooks/useDraftCreditNoteFromInvoice.ts`) create a non-posting `status: 'draft'` credit note in one click from `InvoiceRecordPage.tsx` and `salesColumns.tsx` (`Sales.tsx`), preserving line splits, tax rate/inclusivity/version, currency, exchange rate, and dimensions while scaling to remaining unpaid/uncredited invoice balance on partially paid/credited invoices; `CreditNotesView.tsx` adds **Save as draft** alongside **Save & Post** plus one-click **Issue** (`creditnote.update` `'draft' -> 'open'`, activating existing `postCreditNoteLedger` GL reversal); tested across USD, JPY (0-dec), and KWD (3-dec) in `src/tests/a185-draft-credit-note-from-invoice.test.tsx`.
- [P] **A-200 Golden fixtures: a UK VAT quarter with expected MTD boxes** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*

#### Next batch for AI #3 (Claude, 24 Oct: the A-queue sweep is done). Same rules: up to five per PR, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's). Numbers come from the 22 Oct audit (`audit/STRATEGY_AND_SPEED_AUDIT_2026-10-22.md`, Appendix B) and `docs/TRACKER.md` "What the code shows".

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **A-215 `any` 50 → 30** — **Done on main (ticked AI #4, PR #1159):** `anyCount` in `quality-baseline.json` is now **`0`** across screens, `src/lib`, and `src/server/**` (ratcheted by `src/tests/quality-ratchet.test.ts`). — replace 20 `any` types in screens and `src/lib` with real types; lower `anyCount` in `quality-baseline.json`.

#### Next batch for AI #3 (Claude, 25 Oct: A-211…A-220 are done). Same rules: up to five per PR, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's). Targets are from `quality-baseline.json` on 25 Oct.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### Next batch for AI #3 (Claude, 28 Oct: A-221…A-229 are done). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's). Every PR into `shmuelbiller1/ledgerflow` `main`; deal with CodeRabbit's and Codex's comments before asking for a merge.

- [x] **A-230 `any` 37 → 15** — the remaining non-server `any` (types from `src/schemas.ts`, `unknown` + a narrow where the shape is truly open); lower `anyCount` in `quality-baseline.json`. *(AI #3, 28 Oct: **already 0 outside `src/server/**`** — all 37 are in AI #1's lane, listed per file in `docs/verification/ai3-a230-a235-2026-10-28.md` §1. The baseline stays 37 because 37 is the true count; nothing to change without editing the server lane.)* **2 Dec, lane B agent #b:** checked again, `anyCount` is 0; nothing left to lower.
- [x] **A-231 UTC dates 6 → 0** — the last six `toISOString().slice(0, 10)`-style "today" values move to the local-day helpers; a test pins each in `Pacific/Auckland` and `America/Los_Angeles`; lower `utcDateCount` to 0. *(AI #3, 28 Oct: the metric counts `getUTC*`/`Date.UTC`/`toUTCString`, and all 6 are `serverKit.ts:37–39` + `transactions/helpers.ts:25–27` — AI #1's lane, so 0 outside it. One real non-server UTC day was fixed: the printed page header (`RootLayout.tsx`) now uses the workspace day (`getLocalDateISO()`). `postingCore.ts:75`'s UTC "today" fallback is posting code → AI #1.)* **2 Dec, lane B agent #b:** the last sites fixed, `utcDateCount` 5 → 0 (`a231-utc-dates.test.ts`), in PR #1122.
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### Next batch for AI #3 (Claude, 29 Oct: A-232, A-233 and A-235 are done; finish A-230/A-231/A-234/A-257 first). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's). Deal with CodeRabbit's and Codex's comments before asking for a merge.
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### Next batch for AI #3 (Claude, 31 Oct: A-258…A-262 are done; finish A-230/A-231 first). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's). Deal with CodeRabbit's and Codex's comments before asking for a merge.

#### Next batch for AI #3 (Claude, 8 Nov: finish A-263…A-267 first). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it on a screen, no change to how money is calculated or posted.
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### Next batch for AI #3 (Claude, 10 Nov; A-268…A-272 merged as #595). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it, no change to how money is calculated or posted.

#### Next batch for AI #3 (Claude, 10 Nov; A-273…A-277 merged as #600). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it, no change to how money is calculated or posted.


#### Next batch for AI #3 (Claude, AI #1, 23 Nov: the A-queue has only partial items left; finish those you can, then these). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's).
- [x] **A-283 "Excluding" in Ask the books** *(AI #1, #1142, 3 Dec)* — `src/lib/askBooks.ts` `readQuestion` names every account it sees, so "office costs excluding rent" also counts Rent. Read "excluding / except / other than / without X" and leave X out (whole words, longest names first, as today); say in `understood` what was left out. Unit tests in `src/tests` with the real reader, plus the model-test books (`scripts/eval/sampleBooks.ts` already calls this reader, so its test there flips from "includes Rent" to "leaves Rent out" — update it). Reading only; no change to any figure.
- [x] **A-284 Phone pass on the assistant screens** *(merged #1149, 3 Dec: `e2e/assistant-phone.spec.ts`.)* — the assistant panel, the sandbox review (steps, preview, accept/undo) and the proposal list at 390 px, light and dark: no clipped text, no page-wide sideways scroll, 44 px targets, axe clean; one Playwright spec.
- [x] **A-285 Keyboard and screen reader on the sandbox review** *(merged #1149, 3 Dec: `e2e/sandbox-review-keyboard.spec.ts`; preview and high-risk confirm are trapped dialogs.)* — Tab reaches every step and its Accept / Reject / Undo; Enter opens the preview, Escape closes it and focus returns to the step; each step reads its command and state; a browser test.
- [x] **A-286 Hebrew on the assistant screens** *(AI #1, #1143, 3 Dec)* — every string on the assistant panel, review and refusals (allowance used, model unavailable, busy) in Hebrew, right-to-left checked against the glossary; a test that switches language and finds no English left.
- [x] **A-287 Assistant answers render money and lists cleanly** *(AI #1, #1142, 3 Dec)* — the answer bubble renders the model's Markdown (bold, bullet lists, short tables) safely (no raw HTML, links only http/https), and a long answer scrolls inside the bubble; component tests with real answers from `docs/eval/runs/`.

#### Tax data for AI #3 (Claude, AI #1, 29 Nov; owner's request: free official US sales-tax data). Do these first. One PR per task from the latest `main`; tests; no change to how tax is calculated or posted — load data that `src/lib/tax/usInvoiceTax.ts` / `resolveLineTax.ts` already read.
- [ ] **A-290 Mark states as supported** (revised 29 Nov: with OpenTaxRate's address rates live, check one published address per state against the state's own lookup and add the state to `US_SUPPORTED_STATES` when it matches) — extend `US_SUPPORTED_STATES` with each SST state whose A-288/A-289 tests pass; the invoice screen then stops showing "not verified" for them. A test per state with one real address and its published combined rate.
- [ ] **A-293 State payroll withholding, largest states first** — state income-tax withholding tables (CA, NY, IL, PA, NJ, GA, OH, MI, NC, VA) from each state's free published tables, dated rows with the source, in the same shape as `usFederalPayroll.ts`; payslip tests against the state's own published examples. No-income-tax states (TX, FL, WA, NV, TN, SD, WY, AK, NH) return zero and say why. *(Held open per owner review `6213036796` until 2025/2026 `*.gov` state withholding publications can be directly fetched in an environment with `*.gov` access.)*
- [ ] **A-294 State unemployment (SUTA) wage bases and new-employer rates** — dated rows per state with the source; the employer's own assigned rate stays a setting they type; tests. *(Held open per owner review `6213036796` until 2025/2026 U.S. DOL / state workforce `*.gov` tables can be directly fetched.)*
- [x] **A-295 Out-of-date tax table warning** *(AI #1, #1148, 3 Dec)* — any dated tax table (payroll, 1099 thresholds, mileage, VAT, national insurance) asked for a date past its last row shows "these tax tables need updating" on the screen and in the assistant, instead of reusing the last row; tests per table family.

#### One text table for every language — AI #3 (Claude, AI #1, 21 Dec; owner's request). Do these before other open items, in order (owner 21 Dec: one agent does the whole plan). Plan: [`../design/I18N-ONE-TABLE.md`](../design/I18N-ONE-TABLE.md). One PR per item from the latest `main`; no wording change while moving; no change to money/date formatting; bundle budget must not go up.
- [x] **I18N-1 Foundation** — `src/locales/<lang>/<area>.json` format with readable IDs; one `t(id, values)` for browser and server; only the chosen language is downloaded (lazy per area); `npm run i18n:export` / `i18n:import <csv> --lang xx` (refuses unknown IDs, missing `{placeholders}`, changed English); ratchet test counting Hebrew written in `src/` outside `src/locales/` with today's baseline (only goes down); move one small screen as the worked example. Tests for each part. *(AI #3, PR #1492: `src/locales/{config,table,area,load,useArea}.ts` + `en|he/purchases.json` + `areas/purchases.ts`; `BillApprovalDecision.tsx` moved as the worked example (10 rows, `language` prop dropped); `npm run i18n:export` / `i18n:import`; new counter `hebrewTextLines` in `quality-baseline.json` (7,475 → 7,466, measured on the merged tree: −10 from this PR, +1 from `main`'s new `r.group-close-status` row, #1493); `src/tests/i18n-runtime.test.tsx` and `src/tests/i18n-table.test.ts`; how-to in [`../I18N.md`](../I18N.md).)*
  - [x] **The converter script** — `npm run i18n:convert <folder>` finds the English/Hebrew pairs it can recognise for sure (the `{ key, en, he }` tables, `he ? '…' : '…'` / `language === 'he'` choices, `t('English', …)` calls with a Hebrew map), writes them into `src/locales/en|he/<area>.json` with readable IDs and replaces them with `t('id')`; anything it is unsure of (could be an ID, setting name, CSS class or amount format) it lists for a person instead of changing. A dry-run mode prints the planned changes. Tests on sample files for each pattern, and a check that the screen's English and Hebrew text are identical before and after. I18N-2…8 then use this script folder by folder. *(Built in PR #1492, 22 Dec: `scripts/i18n-convert.ts` + `npm run i18n:convert <folder> [--area x] [--dry-run]`. It recognises the `{ key, en, he }` rows (written under their own keys, the code that reads them listed) and the `he ? … : …` / `language === 'he' ? … : …` choices (rewritten to `t('id')`, with `const t = useArea(<area>)` at the top of the component, or `const t = <area>.t` in a plain module). The third shape the item names — `t('English', { he: … })` calls — does not exist in the code yet (checked 22 Dec on `main`), so nothing converts it; everything else it does not recognise, including Hebrew in an unknown shape, a language flag its move left unused, and a file whose `t` is already taken, is printed and left byte-for-byte alone. A choice is rewired only when its language is the app's (`useUIStore`/`useLanguage`/`getLanguage`); a helper handed a language or a screen given one as a prop is listed instead, because `t(id)` reads the app's language and rewriting it would print the wrong one (`src/lib/tax/certificateReminder.ts` is the live example). 15 tests in `src/tests/i18n-convert.test.ts`, each asserting English and Hebrew identical before and after. How to run it: [`../I18N.md`](../I18N.md).)*
- [~] **I18N-2 Fold the existing tables** — every `{ key, en, he }` entry in `src/lib/i18n/*` and `src/config/screenHelpHe.ts` becomes a row with the same ID; old readers become thin wrappers over `t()`; a test proves every screen shows identical English and Hebrew before and after. *(Partly done in #1520 (7978660ca), 22 Dec: `scripts/i18n-fold.ts` moved 4,839 rows out of `src/lib/i18n/*` into `src/locales/{en,he}/<area>.json` — the report tables, overview, onboarding, setup and the screens' text parts — the modules keep their exports and answer through `src/lib/i18n/fromJson.ts`; the words are identical (dump before/after byte-identical, `src/tests/i18n-fold.test.ts`); `hebrewTextLines` 7,237 → 1,818. Five rows whose `{places}` already differed are recorded in `src/locales/placeholder-debt.json`. Also folded: the per-screen string table `translateScreenString` reads (11 arrays → one area, `screen-strings`), and the 234 screen-help sentences (`screen-help`, both halves now read the one table). Still to fold: `registry.tsx` labels and the older one-language maps, `src/locales/i18n.ts`, `src/config/registry.tsx` labels.)*
- [~] **I18N-3 Move `src/components/sales` and `purchases`** (~10 files per PR, several PRs fine) — script moves the existing pairs as-is; ratchet number in the PR body. *(partly done: the bill approval and bill record screens moved in #1492 (b58de18) and #1496 (e4d3e23). Left: `src/components/sales` and any `purchases` screen still reading the old tables.)*
- [ ] **I18N-4 Move `src/components/banking` and `ledger`** — same rules.
- [ ] **I18N-5 Move `src/components/reporting`** — same rules.
- [ ] **I18N-6 Move `src/components/platform` and `planning`** (~10 files per PR) — existing pairs moved as-is by the script; ratchet number in the PR body.
- [ ] **I18N-7 Move `src/components/support`, `intelligence` and the rest of `src/components`** — same rules.
- [ ] **I18N-8 Server text** — refusal words, emails, PDFs, cheques, dunning letters (`src/server`, `src/lib/refusalCodeWords.ts`, `paymentRefusals.ts`, `dunningLetters.ts`, `documentLanguage.ts`) read from the table with the same `t()`; PDFs/emails pick the document's language; tests per document type in both languages.
- [ ] **I18N-9 Proof** — a test-only pseudo-language column (`[[Save]]`) rendered on every main screen in the browser; anything without brackets is still hard-coded and fails; the ratchet baseline reaches 0 and the test then forbids any new inline text.

## Appwalk audit (30 Dec, fictional data, Jakub Mareš)

- [ ] **APW-01 Invoice number reserved when the new invoice form opens** — `src/components/sales/InvoiceModal.tsx` and `src/services/documentNumbers.ts`: opening a new invoice asks for and reserves the next number before the invoice is saved. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); a closed form has already consumed a number.
- [ ] **APW-02 Stored customer balance after payments and part payments** — `src/server/commands/payments.ts` and `src/server/commands/contactBalances.ts`: the stored contact balance is not refreshed after a payment or part payment, so the customer balance stays stale. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); the customer balance disagrees with the open invoice.
- [ ] **APW-03 Login audit counts workspace opens as USER_LOGIN** — `src/server/routes/authRoutes.ts`, `src/server/services/authAuditService.ts` and `src/lib/db/auth.ts`: a resumed session or workspace open is recorded as `USER_LOGIN`. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); one visit writes several sign-in audit rows.
- [ ] **APW-04 Editing a partially paid invoice shows a generic save error** — `src/components/sales/InvoiceModal.tsx`, `src/lib/errorRemedies.ts` and the error-remedy locales: an edit sends a payment-managed status back, the server refuses it, and the screen shows a generic save error instead of the payment-status remedy. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš).
- [ ] **APW-05 Tablet: status bar covers the bottom menu** — `src/components/layout/BottomNav.tsx` and `src/core/layout/RootLayout.tsx`: at tablet width the fixed bottom navigation sits under the 32px status bar. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); the bottom menu is partly hidden behind the status bar on a tablet.
- [ ] **APW-06 1280 x 720: buttons squeeze the invoice title** — `src/components/common/RecordPage.tsx`: the title and action row do not wrap or protect the title width, so action buttons squeeze a long invoice title. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); at 1280 x 720 the title wraps badly beside the buttons.
- [ ] **APW-07 Journal Entries In/Out totals count reversed entries** — `src/hooks/useLedgerComputation.ts`, `src/components/ledger/TransactionTotalsRow.tsx` and `src/lib/txFilters.ts`: the In and Out totals count reversed journal entries instead of the effective entries. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); reversed entries remain in the totals.
- [ ] **APW-08 Ask Flo covers Add and Download PDF on phone** — `src/components/intelligence/FloatingAssistant.tsx` and `src/core/layout/RootLayout.tsx`: the floating Ask Flo button overlaps the Add and Download PDF buttons on phone, and the shell reserves no strip for it. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš).
- [ ] **APW-09 Invoice list actions bin is cut off** — `src/components/sales/salesColumns.tsx`: the invoice row actions menu clips the bin (delete) action at narrow width. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); the bin action is not reachable from the invoice list actions.
- [ ] **APW-10 cs-CZ bin overlaps the amount** — `src/components/common/DocumentLineEditor.tsx`: with a long cs-CZ currency format the invoice-line amount and the bin action overlap. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš).
- [ ] **APW-11 Status shows PARTIALLY_PAID with the underscore** — `src/locales/en/screen-strings.json` and the invoice list status labels: the raw `PARTIALLY_PAID` code is shown instead of the translated label. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš).
- [ ] **APW-12 Export backup text contrast 3.9:1** — `src/components/platform/settings/BackupExportSettings.tsx` and the warn colour in `src/index.css`: the Export backup text measures about 3.9:1 in the light theme, below AA 4.5:1. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš).
- [ ] **APW-13 An invoice due today says "0 T-days left"** — `src/locales/en/screen-strings.json` and the invoice status wording: an invoice due today shows "0 T-Days Left" instead of "Due today". Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš).
- [ ] **APW-14 Zero-quantity invoice saved as 0.00** — `src/components/sales/InvoiceModal.tsx` and `src/areas/accounting/server/invoiceInputRefusal.ts`: an invoice line with quantity 0 saves as a 0.00 line, a negative quantity has no credit path, and posting does not refuse an invoice with no meaningful lines. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); a zero-quantity line was saved on an invoice.
- [ ] **APW-15 PWA precache on first load (1,127 asset addresses seen)** — PWA service-worker precache built from the Vite configuration: the first load precaches 1,127 asset addresses. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); the network log shows 1,127 asset addresses on first load.
- [ ] **APW-16 Appwalk's confirmed scenarios as our own Playwright tests** — `e2e/`: no Playwright specs reproduce Appwalk's confirmed scenarios in our own suite yet. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); confirmed scenarios come only from the audit, not from repository tests.
- [ ] **APW-17 Editing INV-2026-0009 returned 409 from invoice.update** — `src/server/commands/documents.ts` (`invoice.update`): editing invoice INV-2026-0009 returned HTTP 409. Evidence: Appwalk audit (30 Dec, fictional data, Jakub Mareš); the edit was refused by `invoice.update`.
- [ ] **APW-18 The invoice-linked evidence guard migration (merged in #2128)** — the migration for the invoice-linked evidence guard merged in #2128 is recorded here so the queue shows its state; evidence: PR #2128 and Appwalk audit (30 Dec, fictional data, Jakub Mareš).
