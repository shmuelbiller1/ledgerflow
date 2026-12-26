import type { Page } from '@playwright/test';
import { ledger as sampleLedger } from '../support/operationsBook';
import { installSampleWorkspace, P42_SESSION_KEY, P42_USER_ID } from '../support/p42SampleWorkspace';
import { MINIMAL_INVOICE_PDF_BASE64 } from './pdfStub';

/** P4.1 signed-in local workspace: one fictional seeded book, no live service or real account. */
export const P41_USER_ID = P42_USER_ID;
export const P41_SESSION_KEY = P42_SESSION_KEY;

export interface SignedInSampleOptions {
  /** Extra rows for a specific case (e.g. a tampered audit link to open the interrupt overlay). */
  extraRows?: Record<string, Array<Record<string, unknown>>>;
  /** Extra workspace fields for a specific case. */
  workspace?: Record<string, unknown>;
}

type Row = Record<string, unknown> & { id: string };

const secondCustomer = {
  ...(sampleLedger.customers[0] as Row),
  id: 'c2',
  name: 'Dana דנה',
  email: 'dana.duplicate@example.test',
  metadata: {},
};

const asset = {
  id: 'asset-1',
  name: 'Fictional delivery van',
  purchaseDate: '2026-01-15',
  purchasePriceCents: 120000,
  salvageValueCents: 0,
  usefulLifeYears: 5,
  depreciationMethod: 'straight-line',
  accumulatedDepreciationCents: 0,
  status: 'active',
  createdAt: '2026-01-15T00:00:00Z',
  assetAccountId: 'ar',
  expenseAccountId: 'cost',
  accumulatedAccountId: 'cost',
  depreciatedThrough: null,
  location: 'Warehouse',
};

/** The shared seed plus only the local rows the signed-in openers need. */
function signedInExtraRows(options: SignedInSampleOptions): Record<string, Array<Record<string, unknown>>> {
  const extra: Record<string, Array<Record<string, unknown>>> = {
    customers: [secondCustomer],
    assets: [asset],
  };
  for (const [key, rows] of Object.entries(options.extraRows || {})) {
    extra[key] = [...(extra[key] || []), ...rows];
  }
  return extra;
}

export async function installSignedInWorkspace(page: Page, options: SignedInSampleOptions = {}): Promise<void> {
  await installSampleWorkspace(page, {
    extraRows: signedInExtraRows(options),
    workspace: options.workspace,
  });
  await page.route('**/api/v1/workspaces/*/emails/log/**', route => route.fulfill({ json: { events: [] } }));
  await page.route('**/api/v1/documents/**/pdf**', route => route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    body: Buffer.from(MINIMAL_INVOICE_PDF_BASE64, 'base64'),
  }));
  // Report server endpoints fall back to the local calculation when unavailable; an empty 200 body would be read as a report.
  // Registered after the seed helper's catch-all because Playwright checks routes newest first.
  await page.route('**/api/v1/reports/**', route => route.fulfill({ status: 503, json: { error: 'Report server unavailable in local test workspace' } }));
}
