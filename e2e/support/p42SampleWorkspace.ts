import type { Page } from '@playwright/test';
import { workspaceId } from './comparisonReportFixture';
import { ledger as sampleLedger, workspace as sampleWorkspace } from './operationsBook';
import { POLICY_VERSION } from '../../src/lib/legal/policy';

/** P4.2 local seeded sample workspace: fictional sample data only, no live service or real account. */
export const P42_USER_ID = '11111111-1111-4111-8111-111111111111';
export const P42_SESSION_KEY = 'sb-ledgerflow-unconfigured-auth-token';

type Row = Record<string, unknown> & { id: string };

export interface SampleWorkspaceOptions {
  /** Extra local rows added after the shared seed. */
  extraRows?: Record<string, Array<Record<string, unknown>>>;
  /** Workspace fields that override the shared seed for one case. */
  workspace?: Record<string, unknown>;
}

const common = { workspaceId, uid: P42_USER_ID };

export function p42SampleTables(options: SampleWorkspaceOptions = {}): Record<string, Row[]> {
  const tables: Record<string, Row[]> = {};
  for (const [key, value] of Object.entries(sampleLedger)) {
    tables[key] = (value as Row[]).map(row => ({
      ...row,
      workspaceId: row.workspaceId ?? workspaceId,
      uid: row.uid ?? P42_USER_ID,
    }));
  }
  tables.chartAccounts = [...(tables.accounts || [])];
  tables.inventory = (tables.inventory || []).map(row => (row.id === 'part' ? { ...row, category: 'Parts' } : row));
  tables.bankLines = [
    { ...common, id: 'bl-1', accountId: 'bank', date: '2026-02-20', description: 'Fictional vendor payment', amountCents: -4500, currency: 'USD', status: 'pending' },
  ];
  for (const [key, rows] of Object.entries(options.extraRows || {})) {
    tables[key] = [
      ...(tables[key] || []),
      ...(rows as Row[]).map(row => ({
        ...row,
        workspaceId: row.workspaceId ?? workspaceId,
        uid: row.uid ?? P42_USER_ID,
      })),
    ];
  }
  return tables;
}

export interface SampleWorkspaceHandle {
  tables: Record<string, Row[]>;
  /** Adds a saved row to the REST fixture so a later reload/poll keeps it, as a real database would. */
  addRow(table: string, row: Record<string, unknown>): void;
}

export async function installSampleWorkspace(page: Page, options: SampleWorkspaceOptions = {}): Promise<SampleWorkspaceHandle> {
  const tables = p42SampleTables(options);
  const addRow = (table: string, row: Record<string, unknown>) => {
    const id = String(row.id || `${table}-${Date.now()}`);
    const full = { workspaceId, uid: P42_USER_ID, ...row, id } as Row;
    const rows = tables[table] || (tables[table] = []);
    const index = rows.findIndex(existing => existing.id === id);
    if (index >= 0) rows[index] = full;
    else rows.push(full);
  };
  const workspace = {
    ...sampleWorkspace,
    id: workspaceId,
    uid: P42_USER_ID,
    members: [P42_USER_ID],
    roles: { [P42_USER_ID]: 'owner' },
    goodsLeaveWith: 'delivery',
    payrollPosting: false,
    ...options.workspace,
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
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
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
  }, [P42_SESSION_KEY, P42_USER_ID, workspaceId, POLICY_VERSION] as const);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return { tables, addRow };
}
