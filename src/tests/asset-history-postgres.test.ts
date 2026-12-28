/**
 * What an asset was on any day, and what happens to it when its depreciation is reversed or a sale of part of it is
 * undone. Tarnbrook Joinery (fictional), books in US dollars. Through the real commands and a real database.
 *
 * Worked out by hand: a saw of 3,600.00 bought on 10 January 2026, over 36 months from February: 100.00 a month.
 *   March's run is reversed on 31 March and run again: 200.00 lost by then, as if nothing had happened.
 *   April's run (300.00) is reversed on 5 May: 300.00 on 30 April, 200.00 on 5 May. May's run then posts April and May.
 *   Half is sold on 10 June for 2,000.00: with June's 100.00 the whole had lost 500.00, so 1,800.00 of cost and 250.00
 *   of depreciation leave, and the gain is 2,000.00 - 1,550.00 = 450.00. 1,800.00 less 250.00 stays.
 *   320.00 of work on 20 June lasts the 32 months from June to January 2029: 10.00 a month, so June's run posts 10.00.
 *   With that run reversed and the sale undone the saw is whole again and has the work: 3,920.00 less 400.00.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assetRegisterAsOf, depreciationLedgerOver } from '../areas/assets/server/assetRegisterService';
import { heldByBranch } from './helpers/heldByBranch';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

const skip = !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set';
let app: Companies;
before(async () => { if (!skip) app = await startCompanies('asset-history'); });
after(async () => { await app?.stop(); });

test('depreciation reversed, half of it sold and that undone: the asset, the register and the books agree on every day', { skip, timeout: 120_000 }, async () => {
  const c = await app.company({ name: 'Tarnbrook Joinery', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: {} });
  await c.importRows('accounts', [
    ['1610', 'Machines', 'asset'], ['1620', 'Machines, second shop', 'asset'], ['1690', 'Accumulated Depreciation', 'asset'],
    ['6820', 'Depreciation Expense', 'expense'], ['6830', 'Gain or loss on assets sold', 'expense'],
  ].map(([code, name, type]) => ({ code, name, type })));
  await c.readChart();
  const id = `${c.id}_saw`;
  const saw = async () => (await c.rows('assets')).find(a => a.id === id) as Row;
  /** cost and depreciation on a day: in the register, and the same in the books */
  const on = async (date: string, costCents: number, lostCents: number) => {
    const { totals } = await assetRegisterAsOf(app.db, c.id, date);
    assert.deepEqual([totals.costCents, totals.depreciationCents], [costCents, lostCents], `the register of ${date}`);
    assert.deepEqual([(await heldByBranch(c, '1610', date)).none ?? 0, -((await heldByBranch(c, '1690', date)).none ?? 0)], [costCents, lostCents], `the books of ${date}`);
  };
  const ledger = async (from: string, to: string) => {
    const [r] = (await depreciationLedgerOver(app.db, c.id, from, to)).rows;
    return [r.openingCents, r.periodCents, r.soldCents, r.closingCents, r.bookValueCents, r.months.join()];
  };
  const run = async (month: string) => (await c.run('period.depreciation', { month })).transactionId as string;
  const refused = async (name: string, input: Row, status: number, words: RegExp) => {
    const answer = await c.refused(name, input);
    assert.equal(answer.status, status, JSON.stringify(answer.body));
    assert.match(String(answer.body.message), words);
  };

  await c.entry('2026-01-10', 'Saw', [['1610', 3_600_00], ['1010', -3_600_00]]);
  await c.run('record.save', { collection: 'assets', create: true, id, data: {
    name: 'Saw', purchaseDate: '2026-01-10', purchasePriceCents: 3_600_00, salvageValueCents: 0, usefulLifeYears: 3, depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0,
    status: 'active', assetAccountId: c.account('1610'), accumulatedAccountId: c.account('1690'), expenseAccountId: c.account('6820'),
  } });
  await run('2026-02');
  const march = await run('2026-03');
  await refused('journal.reverse', { id: march, reversalDate: '2026-03-01' }, 400, /before the day it was posted for/);
  await c.run('journal.reverse', { id: march, reversalDate: '2026-03-31' });
  assert.deepEqual([(await saw()).accumulatedDepreciationCents, (await saw()).depreciatedThrough], [100_00, '2026-02']);
  assert.ok(await run('2026-03'), 'the month is posted again');
  await on('2026-03-31', 3_600_00, 200_00);

  const april = await run('2026-04');
  await c.run('journal.reverse', { id: april, reversalDate: '2026-05-05' });
  await on('2026-04-30', 3_600_00, 300_00);
  await on('2026-05-05', 3_600_00, 200_00);
  assert.deepEqual(await ledger('2026-05-01', '2026-05-10'), [300_00, -100_00, 0, 200_00, 3_400_00, '']);
  const may = await run('2026-05');
  assert.equal((await saw()).accumulatedDepreciationCents, 400_00);

  const sale = await c.run('asset.dispose', { assetId: id, date: '2026-06-10', proceedsCents: 2_000_00, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830'), portionPercent: 50 });
  assert.equal(sale.gainLossCents, 450_00);
  await on('2026-05-31', 3_600_00, 400_00);
  await on('2026-06-10', 1_800_00, 250_00);
  assert.deepEqual(await ledger('2026-06-01', '2026-06-30'), [400_00, 100_00, 250_00, 250_00, 1_550_00, '']);
  await refused('journal.reverse', { id: may, reversalDate: '2026-06-11' }, 409, /was sold or scrapped, whole or in part, after this depreciation/);

  await c.entry('2026-06-20', 'New blades', [['1610', 320_00], ['1010', -320_00]]);
  await c.run('asset.costaddition', { assetId: id, date: '2026-06-20', amountCents: 320_00 });
  const june = await run('2026-06');
  await on('2026-06-30', 2_120_00, 260_00);
  await refused('asset.undispose', { assetId: id }, 409, /was posted after this sale \(through 2026-06\); undo that first/);
  await c.run('journal.reverse', { id: june, reversalDate: '2026-06-30' });
  await c.run('asset.undispose', { assetId: id });
  await on('2026-06-30', 3_920_00, 400_00);
  assert.deepEqual([(await saw()).purchasePriceCents, (await saw()).accumulatedDepreciationCents, (await saw()).depreciatedThrough], [3_920_00, 400_00, '2026-05']);

  // moved to other accounts with what it had lost: the month goes back only after the move does
  await c.run('asset.transfer', { assetId: id, date: '2026-06-30', assetAccountId: c.account('1620') });
  assert.equal((await assetRegisterAsOf(app.db, c.id, '2026-06-29')).rows[0].category, 'Machines');
  assert.equal((await assetRegisterAsOf(app.db, c.id, '2026-06-30')).rows[0].category, 'Machines, second shop');
  await refused('journal.reverse', { id: may, reversalDate: '2026-06-30' }, 409, /was moved with this depreciation; undo the move/);
  await c.run('asset.undotransfer', { assetId: id });
  await c.run('journal.reverse', { id: may, reversalDate: '2026-06-30' });
  await on('2026-06-30', 3_920_00, 200_00);
});

test('two runs of one month with a sale between them are undone the last first', { skip, timeout: 120_000 }, async () => {
  // a press of 1,200.00 bought on 10 May over 12 months from June: 100.00 a month. June is run, half is sold for 550.00 on
  // 30 June (600.00 less 50.00: nothing gained), and 120.00 of work the same day lasts 12 months: June is run again for 10.00.
  const c = await app.company({ name: 'Tarnbrook Prints', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: {} });
  await c.importRows('accounts', [['1610', 'Machines', 'asset'], ['1690', 'Accumulated Depreciation', 'asset'], ['6820', 'Depreciation Expense', 'expense'], ['6830', 'Gain or loss on assets sold', 'expense']].map(([code, name, type]) => ({ code, name, type })));
  await c.readChart();
  const id = `${c.id}_press`;
  await c.entry('2026-05-10', 'Press', [['1610', 1_200_00], ['1010', -1_200_00]]);
  await c.run('record.save', { collection: 'assets', create: true, id, data: {
    name: 'Press', purchaseDate: '2026-05-10', purchasePriceCents: 1_200_00, salvageValueCents: 0, usefulLifeYears: 1, depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0,
    status: 'active', assetAccountId: c.account('1610'), accumulatedAccountId: c.account('1690'), expenseAccountId: c.account('6820'),
  } });
  const first = (await c.run('period.depreciation', { month: '2026-06' })).transactionId as string;
  const sale = await c.run('asset.dispose', { assetId: id, date: '2026-06-30', proceedsCents: 550_00, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830'), portionPercent: 50 });
  assert.equal(sale.gainLossCents, 0);
  await c.entry('2026-06-30', 'New rollers', [['1610', 120_00], ['1010', -120_00]]);
  await c.run('asset.costaddition', { assetId: id, date: '2026-06-30', amountCents: 120_00 });
  const second = (await c.run('period.depreciation', { month: '2026-06' })).transactionId as string;
  assert.equal((await c.rows('assets'))[0].accumulatedDepreciationCents, 60_00);

  assert.equal((await c.refused('journal.reverse', { id: first, reversalDate: '2026-06-30' })).status, 409, 'half of it was sold on the first run');
  assert.equal((await c.refused('asset.undispose', { assetId: id })).status, 409, 'the second run came after the sale');
  await c.run('journal.reverse', { id: second, reversalDate: '2026-06-30' });
  await c.run('asset.undispose', { assetId: id });
  await c.run('journal.reverse', { id: first, reversalDate: '2026-06-30' });
  const [press] = await c.rows('assets');
  assert.deepEqual([press.purchasePriceCents, press.accumulatedDepreciationCents, press.depreciatedThrough], [1_320_00, 0, null]);
  assert.deepEqual([(await heldByBranch(c, '1610', '2026-06-30')).none, (await heldByBranch(c, '1690', '2026-06-30')).none ?? 0], [1_320_00, 0]);
});
