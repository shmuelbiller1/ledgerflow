/**
 * A line below zero (a discount, a returned deposit) posts to its own account and labels. It used to count as nothing, so
 * the whole net amount landed on the other lines' accounts: the total was right and the accounts were not.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateCents, shareOverLines, spreadLabels } from '../kernel/templates/TransactionTemplates';
import { LedgerPostService } from '../services/LedgerPostService';
import { documentLabelWeights, payeeLabels, underLabels } from '../server/services/paymentOffsetLines';
import { sharesOver, wholeInvoice } from '../services/ledgerPost/creditLabels';
import { openShares, refundShares } from '../server/services/creditService';
import { cashBasisEntries } from '../server/reports/cashBasis';
import { findPostingMismatches } from '../lib/postingCheck';
import { makeChartAccount } from './fixtures';
import type { Bill, Invoice, Transaction, TransactionLine, Workspace } from '../types';

const CURRENCY = process.env.LF_TEST_CURRENCY || 'USD';
const accounts = [
  makeChartAccount({ id: 'ar', code: '1100', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables' }),
  makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'stock', name: 'Inventory', type: 'asset', category: 'Inventory' }),
  makeChartAccount({ id: 'sales', name: 'Sales', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'given', name: 'Discounts given', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'paper', name: 'Paper', type: 'expense' }),
  makeChartAccount({ id: 'got', name: 'Discounts received', type: 'expense' }),
  makeChartAccount({ id: 'tax', name: 'Sales Tax Payable', type: 'liability', category: 'Taxes' }),
];
const NORTH = { branch: 'North' }; const SOUTH = { branch: 'South' };

async function posted(kind: 'bill' | 'invoice', document: object): Promise<TransactionLine[]> {
  const capture: Array<{ txs: unknown[] }> = [];
  const context = { lockDate: null, transactions: [], inventory: [], accounts, capture, workspaces: [{ id: 'w1', uid: 'u1', name: 'W', currency: CURRENCY } as Workspace] } as never;
  const base = { number: '7', date: '2026-03-10', dueDate: '2026-04-10', currency: CURRENCY, status: 'approved', amountPaidCents: 0 };
  if (kind === 'bill') await LedgerPostService.postBillLedger('d1', { ...base, vendorName: 'Orchid Print Shop', ...document } as Partial<Bill>, 'w1', 'u1', undefined, context);
  else await LedgerPostService.postInvoiceLedger('d1', { ...base, status: 'sent', customerName: 'Acme', ...document } as Partial<Invoice>, 'w1', 'u1', undefined, context);
  return (capture.flatMap(c => c.txs)[0] as Transaction).lines;
}
const by = (lines: readonly TransactionLine[], key: (line: TransactionLine) => string) => {
  const sums: Record<string, number> = {};
  for (const line of lines) sums[key(line)] = (sums[key(line)] ?? 0) + line.amountCents;
  return sums;
};
const account = (line: TransactionLine) => line.accountId;
const branch = (line: TransactionLine) => (line.dimensions as Record<string, string> | undefined)?.branch ?? '';

describe('sharing an amount over lines', () => {
  test('adds up exactly, keeps each sign, and is the usual sharing without a line below zero', () => {
    assert.deepEqual(shareOverLines(900, [1000, -100]), [1000, -100]);
    assert.deepEqual(shareOverLines(100, [900_000, -899_900]), [900_000, -899_900]);
    for (const [total, lines] of [[1001, [333, -100, 667]], [-450, [1000, -100]], [7, [3, -1, 1]], [1, [1000, -999]]] as Array<[number, number[]]>) {
      const parts = shareOverLines(total, lines);
      assert.equal(parts.reduce((a, b) => a + b, 0), total);
      assert.ok(parts.every(Number.isSafeInteger));
    }
    for (const lines of [[5, 3, 2], [0, 0], [], [5, NaN, 2]]) assert.deepEqual(shareOverLines(101, lines), allocateCents(101, lines));
    assert.deepEqual(shareOverLines(50, [100, -100]), allocateCents(50, [100, -100]), 'lines that add up to nothing cannot share it');
  });
});

describe('bills and invoices with a line below zero', () => {
  test('a bill: the discount is on its own account, with tax beside it', async () => {
    const lines = await posted('bill', { amountCents: 95_000, taxCents: 5_000, splits: [{ accountId: 'paper', amountCents: 100_000 }, { accountId: 'got', amountCents: -10_000 }] });
    const sums = by(lines, account);
    assert.deepEqual([sums.paper + (sums.tax ?? 0) + sums.got, sums.ap, sums.got < 0], [95_000, -95_000, true]);
    const untaxed = by(await posted('bill', { amountCents: 100, splits: [{ accountId: 'paper', amountCents: 900_000 }, { accountId: 'got', amountCents: -899_900 }] }), account);
    assert.deepEqual(untaxed, { paper: 900_000, got: -899_900, ap: -100 });
  });
  test('an invoice: the sale is whole and the discount is below it', async () => {
    const lines = await posted('invoice', { amountCents: 90_000, items: [{ description: 'Cards', quantity: 1, amountCents: 100_000, accountId: 'sales' }, { description: 'Discount', quantity: 1, amountCents: -10_000, accountId: 'given' }] });
    assert.deepEqual(by(lines, account), { sales: -100_000, given: 10_000, ar: 90_000 });
  });
  test('stock on a bill with a discount line can be saved, at what the units cost', async () => {
    const lines = await posted('bill', { amountCents: 90_000, splits: [{ itemId: 'i1', quantity: 10, accountId: 'stock', amountCents: 100_000 }, { accountId: 'got', amountCents: -10_000 }] });
    assert.deepEqual(by(lines, account), { stock: 100_000, got: -10_000, ap: -90_000 });
  });
  test('each branch balances on its own, also one with only the discount', async () => {
    for (const discount of [{ branch: 'North' }, SOUTH, { branch: 'West' }]) {
      const lines = await posted('bill', { amountCents: 140_000, splits: [
        { accountId: 'paper', amountCents: 100_000, dimensions: NORTH }, { accountId: 'got', amountCents: -10_000, dimensions: discount }, { accountId: 'paper', amountCents: 50_000, dimensions: SOUTH }] });
      assert.ok(Object.values(by(lines, branch)).every(sum => sum === 0), JSON.stringify(by(lines, branch)));
      assert.deepEqual(by(lines, account), { paper: 150_000, got: -10_000, ap: -140_000 });
    }
  });
});

describe('settling and crediting one', () => {
  const items = [{ amountCents: 1000, dimensions: NORTH, account: { id: 'sales', name: 'Sales' } }, { amountCents: -100, dimensions: NORTH, account: { id: 'given', name: 'Discounts given' } }, { amountCents: 500, dimensions: SOUTH, account: { id: 'sales', name: 'Sales' } }];
  test('a payment clears each branch by what it owes after its discount', () => {
    assert.deepEqual(documentLabelWeights({ items }, 'invoice', 1400), [{ cents: 900, dimensions: NORTH }, { cents: 500, dimensions: SOUTH }]);
    assert.deepEqual(documentLabelWeights({ items }, 'invoice', 700), [{ cents: 450, dimensions: NORTH }, { cents: 250, dimensions: SOUTH }]);
  });
  test('a branch that only has the discount is cleared too, and both sides of each branch agree', () => {
    const weights = documentLabelWeights({ items: [items[0], { ...items[1], dimensions: SOUTH }] }, 'invoice', 900);
    assert.deepEqual(weights, [{ cents: 1000, dimensions: NORTH }, { cents: -100, dimensions: SOUTH }]);
    assert.deepEqual(underLabels({ accountId: 'ar', amountCents: -900 }, weights).map(p => p.amountCents), [-1000, 100]);
    const lines = payeeLabels(weights, 900, [{ accountId: 'cash', amountCents: 900 }, { accountId: 'ar', amountCents: -900 }]) as unknown as TransactionLine[];
    assert.deepEqual([by(lines, account), by(lines, branch)], [{ cash: 900, ar: -900 }, { North: 0, South: 0 }]);
  });
  test('a credit takes back the sale and the discount, whole or in part', () => {
    const accountsOf = (shares: ReturnType<typeof sharesOver>) => shares.map(s => [s.account?.id, s.cents]);
    assert.deepEqual(accountsOf(sharesOver(items, 700)), [['sales', 500], ['given', -50], ['sales', 250]]);
    const entry = { lines: [
      { accountId: 'sales', amountCents: -1000, dimensions: NORTH }, { accountId: 'given', amountCents: 100, dimensions: NORTH }, { accountId: 'sales', amountCents: -500, dimensions: SOUTH },
      { accountId: 'ar', amountCents: 900, dimensions: NORTH }, { accountId: 'ar', amountCents: 500, dimensions: SOUTH }] as TransactionLine[] };
    assert.deepEqual(accountsOf(wholeInvoice(entry, accounts, 'tax', { net: 1400, tax: 0 }, items)!.net), [['sales', 1000], ['given', -100], ['sales', 500]]);
  });
  test('labels are spread as before when no line is below zero', () => {
    const lines = [{ accountId: 'paper', amountCents: 300, dimensions: NORTH }, { accountId: 'paper', amountCents: 700, dimensions: SOUTH }, { accountId: 'ap', amountCents: -1000 }] as TransactionLine[];
    const weights = [{ account: { id: 'paper', name: 'Paper' }, weightCents: 300, dimensions: NORTH }, { account: { id: 'paper', name: 'Paper' }, weightCents: 700, dimensions: SOUTH }];
    assert.deepEqual(by(spreadLabels(lines, weights), branch), { North: 0, South: 0 });
  });
});

describe('credits and reports of one', () => {
  const issuance = [{ lines: [{ accountId: 'ar', amountCents: -1000, dimensions: NORTH }, { accountId: 'ar', amountCents: 100, dimensions: SOUTH }, { accountId: 'sales', amountCents: 900 }] }] as unknown as Transaction[];
  test('a credit paid back in two parts leaves nothing open under either branch', () => {
    const credit = { amountCents: 900, appliedCents: 0 };
    const first = refundShares(issuance, [], 'ar', credit, 450);
    assert.deepEqual(first, [{ cents: 500, dimensions: NORTH }, { cents: -50, dimensions: SOUTH }]);
    const out = [{ lines: first.map(s => ({ accountId: 'ar', amountCents: s.cents, dimensions: s.dimensions })) }] as unknown as Transaction[];
    const second = refundShares(issuance, out, 'ar', credit, 450);
    assert.deepEqual(second, first);
    const both = [...out, { lines: second.map(s => ({ accountId: 'ar', amountCents: s.cents, dimensions: s.dimensions })) }] as unknown as Transaction[];
    assert.ok(openShares(issuance, both, 'ar', credit).open.every(s => s.cents === 0));
  });
  test('on a cash basis a paid invoice counts whole when one branch only had the discount', () => {
    const accrual = { id: 'e1', date: '2026-03-10', status: 'completed', currency: CURRENCY, exchangeRate: 1, metadata: { type: 'invoice-accrual', invoiceId: 'd1' }, lines: [
      { accountId: 'ar', amountCents: 1000, dimensions: NORTH }, { accountId: 'ar', amountCents: -100, dimensions: SOUTH }, { accountId: 'sales', amountCents: -1000, dimensions: NORTH }, { accountId: 'given', amountCents: 100, dimensions: SOUTH }] } as unknown as Transaction;
    const { entries } = cashBasisEntries(accounts, [accrual], [{ id: 'p1', date: '2026-03-20', status: 'completed', allocations: [{ documentType: 'invoice', documentId: 'd1', amountCents: 900 }], currency: CURRENCY } as never], CURRENCY);
    const sums = by(entries.flatMap(e => e.lines), account);
    assert.deepEqual([sums.sales, sums.given], [-1000, 100]);
  });
});

describe('the posting check', () => {
  const splits = [{ accountId: 'paper', amountCents: 100_000, dimensions: NORTH }, { accountId: 'got', amountCents: -10_000, dimensions: SOUTH }];
  const bill = { id: 'd1', number: '7', status: 'approved', currency: CURRENCY, amountCents: 90_000, splits } as unknown as Bill;
  const checked = (lines: TransactionLine[]) => findPostingMismatches({ invoices: [], bills: [bill], baseCurrency: CURRENCY, transactions: [
    { id: 'e1', status: 'completed', currency: CURRENCY, exchangeRate: 1, metadata: { type: 'bill-accrual', billId: 'd1' }, lines } as unknown as Transaction] }).map(m => m.issue);
  test('is content with a bill posted now, and lists one posted before to the wrong account or with a wrong amount', async () => {
    const lines = await posted('bill', { amountCents: 90_000, splits });
    assert.deepEqual(checked(lines), []);
    const line = (accountId: string, amountCents: number) => ({ accountId, amountCents }) as TransactionLine;
    assert.deepEqual(checked([line('paper', 90_000), line('ap', -90_000)]), ['amount']);
    assert.deepEqual(checked([line('paper', 100_000), line('got', -20_000), line('ap', -80_000)]), ['amount']);
  });
});
