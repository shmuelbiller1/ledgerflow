# Flo, the AI assistant: everything in one place (updated 29 Nov 2026)

## 1. Turn it on (Vercel)

In Vercel → Settings → Environment Variables, add the first five, then **redeploy**. The others are optional:

| Name | Value |
|---|---|
| `ASSISTANT_MODEL_API_KEY` | your Arena API key (mark it **Secret**) |
| `ASSISTANT_MODEL_BASE_URL` | `https://api.arena.ai/v1` |
| `ASSISTANT_MODEL_SIMPLE` | `gpt-6-luna` |
| `ASSISTANT_MODEL_STRONG` | `gpt-6.1-terra` |
| `ASSISTANT_MODEL_OCR` | `gpt-6-luna` (reads receipt photos) |
| `ASSISTANT_MODEL_OCR_API_KEY` | a key only for receipts (mark it **Secret**); left out, receipts use the main key |
| `ASSISTANT_MODEL_OCR_BASE_URL` | the address that key is for, when it is another company; the main key is never sent there |
| `ASSISTANT_MODEL_SETUP` | `gpt-6-luna` (Flo sets up a new business; left out, that step stays hidden) |
| `ASSISTANT_MODEL_SETUP_THINKING` | `low` |
| `ASSISTANT_MODEL_SETUP_SECONDS` | leave out; the longest one setup may take, 52 by default. More only helps with a higher `maxDuration` in `vercel.json` |

Arena serves both models under exactly these names. Its prices are the ones the app uses for AI credits:
Luna $0.10 / $0.50 and Terra $1 / $5 per million tokens (in / out), so the credit charges and the 20% markup are exact.

## 2. How Flo answers a question

1. **Questions the books answer exactly** (a balance, an invoice's status, a sum) are answered by code. These use no AI and cost nothing.
2. **Everything else goes to Luna**, the cheap model, except requests marked high-risk, which start on Terra (see section 6).
3. **If Luna fails, Terra answers instead.**
4. **Amount check:** every amount in Flo's answer must match the books. That means a figure there, a total, average, sum or difference of figures there, or a number the person typed.
   - If an amount doesn't match, Terra answers again.
   - If Terra's amount doesn't match either, the answer is shown with "Please check: I could not match … to a figure in your books."
5. **Long decimals are rounded** to the currency's cents before the answer is shown ($42,454.5454… becomes $42,454.55).
6. **Risky actions are only ever drafted.** Nothing is saved until the person approves it. The server also refuses:
   - voiding or deleting a paid invoice or bill;
   - deleting a contact that documents still use;
   - merging two contacts that look like different companies, unless the person ticks "Yes, these are the same business".

## 3. AI credits (what customers pay)

- 1 credit = $0.001. Price = what the model cost × 1.2.
- Included each month: Free 250, Growth 5,000, Pro 25,000, Enterprise 75,000. Credits reset on the 1st.
- Failed turns cost nothing. The 20% markup covers them. A failed call inside a turn that answers is free; the successful calls in that turn are charged at their own cost. Answers given by code cost nothing.
- In admin you can change a workspace's plan for credits, grant extra credits for the month, change the markup, or set "unlimited AI".
- A typical answer costs about 0.13¢ on Luna (about 1.5 credits) and about 1¢ on Terra (about 12 credits). A receipt read on Luna costs about 0.03¢.

## 4. Test results

All tests ran on a sample company's books, never on real data. Every question, answer, tool call and grade is in
`docs/eval/ALL-TEST-DATA-2026-11-27.md` and `docs/eval/runs/`.

### Chat questions

| Test | Result | Cost |
|---|---|---|
| Luna vs Terra, 118 turns (26 Nov) | Terra 115, Luna 111 | — |
| Luna, 104 questions × 2 (27 Nov) | 199 / 208 (96%) | 26.5¢ |
| Terra on only Luna's 11 misses | fixed 7, failed the same 3 risky ones | 21.7¢ |
| Luna with the new instructions, its misses + controls × 3 | 44 / 45 | 5.7¢ |
| **Luna alone, 104 questions, everything merged (27 Nov evening)** | **103 / 104** | **17.5¢** |
| Live switching Luna → Terra, same 104 | 99 / 104 (4 misses were normal run-to-run variation) | 47.6¢ |

What the tests settled:
- Luna handles almost everything.
- Terra is no better on risky requests. It made the same risky drafts as Luna, 6 times out of 6.
- The new instructions fixed the figure questions Terra used to win:
  - "cash" means cash and bank;
  - "Sales" means the Sales account;
  - "owed" means all open invoices, not just the overdue ones.
- The amount check caused **no false alarms** on 104 answers.

### Receipt photos (20 test receipts: English, Hebrew, mixed)

| Model | Store | Date | Total | Tax | Currency | All right | Cost |
|---|---|---|---|---|---|---|---|
| **Luna** | 18 | 15 | 19 | 19 | 19 | 12 | 0.62¢ |
| Terra | 17 | 13 | 19 | 19 | 19 | 10 | 4.14¢ |
| Haiku 5.5 | 18 | 13 | 14 | 16 | 14 | 8 | — |
| Gemini 3.8 Flash | 19 | 17 | 20 | 20 | 20 | 16 | 7.49¢ |
| Built-in reader, no AI | 12 | 0 | 19 | 0 | 20 | — | free |

Most "misses" are not mistakes:
- **Dates** like 06/03 (6 March or 3 June?) are left empty for the person to fill in, as intended.
- **Store names** with Hebrew and English mixed came back in the other word order; the name itself was right.
- **Luna's only real miss** was an airline e-ticket's total. That field is flagged for review, so nothing wrong is saved.

Gemini can't be used through the Arena key today: the app sends `gemini-*` models straight to Google.

## 5. What was built (all merged into `main`)

| PR | What |
|---|---|
| #1050 | AI credits: pricing, monthly balance, admin overrides |
| #1052 | 104 test questions, stricter grading, test books that refuse what the server refuses |
| #1053 | Model switching: Luna first, Terra on failure |
| #1054 | New instructions for Flo, and the "same business?" confirmation before merging contacts |
| #1055 | Long decimals rounded to cents in answers |
| #1056 | Amount check against the books, Terra retry and the "Please check" warning |
| #1057 | Receipt reading works through Arena / OpenAI (it was failing on every receipt) |

## 6. Waiting for you

- **Risky requests on Luna too?** Terra isn't safer, and starting them on Luna would cost about a third as much
  (17.5¢ instead of 47.6¢ on the 104 questions). *Until you answer:* no change. Reply "Luna for risky too" to switch.
- **Your Arena plan:** check that it allows real customer traffic and what its request limits are.

## 7. Still to do

1. Test books that look different: several currencies, partial payments, 1,000+ invoices, a closed period, another chart of accounts.
2. Tools: drill-down from a report figure to its entries, clearer "this field is missing" replies, exact command lookup.
3. Fewer tool calls: compact summaries, and no resending of results that haven't changed.
4. Optional: route `gemini-*` models through Arena too, so Gemini 3.8 Flash could read receipts.

### Legacy direct-provider features

The old `/api/v1/brain/analyze` endpoint and the non-OCR tasks on `/api/ai/process` (also `/api/v1/ai/process`) remain disabled: they used Gemini directly rather than the configured assistant provider, and return an unavailable error without charging credits. `parse-receipt` and `read-document` are now available through the configured, priced OCR model with workspace authorization and the existing AI-credit meter; they still return drafts and do not post ledger records. The separate brain classifier is unaffected. Assistant model configuration remains fail-closed: missing, unpriced or invalid models do not fall back to Gemini. OCR requires its own configured priced model (and a valid HTTPS endpoint for a non-Gemini provider), not the unrelated simple/strong settings.
