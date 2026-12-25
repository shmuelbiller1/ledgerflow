import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mountJourney } from './support/journeyFixture';

/**
 * A-284: the assistant screens on a phone (390 px), light and dark — the assistant panel with Flo's drafted
 * changes, and the drafts review screen (steps, preview, accept/undo). No sideways page scroll, no clipped
 * text, every button at least 44 px tall and wide, and axe finds nothing serious or critical.
 */
const SANDBOX = 'phone-draft';
const step = (id: string, position: number, command: string, title: string, state = 'pending') => ({
  id, position, command, input: {}, state, failureReason: null, inverse: { command: 'journal.void', input: {} },
  preview: { title, lines: [`${title}: 120.00 to Accounts receivable, dated 2026-11-23`], effects: [], allocatedIds: {}, effectiveDate: '2026-11-23', accounts: [{ accountId: 'ar', accountName: 'Accounts receivable — Acme International Holdings', amountCents: 12000 }, { accountId: 'rev', accountName: 'Consulting revenue', amountCents: -12000 }] },
});
const review = { id: SANDBOX, revision: 'rev-1', steps: [step('s1', 1, 'invoices.create', 'Invoice Acme International Holdings for November consulting'), step('s2', 2, 'payments.receive', 'Receive the Acme payment', 'accepted'), step('s3', 3, 'customers.create', 'Create customer Acme', 'needs-recheck')], accepted: ['s2'], skipped: [], outcome: 'review',
  ruleOffers: [{ command: 'bill.create', subject: 'vendorId:v1', field: 'accountId', value: 'phone', times: 2, subjectName: 'Harbor International Telephone Company', valueName: 'Telephone and internet expense' }] };
const sandboxes = [{ id: SANDBOX, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-30T00:00:00Z', pendingSteps: 2 }];
const api = ({ url, method }: { url: string; method: string }) => {
  if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes } };
  if (url.endsWith(`/sandboxes/${SANDBOX}`) && method === 'GET') return { json: review };
  if (url.endsWith('/tools/run_report')) return { json: { accounts: [{ id: 'ar', code: '1200', name: 'Accounts receivable', type: 'asset', debit: 12000, credit: 0, netSigned: 12000 }], totalDebit: 12000, totalCredit: 12000, isBalanced: true } };
  if (url.endsWith('/assistant/turn')) return { json: { status: 'success', answer: 'I drafted the November invoice for Acme. Review it below.', path: 'model', model: 'example-model' } };
  return null;
};

async function theme(page: Page, dark: boolean) {
  // no colour transitions, so axe reads the theme's final colours
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  await page.evaluate(on => { document.documentElement.classList.toggle('dark', on); document.documentElement.classList.toggle('light', !on); }, dark);
}

/** Buttons under 44 px, text cut off inside its box, and whether the page scrolls sideways. */
async function phoneProblems(page: Page, scope: string) {
  return page.evaluate(selector => {
    const root = document.querySelector(selector) || document.body;
    const small = [...root.querySelectorAll<HTMLElement>('button, select, input[type="checkbox"], a[href]')]
      .filter(el => el.checkVisibility() && !el.closest('[aria-hidden="true"]'))
      .map(el => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.height < 44 || box.width < 44)
      .map(({ el, box }) => `${(el.textContent || el.getAttribute('aria-label') || el.tagName).trim()} ${Math.round(box.width)}x${Math.round(box.height)}`);
    const clipped = [...root.querySelectorAll<HTMLElement>('p, span, li, h1, h2, h3, bdi, button, td, th')]
      .filter(el => el.checkVisibility() && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
      .map(el => (el.textContent || '').trim().slice(0, 60));
    return { small, clipped, sideways: document.documentElement.scrollWidth > innerWidth };
  }, scope);
}

async function seriousAxe(page: Page, scope: string) {
  const scan = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa']).analyze();
  return scan.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
}

for (const dark of [false, true]) {
  const name = dark ? 'dark' : 'light';

  test(`drafts review at 390 px, ${name}: steps, preview and accept/undo fit and pass axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, { workspaceId: 'phone', ledger: {}, mounts: [{ module: '/src/components/ledger/SandboxReviewView.tsx' }], api });
    await theme(page, dark);
    await expect(page.getByTestId('sandbox-step')).toHaveCount(3);
    await expect(page.getByRole('table', { name: 'Trial balance with the draft applied' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Make it a rule' })).toBeVisible();
    const sizes = await page.getByTestId('sandbox-step').first().getByRole('button').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
    expect(await phoneProblems(page, '[aria-labelledby="sandbox-review-title"]')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, '[aria-labelledby="sandbox-review-title"]')).toEqual([]);

    await page.getByTestId('sandbox-step').first().getByRole('button', { name: 'Preview' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await phoneProblems(page, '[role="dialog"]')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, '[role="dialog"]')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`handing bills to an accountant at 390 px, ${name}: the list and the choices fit and pass axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const bill = (id: string, vendorName: string, amountCents: number, currency = 'USD') => ({ evidenceId: id, app: 'Bills helper', vendorName, number: `N-${id}`, date: '2026-11-20', amountCents, currency });
    const desk = {
      handoffs: [{ id: 'ho', expiresAt: '2026-11-27T10:00:00Z', forMe: false, otherPerson: 'ledger@example.test', sandboxId: 'copy', bills: [{ ...bill('1', 'Harbor Print Shop', 12050), decision: 'pending' }, { ...bill('2', 'Northwind Tiles and Flooring Supplies', 990, 'EUR'), decision: 'applied' }] }],
      waiting: [bill('3', 'Willow Paper', 4500), bill('4', 'Maple Freight International Logistics', 25000, 'JPY')], reviewers: [{ uid: 'a', email: 'ledger@example.test' }],
    };
    const { errors } = await mountJourney(page, {
      workspaceId: 'phone', ledger: {}, mounts: [{ module: '/src/components/ledger/AccountantDesk.tsx', exportName: 'AccountantDesk', props: { workspaceId: 'phone', uid: 'owner' } }],
      api: ({ url }) => (url.endsWith('/accountant-desk') ? { json: desk } : null),
    });
    await theme(page, dark);
    await page.getByText('Let an accountant decide').click();
    await page.getByRole('checkbox', { name: /Willow Paper/ }).check();
    await expect(page.getByRole('button', { name: 'Hand over 1 bill' })).toBeEnabled();
    expect(await phoneProblems(page, 'body')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, 'body')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`feedback report dialog at 390 px, ${name}: tap targets fit and pass axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, {
      workspaceId: 'phone', ledger: {},
      mounts: [{ module: '/src/components/intelligence/AssistantMessage.tsx', exportName: 'AssistantMessage', props: {
        message: { id: 1, role: 'assistant', text: 'Revenue is 120.00 for November.', executionId: 'flo-exec-phone' },
        question: 'What was my revenue?', workspaceId: 'phone',
      } }],
      api: ({ url, method }) => {
        if (url.endsWith('/flo/feedback/options')) return { json: {
          categories: [{ id: 'wrong_calculation', label: 'Wrong calculation', he: 'חישוב שגוי' }],
          decision: { allowed: true, reason: 'allowed', policy: 'members' },
          retention: { en: { metadata: 'Metadata is kept for 90 days.', cleaned: 'Cleaned text is kept for 30 days.', support: 'Shared content is kept while the case is open.', never: 'Never used to train models.', training: 'Not used for training.' },
            he: { metadata: 'Metadata is kept for 90 days.', cleaned: 'Cleaned text is kept for 30 days.', support: 'Shared content is kept while the case is open.', never: 'Never used to train models.', training: 'Not used for training.' } },
          plan: 'free', diagnosticsPreference: 'default', role: 'owner', policy: 'members',
          explanation: { en: 'Anyone in this workspace with a writing role may share content.', he: 'כל מי שיש לו תפקיד כתיבה יכול לשתף תוכן.' },
        } };
        if (url.endsWith('/flo/feedback') && method === 'POST') return { json: { feedbackId: 'flo-feedback-phone', shared: {} }, status: 201 };
        return null;
      },
    });
    await theme(page, dark);
    await page.getByRole('button', { name: 'Not helpful' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Wrong calculation')).toBeVisible();
    expect(await phoneProblems(page, '[role="dialog"]')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, '[role="dialog"]')).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`assistant panel with Flo's drafted changes at 390 px, ${name}: fits and passes axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, { workspaceId: 'phone', ledger: {}, mounts: [{ module: '/src/components/intelligence/Copilot.tsx' }], api });
    await theme(page, dark);
    await expect(page.getByLabel('Draft workspace')).toBeVisible();
    await page.getByLabel('Your question').fill('Draft the November invoice for Acme.');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('I drafted the November invoice for Acme.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Changes Flo drafted' })).toBeVisible();
    expect(await phoneProblems(page, 'body')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, 'body')).toEqual([]);
    expect(errors).toEqual([]);
  });
}
