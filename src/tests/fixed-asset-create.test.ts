/**
 * Adding a fixed asset (item 10): the purchase posts one balanced entry (asset account up, bank or
 * owner contribution down), writes an audit row, refuses a locked month and a second place-in-service,
 * and the straight-line schedule adds up to cost minus salvage with no stray minor unit in USD, ILS
 * and JPY.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { depreciationSchedule } from '../areas/assets/domain/depreciationEngine';
import type { FixedAsset } from '../types';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

const skip = !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set';
let app: Companies;
before(async () => { if (!skip) app = await startCompanies('fixed-asset-create'); });
after(async () => { await app?.stop(); });

const accountRows = [
  { code: '1010', name: 'Bank', type: 'asset', category: 'Cash' },
  { code: '1610', name: 'Equipment', type: 'asset', category: 'Fixed assets' },
  { code: '1690', name: 'Accumulated Depreciation', type: 'asset', category: 'Fixed assets' },
  { code: '3000', name: "Owner's Contribution", type: 'equity', category: 'Equity' },
  { code: '6820', name: 'Depreciation Expense', type: 'expense', category: 'Operating' },
];

test('adding an asset posts a balanced entry, writes an audit row, and a second place-in-service is refused', { skip, timeout: 120_000 }, async () => {
  const c = await app.company({ name: 'Fixed Asset Works', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: {} });
  await c.importRows('accounts', accountRows);
  await c.readChart();

  const added = await c.run('asset.create', {
    name: 'Delivery van', purchaseDate: '2026-06-15', assetAccountId: c.account('1610'),
    paymentAccountId: c.account('1010'), costCents: 1_200_000, usefulLifeMonths: 12, salvageValueCents: 100_000,
  });
  assert.ok(added.assetId);
  assert.ok(added.transactionId);
  const asset = (await c.rows('assets')).find(a => a.id === added.assetId) as Row;
  assert.deepEqual([asset.status, asset.awaitingService, asset.fundedDirect, asset.usefulLifeMonths, asset.purchasePriceCents, asset.salvageValueCents],
    ['in_progress', true, true, 12, 1_200_000, 100_000]);
  assert.equal(asset.accumulatedDepreciationCents, 0);

  const entry = (await c.rows('transactions')).find(t => t.id === added.transactionId) as Row;
  assert.ok(entry);
  assert.equal(entry.metadata?.type, 'asset-purchase');
  const lines = (entry.lines as Array<{ accountId: string; amountCents: number }>);
  assert.equal(lines.reduce((sum, l) => sum + l.amountCents, 0), 0, 'the entry balances');
  assert.deepEqual(
    Object.fromEntries(lines.map(l => [l.accountId, l.amountCents])),
    { [c.account('1610')]: 1_200_000, [c.account('1010')]: -1_200_000 },
  );
  const tb = await c.trialBalance('2026-06-30');
  assert.deepEqual([tb['1610'], tb['1010']], [1_200_000, -1_200_000]);

  const audit = (await c.rows('auditLogs')).find(a => a.action === 'ASSET_ADDED' && a.entityId === added.assetId) as Row;
  assert.ok(audit, 'an audit row is written for the new asset');
  assert.match(String(audit.details?.description || audit.description || ''), /Delivery van/);
  assert.equal(audit.transactionId ?? audit.details?.transactionId, added.transactionId);

  // A second new asset can come from the owner's contribution instead of a bank account.
  const contributed = await c.run('asset.create', {
    name: 'Workshop tools', purchaseDate: '2026-06-20', assetAccountId: c.account('1610'),
    paymentAccountId: c.account('3000'), costCents: 50_000, usefulLifeMonths: 6,
  });
  const contributedEntry = (await c.rows('transactions')).find(t => t.id === contributed.transactionId) as Row;
  assert.deepEqual(
    Object.fromEntries((contributedEntry.lines as Array<{ accountId: string; amountCents: number }>).map(l => [l.accountId, l.amountCents])),
    { [c.account('1610')]: 50_000, [c.account('3000')]: -50_000 },
  );
  assert.equal((await c.rows('assets')).length, 2, 'adding never changes an existing asset');

  const first = await c.run('asset.placeservice', { assetId: added.assetId, date: '2026-06-15', assetAccountId: c.account('1610') });
  assert.equal(first.transactionId, '', 'the purchase was already posted, so placing in service posts no second entry');
  const second = await c.refused('asset.placeservice', { assetId: added.assetId, date: '2026-06-16', assetAccountId: c.account('1610') });
  assert.equal(second.status, 409);
  assert.match(String(second.body.message), /already in service/);

  const placed = (await c.rows('assets')).find(a => a.id === added.assetId) as Row;
  const schedule = depreciationSchedule(placed as FixedAsset);
  assert.equal(schedule.length, 12);
  assert.equal(schedule[0].month, '2026-07');
  assert.equal(schedule.reduce((sum, row) => sum + row.amountCents, 0), 1_100_000);
  assert.equal(schedule.at(-1)!.bookValueCents, 100_000);
});

test('a locked month is refused and writes no asset', { skip, timeout: 120_000 }, async () => {
  const c = await app.company({ name: 'Closed Month Co', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: {} });
  await c.importRows('accounts', accountRows);
  await c.readChart();
  await c.closeMonth('2026-05');
  const before = (await c.rows('assets')).length;
  const refused = await c.refused('asset.create', {
    name: 'Too late', purchaseDate: '2026-05-20', assetAccountId: c.account('1610'),
    paymentAccountId: c.account('1010'), costCents: 100_000, usefulLifeMonths: 12,
  });
  assert.equal(refused.status, 409);
  assert.match(String(refused.body.message), /lock|closed/i);
  assert.equal((await c.rows('assets')).length, before);
  assert.equal((await c.rows('transactions')).length, 0);
});

test('the straight-line schedule adds up to cost minus salvage with no stray minor unit in USD, ILS and JPY', () => {
  const cases: Array<[string, number, number, number]> = [
    ['USD', 100_001, 1_001, 7],
    ['ILS', 123_457, 0, 11],
    ['JPY', 999_999, 9_999, 13],
  ];
  for (const [currency, cost, salvage, months] of cases) {
    const asset = {
      id: `a_${currency}`, uid: 'u', workspaceId: 'w', name: `${currency} asset`,
      purchaseDate: '2026-01-15', purchasePriceCents: cost, salvageValueCents: salvage,
      usefulLifeYears: months / 12, usefulLifeMonths: months, depreciationMethod: 'straight-line',
      accumulatedDepreciationCents: 0, status: 'active', createdAt: '2026-01-15',
    } as FixedAsset;
    const schedule = depreciationSchedule(asset);
    assert.equal(schedule.length, months, currency);
    assert.ok(schedule.every(row => Number.isSafeInteger(row.amountCents) && row.amountCents >= 0), currency);
    assert.equal(schedule.reduce((sum, row) => sum + row.amountCents, 0), cost - salvage, `${currency}: scheduled total`);
    assert.equal(schedule.at(-1)!.accumulatedCents, cost - salvage, `${currency}: accumulated`);
    assert.equal(schedule.at(-1)!.bookValueCents, salvage, `${currency}: closing book value`);
    assert.ok(schedule.reduce((sum, row) => sum + row.amountCents, 0) <= cost, `${currency}: never passes cost`);
  }
});
