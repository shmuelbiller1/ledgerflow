/**
 * AI #3 / review point 1: an invoice edit that changes a journal field reverses and reposts the ledger as main does.
 * Customer, number, deposit and marked-as-paid date are checked through the real program and database, on a normal
 * invoice, an older record and a foreign-currency (EUR) invoice.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('AI #3: invoice edits that change the journal repost the ledger', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let alphaId = '';
  let betaId = '';
  let arId = '';
  let revenueId = '';
  let depositId = '';

  const rowOf = async (id: string) => (await c.rows('invoices')).find((row: Row) => row.id === id)!;
  const update = (id: string, data: Row) => c.run('document.post', { action: 'update', collection: 'invoices', docId: id, data });
  const entriesFor = async (id: string) => (await c.rows('transactions')).filter((tx: Row) => tx.metadata?.invoiceId === id);
  const liveFor = async (id: string) => {
    const all = await entriesFor(id);
    const reversed = new Set(all.filter(tx => tx.metadata?.isReversal === true).map(tx => tx.metadata?.reversesTxId));
    return all.filter(tx => tx.metadata?.isReversal !== true && !reversed.has(tx.id) && !tx.metadata?.reversesTxId);
  };
  const reversalsFor = async (id: string) => (await entriesFor(id)).filter(tx => tx.metadata?.isReversal === true);
  const assertReversed = (reversals: Row[], oldId: string, what: string) => {
    assert.ok(reversals.some(tx => tx.metadata?.reversesTxId === oldId), `${what}: the old entry ${oldId} is reversed`);
  };
  const lineAmount = (tx: Row, accountId: string) => {
    const line = (tx.lines || []).find((item: Row) => item.accountId === accountId);
    return line ? Number(line.amountCents) : 0;
  };
  const liveAccrual = async (id: string, description: string, totalCents: number) => {
    const live = await liveFor(id);
    const accruals = live.filter(tx => tx.metadata?.type === 'invoice-accrual');
    assert.equal(accruals.length, 1, 'exactly one live invoice accrual');
    assert.equal(accruals[0].description, description);
    assert.equal(accruals[0].totalAmountCents, totalCents);
    assert.equal(lineAmount(accruals[0], arId), totalCents, 'the accrual debits A/R for the full total');
    assert.equal(lineAmount(accruals[0], revenueId), -totalCents, 'the accrual credits sales for the full total');
    return accruals[0];
  };

  before(async () => {
    app = await startCompanies('ai3-invoice-edit-ledger');
    c = await app.company({ name: 'Alder & Quill', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Alpha' }, { name: 'Beta' }]);
    alphaId = await c.idOf('customers', 'Alpha');
    betaId = await c.idOf('customers', 'Beta');
    await c.addAccount('2300', 'Customer Deposits', 'liability', 'Customer Deposits');
    arId = c.account(c.codeOf('Receivables'));
    revenueId = c.account('4000');
    depositId = c.account('2300');
  });
  after(async () => { await app?.stop(); });

  test('customer edit reverses the old entry and posts one under the new customer', async () => {
    const id = await c.invoice('INV-CUST', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const old = await liveAccrual(id, 'Invoice INV-CUST - Alpha', 10_000);
    await update(id, { customerId: betaId, customerName: 'Beta' });
    const stored = await rowOf(id);
    assert.equal(stored.customerId, betaId);
    assert.equal(stored.customerName, 'Beta');
    assertReversed(await reversalsFor(id), old.id, 'customer change');
    await liveAccrual(id, 'Invoice INV-CUST - Beta', 10_000);
    assert.ok(!(await liveFor(id)).some(tx => tx.id === old.id), 'the old customer entry is no longer live');
  });

  test('number edit reverses the old entry and posts one with the new number', async () => {
    const id = await c.invoice('INV-900', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const old = await liveAccrual(id, 'Invoice INV-900 - Alpha', 10_000);
    await update(id, { number: 'INV-901' });
    assert.equal((await rowOf(id)).number, 'INV-901');
    assertReversed(await reversalsFor(id), old.id, 'number change');
    await liveAccrual(id, 'Invoice INV-901 - Alpha', 10_000);
  });

  test('deposit edit reverses the old entry and books the deposit against A/R', async () => {
    const id = await c.invoice('INV-DEP', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const old = await liveAccrual(id, 'Invoice INV-DEP - Alpha', 10_000);
    await update(id, { depositCents: 2_500 });
    assert.equal((await rowOf(id)).depositCents, 2_500);
    assertReversed(await reversalsFor(id), old.id, 'deposit change');
    await liveAccrual(id, 'Invoice INV-DEP - Alpha', 10_000);
    const deposits = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-deposit');
    assert.equal(deposits.length, 1, 'one live deposit entry is booked');
    assert.equal(deposits[0].description, 'Deposit applied to Invoice INV-DEP - Alpha');
    assert.equal(deposits[0].totalAmountCents, 2_500);
    assert.equal(lineAmount(deposits[0], depositId), 2_500, 'Customer Deposits is debited');
    assert.equal(lineAmount(deposits[0], arId), -2_500, 'A/R is credited by the deposit');
  });

  test('marked-as-paid date edit reverses the old payment entry and re-dates the payment', async () => {
    const id = await c.invoice('INV-PAID', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]]);
    const row = await rowOf(id);
    await app.db.collection('invoices').doc(id).set({ ...row, status: 'paid', paidAt: '2026-04-01', amountPaidCents: 10_000 });
    await update(id, { paidAt: '2026-04-15' });
    const firstPayments = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-payment');
    assert.equal(firstPayments.length, 1, 'changing paidAt posts the payment entry');
    assert.equal(String(firstPayments[0].date).slice(0, 10), '2026-04-15', 'the payment entry uses the new paid date');
    assert.equal(firstPayments[0].totalAmountCents, 10_000);
    assert.equal((await rowOf(id)).paidAt, '2026-04-15');

    await update(id, { paidAt: '2026-04-25' });
    const secondPayments = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-payment');
    assert.equal(secondPayments.length, 1);
    assert.notEqual(secondPayments[0].id, firstPayments[0].id, 'a new payment entry is posted');
    assert.equal(String(secondPayments[0].date).slice(0, 10), '2026-04-25', 'the payment entry uses the latest paid date');
    assertReversed(await reversalsFor(id), firstPayments[0].id, 'paid date change');
    assert.equal((await rowOf(id)).amountPaidCents, 10_000, 'the paid total stays the same');
  });

  test('an old 2025 record reposts customer, number and deposit edits and keeps the ledger balanced', async () => {
    const id = await c.invoice('INV-OLD', 'Alpha', '2025-11-01', '2025-11-15', [['4000', 12_000]]);
    let old = await liveAccrual(id, 'Invoice INV-OLD - Alpha', 12_000);

    await update(id, { customerId: betaId, customerName: 'Beta' });
    assertReversed(await reversalsFor(id), old.id, 'old record customer change');
    old = await liveAccrual(id, 'Invoice INV-OLD - Beta', 12_000);

    await update(id, { number: 'INV-OLD-2' });
    assertReversed(await reversalsFor(id), old.id, 'old record number change');
    old = await liveAccrual(id, 'Invoice INV-OLD-2 - Beta', 12_000);

    await update(id, { depositCents: 2_000 });
    assertReversed(await reversalsFor(id), old.id, 'old record deposit change');
    await liveAccrual(id, 'Invoice INV-OLD-2 - Beta', 12_000);
    const deposits = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-deposit');
    assert.equal(deposits.length, 1);
    assert.equal(lineAmount(deposits[0], depositId), 2_000);
    assert.equal(lineAmount(deposits[0], arId), -2_000);
  });

  test('a EUR invoice reposts customer, number and deposit edits in the books currency', async () => {
    const id = await c.invoice('INV-EUR', 'Alpha', '2026-03-01', '2026-03-31', [['4000', 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    let old = await liveAccrual(id, 'Invoice INV-EUR - Alpha', 11_000);

    await update(id, { customerId: betaId, customerName: 'Beta' });
    assertReversed(await reversalsFor(id), old.id, 'EUR customer change');
    old = await liveAccrual(id, 'Invoice INV-EUR - Beta', 11_000);

    await update(id, { number: 'INV-EUR-2' });
    assertReversed(await reversalsFor(id), old.id, 'EUR number change');
    old = await liveAccrual(id, 'Invoice INV-EUR-2 - Beta', 11_000);

    await update(id, { depositCents: 2_500 });
    assertReversed(await reversalsFor(id), old.id, 'EUR deposit change');
    await liveAccrual(id, 'Invoice INV-EUR-2 - Beta', 11_000);
    const deposits = (await liveFor(id)).filter(tx => tx.metadata?.type === 'invoice-deposit');
    assert.equal(deposits.length, 1);
    assert.equal(deposits[0].totalAmountCents, 2_750, 'EUR 25.00 at 1.1 is 27.50 in the USD books');
    assert.equal(lineAmount(deposits[0], depositId), 2_750);
    assert.equal(lineAmount(deposits[0], arId), -2_750);
  });
});
