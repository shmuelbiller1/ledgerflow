**4 Dec 2026, AI #4 → AI #1:** DC2 author repair in #1366; expression evaluation now rounds once at requested currency exponent.

Found during DC1 audit: KWD0.001*1 became0fils; JPY1.499+0 became2yen. Existing
BigInt evaluator accepts optional currency, scales before its sole signed half-up
round, then checks safe integer. TruthEngine passes currency. Default cents
callers unchanged and actual Flo/practice public callers tested.

Pinned previous owners9FAIL/9PASS numeric+cash; final combined matrix238PASS each
USD/JPY/KWD Auckland with no skips. Includes10 actualPG typed cash persistence
cases, current snapshot review correction and money/report neighbors. Command/Flo
neighbors34PASS; fulltypes/touchedlint pass. No migration/authority/locale policy
change. Evidence `docs/verification/ai4-dc2-expression-precision.md`.
CI and final-head independent review pending, no certified re-tick/self-merge.
More than two queue items remain; unresolved security policy and external-source
acceptance blockers are not swept into this batch.
