/**
 * Milestone billing (V-09): a schedule on a sales order that adds up to 100% at most; the next one
 * not invoiced; due ones; in the order's Invoice dialog, setting the schedule, invoicing the next
 * milestone (its percentage) and marking it invoiced.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { dueMilestones, milestonesProblem, nextMilestone, type Milestone } from '../lib/milestones';
import OrderInvoiceDialog from '../components/sales/OrderInvoiceDialog';
import { orderProgress, type OrderPart } from '../lib/salesOrders';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import type { Estimate } from '../types';

const ms = (fields: Partial<Milestone>): Milestone => ({ id: 'm', label: 'Halfway', percent: 40, ...fields });

describe('The schedule', () => {
  test('what it needs; the next one; the due ones', () => {
    assert.equal(milestonesProblem([ms({ id: 'a', label: 'Signing', percent: 30 }), ms({ id: 'b' }), ms({ id: 'c', label: 'End', percent: 30 })]), null);
    assert.match(String(milestonesProblem([ms({ percent: 60 }), ms({ id: 'b', percent: 50 })])), /110%/);
    assert.match(String(milestonesProblem([ms({ label: ' ' })])), /name/);
    assert.match(String(milestonesProblem([ms({ percent: 0 })])), /above 0/);
    const list = [ms({ id: 'a', invoicedAt: '2026-10-01' }), ms({ id: 'b', due: '2026-10-05' }), ms({ id: 'c', due: '2026-12-01' })];
    assert.equal(nextMilestone(list)?.id, 'b');
    assert.deepEqual(dueMilestones(list, '2026-10-10').map(m => m.id), ['b']);
  });
});

describe('On screen', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('set the milestones, invoice the next one, and it is marked invoiced', async () => {
    setComponentWorkspace('owner');
    const estimate = { id: 'est1', number: 'EST-1', customerId: 'c1', customerName: 'Acme', status: 'accepted', orderedAt: '2026-10-01', amountCents: 100000, date: '2026-10-01', lines: [{ description: 'Kitchen', quantity: 1, unitPriceCents: 100000, amountCents: 100000 }] } as unknown as Estimate;
    const writes: Array<{ input?: { id?: string; milestones?: Milestone[]; invoicedMilestoneId?: string } }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      // the schedule is part of the quote's terms, so it goes through estimate.save
      if (String(input).includes('/commands/estimate.save') && typeof init?.body === 'string') writes.push(JSON.parse(init.body));
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const parts: Array<{ part: OrderPart; milestoneId?: string }> = [];
    render(<OrderInvoiceDialog estimate={estimate} progress={orderProgress(estimate, [])} currency="USD" onCreate={async (part, milestoneId) => { parts.push({ part, milestoneId }); }} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Set milestones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a milestone' }));
    fireEvent.change(screen.getByLabelText('Milestone 1 name'), { target: { value: 'Signing' } });
    fireEvent.change(screen.getByLabelText('Milestone 1 percentage'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a milestone' }));
    fireEvent.change(screen.getByLabelText('Milestone 2 name'), { target: { value: 'The rest' } });
    fireEvent.change(screen.getByLabelText('Milestone 2 percentage'), { target: { value: '80' } });
    assert.match(screen.getByRole('status').textContent || '', /110%/);
    fireEvent.change(screen.getByLabelText('Milestone 2 percentage'), { target: { value: '70' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save milestones' })); });
    await waitFor(() => assert.equal(writes.length, 1));
    assert.deepEqual((writes[0].input?.milestones || []).map(m => [m.label, m.percent]), [['Signing', 30], ['The rest', 70]]);
    fireEvent.click(screen.getByRole('button', { name: /Invoice the next milestone: Signing \(30%\)/ }));
    assert.equal((screen.getByLabelText('Percentage of the order') as HTMLInputElement).value, '30');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create .*300\.00 invoice/ })); });
    const schedule = writes[0].input?.milestones as Milestone[];
    assert.deepEqual(parts, [{ part: { mode: 'percent', percent: 30 }, milestoneId: schedule[0].id }],
      'the chosen milestone travels with the one invoice request');
    assert.equal(writes.length, 1, 'no second estimate.save request marks the milestone');
  });

  test('a reopened pending attempt retries its original payload after invoices refresh and locks a different selection', async () => {
    setComponentWorkspace('owner');
    const estimate = { id: 'est1', number: 'EST-1', customerId: 'c1', customerName: 'Acme', status: 'accepted', orderedAt: '2026-10-01', amountCents: 250000, date: '2026-10-01',
      lines: [{ description: 'Kitchen', quantity: 1, unitPriceCents: 250000, amountCents: 250000 }] } as unknown as Estimate;
    const originalProgress = orderProgress(estimate, []);
    const committedInvoice = { id: 'invoice-r1', workspaceId: 'component-workspace', amountCents: 250000, status: 'draft', metadata: { convertedFromEstimateId: 'est1' } } as never;
    const currentProgress = orderProgress(estimate, [committedInvoice]);
    const retried: OrderPart[] = [];
    let closed = false;
    render(<OrderInvoiceDialog estimate={estimate} progress={currentProgress} currency="USD"
      pendingAttempt={{ selection: { mode: 'rest' }, cents: 250000, progress: originalProgress,
        invoice: { number: 'INV-ORIGINAL', items: [{ id: 'saved-line', description: 'Original attempt payload', quantity: 1, amountCents: 250000 }] } }}
      onCreate={async part => { retried.push(part); }} onClose={() => { closed = true; }} />);
    assert.equal(currentProgress.leftCents, 0, 'the invoice subscription already reflects the committed attempt');
    assert.ok(screen.getByText('Original attempt payload'), 'the preview is the exact saved request, not a recomputed remainder');
    assert.equal((screen.getByRole('radio', { name: /All that is left/ }) as HTMLInputElement).disabled, true,
      'a pending attempt cannot be silently changed to another selection');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create .*2,500\.00 invoice/ })); });
    assert.deepEqual(retried, [{ mode: 'rest' }]);
    assert.equal(closed, true, 'a successful replay resolves and closes the attempt');
  });

  test('a failed invoice shows a plain message, leaves the dialog open and records no milestone; a second press sends the same request', async () => {
    setComponentWorkspace('owner');
    const estimate = { id: 'est1', number: 'EST-1', customerId: 'c1', customerName: 'Acme', status: 'accepted', orderedAt: '2026-10-01', amountCents: 100000, date: '2026-10-01',
      lines: [{ description: 'Kitchen', quantity: 1, unitPriceCents: 100000, amountCents: 100000 }],
      milestones: [{ id: 'm1', label: 'Signing', percent: 30 }] } as unknown as Estimate;
    const writes: Array<{ input?: { id?: string; milestones?: Milestone[]; invoicedMilestoneId?: string } }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/commands/estimate.save') && typeof init?.body === 'string') writes.push(JSON.parse(init.body));
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    let closed = false;
    const calls: Array<{ part: OrderPart; milestoneId?: string }> = [];
    render(<OrderInvoiceDialog estimate={estimate} progress={orderProgress(estimate, [])} currency="USD"
      onCreate={async (part, milestoneId) => { calls.push({ part, milestoneId }); throw new Error('The invoice was not made. Try again.'); }}
      onClose={() => { closed = true; }} />);
    fireEvent.click(screen.getByRole('button', { name: /Invoice the next milestone: Signing \(30%\)/ }));
    assert.equal((screen.getByLabelText('Percentage of the order') as HTMLInputElement).value, '30');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create .*300\.00 invoice/ })); });
    assert.equal(closed, false, 'a failed invoice does not close the dialog');
    assert.equal(writes.length, 0, 'no milestone was marked invoiced');
    assert.match(screen.getByRole('alert').textContent || '', /invoice was not made/i, 'the dialog says the invoice failed');
    assert.ok(screen.queryByRole('button', { name: /Create .*300\.00 invoice/ }), 'the dialog is still open with the part chosen');

    // a second press repeats the same request (same part and milestone); the server replays it, never a second invoice
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create .*300\.00 invoice/ })); });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0], 'the second press sends the same part and milestone');
    assert.deepEqual(calls[0], { part: { mode: 'percent', percent: 30 }, milestoneId: 'm1' });
    assert.equal(writes.length, 0, 'still no separate milestone write');
  });
});
