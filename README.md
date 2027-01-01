# 377,953 lines of live code

Counted after the last merge: 2027-01-01 03:11 UTC, [`70d99d02f5`](https://github.com/shmuelbiller1/ledgerflow/commit/70d99d02f5ce4a64273563b362917c7f3bd5eb02). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in 2,817 files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| **Live code** | 377,953 | +4,376 | +38,843 | +111,483 |

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
| Screens | 152,376 | 40% |
| Server | 114,635 | 30% |
| Bookkeeping rules and shared code | 110,942 | 29% |

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
| Database (all updates since the start) | 8,053 | +89 | +1,636 | +3,730 |
| Tests | 356,359 | +6,501 | +61,206 | +180,927 |
| Tools and checks | 25,801 | +8 | +1,644 | +15,496 |
| Written by a tool | 9,586 | +28 | +9,021 | +8,945 |
| App code that nothing uses | 1,588 | the same | +212 | +892 |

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
