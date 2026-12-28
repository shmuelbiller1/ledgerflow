# 348,656 lines of live code

Counted after the last merge: 2026-12-28 08:16 UTC, [`a73daff493`](https://github.com/shmuelbiller1/ledgerflow/commit/a73daff4937c7bc60f1cd1cde2ef28d7765bc5c3). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,660 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 348,656 | +5,487 | +42,981 | +98,821 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 144,114 | 41% |
| Bookkeeping rules and shared code | 104,983 | 30% |
| Server | 99,559 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 6,983 | +143 | +1,631 | +3,515 |
| Tests | 328,289 | +11,319 | +74,543 | +166,054 |
| Tools and checks | 25,735 | +397 | +10,769 | +16,081 |
| Written by a tool | 8,384 | +59 | +7,713 | +7,777 |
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
