# 367,894 lines of live code

Counted after the last merge: 2026-12-29 21:07 UTC, [`0ff3aace0a`](https://github.com/shmuelbiller1/ledgerflow/commit/0ff3aace0a7e01d52b1776c973b652465ab130cc). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,761 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 367,894 | +19,528 | +51,862 | +118,059 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 149,846 | 41% |
| Server | 109,663 | 30% |
| Bookkeeping rules and shared code | 108,385 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,646 | +681 | +2,037 | +4,178 |
| Tests | 343,219 | +16,154 | +81,866 | +180,984 |
| Tools and checks | 25,793 | +291 | +10,079 | +16,139 |
| Written by a tool | 9,495 | +1,111 | +8,812 | +8,888 |
| App code that nothing uses | 1,588 | −88 | +385 | +1,090 |

<details><summary>App code that nothing uses: 16 files</summary>

No screen and no part of the server reaches these files. Some are used by tests or tools only.

- `src/areas/platform/domain/featureInventory.ts` (300)
- `src/lib/receiptFixtures.ts` (265)
- `src/lib/historicExposure.ts` (174)
- `src/server/services/fieldReencryption.ts` (109)
- `src/lib/flakyReport.ts` (94)
- `src/lib/modelEval.ts` (93)
- `src/lib/releaseNotes.ts` (87)
- `src/lib/closeAutomationMeasurement.ts` (77)
- `src/areas/tax/server/taxRecomputeService.ts` (75)
- `src/lib/closeAutomationExport.ts` (68)
- `src/lib/evalMetrics.ts` (68)
- `src/lib/multiEntityBlueprints.ts` (61)
- `src/server/services/closeAutomationService.ts` (46)
- `src/lib/i18n/screens/index.ts` (31)
- `src/server/services/historicExposureService.ts` (25)
- `src/components/platform/GiveAccessPanel.tsx` (15)

</details>

A line of code is not a measure of worth: taking old code out makes the program better and the figure smaller. Made by `scripts/code-count.mjs`.
