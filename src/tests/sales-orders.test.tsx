/**
 * Sales orders (K-04): an estimate the customer said yes to becomes an order ("Order", with their
 * reference), and the order is invoiced in one go or in parts (the rest, a percentage, an amount).
 * What is invoiced is read from the invoices made from it (voided ones don't count); each part
 * gives every order line its share, so once everything is invoiced each line was invoiced exactly.
 */
import './helpers/dom';
import { currencyBookCases } from './helpers/currencyBookCases';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EstimatesView from '../components/sales/EstimatesView';
import { orderPartInvoice, orderPartSelectionKey, orderProgress, orderStage, partCents, partLabel, partProblem } from '../lib/salesOrders';
import { layoutDocumentPdf } from '../server/services/pdfService';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Estimate, Invoice } from '../types';
import { forgetKeptLists } from '../lib/keptLists';

const order = (over: Partial<Estimate> = {}): Estimate => ({
  id: 'so1', uid: 'u', workspaceId: 'component-workspace', customerId: 'c1', customerName: 'Acme', number: 'EST-12', amountCents: 100001,
  date: '2026-09-01', status: 'accepted', orderedAt: '2026-09-02T10:00:00Z', createdAt: '',
  lines: [
    { description: 'Design', quantity: 2, unitPriceCents: 30000, amountCents: 60000 },
    { description: 'Build', quantity: 1, unitPriceCents: 40001, amountCents: 40001 },
  ],
  ...over,
} as Estimate);
const invoice = (id: string, amountCents: number, over: Partial<Invoice> = {}): Invoice => ({
  id, uid: 'u', workspaceId: 'component-workspace', customerId: 'c1', number: id.toUpperCase(), amountCents, date: '2026-09-10', status: 'sent',
  metadata: { convertedFromEstimateId: 'so1' }, ...over,
} as Invoice);

describe('The rules', () => {
  test('part selection identity distinguishes equal totals from the same retry selection', () => {
    assert.equal(orderPartSelectionKey({ mode: 'amount', cents: 50_000 }), orderPartSelectionKey({ mode: 'amount', cents: 50_000 }));
    assert.notEqual(orderPartSelectionKey({ mode: 'amount', cents: 50_000 }), orderPartSelectionKey({ mode: 'percent', percent: 50 }));
    assert.notEqual(orderPartSelectionKey({ mode: 'quantities', quantities: [1, 0] }), orderPartSelectionKey({ mode: 'quantities', quantities: [0, 1] }));
  });

  test('percentages that make 100 bill the whole order, whatever each one was rounded to', () => {
    const billed = (total: number, percents: number[]) => {
      const est = order({ amountCents: total, lines: [{ description: 'Work', quantity: 1, unitPriceCents: total, amountCents: total }] });
      const made: Invoice[] = [];
      for (const percent of percents) {
        const progress = orderProgress(est, made), part = { mode: 'percent', percent } as const;
        assert.equal(partProblem(part, progress, est), null, `${percent}% of ${total}`);
        made.push(invoice(`i${made.length}`, partCents(part, progress, est)));
      }
      return made.map(i => i.amountCents);
    };
    // 30.015 and 40.02 and 30.015: rounded by themselves they are a cent too much
    assert.deepEqual(billed(10_005, [30, 40, 30]), [3_002, 4_002, 3_001]);
    // four times 25.0025: rounded by themselves they leave a cent open
    assert.deepEqual(billed(10_001, [25, 25, 25, 25]), [2_500, 2_500, 2_500, 2_501]);
    // a share that is really smaller than what is left stays that share
    assert.deepEqual(billed(100_000, [50, 40]), [50_000, 40_000]);
  });

  test('a small part never puts a line below nothing', () => {
    const amounts = [1405, 2367, 761, 416, 356];
    const est = order({ amountCents: 5305, lines: amounts.map((amountCents, i) => ({ description: `L${i}`, quantity: 1, unitPriceCents: amountCents, amountCents })) });
    const first = { ...orderPartInvoice(est, orderProgress(est, []), 1, 'x', { mode: 'amount', cents: 1 }), id: 'a' } as Invoice;
    const second = { ...orderPartInvoice(est, orderProgress(est, [first]), 1, 'x', { mode: 'amount', cents: 1 }), id: 'b' } as Invoice;
    const rest = orderPartInvoice(est, orderProgress(est, [first, second]), 5303, 'x', { mode: 'rest' });
    for (const part of [first, second, rest]) assert.ok(part.items!.every(i => i.amountCents! > 0), JSON.stringify(part.items));
    const perLine = amounts.map((_, line) => [first, second, rest].flatMap(p => p.items!).filter(i => i.metadata?.orderLine === line).reduce((sum, i) => sum + i.amountCents!, 0));
    assert.deepEqual(perLine, amounts, 'each line is billed exactly once');
  });

  test('invoiced so far comes from the invoices made from it; voided ones and other estimates don\'t count', () => {
    const est = order({ amountCents: 100001 });
    const progress = orderProgress(est, [invoice('inv-1', 40000), invoice('inv-2', 5000, { status: 'void' }), invoice('inv-3', 7000, { metadata: { convertedFromEstimateId: 'other' } })]);
    assert.deepEqual([progress.invoicedCents, progress.leftCents, progress.invoices.map(i => i.id)], [40000, 60001, ['inv-1']]);
    assert.equal(orderStage(est, progress), 'partly invoiced');
    assert.equal(orderStage(est, orderProgress(est, [])), 'order');
    assert.equal(orderStage(est, orderProgress(est, [invoice('inv-1', 100001)])), 'invoiced');
    assert.equal(orderStage(order({ orderedAt: undefined, status: 'sent' }), orderProgress(est, [])), 'quote');
    assert.equal(orderStage(order({ orderedAt: undefined, status: 'converted' }), orderProgress(est, [])), 'invoiced');
    assert.equal(orderStage(order({ status: 'declined' }), orderProgress(est, [])), 'declined');
  });

  test('a quote past its expiry date is expired; an accepted order keeps its stage', () => {
    const est = order();
    assert.equal(orderStage(order({ orderedAt: undefined, status: 'sent', expiryDate: '2026-12-26' }), orderProgress(est, []), '2026-12-27'), 'expired');
    assert.equal(orderStage(order({ orderedAt: undefined, status: 'sent', expiryDate: '2026-12-27' }), orderProgress(est, []), '2026-12-27'), 'quote');
    assert.equal(orderStage(order({ status: 'accepted', orderedAt: '2026-09-02T10:00:00Z', expiryDate: '2026-12-26' }), orderProgress(est, []), '2026-12-27'), 'order');
  });

  test('how much a part is, and when it is refused', () => {
    const progress = orderProgress(order({ amountCents: 100001 }), [invoice('inv-1', 40000)]);
    assert.equal(partCents({ mode: 'rest' }, progress), 60001);
    assert.equal(partCents({ mode: 'percent', percent: 25 }, progress), 25000);
    assert.equal(partProblem({ mode: 'percent', percent: 70 }, progress), 'That is more than is left to invoice');
    assert.equal(partProblem({ mode: 'percent', percent: 0 }, progress), 'Enter a percentage between 0 and 100');
    assert.equal(partProblem({ mode: 'amount', cents: 0 }, progress), 'Enter an amount above zero');
    assert.equal(partProblem({ mode: 'amount', cents: 60001 }, progress), null);
    assert.equal(partProblem({ mode: 'rest' }, orderProgress(order({ amountCents: 40000 }), [invoice('inv-1', 40000)])), 'Nothing is left to invoice on this order');
  });

  test('each line gets its share in whole cents, and after the last part every line is invoiced exactly', () => {
    const est = order({ amountCents: 100001 });
    const first = orderPartInvoice(est, orderProgress(est, []), 33333, partLabel({ mode: 'amount', cents: 33333 }, est, orderProgress(est, [])));
    assert.deepEqual(first.items!.map(i => [i.description, i.amountCents, i.quantity]), [['Design (part 1 of order EST-12)', 20000, 1], ['Build (part 1 of order EST-12)', 13333, 1]]);
    assert.equal(first.amountCents, 33333);
    assert.deepEqual(first.metadata, { convertedFromEstimateId: 'so1', convertedFromEstimateNumber: 'EST-12', salesOrderPart: 1 });
    const afterFirst = orderProgress(est, [invoice('inv-1', 33333)]);
    const rest = orderPartInvoice(est, afterFirst, afterFirst.leftCents, partLabel({ mode: 'rest' }, est, afterFirst));
    assert.deepEqual(rest.items!.map(i => [i.description, i.amountCents]), [['Design (rest of order EST-12)', 40000], ['Build (rest of order EST-12)', 26668]]);
  });

  test('invoiced in one go, the lines keep their quantity and price', () => {
    const est = order({ amountCents: 100001 });
    const all = orderPartInvoice(est, orderProgress(est, []), 100001, 'x');
    assert.deepEqual(all.items!.map(i => [i.description, i.quantity, i.rateCents, i.amountCents]), [['Design', 2, 30000, 60000], ['Build', 1, 40001, 40001]]);
  });

  test('its PDF is titled SALES ORDER with the customer\'s reference; a quote stays an ESTIMATE', () => {
    const layout = layoutDocumentPdf('estimate', { number: 'EST-12', orderedAt: '2026-09-02', customerReference: 'PO-77', amountCents: 100 }, { name: 'Shop' });
    assert.equal(layout.title, 'SALES ORDER');
    assert.ok(layout.meta.some(([k, v]) => k === 'Your reference' && v === 'PO-77'));
    assert.equal(layoutDocumentPdf('estimate', { number: 'EST-1', amountCents: 100 }, { name: 'Shop' }).title, 'ESTIMATE');
  });
});

describe('On the estimates screen', () => {
  beforeEach(() => {
    markComponentCollectionsLoaded('estimates', 'customers', 'payments', 'invoices');
    useLedgerStore.setState({ accounts: [
      makeChartAccount({ id: 'ar', code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable' }),
      makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'revenue', category: 'Revenue' }),
      makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
    ], transactions: [] });
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });
  /** next-number answers with `number`, reads with no rows, writes with nothing; every request kept */
  const stubServer = (number = 'INV-2') => {
    const calls: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      const body = url.endsWith('/next-number') ? { number }
        : url.includes('/api/v1/commands/') ? { status: 'success', data: {} }
          : url.endsWith('/transactions/bulk') ? { status: 'ok' } : /\/rpc\//.test(url) ? null : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    return calls;
  };
  type Row = Record<string, unknown>;
  // database writes (p_table + p_set/p_data) and documents saved through the server's posting (entityMutation, or
  // an invoice or bill sent to /documents/:type/:id/post, L94-STEP2)
  const written = (calls: Array<{ url: string; body: unknown }>, table: string): Row[] => calls.flatMap(c => {
    const body = (c.body || {}) as {
      p_table?: string; p_set?: Row; p_data?: Row; entityMutation?: { collection: string; data: Row };
      input?: { invoice?: Row; bill?: Row };
    };
    const post = c.url.match(/\/api\/v1\/documents\/(invoices|bills)\/[^/]+\/post$/);
    if (post) return post[1] === table ? [(body as { data: Row }).data] : [];
    const commandName = c.url.endsWith('/api/v1/commands/invoice.create') ? 'invoice' : c.url.endsWith('/api/v1/commands/bill.create') ? 'bill' : null;
    if (commandName && `${commandName}s` === table) {
      const document = commandName === 'invoice' ? body.input?.invoice : body.input?.bill;
      return document ? [document] : [];
    }
    // estimates are saved through their command, so the row is the command's `input`; who accepted it and when
    // are stamped by the server from the session, not sent by the tab (estimate-commands.test.ts holds that)
    if (c.url.endsWith('/api/v1/commands/estimate.save') || c.url.endsWith('/api/v1/commands/estimate.status')) {
      const input = (body.input || {}) as Row;
      return [{ ...input, orderedAt: input.status === 'accepted' ? 'stamped-by-server' : input.orderedAt }];
    }
    // P0.4: quote-to-invoice is ONE command; its input carries the invoice it makes, and never a
    // status — the server re-reads the order and flips it in the same transaction.
    if (c.url.endsWith('/api/v1/commands/estimate.convert')) {
      const input = (body.input || {}) as Row;
      if (table === 'invoices' && input.invoice) return [input.invoice as Row];
      if (table === 'estimates') return [input];
      return [];
    }
    if (c.url.endsWith('/transactions/bulk')) return body.entityMutation?.collection === table ? [body.entityMutation.data] : [];
    return /\/rpc\/lf_\w+/.test(c.url) && body.p_table === table ? [(body.p_set || body.p_data)!] : [];
  });

  test('a quote becomes an order with the customer\'s reference', async () => {
    setComponentWorkspace('bookkeeper', 'USD');
    useLedgerStore.setState({ estimates: [order({ orderedAt: undefined, status: 'sent' })], invoices: [], payments: [], customers: [] });
    const calls = stubServer();
    render(<EstimatesView />);
    assert.ok(screen.getByText('quote'));
    fireEvent.click(screen.getByRole('button', { name: 'Make it an order: estimate EST-12' }));
    fireEvent.change(screen.getByLabelText(/Customer's reference/), { target: { value: 'PO-77' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make it an order' })); });
    await waitFor(() => assert.ok(written(calls, 'estimates').some(d => d.orderedAt)));
    const saved = written(calls, 'estimates').find(d => d.orderedAt)!;
    assert.deepEqual([saved.status, saved.customerReference], ['accepted', 'PO-77']);
  });

  test('a sent quote past its expiry date warns before Order, Deposit or Convert, and keeps the signing link closed', () => {
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ estimates: [order({ orderedAt: undefined, status: 'sent', expiryDate: '2020-01-01' })], invoices: [], payments: [], customers: [] });
    const asked: string[] = [];
    const realConfirm = window.confirm;
    window.confirm = (msg?: string) => { asked.push(String(msg)); return false; };
    try {
      stubServer();
      render(<EstimatesView />);
      assert.match(document.body.textContent || '', /expired/i);
      assert.equal(screen.queryByRole('button', { name: /Ask the customer to sign/ }), null);
      fireEvent.click(screen.getByRole('button', { name: /Convert to invoice/ }));
      assert.match(asked.at(-1) || '', /This quote ended on .*Convert it anyway/);
      fireEvent.click(screen.getByRole('button', { name: 'Make it an order: estimate EST-12' }));
      fireEvent.click(screen.getByRole('button', { name: 'Make it an order' }));
      assert.match(asked.at(-1) || '', /This quote ended on .*Accept it anyway/);
      fireEvent.click(screen.getByRole('button', { name: 'Take a deposit for estimate EST-12' }));
      assert.match(asked.at(-1) || '', /This quote ended on .*Take a deposit anyway/);
    } finally {
      window.confirm = realConfirm;
    }
  });

  test('an order shows what is invoiced and left; a part becomes a draft invoice', async () => {
    setComponentWorkspace('bookkeeper', 'USD');
    useLedgerStore.setState({ estimates: [order({ customerReference: 'PO-77' })], invoices: [invoice('inv-1', 40000)], payments: [], customers: [] });
    const calls = stubServer('INV-2');
    render(<EstimatesView />);
    assert.ok(screen.getByText('partly invoiced'));
    assert.match(document.body.textContent || '', /Customer ref PO-77/);
    assert.match(document.body.textContent || '', /Invoiced \$400\.00 \(INV-1\)/);
    assert.match(document.body.textContent || '', /\$600\.01 left to invoice/);
    assert.ok(screen.getByRole('button', { name: 'Orders to invoice (1)' }));
    assert.equal(screen.queryByRole('button', { name: /^Convert/ }), null, 'an order is invoiced in parts, not converted whole again');
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
    fireEvent.click(screen.getByLabelText('A percentage of the order'));
    fireEvent.change(screen.getByLabelText('Percentage of the order'), { target: { value: '25' } });
    assert.match(document.body.textContent || '', /Design \(25% of order EST-12\)\$150\.00/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create $250.00 invoice' })); });
    await waitFor(() => assert.ok(written(calls, 'invoices').some(d => d.amountCents === 25000)));
    const inv = written(calls, 'invoices').find(d => d.amountCents === 25000)!;
    assert.deepEqual([inv.number, inv.status, (inv.metadata as Record<string, unknown>).salesOrderPart, (inv.metadata as Record<string, unknown>).convertedFromEstimateId], ['INV-2', 'draft', 2, 'so1']);
    assert.equal(written(calls, 'estimates').some(d => d.status === 'converted'), false, 'not finished yet');
  });

  test('a lost part response retries the identical stamped command after invoice progress refreshes', async () => {
    setComponentWorkspace('owner', 'USD');
    const estimate = order({ amountCents: 250000, lines: [{ description: 'Service', quantity: 1, unitPriceCents: 250000, amountCents: 250000 }] });
    useLedgerStore.setState({ estimates: [estimate], invoices: [], payments: [], customers: [] });
    const calls: Array<{ url: string; body: unknown; operationId: string | null }> = [];
    let lostResponses = 2;
    let numberCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/next-number')) {
        numberCalls += 1;
        return new Response(JSON.stringify({ number: 'INV-RETRY' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/v1/commands/estimate.convert')) {
        calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
          operationId: new Headers(init?.headers).get('Idempotency-Key') });
        if (lostResponses > 0) {
          lostResponses -= 1;
          throw new TypeError('response lost after the server committed');
        }
        return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
    fireEvent.click(screen.getByLabelText('A percentage of the order'));
    fireEvent.change(screen.getByLabelText('Percentage of the order'), { target: { value: '40' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create $1,000.00 invoice' })); });
    await waitFor(() => assert.equal(calls.length, 2), { timeout: 3000 });
    assert.ok(screen.getByRole('status').textContent?.includes('original selection is locked'));

    // Model the live subscription receiving the invoice even though both command responses were lost.
    await act(async () => { useLedgerStore.setState({ invoices: [invoice('inv-committed', 100000, { number: 'INV-LOST' })] }); });
    await waitFor(() => assert.match(document.body.textContent || '', /\$1,500\.00 left to invoice/));
    assert.ok(screen.getByText('Service (40% of order EST-12)'), 'the preview still shows the first attempt');

    // Sales unmounts Estimates when switching sub-tabs; remounting must restore the exact attempt.
    cleanup();
    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
    assert.ok(screen.getByRole('status').textContent?.includes('original selection is locked'));
    assert.ok(screen.getByText('Service (40% of order EST-12)'), 'the retry payload survives the view unmount');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create $1,000.00 invoice' })); });

    assert.equal(calls.length, 3);
    assert.equal(numberCalls, 1, 'a retry does not allocate a fresh document number');
    assert.equal(calls[2].operationId, calls[0].operationId, 'the idempotency key is retained after retrying from the UI');
    assert.deepEqual(calls[2].body, calls[0].body, 'the stamped invoice, posting day, and conversion input are byte-for-byte equivalent after the UI retry');
    assert.equal(screen.queryByRole('heading', { name: 'Invoice order EST-12' }), null, 'the replay resolves the pending attempt');
  });

  test('a definitive 409 releases the rejected part so the user can invoice the updated remainder', async () => {
    setComponentWorkspace('owner', 'USD');
    const estimate = order({ amountCents: 250000, lines: [{ description: 'Service', quantity: 1, unitPriceCents: 250000, amountCents: 250000 }] });
    useLedgerStore.setState({ estimates: [estimate], invoices: [], payments: [], customers: [] });
    const calls: Array<{ body: { workspaceId: string; input: Record<string, unknown> }; operationId: string | null }> = [];
    let numberCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/next-number')) {
        numberCalls += 1;
        return new Response(JSON.stringify({ number: `INV-RETRY-${numberCalls}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/v1/commands/estimate.convert')) {
        calls.push({ body: typeof init?.body === 'string' ? JSON.parse(init.body) : { workspaceId: '', input: {} },
          operationId: new Headers(init?.headers).get('Idempotency-Key') });
        if (calls.length === 1) return new Response(JSON.stringify({ message: 'The order remainder changed', code: 'CONFLICT' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
        return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
    fireEvent.click(screen.getByLabelText('A percentage of the order'));
    fireEvent.change(screen.getByLabelText('Percentage of the order'), { target: { value: '80' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create $2,000.00 invoice' })); });
    assert.equal(calls.length, 1);
    await waitFor(() => assert.equal(screen.queryByText(/previous invoice request may have completed/), null));

    // Another tab won 150,000 cents. The rejected 80% choice is now invalid, but is no longer locked.
    await act(async () => { useLedgerStore.setState({ invoices: [invoice('inv-other-tab', 150000)] }); });
    await waitFor(() => assert.match(document.body.textContent || '', /\$1,000\.00 left to invoice/));
    const percent = screen.getByLabelText('Percentage of the order') as HTMLInputElement;
    assert.equal(percent.disabled, false);
    fireEvent.change(percent, { target: { value: '40' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create $1,000.00 invoice' })); });

    assert.equal(calls.length, 2);
    assert.equal(numberCalls, 2, 'the rejected, definitely uncommitted attempt is discarded before allocating the corrected invoice');
    assert.notEqual(calls[1].operationId, calls[0].operationId);
    assert.equal(calls[1].body.input.partCents, 100000);
    assert.equal(calls[1].body.input.invoice && (calls[1].body.input.invoice as Record<string, unknown>).number, 'INV-RETRY-2');
  });

  test('invoicing the rest finishes the order', async () => {
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ estimates: [order()], invoices: [invoice('inv-1', 40000)], payments: [], customers: [] });
    const calls = stubServer('INV-3');
    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create $600.01 invoice' })); });
    await waitFor(() => assert.ok(written(calls, 'invoices').some(d => d.amountCents === 60001)));
    // one estimate.convert carries the invoice and the finish; the server re-reads the order and
    // flips it there (estimate-convert-command.test.ts asserts the flip itself)
    const convert = calls.find(c => c.url.endsWith('/api/v1/commands/estimate.convert'));
    assert.ok(convert, 'the rest of the order goes through estimate.convert');
    assert.equal(((convert!.body as { input?: { partCents?: number } }).input || {}).partCents, 60001, 'the rest, as cents');
  });

  test('leaving the order invoice with a part chosen asks first (I-07)', () => {
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ estimates: [order()], invoices: [], payments: [], customers: [] });
    stubServer();
    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));

    const realConfirm = window.confirm;
    let asked = 0;
    try {
      window.confirm = () => { asked += 1; return false; };
      fireEvent.click(screen.getByLabelText('A percentage of the order'));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      assert.equal(asked, 1, 'the guard asks');
      assert.ok(screen.getByRole('heading', { name: 'Invoice order EST-12' }), 'refused: the draft stays');

      window.confirm = () => { asked += 1; return true; };
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      assert.equal(asked, 2);
      assert.equal(screen.queryByRole('heading', { name: 'Invoice order EST-12' }), null, 'confirmed: it closes');
    } finally {
      window.confirm = realConfirm;
    }

    // An untouched dialog closes without a question.
    fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
    window.confirm = () => { throw new Error('must not ask when nothing changed'); };
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    } finally {
      window.confirm = realConfirm;
    }
    assert.equal(screen.queryByRole('heading', { name: 'Invoice order EST-12' }), null);
  });

  test('a viewer sees the orders but gets no Order or Invoice; Declined closes a quote', async () => {
    setComponentWorkspace('viewer');
    useLedgerStore.setState({ estimates: [order(), order({ id: 'q2', number: 'EST-13', orderedAt: undefined, status: 'sent' })], invoices: [], payments: [], customers: [] });
    stubServer();
    const view = render(<EstimatesView />);
    assert.equal(screen.queryByRole('button', { name: /^Invoice order/ }), null);
    assert.equal(screen.queryByRole('button', { name: /^Make it an order/ }), null);
    view.unmount();
    setComponentWorkspace('accountant');
    const calls = stubServer();
    render(<EstimatesView />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark as declined: estimate EST-13' })); });
    await waitFor(() => assert.ok(written(calls, 'estimates').some(d => d.status === 'declined')));
    fireEvent.click(screen.getByRole('button', { name: 'Quotes (1)' }));
    assert.doesNotMatch(document.body.textContent || '', /#EST-12/);
    assert.match(document.body.textContent || '', /#EST-13/);
  });

  // #1333 P1: a legacy quote carries no currency. In a JPY or KWD book the draft must come out
  // labelled with the books' currency and the estimate's OWN minor units — relabelled, never rescaled.
  for (const [book, total, lineSpecs] of [
    ['JPY', 123_456, [['Delivery', 1, 80_000], ['Install', 1, 43_456]]],
    ['KWD', 98_765, [['Delivery', 1, 50_000], ['Install', 1, 48_765]]],
  ] as const) {
    test(`a legacy quote with no currency converts in a ${book} book without rescaling its minor units`, async () => {
      setComponentWorkspace('owner', book);
      const legacyQuote = order({
        orderedAt: undefined, status: 'sent', amountCents: total,
        lines: lineSpecs.map(([description, quantity, unitPriceCents]) => ({ description, quantity, unitPriceCents, amountCents: unitPriceCents })),
      });
      useLedgerStore.setState({ estimates: [legacyQuote], invoices: [], payments: [], customers: [] });
      const calls = stubServer(`INV-${book}`);
      render(<EstimatesView />);
      fireEvent.click(screen.getByRole('button', { name: 'Convert to invoice' }));
      await waitFor(() => assert.ok(written(calls, 'invoices').length, 'one estimate.convert carries the draft'));
      const drafts = written(calls, 'invoices');
      assert.equal(drafts.length, 1, 'one request, one draft');
      const draft = drafts[0];
      assert.equal(draft.currency, book, 'the draft is labelled with the books currency');
      assert.equal(draft.amountCents, total, 'the total is the estimate’s own minor units');
      assert.equal((draft.items as Array<{ amountCents: number }>).reduce((sum, item) => sum + item.amountCents, 0), total,
        'line totals add up untouched');
      assert.deepEqual((draft.items as Array<{ quantity: number; rateCents: number; amountCents: number }>).map(i => [i.quantity, i.rateCents, i.amountCents]),
        lineSpecs.map(([, quantity, rateCents]) => [quantity, rateCents, rateCents]), 'every line is copied, not converted');
    });
  }
});


// Additional books coverage; the historical USD worked examples above remain unchanged.
for (const { currency, money } of currencyBookCases) {
  test(`${currency} order totals and remaining balance use the books precision`, () => {
    forgetKeptLists();
    setComponentWorkspace('owner', currency);
    markComponentCollectionsLoaded('estimates', 'customers', 'payments', 'invoices');
    const matrixOrder = { ...order({ amountCents: 13345 }), currency };
    useLedgerStore.setState({ estimates: [matrixOrder],
      invoices: [invoice('matrix-inv', 1000, { currency })], payments: [], customers: [] });
    const realFetch = globalThis.fetch; globalThis.fetch = async () => Response.json([]);
    try {
      render(<EstimatesView />);
      assert.ok(document.body.textContent?.includes(`${money} left to invoice`));
      fireEvent.click(screen.getByRole('button', { name: 'Invoice order EST-12' }));
      assert.ok(screen.getByRole('button', { name: `Create ${money} invoice` }));
    } finally { cleanup(); globalThis.fetch = realFetch; }
  });
}
