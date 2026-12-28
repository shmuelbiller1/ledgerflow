# 358,804 lines of live code

Counted after the last merge: 2026-12-28 21:09 UTC, [`2c3c018238`](https://github.com/shmuelbiller1/ledgerflow/commit/2c3c0182384a17891260d9327753ff001f389578). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,719 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 358,804 | +15,635 | +53,129 | +108,969 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 147,282 | 41% |
| Bookkeeping rules and shared code | 106,772 | 30% |
| Server | 104,750 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 7,430 | +590 | +2,078 | +3,962 |
| Tests | 335,145 | +18,175 | +81,399 | +172,910 |
| Tools and checks | 25,738 | +400 | +10,772 | +16,084 |
| Written by a tool | 8,658 | +333 | +7,987 | +8,051 |
| App code that nothing uses | 1,588 | +212 | +255 | +1,090 |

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
