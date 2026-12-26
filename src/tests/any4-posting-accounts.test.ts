/**
 * #1319 ANY-4: a credit takes back what its invoice (or bill) posted, from the same accounts and labels. Before, it took
 * the revenue off the first income account of the chart, whatever was sold, and carried no labels, so a branch's own
 * balance sheet kept revenue and a receivable that no longer existed. Figures worked out by hand.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { postCreditNoteLedger, postVendorCreditLedger } from '../services/ledgerPost/creditPosting';
import { isCustomersAccount, resolveAccountRole } from '../lib/accountUtils';
import { accountInUse, DEFAULT_ACCOUNT_SLOTS } from '../lib/accountDefaults';
import { BUSINESS_TEMPLATES } from '../lib/businessTemplates';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import { postInvoiceLedger } from '../services/ledgerPost/invoicePosting';
import { paymentFxAccount } from '../server/services/paymentOffsetLines';
import type { LedgerPostContext } from '../services/ledgerPost/postingCore';
import type { Bill, ChartAccount, CreditNote, InventoryItem, Invoice, Transaction, VendorCredit, Workspace } from '../types';

const ws = 'w1';
const account = (id: string, name: string, type: string, category: string) => ({ id, name, type, category, workspaceId: ws }) as ChartAccount;
// the delivery income and the rent come first in the chart: neither is what is credited below
const accounts = [
  account('delivery', 'Delivery income', 'income', 'Income'), account('sales', 'Sales', 'income', 'Income'), account('ar', 'Accounts Receivable', 'asset', 'Receivables'),
  account('tax', 'Sales Tax Payable', 'liability', 'Tax'), account('ap', 'Accounts Payable', 'liability', 'Payables'), account('rent', 'Rent', 'expense', 'Expense'),
  account('fuel', 'Fuel', 'expense', 'Expense'), account('input', 'Tax Paid', 'asset', 'Tax'), account('bank', 'Bank', 'asset', 'Cash'),
];
const north = { location: 'North' }, south = { location: 'South' };

async function lines(post: (context: LedgerPostContext) => Promise<void>, more: Partial<LedgerPostContext>, mappings: Record<string, string> = {}) {
  const context: LedgerPostContext = { accounts, transactions: [], workspaces: [{ id: ws, currency: 'EUR', defaultAccountMappings: mappings } as unknown as Workspace], today: '2026-09-30', capture: [], ...more };
  await post(context);
  const posted = context.capture!.flatMap(c => c.txs)[0].lines;
  assert.equal(posted.reduce((s, l) => s + l.amountCents, 0), 0);
  return posted.map(l => [l.accountId, l.dimensions?.location ?? '', l.amountCents]).sort((a, b) => String(a).localeCompare(String(b)));
}

const invoice = { id: 'i1', workspaceId: ws, currency: 'EUR', items: [
  { id: 'a', description: 'Goods', quantity: 1, amountCents: 600_00, accountId: 'sales', dimensions: north },
  { id: 'b', description: 'Goods', quantity: 1, amountCents: 300_00, accountId: 'sales', dimensions: south },
  { id: 'c', description: 'Delivery', quantity: 1, amountCents: 100_00, accountId: 'delivery', dimensions: south },
] } as unknown as Invoice;
const note = { invoiceId: 'i1', date: '2026-09-20', status: 'open', currency: 'EUR', amountCents: 120_00, taxVersion: 2, taxAmountCents: 20_00 } as Partial<CreditNote>;
const credit = (data: Partial<CreditNote>, invoices: Invoice[], mappings?: Record<string, string>) => lines(c => postCreditNoteLedger('c1', data, ws, 'u1', undefined, c), { invoices }, mappings);

describe('a credit goes back to the accounts and labels of what it credits', () => {
  test('a credit note: 100.00 + tax 20.00, shared 60 / 30 / 10 like the invoice', async () => {
    assert.deepEqual(await credit(note, [invoice]), [
      ['ar', 'North', -72_00], ['ar', 'South', -48_00], ['delivery', 'South', 10_00], ['sales', 'North', 60_00], ['sales', 'South', 30_00], ['tax', 'North', 12_00], ['tax', 'South', 8_00]]);
  });

  test('the account chosen for sales returns takes them all; with no invoice there is nothing to follow', async () => {
    assert.deepEqual(await credit(note, [invoice], { 'sales returns': 'sales' }), [
      ['ar', 'North', -72_00], ['ar', 'South', -48_00], ['sales', 'North', 60_00], ['sales', 'South', 40_00], ['tax', 'North', 12_00], ['tax', 'South', 8_00]]);
    assert.deepEqual(await credit({ ...note, invoiceId: undefined }, [], { revenue: 'sales' }), [['ar', '', -120_00], ['sales', '', 100_00], ['tax', '', 20_00]]);
  });

  test('a vendor credit: 40.00 + tax 4.00 on a bill of fuel, a quarter of it South', async () => {
    const bill = { id: 'b1', workspaceId: ws, currency: 'EUR', splits: [{ accountId: 'fuel', amountCents: 300_00, dimensions: north }, { accountId: 'fuel', amountCents: 100_00, dimensions: south }] } as unknown as Bill;
    const data = { billId: 'b1', date: '2026-09-20', status: 'open', currency: 'EUR', amountCents: 44_00, taxVersion: 2, taxAmountCents: 4_00 } as Partial<VendorCredit>;
    assert.deepEqual(await lines(c => postVendorCreditLedger('v1', data, ws, 'u1', undefined, c), { bills: [bill] }, { 'input tax': 'input' }), [
      ['ap', 'North', 33_00], ['ap', 'South', 11_00], ['fuel', 'North', -30_00], ['fuel', 'South', -10_00], ['input', 'North', -3_00], ['input', 'South', -1_00]]);
  });
});

describe('a full credit leaves nothing under any branch, to the cent', () => {
  test('North 1, South 1 and tax 1: whoever got the odd cent of tax gives it back', async () => {
    const small = { id: 'i3', number: 'I-3', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 3, taxVersion: 2, taxAmountCents: 1, items: [
      { id: 'a', description: 'Goods', quantity: 1, amountCents: 1, accountId: 'sales', dimensions: north }, { id: 'b', description: 'Goods', quantity: 1, amountCents: 1, accountId: 'sales', dimensions: south }] } as unknown as Invoice;
    const invoiced = await lines(async c => { await postInvoiceLedger('i3', small, ws, 'u1', undefined, c); }, {});
    const credited = await credit({ ...note, invoiceId: 'i3', amountCents: 3, taxAmountCents: 1 }, [small]);
    const left = new Map<string, number>();
    for (const [id, place, cents] of [...invoiced, ...credited]) left.set(`${id} ${place}`, (left.get(`${id} ${place}`) || 0) + Number(cents));
    assert.ok(invoiced.some(([id]) => id === 'tax'));
    assert.deepEqual([...left.values()].filter(cents => cents !== 0), []);
  });
});

describe('the same with a discount, in a foreign currency', () => {
  // the odd cents fall by rounding, so this only asks that the invoice and its full credit cancel out everywhere
  for (const [name, more, discount, tax] of [['a discount', {}, 1, 1], ['dollars', { currency: 'USD', exchangeRate: 1.37 }, 0, 1], ['both', { currency: 'USD', exchangeRate: 1.37 }, 1, 2], ['a discount and no tax', {}, 1, 0]] as const) {
    test(name, async () => {
      for (const parts of [[1, 1], [1, 2], [5, 5], [7, 3]]) {
        const amountCents = parts[0] + parts[1] - discount + tax;
        const invoiced = { id: 'i4', number: 'I-4', date: '2026-09-10', status: 'pending', currency: 'EUR', ...more, amountCents, taxVersion: 2, taxAmountCents: tax, discountCents: discount, items: parts.map((cents, i) => ({ id: `l${i}`, description: 'Goods', quantity: 1, amountCents: cents, accountId: 'sales', dimensions: [north, south][i] })) } as unknown as Invoice;
        const capture: NonNullable<LedgerPostContext['capture']> = [];
        const context = { accounts, workspaces: [{ id: ws, currency: 'EUR' } as unknown as Workspace], today: '2026-09-30', transactions: [] as Transaction[], invoices: [invoiced], capture } as LedgerPostContext;
        await postInvoiceLedger('i4', invoiced, ws, 'u1', undefined, context);
        const posted = capture.flatMap(c => c.txs).map((t, i) => ({ ...t, id: `t${i}`, workspaceId: ws })) as unknown as Transaction[];
        await postCreditNoteLedger('c4', { ...note, ...more, invoiceId: 'i4', amountCents, taxAmountCents: tax }, ws, 'u1', undefined, { ...context, transactions: posted });
        const left: Record<string, number> = {};
        for (const line of capture.flatMap(c => c.txs).flatMap(t => t.lines)) {
          const key = `${['ar', 'tax'].includes(line.accountId) ? line.accountId : 'income and costs'} ${line.dimensions?.location}`;
          left[key] = (left[key] || 0) + line.amountCents;
        }
        assert.deepEqual(Object.entries(left).filter(([, cents]) => cents !== 0), [], `${parts.join(' + ')}`);
      }
    });
  }
});

describe('money kept back until a job is finished has its own receivable', () => {
  test('what is due now never lands on it, whichever account the chart lists first', async () => {
    const kept = account('kept', 'Retainage Withheld Receivable', 'asset', 'Receivables');
    const billed = { number: 'I-9', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 500_00, retainageCents: 50_00, items: [{ id: 'a', description: 'Stage one', quantity: 1, amountCents: 500_00, accountId: 'sales' }] } as unknown as Invoice;
    for (const chart of [[kept, ...accounts], [...accounts, kept]]) {
      assert.deepEqual(await lines(async c => { await postInvoiceLedger('i9', billed, ws, 'u1', undefined, c); }, { accounts: chart }), [['ar', '', 450_00], ['kept', '', 50_00], ['sales', '', -500_00]]);
      assert.deepEqual(await lines(c => postCreditNoteLedger('c9', { ...note, invoiceId: undefined }, ws, 'u1', undefined, c), { accounts: chart }, { revenue: 'sales' }), [['ar', '', -120_00], ['sales', '', 100_00], ['tax', '', 20_00]]);
    }
  });
});

describe('what another company of the group owes is not what customers owe', () => {
  const dueFrom = { ...account('dueFrom', 'Intercompany Due From Kasumi Paper', 'asset', 'Receivables'), role: 'intercompany' } as ChartAccount;
  const dueTo = { ...account('dueTo', 'Intercompany Due To Harbourline', 'liability', 'Payables'), role: 'intercompany' } as ChartAccount;

  test('an invoice and a bill never land on the loan between two sets of books, whichever account comes first', async () => {
    const chart = [dueFrom, dueTo, ...accounts];
    const billed = { number: 'I-8', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 80_00, items: [{ id: 'a', description: 'Paper', quantity: 1, amountCents: 80_00, accountId: 'sales' }] } as unknown as Invoice;
    assert.deepEqual(await lines(async c => { await postInvoiceLedger('i8', billed, ws, 'u1', undefined, c); }, { accounts: chart }), [['ar', '', 80_00], ['sales', '', -80_00]]);
    const owed = { number: 'B-8', date: '2026-09-10', status: 'approved', currency: 'EUR', amountCents: 70_00, splits: [{ accountId: 'rent', amountCents: 70_00 }] } as unknown as Bill;
    assert.deepEqual(await lines(async c => { await postBillLedger('b8', owed, ws, 'u1', undefined, c); }, { accounts: chart }), [['ap', '', -70_00], ['rent', '', 70_00]]);
    assert.deepEqual(await lines(async c => { await postInvoiceLedger('i8', billed, ws, 'u1', undefined, c); }, { accounts: chart }, { ar: 'dueFrom' }), [['dueFrom', '', 80_00], ['sales', '', -80_00]], 'an account the owner chose is still used');
    await assert.rejects(postInvoiceLedger('i8', billed, ws, 'u1', undefined, { accounts: chart.filter(a => a.id !== 'ar'), transactions: [], workspaces: [{ id: ws, currency: 'EUR' } as Workspace], today: '2026-09-30', capture: [] }), /Missing Accounts Receivable/, 'with no other account it says so');
  });

  test('the ready-made list for a group of companies gets a receivable for its customers', () => {
    const list = BUSINESS_TEMPLATES.holding_company.accounts as ChartAccount[];
    assert.deepEqual(list.filter(a => resolveAccountRole(a) === 'ar').map(a => a.name), ['Accounts Receivable']);
  });

  test('a fund and a household too: never the money investors owe, the investments or the credit card', async () => {
    for (const kind of ['private_equity', 'personal']) {
      const list = (BUSINESS_TEMPLATES[kind].accounts as ChartAccount[]).map(a => ({ ...a, id: String(a.code), workspaceId: ws }));
      const name = (id: unknown) => list.find(a => a.id === id)!.name;
      const billed = { number: 'I-7', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 80_00, items: [{ id: 'a', description: 'Work', quantity: 1, amountCents: 80_00 }] } as unknown as Invoice;
      const owed = { number: 'B-7', date: '2026-09-10', status: 'approved', currency: 'EUR', amountCents: 70_00, splits: [{ amountCents: 70_00 }] } as unknown as Bill;
      const invoiced = await lines(async c => { await postInvoiceLedger('i7', billed, ws, 'u1', undefined, c); }, { accounts: list });
      const taken = await lines(async c => { await postBillLedger('b7', owed, ws, 'u1', undefined, c); }, { accounts: list });
      assert.equal(name(invoiced.find(l => Number(l[2]) > 0)![0]), 'Accounts Receivable', kind);
      assert.equal(name(taken.find(l => Number(l[2]) < 0)![0]), 'Accounts Payable', kind);
    }
    assert.equal(isCustomersAccount({ ...account('d', 'Debtors', 'asset', 'Current Assets'), code: '1100' }), true, 'the usual number still counts when nothing says otherwise');
  });

  test('with nothing chosen, two books with the same accounts post the same, whatever order the database gives them in', async () => {
    const chart = [{ ...account('s1', 'Sales', 'income', 'Income'), code: '4000' }, { ...account('s2', 'Interest', 'income', 'Income'), code: '4900' }, { ...account('r', 'Accounts Receivable', 'asset', 'Receivables'), code: '1200' }, { ...account('b', 'Bank', 'asset', 'Cash'), code: '1010' }];
    const billed = { number: 'I-6', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 10_00, items: [{ id: 'a', description: 'Work', quantity: 1, amountCents: 10_00 }] } as unknown as Invoice;
    for (const order of [chart, [...chart].reverse()]) {
      assert.deepEqual(await lines(async c => { await postInvoiceLedger('i6', billed, ws, 'u1', undefined, c); }, { accounts: order }), [['r', '', 10_00], ['s1', '', -10_00]]);
      assert.equal(accountInUse(DEFAULT_ACCOUNT_SLOTS.find(s => s.key === 'revenue')!, order, {}).account?.id, 's1', 'Settings shows the same one');
    }
  });

  test('two accounts fit an exchange difference: the first by number, in whatever order they come', () => {
    const two = [{ ...account('f2', 'Rounding', 'expense', 'Rounding Differences'), code: '8999' }, { ...account('f1', 'Exchange gain or loss', 'income', 'Rounding Differences'), code: '4990' }];
    for (const order of [two, [...two].reverse()]) for (const sameRate of [true, false]) assert.equal(paymentFxAccount(order, sameRate)?.id, 'f1');
  });

  test('named for it or marked for it, it is an ordinary asset or debt; a receivable of customers stays one', () => {
    const unmarked = account('old', 'Intercompany Receivables', 'asset', 'Receivables');
    assert.deepEqual([dueFrom, dueTo, unmarked, ...accounts.filter(a => ['ar', 'ap'].includes(a.id))].map(resolveAccountRole), ['asset', 'liability', 'asset', 'ar', 'ap']);
  });
});

describe('each branch gets its own part of a credit back, to the cent', () => {
  test('goods sent back at 80 and 120, both kept at a standard of 100: the differences cancel out, but not within a branch', async () => {
    const chart = [...accounts, account('stock', 'Inventory', 'asset', 'Inventory'), account('ppv', 'Purchase price variance', 'expense', 'Expense')];
    const bill = { id: 'b2', workspaceId: ws, currency: 'EUR', splits: [{ itemId: 'x', accountId: 'stock', amountCents: 80, dimensions: north }, { itemId: 'y', accountId: 'stock', amountCents: 120, dimensions: south }] } as unknown as Bill;
    const data = { billId: 'b2', date: '2026-09-20', status: 'open', currency: 'EUR', amountCents: 200, returnedGoods: [{ itemId: 'x', quantity: 1, valueCents: 80, billLine: 0 }, { itemId: 'y', quantity: 1, valueCents: 120, billLine: 1 }] } as unknown as Partial<VendorCredit>;
    const inventory = ['x', 'y'].map(id => ({ id, workspaceId: ws, name: id, standardCostCents: 100 }) as unknown as InventoryItem);
    const workspaces = [{ id: ws, currency: 'EUR', standardCosting: { enabled: true, varianceAccountId: 'ppv' } } as unknown as Workspace];
    assert.deepEqual(await lines(c => postVendorCreditLedger('v2', data, ws, 'u1', undefined, c), { accounts: chart, bills: [bill], inventory, workspaces }), [
      ['ap', 'North', 80], ['ap', 'South', 120], ['ppv', 'North', 20], ['ppv', 'South', -20], ['stock', 'North', -100], ['stock', 'South', -100]]);
  });

  test('goods go back from where the corrected bill put them, not from where it first did', async () => {
    const chart = [...accounts, account('stock', 'Inventory', 'asset', 'Inventory')];
    const bill = { id: 'b3', workspaceId: ws, currency: 'EUR', splits: [{ itemId: 'x', accountId: 'stock', amountCents: 80, dimensions: south }] } as unknown as Bill;
    const receipt = (id: string, locationId: string) => ({ id, workspaceId: ws, status: 'completed', lines: [], metadata: { billId: 'b3', type: 'bill-accrual', stockIn: [{ itemId: 'x', quantity: 2, valueCents: 80, line: 0, locationId }] } });
    const undone = { id: 't2', workspaceId: ws, status: 'completed', lines: [], metadata: { billId: 'b3', type: 'bill-reversal', isReversal: true, reversesTxId: 't1' } };
    const data = { billId: 'b3', date: '2026-09-20', status: 'open', currency: 'EUR', amountCents: 40, returnedGoods: [{ itemId: 'x', quantity: 1, valueCents: 40, billLine: 0 }] } as unknown as Partial<VendorCredit>;
    const capture: NonNullable<LedgerPostContext['capture']> = [];
    await postVendorCreditLedger('v3', data, ws, 'u1', undefined, { accounts: chart, bills: [bill], transactions: [receipt('t1', 'North'), undone, receipt('t3', 'South')] as unknown as Transaction[], workspaces: [{ id: ws, currency: 'EUR' } as unknown as Workspace], today: '2026-09-30', capture });
    const [out] = capture[0].txs[0].metadata!.stockOut as Array<{ locationId?: string }>;
    assert.equal(out.locationId, 'South');
  });
});

describe('an account that is said to be a loan or equipment never takes the tax or a deposit its name mentions (CE-01)', () => {
  const chart = [
    { ...account('loan', 'Tax loan', 'liability', 'Debt'), subtype: 'loan' }, { ...account('till', 'Tax printer', 'asset', 'Other'), subtype: 'fixed_asset' },
    { ...account('advance', 'Bank advance', 'liability', 'Debt'), subtype: 'loan' }, account('held', 'Customer deposits', 'liability', 'Other'), ...accounts];
  const on = async (post: (context: LedgerPostContext) => Promise<unknown>) => (await lines(async c => { await post(c); }, { accounts: chart })).map(([id]) => id);

  test('an invoice, a bill and both credits, and Settings names the same accounts', async () => {
    const sold = { number: 'I-5', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 110_00, taxVersion: 2, taxAmountCents: 10_00, items: [{ id: 'a', description: 'Goods', quantity: 1, amountCents: 100_00, accountId: 'sales' }] } as unknown as Invoice;
    const bought = { number: 'B-5', date: '2026-09-10', status: 'pending', currency: 'EUR', amountCents: 110_00, taxVersion: 2, taxAmountCents: 10_00, splits: [{ accountId: 'fuel', amountCents: 100_00 }] } as unknown as Bill;
    assert.ok((await on(c => postInvoiceLedger('i5', sold, ws, 'u1', undefined, c))).includes('tax'));
    assert.ok((await on(c => postCreditNoteLedger('c5', { ...note, invoiceId: undefined }, ws, 'u1', undefined, c))).includes('tax'));
    const bill = await on(c => postBillLedger('b5', bought, ws, 'u1', undefined, c));
    const back = await on(c => postVendorCreditLedger('v5', { date: '2026-09-20', status: 'open', currency: 'EUR', amountCents: 44_00, taxVersion: 2, taxAmountCents: 4_00 } as Partial<VendorCredit>, ws, 'u1', undefined, c));
    const named = (key: string) => DEFAULT_ACCOUNT_SLOTS.find(slot => slot.key === key)!.automatic(chart)?.id;
    assert.deepEqual([named('tax payable'), named('customer deposits')], ['tax', 'held']);
    for (const ids of [bill, back]) assert.ok(ids.includes(named('tax paid')!) && !ids.includes('loan') && !ids.includes('till'), String(ids));
  });
});
