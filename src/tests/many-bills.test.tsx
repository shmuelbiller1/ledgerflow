/** EASE P-8: many bills typed in rows: what a new row starts with, what is wrong with a row, and saving them one by one. */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { billOfRow, isEmptyRow, looksLikeRow, nextRow, rowProblem, withDate, withVendor, type BillRowBooks } from '../areas/purchases/domain/manyBills';
import BillModal from '../components/purchases/BillModal';
import ManyBillsDialog from '../areas/purchases/ui/ManyBillsDialog';
import { listFormDrafts } from '../lib/formDrafts';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Bill } from '../types';
import { makeChartAccount, makeVendor } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { inputMoney } from './helpers/currencyExpectations';

const HOME = process.env.LF_TEST_CURRENCY || 'USD';
const past = { id: 'b0', workspaceId: 'w1', vendorId: 'v1', vendorName: 'Paper Co', number: 'P-1', date: '2026-03-01', dueDate: '2026-03-15', amountCents: 5_000, status: 'pending', splits: [] } as unknown as Bill;
const vendors = [makeVendor({ id: 'v1', name: 'Paper Co', metadata: { documentDefaults: { accountId: 'exp' } }, defaultTaxCodeId: 'gst' } as never), makeVendor({ id: 'v2', name: 'Print House' }), makeVendor({ id: 'v3', name: 'Overseas', currency: HOME === 'EUR' ? 'GBP' : 'EUR' } as never)];
const accounts = [makeChartAccount({ id: 'exp', name: 'Office supplies', type: 'expense' }), makeChartAccount({ id: 'post', name: 'Postage', type: 'expense' })];
const books: BillRowBooks = { vendors, bills: [past], accounts, axes: [], nodes: [], rounding: 'half_up', home: HOME,
  taxCodes: [{ id: 'gst', name: 'GST', treatment: 'standard', components: [{ name: 'GST', rate: 10 }] } as never] };

test('a vendor brings its account, tax and usual days; the next row starts with the same day and vendor', () => {
  const first = withVendor(nextRow('2026-04-01'), 'v1', books);
  assert.deepEqual([first.accountId, first.taxCodeId, first.dueDate], ['exp', 'gst', '2026-04-15']);
  assert.equal(withDate(first, '2026-04-10', books).dueDate, '2026-04-24');
  assert.equal(withDate({ ...first, dueDate: '2026-05-01', dueTyped: true }, '2026-04-10', books).dueDate, '2026-05-01');
  const second = nextRow('2026-04-01', { ...first, number: 'P-2', amountCents: 900 });
  assert.deepEqual([second.vendorId, second.date, second.accountId, second.number, second.amountCents], ['v1', '2026-04-01', 'exp', '', 0]);
  assert.notEqual(second.operationId, first.operationId);
  assert.equal(isEmptyRow(second), true);
  assert.equal(withVendor({ ...first, accountId: 'post', accountPicked: true }, 'v2', books).accountId, 'post', 'an account somebody chose stays');
  assert.equal(withVendor(first, 'v2', books).accountId, '', 'the other vendor’s account does not');
});
test('what is wrong with a row, and a bill that looks like one there is', () => {
  const row = { ...withVendor(nextRow('2026-03-02'), 'v1', books), amountCents: 5_000 };
  assert.equal(rowProblem(row, books), null);
  assert.deepEqual([rowProblem({ ...row, vendorId: '' }, books), rowProblem({ ...row, vendorId: 'v3' }, books), rowProblem({ ...row, date: '2026-02-30' }, books), rowProblem({ ...row, accountId: 'x' }, books), rowProblem({ ...row, amountCents: 0 }, books)],
    ['vendor', 'currency', 'date', 'account', 'amount']);
  assert.equal(looksLikeRow(row, [row], books), 'P-1');
  assert.equal(looksLikeRow({ ...row, amountCents: 5_001 }, [row], books), null);
});
test('the bill of a row: tax is inside the amount, in the currency of the books', () => {
  const bill = billOfRow({ ...withVendor(nextRow('2026-04-01'), 'v1', books), amountCents: 11_000, description: ' Paper ' }, 'P-9', books);
  assert.deepEqual([bill.amountCents, bill.taxAmountCents, bill.currency, bill.exchangeRate, bill.status, bill.splits?.[0].description], [11_000, 1_000, HOME, 1, 'pending', 'Paper']);
});

const realFetch = globalThis.fetch;
type Sent = { bill: Record<string, unknown> };
let sent: Array<{ body: Sent; key: string | null }> = [];
let answer: (n: number) => Response | Error = () => Response.json({ status: 'success' });
beforeEach(() => {
  localStorage.clear();
  sent = [];
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('bills', 'vendors');
  useAuthStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, currency: HOME })) }));
  useLedgerStore.setState({ vendors, bills: [past], accounts, taxRates: [], dimensionNodes: [], truncatedCollections: {} } as never);
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}'));
    if (!body.bill && !body.input?.bill) return Response.json({ status: 'success', number: 'NEXT-1' });
    sent.push({ body: body.input ?? body, key: new Headers(init?.headers).get('Idempotency-Key') ?? String(url) });
    const said = answer(sent.length);
    if (said instanceof Error) throw said;
    return said;
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const row = (n: number) => within(screen.getByRole('group', { name: `Bill ${n}` }));
const type = (label: string, value: string, n: number) => fireEvent.change(row(n).getByLabelText(label), { target: { value } });

test('three rows, the second refused: two are saved, one stays with its reason and is sent anew', async () => {
  let closed = 0;
  answer = n => (n === 2 ? Response.json({ error: 'The month is closed' }, { status: 409 }) : Response.json({ status: 'success' }));
  render(<ManyBillsDialog onClose={() => { closed += 1; }} />);
  for (const [n, amount] of [[1, 1_000], [2, 2_000], [3, 3_000]]) {
    if (n === 1) type('Vendor', 'v1', 1);
    type('Number', `N-${n}`, n);
    type('Amount', inputMoney(amount), n);
    if (n < 3) fireEvent.keyDown(row(n).getByLabelText('Amount'), { key: 'Enter' });
  }
  assert.equal(row(3).getByLabelText<HTMLSelectElement>('Vendor').value, 'v1');
  assert.equal(listFormDrafts(useAuthStore.getState().user?.uid, useAuthStore.getState().currentWorkspaceId)[0]?.form, 'bills');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save all' })); });
  await waitFor(() => assert.ok(screen.getByRole('alert')));
  assert.match(screen.getByRole('alert').textContent || '', /month is closed/);
  assert.deepEqual(sent.map(s => [s.body.bill.number, s.body.bill.amountCents]), [['N-1', 1_000], ['N-2', 2_000], ['N-3', 3_000]]);
  assert.equal(screen.getAllByRole('group').length, 1);
  assert.equal(closed, 0);
  type('Bill Date', '2026-04-02', 1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save all' })); });
  await waitFor(() => assert.equal(closed, 1));
  assert.equal(sent[3].body.bill.date, '2026-04-02');
  assert.notEqual(sent[3].key, sent[1].key);
  assert.equal(listFormDrafts(useAuthStore.getState().user?.uid, useAuthStore.getState().currentWorkspaceId).length, 0);
});
test('an answer that never came: the row is closed to changes and the very same save is sent again', async () => {
  let line = false;
  answer = () => (line ? Response.json({ status: 'success' }) : new TypeError('Failed to fetch'));
  let closed = 0;
  render(<ManyBillsDialog onClose={() => { closed += 1; }} />);
  type('Vendor', 'v1', 1); type('Amount', inputMoney(4_000), 1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save all' })); });
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /never recorded twice/), { timeout: 15_000 });
  assert.equal((screen.getByRole('group') as HTMLFieldSetElement).disabled, true);
  const before = sent.length;
  line = true;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save all' })); });
  await waitFor(() => assert.equal(closed, 1));
  assert.deepEqual(sent[before], sent[0]);
});
test('the empty bill window offers the list, and no longer once something is typed', () => {
  let asked = 0;
  render(<BillModal isOpen onClose={() => undefined} onSave={() => undefined} vendors={vendors} accounts={accounts} onSeveral={() => { asked += 1; }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Enter several bills' }));
  assert.equal(asked, 1);
  fireEvent.change(screen.getByLabelText('Bill Date'), { target: { value: '2026-04-02' } });
  assert.equal(screen.queryByRole('button', { name: 'Enter several bills' }), null);
});
test('a row that is not finished says what is missing, and nothing is sent', async () => {
  render(<ManyBillsDialog onClose={() => undefined} />);
  type('Amount', inputMoney(4_000), 1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save all' })); });
  assert.ok(screen.getByText('Choose a vendor.'));
  assert.equal(sent.length, 0);
});
