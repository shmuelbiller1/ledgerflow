/**
 * D-38: charts for tax (src/areas/tax/domain/taxCharts.ts, TaxChart.tsx on the tax return, Sales tax by place and Vendor
 * withholding). The builders only regroup figures the screens already work out; the figures below are worked by hand.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { periodMonths, salesTaxByState, vatToPayByMonth, withholdingByMonth } from '../areas/tax/domain/taxCharts';
import type { TaxableDocument } from '../lib/taxReturnDocs';
import VendorWithholdingView from '../components/reporting/VendorWithholdingView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Payment } from '../types';

globalThis.ResizeObserver = window.ResizeObserver; // recharts measures its box

const doc = (id: string, date: string, currency: string, exchangeRate: number, amountCents: number, taxAmountCents: number, status: string): TaxableDocument => ({
  id, date, status, currency, exchangeRate, amountCents, taxAmountCents, taxVersion: 2, taxTreatment: 'standard',
  taxBreakdown: [{ name: 'VAT', rate: 10, taxCents: taxAmountCents }],
} as TaxableDocument);

describe('D-38 the chart figures', () => {
  test('the months a period touches, clipped to it, and only the latest 24', () => {
    assert.deepEqual(periodMonths('2026-11-15', '2027-02-03'), [
      { month: '2026-11', start: '2026-11-15', end: '2026-11-30' },
      { month: '2026-12', start: '2026-12-01', end: '2026-12-31' },
      { month: '2027-01', start: '2027-01-01', end: '2027-01-31' },
      { month: '2027-02', start: '2027-02-01', end: '2027-02-03' },
    ]);
    assert.equal(periodMonths('2028-02-01', '2028-02-29')[0].end, '2028-02-29', 'a leap February');
    const long = periodMonths('2024-01-01', '2026-06-30');
    assert.deepEqual([long.length, long[0].month, long[23].month], [24, '2024-07', '2026-06']);
    assert.deepEqual(periodMonths('2026-03-01', '2026-02-01'), []);
    assert.deepEqual(periodMonths('2026-3-1', '2026-04-01'), []);
  });

  // CodeRabbit on #1170: dates typed at the edges of the calendar must not crash the tax return while it is edited
  test('the edges of the calendar: four-digit years, no step past December 9999, withholding before 1900 left out', () => {
    const early = periodMonths('0001-01-01', '0001-03-15');
    assert.deepEqual(early.map(m => [m.month, m.start, m.end]), [['0001-01', '0001-01-01', '0001-01-31'], ['0001-02', '0001-02-01', '0001-02-28'], ['0001-03', '0001-03-01', '0001-03-15']]);
    const wide = periodMonths('0001-01-01', '2026-12-31');
    assert.deepEqual([wide.length, wide[0].month, wide[23].month], [24, '2025-01', '2026-12'], 'the latest 24, without walking 25,000 months');
    assert.deepEqual(periodMonths('9999-12-01', '9999-12-31'), [{ month: '9999-12', start: '9999-12-01', end: '9999-12-31' }]);
    assert.doesNotThrow(() => vatToPayByMonth({ invoices: [], bills: [] }, '0001-01-01', '2026-12-31', 'USD', () => true));
    // the window ending January 1900 has only that month in the supported calendar: one row, no throw
    const start = withholdingByMonth([], 'w', '1900-01', 'ILS');
    assert.deepEqual(start.rows.map(row => [row.label, row.withheld]), [['1900-01', 0]]);
    assert.equal(withholdingByMonth([], 'w', '2026-06', 'ILS').rows.length, 12, 'an ordinary window keeps twelve months');
  });

  test('VAT to pay by month: box 5 of each month, documents in JPY and KWD measured in USD', () => {
    // 15 May – 10 Jul 2026, book in USD
    //   May: invoice $120.00 incl. $20.00 tax (20 May) → 2,000 cents; the invoice of 10 May is before the period
    //   Jun: invoice ¥11,000 incl. ¥1,000 at 0.0067 → $6.70 = 670; bill KWD 110.000 incl. 10.000 at 3.25 → $32.50 = 3,250
    //        670 − 3,250 = −2,580 (to reclaim)
    //   Jul: bill $33.00 incl. $3.00 (5 Jul) → −300; the invoice of 20 Jul is after the period
    const documents = {
      invoices: [
        doc('may-early', '2026-05-10', 'USD', 1, 5500, 500, 'sent'),
        doc('may', '2026-05-20', 'USD', 1, 12000, 2000, 'sent'),
        doc('jun-jpy', '2026-06-15', 'JPY', 0.0067, 11000, 1000, 'sent'),
        doc('jul-late', '2026-07-20', 'USD', 1, 9999, 909, 'sent'),
      ],
      bills: [
        doc('jun-kwd', '2026-06-16', 'KWD', 3.25, 110000, 10000, 'approved'),
        doc('jul', '2026-07-05', 'USD', 1, 3300, 300, 'approved'),
      ],
    };
    assert.deepEqual(vatToPayByMonth(documents, '2026-05-15', '2026-07-10', 'USD', () => true).map(row => [row.label, row.net]), [
      ['2026-05', 2000], ['2026-06', -2580], ['2026-07', -300],
    ]);
  });

  test('sales tax by state: the counties and cities under a state added up, largest first', () => {
    const rows = [
      { country: 'US', state: 'NY', taxCollectedCents: 887 }, // Brooklyn
      { country: 'US', state: 'CA', taxCollectedCents: 950 },
      { country: 'US', state: 'NY', taxCollectedCents: 870 }, // Buffalo
      { country: 'IL', state: '', taxCollectedCents: 1700 },
      { country: 'US', state: 'WA', taxCollectedCents: 950 },
    ];
    assert.deepEqual(salesTaxByState(rows, country => `${country}, no state`).map(row => [row.label, row.tax]), [
      ['NY, US', 1757], ['IL, no state', 1700], ['CA, US', 950], ['WA, US', 950],
    ]);
  });

  test('withholding by month: twelve months up to the chosen one, in the book currency, unreadable payments flagged', () => {
    const payment = (id: string, date: string, amountCents: number, withheldCents: number, extra: Partial<Payment> = {}): Payment => ({
      id, uid: 'u', workspaceId: 'w', direction: 'made', contactId: `v-${id}`, contactName: id, date, amountCents, withheldCents,
      currency: 'ILS', exchangeRate: 1, method: 'bank_transfer', depositAccountId: 'bank', allocations: [], unappliedCents: 0, status: 'posted', createdAt: `${date}T09:00:00Z`, ...extra,
    } as Payment);
    // ILS book: Jan ₪300.00 with ₪15.00 withheld; Mar ₪1,000.00 with ₪50.00 and ₪200.00 with ₪10.00 → 6,000 agorot
    const payments = [
      payment('jan', '2026-01-12', 30000, 1500),
      payment('mar-a', '2026-03-03', 100000, 5000),
      payment('mar-b', '2026-03-28', 20000, 1000),
      payment('usd', '2026-03-04', 9000, 0, { currency: 'USD', exchangeRate: 3.7 }),
      payment('other-books', '2026-03-05', 100000, 9999, { workspaceId: 'x' }),
      payment('draft', '2026-03-06', 100000, 7777, { status: 'draft' }),
      payment('too-much', '2026-02-10', 1000, 1000),
    ];
    const ils = withholdingByMonth(payments, 'w', '2026-03', 'ILS', 3);
    assert.deepEqual(ils.rows.map(row => [row.label, row.withheld]), [['2026-01', 1500], ['2026-02', 0], ['2026-03', 6000]]);
    assert.equal(ils.incomplete, true, 'the February payment withholding all of it cannot be read');
    assert.equal(withholdingByMonth(payments, 'w', '2026-03', 'ILS').rows.length, 12);
    assert.equal(withholdingByMonth(payments, 'w', '2026-01', 'ILS').rows[0].label, '2025-02', 'across the year end');
    // KWD book: KWD 1.250 with 0.063 withheld in December, 0.500 with 0.025 in January → 63 and 25 fils
    const kwd = withholdingByMonth([
      payment('dec', '2025-12-31', 1250, 63, { currency: 'KWD' }),
      payment('jan-kwd', '2026-01-01', 500, 25, { currency: 'KWD' }),
    ], 'w', '2026-01', 'KWD', 2);
    assert.deepEqual(kwd.rows.map(row => [row.label, row.withheld]), [['2025-12', 63], ['2026-01', 25]]);
    assert.equal(kwd.incomplete, false);
    assert.deepEqual(withholdingByMonth(payments, 'w', '2026-13', 'ILS'), { rows: [], incomplete: false });
  });
});

describe('D-38 on Vendor withholding', () => {
  beforeEach(() => { setComponentWorkspace('owner', 'USD'); markComponentCollectionsLoaded('payments'); });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('the chart shows each month’s withholding, the same as the table for the chosen month', () => {
    const base = { uid: 'test-user', workspaceId: 'component-workspace', direction: 'made', currency: 'USD', exchangeRate: 1, method: 'bank_transfer', depositAccountId: 'bank', allocations: [], unappliedCents: 0, status: 'posted' };
    useLedgerStore.setState({ payments: [
      { ...base, id: 'a', contactId: 'v1', contactName: 'Acme', date: '2024-01-15', amountCents: 20000, withheldCents: 1000, withholdingCertificate: 'W-1', createdAt: '2024-01-15T00:00:00Z' },
      { ...base, id: 'b', contactId: 'v1', contactName: 'Acme', date: '2024-02-29', amountCents: 10000, withheldCents: 500, withholdingCertificate: 'W-2', createdAt: '2024-02-29T00:00:00Z' },
    ] as never });
    render(<VendorWithholdingView />);
    fireEvent.change(screen.getByLabelText('Payment month'), { target: { value: '2024-02' } });
    const chart = within(screen.getByTestId('tax-withholding-by-month')).getByRole('region', { name: 'Tax withheld by month' });
    fireEvent.click(within(chart).getByRole('button', { name: 'Table' }));
    const text = chart.textContent || '';
    assert.ok(text.includes('2024-01') && text.includes('$10.00'), 'January $10.00');
    assert.ok(text.includes('2024-02') && text.includes('$5.00'), 'February $5.00');
    assert.ok(text.includes('2023-03'), 'twelve months back');
  });

  // CodeRabbit on #1170: every month zero hides the chart, but a payment that could not be read must still be said
  test('no withholding in any month: no chart, and an unreadable payment is still reported', () => {
    const base = { uid: 'test-user', workspaceId: 'component-workspace', direction: 'made', currency: 'USD', exchangeRate: 1, method: 'bank_transfer', depositAccountId: 'bank', allocations: [], unappliedCents: 0, status: 'posted' };
    useLedgerStore.setState({ payments: [
      { ...base, id: 'ok', contactId: 'v1', contactName: 'Acme', date: '2024-06-10', amountCents: 20000, withheldCents: 0, createdAt: '2024-06-10T00:00:00Z' },
      { ...base, id: 'bad', contactId: 'v1', contactName: 'Acme', date: 'not a date', amountCents: 5000, withheldCents: 500, createdAt: '2024-02-10T00:00:00Z' },
    ] as never });
    render(<VendorWithholdingView />);
    fireEvent.change(screen.getByLabelText('Payment month'), { target: { value: '2024-06' } });
    assert.equal(screen.queryByTestId('tax-withholding-by-month'), null, 'nothing withheld: no chart');
    assert.ok(screen.getByText('Some vendor payments in the last 12 months could not be read, so they are not counted by month.'));
  });
});

