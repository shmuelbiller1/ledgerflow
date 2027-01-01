import { test, expect } from '@playwright/test';
import { buildGuestSampleBook, type GuestSampleBook } from '../src/areas/reports/domain/personalPages/guestSampleBooks';
import { getLocalDateISO } from '../src/lib/calendarDate';
import { scrollBoxProblems } from './helpers/phoneGeometry';

/** November of the current year: eleven months of this-year figures, on any day. */
const sampleToday = `${getLocalDateISO().slice(0, 4)}-11-30`;

/** Browser-only guest books: the same sample books the guest picker loads, put straight into this tab's storage. */
function sampleTables(kind: GuestSampleBook) {
  const book = buildGuestSampleBook(kind, sampleToday);
  const tables: Record<string, Record<string, unknown>> = {
    workspaces: {
      guest: {
        id: 'guest', uid: 'owner-sample', workspaceId: 'guest', name: book.name, currency: book.currency,
        defaultCurrency: book.currency, dimensions: book.dimensions, taxProfiles: {},
      },
    },
  };
  for (const [table, rows] of Object.entries(book.tables)) {
    tables[table] = Object.fromEntries(rows.map(row => [String(row.id), row]));
  }
  return tables;
}

const BOOKS: readonly GuestSampleBook[] = ['simple', 'five-shops', 'complex', 'empty'];
const WIDTHS = [1280, 390] as const;
const LANGUAGES = ['en', 'he'] as const;

/** Every part on the page has words, and no button or picker is covered by something else. */
async function expectNothingBroken(page: import('@playwright/test').Page, requireParts = false) {
  const main = page.locator('#main-content');
  await expect(main).toBeVisible({ timeout: 30_000 });
  // While a page or report loads, its loading picture fades out over the finished page: measure only after it is gone.
  await expect(main.locator('[data-report-skeleton]')).toHaveCount(0, { timeout: 30_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways page scroll').toBeLessThanOrEqual(1);
  expect(await scrollBoxProblems(page.locator('#main-content')), 'no scroll box sticks out').toEqual([]);
  const parts = main.locator('[data-testid="own-page-part"]');
  if (requireParts) await expect(parts.first(), 'at least one report part is on the page').toBeVisible({ timeout: 30_000 });
  for (let i = 0; i < await parts.count(); i++) {
    expect((await parts.nth(i).innerText()).trim().length, 'a part does not stay empty without a reason').toBeGreaterThan(3);
  }
  const covered = await main.evaluate(root => {
    const bad: string[] = [];
    const rootRect = root.getBoundingClientRect();
    const top = Math.max(0, rootRect.top), bottom = Math.min(innerHeight, rootRect.bottom);
    const pinned = (node: Element | null) => { for (let cur = node; cur && cur !== root; cur = cur.parentElement) { const pos = getComputedStyle(cur).position; if (pos === 'fixed' || pos === 'sticky') return true; } return false; };
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, select, a[href]'))) {
      // A control inside a closed picker has a place but is not drawn, so nothing can cover it.
      if (!el.checkVisibility()) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      // Only controls fully on screen and not clipped by the content area or a fixed/sticky bar.
      if (rect.top < top || rect.left < 0 || rect.bottom > bottom || rect.right > innerWidth) continue;
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el) && !pinned(hit) && hit.closest('#main-content')) bad.push(`${el.tagName} ${el.textContent?.trim().slice(0, 30)}`);
    }
    return bad;
  });
  expect(covered, 'nothing sits on top of a button or picker').toEqual([]);
}

for (const kind of BOOKS) {
  for (const language of LANGUAGES) {
    for (const width of WIDTHS) {
      test(`guest My pages, ${kind} book, ${language}, ${width}px`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.setViewportSize({ width, height: 900 });
        const tables = sampleTables(kind);
        await page.addInitScript(({ data, lang }) => {
          localStorage.setItem('isGuest', 'true');
          localStorage.setItem('has_seen_onboarding', 'true');
          localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
          localStorage.setItem('lf_language', lang);
          sessionStorage.setItem('ledgerflow_sample_company_v1', JSON.stringify(data));
        }, { data: tables, lang: language });
        const pageErrors: string[] = [];
        page.on('pageerror', error => pageErrors.push(String(error)));
        await page.goto('/?report=my-pages#reports');
        const offer = page.locator('[data-testid="guest-sample-offer"]');
        if (kind === 'empty') {
          await expect(offer).toHaveCount(0);
          await expectNothingBroken(page);
          expect(pageErrors, 'no uncaught page error while opening the guest page').toEqual([]);
          return;
        }
        await expect(offer).toBeVisible({ timeout: 30_000 });
        await expectNothingBroken(page);
        await offer.locator('button').click();
        await page.locator('.btn-primary').filter({ hasNot: page.locator('[disabled]') }).first().click();
        await expectNothingBroken(page, true);
        // the kept example page shows its figures without asking the server
        await expect(page.locator('#main-content')).toContainText(/[0-9]/);
        if (kind === 'five-shops') {
          const main = page.locator('#main-content');
          const longName = language === 'he'
            ? 'העמוד הארוך מאוד של חנויות הדוגמה לכל חודש ולכל עונה'
            : 'My very long five shops page for every month and season';
          await main.getByRole('button', { name: language === 'he' ? 'שינוי הדף' : 'Change page' }).click();
          await main.getByLabel(language === 'he' ? 'שם הדף' : 'Name of the page').fill(longName);
          await main.getByRole('button', { name: language === 'he' ? 'שמירת הדף' : 'Save page' }).click();
          await expect(main.getByText(longName).first()).toBeVisible();
          const shopLabel = language === 'he' ? 'חנות' : 'Shop';
          await main.locator(`select[aria-label="${shopLabel}"]`).selectOption('birch');
          await expect(main.getByText(/26,950/).first()).toBeVisible();
          await expectNothingBroken(page, true);
          await main.locator('[data-testid="own-page-part"] button[aria-label]').first().click();
          const entries = main.locator('[data-testid="own-page-entries"]');
          await expect(entries).toBeVisible();
          await expect(entries).toContainText(/[0-9]/);
          await expectNothingBroken(page, true);
          await page.screenshot({ path: `/tmp/ai21-guest-${language}-${width}.png`, fullPage: true });
        }
        expect(pageErrors, 'no uncaught page error while opening and using the guest page').toEqual([]);
      });
    }
  }
}
