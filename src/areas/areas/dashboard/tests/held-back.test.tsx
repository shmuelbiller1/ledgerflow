/** BI-07: one rule for what a customer holds back until the work is done: owed, with a due day of its own. Figures by hand. */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { cleanup, render, screen } from '@testing-library/react';
import { askableCents, heldBackCents, heldBackRows, openDueDay } from '../areas/sales/domain/heldBack';
import HeldBackView from '../areas/sales/ui/HeldBackView';
import { agingParts, computePartyAging, daysOverdue, partyStats } from '../lib/aging';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Bill, Invoice } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';

const invoice = (id: string, more: object = {}) => ({ id, number: id, workspaceId: 'w', customerId: 'c1', customerName: 'Quay club', status: 'partially_paid', currency: 'USD', date: '2026-01-05', dueDate: '2026-02-04', amountCents: 100_000, amountPaidCents: 0, retainageCents: 10_000, ...more }) as unknown as Invoice;
const left = { amountPaidCents: 90_000 }, on = (day: string) => ({ metadata: { retainageDueDate: day } });

describe('what is held back', () => {
  test('is settled last, and is asked for only from its day', () => {
    assert.deepEqual([0, 50_000, 90_000, 96_000, 100_000].map(paid => heldBackCents(invoice('a', { amountPaidCents: paid }))), [10_000, 10_000, 10_000, 4_000, 0]);
    assert.equal(askableCents(invoice('a'), '2026-03-01'), 90_000);
    assert.equal(askableCents(invoice('a', left), '2026-03-01'), 0);
    const dated = invoice('a', { ...left, ...on('2026-05-01') });
    assert.deepEqual(['2026-04-30', '2026-05-01'].map(day => askableCents(dated, day)), [0, 10_000]);
    assert.deepEqual([openDueDay(invoice('a')), openDueDay(invoice('a', left)), openDueDay(dated)], ['2026-02-04', '', '2026-05-01']);
    assert.deepEqual([daysOverdue(invoice('a', left), '2026-12-31'), daysOverdue(dated, '2026-05-04')], [0, 3]);
  });

  test('nothing changes for a document without it, nor for a bill', () => {
    const plain = invoice('a', { retainageCents: 0, amountPaidCents: 90_000 });
    assert.deepEqual([openDueDay(plain), askableCents(plain, '2026-01-01'), daysOverdue(plain, '2026-02-14')], ['2026-02-04', 10_000, 10]);
    const bill = { id: 'b', vendorId: 'v', dueDate: '2026-02-04', amountCents: 5_000, retainageCents: 5_000 } as unknown as Bill;
    assert.deepEqual([heldBackCents(bill), openDueDay(bill)], [0, '2026-02-04']);
    assert.deepEqual(agingParts(plain, -300, '2026-12-31', 'USD'), [{ cents: -300, days: 0 }], 'paid too much is not late');
  });

  test('the aging splits one invoice by day, also in another currency; the customer page agrees', () => {
    // €1,000.00 with €100.00 held back at 1.10: $990.00 is 60 days late on 5 April, $110.00 is not
    const euro = invoice('e', { currency: 'EUR', exchangeRate: 1.1 });
    const [row] = computePartyAging([{ id: 'c1', name: 'Quay club' }], [euro], 'customer', '2026-04-05', 'USD');
    assert.deepEqual([row.buckets.d31_60, row.buckets.current, row.total], [99_000, 11_000, 110_000]);
    const stats = partyStats([euro], [], 'customer', '2026-04-05', 'USD');
    assert.deepEqual([stats.outstandingCents, stats.overdueCents], [110_000, 99_000]);
  });
});

describe('the list', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, invoices: true, customers: true } }));
    useLedgerStore.setState({ customers: [], invoices: [invoice('N-1', left), invoice('N-2', { ...left, ...on('2020-01-10') }), invoice('N-3', on('2199-01-01')), invoice('N-4', { amountPaidCents: 100_000, status: 'paid' }), invoice('N-5', { currency: 'JPY', amountCents: 5_000, retainageCents: 500 }), invoice('N-6', { status: 'draft' })], truncatedCollections: {} } as never);
  });
  afterEach(cleanup);

  test('late ones first, those without a day last; a total for each currency', () => {
    assert.deepEqual(heldBackRows([invoice('x', on('2026-03-02')), invoice('y', on('2026-03-01')), invoice('z')], '2026-03-01').map(r => [r.invoice.id, r.state]), [['y', 'now'], ['x', 'later'], ['z', 'noDay']]);
    render(<HeldBackView />);
    const rows = screen.getAllByRole('row').slice(1).map(row => row.textContent || '');
    assert.match(rows[0], /N-2.*\$100\.00.*\$0\.00.*Late$/);
    assert.match(rows[1], /N-3.*\$900\.00.*Due later$/);
    assert.match(rows[2], /N-1.*Set the day it is due.*No day yet$/);
    assert.match(rows[3], /N-5.*¥500.*¥4,500/);
    assert.deepEqual(rows.slice(4), ['Total in JPY¥500¥500¥4,500', 'Total in USD$300.00$300.00$900.00']);
  });

  test('a viewer reads and sets no day', () => {
    setComponentWorkspace('viewer');
    render(<HeldBackView />);
    assert.equal(screen.queryByRole('button', { name: /Day the held-back part/ }), null);
  });
});
