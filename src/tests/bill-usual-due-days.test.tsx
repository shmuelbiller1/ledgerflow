/**
 * I-23 (owner, 5 Oct: help while typing): a new bill falls due as many days after its date as the
 * vendor's latest bill did, until the person types a due date; changing the bill date moves it along.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import BillModal from '../components/purchases/BillModal';
import { addCalendarDays, usualDueDaysForVendor } from '../lib/documentDefaults';
import { draftKey } from '../hooks/useFormDraft';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Bill, Workspace } from '../types';
import { makeChartAccount, makeVendor } from './fixtures';

const bill = (id: string, vendorId: string, date: string, dueDate: string, status: Bill['status'] = 'pending') => ({ id, vendorId, date, dueDate, status }) as Bill;

describe('the vendor\'s usual gap', () => {
  test('from the latest bill that counts; void, draft, cancelled and rejected ones do not', () => {
    const bills = [
      bill('a', 'v1', '2026-09-01', '2026-09-15'),
      bill('b', 'v1', '2026-10-01', '2026-10-31'),
      bill('c', 'v1', '2026-11-01', '2026-11-02', 'void'),
      bill('d', 'v1', '2026-11-05', '2026-11-06', 'draft'),
      bill('e', 'v2', '2026-11-10', '2026-11-20'),
    ];
    assert.equal(usualDueDaysForVendor(bills, 'v1'), 30);
    assert.equal(usualDueDaysForVendor(bills, 'v2'), 10);
    assert.equal(usualDueDaysForVendor(bills, 'v3'), null, 'no bill yet');
  });

  test('due on the bill date counts (0); a due date before the date, missing, or over a year later does not', () => {
    assert.equal(usualDueDaysForVendor([bill('a', 'v1', '2026-10-01', '2026-10-01')], 'v1'), 0);
    assert.equal(usualDueDaysForVendor([bill('a', 'v1', '2026-10-01', '2026-09-30')], 'v1'), null);
    assert.equal(usualDueDaysForVendor([bill('a', 'v1', '2026-10-01', '')], 'v1'), null);
    assert.equal(usualDueDaysForVendor([bill('a', 'v1', '2025-01-01', '2026-06-01')], 'v1'), null);
  });

  test('days are added by the calendar: month ends, leap day and the clock change stay put', () => {
    assert.equal(addCalendarDays('2026-01-31', 30), '2026-03-02');
    assert.equal(addCalendarDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addCalendarDays('2026-03-28', 2), '2026-03-30', 'across a daylight-saving change');
    assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addCalendarDays('not a date', 5), 'not a date');
  });
});

describe('Bill dialog', () => {
  const vendors = [makeVendor({ id: 'v1', name: 'Paper Co' }), makeVendor({ id: 'v2', name: 'New Co' })];
  const accounts = [makeChartAccount({ id: 'exp', name: 'Office supplies', type: 'expense' })];
  const open = (initialBill?: Partial<Bill>) => render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} initialBill={initialBill} />);
  const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

  beforeEach(() => {
    localStorage.clear();
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({ bills: [bill('old', 'v1', '2026-10-01', '2026-10-31')], transactions: [], taxRates: [] });
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('picking the vendor sets the due date 30 days after the bill date, and says why', () => {
    open();
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v1' } });
    assert.equal(value('Due Date'), '2027-01-03');
    assert.ok(screen.getByText("30 days after the bill date, like this vendor's last bill"));
  });

  test('changing the bill date moves the due date with it', () => {
    open();
    fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v1' } });
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-02-01' } });
    assert.equal(value('Due Date'), '2026-03-03');
  });

  test('a due date the person typed stays, whatever the bill date or vendor does next', () => {
    open();
    fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v1' } });
    fireEvent.change(screen.getByLabelText('Due Date'), { target: { value: '2026-12-25' } });
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-12-10' } });
    assert.equal(value('Due Date'), '2026-12-25');
    assert.equal(screen.queryByText(/like this vendor's last bill/), null);
  });

  test('a vendor with no bills yet, or an existing bill being edited, keeps its due date', () => {
    open();
    const before = value('Due Date');
    fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v2' } });
    assert.equal(value('Due Date'), before);
    cleanup();
    open({ id: 'b9', vendorId: 'v1', vendorName: 'Paper Co', date: '2026-11-01', dueDate: '2026-11-05', status: 'pending', splits: [] } as Partial<Bill>);
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-11-02' } });
    assert.equal(value('Due Date'), '2026-11-05');
  });
  test('a bill opened from a purchase order for the vendor is already due like their last bill (Codex on #1165)', () => {
    open({ vendorId: 'v1', vendorName: 'Paper Co', date: '2026-12-04', splits: [] } as Partial<Bill>);
    assert.equal(value('Due Date'), '2027-01-03');
    assert.ok(screen.getByText("30 days after the bill date, like this vendor's last bill"));
  });

  test('a due date the caller gave counts as chosen: it stays when the bill date changes, and no hint claims otherwise', () => {
    open({ vendorId: 'v1', vendorName: 'Paper Co', date: '2026-12-04', dueDate: '2026-12-20', splits: [] } as Partial<Bill>);
    assert.equal(value('Due Date'), '2026-12-20');
    assert.equal(screen.queryByText(/like this vendor's last bill/), null);
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-12-10' } });
    assert.equal(value('Due Date'), '2026-12-20');
  });

  test('a due date typed on one purchase-order bill does not stick to the next one (Codex on #1165)', () => {
    // the purchase-order screen keeps the dialog mounted between bills
    const modal = (isOpen: boolean, initialBill: Partial<Bill>) => <BillModal isOpen={isOpen} onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} initialBill={initialBill} />;
    const first = { vendorId: 'v1', vendorName: 'Paper Co', date: '2026-12-04', splits: [] } as Partial<Bill>;
    const { rerender } = render(modal(true, first));
    fireEvent.change(screen.getByLabelText('Due Date'), { target: { value: '2026-12-25' } });
    rerender(modal(false, first));
    const second = { vendorId: 'v1', vendorName: 'Paper Co', date: '2026-12-05', splits: [] } as Partial<Bill>;
    rerender(modal(true, second));
    assert.equal(value('Due Date'), '2027-01-04');
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-12-10' } });
    assert.equal(value('Due Date'), '2027-01-09');
  });

  const plant = (value: Record<string, unknown>) => localStorage.setItem(draftKey('bill', 'w1'), JSON.stringify({ savedAt: Date.now(), value }));
  const draftBill = { vendorId: 'v1', vendorName: 'Paper Co', date: '2026-12-04', dueDate: '2026-12-25', status: 'pending', amountCents: 0 };

  test('a restored draft keeps a due date the person typed (Codex on #1165)', async () => {
    plant({ bill: draftBill, splits: [], memo: '', repeat: '', dueTyped: true });
    open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    assert.equal(value('Due Date'), '2026-12-25');
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-12-10' } });
    assert.equal(value('Due Date'), '2026-12-25');
  });

  test('a draft saved before the flag existed is treated as chosen too', async () => {
    plant({ bill: draftBill, splits: [], memo: '', repeat: '' });
    open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-12-10' } });
    assert.equal(value('Due Date'), '2026-12-25');
  });
});
