/**
 * AI #3: editing a partially paid, paid or foreign-currency invoice on the real program and database.
 * Changing the due date or line wording saves without rewriting the ledger; changing the amount, lines or status
 * is refused by the guard, the API says why with a conflict code, and the invoice and ledger stay unchanged.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('AI #3: editing an invoice with money already applied', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let customerId = '';

  const invoiceRow = async (id: string) => (await c.rows('invoices')).find((row: Row) => row.id === id)!;
  const ledgerFor = async (id: string) => (await c.rows('transactions'))
    .filter((tx: Row) => tx.metadata?.invoiceId === id)
    .map((tx: Row) => ({ id: tx.id, status: tx.status, lines: (tx.lines || []).map((line: Row) => [line.accountId, line.amountCents]) }))
    .sort((a: Row, b: Row) => String(a.id).localeCompare(String(b.id)));
  const receive = (invoiceId: string, amountCents: number, date: string, more: Row = {}) => c.run('payment.receive', {
    customerId, amountCents, paymentDate: date, cashAccountId: c.account('1010'),
    allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents }], ...more,
  });
  const payPartial = (id: string, date: string, more: Row = {}) => receive(id, 6_000, date, more);
  const payFull = (id: string, date: string, amountCents: number, more: Row = {}) => receive(id, amountCents, date, more);
  const rewriteWording = (row: Row, wording: string) => (row.items || []).map((item: Row, i: number) => i === 0 ? { ...item, description: wording } : item);
  const changedLines = (row: Row) => (row.items || []).map((item: Row, i: number) => i === 0
    ? { ...item, rateCents: Number(item.rateCents) + 500, amountCents: Number(item.amountCents) + 500 }
    : item);

  const allowedEdit = async (id: string, dueDate: string) => {
    const before = await invoiceRow(id);
    const beforeLedger = await ledgerFor(id);
    const beforeTrial = await c.trialBalance('2026-12-31');
    const result = await c.run('document.post', {
      action: 'update', collection: 'invoices', docId: id,
      data: { dueDate, items: rewriteWording(before, 'Line wording revised') },
    });
    const after = await invoiceRow(id);
    assert.equal(after.dueDate, dueDate);
    assert.equal(after.items?.[0].description, 'Line wording revised');
    assert.equal(after.status, before.status, 'the payment-managed status stays the same');
    assert.equal(after.amountPaidCents, before.amountPaidCents, 'the money already applied stays the same');
    assert.equal(after.amountCents, before.amountCents, 'the total stays the same');
    assert.deepEqual(await ledgerFor(id), beforeLedger, 'the ledger entries are not reversed or rewritten');
    assert.deepEqual(await c.trialBalance('2026-12-31'), beforeTrial, 'the trial balance is identical');
    assert.ok(result, 'the save succeeded');
  };

  const refusedEdit = async (id: string, offset: number) => {
    const before = await invoiceRow(id);
    const beforeLedger = await ledgerFor(id);
    const beforeTrial = await c.trialBalance('2026-12-31');
    const lines = changedLines(before);
    const total = Number(before.amountCents) + offset;
    const answer = await c.refused('document.post', {
      action: 'update', collection: 'invoices', docId: id,
      data: { amountCents: total, lineSumCents: total, taxAmountCents: 0, items: lines },
    });
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.equal((answer.body as Row).code, 'CONFLICT', JSON.stringify(answer.body));
    assert.match(String((answer.body as Row).message), /Cannot change the total of a paid or partially paid invoice|total cannot be less than/i, JSON.stringify(answer.body));
    assert.deepEqual(await invoiceRow(id), before, 'the record is unchanged after the refusal');
    assert.deepEqual(await ledgerFor(id), beforeLedger, 'the ledger is unchanged after the refusal');
    assert.deepEqual(await c.trialBalance('2026-12-31'), beforeTrial, 'the trial balance is unchanged after the refusal');
  };

  before(async () => {
    app = await startCompanies('ai3-partial-paid-edit');
    c = await app.company({ name: 'Alder & Quill', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Fern & Co' }]);
    customerId = await c.idOf('customers', 'Fern & Co');
  });
  after(async () => { await app?.stop(); });

  test('a partially paid invoice saves due date and wording changes without touching applied money or the ledger, and refuses amount or line changes', async () => {
    const id = await c.invoice('INV-PART', 'Fern & Co', '2026-02-01', '2026-02-20', [['4000', 10_000], ['4000', 5_000]]);
    await payPartial(id, '2026-02-10');
    const paid = await invoiceRow(id);
    assert.deepEqual([paid.status, paid.amountPaidCents], ['partially_paid', 6_000]);

    await allowedEdit(id, '2026-03-15');
    await refusedEdit(id, 500);

    const status = await c.refused('document.post', { action: 'update', collection: 'invoices', docId: id, data: { status: 'draft' } });
    assert.equal(status.status, 409, JSON.stringify(status.body));
    assert.equal((status.body as Row).code, 'CONFLICT', JSON.stringify(status.body));
    assert.match(String((status.body as Row).message), /Payment status changes only when a payment/);
    assert.equal((await invoiceRow(id)).status, 'partially_paid', 'a refused status change leaves the status alone');
  });

  test('an old invoice paid earlier keeps its paid status and ledger on a wording edit, and refuses amount changes', async () => {
    const id = await c.invoice('INV-OLD', 'Fern & Co', '2025-11-01', '2025-11-15', [['4000', 12_000]]);
    await payFull(id, '2025-11-20', 12_000);
    const paid = await invoiceRow(id);
    assert.deepEqual([paid.status, paid.amountPaidCents], ['paid', 12_000]);

    await allowedEdit(id, '2025-12-01');
    await refusedEdit(id, 700);
  });

  test('a foreign-currency partially paid invoice keeps its applied money and ledger on wording edits, and refuses amount changes', async () => {
    const id = await c.invoice('INV-FX', 'Fern & Co', '2026-03-01', '2026-03-15', [['4000', 20_000]], { currency: 'EUR', exchangeRate: 1.1 });
    await payPartial(id, '2026-03-10', { paymentExchangeRate: 1.15, paymentRateSource: 'typed' });
    const paid = await invoiceRow(id);
    assert.deepEqual([paid.currency, paid.status, paid.amountPaidCents], ['EUR', 'partially_paid', 6_000]);

    await allowedEdit(id, '2026-04-12');
    await refusedEdit(id, 800);
  });

  test('an unpaid draft edit still goes through the full path and saves', async () => {
    const id = await c.invoice('INV-DRAFT', 'Fern & Co', '2026-05-01', '2026-05-15', [['4000', 8_000]], { status: 'draft' });
    const before = await invoiceRow(id);
    await c.run('document.post', {
      action: 'update', collection: 'invoices', docId: id,
      data: { dueDate: '2026-06-01', items: rewriteWording(before, 'Draft wording revised'), amountCents: 8_000, lineSumCents: 8_000, taxAmountCents: 0, status: 'draft' },
    });
    const after = await invoiceRow(id);
    assert.equal(after.status, 'draft');
    assert.equal(after.dueDate, '2026-06-01');
    assert.equal(after.items?.[0].description, 'Draft wording revised');
    assert.equal(after.amountCents, 8_000);
    assert.deepEqual(await ledgerFor(id), [], 'a draft has no ledger entry');
  });
});
