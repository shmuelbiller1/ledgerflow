# Model evaluation — 2026-12-04 (D-31)

Produced by `npm run eval:models` (`scripts/eval/run-eval.ts`, scores in `src/lib/evalMetrics.ts`). Strict time split:
what is dated before **2026-04-01** is what the model knows; every later line is asked once.

| Fixture | SHA-256 |
| --- | --- |
| `scripts/eval/fixtures/categorisation.json` | `ba04d5715ce376f8c35a5d0d0ca2ba3fee9d4de7870bdc94203a912f98e9604b` |
| `scripts/eval/fixtures/tax-codes.json` | `1524a2801d61e79706cd1719bd9a2331ac47a2ba317a2fa5fdae0a2acc3a50bc` |

How to read it: **Accuracy** counts a line with no answer as not right. **P@N%** is the share right among the model's
most confident answers when it answers N% of all the lines ("not reached": it gave fewer answers than that). The
**calibration error** (10 bins) is how far the stated confidence is from how often it is right: 0 is exact.

These figures describe this fixture set only: small, made by hand, and not a measure of any customer's books.

## Bayesian classifier (categories from bank and card lines)

Trained on 91 lines; asked 40.

| | Lines | Answered | Accuracy | P@25% | P@50% | P@80% | P@100% | Calibration error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All | 40 | 38 (95.0%) | 92.5% | 100.0% | 100.0% | 100.0% | not reached | 0.019 |
| en | 16 | 14 (87.5%) | 87.5% | 100.0% | 100.0% | 100.0% | not reached | 0.052 |
| he | 14 | 14 (100.0%) | 92.9% | 100.0% | 100.0% | 100.0% | 92.9% | 0.028 |
| mixed | 10 | 10 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.009 |

### Wrong or unanswered

| Date | Input | Expected | Answered | Confidence |
| --- | --- | --- | --- | ---: |
| 2026-05-08 | SUNOCO 0412 | Fuel | (no answer) | — |
| 2026-06-15 | ALDI 4471 CHICAGO | Groceries | (no answer) | — |
| 2026-08-22 | ארקפה סניף | Travel & Meals | Groceries | 0.63 |

## `suggestTaxCode` (the tax code a document most likely needs)

History of 129 documents; asked 61. Confidence is the suggestion's weighted share.

| | Lines | Answered | Accuracy | P@25% | P@50% | P@80% | P@100% | Calibration error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All | 61 | 61 (100.0%) | 88.5% | 100.0% | 100.0% | 85.7% | 88.5% | 0.193 |
| domestic across the VAT rise | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.100 |
| domestic, after the rise | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.000 |
| foreign client, zero-rated | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.000 |
| moved abroad Feb 2026 | 7 | 7 (100.0%) | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.750 |
| new customer, new item | 5 | 5 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.480 |
| new domestic client, no history | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.460 |
| NY retail sale | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.000 |
| reseller: two errors, then the certificate | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.030 |
| residential lease, exempt | 7 | 7 (100.0%) | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.000 |

### Wrong or unanswered

| Date | Input | Expected | Answered | Confidence |
| --- | --- | --- | --- | ---: |
| 2026-04-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
| 2026-05-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
| 2026-06-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
| 2026-07-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
| 2026-08-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
| 2026-09-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
| 2026-10-25 | c-umbrella · i-consult · IL | IL-ZERO-EXPORT | IL-VAT-18 | 0.75 |
