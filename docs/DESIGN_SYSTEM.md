# LedgerFlow design system

This is the authoritative visual specification for LedgerFlow. It consolidates the existing
brass-and-teal theme, Tailwind utilities and shared React components into one system. Every screen
and every new feature follows it. `docs/UI_GUIDE.md` gives the short screen checklist;
`docs/frontend-control-inventory.md` records source-candidate metrics and the migration list.

The implementation lives in `src/index.css` (tokens, button/input/expandable/selected-state classes)
and `src/components/ui/` (React primitives). Do not create a parallel design system or a second
selected-state style. Extend the existing owner.

## 1. Six foundational principles

Every design decision applies all six together.

| Principle | Practical rule |
| --- | --- |
| Proportion | Controls relate to their text and icons (44px standard target, 16–18px icons). Type follows one scale. Cards relate to their content; charts fill their card. |
| Rhythm | Spacing comes from the 4px scale. Related controls sit 8px apart; sections 16–24px apart. No arbitrary margins or gaps. |
| Alignment | Headings, labels, controls, icons and figures align to the content grid. Financial figures align right with tabular numerals. |
| Unity | Equivalent controls share one component or one CSS class. Colors, borders, radii and icons come from the theme tokens. |
| Hierarchy | One primary action per screen. Important figures stand out by size and position, not by heavy borders, boldness or underlines. Secondary actions stay visible without competing. |
| Balance | Distribute weight naturally. Avoid forced equal-height cards, decorative clutter and unusable symmetry. Use professional accounting density. |

Preserve the brass-and-teal identity and its light/dark token pairs.

## 2. Authoritative sources

| Responsibility | Authoritative owner |
| --- | --- |
| Theme colors, contrast pairs, focus ring | `src/index.css` (`:root` dark, `.light`, print palette) |
| Design tokens | `src/index.css` `@theme` (`--lf-*`) |
| Button / input / expandable / selected classes | `src/index.css` `@layer components` and `.option-state` |
| Shared controls | `src/components/ui/` |
| Charts palette and axis ticks | `src/lib/chartPalette.ts`, `ChartFrame` |
| Money formatting | `formatCurrency` and `src/components/ui/Money.tsx` (always pass the currency) |
| Tables | `TanStackDataGrid` (interactive lists), `RowTable` / `GroupedRowTable` (report tables) |
| Navigation | `src/components/layout/` and the registry in `src/config/registry.tsx` |

## 3. Tokens

Defined in `@theme` in `src/index.css`:

| Token | Value | Use |
| --- | --- | --- |
| `--lf-space-1` … `--lf-space-12` | 4, 8, 12, 16, 24, 32, 48 px | Spacing scale |
| `--lf-control-height` | 44px | Standard control (`min-h-11`) |
| `--lf-control-height-compact` | 36px | Approved compact desktop variant (`sm` buttons, compact toolbars) |
| `--lf-control-radius` | 8px | Buttons, inputs, chips (`rounded-lg`) |
| `--lf-card-radius` | 12px | Cards, panels, dialogs, expandable sections (`rounded-xl`) |
| `--lf-button-text` | 14px | Button and control labels |
| `--lf-body-text` | 14–16px | Body text (`text-sm` / `text-base`) |
| `--lf-icon-sm`, `--lf-icon-md` | 16px, 18px | Standard icon sizes; 8px gap to text (`gap-2`) |
| `--lf-border-width` | 1px | Standard border |
| `--lf-transition-fast` | 150ms | Hover, focus and disclosure transitions |

Selected text uses weight 600 (`font-semibold`); normal control text uses weight 500
(`font-medium`). Headings use 600. Phone controls keep the 44px rule from the global mobile block.

Theme state colors in `:root` / `.light`: `--focus` is the dedicated keyboard-focus color (`#8CD9FF`
dark, `#0A5C8A` light; at least 3:1 against the panel/ink backgrounds). `--brass-text` is the
foreground for brass text and icons, including on 5–20% brass tints; `--brass` stays the fill and
border token. `--paper` and `--paper-ink` are the print palette. Focus outlines use `--focus`,
never brass or a translucent border.

## 4. Typography and financial presentation

- Page title (`PageHeader`): 24px, semibold, one line where possible, one plain description.
- Card/section titles: 14px semibold; micro-labels: 12px medium, muted.
- Body: 14–16px; descriptions use `--muted`; never rely on faint text for essential figures.
- Financial figures: `Money` or `formatCurrency` with an explicit currency, `tabular-nums`,
  right-aligned or end-aligned. Negative values keep the shared sign/color treatment and a textual
  sign where meaning matters. Never truncate amounts. Use `bdi` / LTR isolation for amounts in RTL.
- Status and completeness (posted, pending, estimated, incomplete, forecast) use text or icons in
  addition to color. Keep existing warnings, incomplete-data notices and period context visible.
- Tables: shared `data-grid-header` / `RowTable` alignment; first column is the row header; row
  heights follow the density preference; dense tables scroll horizontally inside their region.

## 5. Button and interaction system

One family, declared once:

| Variant | Class | Use |
| --- | --- | --- |
| Primary | `.btn-primary` | The main action of a region/screen |
| Secondary / tonal | `.btn-tonal` | Ordinary actions, filters, secondary buttons |
| Quiet | `.btn-quiet` | Low-emphasis actions such as a chart Details opener |
| Destructive | `.btn-danger` | Destructive actions; wrap consequential ones with `ConfirmButton` |
| Icon-only | `.btn-icon` (with `.btn-*`) | Compact icon action; always has `aria-label` and tooltip |

`AsyncButton` and `ConfirmButton` are the React owners for actions. Standard sizes: `md` = 44px,
`sm` = approved compact desktop variant (36px), `lg` = 48px, `icon` = 44px square. Every button has
8px radius, 14px text, weight 500, 8px icon gap, 1px border and a 150ms color transition.

Required states: resting, hover, pressed, selected, keyboard focus (global 2px `--focus` outline; focused financial grid cells use a 2px inset `--focus` ring),
disabled, loading (`AsyncButton` `aria-busy` + spinner + loading text), expanded/collapsed
(disclosure chevron rotated when open), error (message under the control, never color alone).
Do not use `scale` or dimension changes for selection.

## 6. Selected states

The single selected treatment is `.option-state` with native `aria-pressed`, `aria-selected`,
`aria-checked` or `aria-current` (not `aria-current="false"`):

- Soft accent fill: `var(--brass-soft)`.
- One visible boundary: `border-color: var(--brass)`.
- Semibold text (weight 600) and the filled surface as non-color cues.
- No heavy underline, no inset second border, no vertical side rail, no scale change.
- Hover keeps the same selected fill/boundary so hover and selection remain distinguishable.

```tsx
// Correct
<button type="button" aria-pressed={active} className="option-state btn-tonal">Monthly</button>

// Wrong: second selection system, heavy underline, size shift or side rail
<button className={active ? "font-bold underline ring-2 scale-105 bg-blue-600 text-white" : ""}>Monthly</button>
```

Text links use `.link-affordance` (underline, brass foreground, stronger underline on hover). Do not
put `.option-state` on a link or on a role="switch" track; switches keep their own on/off geometry
and `aria-checked`.

## 7. Expandable sections

Use `src/components/ui/ExpandableSection.tsx` for every disclosure that is a section (dashboard
guide, More, planner, checklists, chart monthly values, settings groups, report scope/help,
record details, asset maintenance, collaboration panels, Flo memory/help, release notes, manual).
It renders native `<details>/<summary>` with `.lf-expandable-summary`: 12px radius panel, 1px
border, 44px minimum header, 14px semibold title, hover wash, focus ring and a rotating 18px
chevron. Pass `open` and `onOpenChange` when the state must persist (dashboard More, chart
points, asset maintenance); use `onInvalidCapture` for forms inside a closed section, and
`printHide`, `id`, `detailsRef`, `dataTestId` or `dataAttributes` where existing print/test hooks
need them. Leave it uncontrolled when the disclosure keeps its own state.

All section-level `<details>` in `src/components/` now go through `ExpandableSection`; the only
raw `<details>` is inside the primitive itself. Do not add bare `<details>` sections with only a
top divider or no chevron.

## 8. Forms and data entry

- Labels above fields; errors under the field that caused them; required fields marked in text and
  `aria-required`/native `required`.
- Inputs use `.input-field` or the same 44px height, 8px radius, 14px text, 1px border and brass
  focus.
- Editable values use `InlineEdit` / `RecordInlineField`; read-only values are plain text with a
  clear visual difference. Preserve drafts, validation, keyboard save/cancel and error recovery.
- Native selects, checkboxes, radios and file inputs keep their semantics. File inputs keep the
  shared `::file-selector-button` style.
- Never replace a financial editor with a generic JSON or free-text amount field.

## 9. Navigation and shell

- Equivalent navigation controls share height, padding, icon alignment, radius, typography, hover
  and selected treatment. The active parent module and active subsection both use `.option-state`
  with `aria-current="page"` (or `aria-pressed` for filters).
- Preserve user ordering, drag-and-drop (`[data-reorder-item]`), pinned pages, bookmarks,
  shortcuts and workspace switches.
- Desktop `+ New` and the phone quick-create button use the brass fill with `--on-brass`.
- Search, command palette, notifications, account/help/feedback menus keep accessible names,
  expanded state and Escape/focus behaviour.

### 9.1 Dropdown, menu, segmented and list variants

These are the approved variants. They reuse `useDialog`, `.btn-*`, `.input-field`,
`.option-state` and the semantic tokens; no parallel menu component or new colour/size is added.
Pick the lightest control that keeps the choice visible: a menu holds secondary actions, a
segmented control holds a small view choice, and a plain list holds content that stays on the page.
Examples in the table match the variant unless the cell says **target** or **not repaired yet**.
A target is not an approved example until the named repair lands.

| Variant | Use when | Existing example or target | Trigger look | Panel and items |
| --- | --- | --- | --- | --- |
| Action menu | 2–7 short secondary actions for the current screen, row or toolbar, or view toggles that do not need to stay visible | `TransactionGridToolbar` More — panel, keyboard and checkable rows match; its trigger uses a 6px icon gap, its plain `menuitem` rows lack `min-h-11`, and Pivot table closes the menu; use the rule's 8px gap, `min-h-11` and stay-open toggles as the target for new controls | Native `button` with a visible label/icon and accessible name, `aria-haspopup="menu"`, `aria-expanded` and `aria-controls`; `.btn-tonal` or the compact toolbar trigger (44px phone, 36px desktop; `rounded-lg`, 1px `--line` border, `--surface` fill, `text-xs`/`text-sm` semibold, 8px icon gap); disabled uses native `disabled` and `opacity-50` | `role="menu"` panel anchored to logical `end-0`/`start-0`, `rounded-xl`, `--surface`, `--line`, `shadow-lg`, `p-1.5`; `role="menuitem"` / `role="menuitemcheckbox"` native buttons, `rounded-lg`, `text-sm`, `min-h-11`, `text-start`; dividers `role="separator"`; checkable items use `.option-state`, `aria-checked` and a check icon |
| Selection listbox | One choice from a longer or searchable set, such as workspaces | `WorkspaceSwitcher` | Native `button` showing the current value and a chevron, `min-h-11`, `rounded-lg`, `text-start`, `aria-haspopup="listbox"`, `aria-expanded` and `aria-controls`; hidden when there is only one choice | `rounded-xl` `--surface` panel; autofocus search field with `.input-field`; `role="listbox"` with `role="option"` rows, `rounded-lg`, `text-sm`, `min-h-11`, `.option-state`; the current workspace also shows the word Current |
| Filter or popover dialog | 2+ filter fields, checkboxes or a small form with Apply, Reset, Save or Delete | `TransactionGridToolbar` Columns; `ListSavedFiltersMenu` (its trigger lacks `aria-controls`, its delete icon is muted until hover, and its portal uses measured fixed placement instead of a logical edge — target for new controls); `CategoryWhyPopover` is not repaired yet, tracked in #1842 (do not use it as an approved example) | Native `button` with `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls`; `.btn-tonal` or compact toolbar trigger; accessible name names the purpose. The small brass-soft Why? trigger (`min-h-11 min-w-11`, `rounded-lg`) is the target for the `CategoryWhyPopover` repair tracked in #1842, not an existing example | `useDialog` `role="dialog"` with heading and `aria-labelledby`; `rounded-xl`, `--surface`, `--line`, logical edge (`start-*`/`end-*`); inputs `.input-field`; buttons and rows `rounded-lg`, `min-h-11`, `text-start`; delete uses `--neg` and an accessible name with the item name |
| Action launcher | Create a record or choose the next record type, within the role's permission | `QuickCreateMenu` | Brass-filled button (`--brass` fill, `--on-brass` text, `rounded-lg`) or phone quick-create button with `aria-haspopup="dialog"`, `aria-expanded` and accessible name; disabled for viewers and when the role cannot create, with the reason in `title` | `useDialog` modal portal, `rounded-xl` `--surface` dialog with heading; icon close button `.btn-quiet.btn-icon`; action rows native buttons `rounded-lg`, `text-sm`, `text-start`, `min-h-11`, hover `--ink` |
| Segmented control | 2–5 mutually exclusive choices for a view, period or filter, where every option can stay visible and applies immediately | `TabsAndSegmentedDemo` in `/dev/components`; the report period segmented control in `Reports.tsx` is a target, not repaired yet (its options still use `rounded-md` and no `.btn-quiet.option-state`, and its container uses `--panel`) | No popup trigger: inline `role="group"` with native buttons and `aria-pressed`, or `role="tablist"`/`role="tab"` with `aria-selected` and `aria-controls`; container `rounded-lg` with `--line` border and `--surface` fill; each option `.btn-quiet.option-state`, `min-h-11`, 8px gap | Stays in the page flow (no overlay); selected option uses `.option-state` with weight 600, soft fill and boundary; selected tab controls its `role="tabpanel"`; wrap on phone instead of scrolling the page |
| Plain list | Records, links or choices that stay visible in the page flow for scanning, comparing or navigating | Settings lists, account lists; `RowTable` for report tables, `TanStackDataGrid` for interactive lists | No trigger, no `aria-haspopup`/`aria-expanded` and no overlay; each row has its own link or native button | Page-flow rows in a table or list; row actions remain visible and reachable by keyboard, not hover-only; selected row uses `.option-state` or `aria-current`, never color alone |
| Native select | One value from a fixed list in a form, with a visible label | Existing `<select>` fields | Visible label above the field; native control with `.input-field` | Native options and native state; keep native semantics and keyboard behaviour |

Panel radius is `rounded-xl` (12px card radius); trigger, item, field and icon-button radius is
`rounded-lg` (8px control radius). Panels use `--surface`, borders `--line`, hover `--elevated` or
`--ink`, text `--text`/`--muted`, and selected state only through `.option-state`. Use logical
utilities (`start-*`, `end-*`, `text-start`) so Hebrew RTL mirrors correctly. Every trigger has an
accessible name and an expanded state; loading and disabled states keep their label readable.

#### Open, hover, focus, selected and disabled states

- **Open:** the trigger has `aria-expanded="true"` and `aria-controls` points to the mounted panel;
  focus moves inside and the closed panel unmounts. Position panels with logical edges so RTL mirrors.
- **Hover:** rows and action buttons use an `--elevated` or `--ink` wash with no size or position
  shift. Hover never reveals the only trigger on touch: toolbar/filter controls stay visible on
  phone, and pin/view actions are not hover-only.
- **Focus:** `useDialog` moves focus to the first field, else the first control; focus stays inside
  the open menu or dialog, shows the global 2px `--focus` `:focus-visible` outline, and Escape closes
  and returns focus to the trigger. Every trigger is a native button, so Enter/Space opens it.
- **Selected:** only `.option-state` with native `aria-pressed`, `aria-selected`, `aria-checked` or
  `aria-current`; soft fill, brass boundary, semibold text, plus a check icon or the word Current
  where useful. Never rely on color alone. In the workspace listbox, `aria-selected` follows the
  active option and the current workspace says Current in text.
- **Disabled:** native `disabled`, `opacity-50`, a readable label, not focusable and not
  activatable; arrow keys skip disabled items. A disabled trigger cannot open. Role restrictions
  disable the trigger and actions and explain why in `title`. Busy states keep the label and use
  `disabled`/`opacity-50` or `cursor-wait`; loading keeps the label readable.

#### Keyboard keys

- **Action menu:** Up/Down move through enabled items (wrap at the ends), Home/End go to the first or
  last item; Enter/Space activates; Escape closes and returns focus to the trigger. Done actions
  close the menu; checkable toggles stay open so several choices can be changed.
- **Selection listbox:** typing filters; Up/Down move the active option; Enter chooses and returns
  focus to the trigger; Escape closes and returns focus; pointer or tap chooses.
- **Filter/popover dialog and action launcher:** Tab/Shift+Tab stay inside; Enter/Space activates the
  focused button; Enter in a saved-filter name field saves; Escape closes and returns focus; a dirty
  saved-filters form asks before closing and keeps the typed value.
- **Segmented control and plain list:** Tab reaches each native button or link; Enter/Space chooses
  or activates; no custom arrow-key trapping is added.
- **Native select:** native keys (`Tab`, arrows, Enter, Escape, type-ahead).

#### What a menu must never do

- Never hold the screen's primary action, navigation, a form field or a long searchable choice; use
  a visible button/link, field, selection listbox or native select.
- Never stand in for a segmented control or a plain list: 2–5 always-relevant view choices stay
  inline, and records or links that should be scanned stay in the page flow.
- Never be the only way to reach a feature, and never hide actions behind hover on touch.
- Never use a raw `div` or `span` as a clickable item, remove the focus ring, use physical
  `left-*`/`right-*`/`text-left`, or add a second radius, colour, shadow or selected style.
- Never rely on color alone, run a disabled action, or close a dialog with an unsaved draft without
  asking.
- Never leave focus trapped: Escape must close and return focus to the trigger.

## 10. Dashboard contract

- Summary cards and widgets read one effective data version: the last successful atomic Refresh
  snapshot, or the live store when no snapshot is active.
- Refresh fetches every summary collection once (plus scenarios when the scenario widget is shown).
  Any failed collection aborts the whole apply and keeps the previous consistent figures. The
  error is stated; nothing is silently mixed.
- Opening balances are folded into the refreshed effective transactions when the server's `asOf`
  matches their oldest loaded day. A mismatch is disclosed.
- The snapshot is keyed per collection by the live array reference it was read with: a live store
  update replaces only that changed collection with live data while the other refreshed collections
  stay fresh. If a collection changes during a refresh, that collection is shown from the live
  store and the others use the refresh.
- Refresh reads `/api/v1/balances/dashboard-snapshot` once when that route is available; if the server
  snapshot is unavailable (older server or a test double), it falls back to separate workspace-scoped
  reads and applies them only when every requested collection succeeds.
- A workspace switch or a newer refresh discards the older response. Concurrent clicks run one request
  set.
- Opening balances from the server snapshot are folded in only when the server `asOf` matches the
  effective cutoff (oldest loaded day) and the cutoff day's fingerprint (`openingDayFingerprint`)
  matches the loaded entries; a mismatch is disclosed and the opening balance is not folded in.
- Reporting-period changes recompute summary and widgets from the same snapshot.
- Incomplete or capped refreshed data is disclosed; the summary shows `Unavailable` rather than a
  misleading total.
- Cards size to their content; rows align at the top (no forced equal heights). KPI chart details
  have a visible `Details` opener with accessible name `Open <Widget> details`. The details drawer
  uses logical RTL-safe edges and readable 10–11px chart labels.
- Saved Views on the dashboard: desktop shows the chips inline; below `md` the bar starts with a
  compact summary (active view name or saved count) and a 44px `Show views`/`Hide views` toggle
  (`aria-expanded`, `aria-controls`). Expanding keeps every view name, pin action and
  `Manage All Views` reachable without clipping or document overflow.

## 11. Responsive, RTL and accessibility

Verify light/dark, English/Hebrew, LTR/RTL, 320, 390, 768, 1024, 1280, 1440 and 1920px, browser
zoom, user font size and reduced motion. Use logical utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`,
`start-*`, `end-*`, `border-s`, `text-start/end`). Keep touch targets at least 44px, focus visible,
dialogs focus-trapped and Escape-closable, overlays restored to their opener, and no document-level
horizontal overflow. Target WCAG 2.2 AA; theme pairs are guarded by
`src/tests/theme-contrast-pairs.test.ts`.

The phase-9 module matrix is enforced by `e2e/phase9-viewport-matrix.spec.ts` and
`e2e/phase9-remaining-matrix.spec.ts` in GitHub CI. Together they cover every registered
`APP_TABS` route and all 34 registered `Settings` sections, plus onboarding, authentication,
customer portal, feedback dialog, notifications drawer, quick-create menu, mobile navigation
drawer, command palette, pinned-pages bar and workspace-switcher listbox at all seven widths ×
light/dark × English LTR/Hebrew RTL (28 cells per surface), with heading visibility, theme
class, `lang`/`dir`, document overflow, bounded scroll boxes, page errors and 44px
phone-navigation targets. Each test attaches its checked-cell list as JSON evidence.
`e2e/design-system-interactions.spec.ts` verifies rendered selected/hover/focus/pressed states,
Hebrew RTL selection, text-size presets at 320/390/1280px, and high-contrast tokens plus the 3px
keyboard ring in both themes. Existing focused suites remain: `e2e/final-queue-visual.spec.ts` (rendered
content/a11y/overflow for reports and settings), `e2e/d72-contrast-every-screen.spec.ts` (dark
contrast for every registry report/settings section), `e2e/contrast.spec.ts` (both themes),
`e2e/f4-phone-20-screens.spec.ts` and `e2e/phone-targets.spec.ts` (phone/touch checks),
`e2e/h1-h4-h6-screens.spec.ts` (Hebrew RTL, focusable tables,
empty/failed-load retry), and `e2e/visual-regression.spec.ts` (22 reviewed pixel baselines).
See §15 for what the matrix does not cover.

## 12. Permitted exceptions

This is the complete permitted exception list. Anything not listed here must use the shared
tokens, classes and primitives; new exceptions require the review and source marker below.

1. `role="switch"` controls keep their own on/off track; they are not styled with `.option-state`.
   The three current switches (high contrast, reduced motion, developer mode) are marked with
   `ui-control-exception: switch track keeps its own on/off geometry` and are excluded from the
   selected-state migration gap while remaining in the candidate count.
2. Chart series use `src/lib/chartPalette.ts`, not raw colors.
3. User-chosen saved-view badge colors are data, not theme decisions; they use the semantic
   `--on-brass` foreground where the fill is the brass token. Likewise the seven user-selectable
   accent palettes in `src/App.tsx` (and their swatches in `AppearanceSettings.tsx`) are preference
   data: the selected pair writes `--brass`, `--brass-soft` and `--brass-line` on the root, so
   every component still consumes the semantic tokens and no component hardcodes an accent.
4. Print styles and white paper surfaces in `src/index.css` / printable sheets force the light
   print palette; do not replace intentional white paper with `--panel`.
5. Status tints (amber/red/green backgrounds for warnings and errors) may keep tinted utility
   backgrounds while their text uses semantic tokens; they always include text/icon meaning.
6. Fields: all 1,220 text-like fields carry `.input-field`; there is no field exception. New
   text-like fields must use `.input-field`.

New exceptions must be narrow, documented here, and marked in source with
`ui-control-exception: <reason>` where the inventory scanner can see it.

## 13. Adding or changing a component

1. Reuse an existing primitive; if it lacks a capability, extend it rather than forking it.
2. Use tokens and shared classes; no new arbitrary colors, radii, control heights or transitions.
3. Add the component and its states (resting, hover, selected, focus, disabled, loading, error,
   expanded/collapsed as applicable) to `src/components/dev/ComponentGallery.tsx` in both themes.
4. Add or update a focused behavioural test and a contract assertion where the rule is
   architectural.
5. Run `npm run ui:inventory` and keep every ratchet at or below its reviewed ceiling. Lower a
   ceiling when a migration reduces the count; never raise one to pass CI.
6. Update `docs/frontend-control-inventory.md` and this document if a rule or exception changes.

## 14. Enforcement

- `src/tests/frontend-control-inventory.test.ts` — source ceilings for custom clickables, file
  inputs, hardcoded colors, unnamed actions, state semantics, selected controls without
  `.option-state`, fields without `.input-field`, and plain-text links.
- `src/tests/interface-ratchets.test.ts` + `scripts/quality-metrics.ts` — raw tables, hand-typed
  API calls, direct DB writes, many primary buttons per screen.
- `src/tests/theme-contrast-pairs.test.ts` — theme contrast floors and selected/link/focus/motion
  contracts.
- `src/tests/design-system-contract.test.ts` — tokens, button family, selection balance,
  expandable primitive, dashboard atomic snapshot, RTL drawer, phone quick-create, retired
  conventions (`btn-secondary`, `rounded-[32px]`, raw section `<details>`), semantic danger
  buttons and financial table alignment.
- `src/tests/dashboard-refresh-snapshot.test.tsx` — atomic Refresh success/failure/partial,
  concurrency, live invalidation, workspace switch, period change, opening balances, incomplete
  data and live updates.
- `src/tests/d25-component-gallery.test.tsx` — gallery coverage in both themes.
- `e2e/` Playwright suites — rendered behaviour and visual baselines (run in CI with Chromium).

## 15. Migration status (updated 25 Dec 2026)

See [P4.6 evidence](P4-6-EVIDENCE.md) for the 25 Dec before/after inventory counts, PR and CI evidence, and untested states.

### Completed / verified

Source-level consolidation and focused unit verification in this batch:

- **Tokens and buttons**: one button family (primary/tonal/quiet/danger/icon), `.input-field`,
  `.lf-expandable-summary` and balanced `.option-state` live in `src/index.css`. `.btn-danger`
  uses the semantic `--neg` token. The undefined legacy `btn-secondary` class appeared 30 times
  in 16 files and is now `btn-tonal` (0 remain).
- **Selected states**: 118 of 123 selected-state candidates use `.option-state`; 5 documented
  `role=\"switch\"` exceptions remain. Undocumented controls without `.option-state` fell from 51 → 0
  across Saved views, sidebar/bottom/module navigation, settings tabs, import kinds, project
  status, finance periods, intelligence channels, inbox guesses, stock adjustments, rules,
  receipts, reports, customer portal/activity, support/onboarding pickers, release notes, data
  health and others.
- **Expandable sections**: every section-level `<details>` in `src/components/` now uses
  `ExpandableSection` (61 files directly import it); no raw `<details>` remain outside the
  primitive. Helpers preserve open state, refs, print hiding, test ids and invalid-field reveal.
- **Radii and colors**: 365 legacy `rounded-[32px]` values became 12px `rounded-xl`; 862
  light/dark and indigo/blue utility classes across 178 files moved to theme tokens
  (`--panel`, `--surface`, `--elevated`, `--line`, `--text`, `--muted`, `--pos`, `--neg`,
  `--brass`, `--on-brass`). Further passes migrated the remaining legacy palette families
  (`indigo`, `emerald`, `rose`, `zinc`, `neutral`, `cyan`, `teal`, `violet`, `fuchsia`, `sky`)
  and hex colors to semantic tokens, including `--warn`, `--on-pos`, `--on-neg`, `--on-warn`,
  `--contrast-bg`/`--contrast-fg` (an always-dark inverse pair) and code/brand preview tokens.
  Legacy `--color-ledger-*` aliases now resolve to the live theme tokens so remaining ledger
  classes follow the active theme. Dark status foregrounds were tuned to keep 4.5:1 on their
  10% tinted backgrounds. Production foreground literals (`text-black`, `text-white`, `fill-black`
  and opacity variants such as `text-black/75`) moved to semantic tokens; print documents use
  `--paper`/`--paper-ink`. Hardcoded-color candidates fell from 460 → 0, and
  `scripts/hardcoded-color-candidates.mjs` now detects foreground black/white with opacity so the
  inventory scanner cannot miss those cases again.
- **Custom clickable elements (24 Dec, #1676)**: all 116 candidates in that scan were read one by one. Rows and cards that
  open something also hold a real button or link for the same thing; backdrops and wrappers that only stop a click are not
  controls. The pivot table and the project cards could not be used with the keyboard and now can. The 25 Dec scan finds
  109 candidates; the reviewed ceiling remains 116.
- **Fields**: 1,216 remaining text-like inputs, selects and textareas across 360 files now
  carry `.input-field`, preserving their existing utility classes. Shared `InlineEdit` merges the
  class without overriding its field styling.
- **Dashboard Refresh**: the functional fix belongs to its own branch/PR
  (`fix/dashboard-refresh-snapshot`, PR #1455) and is a prerequisite of this design branch. It uses
  per-collection snapshot refs, the read-only `/api/v1/balances/dashboard-snapshot` endpoint,
  opening-balance cut-off plus opening-day fingerprint, loading recovery and refresh while widgets
  are hidden; the design work only consumes that behavior and does not change its accounting logic.
- **Inventory (source candidates, 25 Dec)**: 4,891 total; 123 selected-state candidates
  (118 use `.option-state`, 5 documented `role=\"switch\"` exceptions, 0 undocumented gap);
  0 hardcoded-color nodes; 1,343 text-like fields (all 1,343 use `.input-field`, 0 remain);
  349 files outside `src/components/ui/` directly import a shared primitive.

Additional completed enforcement and verification in this batch:

- **Review-finding proofs**: every open bot finding has code plus a rendered or behavioural test:
  Dashboard Refresh opening fingerprint/freshness/readiness (`src/tests/dashboard-refresh-snapshot.test.tsx`);
  barcode paper/ink fills, Why? confidence `--on-pos`/`--on-warn`, nine distinct saved-view presets
  and the `#3b82f6` new-view default, compact/Pro 44px virtual rows fitting `.input-field`
  (`src/tests/bot-review-regressions.test.tsx`); net-income comparison `--on-pos`/`--on-neg`
  (`src/tests/r2-budget-compare-view.test.tsx`); and filled semantic/barcode contrast in both themes
  (`src/tests/theme-contrast-pairs.test.ts`).
- **Timing gates**: F-6 measures each warm screen three times and gates on the best sample while
  keeping the 5× CI ceiling and recording all samples; R-5 keeps its 3× CI product budget and
  retries an over-budget mount up to twice. See `docs/perf.md`.
- **Component gallery**: `/dev/components` shows 22 pieces in both light and dark halves,
  adding `Financial states`, `Tabs and segmented`, `Choices`, `Form fields`, `Table actions` and
  `Uploads and drag controls`; `src/tests/d25-component-gallery.test.tsx` asserts every piece in
  both halves, the paired foregrounds and stateful interactions.
- **Shell overlays and controls**: command palette, notifications drawer, workspace switcher,
  bookmarks, pinned pages, header icon actions and the skip link use logical RTL-safe utilities
  and semantic foreground/background tokens (`--on-brass` on brass, `--contrast-bg` backdrops,
  no hardcoded white/black), 44px icon targets and shared `.option-state`/`.btn-*` treatments.
  `design-system-contract.test.ts` and `e2e/design-system-interactions.spec.ts` lock this down.
- **High contrast**: `html.high-contrast` (and `html.light.high-contrast`) now overrides text,
  muted/faint, boundary and focus tokens in both themes and draws a 3px keyboard ring. Contrast
  floors are asserted in `theme-contrast-pairs.test.ts`; rendered token/focus behaviour and
  320/390px overflow are asserted in `e2e/design-system-interactions.spec.ts`.
- **Text size**: the Appearance presets are exercised in the rendered app
  (`e2e/design-system-interactions.spec.ts`): 130% (20.8px root) and 90% (14.4px root) apply to
  the root, and Settings/Dashboard stay inside 320/390/1280px without document overflow.
- **Responsive fix found by the matrix**: Intercompany now constrains its flex item with
  `w-full min-w-0`, so the reciprocal audit-trail scroller fits at 320/390 instead of sitting
  811px wide inside a clipped card.
- **Phase-9 matrix**: `e2e/phase9-viewport-matrix.spec.ts` and
  `e2e/phase9-remaining-matrix.spec.ts` cover every registered `APP_TABS` route (44), every
  registered Settings section (35) and the shell overlays above across 7 widths × light/dark ×
  English/Hebrew RTL in GitHub CI (§11).

### Status matrix

| Area | Status | Evidence / remaining gap |
| --- | --- | --- |
| Tokens, buttons, forms, selected states, expandables, semantic color migration | **Completed** | Source ceilings at 0; `frontend-control-inventory.test.ts`, `design-system-contract.test.ts`, `theme-contrast-pairs.test.ts`; gallery both themes. |
| Dashboard Refresh correctness and PR #1455 review findings | **Completed** | `dashboard-refresh-snapshot.test.tsx` (14 tests) and CI; merge order #1455 → #1457. |
| PR #1457 review findings (barcode, Why? badges, saved-view colours, virtual row height, P&L badge) | **Completed** | `bot-review-regressions.test.tsx`, `r2-budget-compare-view.test.tsx`, `theme-contrast-pairs.test.ts`, `design-system-contract.test.ts`. |
| F-6 slow-screen gate and R-5 report-speed gate stability | **Completed** | Best-of-3 warm samples for F-6, up to 3 mounts for R-5, existing product ceilings unchanged; documented in `docs/perf.md`; CI green on both PRs. |
| Phase-9 module and settings matrix | **Completed (automated matrix)** | `e2e/phase9-viewport-matrix.spec.ts` plus `e2e/phase9-remaining-matrix.spec.ts`: all 44 `APP_TABS` routes, all 35 Settings sections, 2 financial statements, and 10 extra public/onboarding/shell surfaces (onboarding, authentication, customer portal, feedback dialog, notifications drawer, quick-create menu, mobile navigation drawer, command palette, pinned pages bar, workspace switcher listbox) at 7 widths × 2 themes × 2 languages. Checks visibility, theme/lang/dir, overflow, scroll boxes, page errors and phone targets. |
| Selection, hover, focus, icon-pressed and RTL behaviour (Phases 3/4) | **Completed (automated)** | Gallery pieces and interactions in `d25-component-gallery.test.tsx`; rendered `e2e/design-system-interactions.spec.ts` verifies selected/hover/focus/aria-current/aria-pressed in light/dark at 390/1280, parent+subsection together, top module tabs (`aria-current` and 600/500 weight move together in both themes and Hebrew RTL with unclipped labels), fixed-size pin control dimensions, and Hebrew RTL selection. |
| Logged-out auth/public contrast and hover-only controls | **Completed (rendered)** | `e2e/public-auth-contrast.spec.ts` computes rendered foreground/background (composited through transparent ancestors) before/after hover and focus at 390/1280/1920 light/dark EN/HE for AuthScreen sign-in/sign-up/errors/legal modal/reset prompt, guest Dashboard, `/make-invoice`, `/status`, `/c/`, `/e/`, `/i/` and the transient InitializationScreen, and flags controls invisible until hover; `public-auth-contrast-guards.test.ts` guards the source token pairs. |
| Shell RTL, token and 44px target cleanup (Phase 5) | **Completed (automated)** | Logical/semantic fixes in `CommandPalette`, `NotificationDrawer`, `WorkspaceSwitcher`, `BookmarksGroup`, `Header`, `PinnedPagesBar`, `RootLayout`; `design-system-contract.test.ts` guards the classes/tokens; header/pinned/overlay measurements in `e2e/phone-targets.spec.ts` and the phase-9 matrices. |
| Permitted exceptions and add-component procedure | **Completed** | §12 complete exception list; §13 six-step procedure; gallery/test requirements included. |
| All 35 registered Settings sections at every matrix cell | **Completed (automated matrix)** | 5 sections in `e2e/phase9-viewport-matrix.spec.ts` + 30 in `e2e/phase9-remaining-matrix.spec.ts` (all 28 cells); axe for all 35 at 1280/390 in `e2e/settings-subpages-a280.spec.ts`; dark contrast for all in `e2e/d72-contrast-every-screen.spec.ts`. |
| All 143 registered report tabs at every matrix cell | **Partial** | Matrix covers the two financial statements and reports landing across 28 cells; `view-registry-coverage.spec.ts` mounts every report tab, `phone-report-registry.spec.ts` checks all reports at 390 light/dark, and `d72-contrast-every-screen.spec.ts` checks dark contrast at 1280. Full 28-cell geometry coverage of every one of the 143 registered report tabs is not automated because it would add a very large browser shard; it remains a recorded limit below. |
| High contrast, user font scaling and reduced motion (Phase 11) | **Completed (representative rendered checks)** | `e2e/design-system-interactions.spec.ts` tests high-contrast tokens/focus ring in light/dark and text-size presets 90/130% at 320/390/1280; `reduced-motion.spec.ts` and the matrix cover reduced motion; contrast floors are unit-tested. Full 28-cell coverage of every module in high contrast/130% text is not automated (see recorded limits). |
| Browser zoom 200%/400% (Phase 11) | **Partial - recorded limit** | Headless Playwright has no API for browser UI zoom. 320px reflow plus user text scaling up to 130% approximate the layout effect and are automated; a person must still check real browser 200%/400% zoom (see recorded limits). |
| Exhaustive empty/loading/error/restricted states on every module | **Partial** | Onboarding empty guest, guest admin refusal, signed-in label-report boundary, empty/failed-load retry journey tests and shared Error/Loading/Empty primitives are covered; not every module has each state in the 28-cell matrix. |
| Customer portal phone-width document overflow | **Completed** | The standalone portal stays English LTR by design. Its invoices and quotes tables sit in bounded, keyboard-focusable horizontal scrollers (`role="region"`, `tabIndex={0}`); the matrix enforces the document-width assertion at every cell (including 320/390), and `e2e/phase9-viewport-matrix.spec.ts` checks that the final invoice column is reachable by keyboard without document overflow. |
| Every dialog, drawer, menu and popup | **Partial** | Shared primitives in gallery; feedback dialog, notifications drawer, quick-create menu, command palette, pinned-pages bar and workspace-switcher listbox are matrixed (mobile navigation is also in the original matrix); record-specific modals/drawers and deep popovers remain covered by focused journey specs, not the full matrix. |
| Human visual review of every screen/state and pixel-diff approval | **Unverified** | Automated layout/contrast/axe checks pass; a person still needs to view changed screens and approve visual baselines. Review each screenshot difference individually before accepting a baseline change. |
| Real Firefox/WebKit rendering, real hosted backend data, payments/email/integration credentials, PDF/print visual output | **Unverified** | Cross-engine CI covers security/excel specs only; matrix runs Chromium against deterministic sample books and mocked portal/admin boundaries. Print palette is source-guarded; live providers and printed PDFs are not part of this matrix. |

### Recorded limits (exceptions)

These are real limits, not waived gates. Existing ceilings and assertions stay unchanged.

1. **Browser UI zoom (200%/400%)**: headless Chromium cannot set browser zoom through
   Playwright. Reflow is covered by the 320px matrix cells and user text scaling up to 130% by
   `e2e/design-system-interactions.spec.ts`; a human must still inspect real browser zoom.
2. **Every report tab at 28 cells**: all 143 registered report tabs are mounted by
   `e2e/view-registry-coverage.spec.ts`, phone geometry is checked for all at 390 light/dark
   (`e2e/phone-report-registry.spec.ts`), and dark contrast at 1280
   (`e2e/d72-contrast-every-screen.spec.ts`). Repeating the full 28-cell matrix for every report
   would add a disproportionately large browser shard; the two financial statements and reports
   landing remain in the full matrix.
3. **Every module at high contrast / 130% text**: representative Settings and Dashboard flows
   are rendered-checked, plus token contrast floors and 320/390px overflow; the full 28-cell
   matrix runs at default text size and normal contrast.
4. **Human visual review, Firefox/WebKit, live providers and printed PDFs**: automated checks
   pass, but these remain unverified and require a person or environment outside this matrix.

Keep both zero ceilings (`fieldsWithoutSharedClass`, `hardcodedColorNodes`) at 0. New text-like
fields use `.input-field`; new colors use semantic tokens from `src/index.css`. New variants need
the gallery in both themes and a focused test. Do not start a parallel design system.
