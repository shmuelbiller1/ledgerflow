import { expect, test, type Locator, type Page } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

const workspaceId = 'phone-approvals';
const vendor = { id: 'vendor', uid: 'journey-user', workspaceId, name: 'Paper Company' };
// A $6,000 bill is above the $5,000 default: the fixture represents an already-held bill.
const heldBill = { id: 'bill-1', uid: 'journey-user', workspaceId, vendorId: vendor.id, vendorName: vendor.name,
  number: 'B-24', date: '2026-10-02', dueDate: '2026-11-02', amountCents: 600000, amountPaidCents: 0,
  currency: 'USD', status: 'pending', metadata: { approvalHeld: true }, splits: [{ accountId: 'expense', amountCents: 600000, description: 'Paper' }] };

async function noSidewaysScroll(page: Page) {
  const widths = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body).toBeLessThanOrEqual(widths.viewport);
}
async function reachable(control: Locator, page: Page) {
  await expect(control).toBeVisible();
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  await control.click({ trial: true });
  await noSidewaysScroll(page);
}

for (const theme of ['light', 'dark']) {
  test(`H-15: approval limit and save control fit at 390px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, { workspaceId, ledger: {}, mounts: [{ module: '/src/components/platform/settings/EmailSettings.tsx' }] });
    if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));
    const limit = page.getByLabel('Bills over, in USD');
    await reachable(limit, page);
    await limit.fill('6000');
    await expect(limit).toHaveValue('6000');
    await reachable(page.getByRole('button', { name: 'Save approval rule' }), page);
    expect(errors).toEqual([]);
  });

  test(`H-15: held bill decision and rejection controls fit at 390px in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors } = await mountJourney(page, { workspaceId, ledger: { bills: [heldBill], vendors: [vendor] }, mounts: [{ module: '/src/components/purchases/BillRecordPage.tsx', props: {
      billId: heldBill.id, onEdit: '__fn:noop', onPay: '__fn:noop', onPreviewPdf: '__fn:noop', onVoid: '__fn:noop', onOpenVendor: '__fn:noop', onApproveClaim: '__fn:noop',
    } }] });
    if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));
    const decision = page.getByTestId('bill-approval-decision');
    await expect(decision).toBeVisible();
    await reachable(decision.getByRole('button', { name: 'Approve', exact: true }), page);
    const reject = decision.getByRole('button', { name: 'Reject', exact: true });
    await reachable(reject, page);
    await reject.click();
    const reason = decision.getByLabel('Why is it rejected?');
    await reachable(reason, page);
    await reason.fill('Incorrect invoice');
    await reachable(decision.getByRole('button', { name: 'Reject with this reason' }), page);
    await reachable(decision.getByRole('button', { name: 'Cancel' }), page);
    expect(errors).toEqual([]);
  });
}

test('G-19: a submitted expense claim offers its own reachable approval at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const claim = { ...heldBill, status: 'draft', metadata: { expenseClaim: { state: 'submitted', submittedBy: 'other-person', submittedAt: '2026-10-02T00:00:00Z' } } };
  const { errors } = await mountJourney(page, { workspaceId, ledger: { bills: [claim], vendors: [vendor] }, mounts: [{ module: '/src/components/purchases/BillRecordPage.tsx', props: {
    billId: claim.id, onEdit: '__fn:noop', onPay: '__fn:noop', onPreviewPdf: '__fn:noop', onVoid: '__fn:noop', onOpenVendor: '__fn:noop', onApproveClaim: '__capture:claim',
  } }] });
  const approve = page.getByRole('button', { name: 'Approve claim' });
  await reachable(approve, page);
  await expect(page.getByRole('button', { name: 'Pay this bill' })).toHaveCount(0);
  await approve.click();
  const captures = await page.evaluate(() => (window as unknown as { __captures: Record<string, unknown[][]> }).__captures.claim);
  expect(captures).toHaveLength(1);
  expect(captures[0][0]).toMatchObject({ id: claim.id, metadata: claim.metadata });
  expect(errors).toEqual([]);
});

test('H-15: Hebrew approval controls remain reachable at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mountJourney(page, { workspaceId, ledger: { bills: [heldBill], vendors: [vendor] }, mounts: [{ module: '/src/components/purchases/BillRecordPage.tsx', props: {
    billId: heldBill.id, onEdit: '__fn:noop', onPay: '__fn:noop', onPreviewPdf: '__fn:noop', onVoid: '__fn:noop', onOpenVendor: '__fn:noop', onApproveClaim: '__fn:noop',
  } }] });
  await page.evaluate(async () => { const { useUIStore } = await import('/src/stores/useUIStore.ts'); useUIStore.getState().setLanguage('he'); });
  const decision = page.getByTestId('bill-approval-decision');
  await reachable(decision.getByRole('button', { name: 'אישור', exact: true }), page);
  const reject = decision.getByRole('button', { name: 'דחייה', exact: true });
  await reachable(reject, page);
  await reject.click();
  await reachable(decision.getByLabel('מדוע היא נדחית?'), page);
  await reachable(decision.getByRole('button', { name: 'דחייה עם הסיבה הזו' }), page);
  expect(errors).toEqual([]);
});

test('H-15: invoice, purchase-order and delegation controls have phone-sized targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mountJourney(page, { workspaceId, ledger: {}, mounts: [{ module: '/src/components/platform/settings/EmailSettings.tsx' }] });
  const invoice = page.getByText('Require approval on invoices over a set amount', { exact: true });
  await reachable(invoice, page);
  await invoice.click();
  const amount = page.getByLabel('The amount, in USD');
  await reachable(amount, page);
  await amount.fill('2000');
  const po = page.getByText('Require approval on purchase orders over a set amount', { exact: true });
  await reachable(po, page);
  await po.click();
  const poAmount = page.getByLabel('Purchase order limit, in USD');
  await reachable(poAmount, page);
  await poAmount.fill('1500');
  await reachable(page.getByRole('combobox', { name: 'Who' }), page);
  await reachable(page.getByLabel('Until (that day included)'), page);
  const handOver = page.getByRole('button', { name: 'Hand over' });
  await expect(handOver).toBeDisabled();
  const box = await handOver.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  await reachable(page.getByRole('button', { name: 'Save approval rule' }), page);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});
