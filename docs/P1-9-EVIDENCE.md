# P1.9 (OPEN-044) Shared Button Rules: Evidence

**What P1.9 asked for, in one line:** finish migrating mechanically safe repeated controls to the shared button family.

## Fault found

A repeated hand-rolled standard action button shipped on **50 screens** in **75 places**:

`min-h-11 px-4 rounded border border-[var(--line)]`

It copied the shared tonal button's 44px height, padding and border, but used 4px `rounded` instead of the shared 8px `rounded-lg`, and it had **no disabled look**. A disabled Export CSV or report action looked active and did nothing.

The copies covered 45 report screens (exports, reset, journey and review actions), 2 Work screens, 2 Settings screens and the shared record notes panel. No screen was skipped: every occurrence of that class in `src/**/*.tsx` was replaced.

## Shared rule and fix

- `src/index.css` already owns the one button family: `.btn-primary`, `.btn-tonal`, `.btn-quiet`, `.btn-danger` and `.btn-icon` share `min-h-11 px-4 rounded-lg border`, 14px text, weight 500, 150ms transition and `disabled:opacity-50 disabled:cursor-not-allowed`. The `.btn-tonal` rule supplies the surface, line border and hover treatment. No parallel style was added.
- All **75** legacy copies in **50** files now use `.btn-tonal`. Only the class string changed; button types, labels, disabled gates, click handlers and layout stay unchanged.
- A comment in `src/index.css` records the rule next to `.btn-tonal`: do not copy the legacy class; use the shared family.
- Rendered result: the 50 screens get the shared 8px radius and the shared disabled opacity/cursor. Compact controls, icon buttons and the other one-off button styles were not touched.

## Guard test and shrinking leftover set

`src/tests/p19-standard-button-guard.test.ts`:

1. checks that `src/index.css` still defines `.btn-tonal` inside the shared family with `disabled:opacity-50 disabled:cursor-not-allowed`;
2. scans every `.tsx`/`.jsx` source string and fails if `min-h-11 px-4 rounded border border-[var(--line)]` appears anywhere;
3. scans remaining one-off standard button copy (`min-h-11`, `px-4`/`py-2`/`py-3`, line/brass border, no `.btn-*`, no `.option-state`) against `src/tests/fixtures/p19-standard-buttons-leftover.json`.

The fixture is a ratchet: **82 files / 133 buttons** remain after this batch. A new file or a higher count fails; a stale or decreased entry must be lowered or removed in the same commit, so the leftover set can only shrink.

## Before and after

| Check | Before | After |
| --- | --- | --- |
| `min-h-11 px-4 rounded border border-[var(--line)]` buttons | 75 in 50 files | 0 |
| `.btn-tonal` buttons in source | 256; 75 legacy copies | 331; 0 legacy copies |
| One-off standard 44px tonal/primary copies in leftover ratchet | 208 in 132 files | 133 in 82 files |

## Tests run

- `src/tests/p19-standard-button-guard.test.ts` — 2 passed.
- `src/tests/p19-sales-purchases-controls.test.tsx`, `src/tests/p19-banking-journal-controls.test.tsx`, `src/tests/p19-reports-settings-controls.test.tsx` — 30 passed.
- `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit` — passed.
- `npx eslint --max-warnings 0` on all changed TypeScript/TSX files plus the new guard test — passed.
- `node scripts/ci-change-scope.mjs` on the changed files — passed (no old-folder files added; normal code build scope).

## Not covered

- No browser or end-to-end run was made locally (Playwright's `libglib-2.0.so.0` is unavailable in this environment). The look was verified from the shared CSS/source and the guard tests, not by viewing screens.
- The 133 remaining one-off standard button copies in 82 files are recorded in the ratchet, not claimed fixed here; compact buttons and custom clickables are separate P1.9 leftovers.
- No test was weakened, no baseline raised, and no permissions changed. No issue boxes were ticked.
