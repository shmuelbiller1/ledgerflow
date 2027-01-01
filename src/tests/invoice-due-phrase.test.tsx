/**
 * Step 20: the invoice list due-date phrase. An overdue invoice says "10 days overdue" in red
 * (not "-10 T-Days Left"); a future date says "Due in 10 days"; plurals are right, and the
 * English, Spanish and Hebrew rows carry no untranslated placeholder.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { buildInvoiceColumns, invoiceDuePhrase } from '../components/sales/salesColumns';
import { registerAreaText } from '../locales/table';
import esSales from '../locales/es/sales.json' with { type: 'json' };
import heSales from '../locales/he/sales.json' with { type: 'json' };
import type { Invoice } from '../types';
import { TEST_CURRENCY } from './helpers/testCurrency';

afterEach(() => cleanup());

const today = new Date(2026, 10, 15, 12, 0, 0);

test('step 20: due-date phrase says overdue in plain words and due in for a future date', () => {
  assert.deepEqual(invoiceDuePhrase('2026-11-05', today), { overdue: true, text: '10 days overdue' });
  assert.deepEqual(invoiceDuePhrase('2026-11-14', today), { overdue: true, text: '1 day overdue' });
  assert.deepEqual(invoiceDuePhrase('2026-11-15', today), { overdue: false, text: 'Due today' });
  assert.deepEqual(invoiceDuePhrase('2026-11-16', today), { overdue: false, text: 'Due in 1 day' });
  assert.deepEqual(invoiceDuePhrase('2026-11-25', today), { overdue: false, text: 'Due in 10 days' });
});

test('step 20: the invoice list shows the phrase in red when overdue and never T-Days Left', () => {
  const columns = buildInvoiceColumns({
    salesText: (_k, fb) => fb,
    canEditContacts: false,
    payments: [],
    currentWorkspaceId: 'ws-1',
    homeCurrency: TEST_CURRENCY,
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
  const dueCol = columns.find(c => 'accessorKey' in c && c.accessorKey === 'dueDate')!;
  assert.ok(dueCol && typeof dueCol.cell === 'function');
  const Cell = dueCol.cell as (ctx: { row: { original: Invoice } }) => React.ReactNode;
  const day = (offset: number) => {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const invoice = (dueDate: string) => ({
    id: 'inv-1', uid: 'u1', workspaceId: 'ws-1', number: 'INV-100', customerId: 'c1', customerName: 'Buyer',
    date: day(-20), dueDate, status: 'pending', currency: TEST_CURRENCY, amountCents: 1000,
  }) as Invoice;

  const late = render(<>{Cell({ row: { original: invoice(day(-10)) } })}</>);
  assert.match(late.container.textContent || '', /10 days overdue/);
  assert.ok(late.container.querySelector('.text-\\[var\\(--neg\\)\\]'), 'an overdue phrase is shown in red');
  assert.doesNotMatch(late.container.textContent || '', /T-Days|-10/);
  late.unmount();

  const soon = render(<>{Cell({ row: { original: invoice(day(10)) } })}</>);
  assert.match(soon.container.textContent || '', /Due in 10 days/);
  assert.equal(soon.container.querySelector('.text-\\[var\\(--neg\\)\\]'), null, 'a future date is not red');
  soon.unmount();

  const todayCell = render(<>{Cell({ row: { original: invoice(day(0)) } })}</>);
  assert.match(todayCell.container.textContent || '', /Due today/);
  assert.doesNotMatch(todayCell.container.textContent || '', /0 days|\\b0\\b/);
  assert.equal(todayCell.container.querySelector('.text-\\[var\\(--neg\\)\\]'), null, 'today is not red');
});

test('step 20: the phrase is translated in Spanish and Hebrew with correct plurals', () => {
  registerAreaText('es', 'sales', esSales);
  registerAreaText('he', 'sales', heSales);
  const cases: Array<[string, 'es' | 'he', string]> = [
    ['2026-11-05', 'es', 'Vencida hace 10 días'],
    ['2026-11-14', 'es', 'Vencida hace 1 día'],
    ['2026-11-15', 'es', 'Vence hoy'],
    ['2026-11-16', 'es', 'Vence en 1 día'],
    ['2026-11-25', 'es', 'Vence en 10 días'],
    ['2026-11-05', 'he', 'באיחור 10 ימים'],
    ['2026-11-14', 'he', 'באיחור יום אחד'],
    ['2026-11-15', 'he', 'לתשלום היום'],
    ['2026-11-16', 'he', 'לתשלום בעוד יום אחד'],
    ['2026-11-25', 'he', 'לתשלום בעוד 10 ימים'],
  ];
  for (const [dueDate, language, expected] of cases) {
    const phrase = invoiceDuePhrase(dueDate, today, language);
    assert.equal(phrase?.text, expected, `${language} ${dueDate}`);
    assert.ok(!phrase?.text.includes('{'), 'no unfilled placeholder');
    assert.ok(!phrase?.text.includes('T-Days'), 'no untranslated placeholder');
  }
});
