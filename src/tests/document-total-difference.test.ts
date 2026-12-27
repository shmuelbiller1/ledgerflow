/** SF-14: a total its lines do not explain is said to who records it; tax, a discount or money kept back explain one. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { totalDifference } from '../lib/documentItemsCheck';
import { startCompanies, type Companies } from './helpers/companyJourney';

const line = (amountCents: number) => ({ description: 'Work', amountCents });
const off = (doc: Parameters<typeof totalDifference>[0]) => totalDifference(doc)?.differenceCents ?? null;

describe('when a total does not follow from its lines', () => {
  const right = {
    'nothing else': { items: [line(9000), line(1000)], amountCents: 10000 },
    'tax added': { items: [line(10000)], taxAmountCents: 800, taxVersion: 2 as const, amountCents: 10800 },
    'tax by its rate': { items: [line(10000)], taxRate: 8, amountCents: 10800 },
    'tax in the prices': { items: [line(10800)], taxAmountCents: 800, taxVersion: 2 as const, taxInclusive: true, amountCents: 10800 },
    'a discount': { items: [line(10000)], discountCents: 1000, amountCents: 9000 },
    'money kept back': { items: [line(10000)], retainageCents: 500, amountCents: 9500 },
    'all of them': { items: [line(10000)], taxAmountCents: 720, taxVersion: 2 as const, discountCents: 1000, retainageCents: 500, amountCents: 9220 },
    'a bill with tax': { splits: [line(10000)], taxAmountCents: 1800, taxVersion: 2 as const, amountCents: 11800 },
    'a rounding of each line': { items: [line(3333), line(3333), line(3333)], amountCents: 10000 },
  };
  for (const [name, doc] of Object.entries(right)) test(`${name}: nothing to say; three times the total: said`, () => {
    assert.equal(off(doc), null);
    assert.ok((off({ ...doc, amountCents: doc.amountCents * 3 }) ?? 0) > doc.amountCents);
  });

  test('the parts are named; what cannot be judged says nothing', () => {
    assert.deepEqual(totalDifference({ splits: [line(9000)], amountCents: 10000 }), { linesCents: 9000, taxCents: 0, discountCents: 0, retainageCents: 0, totalCents: 10000, differenceCents: 1000 });
    assert.equal(off({ items: [], amountCents: 10000 }), null);
    assert.equal(off({ items: [{ amountCents: 10.5 }], amountCents: 10000 }), null);
    assert.equal(off({ amountCents: 10000 }), null);
  });
});

describe('it is told with the draft and with the answer', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('total-difference'); });
  after(async () => { await app?.stop(); });

  for (const [currency, unit, said] of [['EUR', 100, /lines are €90\.00, but the total is €100\.00: a difference of €10\.00/], ['JPY', 1, /lines are ¥90, but the total is ¥100: a difference of ¥10/]] as const) {
    test(currency, { timeout: 60_000 }, async () => {
      const c = await app.company({ name: `Alder ${currency}`, kinds: ['service'], currency, timezone: 'Europe/Dublin', labels: {} });
      await c.importRows('vendors', [{ name: 'Claywork' }]);
      const vendorId = (await c.rows('vendors'))[0].id;
      const costs = (await c.rows('chartAccounts')).find(a => a.type === 'expense')!.id;
      const bill = (number: string, lines: number) => ({ bill: { id: `${number}-${currency}`, workspaceId: c.id, vendorId, vendorName: 'Claywork', number, date: '2026-03-02', dueDate: '2026-04-01', status: 'approved', currency, amountCents: 100 * unit, splits: [{ accountId: costs, amountCents: lines * unit }] } });
      const dry = async (number: string, lines: number) => JSON.stringify((await c.refused('bill.create/preview', bill(number, lines))).body);
      assert.match(await dry('B-1', 90), said);
      assert.doesNotMatch(await dry('B-1', 100), /difference/);
      const answer = JSON.stringify(await c.run('bill.create', bill('B-1', 90)));
      assert.match(answer, new RegExp(`"differenceCents":${10 * unit}`));
      assert.doesNotMatch(JSON.stringify(await c.run('bill.create', bill('B-2', 100))), /totalDifference/);
    });
  }
});
