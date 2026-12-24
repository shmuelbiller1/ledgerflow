import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { mountScreen, seedAndRender, type FixtureUser, type MountOptions } from './helpers/browserMount';

/** #1470 E18/E19: what Flo or a connected app may record without asking: saved kinds show, a change stays after a reload, and only an owner can change it. */
const USER: FixtureUser = { uid: 'recording-owner', email: 'owner@example.test', displayName: 'Owner' };
const ON = { enabled: true, byUid: USER.uid, at: '2026-12-22T10:00:00.000Z', askAboveCents: 50_000, currency: 'USD' };
const BILLS = 'Bills and credits from vendors';
const APP_BILLS = 'Bills and vendor credits';
const PARTIES = 'New customers and vendors (name and contact only)';
let groups: string[];
let sent: Array<Record<string, unknown>>;

type Screen = MountOptions & { fixture: string; heading: string; user: FixtureUser };
const base = { user: USER, collections: {}, loaded: {} };
const save = (body: unknown) => { sent.push(body as Record<string, unknown>); groups = (body as { groups?: string[] }).groups ?? groups; };
const floScreen = (): Screen => ({
  ...base, fixture: 'flo-recording-fixture', title: 'Flo recording', heading: 'Let Flo record by itself', screen: '/src/components/platform/settings/FloRecordingSetting.tsx',
  workspace: { id: 'recording-books', name: 'Orchid Print Shop', currency: 'USD', scheduledWorkflows: { floRecording: { ...ON, groups } } },
  api: ({ url, method, body }) => {
    if (!url.includes('/flo/recording') || method !== 'PATCH') return {};
    save(body);
    return { status: 'success', recording: { ...ON, groups } };
  },
});
const grant = () => ({
  id: 'grant-1', clientId: 'partner-sample', clientName: 'Bills helper', purpose: 'Accounts payable assistant', status: 'active', policyVersion: 'partner-policy-v1',
  oauthFlow: 'authorization_code', expiresAt: '2027-01-21T10:00:00.000Z', createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z', revokedAt: null,
  operations: ['capabilities.read', 'drafts.prepare', 'status.read'], fields: ['totals'], sources: ['partner-upload'], budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
  usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, schedules: [], lastAccessAt: null, lastError: null, recording: { recordAlone: ON, throughApp: null, groups },
});
const appScreen = (): Screen => ({
  ...base, fixture: 'app-recording-fixture', title: 'App recording', heading: 'Connected external assistants', screen: '/src/components/platform/settings/ConnectedAppsPanel.tsx',
  workspace: { id: 'recording-books', name: 'Orchid Print Shop', currency: 'USD' },
  api: ({ url, method, body }) => {
    if (url.includes('/grant-1/recording-groups') && method === 'GET') return { status: 'success', groups };
    if (url.includes('/grant-1/recording') && method === 'PATCH') save(body);
    return url.includes('/connected-apps') ? { status: 'success', grants: [grant()], grant: grant() } : {};
  },
});
const box = (page: Page, group: string, name: string) => page.getByRole('group', { name: group, exact: true }).getByRole('checkbox', { name, exact: true });

test.beforeEach(() => { groups = ['sales', 'bills']; sent = []; });

for (const [who, screen, group, bills] of [['Flo', floScreen, 'What it may record', BILLS], ['a connected app', appScreen, 'What it may record alone', APP_BILLS]] as const) {
  test(`${who}: the saved kinds show, and a change stays after a reload`, async ({ page }) => {
    const errors = await mountScreen(page, screen());
    await expect(box(page, group, bills)).toBeChecked();
    await expect(box(page, group, PARTIES)).not.toBeChecked();
    await box(page, group, PARTIES).click();
    await expect.poll(() => sent.at(-1)?.groups).toEqual(['sales', 'bills', 'parties']);
    await expect(box(page, group, PARTIES)).toBeChecked();
    await page.reload();
    await seedAndRender(page, screen(), USER);
    await expect(box(page, group, PARTIES)).toBeChecked();
    expect(errors).toEqual([]);
  });
}

test('Flo: readable on a phone, and somebody who is not an owner sees it without being able to change it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mountScreen(page, floScreen());
  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(async () => {
    const { useAuthStore } = await import('/src/stores/useAuthStore.ts');
    useAuthStore.setState(state => ({ workspaces: state.workspaces.map(workspace => ({ ...workspace, uid: 'another-owner', roles: { [state.user!.uid]: 'bookkeeper' },
      scheduledWorkflows: { floRecording: { ...workspace.scheduledWorkflows!.floRecording, byUid: 'another-owner' } } })) }));
  });
  await expect(page.getByText('Only an owner can change this.')).toBeVisible();
  await expect(box(page, 'What it may record', BILLS)).toBeDisabled();
  await expect(page.getByRole('button')).toHaveCount(0);
});
