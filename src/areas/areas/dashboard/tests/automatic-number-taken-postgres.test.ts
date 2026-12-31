/**
 * An automatic number is never one that a document already has (typed by hand or brought in from another program), however the
 * number is asked for: by a form, by a repeating invoice, by a payment, by several people at the same moment. Real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('automatic numbers', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('number-taken');
    c = await app.company({ name: 'Heron & Reed', currency: 'JPY', timezone: 'Asia/Tokyo', labels: {}, kinds: ['multi_brand_ecommerce'] });
    await c.importRows('customers', [{ name: 'Alder' }]);
  });
  after(() => app?.stop());
  const next = async (type: string) => (await c.run('workspace.nextnumber', { type })).number as string;
  const typed = (number: string) => c.invoice(number, 'Alder', '2026-03-02', '2026-04-01', [['4000', 1_000]]);

  test('numbers typed ahead are stepped over, one by one and without leaving others out', async () => {
    const first = await next('invoice');
    const [, prefix, digits] = /^(.*?)(\d+)$/.exec(first)!;
    const at = (n: number) => `${prefix}${String(Number(digits) + n).padStart(digits.length, '0')}`;
    await typed(at(2)); await typed(at(3)); await typed(at(5));
    // written with fewer zeros it is the same number to the person who reads it
    await typed(`${prefix}${Number(digits) + 6}`);
    assert.deepEqual([await next('invoice'), await next('invoice'), await next('invoice'), await next('invoice')], [at(1), at(4), at(7), at(8)]);
    // a number far ahead does not pull the series after it
    await typed(at(5_000));
    assert.equal(await next('invoice'), at(9));
    // a file brought in from another program: 45 invoices with the next numbers
    for (let n = 10; n < 55; n++) await typed(at(n));
    assert.equal(await next('invoice'), at(55));
    // another kind of document has a series of its own
    assert.equal((await next('estimate')).endsWith(digits), true);
  });

  test('eight people at the same moment, while numbers just ahead are being typed: eight different, none taken', async () => {
    const last = await next('invoice');
    const [, prefix, digits] = /^(.*?)(\d+)$/.exec(last)!;
    const at = (n: number) => `${prefix}${String(Number(digits) + n).padStart(digits.length, '0')}`;
    await Promise.all([typed(at(1)), typed(at(4))]);
    const given = await Promise.all(Array.from({ length: 8 }, () => next('invoice')));
    assert.deepEqual([...given].sort((a, b) => a.localeCompare(b)), [2, 3, 5, 6, 7, 8, 9, 10].map(at));
  });
});
