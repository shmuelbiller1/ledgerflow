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
  makeChartAccount({ id: 'savings', name: 'Personal Savings', type: 'asset', category: 'Cash', subtype: 'savings' }),
  makeChartAccount({ id: 'groceries', name: 'Owner Personal Groceries', type: 'expense', category: 'Personal' }),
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

  test('two identical entries that are not a deliberate repeat', () => {
    const tx = (id: string, extra: Partial<Transaction> = {}) => makeTransaction({
      id, date: '2026-09-14', description: 'Courier', currency: 'USD', ...extra,
      lines: [{ accountId: 'supplies', amountCents: 54_000 }, { accountId: 'bank', amountCents: -54_000 }],
    });
    const deliberate = [
      tx('repeat-a', { recurrenceOccurrenceKey: 'schedule-1:2026-09-14' }),
      tx('repeat-b', { recurrenceOccurrenceKey: 'schedule-1:2026-09-14' }),
    ];
    assert.equal(runDataChecks(context(deliberate)).filter(f => f.checkId === 'duplicate-entry').length, 0);
    const first = tx('dup-a'), second = tx('dup-b');
    const finding = runDataChecks(context([first, second])).find(f => f.checkId === 'duplicate-entry');
    assert.ok(finding);
    assert.equal(finding.record?.id, second.id);
    assert.match(finding.title, /2026-09-14/);
    assert.match(finding.title, /\$540\.00/);
    assert.match(finding.title, /Office Supplies/);
    const he = hebrew('dataChecks.identicalEntriesSameDateAmountAccounts', { date: '2026-09-14', amount: '$540.00', accounts: 'Office Supplies' });
    assert.match(he, /2026-09-14/);
    assert.match(he, /\$540\.00/);
    assert.match(he, /Office Supplies/);
    const items = checklist([first, second]);
    const item = items.find(i => i.id === 'duplicate-entry')!;
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /2026-09-14/);
    assert.match(item.detail, /\$540\.00/);
    assert.equal(readyToClose(items).ready, false);
  });

  test('a savings account with a negative balance', () => {
    const tx = makeTransaction({
      id: 'sav-1', date: '2026-09-20', description: 'Transfer out', currency: 'USD',
      lines: [{ accountId: 'savings', amountCents: -1_850_000 }, { accountId: 'supplies', amountCents: 1_850_000 }],
    });
    const finding = runDataChecks(context([tx])).find(f => f.checkId === 'negative-savings');
    assert.ok(finding);
    assert.equal(finding.record?.id, tx.id);
    assert.match(finding.title, /Personal Savings/);
    assert.match(finding.title, /\$18,500\.00/);
    const he = hebrew('dataChecks.savingsAccountHasNegativeBalance', { account: 'Personal Savings', amount: '$18,500.00' });
    assert.match(he, /Personal Savings/);
    assert.match(he, /\$18,500\.00/);
    const items = checklist([tx]);
    const item = items.find(i => i.id === 'negative-savings')!;
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /Personal Savings/);
    assert.match(item.detail, /\$18,500\.00/);
    assert.equal(readyToClose(items).ready, false);
  });

  test('company money pays a personal-looking cost', () => {
    const tx = makeTransaction({
      id: 'personal-1', date: '2026-09-18', description: 'Supermarket', currency: 'USD',
      lines: [{ accountId: 'groceries', amountCents: 12_450 }, { accountId: 'bank', amountCents: -12_450 }],
    });
    const business = makeTransaction({
      id: 'business-1', date: '2026-09-19', description: 'Printer paper', currency: 'USD',
      lines: [{ accountId: 'supplies', amountCents: 12_450 }, { accountId: 'bank', amountCents: -12_450 }],
    });
    assert.equal(runDataChecks(context([business])).filter(f => f.checkId === 'personal-cost').length, 0);
    const finding = runDataChecks(context([tx])).find(f => f.checkId === 'personal-cost');
    assert.ok(finding);
    assert.equal(finding.record?.id, tx.id);
    assert.match(finding.title, /Owner Personal Groceries/);
    assert.match(finding.title, /\$124\.50/);
    assert.match(finding.title, /Business Checking/);
    const he = hebrew('dataChecks.personalExpensePaidFromBusinessAccount', {
      account: 'Owner Personal Groceries', amount: '$124.50', source: 'Business Checking',
    });
    assert.match(he, /Owner Personal Groceries/);
    assert.match(he, /\$124\.50/);
    assert.match(he, /Business Checking/);
    const items = checklist([tx]);
    const item = items.find(i => i.id === 'personal-cost')!;
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /Owner Personal Groceries/);
    assert.match(item.detail, /\$124\.50/);
    assert.match(item.detail, /Business Checking/);
    assert.equal(readyToClose(items).ready, false);
  });

  test('an entry line with no company on it', () => {
    const tx = makeTransaction({
      id: 'missing-company-1', date: '2026-09-22', description: 'September fees', currency: 'USD',
      lines: [
        { accountId: 'supplies', amountCents: 1_850, dimensions: { world: 'Operating Co' } },
        { accountId: 'bank', amountCents: -1_850 },
      ],
    });
    const finding = runDataChecks(context([tx])).find(f => f.checkId === 'missing-company');
    assert.ok(finding);
    assert.equal(finding.record?.id, tx.id);
    assert.match(finding.title, /September fees/);
    assert.match(finding.title, /no Company/i);
    assert.match(finding.title, /Business Checking/);
    assert.match(finding.title, /\$18\.50/);
    const he = hebrew('dataChecks.entryLineHasNoCompany', {
      description: 'September fees', axis: 'Company', account: 'Business Checking', amount: '$18.50',
    });
    assert.match(he, /September fees/);
    assert.match(he, /Company/);
    assert.match(he, /Business Checking/);
    assert.match(he, /\$18\.50/);
    const items = checklist([tx]);
    const item = items.find(i => i.id === 'missing-company')!;
    assert.equal(item.status, 'blocker');
    assert.match(item.detail, /September fees/);
    assert.match(item.detail, /Company/);
    assert.match(item.detail, /Business Checking/);
    assert.match(item.detail, /\$18\.50/);
    assert.equal(readyToClose(items).ready, false);
  });
});
