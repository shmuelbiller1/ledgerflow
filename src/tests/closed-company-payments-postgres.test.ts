/**
 * One set of books for two companies (fictional), and January closed for one of them. A payment, an advance, a credit or a
 * refund never says which company it is for: the documents do. Before 24 December each of them was refused from then on, for
 * both companies and on every day. By hand: only what touches Alder in January is refused.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { lockMessage, namedWorlds, postingLock, WORLDS_UNKNOWN, type PeriodLockSettings } from '../lib/periodLock';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const world = (code: string) => ({ world: code });
const books = { currency: 'EUR', dimensions: [{ id: 'world', isWorld: true }], worldPeriodLocks: { ALDER: { lockDate: '2026-01-31' }, BIRCH: { lockDate: '2025-12-31' } } } as unknown as PeriodLockSettings;

test('not saying which company is refused only on a day that is closed for one', () => {
  assert.equal(postingLock('2026-02-01', books, 'u', WORLDS_UNKNOWN), null);
  const lock = postingLock('2026-01-31', books, 'u', WORLDS_UNKNOWN);
  assert.deepEqual(lock, { kind: 'world-unknown', through: '2026-01-31', world: 'ALDER' });
  assert.match(lockMessage('2026-01-31', lock!), /^Period Locked: 2026-01-31 is in a closed period for world ALDER \(closed through 2026-01-31\), and this does not say which world it is for\./);
  assert.equal(postingLock('2025-12-31', books, 'u', WORLDS_UNKNOWN)?.kind, 'world-unknown');
  assert.equal(postingLock(undefined, books, 'u', WORLDS_UNKNOWN)?.kind, 'world-unknown', 'no day at all is no open day');
  assert.deepEqual(namedWorlds({ amountCents: 5 }, books), []);
  assert.deepEqual(namedWorlds({ dimensions: world('ALDER') }, books), ['ALDER']);
});

describe('paying while one company has a closed month', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, customerId: string, vendorId: string;
  before(async () => {
    app = await startCompanies('closed-company-payments');
    c = await app.company({ name: 'Two firms', currency: 'EUR', timezone: 'Europe/Dublin', labels: {}, kinds: ['holding_company'] } as never);
    await c.run('workspace.dimensionnodes', { nodes: [{ id: 'ALDER', dimensionId: 'world', description: 'Alder Ltd' }, { id: 'BIRCH', dimensionId: 'world', description: 'Birch Ltd' }] });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    [customerId, vendorId] = [await c.idOf('customers', 'Acme'), await c.idOf('vendors', 'Claywork')];
  });
  after(async () => { await app?.stop(); });

  test('only what touches the closed company in its closed month is refused', { timeout: 120_000 }, async () => {
    const invoice = (number: string, code: string) => c.invoice(number, 'Acme', '2026-01-05', '2026-02-05', [['4000', 100_00, world(code)]]);
    const alder = await invoice('A-1', 'ALDER'), birch = await invoice('B-1', 'BIRCH'), birchBill = await c.bill('B-2', 'Claywork', '2026-01-05', '2026-02-05', [['5000', 50_00, world('BIRCH')]]);
    const credit = async (id: string, of: string) => {
      await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_${id}`, data: { number: id, customerId, customerName: 'Acme', invoiceId: of, date: '2026-01-06', status: 'open', currency: 'EUR', amountCents: 20_00, remainingCents: 20_00 } });
      return `${c.id}_${id}`;
    };
    const alderCredit = await credit('CN-A', alder), birchCredit = await credit('CN-B', birch);
    // before the close: money of Alder that waits to be taken to the bank, and an advance used for it
    await c.addAccount('1050', 'Undeposited Funds', 'asset', 'Cash');
    const received = async (amountCents: number, day: string, allocations: Row[], cashAccount: string) => { const number = `R-${day}-${amountCents}`; await c.run('payment.receive', { customerId, amountCents, paymentDate: day, paymentMethod: 'cash', cashAccountId: cashAccount, referenceNumber: number, allocations }); return (await c.rows('payments')).find(p => p.referenceNumber === number)!.id as string; };
    const heldForAlder = await received(1_00, '2026-01-10', [{ documentId: alder, documentType: 'invoice', amountCents: 1_00 }], c.account('1050'));
    const early = await received(2_00, '2026-01-11', [], c.account('1010'));
    await c.run('payment.apply', { paymentId: early, date: '2026-01-12', allocations: [{ documentId: alder, documentType: 'invoice', amountCents: 2_00 }] });
    await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'Alder Ltd' });

    const cash = c.account('1010');
    const said = async (name: string, input: Row) => { const a = await c.refused(name, input); assert.ok(a.status < 500, JSON.stringify(a.body)); return a.status < 300 ? 'done' : /Period Locked.*ALDER/.test(String(a.body.message ?? a.body.error)) ? 'closed' : `${a.status} ${JSON.stringify(a.body)}`; };
    const pay = (documentId: string, day: string, party: Row = { customerId }, documentType = 'invoice') => said('payment.receive', { ...party, amountCents: 10_00, paymentDate: day, paymentMethod: 'cash', cashAccountId: cash, allocations: [{ documentId, documentType, amountCents: 10_00 }] });
    const advance = (day: string) => said('payment.receive', { customerId, amountCents: 30_00, paymentDate: day, paymentMethod: 'cash', cashAccountId: cash, allocations: [] });
    const use = (creditId: string, documentId: string, day: string) => said('payment.creditapply', { kind: 'customer', creditId, documentId, amountCents: 5_00, date: day });
    const refund = (creditId: string, day: string) => said('payment.creditrefund', { kind: 'customer', creditId, amountCents: 5_00, cashAccountId: cash, date: day });
    const apply = async (documentId: string, day: string) => said('payment.apply', { paymentId: (await c.rows('payments')).find(p => p.unappliedCents >= 10_00)!.id, date: day, allocations: [{ documentId, documentType: 'invoice', amountCents: 5_00 }] });

    assert.deepEqual({
      'Birch paid in January': await pay(birch, '2026-01-20'), 'Birch pays its bill in January': await pay(birchBill, '2026-01-20', { vendorId }, 'bill'),
      'Alder paid in January': await pay(alder, '2026-01-20'), 'Alder paid in March': await pay(alder, '2026-03-20'),
      'an advance in January': await advance('2026-01-21'), 'used for Birch in January': await apply(birch, '2026-01-22'), 'used for Alder in January': await apply(alder, '2026-01-22'), 'used for Alder in March': await apply(alder, '2026-03-22'),
      'a credit of Birch used in January': await use(birchCredit, birch, '2026-01-23'), 'a credit of Alder used in January': await use(alderCredit, alder, '2026-01-23'), 'a credit of Alder used in March': await use(alderCredit, alder, '2026-03-23'),
      'a credit of Alder used for Birch in January': await use(alderCredit, birch, '2026-01-23'), 'a credit of Birch used for Alder in January': await use(birchCredit, alder, '2026-01-23'),
      'Alder\'s money taken to the bank in January': await said('payment.deposit', { bankAccountId: cash, paymentIds: [heldForAlder], date: '2026-01-15' }),
      'an advance used for Alder voided in January': await said('payment.void', { paymentId: early, date: '2026-01-25' }), 'the same without a day': await said('payment.void', { paymentId: early }),
      'Birch pays a credit back in January': await refund(birchCredit, '2026-01-24'), 'Alder pays a credit back in January': await refund(alderCredit, '2026-01-24'), 'Alder pays a credit back in March': await refund(alderCredit, '2026-03-24'),
    }, {
      'Birch paid in January': 'done', 'Birch pays its bill in January': 'done', 'Alder paid in January': 'closed', 'Alder paid in March': 'done',
      'an advance in January': 'done', 'used for Birch in January': 'done', 'used for Alder in January': 'closed', 'used for Alder in March': 'done',
      'a credit of Birch used in January': 'done', 'a credit of Alder used in January': 'closed', 'a credit of Alder used in March': 'done',
      'a credit of Alder used for Birch in January': 'closed', 'a credit of Birch used for Alder in January': 'closed',
      'Alder\'s money taken to the bank in January': 'closed',
      'an advance used for Alder voided in January': 'closed', 'the same without a day': 'done',
      'Birch pays a credit back in January': 'done', 'Alder pays a credit back in January': 'closed', 'Alder pays a credit back in March': 'done',
    });
    // undoing one follows the same rule
    const paid = (await c.rows('payments')).filter(p => p.allocations?.length);
    const of = (id: string) => paid.find(p => p.allocations.length === 1 && p.allocations[0].documentId === id && p.amountCents === 10_00)!;
    assert.equal(await said('payment.void', { paymentId: of(birch).id, date: '2026-01-25' }), 'done');
    assert.equal(await said('payment.void', { paymentId: of(alder).id, date: '2026-03-25' }), 'done');
    // money waiting to be taken to the bank: a deposit says nothing either, its payments do
    const waiting = async (documentId: string) => { const id = `${(await c.rows('payments')).length}`; await c.run('payment.receive', { customerId, amountCents: 5_00, paymentDate: '2026-03-26', paymentMethod: 'cash', cashAccountId: c.account('1050'), referenceNumber: id, allocations: [{ documentId, documentType: 'invoice', amountCents: 5_00 }] }); return (await c.rows('payments')).find(p => p.referenceNumber === id)!.id as string; };
    assert.equal(await said('payment.deposit', { bankAccountId: cash, paymentIds: [await waiting(alder), await waiting(birch)], date: '2026-03-27' }), 'done');
    // nothing of Alder's January moved
    const january = (await c.rows('transactions')).filter(t => String(t.date) <= '2026-01-31').flatMap(t => t.lines as Row[]).filter(l => l.dimensions?.world === 'ALDER');
    assert.deepEqual(january.filter(l => l.accountId === c.account('4000')).reduce((s, l) => s + l.amountCents, 0), -80_00, 'its invoice less its credit note, both from before the close');
    assert.equal(january.filter(l => l.accountId === cash).length, 0);
  });
});
