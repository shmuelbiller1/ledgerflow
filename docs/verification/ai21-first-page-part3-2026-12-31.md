# AI #21: First page part 3 (31 December 2026)

Branch: `ai21/personal-pages-part3`

This part makes the trial first page answer the owner's seven points from
`docs/prompts/PERSONAL-PAGES.md` part 3. It follows idea B with the light top
of idea A. The first page stays a trial under Reports → My pages, marked
"New: tell us what you think", and nobody's opening page changes.

## The seven points

| Point | What was built | Screenshot that shows it |
| --- | --- | --- |
| 1. Next step first, with its button | The first item is **Do this first**: one clear late-bill line with the amount, the oldest due date and days late, and one main button (`Open unpaid bills`). One main button only; other buttons are quiet. | `five-shops-en-1280-light.webp`, `five-shops-en-390-light.webp`, `keyboard-en-1280-light.webp` |
| 2. Fewer top bars | During the trial, the computer and phone show one slim header only. The workspace header, breadcrumbs, help strip, pinned bar, module tabs, bottom nav, status bar, assistant and sample sign-up banner are not shown. Reports also hides its heading, report picker and export/print footer around the trial page. Warnings that must be seen stay. | All eight `five-shops-*` screenshots; compare `five-shops-en-1280-light.webp` with `five-shops-he-390-light.webp` |
| 3. The same thing twice | The books name, Search, Help and Menu stand once in the slim header. The duplicate `New` button is gone; quick actions stand lower down in their own section. Menu opens the existing navigation in an overlay with a close button. | `five-shops-en-1280-light.webp`, `five-shops-en-390-light.webp`, `five-shops-he-390-dark.webp` |
| 4. Plain shop-owner words | The first page shows plain words: no `Liquid Cash & Bank Funds`, no `Sparklines`, no `Double-Entry Balanced`, and no `Past payments are not reconstructed`. Late bills say how many, how much, since when and how many days late. Labels use the plain word `Show` and the label name, e.g. `Location`. The old views list stays out of the trial first page. | `five-shops-en-1280-light.webp`, `five-shops-he-1280-light.webp`, `five-shops-en-390-light.webp` |
| 5. Views lower down or in Settings | The Views strip with `Default` badges is not on the trial first page. A quiet footer link `Views & settings` (Hebrew: `תצוגות והגדרות`) goes back to My pages in one press; the accessibility name stays `Back to My pages`. | Footer in `five-shops-en-1280-light.webp` and `five-shops-he-390-dark.webp` |
| 6. Quick buttons for daily actions | The Quick actions row has `Record sale`, `Enter bill`, `Money received` and `Upload receipt`, plus `Open projects` when projects exist. They fit a shop business and open the existing screens/modals; `Money received` opens the existing payment modal. | `five-shops-en-1280-light.webp`, `five-shops-en-390-light.webp`, `five-shops-he-1280-dark.webp` |
| 7. Keep the four main figures and no advertising | **How you stand** keeps four figures in one strip (`Sales and other income`, `Costs`, `Profit`, `Unpaid bills`) with the earlier-year comparison, and has a label picker for the five shops (`All books`, `Alder Shop`, `Birch Shop`, `Cedar Shop`, `Dogwood Shop`, `Elm Shop`). There is no footer advertisement on the trial page. | `five-shops-en-1280-light.webp`, `five-shops-he-1280-light.webp`, `five-shops-en-390-dark.webp` |

## Screenshots

All pictures are in `docs/verification/images/first-page-part3/` as WebP images. They are from
the running app as a guest with the made-up **Five shops** sample book,
business name `Five shops sample business`, in English and Hebrew, light and
dark, computer (1280 px wide) and phone (390 px wide).

- `five-shops-en-1280-light.webp`: busy shop day, English, light, computer.
- `five-shops-en-1280-dark.webp`: the same page in dark mode.
- `five-shops-he-1280-light.webp`: the same page in Hebrew, right to left.
- `five-shops-he-1280-dark.webp`: Hebrew, right to left, dark mode.
- `five-shops-en-390-light.webp`: phone layout, English, light, full page
  (Do this first, Needs you, four figures, quick actions, What was done, footer).
- `five-shops-en-390-dark.webp`: phone layout, English, dark.
- `five-shops-he-390-light.webp`: phone layout, Hebrew, right to left, light.
- `five-shops-he-390-dark.webp`: phone layout, Hebrew, right to left, dark.
- `keyboard-en-1280-light.webp`: keyboard-only focus on the one main
  `Open unpaid bills` button after 5 Tab presses (visible focus ring).

The phone pictures use the full content height so the footer and every section
are visible. No picture uses rental houses or private data.

## Browser checks done

In the running dev server (guest, Five shops sample book):

- The trial opens from Reports → My pages with the slim header, no sidebar,
  no Reports heading, no picker and no exports footer.
- Menu opens the existing navigation sheet on computer and phone. It has a
  close button (`header.closeMenu`), and the close button closes the overlay.
- `Money received` opens the existing `Record a payment` dialog; Escape closes it.
- `Views & settings` returns to My pages in one press and the slim header goes away.
- `Refresh` refreshes the page figures.
- At 1280 and 390 wide, English and Hebrew, light and dark: no sideways
  scrolling (`scrollWidth === clientWidth`), Hebrew is right to left, and the
  full phone page is readable without overlap.

## Automated proof

Focused tests:

```
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic node --no-concurrent-sparkplug --no-concurrent-recompilation --import tsx --test --test-force-exit --test-timeout=120000 src/tests/personal-pages-first-page-part3.test.tsx src/tests/personal-pages-first-page-screen.test.tsx src/tests/personal-pages-first-page.test.ts src/tests/workspace-switcher.test.tsx src/tests/personal-pages-recipe.test.ts src/tests/personal-pages-guest-mode.test.ts src/tests/personal-pages-keep.test.tsx src/tests/personal-pages-review.test.tsx src/tests/personal-pages-review-fixes.test.tsx src/tests/personal-pages-five-shops.test.ts
```

Result: 110 tests, 110 passed, 0 failed.

The new part 3 tests cover:

- Do this first is first, with its plain late line and one main button.
- Footer keeps `Views & settings` / `Back to My pages`, `New: tell us what
  you think` and `Refresh`; plain words only; oldest due line.
- Quick actions fit a shop (`Record sale`, `Enter bill`, `Money received`,
  `Upload receipt`); `Money received` opens the existing modal.
- While the trial is open, Reports shows no Reports heading, picker or exports
  footer around it.
- The slim header shows the books once with Search, Help and Menu, and no `New`.
- The compact workspace picker lists other books and changes the book.

`npx eslint --max-warnings 0` on the changed TS/TSX files: passed.
`npx tsc --noEmit` with `NODE_OPTIONS=--max-old-space-size=8192`: passed.
`NODE_OPTIONS=--max-old-space-size=8192 npm run ready`: ready, 1276 tests passed. The skipped tests are database tests (no test database here).
`node scripts/check-perf-budgets.mjs --require-dist` after `npm run build`: strict bundle budgets hold, first-load gzip 360.0 of 360 KB (unchanged budget).

## Shared screen files changed

Small changes, listed for review:

- `src/components/reporting/Reports.tsx`: when the My pages tab and the trial
  are open, returns a minimal wrapper around `OwnPagesView` so the Reports
  heading, report picker and exports footer are not repeated around the trial
  first page.
- `src/core/layout/RootLayout.tsx`: when the trial first page is open, renders
  the slim `FirstPageHeader`, hides the normal shell chrome, keeps required
  warning banners, and opens the existing `Sidebar` in an overlay from Menu
  with a close button.
- `src/components/layout/WorkspaceSwitcher.tsx`: adds a `compact` prop for the
  slim header pill; list, search and keyboard behaviour stay the same.
- `vite.config.ts`: puts the trial first-page flag files in the existing
  `small-rules` chunk so the shell precache count stays at 114; no threshold
  or baseline was changed. `npm run build` and `npm run test:bundle` pass with
  114 precache entries.

No money files were changed. `docs/OPEN.md` and
`docs/open-registry-ids.json` were not touched, and
`node scripts/open-registry.mjs` was not run.

## What does not work yet

- Signed-in browser screenshots were not taken here because the preview VM
  has no live database to sign in to. The signed-in first page is covered by
  the screen tests with stubbed official-report and who-did-what answers.
- This remains a trial page under Reports → My pages; nobody's opening page
  changes until the owner says so.
- Part 4 (step 7) is not started.
