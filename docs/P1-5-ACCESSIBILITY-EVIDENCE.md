# #1333 P1.5 — focus, keyboard, touch and loading evidence

Issue #1333 P1.5 (OPEN-040) asks for standardized visible focus, keyboard operation, phone touch
targets and loading feedback while keeping reduced motion, RTL and screen-reader semantics.
The acceptance thresholds are AA text contrast (4.5:1 normal, 3:1 large) and 3:1 for focus and
non-text component boundaries.

## What this PR adds

1. **Dialog focus ownership** — `src/components/platform/GrantManagementPanel.tsx` extend dialog
   now uses `useDialog`, so it is announced with its title, traps Tab, closes on Escape and returns
   focus to the Extend button. No hand-written `role="dialog"` remains outside a `useDialog` file.
2. **Loading text on shared and busy controls**
   - `DimensionsSettings` save button: `AsyncButton` `loadingText` ("Saving…").
   - `OldLabelConversion` backfill and full-migration buttons: `AsyncButton` `loadingText` ("Migrating…").
   - `AccountBalanceChart` refresh button shows "Loading full account balances…" while disabled.
   - `CustomerQuotesReportView` repeat button shows "Repeating…".
   - `QuoteVersionsReportView` record button shows "Recording…" with `aria-busy`.
   - `SetupWithFlo` ask button shows Flo's existing thinking status while waiting.
   - `PlaidConnectButton` no longer marks its disabled-before-workspace state as `aria-busy` (it was
     disabled because no workspace/user was selected, not loading); while the link token/script loads
     after a press it shows “Connecting…”.
3. **Phone touch targets** — the `@media (max-width: 767px)` rule now gives standalone links outside
   prose (navigation, table and reference links) the same 44px minimum as buttons and fields. Inline
   links inside paragraphs stay inline.
4. **Guard test** — `src/tests/p15-accessibility-guard.test.ts` scans `src/components` and `src/areas`
   and fails when:
   - a custom clickable control has no keyboard role/tab stop/key handler;
   - an explicit `role="dialog"`/`aria-modal` surface is in a file that does not use `useDialog`;
   - an `AsyncButton` with `loading` omits `loadingText`, or a button with `aria-busy` or a spinner
     has no loading text;
   - the shared CSS loses the focus ring, `--focus` theme tokens, reduced-motion rule, or phone
     44px rules;
   - a new raw waiting button adds a missing loading state outside the exact saved leftover set.
   The leftover set is compared by exact `file:count` equality, so it can only shrink. It currently
   has 248 raw buttons in 107 files (for example `AdminOperationsPanel`, `FeedbackWidget`,
   `DimensionValueActions` and onboarding/search row actions that disable while another action runs).
   Fixing one requires shrinking the list; adding a new one fails the test.

## Proof locations

- Guard: `src/tests/p15-accessibility-guard.test.ts`.
- Existing rendered focus/dialog proof still runs: `src/tests/use-dialog.test.tsx` (Tab trap, Escape,
  focus return), `src/tests/theme-contrast-pairs.test.ts` (focus colours meet 3:1 in both themes),
  `src/tests/phone-tap-targets.test.tsx` (44px row controls), and `src/tests/loading-state-layout.test.tsx`.
- CSS contract: `src/index.css` at the `:focus-visible` global ring, `prefers-reduced-motion` block
  and `@media (max-width: 767px)` 44px rules.

## What draft #1818 already carries and what overlaps

Draft #1818 (`P1.5: standardize focus, touch targets and loading feedback`) already carries:

- a high-contrast inset focus-ring rule (`html.high-contrast .focus-ring-inset`);
- a `.dialog-close` 44px minimum across 50 dialog/drawer components (54 close controls);
- loading signs on `SelectionBar`, `TimeRatesPanel` and `TimeView`.

This PR keeps its component edits out of #1818's files. The only shared file is `src/index.css`,
where both changes are additive. The guard's current leftover counts include #1818's
`SelectionBar` (2), `TimeView` (1) and `OpeningDocumentsDialog` (2) controls; when #1818 merges,
those controls show loading text and their allowlist lines must be shrunk or removed.

## Left and who holds it

- 248 raw waiting buttons in 107 files still need loading text; the exact list lives in the guard.
  Most are secondary row/action buttons disabled while another action runs. Owners of those areas
  shrink the list as they touch each screen; the guard blocks any new missing control.
- #1818 holds the dialog-close target work and the first three loading-state conversions; it is
  unmerged and not claimed by this PR.
- Rendered browser checks of focus rings in both themes for every screen remain with P4.1/P4.2
  evidence, not this source guard.
