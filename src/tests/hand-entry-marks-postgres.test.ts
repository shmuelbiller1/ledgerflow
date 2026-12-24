/**
 * HARD-10 (independent audit): what an invoice or a credit still has open is read from the entries posted for it. An entry
 * a person writes by hand is never one of those: it cannot say so when it is made or edited, and one that says so in old
 * books changes nothing. Worked by hand: a credit of 100 (North 50, South 50) pays back 50 as 25 + 25; an invoice of
 * 100 North is paid as 100 North.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const DAY = '2026-11-05', LATER = '2026-11-10';
const NORTH = { location: 'North' }, SOUTH = { location: 'South' };

describe('a hand-made entry is not taken for a document\'s own', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, customerId: string, receivable: string, bank: string;
  before(async () => {
    app = await startCompanies('hand-marks');
    c = await app.company({ name: 'Larch & Lantern', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'Europe/Dublin', labels: { location: { values: ['North', 'South'], ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    customerId = await c.idOf('customers', 'Acme');
    await c.addAccount('1390', 'Between branches', 'asset', 'Other');
    await c.run('workspace.settings', { defaultAccountMappings: { 'between labels': c.account('1390') } });
    [receivable, bank] = [c.account(c.codeOf('Receivables')), c.account('1010')];
  });
  after(async () => { await app?.stop(); });

  const byHand = (metadata: Row, amountCents = 1) => ({ workspaceId: c.id, date: DAY, description: 'By hand', currency: 'EUR', status: 'completed', type: 'actual', metadata, lines: [{ accountId: receivable, amountCents, dimensions: SOUTH }, { accountId: c.account('1390'), amountCents: -amountCents, dimensions: SOUTH }] });
  const written = async (metadata: Row, amountCents = 1) => (await c.run('journal.create', { transaction: byHand(metadata, amountCents) })).transaction as Row;
  const credit = async (number: string) => {
    const id = `${c.id}_${number}`, line = (dimensions: Row, i: number) => ({ id: `l${i}`, description: 'Goods', quantity: 1, rateCents: 50_00, amountCents: 50_00, accountId: c.account('4000'), dimensions });
    const invoiceId = await c.invoice(`I-${number}`, 'Acme', DAY, '2026-12-01', [['4000', 50_00, NORTH], ['4000', 50_00, SOUTH]]);
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number, customerId, customerName: 'Acme', invoiceId, date: DAY, status: 'open', currency: 'EUR', amountCents: 100_00, remainingCents: 100_00, items: [line(NORTH, 1), line(SOUTH, 2)] } });
    return id;
  };
  /** What an account got under each branch since `before`. */
  const moved = async (accountId: string, before: Set<string>) => {
    const sums: Row = {};
    for (const t of await c.rows('transactions')) if (!before.has(t.id)) for (const l of t.lines as Row[]) if (l.accountId === accountId) sums[l.dimensions?.location ?? '-'] = (sums[l.dimensions?.location ?? '-'] || 0) + l.amountCents;
    return sums;
  };
  const sofar = async () => new Set((await c.rows('transactions')).map(t => t.id as string));

  test('it cannot say so when it is made, alone or among others', { timeout: 60_000 }, async () => {
    const creditId = await credit('CN-1');
    for (const metadata of [{ invoiceId: `${c.id}_I-CN-1` }, { creditNoteId: creditId }, { type: 'credit-refund', refundOfCreditId: creditId }, { clearedParts: [null] }] as Row[]) {
      for (const [name, input] of [['journal.create', { transaction: byHand(metadata) }], ['journal.bulk', { transactions: [{ id: `${c.id}_bulk`, ...byHand(metadata) }] }]] as Array<[string, Row]>) {
        const answer = await c.refused(name, input);
        assert.equal(answer.status, 400, `${name} ${JSON.stringify(metadata)}: ${JSON.stringify(answer.body)}`);
      }
    }
  });

  test('it cannot say so when it is edited; other marks can still be written', { timeout: 60_000 }, async () => {
    const { id } = await written({ note: 'mine' });
    const stored = async () => (await c.rows('transactions')).find(t => t.id === id)!.metadata;
    const was = await stored();
    for (const partialUpdate of [{ metadata: { type: 'invoice-accrual', invoiceId: 'x' } }, { 'metadata.invoiceId': 'x' }, { 'metadata.refundOfCreditId': 'x' }, { metadata: { clearedParts: [{ base: 5 }] } }] as Row[]) {
      const answer = await c.refused('journal.edit', { id, partialUpdate });
      assert.equal(answer.status, 409, `${JSON.stringify(partialUpdate)}: ${JSON.stringify(answer.body)}`);
    }
    const whole = await c.refused('journal.edit', { id, transaction: { ...byHand({ invoiceId: 'x' }), id } });
    assert.equal(whole.status, 409, JSON.stringify(whole.body));
    assert.deepEqual(await stored(), was);
    await c.run('journal.edit', { id, partialUpdate: { 'metadata.note': 'changed', 'metadata.entryClass': 'none' } });
    assert.deepEqual(await stored(), { ...was, note: 'changed' }, 'the server\'s own mark stays');
  });

  test('one that says so in old books changes nothing of a refund or a payment', { timeout: 60_000 }, async () => {
    const creditId = await credit('CN-2'), invoiceId = await c.invoice('I-3', 'Acme', DAY, '2026-12-01', [['4000', 100_00, NORTH]]);
    const oldBooks = async (metadata: Row, amountCents: number) => {
      const { id } = await written({}, amountCents);
      await app.db.pool.query(`update public.transactions set data = jsonb_set(data, '{metadata}', (data->'metadata') || $2::jsonb) where id = $1`, [id, JSON.stringify(metadata)]);
    };
    for (const clearedParts of [[null], [{ base: 5, cents: 'x' }], [{ base: 40, cents: 40, dimensions: NORTH }, { base: -40, cents: -40, dimensions: SOUTH }]]) await oldBooks({ type: 'credit-refund', refundOfCreditId: creditId, clearedParts }, 1);
    await oldBooks({ type: 'invoice-accrual', invoiceId }, 900_00);
    let before = await sofar();
    await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 50_00, cashAccountId: bank, date: LATER });
    assert.deepEqual(await moved(receivable, before), { North: 25_00, South: 25_00 });
    before = await sofar();
    await c.run('payment.receive', { customerId, amountCents: 100_00, paymentDate: LATER, paymentMethod: 'bank_transfer', cashAccountId: bank, allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 100_00 }] });
    assert.deepEqual(await moved(receivable, before), { North: -100_00 });
  });

  test('a refund whose labels were corrected in the journal took what its lines say now', { timeout: 60_000 }, async () => {
    const creditId = await credit('CN-4');
    const { transactionId } = await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 50_00, cashAccountId: bank, date: LATER });
    const entry = (await c.rows('transactions')).find(t => t.id === transactionId)!;
    await c.run('journal.batchupdate', { updates: [{ id: transactionId, data: { lines: entry.lines.map((l: Row) => ({ ...l, dimensions: NORTH })) } }] });
    const before = await sofar();
    await c.run('payment.creditrefund', { kind: 'customer', creditId, amountCents: 50_00, cashAccountId: bank, date: LATER });
    assert.deepEqual(await moved(receivable, before), { South: 50_00 }, 'North has its 50 back already');
  });
});
