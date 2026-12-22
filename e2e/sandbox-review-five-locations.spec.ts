import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { mountJourney, JOURNEY_USER, type JourneyRequest } from './support/journeyFixture';

/**
 * Five-location proof for the editable review screen (Section B): five fictional bills plus one duplicate
 * stay draft-only; correcting the one missing location makes five bills ready; accepting all five in
 * one action records $720.00 payable and $0.00 paid, returns a receipt and never touches live data
 * before the click. Also captures the fictional browser baseline across desktop/mobile, English and
 * Hebrew RTL, and light/dark themes (Section A, A04).
 */

const SANDBOX = 'five-locations-draft';
const S1 = '22222222-2222-4222-8222-222222222222';
const S2 = '33333333-3333-4333-8333-333333333333';
const S3 = '44444444-4444-4444-8444-444444444444';
const S4 = '55555555-5555-4555-8555-555555555555';
const S5 = '66666666-6666-4666-8666-666666666666';
const S6 = '77777777-7777-4777-8777-777777777777';
const trialBalance = {
  accounts: [
    { id: 'ap', name: 'Accounts Payable', code: '2000', type: 'liability', debit: 0, credit: 72000, netSigned: -72000 },
    { id: 'exp', name: 'Office Expense', code: '6000', type: 'expense', debit: 72000, credit: 0, netSigned: 72000 },
  ],
  totalDebit: 72000, totalCredit: 72000, isBalanced: true,
};
const projects = [
  { id: 'location-1', name: 'Location 1' }, { id: 'location-2', name: 'Location 2' }, { id: 'location-3', name: 'Location 3' },
  { id: 'location-4', name: 'Location 4' }, { id: 'location-5', name: 'Location 5' },
];
const accounts = [
  { id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
  { id: 'exp', name: 'Office Expense', type: 'expense', category: 'Operating', code: '6000' },
];

const bill = (id: string, position: number, number: string, amountCents: number, projectId: string | null, sourceRef: string) => ({
  id, position, command: 'bill.create', state: 'pending', failureReason: null, inverse: null, recordIds: [], dependencies: [],
  input: { bill: {
    vendorId: 'vendor-1', vendorName: 'Northwind Supplies', number, date: '2026-12-01', dueDate: '2026-12-31',
    status: 'pending', currency: 'USD', amountCents, taxAmountCents: 0,
    ...(projectId ? { projectId } : {}), splits: [{ accountId: 'exp', amountCents, description: 'Materials' }],
    metadata: { sourceRef },
  } },
  preview: {
    title: `Bill ${number}`, lines: [`Bill ${number} — ${(amountCents / 100).toFixed(2)} USD`], effects: [],
    allocatedIds: { 'bills:0': `record-${id}` }, entityId: `record-${id}`, effectiveDate: '2026-12-01',
    accounts: [{ accountId: 'ap', accountName: 'Accounts Payable', amountCents }],
  },
});

function fiveLocation(missingFixed: boolean) {
  const steps = [
    bill(S1, 1, 'E-101', 11_200, 'location-1', 'E-101'),
    bill(S2, 2, 'E-102', 14_600, 'location-2', 'E-102'),
    bill(S3, 3, 'E-102', 14_600, 'location-2', 'E-102'),
    bill(S4, 4, 'E-103', 12_800, 'location-3', 'E-103'),
    bill(S5, 5, 'E-104', 15_400, 'location-4', 'E-104'),
    bill(S6, 6, 'E-105', 18_000, missingFixed ? 'location-5' : null, 'E-105'),
  ];
  const ready = missingFixed ? [S1, S2, S4, S5, S6] : [S1, S2, S4, S5];
  return {
    id: SANDBOX, revision: 'rev-1', outcome: 'review', accepted: [], skipped: [], steps,
    context: { workspaceName: 'Northwind Homes', currency: 'USD', submittedBy: 'דנה כהן', source: 'assistant', freshAt: '2026-12-21T10:00:00Z' },
    plan: {
      revision: 'rev-1', readyStepIds: ready, readyRecordCount: ready.length, readyStepCount: ready.length,
      categories: {
        ready, needsInput: missingFixed ? [] : [S6], duplicates: [S3], separateConfirmation: [], completed: [], needsRecheck: [], failed: [],
      },
      skipped: [
        { stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' },
        ...(missingFixed ? [] : [{ stepId: S6, reason: 'dimension-required', message: 'Choose Location' }]),
      ],
      amounts: [{
        currency: 'USD', acceptedCents: missingFixed ? 72_000 : 54_000, payableCents: missingFixed ? 72_000 : 54_000, paidCents: 0, cashCents: 0,
        calculatedFields: ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'], unestablishedFields: [], unestablishedStepIds: [],
      }],
    },
  };
}

function acceptedFive() {
  const fixed = fiveLocation(true);
  return {
    ...fixed, revision: 'rev-2', outcome: 'accepted', accepted: [S1, S2, S4, S5, S6],
    steps: fixed.steps.map(step => step.id === S3 ? step : { ...step, state: 'accepted', inverse: { command: 'bill.delete', input: {} } }),
    plan: {
      ...fixed.plan, revision: 'rev-2', readyStepIds: [], readyStepCount: 0, readyRecordCount: 0,
      categories: { ready: [], needsInput: [], duplicates: [S3], separateConfirmation: [], completed: [S1, S2, S4, S5, S6], needsRecheck: [], failed: [] },
      skipped: [{ stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' }], amounts: [],
    },
    receipt: {
      sandboxId: SANDBOX, revision: 'rev-2', decidedBy: JOURNEY_USER.uid, decidedAt: '2026-12-21T10:05:00Z',
      accepted: [S1, S2, S4, S5, S6], skipped: [{ stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' }],
      acceptedRecords: 5, acceptedSteps: 5, delivery: 'none', amounts: [{
        currency: 'USD', acceptedCents: 72_000, payableCents: 72_000, paidCents: 0, cashCents: 0,
        calculatedFields: ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'], unestablishedFields: [], unestablishedStepIds: [],
      }],
      outcomes: ['Bill E-101', 'Bill E-102', 'Bill E-103', 'Bill E-104', 'Bill E-105'], empty: false,
    },
  };
}

async function mountFiveLocations(page: Page) {
  let accepted = false;
  const requests: JourneyRequest[] = [];
  const handle = await mountJourney(page, {
    workspaceId: 'five-locations',
    ledger: { projects, accounts },
    mounts: [{ module: '/src/components/ledger/SandboxReviewView.tsx' }],
    api: request => {
      requests.push(request);
      const { url, method } = request;
      if (url.endsWith('/sandboxes') && method === 'GET') {
        return { json: { sandboxes: [{ id: SANDBOX, createdAt: '2026-12-21T09:00:00Z', expiresAt: '2026-12-28T09:00:00Z', pendingSteps: 5 }] } };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX}`) && method === 'GET') return { json: accepted ? acceptedFive() : fiveLocation(false) };
      if (url.endsWith(`/sandboxes/${SANDBOX}/steps/${S6}`) && method === 'PUT') return { json: fiveLocation(true) };
      if (url.endsWith(`/sandboxes/${SANDBOX}/accept`) && method === 'POST') { accepted = true; return { json: acceptedFive() }; }
      if (url.endsWith('/tools/run_report')) return { json: trialBalance };
      return null;
    },
  });
  await page.evaluate(async () => {
    const { useAuthStore } = await import('/src/stores/useAuthStore.ts');
    useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, dimensions: [{ id: 'project', name: 'Location' }] })) }) as never);
  });
  return { ...handle, requests };
}

const screenshotDir = 'docs/design/SBX-1-baseline';
fs.mkdirSync(screenshotDir, { recursive: true });

test('five-location case: correct one location, accept all five, $720 payable / $0 paid receipt, no live write before acceptance', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { errors, requests } = await mountFiveLocations(page);
  const acceptAll = page.getByRole('button', { name: 'Accept all ready steps' });
  await expect(acceptAll).toContainText('Accept all 4 ready · $540.00');
  await expect(page.getByTestId('sandbox-step')).toHaveCount(6);
  await expect(page.getByText('Duplicate: same evidence as step 2').first()).toBeVisible();
  await expect(page.getByText('Choose Location').first()).toBeVisible();
  await expect(page.getByText('Northwind Homes')).toBeVisible();
  await page.screenshot({ path: `${screenshotDir}/five-locations-desktop-light-en.png`, fullPage: true });

  // No acceptance or live command was sent while the six steps were only drafted and reviewed.
  expect(requests.filter(request => request.method !== 'GET' && /\/accept|\/api\/v1\/commands/.test(request.url))).toEqual([]);

  await page.getByRole('button', { name: 'Edit Bill E-105' }).click();
  const form = page.getByRole('form', { name: 'Edit Bill E-105' });
  await form.getByLabel('Location').selectOption('location-5');
  await expect(page.getByText('Unsaved changes — save or cancel before approving.')).toBeVisible();
  await expect(acceptAll).toBeDisabled();
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(acceptAll).toContainText('Accept all 5 ready · $720.00');
  await expect(acceptAll).toBeEnabled();
  const put = requests.find(request => request.method === 'PUT' && request.url.endsWith(`/steps/${S6}`));
  expect((put?.body as { input: { bill: Record<string, unknown> }; revision: string }).input.bill).toMatchObject({
    projectId: 'location-5', vendorId: 'vendor-1', number: 'E-105', amountCents: 18_000, metadata: { sourceRef: 'E-105' },
  });
  expect((put?.body as { revision: string }).revision).toBe('rev-1');

  // Nothing live changed before the person clicked Accept all.
  expect(requests.filter(request => request.method !== 'GET' && /\/accept|\/api\/v1\/commands/.test(request.url))).toEqual([]);
  await acceptAll.click();
  await expect(page.getByRole('heading', { name: 'Receipt' })).toBeVisible();
  await expect(page.getByText('Accepted records')).toBeVisible();
  await expect(page.getByText('Payable').last()).toBeVisible();
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).toContain('No external delivery');
  expect(bodyText).toContain('$720.00');
  expect(bodyText).toContain('$0.00');
  expect(bodyText).toContain('Duplicate: same evidence as step 2');
  const accepts = requests.filter(request => request.method === 'POST' && request.url.endsWith('/accept'));
  expect(accepts).toHaveLength(1);
  expect(accepts[0].body).toEqual({ revision: 'rev-1' });
  await expect(page.getByTestId('sandbox-step')).toHaveCount(6);
  await page.screenshot({ path: `${screenshotDir}/five-locations-desktop-light-en-receipt.png`, fullPage: true });
  expect(errors).toEqual([]);
});

const matrix = [
  { width: 1280, height: 900, theme: 'light', lang: 'en' },
  { width: 1280, height: 900, theme: 'dark', lang: 'en' },
  { width: 390, height: 844, theme: 'light', lang: 'en' },
  { width: 390, height: 844, theme: 'dark', lang: 'en' },
  { width: 1280, height: 900, theme: 'light', lang: 'he' },
  { width: 1280, height: 900, theme: 'dark', lang: 'he' },
  { width: 390, height: 844, theme: 'light', lang: 'he' },
  { width: 390, height: 844, theme: 'dark', lang: 'he' },
] as const;

for (const { width, height, theme, lang } of matrix) {
  test(`fictional baseline ${width}px ${theme} ${lang === 'he' ? 'Hebrew RTL' : 'English'} fits with no horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { errors } = await mountFiveLocations(page);
    await expect(page.getByRole('button', { name: 'Accept all ready steps' })).toBeVisible();
    const acceptAll = page.getByRole('button', { name: lang === 'he' ? 'אישור כל הצעדים המוכנים' : 'Accept all ready steps' });
    await page.evaluate(async ({ language, tone }) => {
      const { useUIStore } = await import('/src/stores/useUIStore.ts');
      useUIStore.setState({ language });
      document.documentElement.lang = language;
      document.documentElement.dir = language === 'he' ? 'rtl' : 'ltr';
      document.documentElement.classList.remove('light', 'dark');
      document.documentElement.classList.add(tone);
    }, { language: lang, tone: theme });
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    if (lang === 'he') {
      await expect(page.getByText('סיכום הבדיקה')).toBeVisible();
      await expect(acceptAll).toContainText('אישור כל 4 המוכנים');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    } else {
      await expect(acceptAll).toContainText('Accept all 4 ready · $540.00');
    }
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    await expect(page.getByTestId('sandbox-step').first()).toBeVisible();
    await page.screenshot({ path: `${screenshotDir}/five-locations-${width}-${theme}-${lang}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}
