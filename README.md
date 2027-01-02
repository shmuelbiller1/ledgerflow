# 385,223 lines of live code

Counted after the last merge: 2027-01-02 10:24 UTC, [`3b15042d18`](https://github.com/shmuelbiller1/ledgerflow/commit/3b15042d187acba6b7185968919055128ca37fd0). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,877 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 385,223 | +7,348 | +39,009 | +118,040 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 153,096 | 40% |
| Server | 119,181 | 31% |
| Bookkeeping rules and shared code | 112,946 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 8,365 | +312 | +1,573 | +3,756 |
| Tests | 366,066 | +10,073 | +56,544 | +187,764 |
| Tools and checks | 26,345 | +544 | +1,989 | +15,962 |
| Written by a tool | 9,594 | +9 | +9,020 | +8,953 |
| App code that nothing uses | 1,588 | the same | +212 | +784 |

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
