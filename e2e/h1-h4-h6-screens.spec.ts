import { words } from './helpers/words';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mountJourney, remountJourney, settleStyles } from './support/journeyFixture';
import { settleAnimations } from './support/a11yGate';

const WORKSPACE = 'a10-screens-ws';

test.describe('H-1 RTL Hebrew · H-4 screen-reader/axe · H-6 empty & failed-load retry states', () => {
  for (const width of [390, 1280]) {
    test(`Hebrew RTL layout, focusable wide table, empty/error retry, and axe check at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const accounts = [
        { id: 'grp', uid: 'journey-user', workspaceId: WORKSPACE, code: '1000', name: 'מזומנים ובנקים', type: 'asset', category: 'Cash', balanceCents: 0 },
        { id: 'bank', uid: 'journey-user', workspaceId: WORKSPACE, code: '1010', name: 'עו״ש בנק לאומי', type: 'asset', category: 'Cash', parentId: 'grp', balanceCents: 250_000 },
        { id: 'eq', uid: 'journey-user', workspaceId: WORKSPACE, code: '3000', name: 'הון עצמי', type: 'equity', category: 'Equity', balanceCents: -250_000 },
      ];
      const transactions = [
        {
          id: 'tx-open',
          uid: 'journey-user',
          workspaceId: WORKSPACE,
          date: '2026-01-15',
          description: 'הפקדת הון פתיחה',
          status: 'completed',
          posted: true,
          type: 'actual',
          currency: 'ILS',
          totalAmountCents: 250_000,
          lines: [
            { accountId: 'bank', accountName: 'עו״ש בנק לאומי', debitCents: 250_000, creditCents: 0, amountCents: 250_000 },
            { accountId: 'eq', accountName: 'הון עצמי', debitCents: 0, creditCents: 250_000, amountCents: -250_000 },
          ],
        },
      ];

      let failTaxReturns = true;
      const journey = await mountJourney(page, {
        workspaceId: WORKSPACE,
        ledger: { accounts, transactions, invoices: [], bills: [], creditNotes: [], vendorCredits: [] },
        mounts: [{
          module: '/src/components/ledger/TrialBalanceView.tsx',
          props: { accounts, formatCurrency: '__fn:formatCurrency', onDrillDown: '__fn:noop' },
        }],
        api: request => {
          if (request.url.includes('/api/v1/reports/')) return { status: 500, json: {} };
          if (request.url.includes(`/api/v1/workspaces/${WORKSPACE}/tax-returns`)) {
            return failTaxReturns
              ? { status: 500, json: { error: 'Returns store unavailable.' } }
              : { status: 200, json: { returns: [] } };
          }
          return null;
        },
      });

      await page.getByLabel('As of date').fill('2026-01-31');
      await expect(page.getByText('Total Trial Balance')).toBeVisible();

      // Switch page into Hebrew RTL and verify logical right-edge alignment + child indentation + focusable table region.
      await page.evaluate(async () => {
        document.documentElement.lang = 'he';
        document.documentElement.dir = 'rtl';
        const mod = '/src/stores/useUIStore.ts';
        const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
        useUIStore.getState().setLanguage('he');
      });
      await settleStyles(page);
      await settleAnimations(page, 400);

      // the page is in Hebrew now, so the table region carries its Hebrew name (EU-G1)
      const region = page.getByRole('region', { name: 'טבלת מאזן בוחן' });
      await expect(region).toHaveAttribute('tabindex', '0');

      const childPadding = await page.getByText('עו״ש בנק לאומי').evaluate(el => {
        const indented = el.closest('div[style]') as HTMLElement | null;
        if (!indented) return { paddingRight: '0px', paddingLeft: '0px' };
        const cs = getComputedStyle(indented);
        return { paddingRight: cs.paddingRight, paddingLeft: cs.paddingLeft };
      });
      expect(childPadding).toEqual({ paddingRight: '16px', paddingLeft: '0px' });

      const tbAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).disableRules(['color-contrast']).analyze();
      expect(tbAxe.violations.filter(v => v.impact === 'critical' || v.impact === 'serious').map(v => v.id)).toEqual([]);

      // Mount Israel VAT Report in Hebrew RTL: configure IL dealer registration, check empty state, failed-load retry, and RTL alignment.
      await page.evaluate(async wsId => {
        const mod = '/src/stores/useAuthStore.ts';
        const { useAuthStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useAuthStore');
        const st = useAuthStore.getState();
        useAuthStore.setState({
          workspaces: st.workspaces.map(w => w.id === wsId ? {
            ...w,
            currency: 'ILS',
            taxProfiles: {
              books: {
                name: 'סטודיו תל אביב',
                place: { country: 'IL', city: 'תל אביב' },
                registrations: [{ kind: 'vat', number: '514000001', place: { country: 'IL' }, filing: 'monthly', validFrom: '2026-01-01' }],
              },
            },
          } : w),
        });
      }, WORKSPACE);

      await remountJourney(page, [{
        module: '/src/components/reporting/IsraelVatReportView.tsx',
        props: { startDate: '2026-09-01', endDate: '2026-09-30' },
      }]);
      await expect(page.getByTestId('il-vat-empty-period')).toBeVisible();

      // the page is in Hebrew, and the VAT report is translated (EU-G1)
      const vatAlign = await page.getByRole('rowheader', { name: 'מע״מ עסקאות' }).evaluate(th => {
        const amountCell = th.parentElement?.querySelector('td:last-child') as HTMLElement | null;
        const labelCs = getComputedStyle(th);
        return {
          direction: labelCs.direction,
          labelAlign: labelCs.textAlign,
          amountAlign: amountCell ? getComputedStyle(amountCell).textAlign : '',
          numeric: amountCell ? getComputedStyle(amountCell).fontVariantNumeric : '',
        };
      });
      expect(vatAlign.direction).toBe('rtl');
      expect(['start', 'right']).toContain(vatAlign.labelAlign);
      expect(vatAlign.amountAlign).toBe('right');
      expect(vatAlign.numeric).toContain('tabular-nums');

      // Simulate collection load failure -> ScreenDataNotice appears, disables CSV export, and clears on "Try again".
      await page.evaluate(async () => {
        const mod = '/src/stores/useDataNeedsStore.ts';
        const { useDataNeedsStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useDataNeedsStore');
        useDataNeedsStore.getState().markFailed('invoices', 'Network error.');
      });
      const notice = page.locator('[data-screen-data-notice]');
      await expect(notice).toBeVisible();
      await expect(page.getByRole('button', { name: /ייצוא CSV/ })).toBeDisabled();
      await notice.getByRole('button', { name: words('he', 'ui', 'screenDataNotice.tryAgain') }).click();
      await expect(notice).toHaveCount(0);

      // Re-mark invoices loaded for the next mount.
      await page.evaluate(async () => {
        const mod = '/src/stores/useDataNeedsStore.ts';
        const { useDataNeedsStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useDataNeedsStore');
        const st = useDataNeedsStore.getState();
        useDataNeedsStore.setState({ loaded: { ...st.loaded, invoices: true }, failed: {} });
      });

      const vatAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).disableRules(['color-contrast']).analyze();
      expect(vatAxe.violations.filter(v => v.impact === 'critical' || v.impact === 'serious').map(v => v.id)).toEqual([]);

      // Mount TaxLiabilityView: verify filing stays disabled when /tax-returns fails and re-enables on retry.
      await remountJourney(page, [{
        module: '/src/components/reporting/TaxLiabilityView.tsx',
        props: { startDate: '2026-09-01', endDate: '2026-09-30' },
      }]);
      // still in Hebrew: the tax return's own text is translated (EU-G1)
      await expect(page.getByText('לא ניתן היה לטעון דוחות שהוגשו בעבר.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'הגשת הדוח' })).toBeDisabled();
      failTaxReturns = false;
      await page.getByRole('button', { name: 'נסו שוב' }).click();
      await expect(page.getByRole('button', { name: 'הגשת הדוח' })).toBeEnabled();

      const taxAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).disableRules(['color-contrast']).analyze();
      expect(taxAxe.violations.filter(v => v.impact === 'critical' || v.impact === 'serious').map(v => v.id)).toEqual([]);
      expect(journey.errors).toEqual([]);
    });
  }
});
