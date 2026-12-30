import { test, expect, type Page } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * Connect your AI: a fake outside app completes the whole way in a real browser, and every new
 * screen is drawn at phone and desktop widths, light and dark, English and Hebrew.
 *
 * Scope: the screens talk to the journey harness's stub API, not a live database. The live grant
 * and OAuth routes are covered by the server suites.
 */
// Mounted screens include the settings view registered as 'ConnectAiSettingsView'.
const WORKSPACE = 'connect-ai-browser';
const ADDRESS = 'https://books.example/api/v1/agent/v1/mcp';
const fakeApp = () => ({
  id: 'grant-fake', clientId: 'partner-fake', clientName: 'Fake Bookkeeping App', purpose: 'Prepares bills for review', status: 'active',
  policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code',
  expiresAt: '2027-01-21T10:00:00.000Z', createdAt: '2026-12-28T10:00:00.000Z', updatedAt: '2026-12-28T10:00:00.000Z',
  revokedAt: null, operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
  budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
  usage: { day: '2026-12-28', requests: 0, evidence: 0, proposals: 0 }, schedules: [], lastAccessAt: null, lastError: null,
});

async function noSidewaysScroll(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body).toBeLessThanOrEqual(widths.viewport);
}

async function dress(page: Page, theme: 'light' | 'dark', language: 'en' | 'he') {
  await page.evaluate(async ({ theme, language }) => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme !== 'dark');
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setLanguage(language);
  }, { theme, language });
}

test('the whole way with a fake app: copy the address, the app connects, then Stop access', async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = { grants: [] as ReturnType<typeof fakeApp>[] };
  const events: Array<{ stage: string }> = [];
  const { errors } = await mountJourney(page, {
    workspaceId: WORKSPACE,
    ledger: {},
    mounts: [{ module: '/src/areas/connect-ai/ui/ConnectAiSettings.tsx' }],
    api: request => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/connect-ai/events') && request.method === 'POST') {
        events.push(request.body as { stage: string });
        return { json: { status: 'success' } };
      }
      if (url.pathname.endsWith('/connected-apps') && request.method === 'GET') {
        return { json: { status: 'success', grants: state.grants, assistantAddress: ADDRESS } };
      }
      if (url.pathname.includes('/connected-apps/') && request.method === 'DELETE') {
        state.grants = [];
        return { json: { status: 'success' } };
      }
      return null;
    },
  });

  await expect(page.getByRole('heading', { name: 'Connect your AI', exact: true })).toBeVisible();
  await expect(page.getByText(ADDRESS, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What is true about this connection' })).toBeVisible();
  await page.getByRole('button', { name: 'Copy address' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);
  await expect.poll(() => events.map(event => event.stage)).toEqual(['seen', 'started']);
  expect(events.every(event => JSON.stringify(Object.keys(event)) === '["stage"]'), 'counts carry no book data').toBe(true);

  // The fake app finished its sign-in; Refresh shows the new connection, and the browser never marks itself finished.
  state.grants = [fakeApp()];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('heading', { name: 'Fake Bookkeeping App' })).toBeVisible();
  await expect.poll(() => events.map(event => event.stage)).toEqual(['seen', 'started']);

  await page.getByRole('button', { name: 'Manage' }).click();
  await expect(page.getByRole('heading', { name: 'Fake Bookkeeping App — what may it do?' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Do it without asking/ })).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByText('No assistant is connected to these books yet.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Fake Bookkeeping App' })).toHaveCount(0);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

const connectedGrant = (more: Record<string, unknown>) => ({
  id: 'grant-a', clientId: 'partner-sample', clientName: 'ChatGPT', purpose: 'Accounts payable assistant', status: 'active',
  policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code_pkce',
  expiresAt: '2027-01-21T10:00:00.000Z', createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z',
  revokedAt: null, operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
  budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
  usage: { day: '2026-12-30', requests: 12, evidence: 2, proposals: 1 }, schedules: [], lastAccessAt: '2026-12-30T09:15:00.000Z', lastError: null,
  newOperations: [], addSafe: false, recording: { recordAlone: null, throughApp: null }, tokenVersion: 1, runs: [], workRequests: [],
  ...more,
});

const connectedList = () => [
  connectedGrant({
    id: 'grant-chatgpt', clientName: 'ChatGPT',
    operations: ['capabilities.read', 'reports.read', 'status.read', 'drafts.prepare', 'drafts.record'],
    recording: { recordAlone: { enabled: true, askAboveCents: 50000, currency: 'USD' }, throughApp: null },
  }),
  connectedGrant({
    id: 'grant-claude', clientName: 'Claude', lastAccessAt: '2026-12-28T14:30:00.000Z',
    operations: ['capabilities.read', 'reports.read', 'books.read', 'drafts.prepare', 'status.read'],
  }),
  connectedGrant({
    id: 'grant-fake', clientName: 'Fake Bookkeeping App', lastAccessAt: null,
    newOperations: ['support.report', 'files.upload'],
  }),
];

test.describe('CONNECTED-APPS: short list and Manage at 1440 and 390 px, light and dark', () => {
  test.setTimeout(300_000);
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1440, 390] as const) {
      test(`Connected apps list and Manage ${width}px ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        const { errors } = await mountJourney(page, {
          workspaceId: WORKSPACE,
          ledger: {},
          mounts: [{ module: '/src/areas/connect-ai/ui/ConnectAiSettings.tsx' }],
          api: request => {
            const url = new URL(request.url);
            if (url.pathname.endsWith('/connect-ai/events')) return { json: { status: 'success' } };
            if (url.pathname.endsWith('/connected-apps') && request.method === 'GET') {
              return { json: { status: 'success', grants: connectedList(), assistantAddress: ADDRESS } };
            }
            return null;
          },
        });
        await dress(page, theme, 'en');
        await expect(page.getByRole('heading', { name: 'Connected assistants' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'ChatGPT' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Allow for all apps' })).toBeVisible();
        await expect(page.getByText('Allow for all apps gives these to every connected app.')).toBeVisible();
        await noSidewaysScroll(page);
        await page.screenshot({ path: `docs/verification/images/connected-apps/list-${width}-${theme}.png`, fullPage: true });

        await page.getByRole('button', { name: 'Manage' }).first().click();
        await expect(page.getByRole('heading', { name: 'ChatGPT — what may it do?' })).toBeVisible();
        await expect(page.getByRole('radio', { name: /Do it without asking/ })).toBeChecked();
        await expect(page.getByRole('heading', { name: 'What it may record', exact: true })).toBeVisible();
        await noSidewaysScroll(page);
        await page.screenshot({ path: `docs/verification/images/connected-apps/manage-${width}-${theme}.png`, fullPage: true });
        expect(errors).toEqual([]);
      });
    }
  }
});

const combos = (['light', 'dark'] as const).flatMap(theme => (['en', 'he'] as const).flatMap(language =>
  ([390, 1280] as const).map(width => ({ theme, language, width }))));

test.describe('every new screen at 390 and 1280 px, light, dark and Hebrew', () => {
  test.setTimeout(300_000);
  for (const { theme, language, width } of combos) {
    test(`Connect your AI page ${width}px ${theme} ${language}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const { errors } = await mountJourney(page, {
        workspaceId: WORKSPACE,
        ledger: {},
        mounts: [{ module: '/src/areas/connect-ai/ui/ConnectAiSettings.tsx' }],
        api: request => new URL(request.url).pathname.endsWith('/connected-apps')
          ? { json: { status: 'success', grants: [], assistantAddress: ADDRESS } } : null,
      });
      await dress(page, theme, language);
      await expect(page.getByRole('heading', { name: language === 'he' ? 'חיבור ה-AI שלכם' : 'Connect your AI', exact: true })).toBeVisible();
      await expect(page.getByText(ADDRESS, { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Connected assistants' }).or(page.getByRole('heading', { name: 'עוזרים מחוברים' })).first()).toBeVisible();
      await noSidewaysScroll(page);
      await page.screenshot({ path: `test-results/connect-ai/page-${width}-${theme}-${language}.png`, fullPage: true });
      expect(errors).toEqual([]);
    });

    test(`Setup AI step ${width}px ${theme} ${language}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const { errors } = await mountJourney(page, {
        workspaceId: WORKSPACE,
        ledger: {},
        mounts: [{ module: '/src/components/onboarding/SetupWizard.tsx', props: { onStarted: '__fn:noop', onDone: '__fn:noop' } }],
        api: request => new URL(request.url).pathname.endsWith('/connected-apps')
          ? { json: { status: 'success', grants: [], assistantAddress: ADDRESS } } : null,
      });
      await page.getByLabel('Services', { exact: true }).check();
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Chart of accounts' })).toBeVisible();
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Connect your own AI' })).toBeVisible();
      await dress(page, theme, language);
      await expect(page.getByRole('heading', { name: language === 'he' ? 'חברו את ה-AI שלכם' : 'Connect your own AI' })).toBeVisible();
      await page.getByRole('button', { name: language === 'he' ? 'כן, הציגו לי' : 'Yes, show me' }).click();
      await expect(page.getByRole('button', { name: language === 'he' ? 'העתקת הכתובת' : 'Copy address' })).toBeVisible();
      await noSidewaysScroll(page);
      await page.screenshot({ path: `test-results/connect-ai/setup-${width}-${theme}-${language}.png`, fullPage: true });
      expect(errors).toEqual([]);
    });

    test(`Overview card and Finish setting up line ${width}px ${theme} ${language}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const { errors } = await mountJourney(page, {
        workspaceId: WORKSPACE,
        ledger: {},
        mounts: [
          { module: '/src/components/dashboard/FirstWeekChecklist.tsx' },
          { module: '/src/areas/connect-ai/ui/ConnectAiPrompt.tsx', exportName: 'ConnectAiCard' },
        ],
        api: request => new URL(request.url).pathname.endsWith('/connected-apps')
          ? { json: { status: 'success', grants: [], assistantAddress: ADDRESS } } : null,
      });
      await dress(page, theme, language);
      const line = page.getByRole('heading', { name: language === 'he' ? 'השתמשו ב-AI שלכם' : 'Use your own AI' });
      const card = page.getByRole('heading', { name: language === 'he' ? 'תנו ל-AI שלכם לעזור בספרים' : 'Let your own AI help with the books' });
      await expect(line).toBeVisible();
      await expect(card).toBeVisible();
      await noSidewaysScroll(page);
      await page.screenshot({ path: `test-results/connect-ai/prompt-${width}-${theme}-${language}.png`, fullPage: true });
      expect(errors).toEqual([]);
    });
  }
});
