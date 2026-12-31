/**
 * #1319 ANY-4 (review of #1601): books that posted an invoice on the account for money kept back, before the default was
 * put right, must still be settled there. Worked by hand, whole euros:
 *   old invoice 500 on 1225 (kept back), new invoice 300 on 1210 (receivable); one payment of 800 clears both;
 *   old invoice 200 on 1225: 50 credited, 30 of the credit paid back and 20 used, 90 paid, 90 written off: 200 - 20 - 90 - 90 = 0;
 *   an advance of 100 used on an old invoice of 100;
 *   an old invoice of 70, paid, is credited 70 and the credit used on a new invoice of 70: it moves from 1225 to 1210;
 *   old invoice 60 North, new invoice 40 South, one payment of 130 (30 stays as a deposit): each branch ends at 0. Every receivable ends at 0.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('what settles a document goes where its own entry put it', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId: string;
  /** Choose the receivable as the owner would in Settings; '' for none. */
  const receivable = (code: string) => app.db.collection('workspaces').doc(c.id).update({ defaultAccountMappings: code ? { ar: c.account(code) } : {} });
  const invoiced = async (code: string, number: string, amount: number) => {
    await receivable(code);
    const id = await c.invoice(number, 'Acme', '2026-09-01', '2026-09-30', [['4000', amount]]);
    await receivable('');
    return id;
  };
  // an automatic step is dated today, whichever year that is
  const LAST_DAY = '2099-12-31';
  const owed = async () => { const tb = await c.trialBalance(LAST_DAY); return [tb['1210'] || 0, tb['1225'] || 0]; };
  const pay = (amountCents: number, allocations: Array<[string, number]>) => c.run('payment.receive', {
    customerId, amountCents, paymentDate: '2026-09-10', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: allocations.map(([documentId, cents]) => ({ documentId, documentType: 'invoice', amountCents: cents })),
  });
  before(async () => {
    app = await startCompanies('any4-settled');
    c = await app.company({ name: 'Slate & Sparrow', kinds: ['construction'], currency: 'EUR', timezone: 'Europe/Vienna', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    customerId = await c.idOf('customers', 'Acme');
  });
  after(async () => { await app?.stop(); });

  test('one payment for an old and a new invoice clears each on its own account', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-1', 500_00), now = await invoiced('', 'I-2', 300_00);
    assert.deepEqual(await owed(), [300_00, 500_00]);
    await pay(800_00, [[now, 300_00], [old, 500_00]]);
    assert.deepEqual(await owed(), [0, 0]);
  });

  test('a credit, its refund, a payment and a write-off of an old invoice stay on its account', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-3', 200_00);
    const creditId = `${c.id}_CN-1`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: 'CN-1', customerId, customerName: 'Acme', invoiceId: old, date: '2026-09-05', status: 'open', currency: 'EUR', amountCents: 50_00, remainingCents: 50_00 } });
    assert.deepEqual(await owed(), [0, 150_00]);
    await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 30_00, cashAccountId: c.account('1010'), date: '2026-09-06' });
    assert.deepEqual(await owed(), [0, 180_00]);
    await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: old, amountCents: 20_00, date: '2026-09-07' });
    await pay(90_00, [[old, 90_00]]);
    await c.addAccount('5990', 'Bad Debt Expense', 'expense', 'Expense');
    await c.run('invoice.writeoff', { invoiceId: old, date: '2026-09-12' });
    assert.deepEqual(await owed(), [0, 0]);
  });

  for (const auto of [false, true]) test(`a credit of an old, paid invoice used on a new one moves between the two accounts${auto ? ' (applied automatically)' : ''}`, { timeout: 60_000 }, async () => {
    const n = auto ? 'A' : 'M';
    const old = await invoiced('1225', `I-5${n}`, 70_00);
    await pay(70_00, [[old, 70_00]]);
    const creditId = `${c.id}_CN-2${n}`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: `CN-2${n}`, customerId, customerName: 'Acme', invoiceId: old, date: '2026-09-11', status: 'open', currency: 'EUR', amountCents: 70_00, remainingCents: 70_00 } });
    const now = await invoiced('', `I-6${n}`, 70_00);
    assert.deepEqual(await owed(), [70_00, -70_00]);
    if (auto) await c.run('payment.creditsautoapply', { kind: 'customer' });
    else await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: now, amountCents: 70_00, date: '2026-09-12' });
    const tb = await c.trialBalance(LAST_DAY);
    assert.deepEqual([tb['1210'] || 0, tb['1225'] || 0], [0, 0]);
  });

  test('an advance used on an old invoice clears it there', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-4', 100_00);
    const paid = await pay(100_00, []);
    const paymentId = String(paid.paymentId ?? paid.id);
    await c.run('payment.apply', { paymentId, date: '2026-09-15', allocations: [{ documentId: old, documentType: 'invoice', amountCents: 100_00 }] });
    assert.deepEqual(await owed(), [0, 0]);
  });

  test('an old, paid invoice that is saved again stays on its account', { timeout: 60_000 }, async () => {
    const old = await invoiced('1225', 'I-9', 80_00);
    await pay(80_00, [[old, 80_00]]);
    const saved = (await c.rows('invoices')).find(i => i.id === old)!;
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: old, data: { ...saved, memo: 'Thank you' } });
    assert.deepEqual(await owed(), [0, 0]);
  });

  test('a dollar credit of two branches paid back: converted once, 100.02 at 1.3 is 130.03 in both entries', { timeout: 60_000 }, async () => {
    const dollars = { currency: 'USD', exchangeRate: 1.3 };
    const id = await c.invoice('I-10', 'Acme', '2026-09-01', '2026-09-30', [['4000', 50_01, { location: 'North' }], ['4000', 50_01, { location: 'South' }]], dollars);
    await pay(100_02, [[id, 100_02]]);
    const before = await owed();
    const creditId = `${c.id}_CN-10`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: 'CN-10', customerId, customerName: 'Acme', invoiceId: id, date: '2026-09-11', status: 'open', ...dollars, amountCents: 100_02, remainingCents: 100_02 } });
    const cash = (await c.trialBalance(LAST_DAY))['1010'];
    await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 100_02, cashAccountId: c.account('1010'), date: '2026-09-12' });
    assert.deepEqual([await owed(), (await c.trialBalance(LAST_DAY))['1010'] - cash], [before, -130_03]);
  });

  test('one payment for two branches on two accounts, part of it kept as a deposit: each branch ends at zero', { timeout: 60_000 }, async () => {
    await receivable('1225');
    const north = await c.invoice('I-7', 'Acme', '2026-09-01', '2026-09-30', [['4000', 60_00, { location: 'North' }]]);
    await receivable('');
    const south = await c.invoice('I-8', 'Acme', '2026-09-01', '2026-09-30', [['4000', 40_00, { location: 'South' }]]);
    await pay(130_00, [[north, 60_00], [south, 40_00]]);
    const lines = (await c.rows('transactions')).flatMap(t => t.lines);
    const at = (code: string, location: string) => lines.filter(l => l.accountId === c.account(code) && l.dimensions?.location === location).reduce((sum, l) => sum + l.amountCents, 0);
    assert.deepEqual(['1225', '1210', '1010'].map(code => [at(code, 'North'), at(code, 'South')]), [[0, 0], [0, 0], [60_00, 40_00]]);
  });

  // a credit of 2 cents, one North and one South, on the old account, in two parts of 1 on new invoices, or one used and one paid back
  for (const [n, how] of [['11', 'by hand'], ['14', 'automatically'], ['17', 'and paid back']] as const) test(`a cent of each branch, used in two parts, ${how}: neither branch keeps one`, { timeout: 60_000 }, async () => {
    const lines = async () => (await c.rows('transactions')).flatMap(t => t.lines);
    const at = async () => { const all = await lines(); return ['North', 'South'].map(location => all.filter(l => l.accountId === c.account('1225') && l.dimensions?.location === location).reduce((sum, l) => sum + l.amountCents, 0)); };
    const start = await at();
    await receivable('1225');
    const old = await c.invoice(`I-${n}a`, 'Acme', '2026-09-01', '2026-09-30', [['4000', 1, { location: 'North' }], ['4000', 1, { location: 'South' }]]);
    await receivable('');
    await pay(2, [[old, 2]]);
    assert.deepEqual(await at(), start);
    const creditId = `${c.id}_CN-${n}`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: creditId, data: { number: `CN-${n}`, customerId, customerName: 'Acme', invoiceId: old, date: '2026-09-11', status: 'open', currency: 'EUR', amountCents: 2, remainingCents: 2 } });
    assert.deepEqual(await at(), start.map(cents => cents - 1));
    const [first, second] = [await invoiced('', `I-${n}b`, 1), how === 'and paid back' ? '' : await invoiced('', `I-${n}c`, 1)];
    if (how === 'automatically') await c.run('payment.creditsautoapply', { kind: 'customer' });
    else await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: first, amountCents: 1, date: '2026-09-12' });
    if (how === 'by hand') await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: second, amountCents: 1, date: '2026-09-13' });
    if (how === 'and paid back') await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 1, cashAccountId: c.account('1010'), date: '2026-09-13' });
    assert.deepEqual(await at(), start);
  });
});
