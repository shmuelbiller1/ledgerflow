/**
 * An amount in another currency that lands on exactly half a cent: the invoice, the bill, an entry written by hand, the
 * payment and the database's own copy all round it the same way (half away from zero), so nothing stays open by a cent.
 * Figures worked out by hand.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { convertMinorUnits, minorUnitRate } from '../lib/currencyMinorUnits';
import { lineAmount } from '../lib/txFilters';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const DAY = '2026-03-02';

describe('an amount on exactly half a cent', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company, customerId = '', vendorId = '';
  before(async () => {
    app = await startCompanies('foreign-rounding');
    c = await app.company({ name: 'Fern & Tide', currency: 'USD', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
    await c.importRows('customers', [{ name: 'Fernhollow' }]);
    await c.importRows('vendors', [{ name: 'Saltmarsh' }]);
    [customerId, vendorId] = [await c.idOf('customers', 'Fernhollow'), await c.idOf('vendors', 'Saltmarsh')];
  });
  after(() => app?.stop());

  const copied = async (entry: Row) => (await app.db.pool.query('select base_amount_cents::int as cents from public.transaction_lines where transaction_id = $1 order by line_idx', [entry.id])).rows.map((r: Row) => r.cents);

  const DOCUMENTS: Array<[string, string, number, number[], number]> = [
    ['110,750 yen at 0.00646 is 715.445', 'JPY', 0.00646, [110_750], 71_545],
    ['0.05 euro at 1.1 is 0.055', 'EUR', 1.1, [5], 6],
    ['three lines of 0.05 at 1.1 are 0.165 together', 'EUR', 1.1, [5, 5, 5], 17],
    ['three lines of 0.06 at 1.1 are 0.198 together', 'EUR', 1.1, [6, 6, 6], 20],
  ];
  for (const [name, currency, exchangeRate, parts, posted] of DOCUMENTS) for (const side of ['invoices', 'bills'] as const) test(`${side}: ${name}`, async () => {
    const invoice = side === 'invoices', amountCents = parts.reduce((sum, cents) => sum + cents, 0), id = `${c.id}_${side}_${amountCents}`;
    const party = invoice ? { customerId, customerName: 'Fernhollow' } : { vendorId, vendorName: 'Saltmarsh' };
    const lines = invoice
      ? { items: parts.map((cents, i) => ({ id: `l${i}`, description: 'Work', quantity: 1, rateCents: cents, amountCents: cents, accountId: c.account('4000') })) }
      : { splits: parts.map(cents => ({ accountId: c.account('5000'), description: 'Work', amountCents: cents })) };
    await c.run('document.post', { action: 'create', collection: side, docId: id, data: { ...party, ...lines, number: id, date: DAY, dueDate: DAY, currency, exchangeRate, amountCents, status: invoice ? 'sent' : 'approved' } });
    const entry = (await c.rows('transactions')).find(t => t.metadata?.[invoice ? 'invoiceId' : 'billId'] === id)!;
    const open = entry.lines.filter((l: Row) => l.accountId === c.account(invoice ? '1200' : '2000')).reduce((sum: number, l: Row) => sum + l.amountCents, 0);
    assert.equal(open, invoice ? posted : -posted, 'what is owed in the books');
    assert.equal(entry.lines.reduce((sum: number, l: Row) => sum + l.amountCents, 0), 0);

    const payer = invoice ? { customerId, entityName: 'Fernhollow' } : { vendorId, entityName: 'Saltmarsh' };
    await c.run('payment.receive', { amountCents, paymentDate: DAY, cashAccountId: c.account('1010'), ...payer, allocations: [{ documentId: id, documentType: invoice ? 'invoice' : 'bill', amountCents }] });
    const { accounts } = await c.report('trial-balance', { asOfDate: DAY });
    assert.deepEqual(accounts.filter((a: Row) => ['1200', '2000'].includes(a.code) && a.debit !== a.credit), [], 'nothing stays open');
  });

  test('an entry written by hand in euros: both sides get the same amount, in the database\'s copy too', async () => {
    const line = (code: string, cents: number) => ({ accountId: c.account(code), amountCents: cents });
    const write = (key: string, lines: Row[]) => c.run('journal.create', { transaction: { id: `${c.id}_${key}`, workspaceId: c.id, date: DAY, description: key, currency: 'EUR', exchangeRate: 1.1, status: 'completed', totalAmountCents: 5, lines } });
    await write('half', [line('5000', 5), line('1010', -5)]);
    await write('halves', [line('1010', 10), line('4000', -5), line('5000', -5)]);
    const entries = await c.rows('transactions'), of = (key: string) => entries.find(t => t.id === `${c.id}_${key}`)!;
    // 0.055 is 0.06 on both sides, not 0.05
    assert.deepEqual(await copied(of('half')), [6, -6]);
    // 0.11 against twice 0.055: 0.06 and 0.06 are a cent more, which the largest line takes
    assert.deepEqual(await copied(of('halves')), [12, -6, -6]);
  });

  test('a rate saved as text is no rate: the program and the copy both leave the amount as it is', async () => {
    const amounts = async (rate: unknown, lineRate?: unknown) => {
      const entry = { id: 't', workspaceId: c.id, date: DAY, currency: 'EUR', exchangeRate: rate, status: 'draft', lines: [5, -5].map(amountCents => ({ accountId: 'a', amountCents, ...(lineRate === undefined ? {} : { exchangeRate: lineRate }) })) };
      const { rows } = await app.db.pool.query('select base_amount_cents::int as cents from public.lf_extract_transaction_lines_in($1, $2, $3::jsonb, $4) order by line_idx', ['t', c.id, JSON.stringify(entry), 'USD']);
      return { database: rows.map((r: Row) => r.cents), program: entry.lines.map(line => lineAmount(line as never, entry as never, 'USD')) };
    };
    // 0.05 at 3.7 is 0.185
    assert.deepEqual(await amounts(3.7), { database: [19, -19], program: [19, -19] });
    assert.deepEqual(await amounts('3.7'), { database: [5, -5], program: [5, -5] });
  });

  test('the program and the database convert the same, half cents and large amounts among them', async () => {
    const PAIRS: Array<[string, string, number[]]> = [['JPY', 'USD', [0.00646, 0.0067]], ['EUR', 'USD', [1.1, 1.0837, 1.25]], ['USD', 'KWD', [0.3075, 0.30685]], ['KWD', 'JPY', [487.5, 512.35]], ['USD', 'ILS', [3.645]]];
    const amounts = [0, 1, 5, 15, 50, 250, 110_750, 1_234_550, 98_765_432_150].flatMap(a => [a, -a, a + 7, -a - 7]).concat(Array.from({ length: 400 }, (_, i) => (i - 200) * 9_973 * 5));
    const cases = PAIRS.flatMap(([from, to, rates]) => rates.flatMap(rate => amounts.map(amount => ({ from, to, rate, amount }))));
    const { rows } = await app.db.pool.query(`select round((x->>'amount')::numeric * (x->>'rate')::numeric * power(10::numeric, public.lf_currency_digits(x->>'to') - public.lf_currency_digits(x->>'from')))::text as cents
      from jsonb_array_elements($1::jsonb) with ordinality t(x, n) order by n`, [JSON.stringify(cases)]);
    const apart = cases.flatMap((x, i) => (convertMinorUnits(x.amount, x.rate, x.from, x.to) === Number(rows[i].cents) ? [] : [{ ...x, database: rows[i].cents, program: convertMinorUnits(x.amount, x.rate, x.from, x.to) }]));
    assert.deepEqual(apart, []);
    assert.ok(cases.some(x => Math.abs(Math.round(x.amount * minorUnitRate(x.rate, x.from, x.to))) !== Math.abs(convertMinorUnits(x.amount, x.rate, x.from, x.to))), 'some of them are half cents that plain rounding gets wrong');
  });
});
