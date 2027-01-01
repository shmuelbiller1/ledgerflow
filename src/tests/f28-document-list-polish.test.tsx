import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Sales from '../components/sales/Sales';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { registerAreaText, setChosenLanguage } from '../locales/table';
import { stateWord } from '../lib/stateWord';
import { billListExport, invoiceListExport, listExportTable } from '../lib/listCsvExports';
import heStates from '../locales/he/states.json' with { type: 'json' };
import esStates from '../locales/es/states.json' with { type: 'json' };
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { makeBill, makeInvoice } from './fixtures';
import { getSupabase } from '../lib/db/client';

registerAreaText('he', 'states', heStates);
registerAreaText('es', 'states', esStates);

afterEach(async () => {
  cleanup();
  setChosenLanguage('en');
  await getSupabase().auth.dispose();
});

test('F28: status codes read as translated labels in lists, CSV and all three locales', () => {
  assert.equal(stateWord('partially_paid'), 'partially paid');
  setChosenLanguage('he');
  assert.equal(stateWord('partially_paid'), heStates.partially_paid);
  setChosenLanguage('es');
  assert.equal(stateWord('partially_paid'), esStates.partially_paid);
  assert.equal(stateWord('half_way'), 'half way', 'unknown codes keep spaces, never an underscore');

  const invoice = makeInvoice({ number: 'INV-1', status: 'partially_paid' });
  setChosenLanguage('he');
  const invoiceRow = listExportTable(invoiceListExport('USD'), [invoice]).rows[0];
  assert.equal(invoiceRow[4], heStates.partially_paid);
  setChosenLanguage('es');
  const billRow = listExportTable(billListExport('USD'), [makeBill({ number: 'B-1', status: 'partially_paid' })]).rows[0];
  assert.equal(billRow[4], esStates.partially_paid);
});

test('F28: the invoice list shows a real status word and one responsive actions menu with every old action', async () => {
  useUIStore.setState({ language: 'en', listSortRequest: null });
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  stubFetch(404);
  const invoice = makeInvoice({
    id: 'inv-f28', uid: 'u1', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Acme',
    number: '1001', amountCents: 10000, amountPaidCents: 4000, date: '2026-01-01', dueDate: '2999-01-01',
    status: 'partially_paid', currency: 'USD',
  });
  useLedgerStore.setState({ invoices: [invoice], customers: [], payments: [], accounts: [] });
  render(<Sales />);
  assert.ok(screen.getByText('partially paid'));
  assert.doesNotMatch(document.body.textContent || '', /PARTIALLY_PAID|partially_paid/i);
  const trigger = screen.getByRole('button', { name: 'More actions for invoice 1001' });
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
  assert.equal(screen.queryByRole('menuitem'), null, 'the menu is closed until asked for');
  fireEvent.click(trigger);
  assert.ok(screen.getByRole('menu', { name: 'More actions for invoice 1001' }));
  for (const name of [
    'Edit invoice 1001',
    'Receive payment for invoice 1001',
    'Spread invoice 1001 over months',
    'Email the invoice',
    'Preview PDF',
    'Download PDF for invoice 1001',
    'Duplicate as a new draft',
    'Void invoice',
  ]) {
    assert.ok(screen.getByRole('menuitem', { name }), `${name} stays reachable`);
  }
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit invoice 1001' }));
  assert.equal(screen.queryByRole('menu'), null, 'choosing an action closes the menu');
  assert.ok(await screen.findByRole('dialog'));
});

test('F28: the shared line editor gives the amount room and the page opts into the device safe area', () => {
  const editor = readFileSync(new URL('../components/common/DocumentLineEditor.tsx', import.meta.url), 'utf8');
  assert.match(editor, /invoice \? 'col-span-12 md:col-span-3'/);
  assert.match(editor, /col-span-10 md:col-span-2 min-w-0[\s\S]*overflow-hidden/);
  assert.doesNotMatch(editor, /col-span-10 md:col-span-1 space-y-1/);
  assert.match(editor, /tabular-nums whitespace-normal break-all/, 'long line totals wrap instead of losing digits');
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);
  const nav = readFileSync(new URL('../components/layout/BottomNav.tsx', import.meta.url), 'utf8');
  assert.match(nav, /pb-\[env\(safe-area-inset-bottom\)\]/);
});
