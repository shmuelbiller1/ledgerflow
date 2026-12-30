import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { postInvoiceLedger, isInvoiceSalesAccount } from '../services/ledgerPost/invoicePosting';
import { totalMismatchMessage } from '../server/services/documentPostService';
import type { ChartAccount, Invoice, Workspace } from '../types';

const ws = 'ws';
const account = (id: string, name: string, type: string, category: string, extra: Record<string, unknown> = {}) => ({ id, name, type, category, workspaceId: ws, ...extra }) as ChartAccount;
const invoice = (amountCents: number, currency = 'USD') => ({
  id: 'inv1', workspaceId: ws, currency, status: 'pending', date: '2026-12-01', amountCents,
  items: [{ description: 'Work', quantity: 1, amountCents }],
} as unknown as Invoice);
const post = async (accounts: ChartAccount[], data = invoice(10000), currency = 'USD') => {
  const capture: NonNullable<Parameters<typeof postInvoiceLedger>[5]>['capture'] = [];
  await postInvoiceLedger('inv1', data, ws, 'u1', undefined, {
    accounts, transactions: [], workspaces: [{ id: ws, currency } as unknown as Workspace], today: '2026-12-30', capture,
  });
  return capture.flatMap(c => c.txs).flatMap(t => t.lines).map(l => [l.accountId, l.amountCents]);
};

describe('TB-8 invoice posting guards', () => {
  test('a total that does not equal lines plus tax is refused with the parts named', () => {
    const message = totalMismatchMessage({
      amountCents: 12000, taxAmountCents: 1000, taxVersion: 2,
      items: [{ description: 'Work', amountCents: 10000 }],
    }, 'USD');
    assert.ok(message);
    assert.match(message, /does not equal its lines plus tax/);
    assert.match(message, /\$100\.00/);
    assert.match(message, /\$10\.00/);
    assert.match(message, /\$120\.00/);
    assert.match(message, /difference of \$10\.00/);
    assert.equal(totalMismatchMessage({ amountCents: 11000, taxAmountCents: 1000, taxVersion: 2, items: [{ description: 'Work', amountCents: 10000 }] }, 'USD'), null);
    assert.ok(totalMismatchMessage({ amountCents: 10000, taxAmountCents: 1000, taxVersion: 2, items: [{ description: 'Work', amountCents: 10000 }] }, 'USD'), 'a stated tax cannot be ignored to make the total fit');
    assert.equal(totalMismatchMessage({ amountCents: 10800, taxAmountCents: 800, taxVersion: 2, taxInclusive: true, items: [{ description: 'Work', amountCents: 10800 }] }, 'USD'), null);
  });

  test('the forms\u2019 pricesIncludeTax flag decides whether tax is added or included', () => {
    assert.equal(totalMismatchMessage({
      amountCents: 11000, taxRate: 10, taxInclusive: true, pricesIncludeTax: false,
      items: [{ description: 'Work', amountCents: 10000 }],
    }, 'USD'), null, 'a $100 line with $10 added tax totals $110');
    assert.equal(totalMismatchMessage({
      amountCents: 11000, taxRate: 10, taxInclusive: true, pricesIncludeTax: true,
      items: [{ description: 'Work', amountCents: 11000 }],
    }, 'USD'), null, 'a $110 tax-inclusive line totals $110');
    assert.ok(totalMismatchMessage({
      amountCents: 10000, taxRate: 10, taxInclusive: true, pricesIncludeTax: false,
      items: [{ description: 'Work', amountCents: 10000 }],
    }, 'USD'), 'the added tax cannot be left out of the total');
  });

  test('an invoice with no receivable or sales account is refused instead of using unrelated accounts', async () => {
    const bank = account('bank', 'Bank', 'asset', 'Cash');
    const equipment = account('equipment', 'Equipment', 'asset', 'Equipment');
    const otherIncome = account('other', 'Investment asset', 'asset', 'Investments');
    await assert.rejects(post([bank, equipment, otherIncome]), /Missing Accounts Receivable \(A\/R\) account/);
    const receivable = account('ar', 'Accounts Receivable', 'asset', 'Receivables');
    await assert.rejects(post([bank, receivable, otherIncome]), /Missing Sales Revenue account/);
    const otherAsset = account('other-asset', 'Investment asset', 'asset', 'Investments', { code: '1100' });
    const sales = account('sales', 'Sales', 'income', 'Revenue');
    await assert.rejects(post([bank, otherAsset, sales]), /Missing Accounts Receivable \(A\/R\) account/);
    assert.equal(isInvoiceSalesAccount(otherIncome), false);
  });

  test('rental income is accepted and explicit mappings take precedence', async () => {
    const receivable = account('ar', 'Accounts Receivable', 'asset', 'Receivables');
    const bank = account('bank', 'Bank', 'asset', 'Cash');
    const sales = account('sales', 'Sales', 'income', 'Revenue');
    const rent = account('rent', 'Rental income', 'income', 'Revenue');
    assert.equal(isInvoiceSalesAccount(rent), true);
    assert.deepEqual(await post([bank, receivable, rent]), [['ar', 10000], ['rent', -10000]]);
    const capture: NonNullable<Parameters<typeof postInvoiceLedger>[5]>['capture'] = [];
    await postInvoiceLedger('inv1', invoice(10000), ws, 'u1', undefined, {
      accounts: [bank, receivable, sales, rent], transactions: [],
      workspaces: [{ id: ws, currency: 'USD', defaultAccountMappings: { revenue: 'rent' } } as unknown as Workspace],
      today: '2026-12-30', capture,
    });
    assert.ok(capture.flatMap(c => c.txs).flatMap(t => t.lines).some(l => l.accountId === 'rent'));
  });

  test('the total check names hand figures in yen and dinars', () => {
    const yen = totalMismatchMessage({
      amountCents: 1500, taxAmountCents: 125, taxVersion: 2,
      items: [{ description: 'Work', amountCents: 1250 }],
    }, 'JPY');
    assert.ok(yen);
    assert.match(yen, /does not equal its lines plus tax/);
    assert.match(yen, /¥1,250/);
    assert.match(yen, /¥125/);
    assert.match(yen, /¥1,500/);
    assert.match(yen, /difference of ¥125/);
    assert.equal(totalMismatchMessage({ amountCents: 1375, taxAmountCents: 125, taxVersion: 2, items: [{ description: 'Work', amountCents: 1250 }] }, 'JPY'), null);
    const dinar = totalMismatchMessage({
      amountCents: 15000, taxAmountCents: 1250, taxVersion: 2,
      items: [{ description: 'Work', amountCents: 12500 }],
    }, 'KWD');
    assert.ok(dinar);
    assert.match(dinar, /12\.500/);
    assert.match(dinar, /1\.250/);
    assert.match(dinar, /15\.000/);
    assert.match(dinar, /difference of KWD\s+1\.250/);
    assert.equal(totalMismatchMessage({ amountCents: 13750, taxAmountCents: 1250, taxVersion: 2, items: [{ description: 'Work', amountCents: 12500 }] }, 'KWD'), null);
  });

  test('an invoice with a real receivable and sales account posts to them, in dollars, yen and dinars', async () => {
    const bank = account('bank', 'Bank', 'asset', 'Cash');
    const receivable = account('ar', 'Accounts Receivable', 'asset', 'Receivables');
    const sales = account('sales', 'Sales', 'income', 'Revenue');
    assert.deepEqual(await post([bank, receivable, sales]), [['ar', 10000], ['sales', -10000]]);
    assert.deepEqual(await post([bank, receivable, sales], invoice(1250, 'JPY'), 'JPY'), [['ar', 1250], ['sales', -1250]], '¥1,250');
    assert.deepEqual(await post([bank, receivable, sales], invoice(12500, 'KWD'), 'KWD'), [['ar', 12500], ['sales', -12500]], 'KWD 12.500');
  });
});
