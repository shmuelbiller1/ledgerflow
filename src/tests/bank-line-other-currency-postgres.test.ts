/**
 * A bank line in another currency, spread over accounts (reconciliations.banklinesplit).
 * Fern & Vale keeps dollars and has an account in pounds and one in yen. On 14 January a pound is worth 1.2345 dollars and
 * a yen 0.0065. 100.10 pounds go out: 60.05 for paper (74.13) and 40.05 for post (49.44), together 123.57.
 * 5,000 yen come in: 32.50. The day of the third line has no rate, so a person gives one: 10.00 pounds at 1.3 are 13.00.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dayRateSource } from '../server/services/dayRateService';
import { stepMayRecordAlone } from '../server/services/partnerRecording';

const SPLIT = 'reconciliations.banklinesplit';

describe('a bank line in another currency over several accounts', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  const read = dayRateSource.read;
  before(async () => {
    dayRateSource.read = async (currency, home, date) => (home === 'USD' && date === '2026-01-14' ? ({ GBP: 1.2345, JPY: 0.0065 } as Record<string, number>)[currency] : undefined);
    app = await startCompanies('other-money');
  });
  after(async () => { dayRateSource.read = read; await app?.stop(); });
  const say = (answer: { status: number; body: Row }) => `${answer.status} ${answer.body.error?.message ?? answer.body.message ?? JSON.stringify(answer.body)}`;

  test('is booked at the rate of its day, in its own money and in the books\' money', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Fern & Vale', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['Mill Lane'] } } });
    await c.importRows('accounts', [['1015', 'Pounds account', 'asset', 'Cash'], ['1016', 'Yen account', 'asset', 'Cash'], ['6810', 'Paper', 'expense', 'Expenses'], ['6820', 'Post', 'expense', 'Expenses'], ['4810', 'Interest received', 'revenue', 'Revenue']]
      .map(([code, name, type, category]) => ({ code, name, type, category })));
    await c.readChart();
    const accounts = app.db.collection('chartAccounts');
    await accounts.doc(c.account('1015')).update({ currency: 'GBP' });
    await accounts.doc(c.account('1016')).update({ currency: 'JPY' });
    await c.importStatement(['Date,Description,Amount', '2026-01-14,PRINT SHOP,-100.10', '2026-01-14,INTEREST,5000', '2026-02-20,STAMPS,-10.00', '2026-01-15,CARDS,-7.00', '2026-02-21,YEN FEE,-5000', '2026-01-14,SMALL,-0.50'].join('\n'));
    const lineOf = async (text: string, change: Row) => { const { id } = await c.bankLine(text); await app.db.collection('bankLines').doc(id).update(change); return id as string; };
    const print = await lineOf('PRINT', { accountId: c.account('1015') });
    const interest = await lineOf('INTEREST', { accountId: c.account('1016'), amountCents: 5_000, currency: 'JPY' });
    const stamps = await lineOf('STAMPS', { accountId: c.account('1015') });
    const yen = await lineOf('YEN FEE', { accountId: c.account('1016'), amountCents: -5_000, currency: 'JPY' });
    const small = await lineOf('SMALL', { accountId: c.account('1015') });
    const cards = await lineOf('CARDS', { accountId: c.account('1010') });
    const parts = [{ accountId: c.account('6810'), amountCents: 60_05 }, { accountId: c.account('6820'), amountCents: 40_05 }];

    assert.match(say(await c.refused(SPLIT, { id: print, splits: parts.slice(1) })), /^400 .*£40\.05.*£100\.10/, 'a refusal speaks the line\'s money');
    assert.match(say(await c.refused(SPLIT, { id: print, exchangeRate: 12.345, splits: parts })), /^400 The exchange rate 12\.345 is far from 1\.2345/);
    const paper = await c.run(SPLIT, { id: print, splits: parts });
    const entry = (await app.db.collection('transactions').doc(paper.transactionId).get()).data()!;
    assert.deepEqual([entry.currency, entry.exchangeRate, entry.date, entry.metadata.exchangeRateSource], ['GBP', 1.2345, '2026-01-14', 'live']);
    assert.deepEqual(entry.lines.map((l: Row) => l.amountCents), [-100_10, 60_05, 40_05], 'kept in the money of the bank');
    assert.equal((await c.bankLine('PRINT')).status, 'matched');
    assert.deepEqual(await c.trialBalance('2026-01-31'), { 1015: -123_57, 6810: 74_13, 6820: 49_44 });

    const interest1 = await c.run(SPLIT, { id: interest, splits: [{ accountId: c.account('4810'), amountCents: 5_000 }] });
    assert.deepEqual(await c.trialBalance('2026-01-31'), { 1015: -123_57, 1016: 32_50, 4810: -32_50, 6810: 74_13, 6820: 49_44 });

    // taken off its entry and put back: pounds are compared with pounds
    const match = (data: Row) => ({ operations: [{ id: print, type: 'updateBankLine', data }] });
    await c.run('reconciliations.reconcile', match({ status: 'pending', matchedTransactionId: null }));
    assert.equal((await c.bankLine('PRINT')).status, 'pending');
    assert.match(say(await c.refused('reconciliations.reconcile', match({ status: 'matched', matchedTransactionId: interest1.transactionId }))), /^400 /, 'an entry in yen does not clear pounds');
    await c.run('reconciliations.reconcile', match({ status: 'matched', matchedTransactionId: paper.transactionId }));
    assert.equal((await c.bankLine('PRINT')).matchedTransactionId, paper.transactionId);

    // half a pound in fifty parts is 0.62 at the bank, not fifty times a rounded cent
    const before = (await c.trialBalance('2026-01-31'))[1015];
    await c.run(SPLIT, { id: small, splits: Array.from({ length: 50 }, () => ({ accountId: c.account('6820'), amountCents: 1 })) });
    assert.equal((await c.trialBalance('2026-01-31'))[1015], before - 62);

    const post = [{ accountId: c.account('6820'), amountCents: 10_00 }];
    assert.match(say(await c.refused(SPLIT, { id: stamps, splits: post })), /^409 The exchange rate of GBP on 2026-02-20 is not available/);
    assert.equal((await c.bankLine('STAMPS')).status, 'pending');
    // an app inside the owner's limits: the parts are pounds, and the limit is in dollars
    const limit = { currency: 'USD', perRecordCents: 1_000_000, perDayCents: 1_000_000, perWeekCents: 1_000_000 };
    const step = (id: string) => ({ id: 's1', command: SPLIT, input: { id, splits: post }, preview: {} });
    const alone = async (id: string) => stepMayRecordAlone(app.db, c.id, 'USD', step(id) as never, limit as never, []);
    assert.match(JSON.stringify(await alone(stamps)), /another currency waits for a person/);
    assert.doesNotMatch(JSON.stringify(await alone(cards)), /another currency/);

    const typed = await c.run(SPLIT, { id: stamps, exchangeRate: 1.3, splits: post });
    assert.equal((await app.db.collection('transactions').doc(typed.transactionId).get()).data()!.metadata.exchangeRateSource, 'typed');
    assert.equal((await c.trialBalance('2026-02-28'))[1015], -137_19, 'and the 0.62 above');

    // a rate of 1 is one dollar for one yen, not one cent for one yen
    const yenPart = [{ accountId: c.account('6820'), amountCents: 5_000 }];
    assert.match(say(await c.refused(SPLIT, { id: yen, exchangeRate: 0.000000001, splits: yenPart })), /^400 At the exchange rate 1e-9 this bank line is worth nothing in USD/);
    const had = (await c.trialBalance('2026-02-28'))[1016];
    await c.run(SPLIT, { id: yen, exchangeRate: 1, splits: yenPart });
    assert.equal((await c.trialBalance('2026-02-28'))[1016], had - 5_000_00);

    assert.match(say(await c.refused(SPLIT, { id: cards, exchangeRate: 1.3, splits: [{ accountId: c.account('6820'), amountCents: 7_00 }] })), /^400 This bank line is in USD/);
    await c.booksAgree('2026-01-01', '2026-12-31', 'location', ['Mill Lane']);
  });
});
