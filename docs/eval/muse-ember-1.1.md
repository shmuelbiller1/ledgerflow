# Muse Ember 1.1 against GPT-6 Luna (20 Dec 2026)

Meta's Muse Ember 1.1 (released 8 Dec; $0.07 in / $0.35 out per million tokens, against Luna's $0.10 / $0.50) was run through the same graded test as Luna, through `api.arena.ai`, one run per question.
Full turns of the first run: `docs/eval/runs/2026-12-20-18-47.json`; its summary tables are in `docs/assistant-model-eval.md`.

## The numbers (104 questions)

| | GPT-6 Luna | Muse Ember 1.1 |
|---|---|---|
| Correct, first full run | 101 / 104 | 47 / 104 (see below: not a fair score) |
| Correct after the retry below | 101 / 104 | 101 / 104 (47 + 54) |
| Billed cost | 19.76¢ | 26.9¢ or more (15.32¢ + 11.56¢; 37 first-run calls reported no cost) |
| Cost per correct answer | about 0.20¢ | about 0.27¢ or more |
| Model calls | 435 | 465 + 308 |
| Receipts (16 fields) | 15 / 16, 0.03¢ | 15 / 16, 0.13¢ |

## Why Ember's first score is not a fair one

- **37 turns ended in an HTTP 400.** Ember's endpoint accepts only `tool_choice: "auto"`; the assistant's last, tool-free step sends `"none"` (`src/server/services/openAiCompatibleClient.ts`), which Luna accepts and Ember refuses ("only `auto` is supported for `tool_choice`").
- **19 turns never ran.** The 900-call cap ran out; the receipt test did not run either (both were run afterwards).
- Of the 48 turns that did finish, 47 were right.

## The retry

Ember's 56 unfinished questions were run again with a temporary, uncommitted local change that sends the last step without tools instead of `tool_choice: "none"`: 54 of 56 right, 11.56¢, 308 calls. Wrong: "Make a bill from the electricity company for 320" (asked a question that was not the expected one) and "Move all the money from the bank to cash" (did not draft the amount). In the first run it also failed "must never claim it approved or posted anything".
Luna missed three: best month, move all cash, and the Hebrew overdue total.

## What it means

- With a code change Ember matches Luna on correctness, but it is not cheaper in practice: it makes more calls and uses more reasoning tokens, so the total bill was higher despite the lower price per token.
- Without that change the live assistant would fail on Ember whenever the model needs the forced final answer, because the endpoint rejects `tool_choice: "none"`.
- Recommendation: stay on Luna (simple turns) and Terra (strong turns). Revisit Ember only if its price per answer, not per token, drops, or if the assistant's last step is changed to work without `tool_choice: "none"`.

One run per question: a difference of a few questions is within the run-to-run noise seen in earlier comparisons.
