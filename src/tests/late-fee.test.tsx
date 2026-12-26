/** EASE P-2: a late fee uses the person's own terms, becomes an invoice of its own, and never counts the same days twice. */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { feesFor, lastTerms, lateDaysToCharge, lateFeeCents, lateFeeMark, sameDaysCharged } from '../areas/sales/domain/lateFee';
import { LateFeeOffer } from '../areas/sales/ui/LateFeeOffer';
import { addDaysYMD, workspaceToday } from '../lib/calendarDate';
import { getCurrencyDivisor } from '../lib/moneyFormat';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { Invoice } from '../types';
import { makeInvoice } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';

const TODAY = '2026-12-26';
const late = (over: Partial<Invoice> = {}): Invoice => makeInvoice({ id: 'i1', number: 'INV-1', customerId: 'c1', status: 'overdue', date: '2026-10-01', dueDate: '2026-10-27',
  amountCents: 100_000, currency: 'USD', exchangeRate: 1, ...over });
const fee = (id: string, through: string, over: Partial<Invoice> = {}, terms = { yearlyBps: 1200, fixedCents: 4000 }): Invoice =>
  late({ id, number: id, status: 'sent', amountCents: 5973, date: through, dueDate: through, metadata: { lateFee: { invoiceId: 'i1', from: '2026-10-27', through, ...terms } }, ...over });

describe('the figures', () => {
  test('simple interest on what is owed, for the days after the due day, plus the fixed amount', () => {
    const days = lateDaysToCharge(late(), [], TODAY);
    assert.deepEqual(days, { from: '2026-10-27', through: TODAY, days: 60, parts: [{ from: '2026-10-27', days: 60, openCents: 100_000 }] });
    assert.equal(lateFeeCents(days!, { yearlyBps: 1200, fixedCents: 0 }), 1973); // 1,000.00 × 12% × 60 / 365
    assert.equal(lateFeeCents(days!, { yearlyBps: 0, fixedCents: 4000 }), 4000);
    assert.equal(lateFeeCents(days!, { yearlyBps: 1200, fixedCents: 4000 }), 5973);
  });
  test('days already charged are left out; a cancelled fee gives them back', () => {
    assert.deepEqual(lateDaysToCharge(late(), [fee('F1', '2026-12-01')], TODAY), { from: '2026-12-01', through: TODAY, days: 25, parts: [{ from: '2026-12-01', days: 25, openCents: 100_000 }] });
    assert.equal(lateDaysToCharge(late(), [fee('F1', '2026-12-01', { status: 'void' })], TODAY)?.days, 60);
    assert.equal(lateDaysToCharge(late(), [fee('F1', TODAY)], TODAY)?.days, 0);
    assert.deepEqual(feesFor('i1', [fee('F1', '2026-11-01'), fee('F2', '2026-12-01')]).map(f => f.invoice.id), ['F2', 'F1']);
  });
  test('when an earlier fee is cancelled its days come back first, then the days after the later fee', () => {
    const second = fee('F2', '2026-12-20', { metadata: { lateFee: { invoiceId: 'i1', from: '2026-12-01', through: '2026-12-20', yearlyBps: 1200, fixedCents: 0 } } });
    const range = (list: Invoice[]) => { const free = lateDaysToCharge(late(), list, TODAY)!; return [free.from, free.through, free.days]; };
    assert.deepEqual(range([fee('F1', '2026-12-01'), second]), ['2026-12-20', TODAY, 6]);
    assert.deepEqual(range([fee('F1', '2026-12-01', { status: 'void' }), second]), ['2026-10-27', '2026-12-01', 35]);
    assert.deepEqual(range([fee('F3', '2026-12-01'), second]), ['2026-12-20', TODAY, 6]);
  });
  test('a part held back counts from its own day; one without a day not at all', () => {
    const held = (retainageDueDate?: string) => lateDaysToCharge(late({ retainageCents: 20_000, metadata: { retainageDueDate } }), [], TODAY)!;
    assert.deepEqual(held('2026-12-16').parts, [{ from: '2026-10-27', days: 60, openCents: 80_000 }, { from: '2026-12-16', days: 10, openCents: 20_000 }]);
    assert.equal(lateFeeCents(held('2026-12-16'), { yearlyBps: 1200, fixedCents: 0 }), 1644);
    assert.equal(lateFeeCents(held(), { yearlyBps: 1200, fixedCents: 0 }), 1578);
  });
  test('a draft fee charges nothing yet; two issued fees may not share a day', () => {
    const draft = fee('F1', '2026-12-01', { status: 'draft' });
    assert.equal(lateDaysToCharge(late(), [draft], TODAY)?.days, 60);
    assert.equal(sameDaysCharged(draft, [draft, fee('F2', TODAY)])?.id, 'F2');
    assert.equal(sameDaysCharged(draft, [draft, fee('F2', TODAY, { status: 'void' }), fee('F3', TODAY, { status: 'draft' })]), null);
    const next = late({ id: 'F4', metadata: { lateFee: { invoiceId: 'i1', from: '2026-12-01', through: TODAY, yearlyBps: 0, fixedCents: 100 } } });
    assert.equal(sameDaysCharged(next, [fee('F1', '2026-12-01')]), null, 'the days after');
  });
  test('no fee before the day, on a draft, a paid or a cancelled invoice, or on a fee itself', () => {
    assert.equal(lateDaysToCharge(late({ dueDate: TODAY }), [], TODAY), null);
    for (const status of ['draft', 'paid', 'void', 'cancelled', 'rejected'] as const) assert.equal(lateDaysToCharge(late({ status: status as Invoice['status'] }), [], TODAY), null, status);
    assert.equal(lateDaysToCharge(late({ amountPaidCents: 100_000 }), [], TODAY), null);
    assert.equal(lateDaysToCharge(fee('F1', '2026-11-01'), [], TODAY), null);
  });
  test('the terms last used come back; a fixed amount only in the same currency', () => {
    const list = [fee('F1', '2026-11-01', {}, { yearlyBps: 800, fixedCents: 100 }), fee('F2', '2026-12-01')];
    assert.deepEqual(lastTerms(list, 'USD'), { yearlyBps: 1200, fixedCents: 4000 });
    assert.deepEqual(lastTerms(list, 'EUR'), { yearlyBps: 1200, fixedCents: 0 });
    assert.equal(lastTerms([late()], 'USD'), null);
    assert.equal(lateFeeMark({ metadata: { lateFee: { invoiceId: 'i1', from: '2026-10-01', through: '2026-11-01', yearlyBps: -1, fixedCents: 0 } } }), null);
  });
});

describe('on the invoice page', () => {
  const currency = process.env.LF_TEST_CURRENCY || 'USD';
  const unit = getCurrencyDivisor(currency);
  beforeEach(() => {
    setComponentWorkspace('owner');
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({ invoices: [], truncatedCollections: {}, accounts: [
      { id: 'a1', code: '4000', name: 'Repair income', type: 'revenue', category: 'Revenue' }, { id: 'a2', code: '4900', name: 'Interest and late fees', type: 'revenue', category: 'Revenue' },
    ] } as never);
  });
  afterEach(cleanup);
  const open = (over: Partial<Invoice> = {}) => {
    const today = workspaceToday();
    const drafts: Array<Partial<Invoice>> = [];
    const invoice = late({ currency, amountCents: 1000 * unit, dueDate: addDaysYMD(today, -73), ...over });
    render(<LateFeeOffer invoice={invoice} currency={currency} canEdit onPrepare={d => drafts.push(d)} />);
    return { drafts, today };
  };

  test('nothing is suggested until the person fills in the terms; then the invoice opens filled in', () => {
    const { drafts, today } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Add late fee' }));
    assert.equal((screen.getByLabelText('Percent a year') as HTMLInputElement).value, '');
    assert.equal((screen.getByRole('button', { name: 'Open the invoice' }) as HTMLButtonElement).disabled, true);
    fireEvent.change(screen.getByLabelText('Percent a year'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(`Fixed amount (${currency})`), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open the invoice' }));
    const [draft] = drafts;
    assert.equal(draft.items?.[0].amountCents, 25 * unit); // 1,000 × 10% × 73 / 365 = 20, and 5
    assert.equal(draft.items?.[0].accountId, 'a2');
    assert.deepEqual([draft.customerId, draft.currency, draft.date, draft.dueDate, draft.taxRate], ['c1', currency, today, today, 0]);
    assert.deepEqual((draft.metadata as Record<string, unknown>).lateFee, { invoiceId: 'i1', from: addDaysYMD(today, -73), through: today, yearlyBps: 1000, fixedCents: 5 * unit });
    assert.match(draft.items?.[0].description || '', /^Late fee for invoice INV-1, .*10% a year$/);
  });
  test('a fixed amount written with an exponent makes no fee and does not break the window', () => {
    render(<LateFeeOffer invoice={late({ currency, dueDate: addDaysYMD(workspaceToday(), -60) })} currency={currency} canEdit onPrepare={() => assert.fail('no fee')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add late fee' }));
    for (const value of ['1e3', '1e-3']) {
      fireEvent.change(document.getElementById('late-fee-fixed')!, { target: { value } });
      assert.equal(screen.getByRole<HTMLButtonElement>('button', { name: 'Open the invoice' }).disabled, true, value);
    }
  });
  test('a percent that is not one is refused in words', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add late fee' }));
    fireEvent.change(screen.getByLabelText('Percent a year'), { target: { value: 'ten' } });
    assert.ok(screen.getByText('Type a percent such as 8 or 8.5.'));
    assert.equal((screen.getByRole('button', { name: 'Open the invoice' }) as HTMLButtonElement).disabled, true);
  });
  test('a fee made earlier is shown, and its percent (not its fixed amount) is offered again', () => {
    useLedgerStore.setState({ invoices: [fee('F1', addDaysYMD(workspaceToday(), -10), { currency, metadata: { lateFee: { invoiceId: 'i1', from: addDaysYMD(workspaceToday(), -73), through: addDaysYMD(workspaceToday(), -10), yearlyBps: 1200, fixedCents: 4000 } } })] } as never);
    open();
    assert.ok(screen.getByRole('button', { name: /^F1: / }));
    fireEvent.click(screen.getByRole('button', { name: 'Add late fee' }));
    assert.equal((screen.getByLabelText('Percent a year') as HTMLInputElement).value, '12');
    assert.equal((screen.getByLabelText(`Fixed amount (${currency})`) as HTMLInputElement).value, '');
    assert.ok(screen.getByText(/10 late days to count/));
  });
});
