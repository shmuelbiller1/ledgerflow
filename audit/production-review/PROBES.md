# Probes: how each finding was reproduced

## Database (batch 01)

Build a fresh database from every migration, then run the repository's RLS suite:

```bash
# local embedded Postgres on 127.0.0.1:55439 (see audit/accounting-review-2026-11-22/REPRODUCIBILITY.md)
node audit/production-review/probes/q.mjs "create database lf_review"   # q.mjs targets lf_review
LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_review npx tsx scripts/db-test.ts setup
LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_review npx tsx scripts/db-test.ts rls   # -> ALL RLS TESTS PASSED
```

(To create the database, point `q.mjs` at an existing database first, or use `createdb`.)

- **P-01-1:** security-definer functions and their search paths.
  ```sql
  select n.nspname||'.'||p.proname, p.prosecdef, array_to_string(p.proconfig, ',')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','private','sandbox','sandbox_read','assistant')
  order by p.prosecdef desc;
  ```
  Result: every `prosecdef = true` row carries `search_path=public` or `search_path=""`.
- **P-01-2:** browser write policies.
  ```sql
  select tablename, policyname from pg_policies
  where schemaname = 'public' and permissive = 'PERMISSIVE' and cmd <> 'SELECT';
  ```
  Result: 0 rows. The browser roles can only read; every write goes through the server.
- **P-01-3:** allowlists on fresh migrations.
  ```sql
  select table_name, cardinality(allowed_keys), allowed_keys
  from public.lf_rules where table_name in ('invoices','inventory','transactions','bills');
  ```
  Result:
  - `invoices | 1 | {unitCostMicroCents}`
  - `transactions | 0 | {}`
  - `bills | 0 | {}`
  - `inventory | 33 | {…,unitCostMicroCents}`
- **P-01-4:** `select pg_get_functiondef('public.lf_inventory_cost_guard'::regproc);` shows the guard compares only `unitCostCents`.

## Tax tables (batch 02)

`npx tsx audit/production-review/probes/p02-tax.ts` prints:

```
SST GA=see-mtc-list UT=see-mtc-list LA=sst-member MS=sst-member TN=sst-member      (P-02-1, PR-001)
nexus WY crossed=true tx=200                                                       (P-02-2, PR-002)
nexus LA crossed=true tx=200
nexus ME crossed=true tx=200
nexus AK crossed=true tx=200
VAT FR key AT {"status":"warning","country":"FR","problem":"country-mismatch",…}   (P-02-3, PR-007)
VAT GB branch {"status":"warning","country":"GB","problem":"format",…}             (PR-008)
WHT 2025 30                                                                        (PR-009)
QST $1.3M quarterly | one month after the end of the reporting period             (P-02-4, PR-013)
QST $1.0M due four months after the end of the fiscal year
profile merge {"country":"US","state":"TX","city":"Los Angeles","postalCode":"90012"}   (PR-014)
```

## Sources checked

- SST members: Streamlined Sales Tax Governing Board FAQ, https://www.streamlinedsalestax.org/Shared-Pages/faqs/faqs---about-streamlined. It lists 23 full members including GA and UT, with TN as the only associate member.
- 200-transaction repeals:
  - Louisiana: 1 Aug 2023.
  - Indiana: 1 Jan 2024.
  - Wyoming: 1 Jul 2024 (HB 197).
  - Maine: 1 Jan 2022 (MRS Bulletin 111).
  - Alaska ARSSTC: 1 Jan 2025.
  - Sources: TaxJar's economic-nexus table (https://www.taxjar.com/sales-tax/economic-nexus) and the 2026 summaries at https://virtuecpas.com/blog/economic-nexus-thresholds-by-state/ and https://www.taxually.com/blog/vat-and-us-sales-tax-compliance-guide.
- QST bands and due dates: https://calculqc.com/en/blog/gst-qst-filing-deadline-2026 and https://en.bankeo.ca/blog/guide-tps-tvq-entreprise-quebec (2026, quoting Revenu Québec): annual up to $1.5M, due 3 months after year end.

## P-03: server platform

P-03-1: `npx tsx audit/production-review/probes/p03-ssrf.ts`
```
ALLOWED  http://[::ffff:127.0.0.1]/ -> [::ffff:7f00:1] ::ffff:7f00:1 6
ALLOWED  http://[::ffff:169.254.169.254]/latest/meta-data/ -> [::ffff:a9fe:a9fe] ::ffff:a9fe:a9fe 6
ALLOWED  http://[::ffff:10.0.0.1]/ -> [::ffff:a00:1] ::ffff:a00:1 6
ALLOWED  http://[::127.0.0.1]/ -> [::7f00:1] ::7f00:1 6
ALLOWED  http://[64:ff9b::a9fe:a9fe]/ -> [64:ff9b::a9fe:a9fe] 64:ff9b::a9fe:a9fe 6
ALLOWED  http://[2002:7f00:1::]/ -> [2002:7f00:1::] 2002:7f00:1:: 6
refused  http://127.1/ | SSRF Prevention: Access to private/reserved IP (127.0.0.1)
refused  http://2130706433/ | SSRF Prevention: ...
refused  http://0x7f.1/ | SSRF Prevention: ...
```
P-03-1b (live test, rerun 2026-11-29; same output, only the random port differs): `npx tsx audit/production-review/probes/p03b-ssrf-live.ts` (an `http.createServer` bound only to `127.0.0.1:0`)
```
http://127.0.0.1:<port>/            -> refused: SSRF Prevention: Access to private/reserved IP (127.0.0.1) is strictly forbidden
http://[::ffff:127.0.0.1]:<port>/   -> status 200 body INTERNAL-ONLY-SECRET
```

P-03-2: `npx tsx audit/production-review/probes/p03-sales-by-item.ts`
```
sales by item salesCents = 11800
posted lines [["ar",11800],["rev",-10000],["vat",-1800]]
```

## P-04: commands

P-04-1: `npx tsx audit/production-review/probes/p04-fiscal-year-start.ts`
```
2025-02-28 -> 2024-02-29
2024-02-29 -> 2023-03-01
2026-12-31 -> 2026-01-01
2029-02-28 -> 2028-02-29
```

P-04-2: `npx tsx audit/production-review/probes/p04-nested-tx-pool.ts` (pool max 2, connection timeout 3 s)
```
#0 FAILED after 3218 ms: timeout exceeded when trying to connect
#1 FAILED after 3219 ms: timeout exceeded when trying to connect
```

## P-04-3: preview handlers without a workspace check (`probes/p04-preview-cross-tenant.ts`)

`npx tsx audit/production-review/probes/p04-preview-cross-tenant.ts` (stub db, foreign row):

```
chartaccount.delete preview: {"title":"Delete the account 6990 Owner loan – J. Doe (confidential)","lines":["This cannot be undone — it is only allowed while nothing names the account."]}
support.status preview:      {"title":"Mark the ticket closed","lines":["Refund dispute with ACME, ref 4471"]}
```

## P-04-4: chart account delete ignores entry lines (`probes/p04-chart-delete-lines.ts`, live lf_review)

```
[Database] Collection "billLines" has no table; reads return nothing.
[Database] Collection "invoiceLines" has no table; reads return nothing.
[Database] Collection "bankRules" has no table; reads return nothing.
handler result: {"id":"probe-chartdel-acc","name":"Rent expense"}
account row still exists: false
posted entry still names it: {"accountId":"probe-chartdel-acc","amountCents":250000}
```

## P-04-5: create over an existing document (`probes/p04-create-over-existing.ts`, live lf_review)

Run with `env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx …` (without the salt the commit stops at forensic stamping, after every guard has already passed). The sandbox clock was 2026-11-29.

```
invoice settled: update → draft, paid 0      REFUSED  → 409 Cannot change a settled or written-off invoice to draft.
invoice settled: update amount 100           REFUSED  → 409 Document total cannot be reduced below recorded settlements and write-offs (30000).
invoice settled: CREATE same id amount 100   ACCEPTED → status=paid amountCents=100 amountPaidCents=30000 remainingCents=- settledByRecordsCents=30000
credit applied: update amount 25000          REFUSED  → 409 Cannot change the total of a credit note that has already been applied or refunded.
credit applied: CREATE same id amount 25000  ACCEPTED → status=applied amountCents=25000 amountPaidCents=- remainingCents=25000 settledByRecordsCents=-
locked: first post in June (open)            ACCEPTED → status=sent amountCents=50000 amountPaidCents=- remainingCents=- settledByRecordsCents=-
locked: update date → 2026-07-02             REFUSED  → 409 Period Locked: 2026-06-15 is in a closed period (closed through 2026-06-30).
locked: CREATE same id date 2026-07-02       ACCEPTED → status=sent amountCents=50000 amountPaidCents=- remainingCents=- settledByRecordsCents=-
  entries for the locked invoice: [{"d":"2026-06-15","r":null,"t":"50000"},{"d":"2026-11-29","r":"true","t":"50000"},{"d":"2026-07-02","r":null,"t":"50000"}]
```

## P-04-6: record.save on an accepted estimate (`probes/p04-estimate-record-save.ts`, stub tx)

```
lines (guarded key)  REFUSED  → An accepted or converted estimate cannot be edited; make a new revision.
amountCents          ACCEPTED → {"amountCents":50000}
milestones           ACCEPTED → {"milestones":[{"id":"m1","label":"All","percent":100}]}
```

## P-04-7: batch metadata detach (`probes/p04-batch-metadata-detach.ts`, live lf_review)

Run with `env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx …`.

```
1. invoice 1,000.00 posted; AR = 100000 | accrual 6fbac28a-cabf-443d-81a6-55b602d04c2e metadata.type = invoice-accrual
2. batch edit of its lines:      REFUSED → Entry 6fbac28a-cabf-443d-81a6-55b602d04c2e belongs to a source document; update or void th
3. batch replace of its metadata: ACCEPTED → {"updated":1}
4. ordinary edit of the invoice (same 1,000.00): ACCEPTED; AR now = 200000
   entries: [{"t":null,"i":null,"a":"100000","r":""},{"t":"invoice-accrual","i":"ws_p047_c1cebb_inv1","a":"100000","r":""}]
```

## P-05-1: verify-session with an invoice session (`probes/p05-verify-session-invoice.ts`, live lf_review, Stripe stubbed)

Run with `env NODE_ENV=test npx tsx …`.

```
before: plan = free | computeCreditBalance = 100000
verify-session with an INVOICE payment session (mode=payment, amount 0.50, no plan): 200 {"status":"success","plan":"free"}
after:  plan = free | computeCreditBalance = 1100000 | computeLimit = 1000000
```

## P-05-2: bank CSV day-first dates (`probes/p05-bank-csv-dates.ts`, real route and auth)

Run with `env NODE_ENV=test npx tsx …`.

```
UK statement, 3-12 Oct 2026 (day-first): HTTP 200 Rent → 2026-03-10 | Client receipt → 2026-07-10 | Card fee → 2026-12-10
UK statement, 3-28 Oct 2026 (day-first): HTTP 422 {"status":"error","message":"1 row could not be read, so nothing was imported. Fix it in the file and upload it again (row 2: The date \"28/10/2026\" is not a r
```

## P-05-3: payout run transfers before booking (`probes/p05-payout-transfer-first.ts`, live lf_review, Stripe stubbed)

Run with `env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx …`.

```
1. 5,000.00 bill awaiting approval (limit 1,000.00): HTTP 200 completed=0 failed=A bill over the approval limit is approved before it is paid | transfers so far=1 (500000 cents) | payments booked=0
2. 200.00 approved bill, pay date in locked September: HTTP 200 completed=0 failed=Period Locked: 2026-09-20 is in a closed period (closed through 2026-0 | transfers so far=2 (520000 cents) | payments booked=0
3. same item retried with the date corrected to Oct: HTTP 200 completed=1 failed=0 | transfers so far=3 (540000 cents) | payments booked=1
```

## P-05-4: viewer backup export holds payroll and bank details (`probes/p05-viewer-backup-payroll.ts`, live lf_review, real auth)

Run with `env NODE_ENV=test npx tsx …`, filtering `[Database]` lines.

```
viewer GET /export: HTTP 200
  employee: Dana Cohen salaryCents=14500000 bankRouting=021000021 bankAccount=000123456789 deductions=[{"kind":"garnishment","name":"Child support order 22-1187","amountCents":85000}]
  payRun: [{"name":"Dana Cohen","netCents":801200,"employeeId":"ws_p054_e1be76_e1","grossCents":1208333}]
same viewer under RLS: workspace row visible=1 (claims work), employees visible=0, payRuns visible=0
```

## P-05-5: delivery note across workspaces via GET body (`probes/p05-delivery-note-cross-tenant.ts`, live lf_review)

Run with `env NODE_ENV=test npx tsx …`.

```
A. intruder, query names B only: HTTP 403 application/json {"error":"Forbidden"}
B. intruder, GET body {"workspaceId":A} + query B: HTTP 200 application/pdf 17946 bytes, header names "inline; filename="delivery_note_SO-1042_2026-11-02.pdf"", plain text in PDF: Victim Ltd
```

## P-06-1: stale approval delegation (`probes/p06-stale-delegation.ts`, pure guards)

```
control: bookkeeper C (no delegation) approves: refused: Only owners and accountants approve or reject a bill over the approval limit
delegate B, accountant A still in the workspace: bill 5,000.00 (limit 1,000.00) -> approved by book_B
delegate B, A REMOVED from the workspace: bill 5,000.00 (limit 1,000.00) -> approved by book_B
delegate B, A DEMOTED to viewer: bill 5,000.00 (limit 1,000.00) -> approved by book_B
invoice 5,000.00, A removed: delegate B -> approved by book_B
```

## P-06-2: deep audit ignores `income` accounts (PR-038)

`env NODE_ENV=test npx tsx audit/production-review/probes/p06-deep-audit-income.ts` (stub db; the 1.5 s wait shortened)

```
job status: completed 
ledger: sales 100,000.00 (type income), rent 20,000.00 -> real EBITDA 80,000.00
ebitdaCents: -2000000 | impliedValuationBaseCents: 0 | adjusted: -416438
concentration ratio: 0 | ranking: []
receivables counted: inv_draft_1 Draft Co 5000000; inv_void_1 Void Co 3000000
AR "capital drag" cents: 416438
narrative valuation line: * **Base Valuation expectations**: $0.00 / * **Adjusted Corporate Valuation (including DSO bleed & overconcentration haircut)**: **$-4,164.38**
billing trace written: true
```

## P-06-3: recategorize moves a document posting and a VAT line (PR-039)

`env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-recategorize-document-entry.ts` (live `lf_review`)

```
journal.update guard on the payment entry: This entry belongs to a source document. Change it through that document instead of editing or reversing the ledger entry.
invoice payment: AR line -> Sales    ACCEPTED ({"changed":1}) -> lines: cash 30000, rev -30000
taxed purchase -> EUR account        ACCEPTED ({"changed":1}) -> lines: cash -11000, eur 10000, eur 1000
after: AR ledger balance 30000 (INV-1 is paid, so 0 expected) | Sales -60000 (-30000 expected)
```

## P-06-4: contact merge strands an unapplied deposit (PR-041)

`env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-merge-strands-deposit.ts` (live `lf_review`; payment ids vary)

```
deposit 500.00 from duplicate "Acme Ltd."            OK  {"paymentId":"KLZORICDnnpKgIkDKFBL","transactionId":"NDHNQQ4kYtL0XnSXcO8E","payment":{"id":"KLZORICDnnpKgIkDKFBL","workspaceId":"ws_p064_4c1c61","uid":"u_4c1c61
merge "Acme Ltd." into "Acme Ltd"                    OK  {"kept":"ws_p064_4c1c61_acme","removed":"ws_p064_4c1c61_acme2","moved":{"payments":1}}
payment after merge: contactId=acme customerId=acme2 unappliedCents=50000
duplicate customer still exists: false
paymentAllocations partyIds: []
apply the deposit to INV-1 (Acme Ltd)                REFUSED 400 INV-1 belongs to another customer
```

## P-06-5 (clearance): budget block on a bill update counts only the net change

`env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-budget-double-count.ts` (live `lf_review`, real `prepareDocumentPost` / `commitPreparedDocumentPost`, `budgetControl: block`)

```
create bill 800.00 (budget 1,000.00)         ACCEPTED (Supplies posted now 80000)
update: same bill, only the tags change      ACCEPTED (Supplies posted now 80000)
update: same bill, amount unchanged, note    ACCEPTED (Supplies posted now 80000)
update: amount 800.00 -> 900.00 (still < 1,000) ACCEPTED (Supplies posted now 90000)
control: update amount 900.00 -> 700.00      ACCEPTED (Supplies posted now 70000)
control: second bill 400.00 (700+400 > 1,000)  REFUSED 409 Over the budget for Supplies (2026-11-01 to 2026-11-30): budget $1,000.00, spent $700.00, this $400.00 → $1,100.00, $100.00 over
```

## P-06-6: PDF amounts ignore the currency's minor unit (PR-043)
`npx tsx audit/production-review/probes/p06-pdf-minor-units.ts` (no setup)
```
USD: typed "100.00" -> stored 10000 minor units | email body: $100.00 | PDF line: USD 100.00 | PDF total: USD 100.00
JPY: typed "10000" -> stored 10000 minor units | email body: ¥10,000 | PDF line: JPY 100.00 | PDF total: JPY 100.00
KWD: typed "1.250" -> stored 1250 minor units | email body: KWD 1.250 | PDF line: KWD 12.50 | PDF total: KWD 12.50
```

## P-06-7: emailing a held invoice approves it under the two-person rule (PR-044)
`env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-email-two-person.ts` (live `lf_review`, test mail transport; output filtered with `grep -v "^\[Database\]\|^    at "`)
```
accountant issues a 5,000.00 invoice (limit 1,000.00) -> approval stored: {"state":"awaiting","thresholdCents":100000,"requestedAt":"2026-11-29T21:31:02.979Z","requestedBy":"u_a_9b0bdc"}
accountant approves own invoice via save: REFUSED -> Under the two-person rule, someone else approves what you prepared
accountant clicks Email: SENT to p067-9b0bdc@example.com
mail transport saw: [ 'p067-9b0bdc@example.com "Invoice INV-1 from P067" attachments=1' ]
invoice after: status sent | approval {"state":"approved","decidedBy":"the accountant (preparer)"}
```

## P-06-8: the book-alert cash figure from the first 20,000 entries (PR-045)
`env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-monitor-cap.ts` (live `lf_review`; seeds 20,050 entries and removes them; the slow-query log line is filtered out)
```
seeded: 20050 entries, true cash balance 2005000 cents; alert threshold 2002500 cents (cash is ABOVE it)
checkBookAlerts notified: 1 [
  'Cash is low | The bank and cash accounts hold $20,000.00, below the $20,025.00 you asked to be told about.'
]
```

## P-07-1: TruthEngine reads decimal-comma amounts wrongly (PR-046)
`npx tsx audit/production-review/probes/p07-decimal-comma.ts` (no setup)
```
typed "12,50"      TruthEngine (cash movement, credit, bank line, transfer): 125000     moneyFormat (de-DE): 1250
typed "1.234,56"   TruthEngine (cash movement, credit, bank line, transfer): 123        moneyFormat (de-DE): 123456
typed "1 234,56"   TruthEngine (cash movement, credit, bank line, transfer): throws (Integrity Violation: Invalid amount format: 1 234,56) moneyFormat (de-DE): 123456
typed "0,99"       TruthEngine (cash movement, credit, bank line, transfer): 9900       moneyFormat (de-DE): 99
typed "12.50"      TruthEngine (cash movement, credit, bank line, transfer): 1250       moneyFormat (de-DE): 1250
```

## P-07-2: diagnostics console analysis crashes; insight text is currency-blind (PR-047)
`npx tsx audit/production-review/probes/p07-system-intel.ts` (no setup)
```
workspace currency JPY; cash ¥1,000,000; all-time revenue ¥3,000,000; all-time expenses ¥5,000,000
1) metrics exactly as DiagnosticConsole builds them: THROWS TypeError: Cannot read properties of undefined (reading 'filter') -> the console prints "Error: AI service unavailable. Please check your connection."
2) the same metrics plus timeSeries: [] (what the insights would say once the crash is fixed):
   [System Intel] Structural Concentration: Sector 'exp' represents 100.0% of total capital flow. Diversification recommended.
   [System Intel] Liquidity Constraint Detected: Deterministic check: Velocity-weighted Liquidity Proxy is 0.90. Business may face friction meeting short-term obligations.
3) revenue and expenses swapped (profit ¥2,000,000):
   [System Intel] Tax Liability Projection: Projected tax liability for current cycle is approximately $5,000. Allocate to reserve.
```

## P-07-3: cash-flow forecast balance ignores cash on hand (PR-048)
`npx tsx audit/production-review/probes/p07-forecast-balance.ts` (no setup)
```
bank balance today: $112,000.00 (100,000 opening + 6 x 2,000 net)
Dec 2026  inflow $  10000.00  outflow $   8000.00  Proj. Balance $4000.00
Jan 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $6000.00
Feb 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $8000.00
Mar 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $10000.00
Apr 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $12000.00
May 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $14000.00
```

## P-08-1: 1099-NEC Contractor Totals threshold and year (PR-049)
`npx tsx audit/production-review/probes/p08-1099-algo.ts` (no setup)
```
default inputs: {"year":"2026","threshold":600} | product threshold for 2026 1099-NEC box 1a: 200000 cents
payments: Ann $1,500.00 paid 2026-03 on a 2026-03 bill; Bob $2,500.00 paid 2026-01-10 on a 2025-12-20 bill
year 2026: Found 1 vendors exceeding the $600.00 threshold for tax year 2026. rows=["Ann Design $1,500.00"]
year 2025: Found 1 vendors exceeding the $600.00 threshold for tax year 2025. rows=["Bob Plumbing $2,500.00"]
```

## P-08-2: Dashboard tax set-aside (PR-050)
`npx tsx audit/production-review/probes/p08-tax-set-aside.ts` (no setup)
```
books: invoice $10,000.00 voided (net sales $0.00), rent $2,000.00 -> real profit -$2,000.00, no tax
calculateSafeToSpend: revenue 2000000 expenses 200000 netProfit 1800000 estimatedTax 378000 (rate 21%)
widget shows: "Est. Tax Set-Aside 30%" (slider default) above $3780.00 - the slider value is never passed to calculateSafeToSpend
```

## P-08-3: corporate-card import in 0- and 3-decimal claims (PR-051)
`npx tsx audit/production-review/probes/p08-card-import.ts` (no setup)
```
USD: statement says 120.50 -> charge.amountCents 12050 -> line text "120.50" -> claim line amountCents 12050  (same)
JPY: statement says 5000 -> charge.amountCents 5000 -> line text "50.00" -> claim line amountCents 50  (÷100)
KWD: statement says 1.250 -> charge.amountCents 1250 -> line text "12.50" -> claim line amountCents 12500  (x10)
```

## P-08-4: OFX export amounts and balance (PR-052)
`npx tsx audit/production-review/probes/p08-ofx.ts` (no setup)
```
JPY account, ¥10,000 deposit          -> CURDEF=JPY TRNAMT=100.00 BALAMT=100.00 DTASOF=20261031235959
EUR account in USD books, €100.00 in  -> CURDEF=EUR TRNAMT=110.00 BALAMT=100.00 DTASOF=20261031235959
```

## P-08-5: two-decimal CSV exports and import acceptance (PR-053)
`npx tsx audit/production-review/probes/p08-two-decimal-exports.ts` (no setup)
```
13-week forecast CSV, JPY books (in ¥500,000, out ¥200,000, closing ¥1,300,000): ["1","2026-11-23","2026-11-29","5000.00","2000.00","3000.00","13000.00"]
consignment CSV, JPY item at ¥1,200 x 3: ["Tea","T1","Out (ours, elsewhere)",3,"box",12,36]
import acceptance amountCents("1,234,000") = 123400000 (JPY books hold 1234000)  amountCents("1.250") = null (KWD)
JPY books that match the source exactly -> accepted: false | first difference: {"accountId":"bank","label":"Bank","sourceCents":123400000,"ledgerCents":1234000,"differenceCents":-122166000,"why":"balance differs"}
```

## P-08-6: Math.abs revenue in Intelligence algorithms (PR-054)
`npx tsx audit/production-review/probes/p08-abs-revenue-algos.ts` (no setup)
```
books: revenue $6,000.00 (10,000 - 4,000 credit note), COGS $1,000.00 (2,000 - 1,000 returned), rent $3,000.00 -> net income $2,000.00, margin 33.3%, gross margin 83.3%
DuPont ROE Decomposition: Return on Equity (ROE)=40.00% | Net Profit Margin=57.14% | Asset Turnover=0.64x | Equity Multiplier (Leverage)=1.10x
Cash Conversion Cycle (CCC): Cash Conversion Cycle=400 Days | DIO (Inventory)=243 Days | DSO (Receivables)=156 Days | DPO (Payables)=0 Days
Customer Churn & Attrition Analysis: Overall Churn Rate=0.0% | Total Customers=2 | Active=2 | At Risk=0 | Churned=0
Profitability Margin Heatmap: Overall Profit Margin=57.1% | High-Margin Projects=1 | At-Risk Projects=0
SaaS Unit Economics (LTV/CAC): Status=Insufficient SaaS Data
```

## P-08-7: bills list overdue badge vs bill page (PR-055)
`TZ=America/New_York npx tsx audit/production-review/probes/p08-bill-overdue.ts` (no setup)
```
TZ=America/New_York now=Sun Nov 22 2026 10:00:00 bill "due today" (open, due 2026-11-22): list badge Overdue=true | bill page daysOverdue=0
TZ=America/New_York now=Sun Nov 22 2026 10:00:00 bill "draft, due yesterday" (draft, due 2026-11-21): list badge Overdue=true | bill page daysOverdue=1
```

## P-08-8: lender-ready package figures (PR-056)
`npx tsx audit/production-review/probes/p08-lender-package.ts` (no setup)
```
JPY books, ¥1,000,000 sale   -> Period Revenue:                                10000.00 JPY | Open Accounts Receivable:                      10000.00 JPY
USD books, $1,000 + EUR 10,000 open (ledger AR $12,000.00) -> Open Accounts Receivable:                      11000.00 USD | summary.openReceivablesCents 1100000
```

## P-08-9: payment-run bank file amounts (PR-057)
`npx tsx audit/production-review/probes/p08-payment-run-file.ts` (no setup)
```
USD workspace, bill due $1,250.00 (stored 125000) -> bank file Amount="1250.00" Currency="USD"
JPY workspace, bill due ¥500,000 (stored 500000) -> bank file Amount="5000.00" Currency="JPY"
KWD workspace, bill due KWD 1.250 (stored 1250) -> bank file Amount="12.50" Currency="KWD"
```

## P-08-10: Consolidation summary (PR-058)
`npx tsx audit/production-review/probes/p08-consolidation.ts` (no setup)
```
books (posted only): US sales $50,000.00, UK rent $10,000.00, a $20,000.00 cash transfer US->UK (no P&L) -> consolidated revenue $50,000.00, expense $10,000.00, eliminations $0.00
screen: per entity US rev $120000.00 exp $0.00; UK rev $0.00 exp $10000.00
screen: Intercompany Eliminations $20000.00 | consolidated revenue $100000.00 expense $0.00 net $110000.00
```

## P-08-11: Xero documents import in a JPY workspace (PR-060)
`npx tsx audit/production-review/probes/p08-xero-jpy.ts` (no setup)
```
Xero export (JPY org): INV-100 net ¥50,000, tax ¥5,000, total ¥55,000
draft invoice: netCents 5000000 taxCents 500000 totalCents 5500000 (JPY minor unit = 1 yen -> shown as ¥5,500,000)
KWD org, total KWD 1.375 -> refused: Xero CSV row 2: "1.250" is not an amount with at most two decimals.
```

## P-10-1: quick entry amounts in JPY and KWD books (PR-061)
`npx tsx audit/production-review/probes/p10-magic-entry.ts` (no setup)
```
JPY books, typed "Paid 5000 for lunch with client" (¥5,000):
  CommandPalette parse: 5000 minor units = ¥5,000
  MagicEntry parse:     500000 minor units = ¥500,000 -> posted with currency JPY
  edit box for a correct ¥5,000 (5000 minor): shows "50.00"; typing 5000 over it saves 500000 minor (¥500,000); leaving it saves 5000
KWD books, typed "Paid 1.250 for taxi" (KWD 1.250 = 1250 fils): MagicEntry parse 125 fils (KWD 0.125)
```

## P-10-2: invoice and bill list Amount column, foreign documents (PR-062)
`npx tsx audit/production-review/probes/p10-document-list-currency.tsx` (no setup; renders the real column cells with react-dom/server)
```
Workspace currency USD.
  invoice ¥1,000,000 (about $6,500): list Amount column shows "$10,000.00"; correct "¥1,000,000"
  bill    ¥1,000,000 (about $6,500): list Amount column shows "$10,000.00"
  invoice €1,000.00: list Amount column shows "$1,000.00"; correct "€1,000.00"
  bill    €1,000.00: list Amount column shows "$1,000.00"
  invoice KWD 1,250.000 (about $4,070): list Amount column shows "$12,500.00"; correct "KWD 1,250.000"
  bill    KWD 1,250.000 (about $4,070): list Amount column shows "$12,500.00"
```

## P-10-3: dashboard safe-to-spend, autopilot (PR-063)
`npx tsx audit/production-review/probes/p10-safe-to-spend.tsx` (no setup; renders a run-time copy of the component with only the initial mode set to autopilot, written to `probes/.gen/`, which is git-ignored. Server rendering reads zustand's `getInitialState()`, so the probe seeds that. The payday date is today + 10 days, so it changes with the run date.)
```
USD books, $10,000 cash; one $9,000 bill due in 5 days, $8,500 already paid ($500 left):
  Your safety margin is thin. You can safely spend up to $74/day until your next income event on 2026-12-09 to remain fully balanced.
  Lock $9,000.00 matching 1 impending bills
  General Business Liability Insurance $1,200.00/yr ($98.63/mo)
  Enterprise Software & API Subscriptions $480.00/yr ($39.45/mo)
JPY books, ¥1,000,000 cash; one ¥100,000 bill due in 5 days, unpaid:
  All checks passed! You can safely deploy up to ¥866,192 today without impacting tax reserves, upcoming bills, or your safety buffer.
  Lock ¥100,000 matching 1 impending bills
  General Business Liability Insurance ¥120,000/yr (¥9,863/mo)
  Enterprise Software & API Subscriptions ¥48,000/yr (¥3,945/mo)
USD books, $10,000 cash; one EUR bill of €1,000.00 (amountCents 100000, document currency) due in 5 days:
  All checks passed! You can safely deploy up to $8,661.92 today without impacting tax reserves, upcoming bills, or your safety buffer.
  Lock $1,000.00 matching 1 impending bills
  General Business Liability Insurance $1,200.00/yr ($98.63/mo)
  Enterprise Software & API Subscriptions $480.00/yr ($39.45/mo)
```

## P-10-4: planning and report input boxes (PR-064)
`npx tsx audit/production-review/probes/p10-report-input-hundredths.ts` (no setup; the two parsers are extracted from the component source and compiled with esbuild at run time)
```
13-week cash forecast, JPY books, opening cash typed "1000000" (¥1,000,000):
  opening used 100000000 minor -> week 13 closing shows ¥100,000,000
13-week cash forecast, KWD books, opening cash typed "1000.000" (KWD 1,000.000):
  opening used 100000 minor -> week 13 closing shows KWD 100.000
Landed cost preview, JPY receipt of 100 units at ¥2,000 (goods ¥200,000), freight typed "50000" (¥50,000):
  extra used 5000000 minor -> freight ¥5,000,000, landed total ¥5,200,000, landed unit cost ¥52,000 (correct ¥2,500)
  the post panel beside it (LandedCostPostPanel.tsx:51) parses the same "50000" as 50000 minor
Hiring what-if (CashFlowPredictor.tsx:83 uses Math.round(hireSalaryDollars * 100): true), JPY books, salary typed 6000000 (¥6,000,000):
  annualBaseSalaryCents = 600000000 -> ¥600,000,000 a year
```

## P-10-5: register amount filters (PR-065)
`npx tsx audit/production-review/probes/p10-register-amount-filter.ts` (no setup; real `TransactionQueryEngine.query` and `IntentResolver.resolve`)
```
JPY books, entries: lunch ¥5,000, laptop ¥250,000, van ¥900,000
  grid Min Value typed 5000 (onChange: Number.parseFloat) -> ["van ¥900,000"]
  grid Max Value typed 300000 -> ["lunch ¥5,000","laptop ¥250,000","van ¥900,000"]
  typed search "> 5000" (MU-01 path, for comparison) -> ["laptop ¥250,000","van ¥900,000"]
KWD books, entries: taxi KWD 1.250, rent KWD 450.000
  grid Min Value typed 100 (KWD 100) -> ["rent KWD 450.000"] (rent is KWD 450 and passes; a Min of KWD 1,000 also passes rent:  ["rent KWD 450.000"] )
JPY books, AI query "show expenses over 5000": minAmountCents 500000 -> filter.minAmount 5000 (AICommandCenter.tsx:65) -> ["van ¥900,000"]
```

## P-11-1: production dependency audit (batch 11)
`npm audit --omit=dev --json` (needs registry access; the result changes as advisories are published)
```
npm audit --omit=dev (run 2026-11-29 against registry.npmjs.org):
  vulnerabilities: {"info": 0, "low": 0, "moderate": 0, "high": 0, "critical": 0, "total": 0}
  dependencies counted: {"prod": 461, "dev": 824, "optional": 84, "peer": 0, "peerOptional": 0, "total": 1285}
```
