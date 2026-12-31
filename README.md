# 377,875 lines of live code

Counted after the last merge: 2026-12-31 20:44 UTC, [`bba17caac1`](https://github.com/shmuelbiller1/ledgerflow/commit/bba17caac1d2ee32aa34cbfd54da5fe2a12258d9). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,817 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 377,875 | +9,908 | +47,414 | +116,247 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 152,376 | 40% |
| Server | 114,562 | 30% |
| Bookkeeping rules and shared code | 110,937 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 8,053 | +352 | +1,943 | +3,728 |
| Tests | 355,993 | +12,583 | +74,578 | +185,154 |
| Tools and checks | 25,801 | +8 | +4,338 | +15,641 |
| Written by a tool | 9,585 | +90 | +8,757 | +8,948 |
| App code that nothing uses | 1,588 | the same | +215 | +892 |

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
