# Frontend control inventory and working conventions

This is a source inventory, not a rendered-instance count or an accessibility/contrast verdict. Regenerate with `npm run ui:inventory` (writes `artifacts/frontend-control-inventory.json` and `.md`; artifacts are generated and should not be committed). The AST scan traverses `src/**` TypeScript/JavaScript files and records native JSX buttons, anchors, inputs, selects, textareas, labels and summaries; common ARIA roles (button, tab, option, menu, checkbox, radio, toggle and related widgets); and elements with click, keyboard or pointer handlers. Line locations and candidate flags require human review. Conditional rendering, component composition, CSS-in-JS, computed props and runtime behavior mean source counts cannot establish what a user sees.

## Baseline (source candidates, 20 Dec 2026)

| Candidate kind | Count |
| --- | ---: |
| Native buttons | 1,848 |
| Labels | 991 |
| Inputs | 942 |
| Selects | 420 |
| Textareas | 48 |
| Links | 69 |
| Disclosure summaries | 1 |
| Custom clickable candidates | 113 |
| Listboxes | 2 |
| Options | 2 |
| Tab lists | 5 |
| Menus | 1 |
| **Total** | **4,442** |

Additional scan flags: 26 native file inputs; 108 nodes with explicit selected-state attributes (105 use shared `.option-state`; 0 undocumented controls remain; 3 documented switch-track exceptions are marked `ui-control-exception`); 0 nodes with hardcoded-color candidates; 772 candidates with visibility-gate attributes; 113 plain-text affordance candidates (0 plain-text anchors remain unclassified); 33 expanded-state candidates; 15 potential accessible-name gaps (dynamic expression children requiring rendered review) and zero required-state-semantic candidates under the scanner's source heuristic; and 3 documented exceptions. Text-like fields (inputs, selects, textareas, excluding documented exceptions) total 1,220: all 1,220 use `.input-field` in their JSX class attribute and none remain (4,442-candidate count includes fields whose class comes from a shared constant; the field count is a source migration metric, not a rendered verdict). The scanner reports 106 controls declared under shared UI files versus 4,336 elsewhere, not instances that consume those declarations. Direct-import adoption adds a source heuristic: 314 files outside `src/components/ui/` import a shared primitive (`ExpandableSection` 46, `RowTable` 146, `TanStackDataGrid` 33, `InlineEdit` 37, `LoadingState` 57, `ScreenDataNotice` 40, `EmptyState` 39 and others). Direct imports do not prove rendered instances. These are source candidates, not confirmed defects; confirmed rendered visual defects remain unmeasured. A test-enforced ratchet in `src/tests/frontend-control-inventory.test.ts` prevents the reviewed ceilings for custom-clickables, native file inputs, hardcoded-color candidates, likely unnamed actions, missing state semantics, selected controls without `.option-state`, fields without `.input-field` and classless text links from silently increasing. Baseline updates require explicit review. This is a narrow source-count guard, not a complete architectural CI guard; it cannot prove dynamic states, CSS theme bypasses outside JSX, or rendered contrast. Hardcoded-color detection imports `scripts/hardcoded-color-candidates.mjs`, which catches foreground `text-black`/`text-white`/`fill-black`/`stroke-white` literals and opacity variants (`text-black/75`, `placeholder:text-white/20`) that the older numbered-shade pattern missed.

The scanner's location grouping reports only whether a candidate is declared under `src/components/ui/`; it does not infer whether a custom component instance uses a shared primitive. Rendered instances, approved exceptions, and confirmed visual defects remain unmeasured until a registry/browser audit is completed.

## Changes in the design-system consolidation batches (20 Dec 2026)

- Authoritative specification added at `docs/DESIGN_SYSTEM.md`; tokens (`--lf-*` in `src/index.css`) define the 4px spacing scale, 44px control height, 8px control radius, 12px card radius, 14px button text, 16/18px icons, 1px border and 150ms transition. One button family (`.btn-primary`, `.btn-tonal`, `.btn-quiet`, `.btn-danger`, `.btn-icon`), `.input-field` and `.lf-expandable-summary` consume these values. Legacy undefined `btn-secondary` (30 uses, 16 files) became `.btn-tonal`.
- Selected state (`.option-state`) uses a soft accent fill, one brass boundary, semibold text as a non-color cue and no heavy underline, inset border, side rail or scale. All 105 non-switch selected controls now use it; the 3 remaining `role="switch"` controls are documented exceptions and the undocumented gap is 0 (was 51 at the start of consolidation).
- `ExpandableSection` now owns every section-level `<details>` in `src/components/` (46 direct-import consumers; 0 raw `<details>` outside the primitive), including dashboard, reports, settings, help, record details, maintenance, collaboration and Flo.
- 365 legacy `rounded-[32px]` values became `rounded-xl`; light/dark, indigo/blue and the remaining legacy palette families plus hex colors were moved to semantic tokens (`--panel`, `--surface`, `--elevated`, `--line`, `--text`, `--muted`, `--pos`, `--neg`, `--warn`, `--on-*`, code/brand preview tokens). Production `text-black`/`text-white`/`fill-black` foregrounds and opacity variants moved to semantic foreground tokens; print documents use `--paper`/`--paper-ink`. Hardcoded-color candidates fell from 460 to 0 with the expanded foreground detector.
- Keyboard focus uses the dedicated `--focus` token (dark `#8CD9FF`, light `#0A5C8A`; at least 3:1 against panel/ink pairs) in the global `:focus-visible` outline, inputs and focused financial grid cells (2px inset ring) instead of brass. Rendered light/dark ring checks live in `e2e/ledger-grid-keyboard.spec.ts`; unit contrast floors live in `src/tests/theme-contrast-pairs.test.ts`.
- 1,216 remaining text-like fields across 360 files received the shared `.input-field` class while keeping their existing utilities; fieldsWithoutSharedClass is now 0.
- Dashboard Refresh functional correctness (per-collection snapshot, server opening balances, opening-day fingerprint, loading recovery and refresh with hidden widgets) is delivered by prerequisite PR #1455 and its regression suite `src/tests/dashboard-refresh-snapshot.test.tsx`; this branch consumes it without changing accounting logic.
- Dashboard KPI charts gained a visible `Details` opener; the details drawer uses logical RTL-safe edges and larger chart labels; widget rows keep natural heights.
- Architectural contract tests in `src/tests/design-system-contract.test.ts` guard tokens, button family, selection balance, expandable adoption, retired conventions, dashboard snapshot, RTL drawer, phone quick-create and financial alignment. Component gallery covers buttons, expandable sections, selection states, links and money/table figures in both themes.
- Remaining limitations: the full 320/768/1024/1920 matrix, zoom and every module screen were not visually inspected; run the full CI visual suite and review screenshot changes before treating visual verification as complete. Dashboard Refresh functional correctness lives in separate PR #1455.

## Canonical existing building blocks

Reuse existing components; do not introduce a parallel design system. The full rules, token values,
selected-state contract, permitted exceptions and new-component procedure are in
[`docs/DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md).

- `AsyncButton` for asynchronous primary/secondary/outline/destructive/quiet actions and pending feedback; `.btn-primary`, `.btn-tonal`, `.btn-quiet`, `.btn-danger`, `.btn-icon` for native buttons share one 44px/8px-radius/14px/500-weight/150ms base.
- `ConfirmButton` for actions requiring confirmation.
- `.option-state` plus native `aria-pressed`, `aria-selected`, `aria-checked`, or `aria-current` for selected controls; balanced state = soft accent fill, one boundary, semibold text, no underline/inset border/side rail/scale.
- `ExpandableSection` for section-level disclosures (visible boundary, shared padding, chevron, native `<details>`).
- `.input-field` for 44px/8px-radius/14px inputs, with labels above fields.
- `InlineEdit` / `RecordInlineField` for editable record values, keeping read-only values distinguishable.
- Native semantic buttons, anchors, labels, inputs, selects and summaries for their respective semantics; icon-only actions require accessible names.
- Existing theme semantic tokens in `src/index.css` (including foreground/background pairs such as `--on-brass`); avoid hardcoded theme-specific foregrounds.

These conventions identify reuse points, not a claim that every existing instance conforms. The approved semantic mapping for new work and safe migrations is:

| Intent | Canonical approach | State/affordance contract |
| --- | --- | --- |
| Primary / secondary action | `AsyncButton` `primary` / `secondary` | Visible text, semantic theme foreground, pending label/state, disabled while pending |
| Destructive action | `AsyncButton` `danger`; `ConfirmButton` when consequential | Plain action label; confirmation where required; no color-only meaning |
| Icon-only action | Native `button` with existing icon sizing | `aria-label` or visible associated label; tooltip is supplementary, never the only name |
| Quiet/link action | Native anchor for navigation; `AsyncButton` `ghost` for mutation | Resting-state cue, keyboard focus, no heavy filled-button treatment for links |
| Toggle / selected option | Native checkbox/radio or button with `aria-pressed` and `.option-state` | State exposed semantically and visually; selected state has a non-color cue |
| Tab / segmented choice | Existing tab semantics or native buttons with `aria-pressed` | Correct tablist/selected semantics, keyboard operation, persistent selected indicator |
| Dropdown / menu | §9.1 variants: action menu, selection listbox, filter/popover dialog, action launcher and native select; existing `useDialog`, `.btn-*`, `.input-field`, `.option-state` | Accessible name, `aria-haspopup`/`aria-expanded`, keyboard move/Enter/Escape, focus return, RTL-safe edge |
| Inline edit | `InlineEdit` / `RecordInlineField` | Persistent edit affordance, clear read-only distinction, focus and save/error feedback |
| Upload | Native file input with shared file-selector styling | Explicit label, filename, constraints, progress/retry and accessible keyboard activation |

Sizing and state rules: prefer the existing `AsyncButton` `sm`/`md`/`lg`/`icon` sizes, with 8px (`gap-2`) between icon and label. Interactive touch targets must be at least 44×44 CSS px (`min-h-11` and, for icon-only controls, `min-w-11`); compact desktop controls may use existing compact sizing only when the target remains understandable and keyboard reachable. Use visible action labels rather than icon-only labels where space permits. Loading is exposed by `AsyncButton` `aria-busy` and progress text/icon; disabled is semantically disabled and visibly distinct; focus uses the global 2px `--focus` `:focus-visible` outline with offset (focused financial grid cells use a 2px inset `--focus` ring); selection has the non-color cues described above. Do not add one-off colors for hover, focus, selected, disabled, or loading states. Existing global reduced-motion handling remains required. Existing touch-target conventions in `src/components/AGENTS.md` apply. Migrations must retain form submit semantics, role/module gates, event propagation, keyboard/touch operation, focus and loading behavior. Verify interactive states in browser tests in both themes before marking visual checklist items complete.
