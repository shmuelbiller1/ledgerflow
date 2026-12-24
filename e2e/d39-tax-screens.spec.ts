import { test, expect, type Locator, type Page } from '@playwright/test';
import { installTaxScreensSample, taxSample } from './helpers/taxScreensSample';
import { scrollBoxProblems } from './helpers/phoneGeometry';

/**
 * D-39: regression checks for the tax screens — the tax profile (with its declared facts: place and
 * registrations), the Tax Manager and the returns by registration — in light and dark, at 1280 px and
 * 390 px, on fixed books (e2e/helpers/taxScreensSample.ts, figures worked by hand there).
 *
 * Owner, 2 Dec: pixel screenshots only for the screens a tester sees first (e2e/visual-regression.spec.ts).
 * So these screens are pinned by what they show instead: the accessibility tree of each screen (headings,
 * labels, table rows and the amounts in them) as an inline template that is reviewed in the diff like code,
 * plus the layout checks a screenshot would catch — no sideways scroll, no clipped scroll box, and the
 * screen's buttons on screen and not covered. Pixel screenshots can be added on request (see the PR).
 */
test.use({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' });

async function openScreen(page: Page, tab: string, sub?: string) {
  await page.evaluate(async ({ tab, sub }) => {
    const modulePath = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ modulePath) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().goToPage({ tab, sub });
  }, { tab, sub });
}

/** What a screenshot would show going wrong in the layout. */
async function layoutProblems(page: Page, region: Locator, controls: Locator[]): Promise<string[]> {
  const problems = await scrollBoxProblems(region);
  const sideScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (sideScroll > 1) problems.push(`the page scrolls sideways by ${sideScroll}px`);
  for (const control of controls) {
    await control.scrollIntoViewIfNeeded();
    const where = await control.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { left: rect.left, right: rect.right, width: innerWidth, covered: !(top && (element === top || element.contains(top))), name: element.textContent?.trim().slice(0, 40) };
    });
    if (where.left < -1 || where.right > where.width + 1) problems.push(`"${where.name}" is off screen (${Math.round(where.left)}…${Math.round(where.right)} of ${where.width})`);
    if (where.covered) problems.push(`"${where.name}" is covered by another element`);
  }
  return problems;
}

for (const theme of ['light', 'dark'] as const) for (const width of [1280, 390]) {
  test(`D-39: tax profile, Tax Manager and returns by registration (${theme}, ${width}px)`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 850 });
    await page.clock.setFixedTime(new Date('2026-09-30T12:00:00Z'));
    await page.addInitScript(selectedTheme => {
      localStorage.setItem('isGuest', 'true');
      localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'essential');
      localStorage.setItem('lf_theme', selectedTheme);
    }, theme);
    await installTaxScreensSample(page);
    await page.goto('/');
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);

    await test.step('tax profile and its declared facts', async () => {
      await openScreen(page, 'settings', 'tax-profiles');
      const profile = main.getByRole('region', { name: 'Tax profiles', exact: true });
      await expect(profile.getByRole('heading', { name: 'Tax profiles' })).toBeVisible({ timeout: 30_000 });
      await expect(profile).toMatchAriaSnapshot(`
        - heading "Tax profiles" [level=2]
        - combobox "Profile":
          - option "The books" [selected]
        - term: Name
        - definition: North Books
        - term: Accounting basis
        - definition: accrual
        - term: Country
        - definition: IL
        - term: Registrations
        - definition: "vat: ${taxSample.vatNumber} (IL; monthly; 2026-01-01 – no end)"
      `);
      expect(await layoutProblems(page, profile, [profile.getByRole('combobox', { name: 'Profile' })])).toEqual([]);
    });

    await test.step('Tax Manager', async () => {
      await openScreen(page, 'taxes');
      await expect(main.getByRole('heading', { name: 'Tax Reserve Estimator', level: 1 })).toBeVisible({ timeout: 30_000 });
      // income ₪1,000.00 − expense ₪1,200.00 = −₪200.00 for the year; a loss, so no income tax is reserved
      await expect(main).toMatchAriaSnapshot(`
        - heading "Tax Reserve Estimator" [level=1]
        - combobox "Tax reserve fiscal year":
          - option "2026 Fiscal Domain" [selected]
        - paragraph: Estimated Liability
        - paragraph: ₪0.00
        - paragraph: Fiscal Period Yield
        - paragraph: "-₪200.00"
        - heading "Rate Protocols" [level=2]
        - button "New tax"
        - heading "Liability Mapping" [level=2]
        - region "Tax liability accounts":
          - table "Tax liability accounts":
            - rowgroup:
              - row "Protocol Domain Basis Metric Apportionment"
            - rowgroup:
              - row /Federal Corporate Levy .* -₪200\\.00 Net profit ₪0\\.00/
              - row /Indirect Consumption Flow .* ₪0\\.00 GROSS_FLOW ₪0\\.00/
      `);
      expect(await layoutProblems(page, main, [main.getByRole('button', { name: 'New tax' }), main.getByRole('combobox', { name: 'Tax reserve fiscal year' })])).toEqual([]);
    });

    await test.step('returns by registration, box by box', async () => {
      await openScreen(page, 'reports', 'tax-returns-by-registration');
      const returns = main.getByRole('region', { name: 'Tax returns by registration', exact: true });
      await expect(returns.getByRole('heading', { name: 'Tax returns by registration', level: 2 })).toBeVisible({ timeout: 30_000 });
      await expect(returns.getByLabel('Reporting period start date')).toHaveValue(taxSample.from);
      await expect(returns.getByLabel('Reporting period end date')).toHaveValue(taxSample.to);
      // VAT 18%: sales ₪1,000.00 → ₪180.00; purchases ₪1,200.00 → ₪216.00; net 180.00 − 216.00 = −₪36.00 to reclaim
      await expect(returns).toMatchAriaSnapshot(`
        - heading "Tax returns by registration" [level=2]
        - region "Tax registrations in force for the selected period":
          - table "Tax registrations in force for the selected period":
            - rowgroup:
              - row "Registration Kind Place Status Documents Net tax"
            - rowgroup:
              - row "North Books · ${taxSample.vatNumber} VAT IL Ready 2 -₪36.00"
        - heading "North Books — VAT ${taxSample.vatNumber} (IL)" [level=3]
        - paragraph: "Period Sep 1, 2026 to Sep 30, 2026 · Status: Ready"
        - button "Export return boxes CSV"
        - region "Computed return boxes in book currency":
          - table "Computed return boxes in book currency":
            - rowgroup:
              - row "Return box Amount"
            - rowgroup:
              - row "1. Tax on sales ₪180.00"
              - row "2. Tax due on reverse-charge purchases ₪0.00"
              - row "3. Total tax due ₪180.00"
              - row "4. Tax reclaimable on purchases ₪216.00"
              - 'row "5. Net tax to pay (negative: to reclaim) -₪36.00"'
              - row "6. Sales excluding tax ₪1,000.00"
              - row "7. Purchases excluding tax ₪1,200.00"
              - row "8. Zero-rated sales ₪0.00"
              - row "9. Exempt sales ₪0.00"
        - text: Output VAT ₪180.00 Fixed-asset input VAT ₪0.00 Other input VAT ₪216.00
      `);
      expect(await layoutProblems(page, returns, [
        returns.getByRole('button', { name: 'Export return boxes CSV' }),
        returns.getByRole('button', { name: `North Books · ${taxSample.vatNumber}` }),
      ])).toEqual([]);
    });
  });
}
