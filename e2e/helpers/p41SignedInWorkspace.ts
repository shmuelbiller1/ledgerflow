import type { Page } from '@playwright/test';
import { workspaceId } from '../support/comparisonReportFixture';
import { ledger as sampleLedger, workspace as sampleWorkspace } from '../support/operationsBook';
import { POLICY_VERSION } from '../../src/lib/legal/policy';
import { MINIMAL_INVOICE_PDF_BASE64 } from './pdfStub';

/** P4.1 signed-in local workspace: one fictional seeded book, no live service or real account. */
export const P41_USER_ID = '11111111-1111-4111-8111-111111111111';
export const P41_SESSION_KEY = 'sb-ledgerflow-unconfigured-auth-token';

export interface SignedInSampleOptions {
  /** Extra rows for a specific case (e.g. a tampered audit link to open the interrupt overlay). */
  extraRows?: Record<string, Array<Record<string, unknown>>>;
  /** Extra workspace fields for a specific case. */
  workspace?: Record<string, unknown>;
}

type Row = Record<string, unknown> & { id: string };

const common = { workspaceId, uid: P41_USER_ID };

const secondCustomer = {
  ...(sampleLedger.customers[0] as Row),
  id: 'c2',
  name: 'Dana דנה',
  email: 'dana.duplicate@example.test',
  metadata: {},
};

const asset = {
  ...common,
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

const bankLine = {
  ...common,
  id: 'bl-1',
  accountId: 'bank',
  date: '2026-02-20',
  description: 'Fictional vendor payment',
  amountCents: -4500,
  currency: 'USD',
  status: 'pending',
};

/** Start from the shared operationsBook seed and add only the local rows the signed-in openers need. */
export function p41SignedInTables(options: SignedInSampleOptions = {}): Record<string, Row[]> {
  const tables: Record<string, Row[]> = {};
  for (const [key, value] of Object.entries(sampleLedger)) {
    tables[key] = (value as Row[]).map(row => ({
      ...row,
      workspaceId: row.workspaceId ?? workspaceId,
      uid: row.uid ?? P41_USER_ID,
    }));
  }
  // The app's chart-of-accounts REST table is chartAccounts; operationsBook names the same rows accounts.
  tables.chartAccounts = [...(tables.accounts || [])];
  tables.customers = [...(tables.customers || []), secondCustomer as Row];
  tables.inventory = (tables.inventory || []).map(row => (row.id === 'part' ? { ...row, category: 'Parts' } : row));
  tables.assets = [asset as Row];
  tables.bankLines = [bankLine as Row];
  for (const [key, rows] of Object.entries(options.extraRows || {})) {
    tables[key] = [...(tables[key] || []), ...(rows as Row[])];
  }
  return tables;
}

export async function installSignedInWorkspace(page: Page, options: SignedInSampleOptions = {}): Promise<void> {
  const tables = p41SignedInTables(options);
  const workspace = {
    ...sampleWorkspace,
    ...options.workspace,
    id: workspaceId,
    uid: P41_USER_ID,
    members: [P41_USER_ID],
    roles: { [P41_USER_ID]: 'owner' },
    goodsLeaveWith: options.workspace?.goodsLeaveWith ?? 'delivery',
    payrollPosting: options.workspace?.payrollPosting ?? false,
  };

  await page.route('**/rest/v1/**', async route => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/rest/v1/')[1]?.split('/')[0] ?? '';
    const updated_at = '2026-02-28T12:00:00Z';
    if (table === 'workspaces') {
      return route.fulfill({ json: [{ id: workspace.id, data: workspace, updated_at }] });
    }
    const rows = (tables[table] || [])
      .filter(row => row.workspaceId === workspaceId)
      .map(row => ({ id: row.id, data: row, updated_at }));
    return route.fulfill({ json: rows });
  });
  await page.route('**/api/v1/workspaces/*/emails/log/**', route => route.fulfill({ json: { events: [] } }));
  await page.route('**/api/v1/documents/**/pdf**', route => route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    body: Buffer.from(MINIMAL_INVOICE_PDF_BASE64, 'base64'),
  }));
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
  // Report server endpoints fall back to the local calculation when unavailable; an empty 200 body would be read as a report.
  // Registered after the catch-all because Playwright checks routes newest first.
  await page.route('**/api/v1/reports/**', route => route.fulfill({ status: 503, json: { error: 'Report server unavailable in local test workspace' } }));
  await page.addInitScript(([key, userId, wsId, policyVersion]) => {
    const now = Math.floor(Date.now() / 1000);
    localStorage.setItem('isGuest', 'false');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'essential');
    localStorage.setItem('ledgerflow_current_workspace', wsId);
    localStorage.setItem('lf_theme', 'light');
    localStorage.setItem('lf_language', 'en');
    localStorage.setItem(key, JSON.stringify({
      access_token: 'browser-test-access-token',
      token_type: 'bearer',
      refresh_token: 'browser-test-refresh-token',
      expires_in: 360000,
      expires_at: now + 360000,
      user: {
        id: userId,
        aud: 'authenticated',
        email: 'owner@example.test',
        role: 'authenticated',
        created_at: '2026-01-01T00:00:00Z',
        user_metadata: {
          email_verified: true,
          policyAcceptance: { version: policyVersion, acceptedAt: '2026-12-20T00:00:00Z', via: 'signup' },
        },
      },
    }));
  }, [P41_SESSION_KEY, P41_USER_ID, workspaceId, POLICY_VERSION] as const);
  await page.emulateMedia({ reducedMotion: 'reduce' });
}
