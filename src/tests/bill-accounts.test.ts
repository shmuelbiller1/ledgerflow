import test from 'node:test';
import assert from 'node:assert/strict';
import { billAccounts } from '../areas/purchases/domain/billAccounts';
import { makeChartAccount } from './fixtures';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash', code: '1010' }),
  makeChartAccount({ id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1200' }),
  makeChartAccount({ id: 'kiln', name: 'Kiln and tools', type: 'asset', category: 'Fixed Assets', code: '1500' }),
  makeChartAccount({ id: 'clay', name: 'Clay and glaze', type: 'expense', category: 'Expenses', code: '5000' }),
  makeChartAccount({ id: 'old', name: 'Old supplies', type: 'expense', category: 'Expenses', code: '5900', isArchived: true }),
  makeChartAccount({ id: 'sales', name: 'Class fees', type: 'income', category: 'Revenue', code: '4000' }),
];

test('a bill is for a cost or a thing bought, never for the bank, what customers owe or an archived account', () => {
  assert.deepEqual(billAccounts(accounts).map(a => a.id), ['kiln', 'clay']);
});

test('an account a saved bill already names stays on its list', () => {
  assert.deepEqual(billAccounts(accounts, ['old', 'bank', undefined]).map(a => a.id), ['bank', 'kiln', 'clay', 'old']);
});
