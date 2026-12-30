/**
 * TB-25: problems planted in fictional books that the health check and the month-end checklist
 * both catch. One test for each check.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { ChartAccount, DimensionDefinition, Transaction } from '../types';
import { runDataChecks, type CheckContext } from '../lib/dataChecks';
import { buildCloseChecklist, readyToClose } from '../lib/closeChecklist';
import { booksShared } from '../locales/areas/books-shared';
import { makeChartAccount, makeTransaction } from './fixtures';

const companyAxis: DimensionDefinition[] = [{ id: 'world', name: 'Company', isWorld: true }];

const accounts = (): ChartAccount[] => [
  makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', name: 'Sales', type: 'income' }),
  makeChartAccount({ id: 'supplies', name: 'Office Supplies', type: 'expense' }),
];

const context = (transactions: Transaction[], dimensions: DimensionDefinition[] = companyAxis): CheckContext => ({
  transactions, accounts: accounts(), invoices: [], bills: [], recurring: [], inventory: [],
  today: '2026-09-30', baseCurrency: 'USD', dimensions,
});

const checklist = (transactions: Transaction[], dimensions: DimensionDefinition[] = companyAxis) => buildCloseChecklist({
  month: '2026-09', baseCurrency: 'USD', transactions, accounts: accounts(), dimensions,
  bankLines: [], invoices: [], bills: [],
});

const hebrew = (id: Parameters<typeof booksShared.t>[0], values: Record<string, string>) => booksShared.t(id, values, 'he');

describe('TB-25: planted book problems', () => {
  test('one company is out of balance', () => {
    const tx = makeTransaction({
      id: 'opening-1', date: '2026-09-10', description: 'Opening lines', currency: 'USD',
      dimensions: { world: 'Operating Co' },
      lines: [{ accountId: 'bank', amountCents: 100_000 }, { accountId: 'sales', amountCents: -81_462 }],
    });
    const finding = runDataChecks(context([tx])).find(f => f.checkId === 'company-out-of-balance');
    assert.ok(finding, 'health check finds the company out of balance');
    assert.equal(finding.record?.id, tx.id);
    assert.match(finding.title, /Operating Co/);
    assert.match(finding.title, /\$185\.38/);
    const he = hebrew('dataChecks.companyOutOfBalance', { company: 'Operating Co', amount: '$185.38' });
    assert.match(he, /Operating Co/);
    assert.match(he, /\$185\.38/);
    const item = checklist([tx]).find(i => i.id === 'trial-balance')!;
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /Operating Co/);
    assert.match(item.detail, /\$185\.38/);
    assert.equal(readyToClose(checklist([tx])).ready, false);
  });
});
