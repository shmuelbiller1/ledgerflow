# What would let LedgerFlow charge twice as much

_See [`docs/COST_AND_PRICING_MODEL.md`](COST_AND_PRICING_MODEL.md) for the reproducible #1423 CR11 per-plan cost/pricing worksheet generated from saved evaluation evidence, with unknowns kept visible and suggested ranges marked as owner decisions._

Research note, 11 Nov 2026. Market figures come from a web search on that date and are mostly from
third-party comparison sites, not vendor price lists, so treat them as rough. Code facts come from
this repository at `main`. Sources are listed at the end.

## The finding in one paragraph

Adding features to a general small-business bookkeeping product does not double its price; that
market is anchored by QuickBooks at $38 to $340 a month and by Israeli invoicing tools at about
29 to 54 ₪ a month. Prices jump when one of three things changes: **who the buyer is** (an accounting
firm, a group of companies, a landlord), **what unit is billed** (per client, per entity, per rental
unit, per payment), or **what result is proven** (how much work was removed, that the books can be
trusted). LedgerFlow already holds most of the code for three of these moves. The work is to finish
one of them and price by its unit.

## What the market pays today

| Buyer | Product | Reported price | Billed by |
|---|---|---|---|
| Small business | QuickBooks Online | $38 / $85 / $140 / $340 a month | plan |
| Small business, Israel | Green Invoice, iCount | about 29 to 54 ₪ a month | plan |
| Group of companies | Intuit Enterprise Suite | est. $7,800 a year for one entity, $12,000 to $15,000+ for several | entity |
| Mid-market finance team | Sage Intacct | starts near $10,000 to $15,000 a year; $50,000 to $200,000 for multi-entity | user, entity, module |
| Landlord | Buildium | $62 to about $400 a month | plan |
| Landlord | AppFolio | $1.40 to $5 per unit a month, about $298 minimum | rental unit |
| Non-profit | Aplos | $79 to $229+ a month | plan |
| Accounting firm | Double (formerly Keeper) | $10 / $25 / $50 per client a month | client |
| Accounting firm | Digits | earlier listed $35 to $250 per client a month; now charges firms only when 95% or more of transactions need no human touch | client, outcome |
| Anyone paying bills | Bill | reported take of about 0.31% of payment volume | payment |

Three things stand out.

1. **The step from one company to several is the largest price step in the market.** QuickBooks
   Online Advanced handles one company. The next rung costs roughly 25 to 40 times more a year.
2. **Accounting firms pay per client**, and one firm brings tens or hundreds of clients.
3. **The newest pricing is tied to a measured result.** Digits bills firms only above a 95%
   no-touch rate. Investors have put over $100 million each into Rillet, Basis and Campfire on the
   same idea: fewer hours of accounting work.

## Seven strategies

Each says why it supports a higher price, what the code already has, and what to build.

### 1. Sell to accounting firms, per client, with a measured automation rate

**Why it pays.** Per-client pricing of $10 to $50 a month is established, with up to $250 reported
for a full ledger. Fifty clients at $25 is $1,250 a month from one sale.

**What you have.** A multi-client practice view (`src/components/dashboard/PracticeView.tsx`), a
month-end close with editable steps and sign-offs, workpapers per account, questions to clients,
roles, and an audit evidence pack.

**What to build.**
- **A no-touch rate per client.** Nothing in the code measures it today. Count the bank lines posted
  from a rule or from history that no person then changed, divided by all bank lines. Show it per
  client and for the firm. This number is what the price is attached to.
- **Calibrated automatic posting.** Post without review only where the past record supports it: for
  each payee, track how often the suggestion was accepted unchanged, and auto-post only above a set
  rate (for example 99% over at least ten cases). Everything else goes to review with its reason.
- **Decide once, apply to many.** Group unreviewed lines that look alike so one decision settles
  forty lines. The text similarity code for this exists (`src/lib/algorithms/tf-idf.ts`,
  `src/lib/algorithmInternals/similarity.ts`).
- **Connect the algorithms that are written and unused:** rule induction, recurrence detection,
  subset-sum matching, find-my-error and continuous close (all in `src/lib/algorithms/`).
- **A close-readiness score** per client: unreconciled lines, open questions, data problems, drafts.

### 2. Become the step between QuickBooks and Sage Intacct

**Why it pays.** This is the largest gap in the table, and it is exactly what LedgerFlow's design is
about: several companies, and any number of dimensions on every line.

**What you have.** Labels with accounting roles including self-balancing ones
(`src/lib/labelRoles.ts`), a balance sheet per label, intercompany screens, a group report with
eliminations and currency translation, and a verified group workflow (W12 in `RELEASE_GATE.md`).

**What to build.**
- **Automatic balancing between label values.** When one entry moves money between two properties
  or two companies, add the "due to" and "due from" lines automatically so each side balances alone.
  QuickBooks has no equivalent; this is the feature that makes a balance sheet per property real.
- **Mirror entries between related books.** Post an intercompany charge in one company and the
  matching entry appears in the other, linked by one shared id. The pairing logic exists and is
  unused (`src/lib/algorithms/shared-transaction-identity.ts`).
- **Eliminations that prove themselves:** a report showing every eliminated pair and any that do not
  match.
- **Ownership percentages** in consolidation, and a board showing which company has closed which month.

**Price by entity:** a base price that includes one company, and a fee for each further one.

### 3. Pick one trade and price by its unit

> **Not adopted.** The owner decided there are no per-unit limits or prices (17 and 22 Dec), and that the product is for
> any trade (`PLAN.md` §18). Kept as research.

**Why it pays.** A landlord with 200 units pays AppFolio about $300 to $1,000 a month, and
understands "per unit" immediately.

**Property is the closest fit.** You have Property and Unit as labels, profit per property, and a
balance sheet per label. Missing, as far as I could find: a rent roll, a ledger per tenant, owner
statements (no file mentions them), and separate handling of security deposits held in trust.

**Non-profits are second.** A self-balancing Fund label is fund accounting, and a grant spend-down
calculation exists in the algorithm list. Missing: a statement of functional expenses and release
of restrictions.

**A third option that is yours alone:** a business that files in both the United States and Israel.
The repository carries both tax engines and a verified workflow for each (W7 and W8). I did not
find evidence either way on whether competitors serve both in one product; it is worth five phone
calls to cross-border accountants to find out.

### 4. Take a share of the money that moves

**Why it pays.** It raises income per customer without raising the subscription. Reported shares
run from about 0.3% of volume for bill payment to 0.5% to 1% for platforms that embed payments, and
Xero paid $2.5 to $3 billion for a bill-payment company.

**What you have.** Card payment on the emailed invoice through Stripe, payment runs to vendors, and
Israeli bank code validation.

**What to build.** A platform fee on each card payment through Stripe's own mechanism for platforms,
pay-by-bank on the invoice link, and paying vendors from inside a payment run. Use a licensed
processor for all of it; moving money yourself brings licensing obligations.

### 5. Sell proof

**Why it pays.** Lenders, auditors and investors pay for books they do not have to re-check, and a
business with a loan covenant or an audit will pay to hand them over ready.

**What you have.** "Explain this number" down to the entries, an audit evidence pack, period locks,
reconciliation reports, and tests with hand-worked figures.

**What to build.**
- **A tamper-evident audit chain.** Each audit entry carries a hash of the one before, so any
  removal or change is detectable. Agent #6's audit notes this is absent, and a nightly hash anchor
  exists only as an unused algorithm (`src/lib/algorithms/continuous-close.ts`).
- **A lender-ready package:** statements, the reconciliation for each bank account, ageing, and a
  page stating what was checked and when.

**This one has a precondition.** The audit in `audit/claude-2026-11-11/` found that a writer can
change ledger tables directly. Proof cannot be sold until that is closed.

### 6. Answer the owner's real questions

"Can I afford to hire?", "When will I run out?", "Who will pay late?" A 13-week cash forecast and a
tax set-aside card exist. Add learned days-to-pay per customer and what-if scenarios, and sell it as
a higher plan. This is a smaller step than the others: an add-on, not a new buyer.

### 7. Change what the plans count

The plans in the code limit the number of entries and people (`src/server/middleware/planCapacity.ts`). The entry limit
charges people for using the product more and penalises the automation you want to sell. Count
companies, clients, units or payment volume instead: things that grow with the customer's own income.

## What I would do

**Strategy 1 first, then strategy 2 as the upgrade.**

- The firm channel needs the least new code; the practice view, close and workpapers are built.
- One sale brings many books, and per-client pricing is already normal in that market.
- A measured no-touch rate is where the market is heading, and you can show the number.
- Firms' clients include groups of companies, which is where strategy 2 sells itself.

## What will not do it

More reports and more calculators. There are about 167 report and tool views already, and seven
finished algorithms that no screen uses. Another one changes nothing about who buys or what they pay.

## Honest limits

- Every strategy here is a hypothesis until five real buyers in that segment say they would pay. Do
  those conversations before building.
- Buyers who pay more check more. A firm or a group will ask about the audit trail, direct database
  writes and reports worked out in the browser. Those three (see `audit/claude-2026-11-11/`) are
  preconditions for any of the higher prices.
- The prices above are other vendors' reported figures on one day, mostly second-hand.

## Sources

- [QuickBooks Online pricing after the August 2026 increase (auditfriendly.co)](https://auditfriendly.co/answers/quickbooks-online-price-increase-2026)
- [QuickBooks pricing 2026 (NerdWallet)](https://www.nerdwallet.com/article/small-business/business-software/how-much-does-quickbooks-cost)
- [Sage Intacct pricing guide (BPM)](https://www.bpm.com/insights/sage-intacct-pricing/)
- [Sage Intacct pricing (G2)](https://learn.g2.com/sage-intacct-pricing)
- [Sage Intacct pricing 2026 (Octura)](https://octurasolutions.com/resources/sage-intacct-pricing-2026-what-it-really-costs-and-alternatives)
- [Intuit Enterprise Suite pricing 2026 (ERP Research)](https://erpresearch.com/en-us/intuit-enterprise-suite-pricing)
- [QuickBooks Online vs Intuit Enterprise Suite (Certum)](https://www.certumsolutions.com/library/quickbooks-online-vs-intuit-enterprise-suite)
- [Buildium vs AppFolio pricing 2026 (CostBench)](https://costbench.com/compare/buildium-vs-appfolio/)
- [AppFolio vs Buildium (TenantCloud)](https://www.tenantcloud.com/review/appfolio-vs-buildium)
- [Best accounting software for non-profits 2026 (Dupple)](https://dupple.com/learn/best-accounting-software-nonprofits)
- [Green Invoice pricing](https://www.greeninvoice.co.il/pricing)
- [Double (formerly Keeper) pricing (G2)](https://www.g2.com/products/double-double/pricing)
- [Karbon vs Double buyer's guide 2026](https://ustechautomations.com/resources/blog/karbon-vs-double-for-accounting-firms-2026)
- [Digits announces outcome-based pricing (Accounting Today)](https://www.accountingtoday.com/news/digits-announces-outcome-based-pricing)
- [Digits outcome-based pricing (CPA Practice Advisor)](https://www.cpapracticeadvisor.com/2026/04/07/digits-announces-outcome-based-pricing-for-accounting-firms/181110/)
- [Digits pricing history (usagepricing.com)](https://usagepricing.com/blueprint/digits)
- [Rillet's raise (CPA Trendlines)](https://cpatrendlines.com/2026/08/24/rillets-raise-100-million-bets-on-fewer-accountants/)
- [AI accounting startups by funding (New Market Pitch)](https://newmarketpitch.com/blogs/news/ai-accounting-top-startups-fundraising)
- [Bill Q4 FY2025 earnings call (Alpha Spread)](https://www.alphaspread.com/security/nyse/bill/investor-relations/earnings-call/q4-2025)
- [Why Xero bought Melio (Benzinga)](https://www.benzinga.com/m-a/25/07/46419726/why-xero-took-a-2-5-billion-bet-on-this-b2b-payments-startup)
- [Embedded finance for vertical SaaS (Apideck)](https://www.apideck.com/blog/embedded-finance-vertical-saas)

## CR11: preliminary AI-only cost sensitivity (17 Dec 2026)

This is **not a margin, pricing recommendation, launch-capacity claim or production invoice**. It is a reproducible sensitivity calculation using the fixture results in [ROUTED-104](eval/ROUTED-104-2026-11-27.md), which reports 103/104 correct and about $0.175 for Luna-only, versus 99/104 and $0.476 for the historically routed run. They are different fixture runs, not guaranteed quality or current provider prices. The requested `LedgerFlow_AI_Testing_Complete_Archive.md` was not found in the repository or by exact-name search in the connected Drive; other archive evidence and provider invoices have not been verified. Earlier results noted in #1423 include $0.2651/208 Luna questions and $0.0062/20 OCR images; OCR quality was 12 entirely correct, so the OCR cost must not be treated as a working-feature or quality guarantee. Legacy OCR is currently disabled by the CR4 work.

Illustration: assume each paying workspace has **25 low / 200 normal / 1,000 heavy model turns per month**, and that every turn costs exactly the fixture average. These are arbitrary sensitivity inputs, **not measured customer use or a seat allowance**. `monthly AI $ = paying workspaces × turns per workspace × (fixture dollars ÷ 104)`. This deliberately excludes free workspaces, additional seats, long conversations, larger books, retry mix different from the fixture, cache/code-only answers, and failed/unsettled provider calls; real cost may differ substantially.

| Paying workspaces | Assumed monthly model turns each | Luna fixture $ | Routed fixture $ |
| ---: | ---: | ---: | ---: |
| 10 | 25 / 200 / 1,000 | 0.42 / 3.37 / 16.83 | 1.14 / 9.15 / 45.77 |
| 100 | 25 / 200 / 1,000 | 4.21 / 33.65 / 168.27 | 11.44 / 91.54 / 457.69 |
| 1,000 | 25 / 200 / 1,000 | 42.07 / 336.54 / 1,682.69 | 114.42 / 915.38 / 4,576.92 |

At the existing baseline $0/$29/$99/$299 per workspace, nominal monthly subscription revenue is `29 × Growth + 99 × Pro + 299 × Enterprise` (Free contributes $0); counts, discounts, churn, taxes and billing fees are not known. The gross revenue for 10/100/1,000 paying workspaces ranges from $290/$2,900/$29,000 if all were Growth to $2,990/$29,900/$299,000 if all were Enterprise; that is **not** net revenue or direct margin. Free-to-paid mix changes both resource cost and the per-paying-account burden and is unknown. A genuine direct-margin model must add measured non-AI compute/database, storage (including base64 JSONB), realtime, egress, backups, email, Plaid, support and subscription/payment processing, then subtract those costs and AI cost from net revenue. They are **unknown**, not zero. CR-D1 payment exposure must be analyzed separately from ordinary accounting workload; the payer of Stripe processing fees is not established.

Credit redemption is a different sensitivity from actual turns: at the current default markup, 250/5,000/25,000/125,000 credits represent $0.25/$5/$25/$125 of **marked-up estimated price**, or approximately $0.208/$4.167/$20.833/$104.167 of estimated model cost if fully redeemed at exactly 20% markup (`credits ÷ 1000 ÷ 1.2`). This is not a provider-spend ceiling: overrides, grants, zero-cost/failed turns, incomplete provider costs and estimate-versus-invoice differences matter. In particular, actual workload cost should not be inferred by assuming all credits are redeemed, and no seat or plan restrictions are proposed by this illustration. Verify actual provider tiers/invoices and the full CR10 workload matrix before proposing upgrade thresholds or industry-neutral allowances to the owner.

For a reproducible mixed-plan sensitivity rather than the uniform paying-only table, run `node scripts/cr11-cost-sensitivity.mjs` and its worked-figure tests with `node --test scripts/cr11-cost-sensitivity.test.mjs`. Its example deliberately assumes four Free books per paying book, a 60/30/10 Growth/Pro/Enterprise mix, 1/2/5/10 active seats per Free/Growth/Pro/Enterprise book, and equal 25/200/1,000 model turns per book. Those numbers are **illustrative, not observations or proposed allowances**; the worksheet does not truncate model turns at today’s credit limits, so a heavy-use Free example may exceed the current allowance. It reports plan-level cost per workspace and active seat, total gross subscription revenue, actual-turn AI sensitivity and a separate full-credit-redemption sensitivity at the default 20% markup. Unknown infrastructure, subscription fees and payment exposure are null; ordinary direct cost/margin stay null rather than implicitly treating unknown costs as zero. Other direct costs and payment exposure can be supplied as measured monthly totals to the exported function; payment exposure remains separate from the ordinary accounting margin. This is still not the complete CR11 model: provider/account invoices, actual use, telemetry and production workload costs remain required.

### Owner's 17 Dec proposal and approved pack prices

The issue's newer plan table is a **proposal**, not an instruction to change active prices, allowances or access. In particular, comparing full-redemption sensitivities at the default 20% markup, today's Enterprise baseline of 125,000 credits corresponds to about **$104.17** in estimated provider cost; the proposed 75,000 corresponds to **$62.50**, a difference of **$41.67** per fully redeemed allowance. This is not an invoice, guaranteed spend ceiling or forecast of redemption, and this branch does not reduce Enterprise access. The proposed annual charges ($290/$990/$2,990) are ten times monthly prices, but annual checkout remains unavailable and is not offered as implemented. The proposed allowances are shared across a subscription's workspaces; the current assistant ledger is workspace-scoped, so multiplying either allowance by workspace count would misstate the proposal.

The separate approved purchased-credit packs are $10/10,000, $25/25,000, $50/50,000 and $100/100,000 credits for Pro/Enterprise, valid for 12 months, spent after included credits (oldest first by default). At face value and a 20% markup the simple provider-cost sensitivities are approximately $8.33/$20.83/$41.67/$83.33, respectively; provider billing, failures, markup overrides, refunds and the actual debit basis can change economics. The pack catalog is recorded, but **checkout, purchased balances and shared/atomic spending are not implemented** and must not be represented as available to buy.

The worksheet also exports `evaluateWorkload` for a more explicit measured-attempt sensitivity: code and cache answers are counted separately, and ordinary initial calls, long-context initial calls, retries, fallback calls and OCR images each have their own count and rate. Long initial calls must not also be counted as ordinary initial calls; retries and fallbacks are extra attempts, not extra customer questions. The test fixture's independently worked example (80 × $0.002 + 20 × $0.01 + 10 × $0.002 + 5 × $0.02 + 4 × $0.001 = **$0.484**) is invented for arithmetic verification, **not** an observed usage mix or provider tariff. Unknown nonzero components make the total null while exposing only the known subtotal; no missing rate is silently zero. The Luna and routed 104-question fixture costs are whole-run averages and must not be treated as independent fallback or retry rates. Real attempt rates, OCR reliability, production mix, costs and invoices remain unknown.

### CR7 provider-cost reconciliation aid

The offline report includes legacy `AI_TASK_*` traces when they are present in the supplied export: each recorded model attempt (including failed attempts and zero-cost reports) is grouped as `legacy-task`, while missing costs remain unknown. A malformed task trace blocks comparison rather than silently disappearing. This does not establish that every task attempt or other provider activity was logged or exported, and cannot independently establish invoice scope. The legacy endpoint remains disabled; this report does not restore it.

`scripts/cr7-provider-cost-report.mjs` summarizes a local JSON array of already-exported `billingLedgerTraces` **data objects** by recorded route and model, showing reported calls, calls without a report, partial provider-reported USD-cent sums, unsettled reservations, older unattributed calls and malformed rows. It does not connect to the database, validate the export's workspace/time/provider scope, call the provider or access invoices. An authorized operator must prefilter an export to the correct period and account and protect the sensitive files. For an offline model-level comparison, supply a JSON object containing `metrics` and an independently prepared `invoice` array of `{ "model": "…", "costCents": 123 }` totals over standard input: `node scripts/cr7-provider-cost-report.mjs --confirm-aligned < input.json`. For a summary only, omit `invoice` and the flag. The flag is the operator's assertion—not an automated verification—that both inputs cover the same account, period and scope. Invoice totals must not include unrelated services, tax or credits; split and reconcile those separately. No route-level invoice attribution is inferred. A group's `complete` flag means all calls *in that valid group* reported a cost; it does not cover legacy/malformed/unsettled rows, other routes or missing invoices. Real PostgreSQL tests wrote two isolated workspaces and confirmed the selected workspace's stored metric was summarized without including the other. The optional comparison suppresses variances for partial/missing model coverage, missing invoices, unmatched models, legacy unattributed calls, malformed turns or outstanding reservations; it cannot detect omitted rows or independently verify the operator’s scope assertion. No real invoice was available or reconciled, and the result is not a basis for billing.

### CR6 local storage measurement probe

`scripts/cr6-storage-probe.mjs` measures a selected workspace in a **disposable loopback test PostgreSQL database only**. It discovers public workspace-scoped JSONB tables, selects the workspace row by its own ID (other tables by workspace ID), uses one read-only repeatable-read transaction, and reports per-table row counts, `pg_column_size(data)` sums and serialized JSON text bytes as decimal strings. For `documents`, it separately reports the number and serialized length of inline `data:` URLs; those bytes are already included in serialized JSON and must **not** be added again. The probe rejects unknown table selections, omits workspace IDs and row contents from output, and its PostgreSQL test checks a second workspace is excluded and stored rows are unchanged. It does not determine compressed TOAST/table/index allocation, WAL, egress, backups, external object bytes or any shared-provider cost, and has not been deployed or authorized as a billing meter. Logical serialized bytes and JSONB datum sizes are different measures, not a complete physical workspace bill. Provider usage and file lifecycle/deduplication still need an approved production design.

For verified monthly inputs, `summarizeDirectCosts` provides separate database, compute, storage, realtime, bandwidth, backups, email, banking, support and subscription-fee categories. It reports the known subtotal and leaves the total null if any category is unknown. Use **incremental, non-overlapping** figures: for example, do not add a storage charge twice when a provider invoice already includes it in database cost. To combine complete categories with `evaluateScenario`, pass the total **excluding** subscription fees as `otherDirectDollars` and pass the fee category separately; payment exposure is supplied separately and never included automatically. The categories are worksheet inputs, not claims about actual provider tiers or invoices.

The later 17 Dec decision removed the $5 pack. The reproducible `evaluatePackEconomics` helper in `scripts/cr11-cost-sensitivity.mjs` models full redemption and carries unknown fee inputs as unknown margins. As an illustration only, assuming a 20% **markup on provider cost** and a 2.9% + $0.30 card fee, a $10 pack has $8.33 in model cost and $0.59 in card fees, leaving approximately $1.08 (10.8% of revenue), before other costs; a $100 pack leaves approximately $13.47 (13.5%). A markup on cost is not the same as a 20% margin on revenue. Actual Stripe fees and fee liability remain unverified.

CR7 failed-call clarification: thrown provider attempts also count as missing token usage, even when a cost is reported. This is coverage evidence only; it does not change the established failed-turn charging policy.

CR7 missing-usage clarification: provider responses lacking valid input/output token counts no longer create a zero table-price estimate; the stored turn carries a null estimate and a count of calls with incomplete token data, while any explicitly reported provider cost remains separate. A missing cache count is treated as zero cached tokens for the rate-table estimate (a conservative full-input-rate assumption, not proof of no cache). For a successful partially priced turn, the existing credit calculation now retains the known successful-call subtotal and the unused part of the original temporary hold until its existing ten-minute expiry; the unpriced remainder is not guessed. A partial-settlement marker remains after the hold expires, and failed turns are still free. This is not full settlement or a provider-spend ceiling: unresolved cost reconciliation, durable shared-subscription settlement and provider-level safety ceilings remain open. The billing usage panel now discloses unpriced turns and marks legacy capacity values as unverified indicators rather than claiming all corresponding writes are blocked.

#### Shared-subscription sensitivity (illustrative, not implemented billing)

`node scripts/cr11-cost-sensitivity.mjs --shared-example` models 10/100/1,000 **paying subscriptions** using the existing $29/$99/$299 baseline and a 60/30/10 paid-plan mix. It assumes two workspaces per paid subscription, one workspace per free subscription, four free subscriptions per paid subscription, 1/2/5/10 seat-workspace assignments per Free/Growth/Pro/Enterprise workspace, and 25/200/1,000 model turns per workspace. The turn cost is the saved $0.175/104 fixture average, not a provider invoice, and turns are not capped. Full-redemption scenarios use the existing Enterprise baseline of 125,000 credits per hypothetical subscription, not the proposed 75,000; no allowance change is implied. These are input assumptions, not observed customer behavior or claims about the current workspace-scoped credit ledger.

| Paying subscriptions | All workspaces (including free) | Gross monthly subscription revenue | AI at 25 turns/book | AI at 200 | AI at 1,000 |
|---:|---:|---:|---:|---:|---:|
| 10 | 60 | $770 | $2.52 | $20.19 | $100.96 |
| 100 | 600 | $7,700 | $25.24 | $201.92 | $1,009.62 |
| 1,000 | 6,000 | $77,000 | $252.40 | $2,019.23 | $10,096.15 |

Revenue and included credits are multiplied by **subscriptions**, whereas actual-turn workload is multiplied by **workspaces**. The example reports seat-workspace assignments, not distinct people (one person can appear in several books), so its per-seat figure is not a verified per-person cost. `evaluateScenario` accepts `subscriptions` and `creditsPerSubscription` together per tier for this scope; if neither is supplied, it preserves the earlier one-book-per-subscription example. Infrastructure, fees, support, usage mix, provider invoices and actual subscription ownership remain unknown; ordinary margin remains null. The model neither implements a shared credit ledger nor establishes the approved plan table.

CR11 worksheet follow-up: `evaluateScenario` can also take a per-plan `aiDollarsPerWorkspace`, e.g. the `totalDollars` produced by `evaluateWorkload` for that plan's explicit initial/long/retry/fallback/OCR assumptions. This permits different workload mixes by tier instead of imposing one turn average on all plans. An unknown rate or nonzero-workload component remains null through the plan AI total and overall direct margin; `knownAiSubtotalDollars` is a partial subtotal, **not** a replacement total. Zero-workload or zero-workspace components need no hypothetical rate. Inputs remain estimates until measured account-scope evidence is supplied; no actual invoice or plan change is implied.

### Email activity: local evidence only (CR6)

`scripts/cr6-email-activity-probe.mjs` examines one selected workspace and a UTC calendar month in a **disposable loopback PostgreSQL test database only**, under a read-only repeatable-read transaction and statement timeout. It counts `emailEvents` rows by send/failed/pending-or-ambiguous-or-retry/provider-report/other status, plus distinct nonempty string message IDs among logged sends and sent rows without such IDs. Invalid/noncanonical or missing timestamps are counted separately across the selected workspace rather than silently assigned to a month. The output contains no recipient, subject, message ID or workspace ID. Test fixtures cover multiple workspaces, duplicate/missing/invalid IDs, UTC boundaries, malformed timestamps and provider reports.

**Not a billing or total-send meter:** document mail logging is not every `sendMail` caller (scheduled reports and notification emails follow other paths); unassociated provider webhooks may lack a workspace. Dunning claims can update a row from pending to sent while retaining its claim timestamp; reports may be duplicated or arrive later, provider IDs may be absent, and retention deletes older events. Distinct logged IDs do not establish successful delivery, provider-billable messages, unique recipients, or completeness. Do not add provider report rows to sends, infer charges, use the result as an entitlement, or set a cap from this probe. Production usage requires an owner-approved scope and retry/deduplication policy, complete instrumentation and reconciliation with provider invoices.
