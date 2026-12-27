import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mountJourney } from './support/journeyFixture';

/**
 * FLO-Q (#1456): phone (390 px) and keyboard checks for the Flo quality screens, in English and Hebrew.
 *
 * Each screen is driven with the keyboard only for its main action, checked for 44 px tap targets,
 * clipping and sideways scroll, and scanned with axe at serious/critical impact.
 */
const rate = (numerator = 0, denominator = 0) => ({ numerator, denominator, percent: denominator ? Math.round((numerator / denominator) * 10000) / 100 : null });

const overview = {
  window: { from: '2026-12-13T00:00:00.000Z', to: '2026-12-20T00:00:00.000Z', days: 7 },
  questions: 0, completion: rate(), latencyMs: { average: 0, p95: 0 },
  cost: { providerCents: 0, pricedCalls: 0, unpricedExecutions: 0, averageCents: null },
  positiveFeedback: rate(), negativeFeedback: rate(), fallback: rate(),
  warnings: { total: 0, high: 0, executions: 0 }, reports: 0,
  routing: { code: rate(), luna: rate(), terra: rate(), other: rate(), total: 0 },
  verification: {
    checks: (['amount', 'period', 'basis', 'entity', 'currency'] as const).map(check => ({ check, pass: 0, fail: 0, unknown: 0, total: 0, failureRate: null })),
    totals: { pass: 0, fail: 0, unknown: 0, total: 0 }, explanation: 'No amount check ran in this window.',
  },
};
const accounting = {
  amountVerificationFailure: rate(), periodMatch: rate(), basisMatch: rate(), currencyMismatch: rate(), entityCorrection: rate(),
  draftAcceptance: rate(), draftCorrection: rate(), paidDocumentAttempts: 0, lockedPeriodAttempts: 0,
  unnecessaryClarification: rate(), codeWithoutAi: rate(),
};
const opportunity = {
  id: 'opp-phone-1', code: 'AMOUNT_MISMATCH', severity: 'high', count: 2,
  firstSeen: '2026-12-19T10:00:00.000Z', lastSeen: '2026-12-19T11:00:00.000Z', status: 'open',
  suggestion: 'Investigate', executionIds: ['flo-exec-phone-1'],
};
const feedbackOptions = {
  categories: [{ id: 'wrong_calculation', label: 'Wrong calculation', he: 'חישוב שגוי' }],
  decision: { allowed: true, reason: 'allowed', policy: 'members' },
  retention: {
    en: { metadata: 'Metadata is kept for 90 days.', cleaned: 'Cleaned text is kept for 30 days.', support: 'Shared content is kept while the case is open.', never: 'Never used to train models.', training: 'Not used for training.' },
    he: { metadata: 'Metadata is kept for 90 days.', cleaned: 'Cleaned text is kept for 30 days.', support: 'Shared content is kept while the case is open.', never: 'Never used to train models.', training: 'Not used for training.' },
  },
  plan: 'free', diagnosticsPreference: 'default', role: 'owner', policy: 'members',
  explanation: { en: 'You choose what to share. Anything not ticked is not sent.', he: 'אתם יכולים לבחור מה לשתף. מה שלא תסמנו לא יישלח.' },
};

async function setLanguage(page: Page, language: 'en' | 'he') {
  if (language === 'en') return;
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setLanguage('he');
  });
}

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

async function press(page: Page, locator: ReturnType<Page['locator']>) {
  await locator.focus();
  await page.keyboard.press('Enter');
}

for (const language of ['en', 'he'] as const) {
  const t = language === 'he'
    ? {
      notHelpful: 'לא מועילה', wrong: 'חישוב שגוי', earlier: /הודעות קודמות/, details: /פרטי הנהלת חשבונות שנבחרו/, qa: /השאלה שלכם והתשובה של Flo/,
      preview: 'תצוגה מקדימה', reportPreview: 'תצוגה מקדימה של הדוח', send: 'שליחה', sentHeading: 'תודה',
      opportunities: 'הזדמנויות לשיפור', createTest: 'יצירת בדיקה', question: 'שאלה', created: 'מקרה בדיקה נוצר: amount-mismatch-phone',
      recent: 'תורות עוזר אחרונים', showRecent: 'הצגת תורות אחרונים', panelHeading: 'איכות Flo', routing: 'ניתוב לפי קבוצה',
    }
    : {
      notHelpful: 'Not helpful', wrong: 'Wrong calculation', earlier: /Earlier messages/, details: /Selected accounting details/, qa: /Your question and Flo’s answer/,
      preview: 'Preview', reportPreview: 'Report preview', send: 'Send', sentHeading: 'Thank you',
      opportunities: 'Opportunities', createTest: 'Create test', question: 'Question', created: 'Test case created: amount-mismatch-phone',
      recent: 'Recent assistant turns', showRecent: 'Show recent turns', panelHeading: 'Flo quality', routing: 'Routing by bucket',
    };

  test(`report dialog at 390 px in ${language}: checkboxes, Preview and keyboard path fit and pass axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const { errors } = await mountJourney(page, {
      workspaceId: 'phone', ledger: {},
      mounts: [{ module: '/src/components/intelligence/AssistantMessage.tsx', exportName: 'AssistantMessage', props: {
        message: { id: 1, role: 'assistant', text: 'Revenue is [AMOUNT_1] for November.', executionId: 'flo-exec-phone',
          figures: [{ books: 'posted', period: { startDate: '2026-11-01', endDate: '2026-11-30' }, basis: 'accrual' }] },
        question: 'What was my revenue?', previousMessages: [{ role: 'person', text: 'Hi, this is November.' }], workspaceId: 'phone',
      } }],
      api: ({ url, method, body }) => {
        if (method === 'POST') requests.push({ url, method, body });
        if (url.endsWith('/flo/feedback/options')) return { json: feedbackOptions };
        if (url.endsWith('/flo/feedback/preview')) return { json: {
          status: 'success', share: { diagnostics: true, questionAndAnswer: true, previousMessages: true, selectedAccountingDetails: true }, decision: feedbackOptions.decision,
          preview: { items: [
            { label: 'Your question and Flo’s answer', detail: 'Cleaned answer [AMOUNT_1]', included: true },
            { label: 'Earlier messages', detail: 'Cleaned earlier message', included: true },
            { label: 'Accounting details', detail: 'basis: accrual', included: true },
          ], retention: [], sending: true },
          cleaned: { questionAndAnswer: 'Cleaned answer [AMOUNT_1]', previousMessages: 'Cleaned earlier message', selectedAccountingDetails: 'basis: accrual', diagnostics: 'app=1' },
        } };
        if (url.endsWith('/flo/feedback') && method === 'POST') return { json: { feedbackId: 'flo-feedback-phone', shared: {} }, status: 201 };
        return null;
      },
    });
    await setLanguage(page, language);
    const dialog = page.getByRole('dialog');
    if (language === 'he') await expect(page.getByRole('button', { name: t.notHelpful })).toBeVisible();
    await press(page, page.getByRole('button', { name: t.notHelpful }));
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(t.wrong)).toBeVisible();

    for (const name of [t.earlier, t.details, t.qa]) {
      const box = dialog.getByRole('checkbox', { name });
      await box.focus();
      await page.keyboard.press('Space');
      await expect(box).toBeChecked();
    }
    await press(page, dialog.getByRole('button', { name: t.preview }));
    const preview = dialog.getByTestId('report-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByText(t.reportPreview)).toBeVisible();
    expect(await phoneProblems(page, '[role="dialog"]')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, '[role="dialog"]')).toEqual([]);
    expect(requests.some(request => request.url.endsWith('/flo/feedback/preview') && request.method === 'POST')).toBe(true);
    expect(requests.some(request => request.url.endsWith('/flo/feedback') && request.method === 'POST'), 'Preview does not send').toBe(false);

    await press(page, dialog.getByRole('button', { name: t.send }));
    await expect(dialog.getByRole('heading', { name: t.sentHeading })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`quality panel and Create test at 390 px in ${language}: keyboard path fits and passes axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const posts: Array<{ url: string; body: unknown }> = [];
    const { errors } = await mountJourney(page, {
      workspaceId: 'phone', ledger: {},
      mounts: [{ module: '/src/components/platform/FloQualityPanel.tsx', exportName: 'FloQualityPanel' }],
      api: ({ url, method, body }) => {
        if (method === 'POST') {
          posts.push({ url, body });
          if (url.includes('/opportunities/opp-phone-1/regression')) return { json: { status: 'success', case: { id: 'amount-mismatch-phone' }, yaml: 'id: amount-mismatch-phone\nstatus: draft' }, status: 201 };
          return { json: { status: 'success' } };
        }
        if (url.includes('/admin/flo/overview')) return { json: { overview, accounting, promptModel: [], opportunities: [opportunity], executions: [] } };
        if (url.includes('/admin/flo/feedback')) return { json: { feedback: [] } };
        if (url.includes('/admin/flo/access-log')) return { json: { entries: [], chain: { valid: true } } };
        if (url.includes('/admin/flo/emergency')) return { json: { grants: [] } };
        return null;
      },
    });
    await setLanguage(page, language);
    await expect(page.getByRole('heading', { name: t.panelHeading })).toBeVisible();
    await expect(page.getByRole('table', { name: t.routing })).toBeVisible();
    const tabs = page.getByRole('button', { name: t.opportunities });
    await press(page, tabs);
    await expect(page.getByText('AMOUNT_MISMATCH')).toBeVisible();
    await press(page, page.getByRole('button', { name: t.createTest }).first());
    const form = page.getByTestId('create-test-form');
    await expect(form).toBeVisible();
    const question = form.getByLabel(t.question);
    await question.focus();
    await page.keyboard.type('How much does Acme Ltd owe?');
    await phoneProblems(page, 'body').then(problems => expect(problems).toEqual({ small: [], clipped: [], sideways: false }));
    expect(await seriousAxe(page, 'body')).toEqual([]);
    await press(page, form.getByRole('button', { name: t.createTest }));
    const created = page.getByTestId('created-test');
    await expect(created).toBeVisible();
    await expect(created.getByText(t.created)).toBeVisible();
    const post = posts.find(request => request.url.includes('/opportunities/opp-phone-1/regression'));
    expect(post?.body).toMatchObject({ question: 'How much does Acme Ltd owe?' });
    expect(errors).toEqual([]);
  });

  test(`recent assistant turns at 390 px in ${language}: keyboard path fits and passes axe`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, {
      workspaceId: 'phone', ledger: {},
      mounts: [{ module: '/src/components/platform/settings/RecentAssistantTurns.tsx' }],
      api: ({ url }) => {
        if (url.includes('/usage/assistant-turns?')) return { json: { turns: [
          { at: '2026-12-06T12:00:00Z', path: 'model', model: 'model-a', steps: 2, costCents: null, providerCostCents: 0.5, chargedCredits: null, ok: true },
          { at: '2026-12-06T11:00:00Z', path: 'code', model: null, steps: 0, costCents: 0, providerCostCents: null, chargedCredits: 0, ok: true },
        ] } };
        return null;
      },
    });
    await setLanguage(page, language);
    await expect(page.getByRole('heading', { name: t.recent })).toBeVisible();
    await press(page, page.getByRole('button', { name: t.showRecent }));
    await expect(page.getByRole('table', { name: t.recent })).toBeVisible();
    expect(await phoneProblems(page, 'body')).toEqual({ small: [], clipped: [], sideways: false });
    expect(await seriousAxe(page, 'body')).toEqual([]);
    expect(errors).toEqual([]);
  });
}
