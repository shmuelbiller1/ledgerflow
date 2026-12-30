/**
 * Reviewer f28 P3 #9 and #11: status labels never show an underscore (even when the status arrives
 * as PARTIALLY_PAID), and an invoice due today says "Due today" in en/he/es instead of "0 T-Days Left".
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { buildInvoiceColumns, type SalesTextFn } from '../components/sales/salesColumns';
import { getLocalDateISO } from '../lib/utils';
import type { Invoice } from '../types';
import en from '../locales/en/screen-strings.json';
import he from '../locales/he/screen-strings.json';
import es from '../locales/es/screen-strings.json';

afterEach(() => cleanup());

const textFor = (table: Record<string, string>): SalesTextFn => (key, fallback) => table[`sales.${key}`] ?? fallback;

function cellText(invoice: Invoice, table: Record<string, string>, columnKey: 'status' | 'dueDate') {
  const columns = buildInvoiceColumns({
    salesText: textFor(table),
    canEditContacts: true,
    payments: [],
    currentWorkspaceId: 'ws-1',
    homeCurrency: 'USD',
    canDecideApproval: false,
    openRecord: () => {},
    invoiceOpenerId: id => `inv-${id}`,
    updateEntity: async () => {},
    onEditInvoice: () => {},
    onDuplicateInvoice: () => {},
    onOpenPayment: () => {},
    onSpreadInvoice: () => {},
    onReverseWriteOff: () => {},
    onWriteOffInvoice: () => {},
    onEmailInvoice: () => {},
    onPreviewPdf: () => {},
    onDecideApproval: () => {},
    onVoidInvoice: async () => {},
  });
  const column = columns.find(c => 'accessorKey' in c && c.accessorKey === columnKey)!;
  assert.ok(column && typeof column.cell === 'function');
  const Cell = column.cell as (ctx: { row: { original: Invoice } }) => React.ReactNode;
  return render(<>{Cell({ row: { original: invoice } })}</>).container.textContent || '';
}

const baseInvoice = {
  id: 'inv-1', uid: 'u1', workspaceId: 'ws-1', number: 'INV-1',
  customerId: 'c1', customerName: 'Buyer', currency: 'USD',
  amountCents: 1000, date: '2026-01-01', dueDate: '2026-01-31',
} as Invoice;

test('a PARTIALLY_PAID status shows the translated label with no underscore in en/he/es', () => {
  for (const [table, expected] of [[en, 'partially paid'], [he, 'שולם חלקית'], [es, 'pagado parcialmente']] as const) {
    const text = cellText({ ...baseInvoice, status: 'PARTIALLY_PAID' as Invoice['status'] }, table, 'status');
    assert.match(text, new RegExp(expected), text);
    assert.equal(text.includes('_'), false, `no underscore in "${text}"`);
  }
});

test('an invoice due today says Due today in en/he/es, not 0 T-Days Left', () => {
  for (const [table, expected] of [[en, 'Due today'], [he, 'לתשלום היום'], [es, 'Vence hoy']] as const) {
    const text = cellText({ ...baseInvoice, status: 'pending', dueDate: getLocalDateISO() }, table, 'dueDate');
    assert.match(text, new RegExp(expected), text);
    assert.equal(text.includes('0 T-Days'), false, text);
  }
});
