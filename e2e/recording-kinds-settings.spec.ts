import { test, expect } from '@playwright/test';
import { mountScreen, seedAndRender, type FixtureUser, type MountOptions } from './helpers/browserMount';

/**
 * #1470 E19: in Settings, beside the connected-app recording switch, the owner chooses with switches which
 * kinds of work one connection may record alone. Saved kinds show on open, a change saves and stays after a
 * reload, and a person who is not an owner sees the switches read-only.
 */
const WORKSPACE = 'recording-kinds-books';
const USER: FixtureUser = { uid: 'recording-kinds-owner', email: 'owner@example.test', displayName: 'Owner' };
const LABELS = {
  sales: 'Sales: invoices, quotes and credit notes',
  bills: 'Bills and vendor credits',
  payments: 'Payments from customers',
  bankEntries: 'Bank lines, entries and depreciation',
  stock: 'Stock',
  projects: 'Projects, time and tasks',
  details: 'Links, files, notes and questions',
} as const;
type Group = keyof typeof LABELS;
let saved: Group[];
let patched: Group[][];
let refuse: boolean;

function grant() {
  return {
    id: 'grant-kinds', clientId: 'partner-sample', clientName: 'Bills helper', purpose: 'Accounts payable assistant',
    status: 'active', policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code', expiresAt: '2027-01-21T10:00:00.000Z',
    createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z', revokedAt: null,
    operations: ['capabilities.read', 'drafts.prepare', 'drafts.record', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
    budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
    usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, schedules: [], lastAccessAt: null, lastError: null,
    recording: { recordAlone: null, throughApp: null, groups: saved },
  };
}

function screenOptions(): MountOptions & { fixture: string; heading: string; user: FixtureUser } {
  return {
    fixture: 'recording-kinds-fixture', title: 'Recording kinds', heading: 'Connected external assistants', user: USER,
    screen: '/src/components/platform/settings/ConnectedAppsPanel.tsx',
    workspace: { id: WORKSPACE, name: 'Recording kinds books', currency: 'USD' },
    collections: {}, loaded: {},
    api: ({ url, method, body }) => {
      if (url.includes('/connected-apps/grant-kinds/recording-groups') && method === 'GET') return { status: 'success', groups: saved };
      if (url.includes('/connected-apps/grant-kinds/recording-groups') && method === 'PATCH') {
        if (refuse) return { status: 'error', code: 'INVALID_INPUT', message: 'Invalid recording kinds' };
        const next = (body as { groups: Group[] }).groups;
        patched.push(next);
        saved = next;
        return { status: 'success', groups: saved };
      }
      if (url.includes('/connected-apps') && method === 'GET') return { status: 'success', grants: [grant()] };
      return {};
    },
  };
}

test.beforeEach(() => { saved = ['sales', 'bills']; patched = []; refuse = false; });

test('the switches show the saved kinds; a change saves and stays after a reload', async ({ page }) => {
  const options = screenOptions();
  const errors = await mountScreen(page, options);
  const sales = page.getByRole('checkbox', { name: LABELS.sales });
  const bills = page.getByRole('checkbox', { name: LABELS.bills });
  const payments = page.getByRole('checkbox', { name: LABELS.payments });
  await expect(sales).toBeChecked();
  await expect(bills).toBeChecked();
  await expect(payments).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: LABELS.bankEntries })).not.toBeChecked();

  await payments.check();
  await expect.poll(() => patched).toEqual([['sales', 'bills', 'payments']]);
  await expect(payments).toBeChecked();

  await page.reload();
  await seedAndRender(page, options, USER);
  await expect(page.getByRole('checkbox', { name: LABELS.payments })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: LABELS.bankEntries })).not.toBeChecked();
  expect(errors).toEqual([]);
});

test('a person who is not an owner sees the list read-only', async ({ page }) => {
  const options = screenOptions();
  await mountScreen(page, options);
  await page.evaluate(async () => {
    const { useAuthStore } = await import('/src/stores/useAuthStore.ts');
    useAuthStore.setState(state => ({
      workspaces: state.workspaces.map(workspace => ({ ...workspace, uid: 'another-owner', roles: { [state.user!.uid]: 'viewer' } })),
    }));
  });
  await expect(page.getByText('Only owners change these switches.')).toBeVisible();
  const sales = page.getByRole('checkbox', { name: LABELS.sales });
  await expect(sales).toBeChecked();
  await expect(sales).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: LABELS.payments })).toBeDisabled();
  expect(patched).toEqual([]);
});
