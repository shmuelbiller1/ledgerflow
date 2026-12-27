/**
 * A line below zero (a discount, a returned deposit) posts to its own account and labels. It used to count as nothing, so
 * the whole net amount landed on the other lines' accounts: the total was right and the accounts were not.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateCents, shareOverLines, spreadLabels } from '../kernel/templates/TransactionTemplates';
import { LedgerPostService } from '../services/LedgerPostService';
import { documentLabelWeights } from '../server/services/openAmounts';
import { linesOfParts, payeeLabels } from '../server/services/paymentOffsetLines';
import { sharesOver, wholeInvoice } from '../services/ledgerPost/creditLabels';
import { amountMoved, takeParts, withTotal } from '../lib/openParts';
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
    assert.deepEqual(shareOverLines(1, [100, -70]), [3, -2], 'a positive mixed-sign split keeps the signed shares and adds up');
    assert.deepEqual(shareOverLines(-1, [-100, 70]), [-3, 2], 'a negative mixed-sign split also keeps each line\'s sign and adds up');
    for (const [total, lines] of [[-1, [-100, 70]], [-1001, [-333, 100, -667]], [-7, [3, -100, 90]]] as Array<[number, number[]]>) {
      const parts = shareOverLines(total, lines);
      assert.equal(parts.reduce((a, b) => a + b, 0), total);
      assert.ok(parts.every((part, i) => lines[i] > 0 ? part >= 0 : lines[i] < 0 ? part <= 0 : part === 0), `${total} ${JSON.stringify(lines)} -> ${JSON.stringify(parts)}`);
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

describe('the amount an entry moved', () => {
  const line = (accountId: string, amountCents: number) => ({ accountId, amountCents });
  test('is what was paid, also when a branch stands below zero', () => {
    const paid = withTotal({ lines: [line('cash', 10_000), line('cash', -2_000), line('ar', -10_000), line('ar', 2_000)] });
    assert.deepEqual([paid.totalAmountCents, amountMoved(paid)], [12_000, 8_000]);
    // 801 tax withheld at source: the bank pays 7,199 of the 8,000 owed
    assert.equal(amountMoved(withTotal({ lines: [line('ap', 10_000), line('ap', -2_000), line('cash', -9_199), line('cash', 2_000), line('withheld', -801)] })), 8_000);
  });
  test("is the entry's total for every other entry, also one that keeps a total and no lines", () => {
    assert.equal(amountMoved(withTotal({ lines: [line('cash', 8_000), line('ar', -7_990), line('fx', -10)] })), 8_000);
    assert.equal(amountMoved({ totalAmountCents: 500 }), 500);
    assert.equal(amountMoved({ totalAmountCents: 680, lines: [line('cash', 1_000), line('ar', -1_000)] }), 680, 'an older entry whose lines are in the money of its document');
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
    assert.deepEqual(linesOfParts(weights.map(w => ({ ...w, base: w.cents })), -1, () => 'ar').map(p => p.amountCents), [-1000, 100]);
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
  test('a credit paid back in two parts leaves nothing open under either branch', () => {
    const issued = [{ cents: 1000, base: 1000, dimensions: NORTH }, { cents: -100, base: -100, dimensions: SOUTH }];
    const first = takeParts(issued, 450, 450);
    assert.deepEqual(first.taken, [{ cents: 500, base: 500, dimensions: NORTH }, { cents: -50, base: -50, dimensions: SOUTH }]);
    const second = takeParts(first.left, 450, 450);
    assert.deepEqual(second, { taken: first.taken, left: [] });
    // the last of it in another currency takes what the books still hold, on both sides of nothing
    const foreign = takeParts([{ cents: 1000, base: 1333, dimensions: NORTH }, { cents: -100, base: -133, dimensions: SOUTH }], 450, 600);
    assert.deepEqual(takeParts(foreign.left, 450, 600).left, []);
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
