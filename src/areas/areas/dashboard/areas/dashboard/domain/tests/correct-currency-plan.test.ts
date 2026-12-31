import assert from 'node:assert/strict';
import test from 'node:test';
import { planCurrencyCorrection, renameCurrency } from '../lib/homeCurrencyCorrection';

const plan = (rows: Array<[string, Record<string, unknown>]>, workspace: Record<string, unknown> = {}) =>
  planCurrencyCorrection({ workspace, rows: rows.map(([collection, data], i) => ({ collection, id: `r${i}`, data })) }, 'USD', 'EUR');

test('a name is changed wherever it is kept, and what does not name it stays the same object', () => {
  const day = new Date('2026-12-01');
  const row = { currency: 'usd', note: 'USD', day, amountCents: 100, lines: [{ currencyCode: 'USD' }, { currency: 'GBP' }], other: { a: 1 } };
  const next = renameCurrency(row, 'USD', 'EUR');
  assert.deepEqual(next, { ...row, currency: 'EUR', lines: [{ currencyCode: 'EUR' }, { currency: 'GBP' }] });
  assert.equal(next.note, 'USD', 'words a person wrote are not touched');
  assert.equal(next.other, row.other);
  assert.equal(next.day, day);
  const untouched = { lines: [{ currency: 'GBP' }] };
  assert.equal(renameCurrency(untouched, 'USD', 'EUR'), untouched);
});

test('only the fields that change are written', () => {
  const { changes, blockers } = plan([['invoices', { currency: 'USD', amountCents: 5, status: 'draft' }], ['projects', { name: 'Harbour' }]]);
  assert.deepEqual(blockers, []);
  assert.deepEqual(changes, [{ collection: 'invoices', id: 'r0', fields: { currency: 'EUR' } }]);
});

test('money that was really converted, or another currency, stops it', () => {
  assert.deepEqual(plan([['transactions', { lines: [{ amountCents: 100, baseAmountCents: 130 }] }]]).blockers, ['rate']);
  assert.deepEqual(plan([['payments', { paymentExchangeRate: 1.2 }]]).blockers, ['rate']);
  assert.deepEqual(plan([['transactions', { exchangeRate: 1, lines: [{ amountCents: 100, baseAmountCents: 100 }] }]]).blockers, []);
  const other = plan([['bills', { currency: 'GBP' }], ['bills', { currency: 'CAD' }]]);
  assert.deepEqual([other.blockers, other.others], [['otherCurrency'], ['CAD', 'GBP']]);
  assert.deepEqual(plan([['customers', { currency: 'GBP' }], ['dimensionNodes', { defaultCurrency: 'CAD' }]]).blockers, [], 'a default is not an amount');
});

test('something already in the new currency is fine, but then it cannot be turned back exactly', () => {
  const found = plan([['bills', { currency: 'EUR' }], ['bills', { currency: 'USD' }]]);
  assert.deepEqual([found.blockers, found.changes.length, found.already], [[], 1, 1]);
});

test('a closed month anywhere, a linked entry, a payout and waiting work stop it', () => {
  assert.deepEqual(plan([], { softLockDate: '2026-10-31' }).blockers, ['closed']);
  assert.deepEqual(plan([], { worldPeriodLocks: { north: { lockDate: '2026-10-31' } } }).blockers, ['closed']);
  assert.deepEqual(plan([], { lockDate: null, worldPeriodLocks: null }).blockers, []);
  assert.deepEqual(plan([['transactions', { metadata: { isIntercompany: true } }]]).blockers, ['linkedBooks']);
  assert.deepEqual(plan([['payments', { payoutTransfer: { state: 'sent' } }]]).blockers, ['online']);
  assert.deepEqual(planCurrencyCorrection({ workspace: {}, rows: [], openDrafts: 2 }, 'USD', 'EUR').blockers, ['drafts']);
});

test('a bank that already says the new currency shows the pick was wrong', () => {
  assert.deepEqual(plan([['bankLines', { source: 'plaid', currency: 'EUR' }]]).blockers, []);
  assert.deepEqual(plan([['bankLines', { source: 'plaid' }]]).blockers, ['bank']);
  assert.deepEqual(plan([['bankLines', { source: 'csv' }]]).blockers, []);
});
