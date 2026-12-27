# Accessibility Statement · הצהרת נגישות

*Last reviewed: October 20, 2026*

## Target Conformance Standard
LedgerFlow targets **Web Content Accessibility Guidelines (WCAG) 2.1 Level AA** across both light and dark themes, desktop (`1280px`) and mobile (`390px` / `320px`) viewports, and English (`LTR`) as well as mixed English/Hebrew (`RTL`) content.

## Implemented & Automatically Tested Measures
1. **Automated WCAG Scanning (`@axe-core/playwright` 4.14):** Core navigation routes, report views, dialogs, settings tabs, warehouse operations, and end-to-end workflows (`W1`–`W12`) run automated `axe` checks with zero unbaselined serious or critical violations.
2. **Contrast & Typography (`>= 4.5:1`):** Theme tokens in `src/index.css` (`--text`, `--muted`, `--pos`, `--neg`, `--brass`) maintain at least `4.5:1` contrast against surfaces in both light and dark themes, with `tabular-nums` alignment on financial figures and signed text indicators (`+` / `−`, not colour alone).
3. **Keyboard-Complete Operation & Focus Management:**
   - All dialogs and drawers use `useDialog` (`role="dialog"`, `aria-modal="true"`, Escape-to-close, focus trapping, and focus restoration to the invoking trigger).
   - `InlineEdit` exposes accessible names containing the visible displayed value (`axe` `label-in-name`), commits with `Enter`, and cancels cleanly with `Escape`.
   - Every typed field that offers choices (account, customer, item, location, label…) uses one keyboard suggestion list (`src/lib/keyboardSuggest.ts`, ARIA combobox pattern). Typing opens the matching choices and highlights the first one that starts with what was typed. `Tab` or `Enter` takes the highlighted choice. `ArrowDown` / `ArrowUp` move through the choices, and `ArrowDown` also opens the full list on an empty field. `Escape` closes the list without closing the dialog. A choice that contains the typed text only in the middle is listed but not highlighted, so `Tab` keeps a new name as typed.
   - The choices are listed best first (KBD-2, `src/lib/suggestionRanking.ts`). The app's guess comes first, marked "suggested" (for example, the account that past entries with the same description were booked to). Next come the choices this person picked in the same kind of field earlier in the session, then the ones used most and most recently (a use counts half as much after 90 days), then the rest by name. Lists now also exist on: the transaction payee and project; price-list currency; SAF-T country; moving an asset (location); new purchase-order lines; Magic Entry's method and description; and expense-claim mileage places. On invoice and quote lines the items this customer was invoiced before come first, and the first one not on the document yet is marked "suggested"; bill and purchase-order lines offer what was written for this vendor before; a transaction's payee is guessed from its description. Choosing the customer or vendor itself has no guess, only the most-used order, because nothing has been typed yet that could point to one.
   - Global navigation supports `Cmd/Ctrl+K` (Command Palette), `?` (Keyboard Shortcuts sheet), `Alt+P` (Pin current screen), and `Alt+1..9` (Speed dials).
4. **Touch Targets & Reflow:** Interactive controls use `min-h-11` (`44px`) touch targets and responsive layouts checked against horizontal page overflow at `390px` and `320px`.
5. **Semantic Tables & Accessible Chart Fallbacks:** All data tables carry `<caption>` and header `scope="col"` / `scope="row"`, enforced by `src/tests/table-a11y-guard.test.ts`. Financial charts include keyboard legend toggles and accessible data-table switches.
6. **Motion & Print Readability:** Motion respects the operating system's `prefers-reduced-motion` preference (`MotionConfig reducedMotion="user"`), and `@media print` forces high-contrast dark ink on white paper even when dark mode is enabled on screen.
7. **Bidirectional Hebrew & English Isolation:** Mixed Hebrew/English party names, account names, and amounts use `<bdi>` isolation and `dir`-aware alignment so minus signs, brackets, and currency symbols stay attached to their numbers.

## Known Limitations & Workarounds
- **Complex graphical visualisations:** Multi-series SVG/canvas plots cannot convey every point solely through pointer hover; select the built-in **Table** view toggle beside charts for complete screen-reader access.
- **Third-party embedded frames:** External bank-connection widgets (such as Plaid Link) use their provider's own accessibility implementation; CSV, OFX, and QFX statement uploads are always available as a native keyboard-accessible alternative in **Banking → Import Statement**.
- **Tracked baseline exceptions:** Any legacy screen exceptions remaining during ongoing cleanup are explicitly bounded in `e2e/a11y-baseline.json` and `e2e/contrast-baseline.json` and may only ratchet downward.

## Reporting Accessibility Issues
Use **Help & Guide → Send feedback** or open **Support** in the sidebar and tag the ticket **UX** to report any keyboard, screen-reader, contrast, or mobile zoom barrier.
