import { expect, test, type Page } from '@playwright/test';
import { clickVisible, goTo, signedInOverlay, signedInOverlayTests } from './helpers/p41OverlayMatrix';

const openEstimates = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('button', { name: 'Estimates', exact: true }), 'estimates tab');
  await expect(page.getByRole('button', { name: /Take a deposit for estimate/ })).toBeVisible({ timeout: 15_000 });
};

const openEstimateDeposit = async (page: Page) => {
  await openEstimates(page);
  await clickVisible(page.getByRole('button', { name: /Take a deposit for estimate/ }), 'take deposit');
};

const openOrderDelivery = async (page: Page) => {
  await openEstimates(page);
  await clickVisible(page.getByRole('button', { name: /Deliver order/ }), 'deliver order');
};

const openOrderInvoice = async (page: Page) => {
  await openEstimates(page);
  await clickVisible(page.getByRole('button', { name: /Invoice order/ }), 'invoice order');
};

const openCustomerRecord = async (page: Page) => {
  await page.evaluate(async () => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().openRecord({ type: 'customer', id: 'c' });
  });
};

const openPartyModal = async (page: Page) => {
  await openCustomerRecord(page);
  await expect(page.getByRole('button', { name: /^Edit customer$/ })).toBeVisible({ timeout: 20_000 });
  await clickVisible(page.getByRole('button', { name: /^Edit customer$/ }), 'edit customer');
};

const openMergeParty = async (page: Page) => {
  await openCustomerRecord(page);
  await expect(page.getByRole('button', { name: 'Merge a duplicate', exact: true })).toBeVisible({ timeout: 20_000 });
  await clickVisible(page.getByRole('button', { name: 'Merge a duplicate', exact: true }), 'merge duplicate');
};

const openReceiptInbox = async (page: Page) => {
  await goTo(page, 'purchases');
  await clickVisible(page.getByRole('button', { name: 'Record Bill', exact: true }), 'record bill');
  await expect(page.getByRole('button', { name: 'Receipt inbox', exact: true })).toBeVisible({ timeout: 20_000 });
  await clickVisible(page.getByRole('button', { name: 'Receipt inbox', exact: true }), 'receipt inbox');
};

/** P4.1 (OPEN-460) signed-in seeded local workspace: estimate orders, parties and receipt inbox. */
test.describe('P4.1 overlay contrast: signed-in orders and parties', () => {
  signedInOverlayTests([
    signedInOverlay('estimate deposit dialog', 'estimate-deposit-dialog', 'EstimateDepositDialog', openEstimateDeposit),
    signedInOverlay('order delivery dialog', 'order-delivery-dialog', 'OrderDeliveryDialog', openOrderDelivery),
    signedInOverlay('order invoice dialog', 'order-invoice-dialog', 'OrderInvoiceDialog', openOrderInvoice),
    signedInOverlay('party modal', 'party-modal', 'PartyModal', openPartyModal),
    signedInOverlay('merge party dialog', 'merge-party-dialog', 'MergePartyDialog', openMergeParty),
    signedInOverlay('receipt email inbox modal', 'receipt-email-inbox-modal', 'ReceiptEmailInboxModal', openReceiptInbox),
  ]);
});
