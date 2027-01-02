/**
 * Provisional invoice numbers: opening the form takes no number, saving takes the next free one, old invoices keep
 * their year numbers, foreign-currency workspaces number the same way, and two saves that grab one number are
 * settled with one save plus a plain refusal naming the next free number. Real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

const currentYear = new Date().getUTCFullYear();
const prefix = `INV-${currentYear}-`;
const n = (value: number) => `${prefix}${String(value).padStart(4, '0')}`;
const recordOf = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

describe('provisional invoice numbers', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, main: Company, foreign: Company;
  before(async () => {
    app = await startCompanies('invoice-provisional');
    main = await app.company({ name: 'Heron & Reed', currency: 'USD', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
    foreign = await app.company({ name: 'Nordic Books', currency: 'EUR', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
    await main.importRows('customers', [{ name: 'Alder' }]);
    await foreign.importRows('customers', [{ name: 'Alder' }]);
  });
  after(() => app?.stop());

  const next = async (c: Company) => String((await c.run('workspace.nextnumber', { type: 'invoice' })).number);
  const post = async (c: Company, number: string, docId: string, more: Record<string, unknown> = {}) => {
    const customerId = await c.idOf('customers', 'Alder');
    return c.refused('document.post', {
      action: 'create',
      collection: 'invoices',
      docId,
      data: {
        number,
        customerId,
        customerName: 'Alder',
        date: '2026-03-02',
        dueDate: '2026-04-01',
        status: 'sent',
        currency: more.currency || 'USD',
        amountCents: 1_000,
        items: [{ id: 'l1', description: 'Line 1', quantity: 1, rateCents: 1_000, amountCents: 1_000, accountId: c.account('4000') }],
        ...more,
      },
    });
  };
  const refusalMessage = (body: Record<string, unknown>) => {
    const details = recordOf(body.details);
    const inner = recordOf(details?.details);
    return String(body.message || body.error || details?.error || inner?.error || '');
  };
  const refusalNext = (body: Record<string, unknown>) => {
    const details = recordOf(body.details);
    const inner = recordOf(details?.details);
    return String(details?.nextNumber || inner?.nextNumber || body.nextNumber || /next free number, ([^\s.;,]+)/.exec(refusalMessage(body))?.[1] || '');
  };

  test('an old invoice from an earlier year keeps its number, and saved invoices take consecutive numbers without gaps', async () => {
    await main.invoice('INV-2025-0042', 'Alder', '2025-03-02', '2025-04-01', [['4000', 1_000]]);
    const first = await next(main);
    const firstSaved = await post(main, first, `${main.id}_${first}`);
    assert.ok(firstSaved.status < 300, JSON.stringify(firstSaved.body));
    const second = await next(main);
    const secondSaved = await post(main, second, `${main.id}_${second}`);
    assert.ok(secondSaved.status < 300, JSON.stringify(secondSaved.body));
    const third = await next(main);
    assert.deepEqual([first, second, third], [n(1), n(2), n(3)]);
    const rows = await main.rows('invoices');
    assert.ok(rows.some(row => row.number === 'INV-2025-0042'), 'the earlier-year invoice keeps its number');
    assert.deepEqual(rows.filter(row => String(row.number).startsWith(prefix)).map(row => row.number).sort(), [n(1), n(2)]);
  });

  test('a foreign-currency workspace gets numbers the same way', async () => {
    await foreign.invoice('INV-2025-0007', 'Alder', '2025-03-02', '2025-04-01', [['4000', 1_000]]);
    const first = await next(foreign);
    const firstSaved = await post(foreign, first, `${foreign.id}_${first}`, { currency: 'EUR' });
    assert.ok(firstSaved.status < 300, JSON.stringify(firstSaved.body));
    const second = await next(foreign);
    const secondSaved = await post(foreign, second, `${foreign.id}_${second}`, { currency: 'EUR' });
    assert.ok(secondSaved.status < 300, JSON.stringify(secondSaved.body));
    assert.deepEqual([first, second], [n(1), n(2)]);
    const rows = await foreign.rows('invoices');
    assert.ok(rows.some(row => row.number === 'INV-2025-0007'));
    assert.ok(rows.some(row => row.number === n(1) && row.currency === 'EUR'));
  });

  test('two saves that grab the same number: one saves, the other is refused plainly with the next free number and can save with it', async () => {
    const same = await next(main);
    const suffix = Number(same.slice(prefix.length));
    const expectedNext = `${prefix}${String(suffix + 1).padStart(4, '0')}`;
    const [left, right] = await Promise.all([
      post(main, same, `${main.id}_left`),
      post(main, same, `${main.id}_right`),
    ]);
    const answers = [left, right];
    const accepted = answers.filter(answer => answer.status < 300);
    const refused = answers.filter(answer => answer.status >= 300);
    assert.equal(accepted.length, 1, `one save took ${same}: ${JSON.stringify(answers.map(a => [a.status, a.body]))}`);
    assert.equal(refused.length, 1, 'the other save was refused, never silently overwritten');
    assert.equal(refused[0].status, 409);
    assert.equal(refused[0].body.code, 'NUMBER_TAKEN');
    const message = refusalMessage(refused[0].body);
    assert.match(message, /already used by another invoice/i);
    assert.match(message, /next free number/i);
    const nextFree = refusalNext(refused[0].body);
    assert.equal(nextFree, expectedNext, `the refusal names the next free number: ${JSON.stringify(refused[0].body)}`);
    const retry = await post(main, nextFree, `${main.id}_retry`);
    assert.ok(retry.status < 300, `the offered next free number saves: ${JSON.stringify(retry.body)}`);
    const rows = await main.rows('invoices');
    assert.ok(rows.some(row => row.number === same));
    assert.ok(rows.some(row => row.number === nextFree));
  });
});
