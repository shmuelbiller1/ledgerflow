# 364,928 lines of live code

Counted after the last merge: 2026-12-29 16:20 UTC, [`d435b12fe0`](https://github.com/shmuelbiller1/ledgerflow/commit/d435b12fe0f31020bd8dc10f2b7df7f92726ca07). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,750 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 364,928 | +16,562 | +48,896 | +115,093 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 149,071 | 41% |
| Server | 108,184 | 30% |
| Bookkeeping rules and shared code | 107,673 | 30% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,509 | +544 | +1,900 | +4,041 |
| Tests | 340,792 | +13,727 | +79,439 | +178,557 |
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
