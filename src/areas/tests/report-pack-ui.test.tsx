import './helpers/dom';
import { moneyPattern } from './helpers/currencyExpectations';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, waitFor, within, act } from '@testing-library/react';
import ReportPackDialog from '../components/reporting/reportPack/ReportPackDialog';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useUIStore } from '../stores/useUIStore';
import { computeProfitAndLoss, computeBalanceSheet } from '../server/reports/computeReports';
afterEach(cleanup);
const aging = { current: 12345, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0, total: 12345 };
function setup() {
  setComponentWorkspace();
  const user = useAuthStore.getState().user!;
  useAuthStore.setState({ user: { ...user, getIdToken: async () => 'token' } });
}
function answer(url: string) { return url.includes('profit-and-loss') ? computeProfitAndLoss([], [], undefined, undefined, 'USD') : url.includes('balance-sheet') ? computeBalanceSheet([], [], undefined, undefined, 'USD') : aging; }
test('a refused section keeps choices and blocks print; retry prints only a fully prepared pack', async () => {
  setup(); let refused = true; const calls: string[] = [];
  globalThis.fetch = (async input => { const url = String(input); calls.push(url); return new Response(JSON.stringify(answer(url)), { status: refused && url.includes('/aging') ? 403 : 200 }); }) as typeof fetch;
  const view = render(<ReportPackDialog startDate="2024-01-01" endDate="2024-01-31" onClose={() => {}} />);
  const print = view.getByRole('button', { name: 'Print pack / PDF' }) as HTMLButtonElement;
  assert.ok(print.disabled); fireEvent.click(view.getByRole('button', { name: 'Prepare pack' }));
  await waitFor(() => assert.match(view.getByRole('alert').textContent!, /403/));
  assert.ok(print.disabled); assert.equal(view.queryByRole('region', { name: 'Receivables aging' }), null);
  assert.equal((view.getByRole('checkbox', { name: 'Receivables aging' }) as HTMLInputElement).checked, true);
  refused = false; fireEvent.click(view.getByRole('button', { name: 'Prepare pack' }));
  await waitFor(() => assert.equal(print.disabled, false));
  // H-8: the same day (31 Jan 2024), written the way the reader's date format writes it
  assert.match(view.getByText(/It is not a historical balance/).textContent!, /Jan 31, 2024/);
  const section = view.getByRole('region', { name: 'Receivables aging' });
  assert.match(within(section).getByRole('row', { name: /Total outstanding/ }).textContent!, new RegExp(moneyPattern(12345)));
  assert.ok(calls.every(url => !url.includes('/aging') || !url.includes('2024')));
  fireEvent.click(view.getByRole('checkbox', { name: 'Receivables aging' })); assert.ok(print.disabled);
});
test('C-64: the Israel VAT section refuses to prepare from a capped list instead of printing an understated return (Codex P1 on #1160)', async () => {
  setup();
  useDataNeedsStore.setState({
    loadedWorkspaceId: useAuthStore.getState().currentWorkspaceId,
    loaded: { invoices: true, bills: true, creditNotes: true, vendorCredits: true, accounts: true },
    failed: {},
  });
  useLedgerStore.setState({ truncatedCollections: { invoices: true } });
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(answer(String(input))), { status: 200 })) as typeof fetch;
  const view = render(<ReportPackDialog startDate="2024-01-01" endDate="2024-01-31" onClose={() => {}} />);
  for (const name of ['Profit and loss', 'Balance sheet', 'Receivables aging']) {
    fireEvent.click(view.getByRole('checkbox', { name }));
  }
  fireEvent.click(view.getByRole('checkbox', { name: 'Israel VAT return' }));
  const print = view.getByRole('button', { name: 'Print pack / PDF' }) as HTMLButtonElement;
  const prepare = view.getByRole('button', { name: 'Prepare pack' }) as HTMLButtonElement;
  assert.ok(!prepare.disabled, 'the documents are loaded, so preparing is offered');
  fireEvent.click(prepare);
  await waitFor(() => assert.match(view.getByRole('alert').textContent!, /cannot be prepared.*invoices \(capped\)/));
  assert.ok(print.disabled, 'nothing prints from a capped list');
});

test('changing workspace during token retrieval refuses old requests and closes the pack', async () => {
  setup(); let resolve!: (token: string) => void; let calls = 0, closed = 0;
  useAuthStore.setState({ user: { ...useAuthStore.getState().user!, getIdToken: () => new Promise<string>(r => { resolve = r; }) } });
  globalThis.fetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  const view = render(<ReportPackDialog startDate="2024-01-01" endDate="2024-01-31" onClose={() => { closed++; }} />);
  fireEvent.click(view.getByRole('button', { name: 'Prepare pack' }));
  await act(async () => { useAuthStore.setState({ currentWorkspaceId: 'other' }); resolve('old-token'); });
  assert.equal(calls, 0); assert.ok(closed > 0); assert.equal(view.queryByRole('dialog'), null);
});

test('C-51: the pack dialog reads in Hebrew — section names, buttons and cover from the EN/HE dictionary', () => {
  setup();
  useUIStore.setState({ language: 'he' });
  try {
    const view = render(<ReportPackDialog startDate="2024-01-01" endDate="2024-01-31" onClose={() => {}} />);
    for (const name of ['רווח והפסד', 'מאזן', 'גיול חייבים', 'מאזן בוחן', 'תזרים מזומנים', 'גיול זכאים', 'תקציב מול בפועל', 'מלאי קיים לפי גיל', 'סיכום מס', 'דוח מע״מ']) {
      assert.ok(view.getByRole('checkbox', { name }), `section checkbox: ${name}`);
    }
    assert.ok(view.getByRole('button', { name: 'הכנת ערכת הדוחות' }), 'the prepare button reads in Hebrew');
    assert.ok(view.getByRole('button', { name: 'הדפסה / PDF' }), 'the print button reads in Hebrew');
    assert.ok(view.getByRole('button', { name: 'סגירה' }), 'the close button reads in Hebrew');
  } finally {
    useUIStore.setState({ language: 'en' });
    cleanup();
  }
});
