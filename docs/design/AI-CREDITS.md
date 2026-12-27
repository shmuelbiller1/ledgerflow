# AI credits: one way to price, meter and show AI usage

**Owner decision (24 Dec 2026, #1470 D14):** failed AI calls are free to the customer; the markup covers them. The price of a successful call is the API cost plus the markup. Our own cost for failed calls stays in the trace so we can see what they cost. A background bill preparation or answer that makes no model call counts nothing.

Failed turns cost nothing. The 20% markup covers them. A failed call inside a turn that answers is free; the successful calls in that turn are charged at their own cost.

**Status (17 Dec 2026):** This is a historical design, not a description of a completed unified ledger.
Issue #1423 now records approved Pro/Enterprise credit packs, but checkout, durable purchased balances,
expiry, cross-workspace sharing and atomic spending are **not implemented**. Do not sell a pack or
apply the proposed new plan table until those boundaries are designed, tested and approved. Existing
plan allowances remain unchanged; the table posted on #1423 is a proposal, not a final decision.

Current partial-cost safeguard: when a successful assistant turn has at least one unpriced call, its
full rate-table estimate stays null. Known successful-call estimates are converted using the existing
markup; the remaining part of its original hold lasts only for its existing ten-minute lifetime. A
`partial` state remains visible in the stored trace after that hold lapses; the unknown remainder is
not guessed. Failed turns cost nothing; the 20% markup covers them. A failed call inside a turn that answers
is free; the successful calls in that turn are charged at their own cost.
This is workspace-scoped, not a shared durable credit ledger,
not a provider-spend ceiling, and not a completed reconciliation or refund policy. Historical null-cost
rows were not retroactively repriced; resolving them requires an audited policy and evidence.

Owner's request (26 Nov 2026): work out how AI use is charged. Measure what each call really costs us,
add a markup (failed calls cost nothing; the markup covers them), turn it into points the customer can see,
give each plan a default amount, and let the admin override a workspace (for example "treat as paid").


## Who sees the real cost (owner, 27 Dec 2026)

A customer sees credits only: used, left, and what each answer took. What the AI company charged LedgerFlow, an estimate of it, and the
markup are shown on LedgerFlow's own admin page and nowhere else. The server leaves them out of every answer a customer's browser or
connected app gets; hiding them on the screen is not enough.

## What happens today: three meters that disagree

| Meter | Used by | What it charges | Problem |
|---|---|---|---|
| `computeCreditBalance` ("compute credits") | `/api/v1/ai` tasks (receipts, forecasts, chat…), the brain route, developer classify | A **fixed weight per task** (`TASK_WEIGHTS`: a receipt is 150, a forecast 300, a strategic analysis 500). The brain route charges the **raw token count** as credits. | Not tied to what the call cost us. A workspace with no balance set gets **100,000 free credits** by default. |
| `apiQuotaTotalCentsUsed` | brain route, developer API | Cents, times the admin multipliers | Grows forever; nothing blocks on it, and the customer never sees it. |
| Assistant plan meter (SBX-2 Part 7) | the in-app assistant | The **real model cost** in cents, capped per month by plan (Free 25¢, Growth 500¢, Pro 2,500¢, Enterprise 12,500¢) | The only meter that's right, but it's separate from the other two. |

So the same customer can run out of one, have plenty of another, and see none of them. The admin
"credit balance" (AUP-04) is a **derived** number (base plus sharded counters), which is why editing
it was unsafe.

## The design: one AI credit balance, priced from real cost

### 1. Measure the real cost of every call (already built)
Every model call goes through the AI gateway, which records the model and the tokens and prices them
from the dated price table (`src/lib/ai/modelPricing.ts`). A model with no price row **cannot be used for
paid AI** until it has one: its cost is never guessed, and it is never given away by accident.

### 2. Price = cost × (1 + markup)
- **Default markup: 20%** (admin setting, global, with an optional per-workspace override).
- **Failed turns cost nothing; the 20% markup covers them. A failed call inside a turn that answers is
  free; the successful calls in that turn are charged at their own cost.** If the provider errors or
  times out and the turn fails, the customer pays nothing, and the markup is what covers the money we
  lost on those calls.
- **Why 20% and not 10%:** in our own model test (`docs/eval/runs`), some models failed to finish 17–33%
  of the hard questions. A failed call still burns tokens we pay for; a failed turn costs nothing and the
  markup covers it. 10% would often not cover that.
  The admin page shows the **measured failure overhead** each month (cost of failed calls ÷ cost of
  charged calls), so the markup can be set from facts, not a guess.
- Answers the books give without a model (code answers, the cache) cost nothing and are free, as today.
- **Own API key:** a workspace using its own provider key pays the provider directly, so its calls
  cost **0 credits** (the admin can still set a small platform fee per call).

### 3. Show it as AI credits
- **1 AI credit = $0.001** (a tenth of a cent) of price. Whole numbers are easy to read: "4,320 AI credits
  left this month".
- The ledger keeps the exact amount (to a millionth of a dollar), so a tiny call (0.06¢) is charged
  0.6 of a credit, not rounded up to 1. The screen rounds the **balance** down.
- What that means in practice (assistant, from the model test's average costs of 0.14¢ and 1.24¢ a turn):
  a simple question on the cheap model is about **1.7 credits**, and a hard one on the strong model about **15 credits**.

### 4. Where credits come from, in this order of use
1. **Monthly included credits** from the plan. They reset on the 1st (UTC) and do not roll over.
2. **Granted credits** from the admin (a gift, a goodwill credit, a trial). They don't expire unless the
   admin sets a date.
3. **Purchased credits** (top-up packs, phase 2). The 17 Dec decision supersedes the old no-expiry proposal: packs expire 12 months after purchase.

| Plan | Price | Included AI credits per month | About |
|---|---|---|---|
| Free | $0 | **250** | ~150 simple or ~17 hard assistant questions, enough to try it |
| Growth | $29 | **5,000** | ~3,000 simple / ~340 hard |
| Pro | $99 | **25,000** | ~15,000 simple / ~1,700 hard |
| Enterprise | $299 | **75,000** | ~45,000 simple / ~5,000 hard |

These carry over today's assistant caps (25¢ / 500¢ / 2,500¢ / 7,500¢ of cost) as credits of price,
so nobody's allowance changes shape. Enterprise's 75,000 is about 21% of its price in AI cost at most
(owner's final table, 22 Dec 2026).

### 5. When credits run out
The AI asks are refused with a clear message ("You've used this month's AI credits. They reset on
1 December, or buy more in Settings → Billing"). Everything that doesn't need a model keeps working.
Before a call, an estimate is **reserved** so two people at once can't overspend; after the call the
real price is charged and the rest of the reservation released.

### 6. Admin overrides per workspace (all audited)
- **Treat as plan:** give a workspace another plan's allowance without paying (for example "Pro, comped").
- **Unlimited AI:** no AI limit (today's `bypassBilling`, limited to AI).
- **Grant credits:** add N credits, optionally with an expiry date and a note.
- **Markup override:** for example 0% for a partner.

The admin never types a "balance". It is always calculated: included + granted + purchased − used.
This also answers **AUP-04**: the admin edits what goes *in* (plan, grants, markup), never the derived
total, so nothing can be counted twice.

### 7. What the customer sees
Settings → Billing → **AI credits**: credits left this month, when they reset, any granted or purchased
credits, and usage by feature (assistant, receipt reading, forecasts…) for this month and the last.

### 8. One ledger
Every charged or refused call writes one row: workspace, person, feature, model, tokens, **cost**,
**price**, **credits**, and whether it succeeded. The customer's screen, the admin's screen and the
failure-overhead number all read from it, so they can never disagree.

## Building it

**Phase 1 (one PR):**
- the credit ledger table (a migration, applied after merge)
- the metering service: reserve, then settle
- every AI route moved onto it, with `TASK_WEIGHTS`, the 100,000 default and the token-count credits removed
- the plan allowances
- the admin overrides and the failure-overhead number
- the customer's AI credits panel
- tests

The old counters stay readable for the history, but nothing charges them any more.

**Phase 2:** top-up packs through Stripe checkout (needs Stripe products, which only you can create).

## Owner decisions (defaults in use until you say otherwise)
1. **Markup:** 20%. Admin-editable.
2. **1 credit = $0.001.**
3. **Monthly allowances** as in the table above.
4. **Enterprise's credits:** decided, 75,000 (22 Dec 2026), worth up to ~$62.50 of our cost against $299.
5. **Top-up prices (phase 2):** at face value, 10,000 credits for $10.


## 17 Dec owner decision: purchased AI credit packs (#1423)

Pro and Enterprise may buy $10/$25/$50/$100 packs for 10,000/25,000/50,000/100,000 credits respectively; the later 17 Dec decision removed the $5 pack; no volume discount. Bought credits expire 12 months after purchase and are spent after the month's included credits; absent a different decision use the oldest pack first. Free and Growth cannot buy them. A fraction of a credit is allowed; the new ledger is to store integer thousandths. The constants in `src/lib/aiCredits.ts` capture the approved catalog only. They do **not** create a product, grant funds, change current allowance or open checkout. The proposed $0/$29/$99/$299 table, shared subscription allowances, 75,000 Enterprise allowance and annual rates remain proposed, not authorized implementation.

### Required implementation boundaries before selling packs

- Define a stable **subscription owner and shared-workspace membership** through #1335, including transfers, expiry, cancellation and overlapping grants. The current `assistantUsage` and reservation lock are workspace-scoped; summing their balances or exposing each workspace's plan allowance as a shared balance would duplicate purchasing power. Decide purchase eligibility from authoritative billing facts, not a request field or a temporary display override. Preserve current access while migration is unapproved.
- Use a durable, append-only pack/usage ledger with unique Stripe checkout/payment identity, integer milli-credits, explicit UTC purchase/expiry instants, attribution and an auditable mapping of each settlement to included/granted/purchased sources. Establish how a 12-month anniversary at leap day is defined before implementing expiry. Historical floating `aiCredits` and active holds need a compatibility/migration plan that does not reprice already-settled turns.
- Serialize reservations and settlements at the **shared subscription** boundary. Consume included credits before purchased credits, then oldest eligible pack first; define and test interactions with existing admin grants, expired packs, retries, month rollover, failed model calls and stale reservations. Spending, releases and idempotent settlement must commit atomically and never consume the same unit twice; failed turns cost nothing; the 20% markup covers them; a failed call inside a turn that answers is free; the successful calls in that turn are charged at their own cost. Provider costs and customer charges remain separate.
- Verify a server-created Stripe session against a server-owned price/currency/quantity and eligible subscription; grant once only after verified paid completion, handling duplicate/delayed events and confirmation races. Stripe success with lost local acknowledgement requires durable recovery. Refunds, disputes, partial refunds, cancellation/downgrade and already-spent packs need an explicit accounting and access policy before live sales. Preserve a customer's purchased rights; never treat a one-off session as a subscription upgrade.
- Owner-only purchase and tenant-isolated reads; prevent browser writes, imported backups or metadata forgery from creating credits. Check different workspaces on a shared subscription and unrelated tenants. Exercise real PostgreSQL concurrent final-credit reservations, payment replay, expiry/time boundaries, legacy balances and negative authorization, plus Stripe test-mode settlement and independent money/security/database review. Do not equate mocked signed webhooks with provider settlement.

The webhook now rejects payment-mode sessions from its subscription-upgrade branch, even with plan metadata; this is a safety prerequisite, **not a pack implementation**. Historical mode-less subscription events remain supported. Existing webhook and `verify-session` grants are legacy compute credits, not purchased AI credit packs.

As isolated groundwork, `allocatePurchasedAiCredits` produces a deterministic, all-or-nothing debit plan in integer thousandths for included credits followed by oldest eligible packs; it does not persist anything and is **not wired into live spending**. It uses exclusive expiry instants supplied by its caller and does not define anniversary calculation, admin-grant order, shared-subscription identity, reservations or concurrency. The eventual transaction must lock and reread the authoritative shared balance before applying any allocation.

`matchingPaidAiPack` is another pure, unconnected prerequisite: it compares an independently loaded server-owned order against a paid, payment-mode USD Checkout session and the approved exact price/credit catalog. Tests reject mismatched sessions, subscription mode, unpaid or free sessions, non-USD, changed amounts, forged credit values and the removed $5 tier. The helper does **not** authenticate Stripe, create/store an order, verify the subscription owner or eligibility, prevent replay, process refunds/disputes, calculate expiry, or grant or spend credit. It must not be used as an authorization boundary by itself; checkout and purchased balances remain disabled.
