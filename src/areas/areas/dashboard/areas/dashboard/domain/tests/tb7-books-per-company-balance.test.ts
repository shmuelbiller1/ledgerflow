import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ChartAccount, DimensionDefinition, Transaction } from '../types';
import { companyBalanceGaps, companyBalanceRefusal, settleCompanyRounding } from '../areas/accounting/domain/companyBooks';
import { DATA_CHECKS, runDataChecks } from '../lib/dataChecks';
import { buildCloseChecklist, readyToClose } from '../lib/closeChecklist';
import { settleHomeCurrency } from '../lib/txFilters';

const dimensions = [{ id: 'world', name: 'Company', isWorld: true }, { id: 'project', name: 'Project' }] as DimensionDefinition[];
const tx = (id: string, lines: Transaction['lines'], extra: Partial<Transaction> = {}) => ({
  id, workspaceId: 'ws', date: '2026-12-10', description: 'Test entry', status: 'posted', currency: 'USD', lines, ...extra,
}) as Transaction;
const line = (accountId: string, amountCents: number, company?: string) => ({
  accountId, amountCents, ...(company ? { dimensions: { world: company } } : {}),
});
const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1000' },
  { id: 'expense', name: 'Office expense', type: 'expense', category: 'Operating', code: '5000' },
] as unknown as ChartAccount[];
const checks = (ids: string[]) => DATA_CHECKS.filter(check => ids.includes(check.id));
const context = (transactions: Transaction[]) => ({
  transactions, accounts: accounts as never, invoices: [], bills: [], recurring: [], today: '2026-12-30', baseCurrency: 'USD', dimensions,
});

describe('TB-7 books per company must balance', () => {
  test('an entry that balances overall but not per company is refused', () => {
    const bad = tx('t1', [line('expense', 10000, 'Alpha'), line('bank', -10000, 'Beta')]);
    assert.equal(bad.lines.reduce((sum, l) => sum + (l.amountCents || 0), 0), 0);
    const gaps = companyBalanceGaps(bad, dimensions);
    assert.equal(gaps.length, 2);
    const refusal = companyBalanceRefusal(bad, dimensions);
    assert.ok(refusal);
    assert.match(refusal, /does not balance for Company/);
    assert.match(refusal, /Alpha|Beta/);
  });

  test('a company label on one side only is refused', () => {
    const bad = tx('t2', [line('expense', 10000, 'Alpha'), line('bank', -10000)]);
    assert.deepEqual(companyBalanceGaps(bad, dimensions), [{ kind: 'missing-company', line: 2 }]);
    assert.match(companyBalanceRefusal(bad, dimensions) || '', /line 2 has no Company/);
  });

  test('a company code and its current or historical name identify the same books', () => {
    const nodes = [{ id: 'A', dimensionId: 'world', description: 'Alpha Group', aliases: ['Old Alpha'] }] as never;
    const entry = tx('aliases', [line('bank', 1250, 'A'), line('expense', -1250, 'old alpha')], { currency: 'JPY' });
    assert.equal(companyBalanceRefusal(entry, dimensions, nodes), null);
  });

  test('an entry that balances within each company is accepted', () => {
    const good = tx('t3', [line('expense', 10000, 'Alpha'), line('bank', -10000, 'Alpha'), line('expense', 5000, 'Beta'), line('bank', -5000, 'Beta')]);
    assert.equal(companyBalanceRefusal(good, dimensions), null);
  });

  test('intercompany due-to and due-from lines balance each company in foreign currency', () => {
    // Alpha pays JPY 1,250 for Beta. Each company also has the corresponding intercompany line.
    const entry = tx('intercompany', [
      line('due-from', 1250, 'Alpha'), line('bank', -1250, 'Alpha'),
      line('expense', 1250, 'Beta'), line('due-to', -1250, 'Beta'),
    ], { currency: 'JPY' });
    assert.deepEqual(companyBalanceGaps(entry, dimensions), []);
    assert.equal(companyBalanceRefusal(entry, dimensions), null);
  });

  test('yen and dinar entries must balance within each company as well as overall', () => {
    const yen = tx('yen', [line('expense', 1_250, 'Alpha'), line('bank', -1_250, 'Beta')], { currency: 'JPY' });
    const dinar = tx('kwd', [line('expense', 12_500, 'Alpha'), line('bank', -12_500, 'Beta')], { currency: 'KWD' });
    for (const [entry, amount] of [[yen, 1_250], [dinar, 12_500]] as const) {
      assert.equal(entry.lines.reduce((sum, l) => sum + (l.amountCents || 0), 0), 0, 'the whole entry balances');
      assert.equal(companyBalanceGaps(entry, dimensions).length, 2, 'each company is off by the full amount');
      assert.match(companyBalanceRefusal(entry, dimensions) || '', new RegExp(`off by ${amount} minor units`));
      assert.match(companyBalanceRefusal(entry, dimensions) || '', /Alpha|Beta/);
    }
    const balancedYen = tx('yen-ok', [line('expense', 1_250, 'Alpha'), line('bank', -1_250, 'Alpha'), line('expense', 12_500, 'Beta'), line('bank', -12_500, 'Beta')], { currency: 'JPY' });
    assert.equal(companyBalanceRefusal(balancedYen, dimensions), null);
  });

  test('Data Health flags company imbalance and one company paying another cost', () => {
    const split = tx('split', [line('expense', 10000, 'Alpha'), line('bank', -10000, 'Beta')]);
    const paidOther = tx('other', [line('expense', 7000, 'Beta'), line('bank', -7000, 'Alpha')], { description: 'Alpha paid Beta cost' });
    const duplicate = tx('dup', [line('expense', 2000), line('bank', -2000)]);
    const duplicateAgain = tx('dup2', [line('expense', 2000), line('bank', -2000)]);
    const negative = tx('neg', [line('expense', 30000), line('bank', -30000)], { description: 'Overdrawn' });
    const found = runDataChecks(context([split, paidOther, duplicate, duplicateAgain, negative]), checks([
      'company-balance', 'company-pays-other-cost',
    ]));
    assert.ok(found.some(f => f.checkId === 'company-balance' && f.record?.id === 'split'));
    assert.ok(found.some(f => f.checkId === 'company-pays-other-cost' && f.record?.id === 'other'));
  });

  test('Data Health flags identical duplicate entries and a negative bank balance', () => {
    const duplicate = tx('dup', [line('expense', 2000), line('bank', -2000)]);
    const duplicateAgain = tx('dup2', [line('expense', 2000), line('bank', -2000)]);
    const negative = tx('neg', [line('expense', 30000), line('bank', -30000)], { description: 'Overdrawn' });
    const found = runDataChecks(context([duplicate, duplicateAgain, negative]), checks(['duplicate-entry', 'negative-bank-balance']));
    assert.ok(found.some(f => f.checkId === 'duplicate-entry' && f.record?.id === 'dup2'), 'the second identical entry is flagged');
    assert.ok(found.some(f => f.checkId === 'negative-bank-balance' && f.record?.id === 'bank'), 'the overdrawn bank account is flagged');
  });

  test('the month is not ready while a company does not balance', () => {
    const split = tx('split', [line('expense', 10000, 'Alpha'), line('bank', -10000, 'Beta')]);
    const items = buildCloseChecklist({
      month: '2026-12', baseCurrency: 'USD', transactions: [split], bankLines: [], invoices: [], bills: [], dimensions,
    });
    const trial = items.find(item => item.id === 'trial-balance')!;
    assert.equal(trial.status, 'blocker');
    assert.match(trial.detail, /Alpha|Beta/);
    assert.equal(readyToClose(items).ready, false);
  });

  test('a reversed original does not block the close checklist', () => {
    const original = tx('bad', [line('expense', 10000, 'Alpha'), line('bank', -10000, 'Beta')]);
    const reversal = tx('rev', [line('expense', -10000, 'Alpha'), line('bank', 10000, 'Beta')], {
      metadata: { isReversal: true, reversesTxId: 'bad' },
    });
    const items = buildCloseChecklist({
      month: '2026-12', baseCurrency: 'USD', transactions: [original, reversal], bankLines: [], invoices: [], bills: [], dimensions,
    });
    assert.equal(items.find(item => item.id === 'trial-balance')!.status, 'done');
  });

  test('a split with one unlabelled share is refused as missing a company', () => {
    const entry = tx('split-missing', [
      { accountId: 'expense', amountCents: 10000, splitAllocations: [
        { weight: 0.5, dimensions: { world: 'Alpha' } },
        { weight: 0.5, dimensions: {} },
      ] },
      line('bank', -10000, 'Alpha'),
    ]);
    assert.deepEqual(companyBalanceGaps(entry, dimensions), [{ kind: 'missing-company', line: 1 }]);
  });

  test('split allocations expand before the company balance check', () => {
    const entry = tx('split-alloc', [
      { accountId: 'expense', amountCents: 10000, splitAllocations: [
        { weight: 0.6, dimensions: { world: 'Alpha' } },
        { weight: 0.4, dimensions: { world: 'Beta' } },
      ] },
      line('bank', -6000, 'Alpha'), line('bank', -4000, 'Beta'),
    ]);
    assert.equal(companyBalanceRefusal(entry, dimensions), null);
  });

  test('different company ids with the same description never cancel each other', () => {
    const nodes = [
      { id: 'A', dimensionId: 'world', description: 'Twin' },
      { id: 'B', dimensionId: 'world', description: 'Twin' },
    ] as never;
    const entry = tx('twins', [line('expense', 10000, 'A'), line('bank', -10000, 'B')]);
    assert.equal(companyBalanceGaps(entry, dimensions, nodes).length, 2);
  });

  test('unstored home amounts are converted before comparing each company', () => {
    const entry = tx('fx-home', [
      { accountId: 'expense', amountCents: 100, exchangeRate: 2, dimensions: { world: 'Alpha' } },
      { accountId: 'bank', amountCents: -100, exchangeRate: 1, dimensions: { world: 'Alpha' } },
      { accountId: 'expense', amountCents: 100, exchangeRate: 1, dimensions: { world: 'Beta' } },
      { accountId: 'bank', amountCents: -100, exchangeRate: 2, dimensions: { world: 'Beta' } },
    ], { currency: 'EUR' });
    assert.equal(entry.lines.reduce((sum, l) => sum + (l.amountCents || 0), 0), 0);
    assert.equal(companyBalanceGaps(entry, dimensions, undefined, 'USD').length, 2);
  });

  test('home rounding is settled within each company instead of refusing balanced entries', () => {
    const entry = tx('rounded', [
      { accountId: 'expense', amountCents: 4, dimensions: { world: 'Alpha' } },
      { accountId: 'bank', amountCents: -2, dimensions: { world: 'Alpha' } },
      { accountId: 'bank', amountCents: -2, dimensions: { world: 'Alpha' } },
      { accountId: 'expense', amountCents: 2, dimensions: { world: 'Beta' } },
      { accountId: 'bank', amountCents: -1, dimensions: { world: 'Beta' } },
      { accountId: 'bank', amountCents: -1, dimensions: { world: 'Beta' } },
    ], { currency: 'EUR', exchangeRate: 0.6 });
    settleHomeCurrency(entry, 'USD');
    settleCompanyRounding(entry, dimensions, undefined, 'USD');
    assert.equal(companyBalanceGaps(entry, dimensions, undefined, 'USD').length, 0);
    assert.equal(entry.lines.reduce((sum, l) => sum + (l.baseAmountCents || 0), 0), 0);
  });
});
