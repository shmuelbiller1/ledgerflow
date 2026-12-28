/** My pages in a test: five shops as Location values, the reports server as a stub, and everything put back after each test. */
import './dom';
import { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup } from '@testing-library/react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { checkRecipe, ownPagesKey, withRecipe, type PageRecipe } from '../../lib/ownPages';
import { setComponentWorkspace } from './componentFixtures';
import { FIVE_SHOPS } from './fiveShops';

const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
afterEach(() => {
  cleanup(); globalThis.fetch = realFetch; localStorage.clear(); window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.getState().setDimensionNodes([]);
  useLedgerStore.getState().setAccounts([]);
  useLedgerStore.getState().setVendors([]);
  useDataNeedsStore.setState({ asked: [], loaded: {}, loadedWorkspaceId: null, failed: {}, trouble: {} });
});

export const SHOP_CHOICE = { id: 'shop', name: 'Shop', value: 'alder', sets: 'label', label: 'location' } as const;

export function shopRecipe(over: Partial<PageRecipe> = {}): PageRecipe {
  const checked = checkRecipe({
    version: 3, id: 'page-shops', name: 'My shops', layer: 'person',
    choices: [SHOP_CHOICE],
    bricks: [{ id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['shop'] }],
    ...over,
  });
  assert.ok(checked, 'the test recipe passes the recipe checks');
  return checked;
}

export function setUp(presave?: PageRecipe): void {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.getState().setDimensionNodes(FIVE_SHOPS.map(shop => ({
    id: shop.id, dimensionId: 'location', description: shop.name, status: 'active',
  })) as never);
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } as never] });
  if (presave) {
    const result = withRecipe(null, presave);
    assert.ok(!('problem' in result));
    localStorage.setItem(ownPagesKey('test-user', 'component-workspace'), result.text);
  }
}

export function reportAnswer(reportId: string, params: URLSearchParams, amount?: number) {
  const baseCurrency = 'USD';
  const scope = { workspaceId: 'component-workspace', baseCurrency, timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' };
  if (reportId === 'general-ledger') {
    return {
      reportId, title: 'General Ledger', category: 'ledger', generatedAt: '2026-12-27T00:00:00Z', scope,
      columns: [
        { id: 'date', header: 'Date', kind: 'date' }, { id: 'account', header: 'Account', kind: 'text' },
        { id: 'description', header: 'Description', kind: 'text' }, { id: 'reference', header: 'Reference', kind: 'text' },
        { id: 'debitCents', header: 'Debit', kind: 'money_cents' }, { id: 'creditCents', header: 'Credit', kind: 'money_cents' },
        { id: 'runningBalanceCents', header: 'Balance', kind: 'money_cents' },
      ],
      rows: [{ id: 'gl:entry:shop-electricity:tx-1:0', depth: 1, cells: {
        date: '2026-01-12', account: '5100 — Electricity', description: 'Electricity Alder January', reference: 'FH-1',
        debitCents: 111100, creditCents: 0, runningBalanceCents: 111100,
      } }],
      totals: { date: '', account: 'Total Period Activity', description: '', reference: '', debitCents: 111100, creditCents: 0, runningBalanceCents: null },
      emptyMessage: 'No entries', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
    };
  }
  const value = amount ?? 111100;
  return {
    reportId, title: 'Profit and Loss', category: 'financial_statement', generatedAt: '2026-12-27T00:00:00Z', scope,
    columns: [
      { id: 'code', header: 'Code', kind: 'text' }, { id: 'account', header: 'Account', kind: 'text' },
      { id: 'section', header: 'Section', kind: 'text' }, { id: 'amountCents', header: 'Amount', kind: 'money_cents' },
    ],
    rows: [{ id: 'acc:shop-electricity', depth: 1, cells: {
      code: '5100', account: 'Electricity', section: 'Operating Expenses', amountCents: value,
    }, drilldown: { kind: 'account', targetId: 'shop-electricity', ...(params.get('startDate') ? { startDate: params.get('startDate')! } : {}), ...(params.get('endDate') ? { endDate: params.get('endDate')! } : {}) } }],
    totals: { code: '', account: 'Net Income', section: 'Summary', amountCents: value },
    emptyMessage: 'Nothing found', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
  };
}

export interface Asked { url: string; reportId: string; params: URLSearchParams }
export function stubReports(options: { refuseGL?: boolean; nextAmount?: () => number } = {}): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    const reportId = url.pathname.split('/').pop() || '';
    asked.push({ url: url.pathname + url.search, reportId, params: url.searchParams });
    if (!url.pathname.startsWith('/api/v1/reports/registry/')) {
      return new Response(JSON.stringify({ message: 'Not a report request' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    if (reportId === 'general-ledger' && options.refuseGL) {
      return new Response(JSON.stringify({ message: 'You do not have permission to open entries.' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    let amount: number | undefined;
    if (reportId === 'profit-and-loss') {
      const labels = url.searchParams.get('labels') || '';
      const lastYear = (url.searchParams.get('startDate') || '').startsWith('2025');
      if (lastYear) amount = 555500;
      else if (options.nextAmount) amount = options.nextAmount();
      else if (labels === 'location=birch') amount = 222200;
      else if (labels === 'location=cedar') amount = 333300;
      else if (labels === 'location=alder') amount = 111100;
      else amount = 999900;
    }
    return new Response(JSON.stringify(reportAnswer(reportId, url.searchParams, amount)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}
