/** The copy that opens books in another home currency (#1319 ANY-8 b): new ids, pointers that follow, money at the rate, and private things left behind. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyForNewBooks, type BookRow } from '../lib/newBooksCopy';

const row = (collection: string, id: string, data: Record<string, unknown>): BookRow => ({ collection, id, data: { workspaceId: 'old', ...data } });
const copy = (rows: BookRow[], workspace: Record<string, unknown> = {}, to = 'JPY', rate = 150) =>
  copyForNewBooks(rows, workspace, { fromWorkspace: 'old', toWorkspace: 'new', uid: 'u', now: 'now', from: 'USD', to, rate, newId: collection => `${collection}-new` });
const find = (result: ReturnType<typeof copy>, collection: string) => result.rows.find(r => r.collection === collection)!;

test('a customer crosses with the credit limit at the rate, and without the private link or the old total', () => {
  const result = copy([
    row('vendors', 'v1', { name: 'Paper Mill' }),
    row('customers', 'c1', { name: 'Corner Cafe', linkedVendorId: 'v1', balanceCents: 900, portalToken: 'secret', metadata: { creditLimitCents: 500000 } }),
    row('invoices', 'i1', { totalCents: 100 }),
  ]);
  const { id, data } = find(result, 'customers');
  assert.equal(id, 'customers-new');
  assert.equal(data.linkedVendorId, 'vendors-new');
  assert.equal(data.workspaceId, 'new');
  assert.deepEqual(data.metadata, { creditLimitCents: 750000 }, '$5,000.00 is ¥750,000, which has no smaller unit');
  assert.ok(!('portalToken' in data) && !('balanceCents' in data));
  assert.equal(result.rows.length, 2, 'only the named tables cross');
});

test('an account keeps the currency of its own bank, and one that never named it is in the old currency', () => {
  const cash = { type: 'asset', subtype: 'bank', code: '1000', balanceCents: 5 };
  assert.equal(find(copy([row('chartAccounts', 'a', { ...cash, name: 'Checking' })]), 'chartAccounts').data.currency, 'USD');
  assert.equal(find(copy([row('chartAccounts', 'a', { ...cash, name: 'Checking', currency: 'EUR' })]), 'chartAccounts').data.currency, 'EUR');
  const rent = find(copy([row('chartAccounts', 'a', { type: 'expense', code: '6000', name: 'Rent', currency: 'USD', balanceCents: 5 })]), 'chartAccounts').data;
  assert.deepEqual([rent.currency, rent.balanceCents], ['JPY', 0]);
});

test('settings follow the new ids, and access, plan and private values stay behind', () => {
  const { settings } = copy([row('chartAccounts', 'a', { type: 'expense', name: 'Rent' })], {
    defaultAccountMappings: { rent: 'a' }, stockMovesAccountId: 'a', timezone: 'Europe/Paris', roles: { u: 'owner' }, plan: 'pro', scheduledReports: [1], currency: 'USD',
  });
  assert.deepEqual(settings, { timezone: 'Europe/Paris', defaultAccountMappings: { rent: 'chartAccounts-new' }, stockMovesAccountId: 'chartAccounts-new' });
});

test("a label value's id is made from the books' id, so it keeps that rule", () => {
  const result = copy([row('dimensionNodes', 'old_branch_north', { id: 'north', name: 'North' })]);
  assert.deepEqual([result.rows[0].id, result.rows[0].data.id], ['new_branch_north', 'north']);
});
