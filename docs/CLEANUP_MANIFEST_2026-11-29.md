# Large-file clean-up: checked list (29 Nov 2026, AI #1)

Step 3 of the coordination clean-up. **Update 29 Nov: groups A–D were removed with the owner's OK** (they are in Git history before this change). The rest is unchanged. Each group below says what it is, what
reads it, and the verdict. Removal happens only for the groups marked **Remove**, in a small PR each, after the
owner's OK. Removing a file from `main` shrinks the checkout; the bytes stay in Git history.

How it was checked: every tracked file of 40 KB or more in `docs/` and `audit/` (251 files, 85 MB of the
85.5 MB in those trees) was searched for by name across the whole repository (code, tests, scripts, workflows,
docs). A file named anywhere stays unless the group's note says why the mention does not need the file.

## Keep (read by code, tests, CI or the app)

| What | Size | Why it stays |
|---|---|---|
| `docs/CODE_ATLAS.jsonl` | 34 MB | **Owner decision needed (below).** Canonical per-file database with hand-written review notes (`manual` records); `.github/workflows/code-atlas.yml` compares it byte for byte with a fresh extraction; `scripts/code-atlas.mjs` reads it. Frozen at 16 Oct (2,141 files). |
| `e2e/__screenshots__/` | 72 MB | Live Playwright visual baselines. |
| `docs/eval/rule-pack-snapshots/` | — | Read by `scripts/rule-pack-diff.ts` and its test. |
| `docs/help/`, `public/help/` | — | Bundled into the in-app help centre. |
| `docs/archive/one-off-fixers/`, `docs/archive/2026-11-llama-probe/` | — | Guarded by `scripts/archive-*.test.mjs`. |
| `supabase-config.json` (root) | 0.2 KB | Read by `scripts/generate-supabase-config.mjs` (an outside audit wrongly called it unused). |
| `docs/archive/COORDINATION_ARCHIVE.md`, `TRACKER_DONE.md`, `FOR_YOU_DONE.md` | 1.5 MB | The history moved out of the working files on 29 Nov; linked from them. |
| `audit/api-ui-verification-matrix.json`, `audit/api-ui-parity-review.json` | 0.7 MB | Cited by `docs/RELEASE_GATE.md` as evidence. |
| `docs/verification/*.md` and the images they name | — | Evidence cited by the release gate and by open items. |

## Removed 29 Nov (owner's OK)

| Group | Size | Evidence it is not needed |
|---|---|---|
| **A. 57 screenshots of UI PRs merged in October** (`docs/verification/images/{d81,d85,d96,d97,c72-c73-c75,ui2-trends-quotes}/`, listed at the end) | 5.3 MB | No file names them. Their folders are mentioned by four closed-task notes as "images in d85/…"; those PRs merged (D-81, D-85, D-96, D-97, C-72/73/75, UI-2 trends). Git history keeps them. |
| **B. Raw test console output** `docs/archive/audit/agent8-2026-11-05-session-2033/06-full-unit-output.txt` | 757 KB | A 5 Nov unit-test log; its one mention is the checkpoint note beside it, which keeps the result. |
| **C. Regenerable parity data** `audit/api-ui-parity.json` | 456 KB | Output of `scripts/api-ui-parity.mjs` (its only mention); run the script to rebuild it. |
| **D. October inventory maps** `audit/BACKEND_FUNCTIONALITY_MAP.csv`, `EVERY_UI_ACTION_MAP.csv`, `COMPLETE_FILE_INVENTORY.csv`, `DATABASE_OPERATION_MAP.csv` | 6.9 MB | Made 23 Oct when the repo had about a third of today's files, so they now mislead. Mentioned by `audit/README.md` (to be updated) and, as plain path strings in path-classification examples, by `src/tests/vercel-ignore-boundary.test.ts` and `scripts/ci-change-scope.test.mjs` — those tests do not open the files. |

Groups A–D together: about **13.4 MB**.

## Needs a decision

| What | Size | Choice |
|---|---|---|
| ~~`docs/CODE_ATLAS.jsonl`~~ **done 29 Nov: option (2)** | 34 MB | (1) keep as is; (2) move the hand-written `manual` records into a small file, stop committing the generated part, and change `code-atlas.yml` to generate it; (3) regenerate it for today's code (≈3× bigger). **Default: (1) keep** until someone works on the atlas. |
| `docs/eval/runs/*.json` (6 runs) | 5.5 MB | `scripts/assistant-model-eval.ts` says only the newest three are kept, but the 26–27 Nov reports in `docs/eval/` cite the older runs. **Default: keep** while those reports are current. |
| `audit/ai12/AI12_PR897_FULL.patch` | 252 KB | A saved patch of PR #897; remove once #897 is confirmed merged. |

## Group A: the 57 files

| File | Size |
|---|---|
| `docs/verification/images/d85/before-dashboard-1280-dark.png` | 273 KB |
| `docs/verification/images/d85/after-dashboard-1280-light.png` | 206 KB |
| `docs/verification/images/d85/after-dashboard-1280-dark.png` | 195 KB |
| `docs/eval/LUNA-VS-TERRA-2026-11-26-FULL.md` | 185 KB |
| `docs/verification/images/d97/guide-1280-light.png` | 158 KB |
| `docs/verification/images/d97/guide-1280-dark.png` | 156 KB |
| `docs/verification/images/d97/empty-1280-light.png` | 155 KB |
| `docs/verification/images/d97/empty-1280-dark.png` | 153 KB |
| `docs/verification/images/d81/after-settings-1280-light.png` | 151 KB |
| `docs/verification/images/d81/before-settings-1280-dark.png` | 150 KB |
| `docs/verification/images/d85/after-settings-1280-light.png` | 150 KB |
| `docs/verification/images/d85/before-settings-1280-dark.png` | 148 KB |
| `docs/verification/images/d81/after-settings-1280-dark.png` | 148 KB |
| `docs/verification/images/d85/after-settings-1280-dark.png` | 148 KB |
| `docs/verification/images/c72-c73-c75/after-quote-1280-dark.png` | 142 KB |
| `docs/verification/images/c72-c73-c75/after-quote-1280-light.png` | 139 KB |
| `docs/verification/images/d85/before-dashboard-390-dark.png` | 126 KB |
| `docs/verification/images/c72-c73-c75/before-quote-1280-dark.png` | 111 KB |
| `docs/verification/images/c72-c73-c75/before-quote-1280-light.png` | 109 KB |
| `docs/verification/images/d96/after-billing-1280-light.png` | 90 KB |
| `docs/verification/images/d96/before-billing-1280-light.png` | 90 KB |
| `docs/verification/images/d96/before-billing-1280-dark.png` | 89 KB |
| `docs/verification/images/d96/after-billing-1280-dark.png` | 88 KB |
| `docs/verification/images/d85/after-dashboard-390-light.png` | 74 KB |
| `docs/verification/images/d85/after-dashboard-390-dark.png` | 71 KB |
| `docs/verification/images/c72-c73-c75/after-delivery-1280-dark.png` | 68 KB |
| `docs/verification/images/c72-c73-c75/after-delivery-1280-light.png` | 68 KB |
| `docs/verification/images/c72-c73-c75/after-quote-390-light.png` | 67 KB |
| `docs/verification/images/c72-c73-c75/after-vendor-1280-dark.png` | 66 KB |
| `docs/verification/images/c72-c73-c75/after-vendor-1280-light.png` | 66 KB |
| `docs/verification/images/c72-c73-c75/before-delivery-1280-dark.png` | 63 KB |
| `docs/verification/images/c72-c73-c75/before-delivery-1280-light.png` | 63 KB |
| `docs/verification/images/d97/guide-390-light.png` | 62 KB |
| `docs/verification/images/c72-c73-c75/before-quote-390-light.png` | 61 KB |
| `docs/verification/images/d97/empty-390-dark.png` | 60 KB |
| `docs/verification/images/d97/guide-390-dark.png` | 60 KB |
| `docs/verification/images/d97/empty-390-light.png` | 59 KB |
| `docs/verification/images/c72-c73-c75/before-delivery-390-light.png` | 58 KB |
| `docs/verification/images/c72-c73-c75/after-delivery-390-light.png` | 58 KB |
| `docs/verification/images/d81/before-settings-390-light.png` | 55 KB |
| `docs/verification/images/d81/before-settings-390-dark.png` | 54 KB |
| `docs/verification/images/c72-c73-c75/before-vendor-390-light.png` | 53 KB |
| `docs/verification/images/c72-c73-c75/before-vendor-1280-dark.png` | 53 KB |
| `docs/verification/images/c72-c73-c75/before-vendor-1280-light.png` | 53 KB |
| `docs/verification/images/d85/before-settings-390-light.png` | 52 KB |
| `docs/verification/images/d81/after-settings-390-light.png` | 52 KB |
| `docs/verification/images/d81/after-settings-390-dark.png` | 51 KB |
| `docs/verification/images/d85/before-settings-390-dark.png` | 51 KB |
| `docs/verification/images/d85/after-settings-390-light.png` | 51 KB |
| `docs/verification/images/d85/after-settings-390-dark.png` | 50 KB |
| `docs/verification/images/c72-c73-c75/after-vendor-390-light.png` | 50 KB |
| `docs/verification/images/d96/after-billing-390-light.png` | 50 KB |
| `docs/verification/images/ui2-trends-quotes/before-quotes-390-dark.webp` | 49 KB |
| `docs/verification/images/d96/after-billing-390-dark.png` | 49 KB |
| `docs/verification/images/d96/before-billing-390-light.png` | 47 KB |
| `docs/verification/images/d96/before-billing-390-dark.png` | 47 KB |
| `docs/verification/images/ui2-trends-quotes/before-quotes-1280-dark.webp` | 45 KB |
