/**
 * The invoice dialog (H-01): what it saves is what the customer is billed. Lines, tax on top or
 * included, the total and the tax are saved explicitly (taxVersion 2); editing keeps the number
 * and the saved memo; nothing is saved without a customer.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceModal from '../components/sales/InvoiceModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Invoice, Workspace } from '../types';
import { makeChartAccount, makeCustomer } from './fixtures';

const customers = [makeCustomer({ id: 'c1', name: 'Acme Ltd' })];
const accounts = [makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })];

function setup(initialInvoice?: Partial<Invoice>) {
  const saved: Partial<Invoice>[] = [];
  render(<InvoiceModal isOpen onClose={() => {}} onSave={inv => { saved.push(inv); }} customers={customers} accounts={accounts} initialInvoice={initialInvoice} />);
  return saved;
}
let numberRequests = 0;
const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('Invoice dialog', () => {
  beforeEach(() => {
    stubFetchWithBodies(404, {});
    const fallback = globalThis.fetch;
    numberRequests = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/next-number')) {
        numberRequests += 1;
        return Response.json({ number: `INV-${99 + numberRequests}` });
      }
      return fallback(input, init);
    }) as typeof fetch;
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({
      inventory: [],
      taxRates: [{ id: 'gst', uid: 'u', workspaceId: 'w1', name: 'GST', rate: 10, type: 'Sales', createdAt: '2026-01-01' }],
    });
  });
  // the Files panel (K-07) opens the database client: close it so the test process ends
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('Paid is not an invoice editor status; payment status is changed through receiving payment', () => {
    setup();
    const status = screen.getByLabelText('Status') as HTMLSelectElement;
    assert.equal(Array.from(status.options).some(option => option.value === 'paid' && !option.disabled), false);
    assert.match(screen.getByText('Record a payment to mark this invoice paid.').textContent || '', /Record a payment/);

    cleanup();
    setup({ id: 'paid-inv', number: 'INV-PAID', customerId: 'c1', status: 'paid', amountCents: 1000 });
    const paidStatus = screen.getByLabelText('Status') as HTMLSelectElement;
    assert.equal(paidStatus.disabled, true, 'a payment-derived status is not editable');
    assert.equal(Array.from(paidStatus.options).find(option => option.value === 'paid')?.disabled, true);
  });

  test('editing a partially paid invoice keeps its payment-managed status and saves', async () => {
    const saved = setup({
      id: 'part-pay', number: 'INV-PP', customerId: 'c1', customerName: 'Acme Ltd', status: 'partially_paid',
      amountCents: 1000, lineSumCents: 1000, amountPaidCents: 400, currency: 'USD', date: '2026-01-01', dueDate: '2026-01-31',
      items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'rev' }],
    } as Partial<Invoice>);
    type(input('Item / Description'), 'Design revised');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal('status' in saved[0], false, 'an untouched payment-managed status is not sent in the update');
    assert.equal(saved[0].amountCents, 1000, 'the full record keeps its total');
    assert.equal('amountPaidCents' in saved[0], false, 'the money already applied is not sent in the update');
    assert.equal(saved[0].items?.[0].description, 'Design revised');
    assert.equal((screen.getByLabelText('Status') as HTMLSelectElement).disabled, true, 'partially paid status is payment-managed');
  });

  test('an edit that changes nothing sends the full record without its status or paid amount', async () => {
    const saved = setup({
      id: 'part-pay-noop', number: 'INV-PPN', customerId: 'c1', customerName: 'Acme Ltd', status: 'partially_paid',
      amountCents: 1000, lineSumCents: 1000, amountPaidCents: 400, currency: 'USD', date: '2026-01-01', dueDate: '2026-01-31',
      items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'rev' }],
    } as Partial<Invoice>);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].id, 'part-pay-noop');
    assert.equal(saved[0].amountCents, 1000, 'the full record keeps its total');
    assert.equal(saved[0].dueDate, '2026-01-31', 'the full record keeps its due date');
    assert.equal('status' in saved[0], false, 'the untouched status is not sent');
    assert.equal('amountPaidCents' in saved[0], false, 'the money already applied is not sent');
  });

  test('an unpaid draft edit saves the full record and does not send its untouched status', async () => {
    const saved = setup({
      id: 'draft-1', number: 'INV-D', customerId: 'c1', customerName: 'Acme Ltd', status: 'draft',
      amountCents: 1000, lineSumCents: 1000, currency: 'USD', date: '2026-01-01', dueDate: '2026-01-31',
      items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'rev' }],
    } as Partial<Invoice>);
    type(input('Due Date'), '2026-02-28');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].id, 'draft-1');
    assert.equal(saved[0].dueDate, '2026-02-28');
    assert.equal(saved[0].amountCents, 1000, 'the full record keeps its total');
    assert.equal('status' in saved[0], false, 'the untouched status is not sent');
  });

  test('a zero-quantity invoice line is refused with a plain reason and is not saved', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Free line');
    type(input('Qty'), '0');
    type(input(/^Rate/), '10');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 0);
    assert.match(document.getElementById('inv-item-qty-0-error')?.textContent || '', /Each invoice line needs a quantity greater than zero, because a line with quantity 0 adds 0\.00 to the invoice/);
  });

  test('a negative invoice quantity is refused and points to a credit note', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Returned service');
    type(input('Qty'), '-1');
    type(input(/^Rate/), '10');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 0);
    assert.match(document.getElementById('inv-item-qty-0-error')?.textContent || '', /An invoice line cannot have a negative quantity\. A negative quantity goes to a credit note; enter a quantity greater than zero on this invoice\./);
  });

  test('editing a saved line to quantity 0 is refused and does not save', async () => {
    const saved = setup({
      id: 'inv-edit', number: 'INV-EDIT', customerId: 'c1', customerName: 'Acme Ltd', status: 'draft', date: '2026-01-01', dueDate: '2026-01-31',
      items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'rev' }],
    });
    type(input('Qty'), '0');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 0);
    assert.match(document.getElementById('inv-item-qty-0-error')?.textContent || '', /quantity greater than zero/);
  });

  test('removing a zero line saves, and adding it back with quantity 0 is refused', async () => {
    const first = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Work');
    type(input(/^Rate/), '10');
    fireEvent.click(screen.getByText('Add Item'));
    type(screen.getAllByLabelText('Item / Description')[1], 'Removed line');
    type(screen.getAllByLabelText('Qty')[1], '0');
    type(screen.getAllByLabelText(/^Rate/)[1], '10');
    fireEvent.click(screen.getByLabelText('Remove line 2'));
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(first.length, 1));
    assert.deepEqual(first[0].items?.map(line => [line.description, line.quantity]), [['Work', 1]]);
    cleanup();
    const second = setup(first[0]);
    fireEvent.click(screen.getByText('Add Item'));
    type(screen.getAllByLabelText('Item / Description')[1], 'Restored line');
    type(screen.getAllByLabelText('Qty')[1], '0');
    type(screen.getAllByLabelText(/^Rate/)[1], '10');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(second.length, 0);
    assert.match(document.getElementById('inv-item-qty-1-error')?.textContent || '', /quantity greater than zero/);
  });

  test('an invoice with every line removed saves as a draft, and posting it is refused', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    fireEvent.click(screen.getByLabelText('Remove line 1'));
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.deepEqual(saved[0].items, []);
    cleanup();
    const posted = setup();
    type(input('Customer'), 'Acme Ltd');
    fireEvent.click(screen.getByLabelText('Remove line 1'));
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    assert.equal(posted.length, 0);
    assert.match(document.getElementById('inv-items-error')?.textContent || '', /Add at least one line with a description or an amount before posting this invoice/);
  });

  test('a half quantity and quantity 1 at price 0 are allowed on a draft', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Free sample');
    type(input(/^Rate/), '0');
    fireEvent.click(screen.getByText('Add Item'));
    type(screen.getAllByLabelText('Item / Description')[1], 'Half hour');
    type(screen.getAllByLabelText('Qty')[1], '0.5');
    type(screen.getAllByLabelText(/^Rate/)[1], '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.deepEqual(saved[0].items?.map(line => [line.description, line.quantity, line.rateCents]), [['Free sample', 1, 0], ['Half hour', 0.5, 10000]]);
  });

  test('an old invoice keeps its old zero line on an unrelated edit, and posting it refuses that line', async () => {
    const oldInvoice = {
      id: 'old-zero', number: 'INV-OLD-ZERO', customerId: 'c1', customerName: 'Acme Ltd', status: 'draft',
      amountCents: 0, lineSumCents: 0, currency: 'USD', date: '2026-01-01', dueDate: '2026-01-31',
      items: [{ id: 'l1', description: 'Import row', quantity: 0, rateCents: 0, amountCents: 0, accountId: 'rev' }],
    } as Partial<Invoice>;
    const saved = setup(oldInvoice);
    type(input('Due Date'), '2026-02-28');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].items?.[0].quantity, 0);
    cleanup();
    const posted = setup(oldInvoice);
    type(input('Due Date'), '2026-02-28');
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    assert.equal(posted.length, 0);
    assert.match(document.getElementById('inv-item-qty-0-error')?.textContent || '', /quantity greater than zero/);
  });

  test('an empty draft is allowed, and posting it needs a meaningful line', async () => {
    const draft = setup();
    type(input('Customer'), 'Acme Ltd');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(draft.length, 1));
    assert.equal(draft[0].status, 'draft');
    cleanup();
    const posted = setup();
    type(input('Customer'), 'Acme Ltd');
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    assert.equal(posted.length, 0);
    assert.match(document.getElementById('inv-item-desc-0-error')?.textContent || '', /Add at least one line with a description or an amount before posting this invoice/);
  });

  test('a number another invoice has is pointed out, and can still be saved', async () => {
    useLedgerStore.setState({ invoices: [{ id: 'other', number: 'INV-7' } as Invoice, { id: 'own', number: 'INV-8' } as Invoice] });
    const saved = setup({ id: 'own', number: 'INV-8', customerId: 'c1', customerName: 'Acme Ltd', status: 'draft', amountCents: 1000, lineSumCents: 1000, items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'rev' }] } as Partial<Invoice>);
    const note = () => screen.queryByText('Another invoice already has this number.');
    assert.equal(note(), null, 'its own number is fine');
    type(input('Invoice Number'), ' inv-7 ');
    assert.ok(note());
    assert.equal(input('Invoice Number').getAttribute('aria-describedby'), 'inv-number-taken');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    type(input('Invoice Number'), 'INV-9');
    assert.equal(note(), null);
    useLedgerStore.setState({ invoices: [] });
  });

  test('a new invoice shows a provisional number and reserves the real one only at save', async () => {
    const abandoned = setup();
    assert.equal(input('Invoice Number').value, 'INV-…');
    assert.ok(screen.getByText(/Next free number, not saved yet/i));
    assert.equal(numberRequests, 0, 'opening and closing the form reserves no number');
    cleanup();
    assert.equal(abandoned.length, 0);

    const saved = setup();
    assert.equal(input('Invoice Number').value, 'INV-…');
    assert.ok(screen.getByText(/Next free number, not saved yet/i));
    assert.equal(numberRequests, 0);
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(numberRequests, 1, 'the API is asked for the real number only when saving');
    assert.equal(saved[0].number, 'INV-100');
    assert.equal(input('Invoice Number').value, 'INV-100');
    assert.equal(screen.queryByText(/Next free number, not saved yet/i), null, 'the saved number is final');
  });

  test('opening and closing the form five times uses no number, then saving one invoice uses one number', async () => {
    for (let i = 0; i < 5; i++) {
      const abandoned = setup();
      assert.equal(input('Invoice Number').value, 'INV-…');
      assert.equal(numberRequests, 0, `opening ${i + 1} reserves no number`);
      cleanup();
      assert.equal(abandoned.length, 0);
    }
    const saved = setup();
    assert.equal(input('Invoice Number').value, 'INV-…');
    assert.equal(numberRequests, 0);
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(numberRequests, 1, 'only the saved invoice used a number');
    assert.equal(saved[0].number, 'INV-100');
  });

  test('repeated openings show the same provisional number, and two saves in a row take consecutive numbers', async () => {
    for (let i = 0; i < 2; i++) {
      setup();
      assert.equal(input('Invoice Number').value, 'INV-…');
      cleanup();
    }
    assert.equal(numberRequests, 0);
    const first = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(first.length, 1));
    assert.equal(first[0].number, 'INV-100');
    assert.equal(numberRequests, 1);
    cleanup();
    setup();
    assert.equal(input('Invoice Number').value, 'INV-…', 'the next form still shows the same provisional number');
    cleanup();
    const secondSaved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(secondSaved.length, 1));
    assert.equal(secondSaved[0].number, 'INV-101', 'the two saved invoices use consecutive numbers');
    assert.equal(numberRequests, 2);
  });

  test('a number taken by another save is refused plainly, the form offers the next free number, and can save with it', async () => {
    const saved: Partial<Invoice>[] = [];
    let attempts = 0;
    render(<InvoiceModal isOpen onClose={() => {}} onSave={inv => {
      attempts += 1;
      if (attempts === 1) {
        // the save error handler wraps the server sentence in a JSON support envelope
        throw new Error(JSON.stringify({ error: 'Invoice number INV-100 is already used by another invoice. Save this invoice with the next free number, INV-101.', authInfo: {} }));
      }
      saved.push(inv);
    }} customers={customers} accounts={accounts} />);
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(input('Invoice Number').value, 'INV-101'));
    assert.equal(document.getElementById('inv-number-error')?.textContent, 'Invoice number INV-100 is already used by another invoice. Save this invoice with the next free number, INV-101.');
    assert.equal(saved.length, 0);
    assert.equal(numberRequests, 1);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].number, 'INV-101');
    assert.equal(numberRequests, 1, 'the retry uses the offered number without reserving another');
  });

  test('a refused save keeps the reserved number and a retry reuses it', async () => {
    const saved: Partial<Invoice>[] = [];
    let attempts = 0;
    render(
      <InvoiceModal
        isOpen
        onClose={() => {}}
        onSave={inv => { attempts += 1; if (attempts === 1) throw new Error('Credit limit refused'); saved.push(inv); }}
        customers={customers}
        accounts={accounts}
      />,
    );
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(input('Invoice Number').value, 'INV-100'));
    assert.equal(numberRequests, 1);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(numberRequests, 1, 'the retry does not reserve another number');
    assert.equal(saved[0].number, 'INV-100');
  });

  test('a new invoice that cannot get its real number is not saved with the provisional one', async () => {
    const fallback = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/next-number') ? new Response('{}', { status: 503 }) : fallback(input, init)) as typeof fetch;
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(saved.length, 0);
    assert.ok(document.getElementById('inv-number-error')?.textContent);
  });

  test('two lines with 10% tax on top: the customer owes the lines plus the tax', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input('Qty'), '2');
    type(input(/^Rate/), '150');
    type(screen.getByLabelText('Income Account'), 'Sales');
    fireEvent.click(screen.getByText('Add Item'));
    type(screen.getAllByLabelText('Item / Description')[1], 'Hosting');
    type(screen.getAllByLabelText(/^Rate/)[1], '49.99');
    fireEvent.change(screen.getByLabelText('Tax'), { target: { value: 'gst' } });

    const totals = screen.getByLabelText('Invoice totals');
    assert.match(totals.textContent || '', /\$349\.99/);
    assert.match(totals.textContent || '', /GST 10%\$35\.00/);

    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    const inv = saved[0];
    assert.equal(inv.status, 'draft');
    assert.equal(inv.customerId, 'c1');
    assert.equal(inv.lineSumCents, 34999);
    assert.equal(inv.taxAmountCents, 3500);
    assert.equal(inv.amountCents, 38499);
    assert.equal(inv.taxVersion, 2);
    assert.equal(inv.taxInclusive, true);
    assert.equal(inv.pricesIncludeTax, false);
    assert.equal(inv.currency, 'USD');
    assert.equal(inv.taxCodeId, 'gst');
    assert.deepEqual(inv.items?.map(i => [i.description, i.quantity, i.rateCents, i.amountCents, i.accountId]),
      [['Design', 2, 15000, 30000, 'rev'], ['Hosting', 1, 4999, 4999, '']]);
    assert.ok(!('totalCents' in inv), 'no stray totalCents field');
  });

  test('letters or a negative rate show a plain message beside the rate and block the save', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    const rate = () => screen.getAllByLabelText(/^Rate/)[0] as HTMLInputElement;
    const rateError = () => document.getElementById('inv-item-rate-0-error');
    for (const value of ['12abc', '-5']) {
      type(rate(), value);
      assert.equal(rate().getAttribute('aria-invalid'), 'true', value);
      assert.match(rateError()?.textContent || '', /Enter a valid amount/, value);
      await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
      assert.equal(saved.length, 0, value);
    }
    type(rate(), '20');
    assert.equal(rate().getAttribute('aria-invalid'), null);
    assert.equal(rateError(), null);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].items?.[0].rateCents, 2000);
  });

  test('moving invoice lines changes only their order; quantities, rates and totals stay intact', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'First');
    type(input(/^Rate/), '10');
    fireEvent.click(screen.getByText('Add Item'));
    type(screen.getAllByLabelText('Item / Description')[1], 'Second');
    type(screen.getAllByLabelText(/^Rate/)[1], '20');
    assert.equal((screen.getByLabelText('Move line 1 up') as HTMLButtonElement).disabled, true);
    assert.equal((screen.getByLabelText('Move line 2 down') as HTMLButtonElement).disabled, true);
    fireEvent.click(screen.getByLabelText('Move line 2 up'));
    assert.deepEqual(screen.getAllByLabelText('Item / Description').map(field => (field as HTMLInputElement).value), ['Second', 'First']);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.deepEqual(saved[0].items?.map(line => [line.description, line.quantity, line.rateCents, line.amountCents]),
      [['Second', 1, 2000, 2000], ['First', 1, 1000, 1000]]);
    assert.equal(saved[0].amountCents, 3000);
  });

  test('prices that include tax: the total is the lines, the tax is the part inside them', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Consulting');
    type(input(/^Rate/), '110');
    fireEvent.change(screen.getByLabelText('Tax'), { target: { value: 'gst' } });
    fireEvent.click(screen.getByLabelText('Prices include tax'));
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].amountCents, 11000);
    assert.equal(saved[0].taxAmountCents, 1000);
    assert.equal(saved[0].pricesIncludeTax, true);
  });

  test('editing keeps the number, the memo and the terms', async () => {
    const saved = setup({
      id: 'inv1', number: 'INV-7', customerId: 'c1', customerName: 'Acme Ltd', status: 'sent', date: '2026-09-01', dueDate: '2026-09-30',
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: 'rev' }],
      metadata: { memo: 'Thanks!', terms: 'Net 30' },
    });
    assert.ok(screen.getByText('Edit invoice INV-7'));
    assert.equal((screen.getByLabelText('Customer Memo') as HTMLTextAreaElement).value, 'Thanks!');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].id, 'inv1');
    assert.equal(saved[0].number, 'INV-7');
    assert.equal(saved[0].metadata?.memo, 'Thanks!');
    assert.equal(saved[0].metadata?.terms, 'Net 30');
    assert.equal(saved[0].amountCents, 5000);
  });

  test('a saved invoice without stored terms keeps its due date when the invoice date changes', () => {
    setup({
      id: 'inv-terms', number: 'INV-8', customerId: 'c1', customerName: 'Acme Ltd', status: 'sent', date: '2026-09-01', dueDate: '2026-09-30',
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: 'rev' }],
      metadata: { terms: 'Net 30' },
    });
    type(input('Invoice Date'), '2026-09-10');
    assert.equal(input('Due Date').value, '2026-09-30', 'a saved due date is not reset to the invoice date');
  });

  test('a new invoice keeps a due date typed before the invoice date changes', () => {
    setup();
    type(input('Due Date'), '2026-10-15');
    type(input('Invoice Date'), '2026-09-10');
    assert.equal(input('Due Date').value, '2026-10-15', 'a typed due date stays when the invoice date changes');
  });

  test('editing a legacy invoice without a due date uses its invoice date', async () => {
    const saved = setup({
      id: 'legacy', number: 'INV-6', customerId: 'c1', customerName: 'Acme Ltd', status: 'sent', date: '2026-05-01',
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: 'rev' }],
    });
    assert.equal(input('Due Date').value, '2026-05-01');
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].dueDate, '2026-05-01');
  });

  test('a new invoice in a euro workspace is in euros; nothing is saved without a customer', async () => {
    useAuthStore.setState({ workspaces: [{ id: 'w1', name: 'W', currency: 'EUR' } as Workspace] });
    const saved = setup();
    assert.equal((screen.getByLabelText('Currency') as HTMLSelectElement).value, 'EUR');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(saved.length, 0);
  });

  test('the due date follows the terms and the invoice date; a customer brings their usual terms (L-186, I-23)', () => {
    useLedgerStore.setState({ invoices: [
      { id: 'old', customerId: 'c1', date: '2026-01-10', paymentTerms: 'net_15', status: 'paid', amountCents: 100 } as Invoice,
      { id: 'newer', customerId: 'c1', date: '2026-03-10', paymentTerms: 'net_60', status: 'sent', amountCents: 100 } as Invoice,
    ] });
    setup();
    type(input('Invoice Date'), '2026-05-01');
    type(screen.getByLabelText('Payment Terms'), 'net_30');
    assert.equal(input('Due Date').value, '2026-05-31');
    type(input('Invoice Date'), '2026-06-01');
    assert.equal(input('Due Date').value, '2026-07-01', 'moves with the date');
    type(input('Customer'), 'Acme Ltd');
    assert.equal((screen.getByLabelText('Payment Terms') as HTMLSelectElement).value, 'net_60', 'the terms of their latest invoice');
    assert.equal(input('Due Date').value, '2026-07-31');
  });

  test('a new invoice opened for a chosen customer starts with its group\'s terms; set terms are kept (CC-11)', () => {
    useAuthStore.setState({ workspaces: [{ id: 'w1', name: 'W', currency: 'USD', customerGroups: [{ id: 'cg_w', name: 'Wholesale', paymentTerms: 'net_45' }] } as Workspace] });
    useLedgerStore.setState({ invoices: [] });
    const grouped = [makeCustomer({ id: 'c2', name: 'Bulk Co', groupId: 'cg_w' } as never)];
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={grouped} accounts={accounts} initialInvoice={{ customerId: 'c2', customerName: 'Bulk Co', date: '2026-05-01' }} />);
    assert.equal((screen.getByLabelText('Payment Terms') as HTMLSelectElement).value, 'net_45');
    assert.equal(input('Due Date').value, '2026-06-15');
    cleanup();
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={grouped} accounts={accounts} initialInvoice={{ customerId: 'c2', customerName: 'Bulk Co', date: '2026-05-01', paymentTerms: 'net_15', dueDate: '2026-05-16' }} />);
    assert.equal((screen.getByLabelText('Payment Terms') as HTMLSelectElement).value, 'net_15', 'terms the caller set are kept');
  });

  test('picking another customer with no usual terms drops the previous customer\'s; terms chosen by hand stay (CC-11)', () => {
    useAuthStore.setState({ workspaces: [{ id: 'w1', name: 'W', currency: 'USD', customerGroups: [{ id: 'cg_w', name: 'Wholesale', paymentTerms: 'net_45' }] } as Workspace] });
    useLedgerStore.setState({ invoices: [] });
    const people = [makeCustomer({ id: 'c2', name: 'Bulk Co', groupId: 'cg_w' } as never), makeCustomer({ id: 'c3', name: 'Walk-in' })];
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={people} accounts={accounts} />);
    const terms = () => (screen.getByLabelText('Payment Terms') as HTMLSelectElement).value;
    type(input('Invoice Date'), '2026-05-01');
    type(input('Customer'), 'Bulk Co');
    assert.equal(terms(), 'net_45');
    type(input('Customer'), 'Walk-in');
    assert.equal(terms(), 'due_on_receipt', 'the previous customer\'s terms do not carry over');
    assert.equal(input('Due Date').value, '2026-05-01');
    type(screen.getByLabelText('Payment Terms'), 'net_30');
    type(input('Customer'), 'Walk-in');
    assert.equal(terms(), 'net_30', 'terms chosen by hand stay');
    type(input('Customer'), 'Bulk Co');
    type(input('Due Date'), '2026-07-01');
    type(input('Customer'), 'Walk-in');
    assert.equal(terms(), 'due_on_receipt', 'inherited terms are still dropped');
    assert.equal(input('Due Date').value, '2026-07-01', 'a due date typed by hand stays');
    type(input('Customer'), 'Bulk Co');
    type(input('Invoice Date'), '2026-06-01');
    type(input('Customer'), 'Walk-in');
    assert.equal(input('Due Date').value, '2026-06-01', 'once the terms set the date again, it resets with them');
  });

  test('all save actions report required fields under their input and retain the draft', async () => {
    const saved = setup();
    for (const action of ['Save Draft', 'Save & Close', 'Send Invoice']) {
      await act(async () => { fireEvent.click(screen.getByText(action)); });
      assert.equal(saved.length, 0);
      assert.equal(input('Customer').getAttribute('aria-invalid'), 'true');
      assert.ok(document.getElementById('inv-customer-error')?.textContent);
    }
    type(input('Customer'), 'Acme Ltd');
    assert.equal(document.getElementById('inv-customer-error'), null);
    type(input('Invoice Number'), '');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 0);
    assert.equal(input('Invoice Number').getAttribute('aria-invalid'), 'true');
    assert.equal(input('Customer').value, 'Acme Ltd');
  });

  test('a deposit error is associated with its field, keeps its help and focuses the correction', async () => {
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    type(input(/^Deposit/), '1');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 0);
    assert.equal(input(/^Deposit/).getAttribute('aria-describedby'), 'inv-deposit-help inv-deposit-error');
    assert.equal(document.activeElement, input(/^Deposit/));
    assert.equal(document.getElementById('inv-deposit-error')?.textContent, "The deposit can't be more than the invoice total");
    type(input(/^Deposit/), '0');
    assert.equal(document.getElementById('inv-deposit-error'), null);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 1);
  });

  test('a stock item line keeps the serials and lot typed for it; too many serials stop the save (Q-03)', async () => {
    useLedgerStore.setState({ inventory: [{ id: 'pump', name: 'Pump', sku: 'P-1', unitPriceCents: 5000, unitCostCents: 3000, quantityAtHand: 9 } as never] });
    const saved = setup();
    type(input('Customer'), 'Acme Ltd');
    assert.equal(screen.queryByLabelText('Serial numbers (optional)'), null, 'a free-text line has no serial field');
    type(input('Item / Description'), 'Pump');
    type(input('Qty'), '2');
    type(input('Serial numbers (optional)'), 'SN-1, SN-2, SN-3');
    assert.match(screen.getByText(/3 serial numbers for 2 units/).textContent || '', /raise the quantity/);
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    assert.equal(saved.length, 0, 'not saved while the serials outnumber the units');
    type(input('Qty'), '3');
    assert.equal(screen.queryByText(/serial numbers? for/), null, 'raising the quantity clears the message');
    assert.equal(input('Serial numbers (optional)').getAttribute('aria-invalid'), 'false');
    type(input('Qty'), '2');

    type(input('Serial numbers (optional)'), 'SN-1, SN-2, ');
    assert.equal(input('Serial numbers (optional)').value, 'SN-1, SN-2, ', 'the text stays as typed');
    type(input('Lot (optional)'), 'LOT-7');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.deepEqual(saved[0].items?.map(i => [i.itemId, i.serialNumbers, i.lotNumber]), [['pump', ['SN-1', 'SN-2'], 'LOT-7']]);
  });

  test('another item on the line starts without the serials and lot of the first (Q-03)', () => {
    useLedgerStore.setState({ inventory: [
      { id: 'pump', name: 'Pump', unitPriceCents: 5000, quantityAtHand: 9 } as never,
      { id: 'valve', name: 'Valve', unitPriceCents: 800, quantityAtHand: 4 } as never,
    ] });
    setup();
    type(input('Item / Description'), 'Pump');
    type(input('Serial numbers (optional)'), 'SN-1');
    type(input('Lot (optional)'), 'LOT-7');
    type(input('Item / Description'), 'Valve');
    assert.equal(input('Serial numbers (optional)').value, '');
    assert.equal(input('Lot (optional)').value, '');
    type(input('Item / Description'), 'Consulting');
    assert.equal(screen.queryByLabelText('Serial numbers (optional)'), null);
  });

  test('closing with unsaved changes asks first; untouched, it just closes (I-07)', () => {
    let closed = 0;
    const asked: string[] = [];
    let answer = false;
    window.confirm = (message?: string) => { asked.push(String(message)); return answer; };
    render(<InvoiceModal isOpen onClose={() => { closed++; }} onSave={() => {}} customers={customers} accounts={accounts} />);
    fireEvent.click(screen.getByText('Cancel'));
    assert.equal(closed, 1, 'nothing typed: closes without asking');
    assert.equal(asked.length, 0);
    type(input('Customer'), 'Acme Ltd');
    fireEvent.click(screen.getByText('Cancel'));
    assert.equal(closed, 1, 'kept open when the answer is no');
    assert.match(asked[0], /Discard your changes to this invoice/);
    answer = true;
    fireEvent.click(screen.getByLabelText('Close'));
    assert.equal(closed, 2);
  });

  test('OPEN-191: when the next invoice number cannot be read at save, the number field says so; typing a number clears it', async () => {
    const fallback = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/next-number') ? new Response('{}', { status: 503 }) : fallback(input, init)) as typeof fetch;
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} />);
    assert.equal(screen.queryByText(/next number in your series could not be read/), null, 'opening the form reads no number');
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    const note = await screen.findByText(/next number in your series could not be read/);
    assert.equal(note.id, 'inv-number-error');
    // review on #1428: the warning is never hidden in the closed 'More options' section
    assert.equal(note.closest('details')?.open, true);
    assert.equal(screen.getByLabelText('Invoice Number').getAttribute('aria-describedby'), 'inv-number-error');
    fireEvent.change(screen.getByLabelText('Invoice Number'), { target: { value: 'INV-2001' } });
    await waitFor(() => assert.equal(screen.queryByText(/next number in your series could not be read/), null));
  });

  test('a new invoice starts with the business default note; an edited one keeps its own', () => {
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD', defaultNotes: 'Thank you for your business' } as unknown as Workspace] });
    setup();
    assert.ok(screen.getByDisplayValue('Thank you for your business'));
    cleanup();
    setup({ id: 'kept', number: 'INV-9', customerId: 'c1', status: 'draft', amountCents: 1000 });
    assert.equal(screen.queryByDisplayValue('Thank you for your business'), null);
  });
});
