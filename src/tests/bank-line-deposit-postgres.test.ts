/**
 * One bank deposit that holds the money of many customers, less a fee (reconciliations.banklinedeposit).
 * Bryn Corner is paid through a card company, which sends 375.50 for: invoice 1 (Alder, 100.00 Harbour and 200.00 Mill),
 * invoice 2 (Birch, 50.00 Harbour), 25.00 of the 40.00 of invoice 3 (Alder, Harbour), a sale of 20.00 without an invoice
 * (Harbour), less a fee of 9.50 (Harbour) and a refund of 10.00 (Mill).
 * Harbour: 100 + 50 + 25 + 20 - 9.50 = 185.50. Mill: 200 - 10 = 190.00.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import { withRequiredOn } from '../lib/requiredLabels';
import { heldByBranch } from './helpers/heldByBranch';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' };
const BRANCHES = [H.location, M.location];
const OPTIONS = { timeout: 120_000 };
const DEPOSIT = 'reconciliations.banklinedeposit';

describe('a bank deposit of many customers', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let first: Company, second: Company;
  before(async () => { app = await startCompanies('many-paid'); });
  after(async () => { await app?.stop(); });

  const open = async (name: string, statement: string[], ownBalance = true): Promise<Company> => {
    const c = await app.company({ name, kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance } } });
    await c.importRows('accounts', [['6710', 'Card fees', 'expense'], ['4090', 'Refunds given', 'revenue']].map(([code, title, type]) => ({ code, name: title, type })));
    await c.readChart();
    await c.importRows('customers', [{ name: 'Alder & Finch' }, { name: 'Birch Works' }]);
    await c.importStatement(['Date,Description,Amount', ...statement].join('\n'));
    return c;
  };
  const say = (answer: { status: number; body: Row }) => `${answer.status} ${answer.body.error?.message ?? answer.body.message ?? JSON.stringify(answer.body)}`;

  test('pays every invoice, books the fee, and leaves one deposit that matches the bank', OPTIONS, async () => {
    const c = await open('Bryn Corner', ['2026-01-20,CARDCO PAYOUT 881,375.50']);
    first = c;
    const one = await c.invoice('INV-1', 'Alder & Finch', '2026-01-10', '2026-02-10', [['4000', 100_00, H], ['4000', 200_00, M]]);
    const two = await c.invoice('INV-2', 'Birch Works', '2026-01-11', '2026-02-10', [['4000', 50_00, H]]);
    const three = await c.invoice('INV-3', 'Alder & Finch', '2026-01-12', '2026-02-10', [['4000', 40_00, H]]);
    const line = await c.bankLine('CARDCO');
    const input = {
      id: line.id, bankAccountId: c.account('1010'),
      allocations: [{ documentId: one, amountCents: 300_00 }, { documentId: two, amountCents: 50_00 }, { documentId: three, amountCents: 25_00 }],
      otherLines: [
        { accountId: c.account('6710'), amountCents: -9_50, description: 'Card fee', dimensions: H },
        { accountId: c.account('4090'), amountCents: -10_00, description: 'Refund', dimensions: M },
        { accountId: c.account('4000'), amountCents: 20_00, description: 'Counter sale', dimensions: H },
      ],
    };

    const nothingYet = async () => {
      assert.equal((await c.rows('payments')).length, 0);
      assert.equal((await c.bankLine('CARDCO')).status, 'pending');
      assert.equal((await c.rows('chartAccounts')).some(a => a.name === 'Undeposited Funds'), false);
    };
    const short = await c.refused(DEPOSIT, { ...input, otherLines: input.otherLines.slice(1) });
    assert.match(say(short), /^400 .*\$385\.00.*\$375\.50/);
    const tooMuch = await c.refused(DEPOSIT, { ...input, allocations: [{ documentId: one, amountCents: 300_00 }, { documentId: two, amountCents: 60_00 }, { documentId: three, amountCents: 15_00 }] });
    assert.match(say(tooMuch), /^4\d\d .*INV-2 has only/);
    const twice = await c.refused(DEPOSIT, { ...input, allocations: [...input.allocations, { documentId: two, amountCents: 1_00 }] });
    assert.match(say(twice), /^400 .*only once/);
    for (const [command, wrong] of [
      [DEPOSIT, { ...input, id: 'a/b' }], [DEPOSIT, { ...input, allocations: [{ documentId: 'a/b', amountCents: 375_50 }], otherLines: [] }],
      ['reconciliations.banklinepay', { id: 'a/b', bankAccountId: input.bankAccountId, allocations: [{ documentId: one, amountCents: 300_00 }] }],
    ] as const) assert.match(say(await c.refused(command, wrong)), /^400 An id cannot contain a slash/, 'an id no record can have is a refusal, not a fault of the server');
    await nothingYet();

    const done = await c.run(DEPOSIT, input);
    await c.readChart();
    assert.equal(done.totalCents, 375_50);
    const payments = await c.rows('payments');
    assert.deepEqual(payments.map(p => [p.contactName, p.amountCents, p.date, p.depositTransactionId]).sort(), [
      ['Alder & Finch', 325_00, '2026-01-20', done.transactionId], ['Birch Works', 50_00, '2026-01-20', done.transactionId]]);
    assert.equal(new Set(payments.map(p => p.number)).size, 2, 'each payment has its own number');
    const invoices = new Map((await c.rows('invoices')).map(i => [i.id, [i.status, i.amountPaidCents]]));
    assert.deepEqual([invoices.get(one), invoices.get(two), invoices.get(three)?.[1]], [['paid', 300_00], ['paid', 50_00], 25_00]);
    const matched = await c.bankLine('CARDCO');
    assert.deepEqual([matched.status, matched.matchedTransactionId], ['matched', done.transactionId]);

    const holding = (await c.rows('chartAccounts')).filter(a => a.name === 'Undeposited Funds');
    assert.equal(holding.length, 1);
    assert.deepEqual(await heldByBranch(c, String(holding[0].code), '2026-01-31'), {}, 'nothing stays waiting');
    assert.deepEqual(await heldByBranch(c, '1010', '2026-01-31'), { 'Harbour Street': 185_50, 'Mill Lane': 190_00 });
    assert.deepEqual(await heldByBranch(c, '6710', '2026-01-31'), { 'Harbour Street': 9_50 });
    await c.booksAgree('2026-01-01', '2026-01-31', 'location', BRANCHES, { ownBalance: true });
    const again = await c.refused(DEPOSIT, input);
    assert.match(say(again), /^409 .*already matched/);

    // undone: the deposit first, which frees the bank line and lets the payments be voided
    const early = await c.refused('payment.void', { paymentId: payments[0].id, reason: 'Wrong invoices' });
    assert.match(say(early), /^409 .*undo the deposit first/);
    await c.run('journal.reverse', { id: done.transactionId, reversalDate: '2026-01-20', reason: 'Wrong invoices' });
    assert.equal((await c.bankLine('CARDCO')).status, 'pending');
    // and the same deposit again, from the payments that wait now
    const redone = await c.run(DEPOSIT, { id: line.id, bankAccountId: c.account('1010'), paymentIds: payments.map(p => p.id), otherLines: input.otherLines });
    assert.deepEqual([redone.depositedPayments, redone.payments], [2, []]);
    assert.deepEqual(await heldByBranch(c, '1010', '2026-01-31'), { 'Harbour Street': 185_50, 'Mill Lane': 190_00 });
    assert.equal((await c.rows('chartAccounts')).filter(a => a.name === 'Undeposited Funds').length, 1);
    await c.booksAgree('2026-01-01', '2026-01-31', 'location', BRANCHES, { ownBalance: true });
  });

  test('refuses money that went out and an invoice of other books', OPTIONS, async () => {
    const c = await open('Cedar Yard', ['2026-01-20,PAYOUT,100.00', '2026-01-21,RENT,-80.00'], false);
    second = c;
    const mine = await c.invoice('INV-1', 'Alder & Finch', '2026-01-10', '2026-02-10', [['4000', 100_00, H]]);
    const half = await c.invoice('INV-2', 'Alder & Finch', '2026-01-10', '2026-02-10', [['4000', 50_00, H]]);
    const theirs = await first.invoice('INV-9', 'Alder & Finch', '2026-01-10', '2026-02-10', [['4000', 100_00, H]]);
    const payout = (await c.bankLine('PAYOUT')).id, rent = (await c.bankLine('RENT')).id, bankAccountId = c.account('1010');
    assert.match(say(await c.refused(DEPOSIT, { id: rent, bankAccountId, allocations: [{ documentId: mine, amountCents: 80_00 }] })), /^400 .*went out/);
    assert.match(say(await c.refused(DEPOSIT, { id: payout, bankAccountId, allocations: [{ documentId: theirs, amountCents: 100_00 }] })), /^404/);
    assert.match(say(await c.refused(DEPOSIT, { id: payout, bankAccountId, otherLines: [{ accountId: c.account('4000'), amountCents: 100_00 }] })), /^400 .*at least one/);
    assert.match(say(await c.refused(DEPOSIT, { id: payout, bankAccountId, allocations: [{ documentId: mine, amountCents: 100_00 }], otherLines: [{ accountId: first.account('6710'), amountCents: -1_00 }] })), /^4\d\d /);
    // a plain payment from a bank line says why it is refused too; it answered with an internal error
    assert.match(say(await c.refused('reconciliations.banklinepay', { id: payout, bankAccountId, allocations: [{ documentId: half, amountCents: 60_00 }] })), /^400 .*INV-2 has only \$50\.00 left/);
    assert.equal((await c.rows('payments')).length, 0);
  });

  test('a fee needs the label its account asks for, and money that waits is added by its payments', OPTIONS, async () => {
    const c = second;
    const payout = (await c.bankLine('PAYOUT')).id, bankAccountId = c.account('1010'), fees = c.account('6710');
    const invoice = await c.invoice('INV-3', 'Birch Works', '2026-01-10', '2026-02-10', [['4000', 103_00, H]]);
    const saved = (await app.db.collection('workspaces').doc(c.id).get()).data() as Row;
    await c.run('workspace.dimensionaxes', { dimensions: withRequiredOn(saved.dimensions, 'location', { accountIds: [fees], since: '2026-01-01', refuse: true }) });
    const allocations = [{ documentId: invoice, amountCents: 103_00 }];
    assert.match(say(await c.refused(DEPOSIT, { id: payout, bankAccountId, allocations, otherLines: [{ accountId: fees, amountCents: -3_00 }] })), /^400 .*on Card fees \(a required label\)/);

    await c.addAccount('1015', 'Undeposited Funds', 'asset', 'Undeposited Funds');
    assert.match(say(await c.refused(DEPOSIT, { id: payout, bankAccountId, allocations, otherLines: [{ accountId: c.account('1015'), amountCents: -3_00 }] })), /^400 .*choosing its payments/);
    const late = await c.run('payment.receive', { paymentDate: '2026-01-25', amountCents: 103_00, cashAccountId: c.account('1015'), allocations: [{ documentId: invoice, documentType: 'invoice', amountCents: 103_00 }] });
    assert.match(say(await c.refused(DEPOSIT, { id: payout, bankAccountId, paymentIds: [late.paymentId], otherLines: [{ accountId: fees, amountCents: -3_00, dimensions: H }] })), /^409 .*came in on 2026-01-25: choose that day or a later one/);
    assert.equal((await c.bankLine('PAYOUT')).status, 'pending');
  });
});
