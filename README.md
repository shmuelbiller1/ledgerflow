# 355,898 lines of live code

Counted after the last merge: 2026-12-28 18:09 UTC, [`d19bb1ff4d`](https://github.com/shmuelbiller1/ledgerflow/commit/d19bb1ff4d8f29aad3c1d70b743f61c8d83952c1). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,703 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 355,898 | +12,729 | +50,223 | +106,063 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 146,539 | 41% |
| Bookkeeping rules and shared code | 106,191 | 30% |
| Server | 103,168 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,391 | +551 | +2,039 | +3,923 |
| Tests | 333,471 | +16,501 | +79,725 | +171,236 |
| Tools and checks | 25,736 | +398 | +10,770 | +16,082 |
| Written by a tool | 8,646 | +321 | +7,975 | +8,039 |
| App code that nothing uses | 1,676 | +300 | +343 | +1,178 |

<details><summary>App code that nothing uses: 18 files</summary>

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
- `src/server/reports/reportCoverage.ts` (67)
- `src/lib/multiEntityBlueprints.ts` (61)
- `src/server/services/closeAutomationService.ts` (46)
- `src/lib/i18n/screens/index.ts` (31)
- `src/server/services/historicExposureService.ts` (25)
- `src/server/reports/reportNotes.ts` (21)
- `src/components/platform/GiveAccessPanel.tsx` (15)

</details>

A line of code is not a measure of worth: taking old code out makes the program better and the figure smaller. Made by `scripts/code-count.mjs`.
