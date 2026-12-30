/** SF-14 + TB-8: a total its lines plus tax do not explain is refused; tax, a discount or money kept back explain one. */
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

  for (const [currency, unit, said] of [['EUR', 100, /does not equal its lines plus tax: lines €90\.00 plus tax €0\.00, less discount €0\.00 and retainage €0\.00, is €90\.00, a difference of €10\.00/], ['JPY', 1, /does not equal its lines plus tax: lines ¥90 plus tax ¥0, less discount ¥0 and retainage ¥0, is ¥90, a difference of ¥10/]] as const) {
    test(currency, { timeout: 60_000 }, async () => {
      const c = await app.company({ name: `Alder ${currency}`, kinds: ['service'], currency, timezone: 'Europe/Dublin', labels: {} });
      await c.importRows('vendors', [{ name: 'Claywork' }]);
      const vendorId = (await c.rows('vendors'))[0].id;
      const costs = (await c.rows('chartAccounts')).find(a => a.type === 'expense')!.id;
      const bill = (number: string, lines: number) => ({ bill: { id: `${number}-${currency}`, workspaceId: c.id, vendorId, vendorName: 'Claywork', number, date: '2026-03-02', dueDate: '2026-04-01', status: 'approved', currency, amountCents: 100 * unit, splits: [{ accountId: costs, amountCents: lines * unit }] } });
      const dry = async (number: string, lines: number) => c.refused('bill.create/preview', bill(number, lines));
      const preview = await dry('B-1', 90);
      assert.ok(preview.status >= 400, `a total its lines do not explain is refused: ${preview.status} ${JSON.stringify(preview.body)}`);
      assert.match(JSON.stringify(preview.body), said);
      const allowed = await dry('B-1', 100);
      assert.ok(allowed.status < 300, `a total its lines explain is allowed: ${allowed.status} ${JSON.stringify(allowed.body)}`);
      assert.doesNotMatch(JSON.stringify(allowed.body), /difference/);
      const answer = await c.refused('bill.create', bill('B-1', 90));
      assert.ok(answer.status >= 400, `a bill whose total disagrees is refused: ${answer.status} ${JSON.stringify(answer.body)}`);
      assert.match(JSON.stringify(answer.body), said);
      assert.doesNotMatch(JSON.stringify(await c.run('bill.create', bill('B-2', 100))), /totalDifference/);
    });
  }
});
