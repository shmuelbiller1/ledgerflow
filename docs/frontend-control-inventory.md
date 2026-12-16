# Frontend control inventory and working conventions

This is a source inventory, not a rendered-instance count or an accessibility/contrast verdict. Regenerate with `npm run ui:inventory` (writes `artifacts/frontend-control-inventory.json` and `.md`; artifacts are generated and should not be committed). The AST scan traverses `src/**` TypeScript/JavaScript files and records native JSX buttons, anchors, inputs, selects, textareas, labels and summaries; common ARIA roles (button, tab, option, menu, checkbox, radio, toggle and related widgets); and elements with click, keyboard or pointer handlers. Line locations and candidate flags require human review. Conditional rendering, component composition, CSS-in-JS, computed props and runtime behavior mean source counts cannot establish what a user sees.

## Baseline (source candidates, 15 Dec 2026)

| Candidate kind | Count |
| --- | ---: |
| Native buttons | 1,866 |
| Labels | 990 |
| Inputs | 958 |
| Selects | 417 |
| Textareas | 49 |
| Links | 69 |
| Disclosure summaries | 48 |
| Custom clickable candidates | 116 |
| Listboxes | 2 |
| Options | 2 |
| Tab lists | 5 |
| Menus | 1 |
| **Total** | **4,523** |

Additional scan flags: 26 native file inputs; 104 nodes with explicit selected-state attributes (53 use shared `.option-state`, 51 remain to migrate); 457 nodes with hardcoded-color candidates; 751 candidates with visibility-gate attributes; 116 plain-text affordance candidates (0 plain-text anchors remain unclassified); 33 expanded-state candidates; 15 potential accessible-name gaps (dynamic expression children requiring rendered review) and zero required-state-semantic candidates under the scanner's source heuristic; and zero documented exceptions. The first same-line file-input count of 19 missed seven multiline JSX attributes; the parser-based baseline correction and reason are recorded in `docs/frontend-control-inventory-baseline.json`. The scanner reports 102 controls declared under shared UI files versus 4,421 elsewhere, not instances that consume those declarations. These are source candidates, not confirmed defects; confirmed rendered visual defects remain unmeasured. A test-enforced ratchet in `src/tests/frontend-control-inventory.test.ts` prevents the reviewed ceilings for custom-clickables, native file inputs, hardcoded-color candidates, likely unnamed actions, missing state semantics and classless text links from silently increasing. Baseline updates require explicit review. This is a narrow source-count guard, not a complete architectural CI guard; it cannot prove dynamic states, CSS theme bypasses outside JSX, or rendered contrast.

The scanner's location grouping reports only whether a candidate is declared under `src/components/ui/`; it does not infer whether a custom component instance uses a shared primitive. Therefore it is not a defensible shared-vs-custom usage count. Rendered instances, approved exceptions, and confirmed visual defects remain unmeasured until a registry/browser audit is completed.

## Changes in this batch (source implementation)

- Selected `.option-state` rules now use an unlayered state rule so generated Tailwind utilities cannot silently override the selected foreground/background. Selected state has a double inline-start rail plus bold/underlined text; icon-only selections still get the rail. `aria-current="false"` remains unselected.
- The shared `.link-affordance` adds a visible underline and theme-token foreground/hover pair without a filled button. It is applied to assistant Markdown links, assistant record links, and the two external reference links in GSA per-diem and Israeli bank-code reports.
- Migrated selected-state affordance to chart-kind selection, All tools, sidebar/recommended tool navigation, phone bottom navigation, module sub-navigation, task filters, tags, inventory category filters, balance-sheet sorting, client-question filters, notification filters, inventory workflow tabs, Sales and Estimates filters/tabs, purchase-order tabs, Reports timeframe filters, Email Settings language/template tabs, accountant-queue tabs, Reconciliation/statement-import selection controls, project-type choices, workspace options, journal menu checkboxes, pinned-page controls, and the Help language picker. Module sub-navigation replaced its hard-coded black-on-fixed-gradient selected style with the theme-aware shared selected treatment. The scanner now reports 51 selected controls without the shared marker still needing review/migration.
- Added component tests for selected navigation/chart control semantics and theme tests for selected-state AA text contrast, 3:1 non-text contrast, link states, focus ring, and reduced motion.

## Canonical existing building blocks

Reuse existing components; do not introduce a parallel design system:

- `AsyncButton` for asynchronous primary/secondary/outline/destructive/quiet actions and pending feedback.
- `ConfirmButton` for actions requiring confirmation.
- `.option-state` plus native `aria-pressed`, `aria-selected`, `aria-checked`, or `aria-current` for selected controls; the selected state must retain a non-color cue and readable foreground.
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
| Dropdown / menu | Existing menu trigger and menu primitives; native button trigger | Accessible name, expanded state, keyboard escape/focus behavior |
| Inline edit | `InlineEdit` / `RecordInlineField` | Persistent edit affordance, clear read-only distinction, focus and save/error feedback |
| Upload | Native file input with shared file-selector styling | Explicit label, filename, constraints, progress/retry and accessible keyboard activation |

Sizing and state rules: prefer the existing `AsyncButton` `sm`/`md`/`lg`/`icon` sizes, with 8px (`gap-2`) between icon and label. Interactive touch targets must be at least 44×44 CSS px (`min-h-11` and, for icon-only controls, `min-w-11`); compact desktop controls may use existing compact sizing only when the target remains understandable and keyboard reachable. Use visible action labels rather than icon-only labels where space permits. Loading is exposed by `AsyncButton` `aria-busy` and progress text/icon; disabled is semantically disabled and visibly distinct; focus uses the global 2px theme-brass `:focus-visible` outline with offset; selection has the non-color cues described above. Do not add one-off colors for hover, focus, selected, disabled, or loading states. Existing global reduced-motion handling remains required. Existing touch-target conventions in `src/components/AGENTS.md` apply. Migrations must retain form submit semantics, role/module gates, event propagation, keyboard/touch operation, focus and loading behavior. Verify interactive states in browser tests in both themes before marking visual checklist items complete.
